import { useEffect, useState } from 'react';
import { api, day, groupAcct, inr } from '../api.js';
import { ErrorNote, Field, Header, useAccounts } from '../ui.jsx';
import { LineChart } from '../charts.jsx';

export default function Statement() {
  const { accounts } = useAccounts();
  const [accountId, setAccountId] = useState(sessionStorage.getItem('kosha.statement') || '');
  const [range, setRange] = useState({ from: '', to: '' });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => { if (accounts?.length && !accounts.some((a) => a.id === accountId)) setAccountId(accounts[0].id); }, [accounts]);
  useEffect(() => { if (accountId) load(); }, [accountId]);

  async function load(e) {
    e?.preventDefault();
    setError(null);
    const q = new URLSearchParams(Object.entries(range).filter(([, v]) => v));
    try { setData((await api(`/accounts/${accountId}/statement${q.size ? `?${q}` : ''}`)).data); sessionStorage.setItem('kosha.statement', accountId); } catch (err) { setError(err); }
  }
  const credits = data?.entries.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + Number(e.amount), 0) || 0;
  const debits = data?.entries.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + Number(e.amount), 0) || 0;

  return (
    <>
      <Header title="Statement" sub={data ? `${data.account.holderName} · ${groupAcct(data.account.accountNumber)} · dates in India time` : undefined}>
        <button className="btn" onClick={() => window.print()} disabled={!data}>Print</button>
      </Header>
      <form className="filters" onSubmit={load}>
        <Field label="Account">
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {(accounts || []).map((a) => <option key={a.id} value={a.id}>{a.type === 'SAVINGS' ? 'Savings' : 'Current'} · {groupAcct(a.accountNumber)}</option>)}
          </select>
        </Field>
        <Field label="From"><input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label="To"><input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
        <button className="btn primary">Show</button>
        {(range.from || range.to) && <button type="button" className="link" onClick={() => { setRange({ from: '', to: '' }); setTimeout(load); }}>Clear dates</button>}
      </form>
      <ErrorNote error={error} />
      {data && (
        <>
          <div className="totals">
            <div><span className="muted">Money in</span><strong className="cr">{inr(credits)}</strong></div>
            <div><span className="muted">Money out</span><strong className="dr">{inr(debits)}</strong></div>
            <div><span className="muted">Balance today</span><strong>{inr(data.account.currentBalance)}</strong></div>
          </div>
          {data.entries.length > 1 && (
            <section className="card chart-card">
              <h3>Running balance</h3>
              <p className="muted small">After each transaction in this period; the table below lists every value</p>
              <LineChart name="Balance" height={200}
                points={[...data.entries].reverse().map((e) => ({ x: e.date, y: Number(e.runningBalance) }))}
                xLabel={(d, long) => new Date(d).toLocaleDateString('en-IN', long ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' })} />
            </section>
          )}
          <div className="card flush">
            <table className="ledger">
              <thead><tr><th>Date</th><th>Details</th><th className="num">Money out</th><th className="num">Money in</th><th className="num">Balance</th></tr></thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.transactionId + e.direction}>
                    <td>{day(e.date)}</td>
                    <td>{e.description || e.type.toLowerCase()}{e.counterparty && <span className="muted"> · {e.counterparty}</span>}</td>
                    <td className="num dr">{e.direction === 'DEBIT' ? inr(e.amount) : ''}</td>
                    <td className="num cr">{e.direction === 'CREDIT' ? inr(e.amount) : ''}</td>
                    <td className="num">{inr(e.runningBalance)}</td>
                  </tr>
                ))}
                {data.entries.length === 0 && <tr><td colSpan="5" className="empty-line">No transactions in this period.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
