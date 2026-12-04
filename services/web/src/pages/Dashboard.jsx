import { useEffect, useMemo, useState } from 'react';
import { api, groupAcct, inr, when } from '../api.js';
import { ErrorNote, Pill, useAccounts } from '../ui.jsx';
import { Columns, HBars, LineChart, Sparkline, SERIES, TableView, dailyBalances, dayKey, lastNDays, rupee, shortDay, weeklyFlows } from '../charts.jsx';

const RANGES = [[30, '30 days'], [90, '90 days'], [180, '6 months']];

export default function Dashboard({ go }) {
  const { accounts, error, reload } = useAccounts();
  const [profile, setProfile] = useState(undefined);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(null);
  const [entries, setEntries] = useState({}); // accountId -> statement entries (newest first)
  const [range, setRange] = useState(90);

  useEffect(() => { api('/customers/me').then(({ data }) => setProfile(data)).catch(() => setProfile(null)); }, []);
  useEffect(() => {
    (accounts || []).forEach((a) => api(`/accounts/${a.id}/statement`).then(({ data }) => setEntries((s) => ({ ...s, [a.id]: data.entries }))).catch(() => {}));
  }, [accounts]);

  async function open(type) {
    setOpening(true); setOpenError(null);
    try { await api('/accounts', { method: 'POST', body: { type } }); await reload(); } catch (e) { setOpenError(e); } finally { setOpening(false); }
  }

  const total = (accounts || []).reduce((s, a) => s + Number(a.balance), 0);
  const all = useMemo(() => Object.values(entries).flat(), [entries]);
  const own4 = (accounts || []).map((a) => a.accountNumber.slice(-4));
  const balances = useMemo(() => dailyBalances(entries, range), [entries, range]);
  const flows = useMemo(() => weeklyFlows(all, 8, own4), [all, accounts]);
  const window30 = lastNDays(30)[0];
  const recent = all.filter((e) => dayKey(e.date) >= window30 && !(e.counterparty && own4.some((l) => e.counterparty.endsWith(l))));
  const in30 = recent.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + Number(e.amount), 0);
  const out30 = recent.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + Number(e.amount), 0);
  const startBal = balances[0]?.y ?? 0;
  const change = total - startBal;
  const outgoings = Object.entries(recent.filter((e) => e.direction === 'DEBIT').reduce((m, e) => {
    const k = (e.description || e.type).replace(/^Transfer to /, 'To ');
    m[k] = (m[k] || 0) + Number(e.amount); return m;
  }, {})).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, value]) => ({ label, value }));
  const latest = [...all].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 5);
  const name = profile?.fullName?.split(' ')[0];
  const hasHistory = balances.some((p) => p.y > 0) && new Set(all.map((e) => dayKey(e.date))).size > 1;

  return (
    <div className="dash">
      {profile === null && (
        <div className="note invite">
          <div><strong>Add your details to open an account.</strong> We need your name, phone and date of birth first.</div>
          <button className="btn primary" onClick={() => go('profile')}>Add my details</button>
        </div>
      )}
      <ErrorNote error={error || openError} />

      <section className="hero">
        <div className="hero-main">
          <p className="hero-hello">{name ? `Hello, ${name}` : 'Your money'} · {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <p className="hero-label">Total balance across {accounts?.length || 0} account{accounts?.length === 1 ? '' : 's'}</p>
          <p className="hero-figure">{inr(total)}</p>
          {accounts?.length > 0 && (
            <p className={`hero-delta ${change >= 0 ? 'up' : 'down'}`}>
              {change >= 0 ? '▲' : '▼'} {rupee(Math.abs(change))} <span>in the last {RANGES.find(([d]) => d === range)[1]}</span>
            </p>
          )}
        </div>
        <div className="hero-side">
          <Sparkline values={balances.map((p) => p.y)} width={180} height={56} />
          <div className="row">
            <button className="btn brass" onClick={() => go('move')} disabled={!accounts?.length}>Move money</button>
            <button className="btn ghost" onClick={() => go('assistant')}>Ask Kosha</button>
          </div>
        </div>
      </section>

      {accounts?.length > 0 && (
        <>
          <div className="tiles">
            <div className="tile"><span className="tile-label">Money in, last 30 days</span><span className="tile-value">{inr(in30)}</span><span className="tile-note"><i className="key-box" style={{ background: SERIES[0] }} />deposits and money received</span></div>
            <div className="tile"><span className="tile-label">Money out, last 30 days</span><span className="tile-value">{inr(out30)}</span><span className="tile-note"><i className="key-box" style={{ background: SERIES[1] }} />withdrawals and payments</span></div>
            <div className="tile"><span className="tile-label">Transactions, last 30 days</span><span className="tile-value">{recent.length}</span><span className="tile-note">transfers between your own accounts not counted</span></div>
          </div>

          <section className="card chart-card">
            <div className="chart-head">
              <div><h3>Balance over time</h3><p className="muted small">Total of all your accounts at the end of each day</p></div>
              <div className="seg" role="group" aria-label="Time range">
                {RANGES.map(([d, label]) => <button key={d} className={range === d ? 'on' : ''} aria-pressed={range === d} onClick={() => setRange(d)}>{label}</button>)}
              </div>
            </div>
            {hasHistory ? (
              <>
                <LineChart points={balances} name="Total balance" xLabel={(k, long) => (long ? new Date(`${k}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : shortDay(k))} height={240} />
                <TableView columns={['Date', 'Balance']} rows={balances.filter((_, i) => i % 7 === 0 || i === balances.length - 1).map((p) => [shortDay(p.x), inr(p.y)])} summary="Show as table (weekly)" />
              </>
            ) : <p className="empty-chart">Your balance chart fills in as you use your accounts over a few days.</p>}
          </section>

          <div className="chart-grid">
            <section className="card chart-card">
              <h3>Money in and out</h3>
              <p className="muted small">Per week, last 8 weeks</p>
              <Columns categories={flows.labels} series={[{ name: 'Money in', values: flows.inn, color: SERIES[0] }, { name: 'Money out', values: flows.out, color: SERIES[1] }]} />
              <TableView columns={['Week of', 'In', 'Out']} rows={flows.labels.map((l, i) => [l, inr(flows.inn[i]), inr(flows.out[i])])} />
            </section>
            <section className="card chart-card">
              <h3>Biggest outgoings</h3>
              <p className="muted small">Last 30 days, by description</p>
              {outgoings.length ? <HBars items={outgoings} format={rupee} color={SERIES[1]} /> : <p className="empty-chart">No money out in the last 30 days.</p>}
            </section>
          </div>
        </>
      )}

      <div className="section-head"><h2>Your accounts</h2></div>
      <div className="passbooks">
        {(accounts || []).map((a) => (
          <article className="passbook" key={a.id}>
            <div className="pb-top">
              <span className="pb-type">{a.type === 'SAVINGS' ? 'Savings account' : 'Current account'}</span>
              <Pill tone={a.status === 'ACTIVE' ? 'ok' : 'warn'}>{a.status.toLowerCase()}</Pill>
            </div>
            <div className="pb-balance">{inr(a.balance)}</div>
            <div className="pb-number">{groupAcct(a.accountNumber)}</div>
            <div className="pb-holder">{a.holderName}</div>
            <ul className="pb-lines">
              {(entries[a.id] || []).slice(0, 3).map((e) => (
                <li key={e.transactionId + e.direction}>
                  <span>{e.description || e.type.toLowerCase()}</span>
                  <span className="muted">{when(e.date)}</span>
                  <span className={e.direction === 'CREDIT' ? 'cr' : 'dr'}>{e.direction === 'CREDIT' ? '+' : '−'}{inr(e.amount)}</span>
                </li>
              ))}
              {entries[a.id]?.length === 0 && <li className="empty-line">No transactions yet. Add money to get started.</li>}
            </ul>
            <div className="pb-actions">
              <button className="link" onClick={() => go(`move?account=${a.id}`)}>Deposit or withdraw</button>
              <button className="link" onClick={() => { sessionStorage.setItem('kosha.statement', a.id); go('statement'); }}>Full statement</button>
            </div>
          </article>
        ))}
        {profile && (accounts?.length ?? 0) < 5 && (
          <article className="passbook new">
            <h3>Open a new account</h3>
            <p className="muted">Opens instantly with a zero balance. You can hold up to five accounts.</p>
            <div className="row">
              <button className="btn primary" disabled={opening} onClick={() => open('SAVINGS')}>Open savings</button>
              <button className="btn" disabled={opening} onClick={() => open('CURRENT')}>Open current</button>
            </div>
          </article>
        )}
      </div>

      {latest.length > 0 && (
        <section className="ask-strip">
          <div>
            <h3>Not sure what a charge was?</h3>
            <p>Kosha explains your recent transactions in plain language, or answers questions from the bank's policies with the page it came from.</p>
          </div>
          <button className="btn brass" onClick={() => { sessionStorage.setItem('kosha.ask', 'Explain my last 3 transactions'); go('assistant'); }}>Explain my last 3 transactions</button>
        </section>
      )}
    </div>
  );
}
