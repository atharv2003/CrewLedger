import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { fmtMoney } from '@crewledger/shared';

// ---------- API ----------

const TOKEN = 'crewledger.token';
export const getToken = () => localStorage.getItem(TOKEN);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN));

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && token) {
    setToken(null);
    location.reload(); // session expired: back to sign-in
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export function useApi<T>(path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    api<T>(path).then(
      (data) => live && setState({ data, loading: false }),
      (e: Error) => live && setState({ error: e.message, loading: false }),
    );
    return () => { live = false; };
  }, [path, tick]);
  return { ...state, reload: useCallback(() => setTick((t) => t + 1), []) };
}

export function useHash() {
  const [hash, setHash] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const on = () => setHash(location.hash.slice(1) || '/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

/** Reads a form's named fields. Money fields (name ends in "Cents") are typed in dollars. */
export function formValues(form: HTMLFormElement) {
  const out: Record<string, string | number> = {};
  for (const [k, v] of new FormData(form)) {
    const s = String(v).trim();
    if (s === '') continue;
    out[k] = k.endsWith('Cents') ? Math.round(Number(s) * 100) : s;
  }
  return out;
}

// ---------- UI bits ----------

const ICONS: Record<string, string> = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  invoice: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  hat: '<path d="M10 10V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v5"/><path d="M14 6a6 6 0 0 1 6 6v3"/><path d="M4 15v-3a6 6 0 0 1 6-6"/><rect x="2" y="15" width="20" height="4" rx="1"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  receipt: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
  note: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  bank: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
};

export const Icon = ({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[name]! }} />
);

export const Money = ({ cents }: { cents: number }) => <span className="num">{fmtMoney(cents)}</span>;

export const Chip = ({ kind, children }: { kind: string; children?: ReactNode }) => <span className={`chip chip-${kind}`}>{children ?? kind[0]!.toUpperCase() + kind.slice(1)}</span>;

/** Approved spend (solid) and pending spend (striped) against budget. */
export function BudgetBar({ approved, pending, budget }: { approved: number; pending: number; budget: number }) {
  const pct = (n: number) => (budget > 0 ? (n / budget) * 100 : 0);
  const used = pct(approved + pending);
  const a = Math.min(100, pct(approved)), p = Math.min(100 - a, pct(pending));
  return (
    <div className={`bar ${used > 100 ? 'over' : ''}`} title={`${fmtMoney(approved)} approved + ${fmtMoney(pending)} pending of ${fmtMoney(budget)}`}>
      <div className="bar-track" role="img" aria-label={`${Math.round(used)}% of budget used`}>
        <div className="bar-approved" style={{ width: `${a}%` }} />
        <div className="bar-pending" style={{ width: `${p}%` }} />
      </div>
      <span className="bar-label">{budget > 0 ? `${Math.round(used)}%` : 'n/a'}</span>
    </div>
  );
}

export const Legend = () => (
  <div className="legend" aria-hidden="true">
    <span><i style={{ background: 'var(--primary)' }} />Approved</span>
    <span><i className="bar-pending" />Pending review</span>
  </div>
);

/** Native <dialog>: Esc, focus trapping and the backdrop come from the browser. */
export function Modal({ title, open, onClose, onSubmit, submitLabel, busy, error, children }: {
  title: string; open: boolean; onClose: () => void; onSubmit: (form: HTMLFormElement) => void;
  submitLabel: string; busy?: boolean; error?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="dlg-title">
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(e.currentTarget); }}>
        <div className="card-head">
          <h2 id="dlg-title">{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="card-body stack">
          {children}
          {error && <div className="error" role="alert">{error}</div>}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </dialog>
  );
}

/** Open/busy/error state for a modal form that posts somewhere. */
export function useAction(run: (form: HTMLFormElement) => Promise<unknown>, onDone: () => void) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (form: HTMLFormElement) => {
    setBusy(true);
    setError(undefined);
    try {
      await run(form);
      setOpen(false);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { open, busy, error, submit, show: () => { setError(undefined); setOpen(true); }, close: () => setOpen(false) };
}

export const Loading = () => (
  <div className="card card-body stack" aria-busy="true" aria-label="Loading">
    <div className="skeleton" style={{ width: '40%' }} />
    <div className="skeleton" />
    <div className="skeleton" style={{ width: '75%' }} />
  </div>
);
