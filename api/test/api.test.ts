// End-to-end over HTTP against a throwaway database on the local MongoDB (MONGO_URL, default localhost).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import Stripe from 'stripe';
import { connect } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { resolveDraft } from '../src/intake.ts';

const WH_SECRET = 'whsec_test';
const realStripe = new Stripe('sk_test_offline');
const transfers: { amount: number; key: string }[] = [];
let transferMode: 'ok' | 'refuse' | 'timeout' = 'ok';
const fakeStripe = {
  webhooks: realStripe.webhooks,
  customers: { create: async () => ({ id: 'cus_1' }) },
  invoices: {
    create: async () => ({ id: `in_${Date.now()}` }),
    finalizeInvoice: async (id: string) => ({ id, hosted_invoice_url: `https://invoice.stripe.com/i/${id}` }),
  },
  invoiceItems: { create: async () => ({}) },
  transfers: {
    create: async (p: { amount: number }, o: { idempotencyKey: string }) => {
      if (transferMode === 'refuse') throw Object.assign(new Error('No such destination'), { statusCode: 400 });
      if (transferMode === 'timeout') throw new Error('Request timed out');
      // Stripe semantics: the same idempotency key returns the original transfer instead of a new one.
      const prior = transfers.findIndex((t) => t.key === o.idempotencyKey);
      if (prior >= 0) return { id: `tr_${prior}` };
      transfers.push({ amount: p.amount, key: o.idempotencyKey });
      return { id: `tr_${transfers.length - 1}` };
    },
  },
} as unknown as Stripe;

const dbName = `crewledger_test_${process.pid}`;
const { client, c } = await connect(process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017', dbName);
const app = createApp({ c, secret: 'x'.repeat(32), appUrl: 'http://test', stripe: fakeStripe, webhookSecret: WH_SECRET });
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

let admin: string, crew: string, crewId: string, job: any, job2: any, concrete: string, framing: string, otherJobCode: string;

before(async () => {
  admin = (await call('POST', '/auth/signup', undefined, { name: 'Dana', email: 'dana@a.test', password: 'password1', companyName: 'A Co' })).body.token;
  job = (await call('POST', '/jobs', admin, { code: 'A-1', name: 'Duplex', customerName: 'Hughes', customerEmail: 'h@x.test', budgetCents: 1_000_000 })).body;
  job2 = (await call('POST', '/jobs', admin, { code: 'A-2', name: 'Clinic', customerName: 'Clinic', budgetCents: 500_000 })).body;
  concrete = (await call('POST', `/jobs/${job._id}/cost-codes`, admin, { code: '03-300', name: 'Concrete', budgetCents: 400_000 })).body._id;
  framing = (await call('POST', `/jobs/${job._id}/cost-codes`, admin, { code: '06-100', name: 'Framing', budgetCents: 300_000 })).body._id;
  otherJobCode = (await call('POST', `/jobs/${job2._id}/cost-codes`, admin, { code: '09-200', name: 'Drywall', budgetCents: 100_000 })).body._id;
  crewId = (await call('POST', '/users', admin, { name: 'Marcus', email: 'marcus@a.test', password: 'password1', role: 'crew', hourlyRateCents: 4000 })).body._id;
  crew = (await call('POST', '/auth/login', undefined, { email: 'MARCUS@a.test', password: 'password1' })).body.token;
});

after(async () => {
  server.close();
  await client.db(dbName).dropDatabase();
  await client.close();
});

const nightShift = (allocations: unknown[]) => ({ kind: 'timecard', workDate: '2026-03-09', start: '22:00', end: '06:30', breakMinutes: 30, allocations });

test('auth: bad password, tampered token, crew limits', async () => {
  assert.equal((await call('POST', '/auth/login', undefined, { email: 'dana@a.test', password: 'wrongpass' })).status, 401);
  assert.equal((await call('GET', '/me', admin.slice(0, -2) + 'xx')).status, 401);
  assert.equal((await call('GET', '/rollups', crew)).status, 403);
  assert.equal((await call('POST', '/users', crew, { name: 'X', email: 'x@a.test', password: 'password1', role: 'admin', hourlyRateCents: 0 })).status, 403);
  assert.equal((await call('GET', '/me', admin)).body.user.passwordHash, undefined);
});

test('night shift split across two cost codes, priced at the rate when submitted', async () => {
  const bad = await call('POST', '/submissions', crew, nightShift([{ jobId: job._id, costCodeId: concrete, minutes: 300 }]));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /shift is 8h 00m/);

  const wrongJob = await call('POST', '/submissions', crew, nightShift([{ jobId: job._id, costCodeId: otherJobCode, minutes: 480 }]));
  assert.equal(wrongJob.status, 400);

  const ok = await call('POST', '/submissions', crew, nightShift([
    { jobId: job._id, costCodeId: concrete, minutes: 300 },
    { jobId: job._id, costCodeId: framing, minutes: 180 },
  ]));
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.body.lines.map((l: any) => l.costCents), [20000, 12000]); // $40/h

  await call('PATCH', `/users/${crewId}`, admin, { hourlyRateCents: 9900 }); // raise after the fact
  const rollup = (await call('GET', `/rollups?jobId=${job._id}`, admin)).body[0];
  assert.equal(rollup.pendingCents, 32000); // still the old rate
  assert.equal(rollup.approvedCents, 0);
  await call('PATCH', `/users/${crewId}`, admin, { hourlyRateCents: 4000 });
});

