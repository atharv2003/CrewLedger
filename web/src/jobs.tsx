import { fmtHours, type Invoice, type JobRollup, type Submission } from '@crewledger/shared';
import { api, BudgetBar, Chip, formValues, Icon, Legend, Loading, Modal, Money, useAction, useApi } from './lib.tsx';
import { SubmissionCard } from './approvals.tsx';

export function Dashboard() {
  const jobs = useApi<JobRollup[]>('/rollups');
  const add = useAction((f) => api('/jobs', formValues(f)), jobs.reload);
  if (jobs.error) return <div className="error">{jobs.error}</div>;
  if (!jobs.data) return <Loading />;

  const active = jobs.data.filter((j) => j.status === 'active');
  const total = (k: 'approvedCents' | 'pendingCents' | 'budgetCents' | 'billedCents' | 'collectedCents') => active.reduce((s, j) => s + j[k], 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Jobs</h1>
          <p className="muted">Live cost against budget. Pending spend counts as soon as a crew submits it.</p>
        </div>
        <button className="btn btn-primary" onClick={add.show}><Icon name="plus" /> New job</button>
      </div>

      <div className="kpis">
        <Kpi label="Approved cost" cents={total('approvedCents')} sub={`of ${fmt(total('budgetCents'))} budget on ${active.length} active jobs`} />
        <Kpi label="Waiting for review" cents={total('pendingCents')} sub="submitted, not approved" accent />
        <Kpi label="Billed" cents={total('billedCents')} sub={`${fmt(total('collectedCents'))} collected`} />
        <Kpi label="Gross margin so far" cents={total('billedCents') - total('approvedCents')} sub="billed minus approved cost" />
      </div>

      <section className="card">
        <div className="card-head"><h2>All jobs</h2><Legend /></div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Job</th><th>Status</th><th className="num">Budget</th><th className="num">Approved</th><th className="num">Pending</th><th>Budget used</th><th className="num">Hours</th><th className="num">Billed</th></tr>
            </thead>
            <tbody>
              {jobs.data.map((j) => (
                <tr key={j._id} className="clickable" onClick={() => (location.hash = `/jobs/${j._id}`)}>
                  <td>
                    <a className="cell-title" href={`#/jobs/${j._id}`} onClick={(e) => e.stopPropagation()} style={{ color: 'inherit', textDecoration: 'none' }}>{j.code} · {j.name}</a>
                    <div className="cell-sub">{j.customerName}</div>
                  </td>
                  <td><Chip kind={j.status} /></td>
                  <td className="num"><Money cents={j.budgetCents} /></td>
                  <td className="num"><Money cents={j.approvedCents} /></td>
                  <td className="num" style={{ color: j.pendingCents ? 'var(--accent)' : undefined }}><Money cents={j.pendingCents} /></td>
                  <td><BudgetBar approved={j.approvedCents} pending={j.pendingCents} budget={j.budgetCents} /></td>
                  <td className="num">{fmtHours(j.minutes)}</td>
                  <td className="num"><Money cents={j.billedCents} /></td>
                </tr>
              ))}
              {!jobs.data.length && <tr><td colSpan={8} className="empty">No jobs yet. Add your first one.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <Modal title="New job" open={add.open} onClose={add.close} onSubmit={add.submit} submitLabel="Create job" busy={add.busy} error={add.error}>
        <div className="form-grid">
          <div className="field"><label>Job code<input name="code" required maxLength={20} placeholder="MR-106" /></label></div>
          <div className="field"><label>Budget ($)<input name="budgetCents" type="number" min="0" step="0.01" required inputMode="decimal" /></label></div>
          <div className="field full"><label>Job name<input name="name" required placeholder="Maple St. Addition" /></label></div>
          <div className="field"><label>Customer<input name="customerName" required /></label></div>
          <div className="field"><label>Customer billing email<input name="customerEmail" type="email" /></label><span className="hint">Needed to send Stripe invoices.</span></div>
        </div>
      </Modal>
    </div>
  );
}

const fmt = (c: number) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

const Kpi = ({ label, cents, sub, accent }: { label: string; cents: number; sub: string; accent?: boolean }) => (
  <div className="card kpi">
    <div className="kpi-label">{label}</div>
    <div className="kpi-value" style={{ color: accent && cents ? 'var(--accent)' : cents < 0 ? 'var(--danger)' : undefined }}>{fmt(cents)}</div>
    <div className="kpi-sub">{sub}</div>
  </div>
);

export function JobPage({ id }: { id: string }) {
  const rollup = useApi<JobRollup[]>(`/rollups?jobId=${id}`);
  const invoices = useApi<Invoice[]>(`/invoices?jobId=${id}`);
  const activity = useApi<Submission[]>(`/submissions?jobId=${id}&limit=25`);
  const reload = () => { rollup.reload(); invoices.reload(); activity.reload(); };
  const addCode = useAction((f) => api(`/jobs/${id}/cost-codes`, formValues(f)), reload);
  const bill = useAction((f) => api('/invoices', { jobId: id, ...formValues(f) }), reload);
  const job = rollup.data?.[0];

  if (rollup.error) return <div className="error">{rollup.error}</div>;
  if (!job) return <Loading />;
  const toggle = async () => { await api(`/jobs/${id}`, { status: job.status === 'active' ? 'closed' : 'active' }, 'PATCH'); reload(); };
  const names = Object.fromEntries(job.costCodes.map((c) => [c._id, `${c.code} ${c.name}`]));

  return (
    <div className="stack">
      <a href="#/" className="row small" style={{ textDecoration: 'none' }}><Icon name="back" size={16} /> All jobs</a>
      <div className="page-head">
        <div>
          <div className="row"><h1>{job.code} · {job.name}</h1><Chip kind={job.status} /></div>
          <p className="muted">{job.customerName}{job.customerEmail && ` · ${job.customerEmail}`}</p>
        </div>
        <div className="row">
          <button className="btn btn-ghost" onClick={toggle}>{job.status === 'active' ? 'Close job' : 'Reopen job'}</button>
          <button className="btn btn-primary" onClick={bill.show}><Icon name="invoice" /> Bill customer</button>
        </div>
      </div>

      <div className="kpis">
        <div className="card kpi"><div className="kpi-label">Budget</div><div className="kpi-value"><Money cents={job.budgetCents} /></div><BudgetBar approved={job.approvedCents} pending={job.pendingCents} budget={job.budgetCents} /></div>
        <div className="card kpi"><div className="kpi-label">Approved cost</div><div className="kpi-value"><Money cents={job.approvedCents} /></div><div className="kpi-sub">{fmtHours(job.minutes)} of labor</div></div>
        <div className="card kpi"><div className="kpi-label">Pending review</div><div className="kpi-value" style={{ color: job.pendingCents ? 'var(--accent)' : undefined }}><Money cents={job.pendingCents} /></div><div className="kpi-sub"><a href="#/approvals">Go to approvals</a></div></div>
        <div className="card kpi"><div className="kpi-label">Billed / collected</div><div className="kpi-value"><Money cents={job.billedCents} /></div><div className="kpi-sub"><Money cents={job.collectedCents} /> collected</div></div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Cost codes</h2>
          <div className="row"><Legend /><button className="btn btn-ghost btn-sm" onClick={addCode.show}><Icon name="plus" size={16} /> Cost code</button></div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Cost code</th><th className="num">Budget</th><th className="num">Approved</th><th className="num">Pending</th><th className="num">Remaining</th><th>Used</th><th className="num">Hours</th></tr></thead>
            <tbody>
              {job.costCodes.map((c) => {
                const left = c.budgetCents - c.approvedCents - c.pendingCents;
                return (
                  <tr key={c._id}>
                    <td><span className="cell-title">{c.code}</span> <span className="muted">{c.name}</span></td>
                    <td className="num"><Money cents={c.budgetCents} /></td>
                    <td className="num"><Money cents={c.approvedCents} /></td>
                    <td className="num"><Money cents={c.pendingCents} /></td>
                    <td className="num" style={{ color: left < 0 ? 'var(--danger)' : undefined, fontWeight: left < 0 ? 700 : undefined }}><Money cents={left} /></td>
                    <td><BudgetBar approved={c.approvedCents} pending={c.pendingCents} budget={c.budgetCents} /></td>
                    <td className="num">{fmtHours(c.minutes)}</td>
                  </tr>
                );
              })}
              {!job.costCodes.length && <tr><td colSpan={7} className="empty">Add cost codes so crews can book time to them.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>Invoices</h2></div>
        <InvoiceTable invoices={invoices.data} />
      </section>

      <section className="stack">
        <h2>Recent activity</h2>
        {activity.data?.length ? (
          <div className="queue">{activity.data.map((s) => <SubmissionCard key={s._id} s={s} names={{ ...names, [job._id]: job.code }} />)}</div>
        ) : <div className="card empty">Nothing submitted for this job yet.</div>}
      </section>

      <Modal title="Add cost code" open={addCode.open} onClose={addCode.close} onSubmit={addCode.submit} submitLabel="Add" busy={addCode.busy} error={addCode.error}>
        <div className="form-grid">
          <div className="field"><label>Code<input name="code" required placeholder="03-300" /></label></div>
          <div className="field"><label>Budget ($)<input name="budgetCents" type="number" min="0" step="0.01" required inputMode="decimal" /></label></div>
          <div className="field full"><label>Name<input name="name" required placeholder="Concrete" /></label></div>
        </div>
      </Modal>
      <Modal title={`Bill ${job.customerName}`} open={bill.open} onClose={bill.close} onSubmit={bill.submit} submitLabel="Create Stripe invoice" busy={bill.busy} error={bill.error}>
        <p className="muted small" style={{ margin: 0 }}>Creates a Stripe invoice with a hosted payment page. It's marked paid automatically when Stripe confirms payment.</p>
        <div className="form-grid">
          <div className="field"><label>Amount ($)<input name="amountCents" type="number" min="0.5" step="0.01" required inputMode="decimal" /></label></div>
          <div className="field"><label>Description<input name="description" required defaultValue={`Progress billing #${(invoices.data?.length ?? 0) + 1}`} /></label></div>
        </div>
      </Modal>
    </div>
  );
}

export function InvoiceTable({ invoices, jobNames }: { invoices?: Invoice[]; jobNames?: Record<string, string> }) {
  if (!invoices) return <div className="card-body"><div className="skeleton" /></div>;
  if (!invoices.length) return <div className="empty">No invoices yet.</div>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{jobNames && <th>Job</th>}<th>Description</th><th>Status</th><th className="num">Amount</th><th>Created</th><th>Paid</th><th /></tr></thead>
        <tbody>
          {invoices.map((i) => (
            <tr key={i._id}>
              {jobNames && <td><a href={`#/jobs/${i.jobId}`}>{jobNames[i.jobId] ?? 'Job'}</a></td>}
              <td>{i.description}</td>
              <td><Chip kind={i.status} /></td>
              <td className="num"><Money cents={i.amountCents} /></td>
              <td className="muted">{new Date(i.createdAt).toLocaleDateString()}</td>
              <td className="muted">{i.paidAt ? new Date(i.paidAt).toLocaleDateString() : '—'}</td>
              <td>{i.payUrl && <a className="btn btn-ghost btn-sm" href={i.payUrl} target="_blank" rel="noreferrer">Payment page <Icon name="external" size={14} /></a>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
