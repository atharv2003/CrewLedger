// Wipes the dev database and loads one fictional demo company. Demo data only; never point this at production.
import { ObjectId } from 'mongodb';
import { laborCents, shiftMinutes } from '@crewledger/shared';
import { connect, type SubmissionDoc } from './db.ts';
import { hashPassword } from './auth.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
const url = process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/crewledger';
const old = await connect(url);
await old.db.dropDatabase();
await old.client.close();
const { client, c } = await connect(url); // fresh indexes

let seed = 42; // deterministic, so the demo looks the same every time
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;

const companyId = new ObjectId();
await c.companies.insertOne({ _id: companyId, name: 'Mesa Ridge Builders (demo)', createdAt: new Date() });

const password = hashPassword('demo-password');
const person = (name: string, email: string, role: 'crew' | 'office' | 'admin', rate: number) => ({
  _id: new ObjectId(), companyId, name, email, passwordHash: password, role, hourlyRateCents: rate, createdAt: new Date(),
});
const admin = person('Dana Ortiz', 'admin@demo.test', 'admin', 0);
const office = person('Priya Shah', 'office@demo.test', 'office', 0);
const crew = [
  person('Marcus Reed', 'crew@demo.test', 'crew', 3850),
  person('Luis Romero', 'luis@demo.test', 'crew', 3400),
  person('Kayla Brooks', 'kayla@demo.test', 'crew', 4200),
  person('Tom Nguyen', 'tom@demo.test', 'crew', 2900),
  person('Ana Silva', 'ana@demo.test', 'crew', 3600),
];
await c.users.insertMany([admin, office, ...crew]);

const codeBook: Record<string, string> = {
  '01-100': 'General Conditions', '03-300': 'Concrete', '06-100': 'Rough Carpentry', '07-500': 'Roofing',
  '09-200': 'Drywall', '22-000': 'Plumbing', '26-000': 'Electrical', '31-200': 'Earthwork',
};
const jobSpecs = [
  ['MR-101', 'Alder St. Duplex', 'Hughes Family Trust', 6_000_000, ['01-100', '03-300', '06-100', '22-000', '26-000']],
  ['MR-102', 'Canyon View Clinic TI', 'Canyon View Health', 4_500_000, ['01-100', '09-200', '26-000', '22-000']],
  ['MR-103', 'Elm Park Retaining Wall', 'Elm Park HOA', 2_800_000, ['01-100', '31-200', '03-300']],
  ['MR-104', 'Ridgeway Kitchen Remodel', 'Patel Residence', 1_800_000, ['06-100', '09-200', '22-000', '26-000']],
  ['MR-105', 'Northgate Warehouse Reroof', 'Northgate Logistics LLC', 4_000_000, ['01-100', '07-500']],
  ['MR-099', 'Sunset Ave ADU', 'Okafor Residence', 3_000_000, ['03-300', '06-100', '09-200']],
] as const;
const jobs = jobSpecs.map(([code, name, customerName, budgetCents, codes]) => {
  const _id = new ObjectId();
  const costCodes = codes.map((cc, i) => ({
    _id: new ObjectId(), companyId, jobId: _id, code: cc, name: codeBook[cc]!,
    budgetCents: Math.round((budgetCents * (i === 0 ? 0.3 : 0.7 / (codes.length - 1))) / 100) * 100,
  }));
  return {
    job: {
      _id, companyId, code, name, customerName, customerEmail: `billing+${code.toLowerCase()}@example.com`, budgetCents,
      status: code === 'MR-099' ? ('closed' as const) : ('active' as const), createdAt: new Date(),
    },
    costCodes,
  };
});
await c.jobs.insertMany(jobs.map((j) => j.job));
await c.costCodes.insertMany(jobs.flatMap((j) => j.costCodes));
const active = jobs.filter((j) => j.job.status === 'active');

const vendors = ['Desert Lumber Supply', 'Valley Electric Supply', 'Southwest Plumbing Wholesale', 'Copper State Rentals', 'Mesa Fuel Stop'];
const notes = ['Poured footings on the east side.', 'Inspector signed off on rough plumbing.', 'Waiting on drywall delivery, moved to framing punch list.', 'Rain delay after 1pm.', 'Roof deck 60% done.'];
const iso = (d: Date) => d.toLocaleDateString('en-CA'); // local YYYY-MM-DD, the date a crew would write
const today = new Date();
const subs: SubmissionDoc[] = [];

