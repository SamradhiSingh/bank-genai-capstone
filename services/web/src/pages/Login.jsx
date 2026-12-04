import { useState } from 'react';
import { api, session } from '../api.js';
import { ErrorNote, Field, Logo } from '../ui.jsx';

export default function Login({ onSignedIn }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const { data } = await api(mode === 'login' ? '/auth/login' : '/auth/register', { method: 'POST', body: mode === 'login' ? { email: form.email, password: form.password } : form });
      session.set(data.token);
      onSignedIn(data.user);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <div className="login">
      <section className="login-art">
        <Logo light />
        <div className="login-copy">
          <h1>Your money, and plain answers about it.</h1>
          <p>Open an account, move money and read your statement. Ask Kosha about any bank policy and get an answer with the page it came from.</p>
        </div>
        <svg className="ledger-lines" viewBox="0 0 400 220" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => <line key={i} x1="0" x2="400" y1={20 + i * 24} y2={20 + i * 24} />)}
          <line className="margin" x1="64" x2="64" y1="0" y2="220" />
        </svg>
      </section>
      <section className="login-form">
        <form onSubmit={submit} className="card narrow">
          <h2>{mode === 'login' ? 'Sign in' : 'Create your login'}</h2>
          {mode === 'register' && <Field label="Full name"><input required autoComplete="name" value={form.fullName} onChange={set('fullName')} /></Field>}
          <Field label="Email"><input type="email" required autoComplete="email" value={form.email} onChange={set('email')} /></Field>
          <Field label="Password" hint={mode === 'register' ? 'At least 8 characters, with a letter and a number.' : undefined}>
            <input type="password" required autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={set('password')} />
          </Field>
          <ErrorNote error={error} />
          <button className="btn primary wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create login'}</button>
          <p className="switch">
            {mode === 'login' ? 'New to Kosha Bank?' : 'Already registered?'}{' '}
            <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); }}>
              {mode === 'login' ? 'Create a login' : 'Sign in'}
            </button>
          </p>
        </form>
      </section>
    </div>
  );
}