test('a retried submit with the same Idempotency-Key is stored once', async () => {
  const body = { kind: 'expense', workDate: '2026-03-09', jobId: job._id, costCodeId: concrete, amountCents: 12_345, vendor: 'Desert Lumber' };
  const h = { 'Idempotency-Key': 'phone-retry-1' };
  const a = await call('POST', '/submissions', crew, body, h);
  const b = await call('POST', '/submissions', crew, body, h);
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(a.body._id, b.body._id);
  assert.equal(await c.submissions.countDocuments({ clientKey: 'phone-retry-1' }), 1);
});

test('review: approve moves spend, double review and self review are refused', async () => {
  const list = (await call('GET', '/submissions?status=submitted', admin)).body;
  for (const s of list) assert.equal((await call('POST', `/submissions/${s._id}/review`, admin, { action: 'approve' })).status, 200);
  const again = await call('POST', `/submissions/${list[0]._id}/review`, admin, { action: 'reject', reason: 'no' });
  assert.equal(again.status, 409);
  assert.equal((await call('POST', `/submissions/${list[0]._id}/review`, crew, { action: 'approve' })).status, 403);

  const own = (await call('POST', '/submissions', admin, { kind: 'update', workDate: '2026-03-09', jobId: job._id, note: 'Walked site' })).body;
  assert.equal((await call('POST', `/submissions/${own._id}/review`, admin, { action: 'approve' })).status, 403);
  assert.equal((await call('POST', `/submissions/${own._id}/review`, admin, { action: 'reject' })).status, 400); // reason required

  const r = (await call('GET', `/rollups?jobId=${job._id}`, admin)).body[0];
  assert.equal(r.approvedCents, 32000 + 12_345);
  assert.equal(r.pendingCents, 0);
  assert.equal(r.minutes, 480);
  assert.equal(r.costCodes.find((x: any) => x._id === concrete).approvedCents, 20000 + 12_345);
});

test('tenants are isolated', async () => {
  const other = (await call('POST', '/auth/signup', undefined, { name: 'Eve', email: 'eve@b.test', password: 'password1', companyName: 'B Co' })).body.token;
  assert.deepEqual((await call('GET', '/jobs', other)).body, []);
  assert.deepEqual((await call('GET', '/submissions', other)).body, []);
  const s = (await call('GET', '/submissions', admin)).body[0];
  assert.equal((await call('POST', `/submissions/${s._id}/review`, other, { action: 'approve' })).status, 404);
  const steal = await call('POST', '/submissions', other, { kind: 'update', workDate: '2026-03-09', jobId: job._id, note: 'x' });
  assert.equal(steal.status, 400);
  assert.equal((await call('POST', '/payruns', other, { userId: crewId })).status, 404);
});

