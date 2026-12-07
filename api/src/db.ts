import { MongoClient, ObjectId, type Binary, type Db } from 'mongodb';
import type { Kind, Role, SubmissionStatus } from '@crewledger/shared';

export interface Company { _id: ObjectId; name: string; createdAt: Date }
export interface UserDoc {
  _id: ObjectId; companyId: ObjectId; name: string; email: string; passwordHash: string;
  role: Role; hourlyRateCents: number; stripeAccountId?: string | null; createdAt: Date;
}
export interface JobDoc {
  _id: ObjectId; companyId: ObjectId; code: string; name: string; customerName: string; customerEmail?: string;
  budgetCents: number; status: 'active' | 'closed'; stripeCustomerId?: string; createdAt: Date;
}
export interface CostCodeDoc { _id: ObjectId; companyId: ObjectId; jobId: ObjectId; code: string; name: string; budgetCents: number }
/** Every submission is stored as cost lines, so one aggregation rolls up timecards and expenses alike. */
export interface LineDoc { jobId: ObjectId; costCodeId: ObjectId | null; minutes?: number; costCents: number }
export interface SubmissionDoc {
  _id: ObjectId; companyId: ObjectId; userId: ObjectId; kind: Kind; status: SubmissionStatus; workDate: string;
  source: 'manual' | 'ai'; note?: string;
  start?: string; end?: string; breakMinutes?: number; rateCents?: number; // timecard, rate snapshot at submit time
  amountCents?: number; vendor?: string; receipt?: Binary; // expense, JPEG bytes
  // ponytail: receipts live in the doc (16 MB cap); move to object storage when photo volume grows.
  lines: LineDoc[]; createdAt: Date; clientKey?: string;
  reviewedBy?: ObjectId; reviewedAt?: Date; rejectReason?: string; payRunId?: ObjectId;
}
export interface InvoiceDoc {
  _id: ObjectId; companyId: ObjectId; jobId: ObjectId; amountCents: number; description: string;
  status: 'open' | 'paid'; stripeInvoiceId: string; payUrl: string; amountPaidCents?: number; paidAt?: Date; createdAt: Date;
}
export interface PayRunDoc {
  _id: ObjectId; companyId: ObjectId; userId: ObjectId; amountCents: number; submissionIds: ObjectId[];
  status: 'pending' | 'paid' | 'failed'; stripeTransferId?: string; error?: string; createdAt: Date;
}
export interface StripeEventDoc { _id: string; type: string; receivedAt: Date }

export const collections = (db: Db) => ({
  companies: db.collection<Company>('companies'),
  users: db.collection<UserDoc>('users'),
  jobs: db.collection<JobDoc>('jobs'),
  costCodes: db.collection<CostCodeDoc>('costCodes'),
  submissions: db.collection<SubmissionDoc>('submissions'),
  invoices: db.collection<InvoiceDoc>('invoices'),
  payRuns: db.collection<PayRunDoc>('payRuns'),
  stripeEvents: db.collection<StripeEventDoc>('stripeEvents'),
});
export type Collections = ReturnType<typeof collections>;

export async function connect(url: string, dbName?: string) {
  const client = await new MongoClient(url).connect();
  const db = client.db(dbName);
  const c = collections(db);
  await Promise.all([
    c.users.createIndex({ email: 1 }, { unique: true }),
    c.jobs.createIndex({ companyId: 1, code: 1 }, { unique: true }),
    c.costCodes.createIndex({ jobId: 1, code: 1 }, { unique: true }),
    c.submissions.createIndex({ companyId: 1, status: 1, createdAt: -1 }),
    c.submissions.createIndex({ companyId: 1, userId: 1, createdAt: -1 }),
    c.submissions.createIndex({ payRunId: 1 }, { sparse: true }),
    // offline retries from the mobile app resend the same key; this makes the second insert a no-op
    c.submissions.createIndex({ userId: 1, clientKey: 1 }, { unique: true, partialFilterExpression: { clientKey: { $type: 'string' } } }),
    c.invoices.createIndex({ companyId: 1, jobId: 1 }),
  ]);
  return { client, db, c };
}

export { ObjectId };
