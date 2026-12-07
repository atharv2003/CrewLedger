# CrewLedger

Job costing, approvals and payments for contractors. Field crews submit timecards, expenses and job updates from their phones. The office approves them against live spend per job and cost code. Customers are billed through Stripe Invoicing, and crews are paid through Stripe Connect transfers. An OpenAI-powered intake step turns a voice note, a receipt photo or a typed note into a draft the worker confirms.

```
shared/   TypeScript + zod schemas and time/money math, used by all three apps
api/      Node + Express + MongoDB
web/      React (Vite): office dashboard, approvals, crew pay, invoices
mobile/   React Native (Expo): crew app with log, quick entry, history
```

## Run it

Requires Node 22+ and MongoDB on `localhost:27017` (or `docker run -d -p 27017:27017 mongo:8`).

```bash
npm install
cp .env.example .env          # set JWT_SECRET to 32+ random characters
npm run seed                  # wipes the dev DB and loads a demo company
npm run dev:api               # http://localhost:4000
npm run dev:web               # http://localhost:5173 (proxies /api)
npm run dev:mobile            # Expo; press w for web, or scan with Expo Go
```

Demo logins (password `demo-password`): `office@demo.test` or `admin@demo.test` for the web app, and `crew@demo.test` for the mobile app.
On a physical phone, set `EXPO_PUBLIC_API_URL=http://<your-LAN-IP>:4000` before `npm run dev:mobile`.

For production, run `npm run build`, then `npm start`. The API serves `web/dist`, so it deploys as a single service.

### Stripe (test mode)

Set `STRIPE_SECRET_KEY=sk_test_...`, then forward webhooks:

```bash
stripe listen --forward-to localhost:4000/api/stripe/webhook   # prints whsec_... → STRIPE_WEBHOOK_SECRET
```

To pay a crew member, an admin sets their Stripe Connect account id (`acct_...`) on the Crew page.

### OpenAI

Set `OPENAI_API_KEY`. Voice notes are transcribed with `gpt-4o-mini-transcribe`. Extraction uses `gpt-4.1-mini` (override with `OPENAI_MODEL`) with a strict JSON schema.

## How the important parts work

**Timecards.** Times are 24h `HH:MM`. If the end time is at or before the start time, the shift crossed midnight (`22:00 → 06:30` is 8h 30m). A shift can be split across jobs and cost codes, and the split has to add up to the paid minutes exactly. The API, the mobile form and the tests all use the same check (`shared/src/index.ts`). Minutes and cents are integers everywhere.

**Rate snapshot.** Labor cost is computed when a timecard is submitted, using the worker's rate at that moment. A later raise doesn't rewrite past job cost.

**Live job cost.** Every submission is stored as cost lines (`jobId`, `costCodeId`, `minutes`, `costCents`). Rollups are a single aggregation over those lines. Pending spend appears as soon as a crew submits, and it moves to approved when the office approves. Because rollups are computed on read, they can't drift from the submissions.

**Approvals.** Approval is a conditional update (`status: 'submitted'` → `approved`), so two reviewers can't both act on an entry. Nobody can approve their own submission. Rejections require a reason, and the crew member sees it.

**Offline retries.** The mobile app sends an `Idempotency-Key` with each entry. If a bad signal makes it resubmit, the API returns the original entry instead of creating a second one (unique index on `userId + clientKey`).

**Webhook idempotency.** `invoice.paid` updates only an invoice that is still `open`, and the event id is logged after the update. A replayed event is skipped, and a different event for the same invoice can't apply twice. If processing crashes, Stripe's retry finishes the job.

**Pay runs can't double-pay.** A pay run first claims the worker's approved, unpaid submissions with a conditional update, then sends one Stripe transfer with an idempotency key equal to the pay run id. Concurrent clicks split or no-op, but never pay the same timecard twice. If Stripe refuses (4xx), the claim is released. If Stripe times out (where the money may have moved), the run stays `pending` with its claim, and **Retry** re-sends with the same idempotency key.

**AI never submits.** `/api/intake` returns a draft, mapping job and cost codes to real ids and flagging anything that doesn't add up. The worker reviews it in the normal form and submits it as `source: 'ai'`, which approvers see as a badge.

**Tenancy.** Every query is scoped by the signed-in user's `companyId`, and every referenced job or cost code is checked against it. A cost code also has to belong to the job it's booked to.

## Tests

```bash
npm test                      # shared unit tests + API end-to-end tests against a throwaway MongoDB database
npm run typecheck
npm run eval -w api           # extraction accuracy on api/eval/cases.json (needs OPENAI_API_KEY)
```

The API suite covers: midnight-crossing split shifts, rate snapshots, cost codes booked to the wrong job, idempotent resubmits, double and self review, tenant isolation, signed webhook replay, and concurrent, refused and timed-out pay runs. Stripe is faked at the SDK boundary, but webhook signatures use Stripe's real signing code.

The eval scores field-level accuracy (kind, date, times, break, each job/cost-code/hours split, and expense amount/vendor/codes) on 25 labeled text notes. It covers text only; voice and photo need their own labeled sets.
