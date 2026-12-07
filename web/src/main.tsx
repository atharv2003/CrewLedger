import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Submission, User } from '@crewledger/shared';
import { api, getToken, Icon, setToken, useApi, useHash } from './lib.tsx';
import { Dashboard, JobPage } from './jobs.tsx';
import { Approvals } from './approvals.tsx';
import { Crew, Invoices } from './money.tsx';
import './styles.css';

function App() {
  const [token, setTok] = useState(getToken());
  if (!token) return <Login onIn={(t) => { setToken(t); setTok(t); }} />;
  return <Shell onOut={() => { setToken(null); setTok(null); }} />;
}

function Shell({ onOut }: { onOut: () => void }) {
  const hash = useHash();
  const me = useApi<{ user: User; company: { name: string } }>('/me');
  const pending = useApi<Submission[]>('/submissions?status=submitted&limit=500');
  const refreshCount = pending.reload;
  useEffect(() => {
    addEventListener('reviewed', refreshCount);
    return () => removeEventListener('reviewed', refreshCount);
  }, [refreshCount]);
  if (me.data?.user.role === 'crew')
    return (
      <div className="auth-form" style={{ minHeight: '100vh' }}>
        <div className="card card-body stack" style={{ maxWidth: 420 }}>
          <h2>The web app is for office teams</h2>
          <p className="muted">Crew members log time, expenses and job updates in the CrewLedger mobile app.</p>
          <button className="btn btn-ghost" onClick={onOut}>Sign out</button>
        </div>
      </div>
    );

  const [, section, id] = hash.split('/');
  const page =
    section === 'jobs' && id ? <JobPage id={id} /> :
    section === 'approvals' ? <Approvals /> :
    section === 'crew' ? <Crew role={me.data?.user.role} /> :
    section === 'invoices' ? <Invoices /> :
    <Dashboard />;
  const link = (to: string, icon: Parameters<typeof Icon>[0]['name'], label: string, count?: number) => {
    const current = to === '/' ? !section || section === 'jobs' : section === to.slice(1);
    return (
      <a className="nav-link" href={`#${to}`} aria-current={current ? 'page' : undefined}>
        <Icon name={icon} /> {label}
        {!!count && <span className="nav-count" aria-label={`${count} waiting`}>{count}</span>}
      </a>
    );
  };

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand"><span className="brand-mark"><Icon name="hat" /></span>CrewLedger</div>
        {link('/', 'grid', 'Jobs')}
        {link('/approvals', 'check', 'Approvals', pending.data?.length)}
        {link('/crew', 'users', 'Crew & pay')}
        {link('/invoices', 'invoice', 'Invoices')}
        <div className="sidebar-foot">
          <strong>{me.data?.user.name ?? ' '}</strong>
          <span>{me.data?.company.name}</span>
          <button className="nav-link" style={{ background: 'none', border: 0, padding: '10px 0 0', cursor: 'pointer', font: 'inherit' }} onClick={onOut}>
            <Icon name="logout" /> Sign out
          </button>
        </div>
      </nav>
      <main className="main">{page}</main>
    </div>
  );
}

function Login({ onIn }: { onIn: (token: string) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const body = Object.fromEntries(new FormData(e.currentTarget));
      onIn((await api<{ token: string }>(`/auth/${mode}`, body)).token);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <aside className="auth-art">
        <div className="brand"><span className="brand-mark"><Icon name="hat" /></span>CrewLedger</div>
        <div>
          <h1>Every hour and receipt from the field, costed to the job the day it happens.</h1>
          <ul>
            <li><Icon name="clock" /> Crews log time, expenses and updates from their phones, by voice or photo if they want.</li>
            <li><Icon name="check" /> The office approves against live spend for each cost code.</li>
            <li><Icon name="bank" /> Customers are billed and crews are paid through Stripe.</li>
          </ul>
        </div>
        <span className="small muted">Job costing for contractors</span>
      </aside>
      <div className="auth-form">
        <form onSubmit={submit}>
          <h1>{mode === 'login' ? 'Sign in' : 'Create your company'}</h1>
          {mode === 'signup' && (
            <>
              <div className="field"><label>Company name<input name="companyName" required autoComplete="organization" /></label></div>
              <div className="field"><label>Your name<input name="name" required autoComplete="name" /></label></div>
            </>
          )}
          <div className="field"><label>Email<input name="email" type="email" required autoComplete="email" /></label></div>
          <div className="field">
            <label>Password<input name="password" type="password" required minLength={8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
            {mode === 'signup' && <span className="hint">At least 8 characters.</span>}
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn btn-primary" disabled={busy}>{busy ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(undefined); }}>
            {mode === 'login' ? 'New here? Create a company' : 'Have an account? Sign in'}
          </button>
          {mode === 'login' && <div className="demo">Demo data: <strong>office@demo.test</strong> / <strong>demo-password</strong> (run <code>npm run seed</code>)</div>}
        </form>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
