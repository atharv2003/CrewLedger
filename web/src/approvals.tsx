import { useState } from 'react';
import { fmtHours, fmtMoney, type Job, type Submission, type SubmissionStatus } from '@crewledger/shared';
import { api, Chip, getToken, Icon, Loading, useApi } from './lib.tsx';

const TABS: SubmissionStatus[] = ['submitted', 'approved', 'rejected', 'paid'];
const LABEL: Record<SubmissionStatus, string> = { submitted: 'To review', approved: 'Approved', rejected: 'Rejected', paid: 'Paid' };

export function Approvals() {
  const [tab, setTab] = useState<SubmissionStatus>('submitted');
  const list = useApi<Submission[]>(`/submissions?status=${tab}&limit=200`);
  const jobs = useApi<Job[]>('/jobs');
  const names = Object.fromEntries((jobs.data ?? []).flatMap((j) => [[j._id, j.code], ...j.costCodes.map((c) => [c._id, `${c.code} ${c.name}`])]));
  const total = (list.data ?? []).reduce((s, x) => s + x.lines.reduce((a, l) => a + l.costCents, 0), 0);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p className="muted">Approved entries post to job cost right away. Rejected ones go back to the crew member with your reason.</p>
        </div>
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t} role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{LABEL[t]}</button>
          ))}
        </div>
      </div>
      {list.error && <div className="error">{list.error}</div>}
      {!list.data ? <Loading /> : !list.data.length ? (
        <div className="card empty">{tab === 'submitted' ? 'All caught up. Nothing is waiting for review.' : `Nothing ${LABEL[tab].toLowerCase()} yet.`}</div>
      ) : (
        <>
          <p className="muted small" style={{ margin: 0 }}>{list.data.length} entries · {fmtMoney(total)}</p>
          <div className="queue">
            {list.data.map((s) => <SubmissionCard key={s._id} s={s} names={names} onReviewed={list.reload} />)}
          </div>
        </>
      )}
    </div>
  );
}

const KIND = { timecard: ['clock', 'Timecard'], expense: ['receipt', 'Expense'], update: ['note', 'Job update'] } as const;

export function SubmissionCard({ s, names, onReviewed }: { s: Submission; names: Record<string, string>; onReviewed?: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [receipt, setReceipt] = useState<string>();
  const cost = s.lines.reduce((a, l) => a + l.costCents, 0);

  const review = async (action: 'approve' | 'reject') => {
    setBusy(true);
    setError(undefined);
    try {
      await api(`/submissions/${s._id}/review`, { action, reason: reason || undefined });
      dispatchEvent(new Event('reviewed')); // sidebar badge
      onReviewed?.();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const showReceipt = async () => {
    const res = await fetch(`/api/submissions/${s._id}/receipt`, { headers: { authorization: `Bearer ${getToken()}` } });
    if (res.ok) setReceipt(URL.createObjectURL(await res.blob()));
  };

  return (
    <article className="card sub">
      <div>
        <div className="sub-meta">
          <Icon name={KIND[s.kind][0]} size={16} />
          <strong>{KIND[s.kind][1]}</strong>
          <span className="muted">· {s.userName ?? 'Crew'} · {new Date(`${s.workDate}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
          <Chip kind={s.status} />
          {s.source === 'ai' && <Chip kind="ai"><Icon name="sparkles" size={12} /> AI intake</Chip>}
        </div>
        {s.kind === 'timecard' && (
          <>
            <div className="small muted" style={{ marginTop: 6 }}>
              {s.start}–{s.end}{s.end! <= s.start! && ' (next day)'} · {s.breakMinutes}m break · {fmtMoney(s.rateCents ?? 0)}/h
            </div>
            <ul className="sub-lines">
              {s.lines.map((l, i) => (
                <li key={i}><span className="num" style={{ minWidth: 64, textAlign: 'left' }}>{fmtHours(l.minutes ?? 0)}</span><span>{names[l.jobId] ?? 'Job'} · {l.costCodeId ? names[l.costCodeId] : ''}</span></li>
              ))}
            </ul>
          </>
        )}
        {s.kind === 'expense' && (
          <div style={{ marginTop: 6 }}>
            <div>{s.vendor} · {names[s.lines[0]!.jobId]} · {names[s.lines[0]!.costCodeId ?? '']}</div>
            {s.hasReceipt && !receipt && <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={showReceipt}><Icon name="receipt" size={14} /> View receipt</button>}
            {receipt && <img className="receipt" src={receipt} alt={`Receipt from ${s.vendor}`} />}
          </div>
        )}
        {s.kind === 'update' && <div style={{ marginTop: 6 }}><span className="muted">{names[s.lines[0]!.jobId]}:</span> {s.note}</div>}
        {s.note && s.kind !== 'update' && <p className="small" style={{ margin: '8px 0 0' }}>“{s.note}”</p>}
        {s.rejectReason && <p className="small" style={{ margin: '8px 0 0', color: 'var(--danger)' }}>Rejected: {s.rejectReason}</p>}
      </div>
      <div className="sub-amount">{s.kind === 'update' ? '' : fmtMoney(cost)}</div>
      {s.status === 'submitted' && onReviewed && (
        <div className="sub-actions">
          <button className="btn btn-success btn-sm" disabled={busy} onClick={() => review('approve')}><Icon name="check" size={16} /> Approve</button>
          <input aria-label="Reason for rejecting" placeholder="Reason, if rejecting" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn btn-danger btn-sm" disabled={busy || !reason.trim()} onClick={() => review('reject')} title={reason.trim() ? undefined : 'Type a reason first'}>Reject</button>
          {error && <span className="small" style={{ color: 'var(--danger)' }} role="alert">{error}</span>}
        </div>
      )}
    </article>
  );
}