for (let daysAgo = 45; daysAgo >= 0; daysAgo--) {
  const day = new Date(today.getTime() - daysAgo * 864e5);
  if (day.getDay() === 0) continue; // Sundays off
  const status = (): SubmissionDoc['status'] =>
    daysAgo <= 3 ? 'submitted' : rand() < 0.05 ? 'rejected' : daysAgo > 14 ? 'paid' : 'approved';
  const base = (userId: ObjectId) => ({
    _id: new ObjectId(), companyId, userId, workDate: iso(day), source: rand() < 0.35 ? ('ai' as const) : ('manual' as const),
    createdAt: new Date(day.getTime() + 17 * 3600e3), reviewedBy: daysAgo > 3 ? office._id : undefined,
  });

  for (const w of crew) {
    if (rand() < 0.2 || (day.getDay() === 6 && rand() < 0.8)) continue;
    const night = w.name === 'Tom Nguyen' && rand() < 0.3; // Tom covers night pours: these shifts cross midnight
    const [start, end, brk] = night ? ['22:00', '06:30', 30] : [pick(['06:00', '06:30', '07:00']), pick(['14:30', '15:30', '16:00']), 30];
    const total = shiftMinutes(start, end, brk);
    const j1 = pick(active);
    const split = rand() < 0.25; // a quarter of days are split across two jobs
    const j2 = split ? pick(active.filter((j) => j !== j1)) : j1;
    const first = split ? Math.round((total * (0.4 + rand() * 0.3)) / 15) * 15 : total;
    const parts = [[j1, first], ...(split ? [[j2, total - first]] : [])] as [typeof j1, number][];
    const s = status();
    subs.push({
      ...base(w._id), kind: 'timecard', status: s, start, end, breakMinutes: brk, rateCents: w.hourlyRateCents,
      lines: parts.map(([j, minutes]) => ({ jobId: j.job._id, costCodeId: pick(j.costCodes)._id, minutes, costCents: laborCents(minutes, w.hourlyRateCents) })),
      ...(s === 'rejected' && { rejectReason: 'Hours do not match the daily log' }),
    });
  }
  if (rand() < 0.6) {
    const j = pick(active);
    const amountCents = Math.round(2_000 + rand() * 60_000);
    subs.push({
      ...base(pick(crew)._id), kind: 'expense', status: status(), vendor: pick(vendors), amountCents,
      lines: [{ jobId: j.job._id, costCodeId: pick(j.costCodes)._id, costCents: amountCents }],
    });
  }
  if (rand() < 0.4) {
    const j = pick(active);
    subs.push({ ...base(pick(crew)._id), kind: 'update', status: daysAgo <= 3 ? 'submitted' : 'approved', note: pick(notes), lines: [{ jobId: j.job._id, costCodeId: null, costCents: 0 }] });
  }
}

// Paid work belongs to a pay run per worker, so the books reconcile.
for (const w of crew) {
  const paid = subs.filter((s) => s.userId.equals(w._id) && s.status === 'paid');
  if (!paid.length) continue;
  const _id = new ObjectId();
  paid.forEach((s) => (s.payRunId = _id));
  await c.payRuns.insertOne({
    _id, companyId, userId: w._id, submissionIds: paid.map((s) => s._id), status: 'paid', stripeTransferId: 'tr_demo_seed',
    amountCents: paid.reduce((t, s) => t + s.lines.reduce((a, l) => a + l.costCents, 0), 0), createdAt: new Date(today.getTime() - 14 * 864e5),
  });
}
await c.submissions.insertMany(subs, { ignoreUndefined: true });

const invoices = active.slice(0, 3).flatMap((j, i) => [
  { _id: new ObjectId(), companyId, jobId: j.job._id, amountCents: 800_000 + i * 150_000, description: 'Progress billing #1', status: 'paid' as const, amountPaidCents: 800_000 + i * 150_000, paidAt: new Date(today.getTime() - 20 * 864e5), stripeInvoiceId: `in_demo_${i}a`, payUrl: '', createdAt: new Date(today.getTime() - 30 * 864e5) },
  { _id: new ObjectId(), companyId, jobId: j.job._id, amountCents: 450_000 + i * 100_000, description: 'Progress billing #2', status: 'open' as const, stripeInvoiceId: `in_demo_${i}b`, payUrl: '', createdAt: new Date(today.getTime() - 5 * 864e5) },
]);
await c.invoices.insertMany(invoices);

console.log(`Seeded ${jobs.length} jobs, ${jobs.reduce((n, j) => n + j.costCodes.length, 0)} cost codes, ${subs.length} submissions.`);
console.log('Sign in: admin@demo.test / office@demo.test / crew@demo.test, password "demo-password"');
await client.close();
