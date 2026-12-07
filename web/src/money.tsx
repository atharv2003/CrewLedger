import { useState } from 'react';
import { fmtMoney, type Invoice, type Job, type PayRun, type Role, type User } from '@crewledger/shared';
import { api, Chip, formValues, Icon, Loading, Modal, Money, useAction, useApi } from './lib.tsx';
import { InvoiceTable } from './jobs.tsx';

type CrewRow = User & { owedCents: number };

export function Crew({ role }: { role?: Role }) {
  const users = useApi<CrewRow[]>('/users');
  const runs = useApi<PayRun[]>('/payruns');
  const reload = () => { users.reload(); runs.reload(); };
  const add = useAction((f) => api('/users', formValues(f)), reload);
  const [payee, setPayee] = useState<CrewRow>();
  const pay = useAction(() => api('/payruns', { userId: payee!._id }), reload);
  const [editing, setEditing] = useState<CrewRow>();
  const edit = useAction((f) => {
    const v = formValues(f);
    return api(`/users/${editing!._id}`, { hourlyRateCents: v.hourlyRateCents ?? 0, stripeAccountId: v.stripeAccountId ?? null }, 'PATCH');
  }, reload);
  const retry = async (id: string) => {
    try { await api(`/payruns/${id}/retry`, {}); } catch (e) { alert((e as Error).message); }
    reload();
  };

  if (users.error) return <div className="error">{users.error}</div>;
  if (!users.data) return <Loading />;
  const name = (id: string) => users.data!.find((u) => u._id === id)?.name ?? 'Unknown';
  const isAdmin = role === 'admin';

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Crew & pay</h1>
          <p className="muted">Owed is approved time and expenses not yet paid. Pay runs go out as Stripe transfers.</p>
        </div>
        <button className="btn btn-primary" onClick={add.show}><Icon name="plus" /> Add member</button>
      </div>

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Role</th><th className="num">Rate</th><th>Stripe account</th><th className="num">Owed</th><th /></tr></thead>
            <tbody>
              {users.data.map((u) => (
                <tr key={u._id}>
                  <td><div className="cell-title">{u.name}</div><div className="cell-sub">{u.email}</div></td>
                  <td><Chip kind="closed">{u.role}</Chip></td>
                  <td className="num">{u.role === 'crew' ? `${fmtMoney(u.hourlyRateCents)}/h` : '—'}</td>
                  <td className="muted small">{u.stripeAccountId ?? 'Not connected'}</td>
                  <td className="num" style={{ fontWeight: 700 }}><Money cents={u.owedCents} /></td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      {isAdmin && <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(u); edit.show(); }}>Edit</button>}
                      {u.owedCents > 0 && <button className="btn btn-primary btn-sm" onClick={() => { setPayee(u); pay.show(); }}><Icon name="bank" size={16} /> Pay</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>Pay runs</h2></div>
        {!runs.data ? <div className="card-body"><div className="skeleton" /></div> : !runs.data.length ? <div className="empty">No pay runs yet.</div> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Paid to</th><th>Status</th><th className="num">Amount</th><th>Stripe transfer</th><th /></tr></thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r._id}>
                    <td>{new Date(r.createdAt).toLocaleDateString()}</td>
                    <td>{name(r.userId)}</td>
                    <td><Chip kind={r.status} />{r.error && <div className="cell-sub" style={{ color: 'var(--danger)' }}>{r.error}</div>}</td>
                    <td className="num"><Money cents={r.amountCents} /></td>
                    <td className="muted small">{r.stripeTransferId ?? '—'}</td>
                    <td>{r.status === 'pending' && <button className="btn btn-ghost btn-sm" onClick={() => retry(r._id)}>Retry</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal title="Add crew or office member" open={add.open} onClose={add.close} onSubmit={add.submit} submitLabel="Add member" busy={add.busy} error={add.error}>
        <div className="form-grid">
          <div className="field full"><label>Name<input name="name" required autoComplete="off" /></label></div>
          <div className="field"><label>Email<input name="email" type="email" required autoComplete="off" /></label></div>
          <div className="field"><label>Temporary password<input name="password" type="text" minLength={8} required autoComplete="off" /></label><span className="hint">Share it with them; 8+ characters.</span></div>
          <div className="field"><label>Role<select name="role" defaultValue="crew"><option value="crew">Crew</option>{isAdmin && <option value="office">Office</option>}{isAdmin && <option value="admin">Admin</option>}</select></label></div>
          <div className="field"><label>Hourly rate ($)<input name="hourlyRateCents" type="number" min="0" step="0.01" defaultValue="0" inputMode="decimal" /></label></div>
        </div>
      </Modal>

      <Modal title={`Pay ${payee?.name}`} open={pay.open} onClose={pay.close} onSubmit={pay.submit} submitLabel={`Send ${fmtMoney(payee?.owedCents ?? 0)}`} busy={pay.busy} error={pay.error}>
        <p style={{ margin: 0 }}>
          Sends <strong>{fmtMoney(payee?.owedCents ?? 0)}</strong> to Stripe account <code>{payee?.stripeAccountId ?? 'none'}</code> for all of {payee?.name}'s approved, unpaid time and expenses.
        </p>
        {!payee?.stripeAccountId && <p className="small" style={{ margin: 0, color: 'var(--accent)' }}>Connect a Stripe account for this person first (admin → Edit).</p>}
      </Modal>

      <Modal title={`Edit ${editing?.name}`} open={edit.open} onClose={edit.close} onSubmit={edit.submit} submitLabel="Save" busy={edit.busy} error={edit.error}>
        <div className="form-grid" key={editing?._id}>
          <div className="field"><label>Hourly rate ($)<input name="hourlyRateCents" type="number" min="0" step="0.01" defaultValue={(editing?.hourlyRateCents ?? 0) / 100} inputMode="decimal" /></label><span className="hint">Applies to new timecards only.</span></div>
          <div className="field"><label>Stripe Connect account<input name="stripeAccountId" pattern="acct_\w+" defaultValue={editing?.stripeAccountId ?? ''} placeholder="acct_…" /></label></div>
        </div>
      </Modal>
    </div>
  );
}

export function Invoices() {
  const invoices = useApi<Invoice[]>('/invoices');
  const jobs = useApi<Job[]>('/jobs');
  const names = Object.fromEntries((jobs.data ?? []).map((j) => [j._id, `${j.code} · ${j.name}`]));
  const open = (invoices.data ?? []).filter((i) => i.status === 'open').reduce((s, i) => s + i.amountCents, 0);
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Invoices</h1>
          <p className="muted">Bill a customer from its job page. Payments are confirmed by Stripe webhook. {open > 0 && <strong>{fmtMoney(open)} outstanding.</strong>}</p>
        </div>
      </div>
      {invoices.error && <div className="error">{invoices.error}</div>}
      <section className="card"><InvoiceTable invoices={invoices.data} jobNames={names} /></section>
    </div>
  );
}
