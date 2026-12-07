import OpenAI, { toFile } from 'openai';
import { z } from 'zod';
import { fmtHours, shiftMinutes, type IntakeDraft } from '@crewledger/shared';
import { HttpError } from './app.ts';

/** What the model must return. Every field is required-or-null because OpenAI strict mode demands it. */
export const AiDraft = z.object({
  kind: z.enum(['timecard', 'expense', 'update']),
  workDate: z.string().nullable().describe('YYYY-MM-DD'),
  start: z.string().nullable().describe('24h HH:MM'),
  end: z.string().nullable().describe('24h HH:MM'),
  breakMinutes: z.number().nullable(),
  allocations: z.array(z.object({ jobCode: z.string(), costCode: z.string().nullable(), hours: z.number() })),
  expense: z.object({ amount: z.number().describe('total in dollars, tax included'), vendor: z.string(), jobCode: z.string().nullable(), costCode: z.string().nullable() }).nullable(),
  updateJobCode: z.string().nullable(),
  note: z.string().nullable(),
  confidence: z.number().describe('0 to 1'),
});
export type AiDraft = z.infer<typeof AiDraft>;

const { $schema: _, ...schema } = z.toJSONSchema(AiDraft);

interface JobCtx { _id?: { toHexString(): string }; code: string; name: string; costCodes: { _id?: { toHexString(): string }; code: string; name: string }[] }
export interface IntakeCtx { today: string; worker: string; jobs: JobCtx[] }

const prompt = (ctx: IntakeCtx) => {
  const weekday = new Date(`${ctx.today}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const jobs = ctx.jobs.map((j) => `- ${j.code} "${j.name}": ${j.costCodes.map((c) => `${c.code} ${c.name}`).join('; ')}`).join('\n');
  return `You turn a construction field worker's note, voice transcript or photo into ONE structured submission.
Today is ${weekday} ${ctx.today}. The worker is ${ctx.worker}.

Jobs and their cost codes. Use these codes exactly; use null when you can't tell:
${jobs}

Rules:
- kind: "timecard" for hours worked, "expense" for something bought (receipts), "update" for a progress note with no hours or money.
- Resolve relative dates ("yesterday", "last Friday") against today. If no date is mentioned, use today.
- Times are 24h HH:MM. "7 to 3:30" on a day shift means 07:00 to 15:30. A night shift may end after midnight.
- allocations: hours per job and cost code, only for timecards. Split them when the worker names more than one job or task.
  Hours across allocations must add up to the shift length minus the break.
- expense.amount is the receipt TOTAL in dollars, including tax. vendor is the store name.
- updateJobCode only for updates.
- Never invent a job or cost code that isn't listed. Put anything else worth keeping in note.
- confidence: 0 to 1, how sure you are the whole draft is right.`;
};

export async function extractDraft(
  openai: OpenAI,
  input: { text?: string; imageBase64?: string; audioBase64?: string; audioMime?: string },
  ctx: IntakeCtx,
  model = process.env.OPENAI_MODEL ?? 'gpt-4.1-mini',
) {
  let transcript: string | undefined;
  if (input.audioBase64) {
    const mime = input.audioMime ?? 'audio/m4a';
    const file = await toFile(Buffer.from(input.audioBase64, 'base64'), `note.${mime.split('/')[1] ?? 'm4a'}`, { type: mime });
    transcript = (await openai.audio.transcriptions.create({ file, model: 'gpt-4o-mini-transcribe' })).text;
  }
  const text = [input.text, transcript && `Voice note: ${transcript}`].filter(Boolean).join('\n\n') || 'Read the attached photo.';
  const content: OpenAI.Chat.ChatCompletionContentPart[] = [{ type: 'text', text }];
  if (input.imageBase64) content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${input.imageBase64}` } });

  const res = await openai.chat.completions.create({
    model,
    temperature: 0,
    messages: [{ role: 'system', content: prompt(ctx) }, { role: 'user', content }],
    response_format: { type: 'json_schema', json_schema: { name: 'submission', strict: true, schema } },
  });
  const msg = res.choices[0]?.message;
  if (!msg?.content) throw new HttpError(502, msg?.refusal ?? 'The AI returned nothing');
  return { draft: AiDraft.parse(JSON.parse(msg.content)), transcript };
}

/** Maps the model's codes to real ids and checks the numbers. The draft goes back to the worker to confirm; AI never submits. */
export function resolveDraft(d: AiDraft, jobs: JobCtx[], transcript?: string): IntakeDraft {
  const warnings: string[] = [];
  const find = (jobCode: string | null, costCode: string | null) => {
    const job = jobCode ? jobs.find((j) => j.code.toLowerCase() === jobCode.toLowerCase()) : undefined;
    if (jobCode && !job) warnings.push(`No job with code "${jobCode}". Pick one.`);
    const cc = costCode ? job?.costCodes.find((c) => c.code.toLowerCase() === costCode.toLowerCase()) : undefined;
    return { jobId: job?._id?.toHexString() ?? null, costCodeId: cc?._id?.toHexString() ?? null };
  };
  const hhmm = (t: string | null) => (t && /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : null);
  const start = hhmm(d.start), end = hhmm(d.end);
  const breakMinutes = d.breakMinutes == null ? null : Math.max(0, Math.round(d.breakMinutes));

  let allocations: IntakeDraft['allocations'] = [];
  if (d.kind === 'timecard') {
    allocations = d.allocations.map((a) => ({ ...find(a.jobCode, a.costCode), minutes: Math.round(a.hours * 60) }));
    if (start && end) {
      const total = shiftMinutes(start, end, breakMinutes ?? 0);
      // One job named: the whole shift goes to it, whatever hours the model guessed.
      if (allocations.length === 1) allocations[0]!.minutes = total;
      const split = allocations.reduce((s, a) => s + a.minutes, 0);
      if (allocations.length > 1 && split !== total) warnings.push(`Split adds up to ${fmtHours(split)} but the shift is ${fmtHours(total)}.`);
    } else warnings.push('Add start and end times.');
    if (allocations.some((a) => !a.costCodeId)) warnings.push('Pick a cost code for each job.');
  }

  const expense = d.kind === 'expense' && d.expense
    ? { amountCents: Math.round(d.expense.amount * 100), vendor: d.expense.vendor, ...find(d.expense.jobCode, d.expense.costCode) }
    : null;
  if (expense && !expense.costCodeId) warnings.push('Pick the job and cost code for this expense.');

  const jobId = d.kind === 'update' ? find(d.updateJobCode, null).jobId : null;
  const confidence = Math.min(1, Math.max(0, d.confidence));
  if (confidence < 0.6) warnings.push('Low confidence. Check every field.');

  return {
    kind: d.kind, workDate: d.workDate && /^\d{4}-\d{2}-\d{2}$/.test(d.workDate) ? d.workDate : null,
    start, end, breakMinutes, allocations, expense, jobId, note: d.note, confidence, transcript, warnings,
  };
}
