// Field-level extraction accuracy on labeled field notes: `npm run eval -w api` (needs OPENAI_API_KEY).
// A case's score is correct fields / expected fields; the report is the mean over all fields of all cases.
import { readFileSync } from 'node:fs';
import OpenAI from 'openai';
import { extractDraft, type AiDraft } from '../src/intake.ts';

type Expect = Partial<Omit<AiDraft, 'allocations'>> & { allocations?: [string, string, number][] };
const set = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')) as {
  today: string; worker: string; jobs: never[]; cases: { text: string; expect: Expect }[];
};

const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v);
function score(got: AiDraft, exp: Expect) {
  const misses: string[] = [];
  let total = 0;
  const check = (field: string, a: unknown, b: unknown) => {
    total++;
    if (norm(a) !== norm(b)) misses.push(`${field}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  };
  for (const k of ['kind', 'workDate', 'start', 'end', 'breakMinutes', 'updateJobCode'] as const)
    if (k in exp) check(k, got[k], exp[k]);
  if (exp.expense) for (const k of ['amount', 'vendor', 'jobCode', 'costCode'] as const) check(`expense.${k}`, got.expense?.[k], exp.expense[k]);
  if (exp.allocations) {
    // Each expected allocation is one field: right job, cost code and hours, in any order.
    for (const [job, code, hours] of exp.allocations) {
      const hit = got.allocations.some((a) => norm(a.jobCode) === norm(job) && norm(a.costCode) === norm(code) && Math.abs(a.hours - hours) < 0.01);
      check(`allocation ${job}/${code}`, hit ? 'ok' : JSON.stringify(got.allocations), 'ok');
    }
  }
  return { total, misses };
}

const openai = new OpenAI();
let fields = 0, wrong = 0;
for (const [i, c] of set.cases.entries()) {
  const { draft } = await extractDraft(openai, { text: c.text }, set);
  const { total, misses } = score(draft, c.expect);
  fields += total;
  wrong += misses.length;
  console.log(`${misses.length ? 'MISS' : ' ok '} #${i + 1} ${c.text}`);
  for (const m of misses) console.log(`       ${m}`);
}
console.log(`\n${set.cases.length} cases, ${fields} fields, accuracy ${(((fields - wrong) / fields) * 100).toFixed(1)}%`);
