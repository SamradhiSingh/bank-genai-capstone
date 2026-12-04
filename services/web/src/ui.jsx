import { useEffect, useState } from 'react';
import { api } from './api.js';

export function Logo({ light }) {
  return (
    <div className={`logo ${light ? 'light' : ''}`}>
      <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill={light ? '#17514E' : '#0F3B3A'} />
        <path d="M10 7v18M10 16l10-9M10 16l11 9" stroke="#D2A54A" strokeWidth="3.2" fill="none" strokeLinecap="round" />
      </svg>
      <span>Kosha Bank</span>
    </div>
  );
}

export function Header({ title, children, sub }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {children && <div className="head-actions">{children}</div>}
    </header>
  );
}

/** Error from the API, shown in plain words with the correlation id for support / log tracing */
export function ErrorNote({ error }) {
  if (!error) return null;
  return (
    <div className="note error" role="alert">
      <strong>{error.message}</strong>
      {error.details?.available != null && <span> Available balance: ₹{Number(error.details.available).toLocaleString('en-IN')}.</span>}
      {error.correlationId && <span className="trace">Reference {error.correlationId}</span>}
    </div>
  );
}

export function useAccounts() {
  const [accounts, setAccounts] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api('/accounts').then(({ data }) => setAccounts(data)).catch(setError);
  useEffect(() => { load(); }, []);
  return { accounts, error, reload: load };
}

export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export const Pill = ({ tone = 'plain', children, title }) => <span className={`pill ${tone}`} title={title}>{children}</span>;
