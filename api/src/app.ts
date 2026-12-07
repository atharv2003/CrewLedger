import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Binary, ObjectId } from 'mongodb';
import { ZodError } from 'zod';
import type Stripe from 'stripe';
import type OpenAI from 'openai';
import {
  CostCodeInput, IntakeInput, JobInput, JobPatch, LoginInput, ReviewInput, SignupInput, SubmissionInput,
  UserInput, UserPatch, laborCents, type Role,
} from '@crewledger/shared';
import type { Collections, LineDoc, SubmissionDoc, UserDoc } from './db.ts';
import { checkPassword, hashPassword, signToken, verifyToken } from './auth.ts';
import { billingRoutes } from './billing.ts';
import { extractDraft, resolveDraft } from './intake.ts';

export interface Deps {
  c: Collections;
  secret: string;
  appUrl: string;
  stripe?: Stripe | null;
  webhookSecret?: string;
  openai?: OpenAI | null;
}

declare global {
  namespace Express { interface Request { user: UserDoc } }
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const fail = (status: number, message: string): never => { throw new HttpError(status, message); };
export const oid = (s: unknown) => (typeof s === 'string' && /^[a-f\d]{24}$/i.test(s) ? new ObjectId(s) : fail(400, 'Invalid id'));
export const publicUser = ({ passwordHash: _, ...u }: UserDoc) => u;
const todayISO = () => new Date().toISOString().slice(0, 10);

export function createApp(d: Deps) {
  const { c } = d;
  const app = express();
  app.disable('x-powered-by');
  // Bearer tokens, no cookies: any origin may call, there is no ambient credential to ride on.
  app.use((req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, content-type, idempotency-key',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  const auth = (...roles: Role[]) => async (req: Request, _res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    const uid = token ? verifyToken(token, d.secret) : null;
    const user = uid && /^[a-f\d]{24}$/.test(uid) ? await c.users.findOne({ _id: new ObjectId(uid) }) : null;
    if (!user) return fail(401, 'Please sign in again');
    if (roles.length && !roles.includes(user.role)) return fail(403, 'Your role cannot do that');
    req.user = user;
    next();
  };
  const office = auth('office', 'admin');
  const big = express.json({ limit: '16mb' }); // photos and voice notes arrive as base64

  // Routes that need a raw or large body are registered before the default 1 MB JSON parser.
  billingRoutes(app, d, office);
  app.post('/api/intake', auth(), big, async (req, res) => {
    if (!d.openai) fail(503, 'AI intake is off. Set OPENAI_API_KEY on the server.');
    const input = IntakeInput.parse(req.body);
    const jobs = await jobsWithCodes(req.user.companyId, true);
    const ctx = { today: input.localDate ?? todayISO(), worker: req.user.name, jobs };
    const { draft, transcript } = await extractDraft(d.openai!, input, ctx);
    res.json(resolveDraft(draft, jobs, transcript));
  });
  app.post('/api/submissions', auth(), big, async (req, res) => {
    const input = SubmissionInput.parse(req.body);
    const u = req.user;
    const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    if (input.workDate > tomorrow) fail(400, 'Work date is in the future');

    // Every job and cost code must belong to this company, and each cost code to its job.
    const refs =
      input.kind === 'timecard' ? input.allocations
      : input.kind === 'expense' ? [input]
      : [{ jobId: input.jobId, costCodeId: undefined }];
    const jobIds = [...new Set(refs.map((r) => r.jobId))].map(oid);
    const activeJobs = await c.jobs.countDocuments({ _id: { $in: jobIds }, companyId: u.companyId, status: 'active' });
    if (activeJobs !== jobIds.length) fail(400, 'Unknown or closed job');
    const codeIds = refs.flatMap((r) => (r.costCodeId ? [oid(r.costCodeId)] : []));
    const codes = await c.costCodes.find({ _id: { $in: codeIds }, companyId: u.companyId }).toArray();
    for (const r of refs) {
      if (r.costCodeId && !codes.some((cc) => cc._id.equals(r.costCodeId!) && cc.jobId.equals(r.jobId)))
        fail(400, 'That cost code is not on that job');
    }

    let lines: LineDoc[];
    let extra: Partial<SubmissionDoc> = {};
    if (input.kind === 'timecard') {
      lines = input.allocations.map((a) => ({
        jobId: oid(a.jobId), costCodeId: oid(a.costCodeId), minutes: a.minutes, costCents: laborCents(a.minutes, u.hourlyRateCents),
      }));
      extra = { start: input.start, end: input.end, breakMinutes: input.breakMinutes, rateCents: u.hourlyRateCents };
    } else if (input.kind === 'expense') {
      lines = [{ jobId: oid(input.jobId), costCodeId: oid(input.costCodeId), costCents: input.amountCents }];
      extra = { amountCents: input.amountCents, vendor: input.vendor };
      if (input.receiptBase64) extra.receipt = new Binary(Buffer.from(input.receiptBase64, 'base64'));
    } else {
      lines = [{ jobId: oid(input.jobId), costCodeId: null, costCents: 0 }];
    }

    const clientKey = req.get('Idempotency-Key')?.slice(0, 100);
    const doc: SubmissionDoc = {
      _id: new ObjectId(), companyId: u.companyId, userId: u._id, kind: input.kind, status: 'submitted',
      workDate: input.workDate, source: input.source, note: input.note, lines, createdAt: new Date(), ...extra,
      ...(clientKey && { clientKey }),
    };
    try {
      await c.submissions.insertOne(doc);
    } catch (e) {
      // Same Idempotency-Key from the same worker: it's a retry, hand back the original.
      if ((e as { code?: number }).code === 11000 && clientKey) {
        const prior = await c.submissions.findOne({ userId: u._id, clientKey }, { projection: { receipt: 0 } });
        return res.status(200).json(prior);
      }
      throw e;
    }
    const { receipt, ...out } = doc;
    res.status(201).json({ ...out, hasReceipt: !!receipt });
  });

  app.use(express.json());

  // ---------- auth + users ----------

  const failures = new Map<string, { n: number; until: number }>();
  // ponytail: in-process login throttle, move to Redis when running more than one API instance.
  const throttled = (email: string) => (failures.get(email)?.until ?? 0) > Date.now();
  const recordFailure = (email: string) => {
    const f = failures.get(email) ?? { n: 0, until: 0 };
    f.n += 1;
    if (f.n >= 10) Object.assign(f, { n: 0, until: Date.now() + 15 * 60_000 });
    failures.set(email, f);
  };

  const session = (u: UserDoc) => ({ token: signToken(u._id.toHexString(), d.secret), user: publicUser(u) });

  app.post('/api/auth/signup', async (req, res) => {
    const b = SignupInput.parse(req.body);
    if (await c.users.findOne({ email: b.email })) fail(409, 'That email already has an account');
    const companyId = new ObjectId();
    await c.companies.insertOne({ _id: companyId, name: b.companyName, createdAt: new Date() });
    const user: UserDoc = {
      _id: new ObjectId(), companyId, name: b.name, email: b.email, passwordHash: hashPassword(b.password),
      role: 'admin', hourlyRateCents: 0, createdAt: new Date(),
    };
    await c.users.insertOne(user);
    res.status(201).json(session(user));
  });

  app.post('/api/auth/login', async (req, res) => {
    const b = LoginInput.parse(req.body);
    if (throttled(b.email)) fail(429, 'Too many attempts. Try again in 15 minutes.');
    const u = await c.users.findOne({ email: b.email });
    if (!u || !checkPassword(b.password, u.passwordHash)) {
      recordFailure(b.email);
      fail(401, 'Wrong email or password');
    }
    failures.delete(b.email);
    res.json(session(u!));
  });

  app.get('/api/me', auth(), async (req, res) => {
    const company = await c.companies.findOne({ _id: req.user.companyId });
    res.json({ user: publicUser(req.user), company });
  });

  app.get('/api/users', office, async (req, res) => {
    const companyId = req.user.companyId;
    const [users, owed] = await Promise.all([
      c.users.find({ companyId }).sort({ name: 1 }).toArray(),
      c.submissions.aggregate<{ _id: ObjectId; owedCents: number }>([
        { $match: { companyId, status: 'approved', kind: { $in: ['timecard', 'expense'] }, payRunId: { $exists: false } } },
        { $group: { _id: '$userId', owedCents: { $sum: { $sum: '$lines.costCents' } } } },
      ]).toArray(),
    ]);
    res.json(users.map((u) => ({ ...publicUser(u), owedCents: owed.find((o) => o._id.equals(u._id))?.owedCents ?? 0 })));
  });

  app.post('/api/users', office, async (req, res) => {
    const b = UserInput.parse(req.body);
    if (b.role !== 'crew' && req.user.role !== 'admin') fail(403, 'Only admins can add office users');
    const user: UserDoc = {
      _id: new ObjectId(), companyId: req.user.companyId, name: b.name, email: b.email, passwordHash: hashPassword(b.password),
      role: b.role, hourlyRateCents: b.hourlyRateCents, createdAt: new Date(),
    };
    await c.users.insertOne(user); // unique email index turns a duplicate into a 409
    res.status(201).json(publicUser(user));
  });

  app.patch('/api/users/:id', auth('admin'), async (req, res) => {
    const patch = UserPatch.parse(req.body);
    const _id = oid(req.params.id);
    if (_id.equals(req.user._id) && patch.role && patch.role !== 'admin') fail(400, "You can't demote yourself");
    const u = await c.users.findOneAndUpdate({ _id, companyId: req.user.companyId }, { $set: patch }, { returnDocument: 'after' });
    res.json(publicUser(u ?? fail(404, 'User not found')));
  });

  // ---------- jobs + cost codes ----------

  async function jobsWithCodes(companyId: ObjectId, activeOnly: boolean) {
    const jobs = await c.jobs.find({ companyId, ...(activeOnly && { status: 'active' as const }) }).sort({ status: 1, code: 1 }).toArray();
    const codes = await c.costCodes.find({ jobId: { $in: jobs.map((j) => j._id) } }).sort({ code: 1 }).toArray();
    return jobs.map(({ stripeCustomerId: _, ...j }) => ({ ...j, costCodes: codes.filter((cc) => cc.jobId.equals(j._id)) }));
  }

  app.get('/api/jobs', auth(), async (req, res) => {
    res.json(await jobsWithCodes(req.user.companyId, req.user.role === 'crew'));
  });

  app.post('/api/jobs', office, async (req, res) => {
    const b = JobInput.parse(req.body);
    const job = { _id: new ObjectId(), companyId: req.user.companyId, ...b, status: 'active' as const, createdAt: new Date() };
    await c.jobs.insertOne(job);
    res.status(201).json({ ...job, costCodes: [] });
  });

  app.patch('/api/jobs/:id', office, async (req, res) => {
    const patch = JobPatch.parse(req.body);
    const job = await c.jobs.findOneAndUpdate({ _id: oid(req.params.id), companyId: req.user.companyId }, { $set: patch }, { returnDocument: 'after' });
    res.json(job ?? fail(404, 'Job not found'));
  });

  app.post('/api/jobs/:id/cost-codes', office, async (req, res) => {
    const b = CostCodeInput.parse(req.body);
    const jobId = oid(req.params.id);
    if (!(await c.jobs.findOne({ _id: jobId, companyId: req.user.companyId }))) fail(404, 'Job not found');
    const cc = { _id: new ObjectId(), companyId: req.user.companyId, jobId, ...b };
    await c.costCodes.insertOne(cc);
    res.status(201).json(cc);
  });

  /** Live spend per job and cost code. Computed from submissions on read, so it can never drift from them. */
  // ponytail: one aggregation per request; fine at thousands of submissions, materialize per job past ~1M lines.
  app.get('/api/rollups', office, async (req, res) => {
    const companyId = req.user.companyId;
    const jobs = await jobsWithCodes(companyId, false);
    const only = req.query.jobId ? jobs.filter((j) => j._id.equals(oid(req.query.jobId))) : jobs;
    const ids = only.map((j) => j._id);
    const [rows, billed] = await Promise.all([
      c.submissions.aggregate<{ _id: { jobId: ObjectId; costCodeId: ObjectId | null }; approvedCents: number; pendingCents: number; minutes: number }>([
        { $match: { companyId, status: { $in: ['submitted', 'approved', 'paid'] }, 'lines.jobId': { $in: ids } } },
        { $unwind: '$lines' },
        { $match: { 'lines.jobId': { $in: ids } } },
        { $set: { pending: { $eq: ['$status', 'submitted'] } } },
        {
          $group: {
            _id: { jobId: '$lines.jobId', costCodeId: '$lines.costCodeId' },
            approvedCents: { $sum: { $cond: ['$pending', 0, '$lines.costCents'] } },
            pendingCents: { $sum: { $cond: ['$pending', '$lines.costCents', 0] } },
            minutes: { $sum: { $cond: ['$pending', 0, { $ifNull: ['$lines.minutes', 0] }] } },
          },
        },
      ]).toArray(),
      c.invoices.aggregate<{ _id: ObjectId; billedCents: number; collectedCents: number }>([
        { $match: { companyId, jobId: { $in: ids } } },
        { $group: { _id: '$jobId', billedCents: { $sum: '$amountCents' }, collectedCents: { $sum: { $ifNull: ['$amountPaidCents', 0] } } } },
      ]).toArray(),
    ]);
    const sum = (rs: typeof rows) => ({
      approvedCents: rs.reduce((s, r) => s + r.approvedCents, 0),
      pendingCents: rs.reduce((s, r) => s + r.pendingCents, 0),
      minutes: rs.reduce((s, r) => s + r.minutes, 0),
    });
    res.json(only.map((j) => {
      const jobRows = rows.filter((r) => r._id.jobId.equals(j._id));
      const b = billed.find((x) => x._id.equals(j._id));
      return {
        ...j,
        ...sum(jobRows),
        costCodes: j.costCodes.map((cc) => ({ ...cc, ...sum(jobRows.filter((r) => r._id.costCodeId?.equals(cc._id))) })),
        billedCents: b?.billedCents ?? 0,
        collectedCents: b?.collectedCents ?? 0,
      };
    }));
  });

  // ---------- submissions ----------

  app.get('/api/submissions', auth(), async (req, res) => {
    const q = req.query;
    const match: Record<string, unknown> = { companyId: req.user.companyId };
    if (req.user.role === 'crew') match.userId = req.user._id;
    if (typeof q.status === 'string') match.status = q.status;
    if (q.jobId) match['lines.jobId'] = oid(q.jobId);
    const limit = Math.min(Number(q.limit) || 100, 500);
    res.json(await c.submissions.aggregate([
      { $match: match },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
      { $set: { hasReceipt: { $ne: [{ $type: '$receipt' }, 'missing'] } } },
      { $project: { receipt: 0, clientKey: 0 } },
      { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'u', pipeline: [{ $project: { name: 1 } }] } },
      { $set: { userName: { $first: '$u.name' } } },
      { $project: { u: 0 } },
    ]).toArray());
  });

  app.get('/api/submissions/:id/receipt', auth(), async (req, res) => {
    const filter = { _id: oid(req.params.id), companyId: req.user.companyId, ...(req.user.role === 'crew' && { userId: req.user._id }) };
    const s = await c.submissions.findOne(filter, { projection: { receipt: 1 } });
    if (!s?.receipt) fail(404, 'No receipt');
    res.type('image/jpeg').set('Cache-Control', 'private, max-age=86400').send(Buffer.from(s!.receipt!.buffer));
  });

  app.post('/api/submissions/:id/review', office, async (req, res) => {
    const { action, reason } = ReviewInput.parse(req.body);
    const _id = oid(req.params.id);
    const scope = { _id, companyId: req.user.companyId };
    // Conditional update: only a still-submitted entry moves, so two reviewers can't both act on it.
    const s = await c.submissions.findOneAndUpdate(
      { ...scope, status: 'submitted', userId: { $ne: req.user._id } },
      { $set: { status: action === 'approve' ? 'approved' : 'rejected', reviewedBy: req.user._id, reviewedAt: new Date(), ...(reason && { rejectReason: reason }) } },
      { returnDocument: 'after', projection: { receipt: 0 } },
    );
    if (s) return res.json(s);
    const existing = await c.submissions.findOne(scope, { projection: { status: 1, userId: 1 } });
    if (!existing) fail(404, 'Submission not found');
    if (existing!.userId.equals(req.user._id)) fail(403, "You can't review your own submission");
    fail(409, `Already ${existing!.status}`);
  });

  // ---------- web app + errors ----------

  const web = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(web)) app.use(express.static(web));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const i = err.issues[0]!;
      return res.status(400).json({ error: i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message, issues: err.issues });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    const e = err as { code?: number; type?: string; status?: number };
    if (e.code === 11000) return res.status(409).json({ error: 'That already exists' });
    if (e.type === 'entity.too.large') return res.status(413).json({ error: 'Upload is too large' });
    if (e.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
    // Stripe (statusCode) and OpenAI (status) errors: an upstream said no, report it as such.
    const upstream = (err as { statusCode?: number }).statusCode ?? e.status;
    if (typeof upstream === 'number' && err instanceof Error) return res.status(502).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });

  return app;
}
