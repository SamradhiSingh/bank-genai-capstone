import { useEffect, useState } from 'react';
import { api, groupAcct, inr, newRequestId } from '../api.js';
import { ErrorNote, Field, Header, useAccounts } from '../ui.jsx';

const KINDS = [['transfer', 'Transfer'], ['deposit', 'Deposit'], ['withdraw', 'Withdraw']];

export default function MoveMoney() {
  const { accounts, error: loadError, reload } = useAccounts();
  const preset = new URLSearchParams(window.location.hash.split('?')[1]).get('account');
  const [kind, setKind] = useState(preset ? 'deposit' : 'transfer');
  const [form, setForm] = useState({ accountId: preset || '', toAccountNumber: '', amount: '', description: '' });
  // One request id per attempt: retrying the same attempt (e.g. after a timeout) can never move money twice.
  const [requestId, setRequestId] = useState(newRequestId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);

  useEffect(() => { if (accounts?.length && !form.accountId) setForm((f) => ({ ...f, accountId: accounts[0].id })); }, [accounts]);
  const set = (k) => (e) => { setForm({ ...form, [k]: e.target.value }); setDone(null); };
  const from = accounts?.find((a) => a.id === form.accountId);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null); setDone(null);
    const body = kind === 'transfer'
      ? { fromAccountId: form.accountId, toAccountNumber: form.toAccountNumber.replace(/\s/g, ''), amount: Number(form.amount), description: form.description || undefined, requestId }
      : { accountId: form.accountId, amount: Number(form.amount), description: form.description || undefined, requestId };
    try {
      const { data, correlationId } = await api(`/transactions/${kind}`, { method: 'POST', body });
      setDone({ ...data, correlationId });
      setRequestId(newRequestId());
      setForm((f) => ({ ...f, amount: '', description: '', toAccountNumber: kind === 'transfer' ? '' : f.toAccountNumber }));
      reload();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  if (accounts && accounts.length === 0) return (<><Header title="Move money" /><div className="note">Open an account first, from the Accounts page.</div></>);

  return (
    <>
      <Header title="Move money" sub="Transfers between Kosha Bank accounts arrive instantly." />
      <ErrorNote error={loadError} />
      <div className="split">
        <form className="card" onSubmit={submit}>
          <div className="tabs" role="tablist">
            {KINDS.map(([k, label]) => (
              <button type="button" role="tab" aria-selected={kind === k} key={k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); setError(null); setDone(null); }}>{label}</button>
            ))}
          </div>
          <Field label={kind === 'transfer' ? 'From account' : 'Account'}>
            <select value={form.accountId} onChange={set('accountId')}>
              {(accounts || []).map((a) => <option key={a.id} value={a.id}>{a.type === 'SAVINGS' ? 'Savings' : 'Current'} · {groupAcct(a.accountNumber)} · {inr(a.balance)}</option>)}
            </select>
          </Field>
          {kind === 'transfer' && (
            <Field label="To account number" hint="12 digits. Ask the person you are paying for their Kosha Bank account number.">
              <input inputMode="numeric" required pattern="[0-9 ]{12,15}" value={form.toAccountNumber} onChange={set('toAccountNumber')} placeholder="5012 3456 7890" />
            </Field>
          )}
          <Field label="Amount (₹)">
            <input type="number" required min="0.01" step="0.01" value={form.amount} onChange={set('amount')} />
          </Field>
          <Field label="Note (optional)"><input maxLength={140} value={form.description} onChange={set('description')} /></Field>
          <ErrorNote error={error} />
          <button className="btn primary wide" disabled={busy || !form.accountId}>
            {busy ? 'Processing…' : kind === 'transfer' ? `Send ${form.amount ? inr(form.amount) : 'money'}` : kind === 'deposit' ? 'Deposit' : 'Withdraw'}
          </button>
          <p className="hint">Request reference {requestId.slice(0, 8)}. If the connection drops, pressing the button again cannot charge you twice.</p>
        </form>

        <aside className="card receipt" aria-live="polite">
          {done ? (
            <>
              <h3>{done.idempotentReplay ? 'Already processed' : done.type === 'TRANSFER' ? 'Money sent' : done.type === 'DEPOSIT' ? 'Money added' : 'Money withdrawn'}</h3>
              <div className="receipt-amount">{inr(done.amount)}</div>
              <dl>
                {done.toAccount && <><dt>To</dt><dd>{done.toAccount}</dd></>}
                <dt>Balance now</dt><dd>{inr(done.balanceAfter)}</dd>
                <dt>Status</dt><dd>{done.status.toLowerCase()}</dd>
                <dt>Transaction</dt><dd className="mono-ish">{done.id.slice(0, 8)}</dd>
                <dt>Trace</dt><dd className="mono-ish">{done.correlationId?.slice(0, 8)}</dd>
              </dl>
            </>
          ) : (
            <>
              <h3>{from ? inr(from.balance) : '—'}</h3>
              <p className="muted">Available in {from ? `${from.type === 'SAVINGS' ? 'savings' : 'current'} ${groupAcct(from.accountNumber)}` : 'your account'}.</p>
              <p className="muted small">You will get a notification for every transaction. The person you pay is notified too.</p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
