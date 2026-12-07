// One source of truth for validation: the API enforces these, web and mobile reuse them for forms.
import { z } from 'zod';

// ---------- time + money (integers only: minutes and cents) ----------

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

/** Paid minutes for a shift. An end time at or before the start means the shift crossed midnight. */
// ponytail: wall-clock math, a shift spanning a DST switch is off by 60 min; store tz offsets if that matters.
export const shiftMinutes = (start: string, end: string, breakMinutes = 0) => {
  let span = toMinutes(end) - toMinutes(start);
  if (span <= 0) span += 24 * 60;
  return span - breakMinutes;
};

export const laborCents = (minutes: number, rateCents: number) => Math.round((minutes * rateCents) / 60);

export const fmtHours = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;

export const fmtMoney = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

// ---------- input schemas ----------

const id = z.string().regex(/^[a-f\d]{24}$/, 'Invalid id');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24h HH:MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const cents = z.number().int().nonnegative().max(1_000_000_000);
const name = z.string().trim().min(1).max(120);

export const Role = z.enum(['crew', 'office', 'admin']);
export type Role = z.infer<typeof Role>;
export const Source = z.enum(['manual', 'ai']);

export const LoginInput = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(8).max(200) });
export const SignupInput = LoginInput.extend({ name, companyName: name });
export const UserInput = LoginInput.extend({ name, role: Role, hourlyRateCents: cents });
export const UserPatch = z.object({
  role: Role.optional(),
  hourlyRateCents: cents.optional(),
  stripeAccountId: z.string().regex(/^acct_\w+$/, 'Stripe account ids start with acct_').nullable().optional(),
});

export const JobInput = z.object({
  code: z.string().trim().min(1).max(20),
  name,
  customerName: name,
  customerEmail: z.string().trim().email().optional(),
  budgetCents: cents,
});
export const JobPatch = JobInput.partial().extend({ status: z.enum(['active', 'closed']).optional() });
export const CostCodeInput = z.object({ code: z.string().trim().min(1).max(20), name, budgetCents: cents });

export const Allocation = z.object({ jobId: id, costCodeId: id, minutes: z.number().int().positive() });

export const TimecardInput = z
  .object({
    kind: z.literal('timecard'),
    workDate: isoDate,
    start: hhmm,
    end: hhmm,
    breakMinutes: z.number().int().min(0).max(600).default(0),
    allocations: z.array(Allocation).min(1).max(10),
    note: z.string().max(2000).optional(),
    source: Source.default('manual'),
  })
  .superRefine((t, ctx) => {
    const total = shiftMinutes(t.start, t.end, t.breakMinutes);
    if (total <= 0) return ctx.addIssue({ code: 'custom', path: ['breakMinutes'], message: 'Break is longer than the shift' });
    const split = t.allocations.reduce((s, a) => s + a.minutes, 0);
    if (split !== total)
      ctx.addIssue({ code: 'custom', path: ['allocations'], message: `Split adds up to ${fmtHours(split)} but the shift is ${fmtHours(total)}` });
  });

export const ExpenseInput = z.object({
  kind: z.literal('expense'),
  workDate: isoDate,
  jobId: id,
  costCodeId: id,
  amountCents: z.number().int().positive().max(10_000_000),
  vendor: name,
  note: z.string().max(2000).optional(),
  receiptBase64: z.string().max(4_000_000).optional(), // JPEG, ~3 MB decoded
  source: Source.default('manual'),
});

export const UpdateInput = z.object({
  kind: z.literal('update'),
  workDate: isoDate,
  jobId: id,
  note: z.string().trim().min(1).max(4000),
  source: Source.default('manual'),
});

export const SubmissionInput = z.discriminatedUnion('kind', [TimecardInput, ExpenseInput, UpdateInput]);
export type SubmissionInput = z.input<typeof SubmissionInput>;

export const ReviewInput = z
  .object({ action: z.enum(['approve', 'reject']), reason: z.string().trim().max(500).optional() })
  .refine((r) => r.action === 'approve' || !!r.reason, { path: ['reason'], message: 'Say why it was rejected' });

export const InvoiceInput = z.object({ jobId: id, amountCents: z.number().int().min(50), description: name });
export const PayRunInput = z.object({ userId: id });

export const IntakeInput = z
  .object({
    text: z.string().max(4000).optional(),
    imageBase64: z.string().max(8_000_000).optional(),
    audioBase64: z.string().max(12_000_000).optional(),
    audioMime: z.string().max(50).optional(),
    localDate: isoDate.optional(), // the worker's "today", so "yesterday" resolves in their timezone
  })
  .refine((i) => i.text || i.imageBase64 || i.audioBase64, 'Send text, a photo or a voice note');

// ---------- wire types (what the API returns) ----------

export type SubmissionStatus = 'submitted' | 'approved' | 'rejected' | 'paid';
export type Kind = 'timecard' | 'expense' | 'update';

export interface User { _id: string; name: string; email: string; role: Role; hourlyRateCents: number; stripeAccountId?: string | null }
export interface CostCode { _id: string; jobId: string; code: string; name: string; budgetCents: number }
export interface Job {
  _id: string; code: string; name: string; customerName: string; customerEmail?: string;
  budgetCents: number; status: 'active' | 'closed'; costCodes: CostCode[];
}
export interface Line { jobId: string; costCodeId: string | null; minutes?: number; costCents: number }
export interface Submission {
  _id: string; userId: string; userName?: string; kind: Kind; status: SubmissionStatus; workDate: string;
  source: 'manual' | 'ai'; note?: string; start?: string; end?: string; breakMinutes?: number; rateCents?: number;
  amountCents?: number; vendor?: string; hasReceipt?: boolean; lines: Line[];
  createdAt: string; reviewedAt?: string; rejectReason?: string;
}
export interface Spend { approvedCents: number; pendingCents: number; minutes: number }
export interface CostCodeRollup extends CostCode, Spend {}
export interface JobRollup extends Omit<Job, 'costCodes'>, Spend { costCodes: CostCodeRollup[]; billedCents: number; collectedCents: number }
export interface Invoice {
  _id: string; jobId: string; amountCents: number; description: string; status: 'open' | 'paid';
  payUrl?: string; paidAt?: string; createdAt: string;
}
export interface PayRun { _id: string; userId: string; amountCents: number; status: 'pending' | 'paid' | 'failed'; stripeTransferId?: string; error?: string; createdAt: string }
export interface IntakeDraft {
  kind: Kind; workDate: string | null; start: string | null; end: string | null; breakMinutes: number | null;
  allocations: { jobId: string | null; costCodeId: string | null; minutes: number }[];
  expense: { amountCents: number; vendor: string; jobId: string | null; costCodeId: string | null } | null;
  jobId: string | null; note: string | null; confidence: number; transcript?: string; warnings: string[];
}
