import express, { type Express, type RequestHandler } from 'express';
import { ObjectId } from 'mongodb';
import type Stripe from 'stripe';
import { InvoiceInput, PayRunInput } from '@crewledger/shared';
import { fail, oid, type Deps } from './app.ts';

/**
 * Money paths. Customer billing goes through Stripe Invoicing (the hosted link never expires, unlike Checkout);
 * crew payouts go out as Stripe Connect transfers. Both are written so a retry or replay can't move money twice.
 */
export function billingRoutes(app: Express, d: Deps, office: RequestHandler) {
  const { c } = d;
  const stripe = () => d.stripe ?? fail(503, 'Stripe is not configured. Set STRIPE_SECRET_KEY on the server.');

  // ---------- webhook: raw body for signature check ----------

  app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    let event: Stripe.Event;
    try {
      event = stripe().webhooks.constructEvent(req.body, req.get('stripe-signature') ?? '', d.webhookSecret ?? '');
    } catch {
      return fail(400, 'Bad signature');
    }
    if (await c.stripeEvents.findOne({ _id: event.id })) return res.json({ received: true, duplicate: true });

    if (event.type === 'invoice.paid') {
      const inv = event.data.object;
      const id = inv.metadata?.invoiceId;
      // Guarded on status 'open': even a new event id for the same invoice can't apply twice.
      if (id && /^[a-f\d]{24}$/.test(id))
        await c.invoices.updateOne(
          { _id: new ObjectId(id), stripeInvoiceId: inv.id, status: 'open' },
          { $set: { status: 'paid', amountPaidCents: inv.amount_paid, paidAt: new Date(event.created * 1000) } },
        );
    }
    // Logged after the (idempotent) update, so a crash mid-way gets fixed by Stripe's retry instead of skipped.
    await c.stripeEvents.insertOne({ _id: event.id, type: event.type, receivedAt: new Date() }).catch((e) => {
      if (e.code !== 11000) throw e;
    });
    res.json({ received: true });
  });

  app.use('/api/invoices', express.json());
  app.use('/api/payruns', express.json());

  // ---------- customer invoices ----------

  app.get('/api/invoices', office, async (req, res) => {
    const filter = { companyId: req.user.companyId, ...(req.query.jobId ? { jobId: oid(req.query.jobId) } : {}) };
    res.json(await c.invoices.find(filter).sort({ createdAt: -1 }).limit(200).toArray());
  });

  app.post('/api/invoices', office, async (req, res) => {
    const b = InvoiceInput.parse(req.body);
    const s = stripe();
    const job = await c.jobs.findOne({ _id: oid(b.jobId), companyId: req.user.companyId });
    if (!job) fail(404, 'Job not found');
    if (!job!.customerEmail) fail(400, 'Add a customer email to the job first');

    const _id = new ObjectId();
    const key = (step: string) => ({ idempotencyKey: `${step}-${_id}` });
    let customer = job!.stripeCustomerId;
    if (!customer) {
      customer = (await s.customers.create({ email: job!.customerEmail, name: job!.customerName }, key('customer'))).id;
      await c.jobs.updateOne({ _id: job!._id }, { $set: { stripeCustomerId: customer } });
    }
    const draft = await s.invoices.create(
      { customer, collection_method: 'send_invoice', days_until_due: 30, metadata: { invoiceId: _id.toHexString() } },
      key('invoice'),
    );
    await s.invoiceItems.create(
      { customer, invoice: draft.id, amount: b.amountCents, currency: 'usd', description: `${job!.code} ${job!.name}: ${b.description}` },
      key('item'),
    );
    const final = await s.invoices.finalizeInvoice(draft.id!, {}, key('finalize'));

    const doc = {
      _id, companyId: req.user.companyId, jobId: job!._id, amountCents: b.amountCents, description: b.description,
      status: 'open' as const, stripeInvoiceId: final.id!, payUrl: final.hosted_invoice_url!, createdAt: new Date(),
    };
    await c.invoices.insertOne(doc);
    res.status(201).json(doc);
  });

  // ---------- crew payouts ----------

  app.get('/api/payruns', office, async (req, res) => {
    res.json(await c.payRuns.find({ companyId: req.user.companyId }, { projection: { submissionIds: 0 } }).sort({ createdAt: -1 }).limit(200).toArray());
  });

  /**
   * Pays a worker everything approved and not yet paid. Submissions are claimed first with a conditional update,
   * so a double click or a second office user can't put the same timecard in two pay runs.
   * If the process dies after Stripe succeeds, the claim stays and the run stays 'pending': nothing is paid twice,
   * and the run shows up for a person to reconcile.
   */
  app.post('/api/payruns', office, async (req, res) => {
    const { userId } = PayRunInput.parse(req.body);
    const s = stripe();
    const companyId = req.user.companyId;
    const worker = await c.users.findOne({ _id: oid(userId), companyId });
    if (!worker) fail(404, 'Worker not found');
    if (!worker!.stripeAccountId) fail(400, `${worker!.name} has no Stripe account connected`);

    const payRunId = new ObjectId();
    await c.submissions.updateMany(
      { companyId, userId: worker!._id, status: 'approved', kind: { $in: ['timecard', 'expense'] }, payRunId: { $exists: false } },
      { $set: { payRunId } },
    );
    const claimed = await c.submissions.find({ payRunId }, { projection: { lines: 1 } }).toArray();
    const amountCents = claimed.reduce((sum, x) => sum + x.lines.reduce((a, l) => a + l.costCents, 0), 0);
    if (!claimed.length || amountCents <= 0) {
      await c.submissions.updateMany({ payRunId }, { $unset: { payRunId: '' } });
      return fail(409, 'Nothing approved to pay');
    }

    const run = {
      _id: payRunId, companyId, userId: worker!._id, amountCents, submissionIds: claimed.map((x) => x._id),
      status: 'pending' as const, createdAt: new Date(),
    };
    await c.payRuns.insertOne(run);
    res.status(201).json(await send(s, run, worker!.stripeAccountId!));
  });

  /** Re-sends a run left 'pending' by a timeout. Same idempotency key, so Stripe returns the original transfer if it went through. */
  // ponytail: Stripe keeps idempotency keys 24h; past that, check the dashboard before retrying.
  app.post('/api/payruns/:id/retry', office, async (req, res) => {
    const run = await c.payRuns.findOne({ _id: oid(req.params.id), companyId: req.user.companyId, status: 'pending' });
    if (!run) fail(404, 'No pending pay run with that id');
    const worker = await c.users.findOne({ _id: run!.userId });
    res.json(await send(stripe(), run!, worker!.stripeAccountId!));
  });

  async function send(s: Stripe, run: { _id: ObjectId; amountCents: number }, destination: string) {
    const payRunId = run._id;
    try {
      const transfer = await s.transfers.create(
        { amount: run.amountCents, currency: 'usd', destination, transfer_group: `payrun-${payRunId}`, metadata: { payRunId: payRunId.toHexString() } },
        { idempotencyKey: `payrun-${payRunId}` },
      );
      await c.submissions.updateMany({ payRunId }, { $set: { status: 'paid' } });
      await c.payRuns.updateOne({ _id: payRunId }, { $set: { status: 'paid', stripeTransferId: transfer.id }, $unset: { error: '' } });
      return { ...run, status: 'paid', stripeTransferId: transfer.id };
    } catch (e) {
      const error = (e as Error).message;
      const status = (e as { statusCode?: number }).statusCode ?? 0;
      if (status >= 400 && status < 500) {
        // Stripe definitely refused: release the claim so the work can be paid in a later run.
        await c.submissions.updateMany({ payRunId }, { $unset: { payRunId: '' } });
        await c.payRuns.updateOne({ _id: payRunId }, { $set: { status: 'failed', error } });
        return fail(502, `Stripe refused the transfer: ${error}`);
      }
      // Timeout or 5xx: the money may have moved. Keep the claim, leave it pending for a safe retry.
      await c.payRuns.updateOne({ _id: payRunId }, { $set: { error } });
      return fail(502, `Stripe did not confirm the transfer. Pay run ${payRunId} is pending; retry it.`);
    }
  }
}