test('stripe webhook: a replayed invoice.paid marks the invoice paid exactly once', async () => {
  const inv = (await call('POST', '/invoices', admin, { jobId: job._id, amountCents: 250_000, description: 'Progress #1' })).body;
  assert.match(inv.payUrl, /^https:\/\/invoice\.stripe\.com/);

  const deliver = async (eventId: string, amountPaid: number, secret = WH_SECRET) => {
    const payload = JSON.stringify({
      id: eventId, object: 'event', type: 'invoice.paid', created: 1_770_000_000,
      data: { object: { id: inv.stripeInvoiceId, object: 'invoice', amount_paid: amountPaid, metadata: { invoiceId: inv._id } } },
    });
    const sig = realStripe.webhooks.generateTestHeaderString({ payload, secret });
    return call('POST', '/stripe/webhook', undefined, payload, { 'stripe-signature': sig });
  };

  assert.equal((await deliver('evt_1', 250_000, 'whsec_wrong')).status, 400);
  assert.deepEqual((await deliver('evt_1', 250_000)).body, { received: true });
  assert.deepEqual((await deliver('evt_1', 250_000)).body, { received: true, duplicate: true });
  await deliver('evt_2', 999_999); // different event id, same invoice: the status guard holds

  const stored = await c.invoices.findOne({ stripeInvoiceId: inv.stripeInvoiceId });
  assert.equal(stored?.status, 'paid');
  assert.equal(stored?.amountPaidCents, 250_000);
  const r = (await call('GET', `/rollups?jobId=${job._id}`, admin)).body[0];
  assert.equal(r.collectedCents, 250_000);
});

test('pay runs: concurrent clicks never pay a timecard twice; refusals release, timeouts hold', async () => {
  assert.equal((await call('POST', '/payruns', admin, { userId: crewId })).status, 400); // no Stripe account yet
  await call('PATCH', `/users/${crewId}`, admin, { stripeAccountId: 'acct_123' });
  const owed = (await call('GET', '/users', admin)).body.find((u: any) => u._id === crewId).owedCents;
  assert.equal(owed, 32000 + 12_345);

  transferMode = 'refuse';
  assert.equal((await call('POST', '/payruns', admin, { userId: crewId })).status, 502);
  assert.equal((await call('GET', '/users', admin)).body.find((u: any) => u._id === crewId).owedCents, owed); // released

  transferMode = 'ok';
  const results = await Promise.all([1, 2, 3].map(() => call('POST', '/payruns', admin, { userId: crewId })));
  assert.ok(results.some((r) => r.status === 201));
  assert.equal(transfers.reduce((s, t) => s + t.amount, 0), owed); // all of it, exactly once
  assert.equal(await c.submissions.countDocuments({ userId: { $exists: true }, status: 'paid' }), 2);
  assert.equal((await call('POST', '/payruns', admin, { userId: crewId })).status, 409);

  // Timeout: money may have moved, so the run stays pending and its work stays claimed.
  const s = (await call('POST', '/submissions', crew, nightShift([{ jobId: job._id, costCodeId: framing, minutes: 480 }]))).body;
  await call('POST', `/submissions/${s._id}/review`, admin, { action: 'approve' });
  transferMode = 'timeout';
  const t = await call('POST', '/payruns', admin, { userId: crewId });
  assert.equal(t.status, 502);
  const pending = await c.payRuns.findOne({ status: 'pending' });
  assert.ok(pending);
  assert.equal((await call('POST', '/payruns', admin, { userId: crewId })).status, 409); // still claimed
  transferMode = 'ok';
  const retried = await call('POST', `/payruns/${pending!._id}/retry`, admin);
  assert.equal(retried.body.status, 'paid');
  assert.equal(transfers.at(-1)!.amount, 32000);
});

test('AI draft resolution maps codes and fixes a single-job shift', () => {
  const jobs = [{ _id: { toHexString: () => 'j1' }, code: 'MR-101', name: 'Duplex', costCodes: [{ _id: { toHexString: () => 'c1' }, code: '03-300', name: 'Concrete' }] }];
  const d = resolveDraft({
    kind: 'timecard', workDate: '2026-03-09', start: '07:00', end: '15:30', breakMinutes: 30,
    allocations: [{ jobCode: 'mr-101', costCode: '03-300', hours: 7 }], expense: null, updateJobCode: null, note: null, confidence: 0.9,
  }, jobs);
  assert.deepEqual(d.allocations, [{ jobId: 'j1', costCodeId: 'c1', minutes: 480 }]);
  assert.deepEqual(d.warnings, []);
  const x = resolveDraft({
    kind: 'expense', workDate: '2026-03-09', start: null, end: null, breakMinutes: null, allocations: [],
    expense: { amount: 84.37, vendor: 'Desert Lumber', jobCode: 'NOPE', costCode: null }, updateJobCode: null, note: null, confidence: 0.4,
  }, jobs);
  assert.equal(x.expense?.amountCents, 8437);
  assert.equal(x.warnings.length, 3);
});
