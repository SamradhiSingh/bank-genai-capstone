import { useEffect, useState } from 'react';
import { api, when } from '../api.js';
import { ErrorNote, Header, Pill } from '../ui.jsx';
import { Columns, LineChart, SERIES, TableView, dayKey, lastNDays, shortDay } from '../charts.jsx';

const GROUPS = [
  ['Answered', (s) => s === 'answered'],
  ['Not found', (s) => s === 'not_found'],
  ['Blocked or refused', (s) => s.startsWith('blocked') || s.startsWith('refused') || s === 'content_filtered' || s === 'rejected_too_long'],
  ['Escalated or error', () => true],
];
const group = (s) => GROUPS.findIndex(([, f]) => f(s));

const TONE = { answered: 'ok', not_found: 'plain', escalated: 'warn' };
const tone = (s) => TONE[s] || (s.startsWith('blocked') ? 'bad' : s.startsWith('refused') ? 'warn' : 'plain');

export default function AdminAudit() {
  const [usage, setUsage] = useState(null);
  const [rows, setRows] = useState(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState(null);

  const [all, setAll] = useState([]);
  useEffect(() => { api('/ai/usage').then(({ data }) => setUsage(data)).catch(setError); api('/ai/audit?limit=500').then(({ data }) => setAll(data)).catch(() => {}); }, []);
  const days = lastNDays(14);
  const perDay = GROUPS.map((_, gi) => days.map((d) => all.filter((r) => dayKey(r.ts) === d && group(r.status) === gi).length));
  const costPerDay = days.map((d) => ({ x: d, y: all.filter((r) => dayKey(r.ts) === d).reduce((s, r) => s + Number(r.estimated_cost_usd), 0) }));
  const usd = (v) => `$${v.toFixed(v < 0.01 ? 5 : 3)}`;
  useEffect(() => { api(`/ai/audit?limit=100${filter ? `&status=${filter}` : ''}`).then(({ data }) => setRows(data)).catch(setError); }, [filter]);

  return (
    <>
      <Header title="AI audit & cost" sub="Every assistant request is logged with the masked question, prompt version, tokens, cost and guardrail outcome." />
      <ErrorNote error={error} />
      {usage && (
        <div className="totals four">
          <div><span className="muted">Requests</span><strong>{usage.totals.requests.toLocaleString('en-IN')}</strong></div>
          <div><span className="muted">Tokens in / out</span><strong>{usage.totals.promptTokens.toLocaleString('en-IN')} / {usage.totals.completionTokens.toLocaleString('en-IN')}</strong></div>
          <div><span className="muted">Spend so far</span><strong>${usage.totals.costUsd.toFixed(4)}</strong></div>
          <div className="accent"><span>Per 1,000 questions</span><strong>${usage.costPer1000Questions.usd} · ₹{usage.costPer1000Questions.inr}</strong></div>
        </div>
      )}
      {all.length > 0 && (
        <div className="chart-grid">
          <section className="card chart-card">
            <h3>Requests per day, by outcome</h3>
            <p className="muted small">Last 14 days (from the latest 500 audit entries)</p>
            <Columns stacked categories={days.map(shortDay)} series={GROUPS.map(([name], gi) => ({ name, values: perDay[gi], color: SERIES[gi] }))}
              format={(v) => `${v} request${v === 1 ? '' : 's'}`} axisFormat={(v) => String(v)} />
            <TableView columns={['Day', ...GROUPS.map(([n]) => n)]} rows={days.map((d, i) => [shortDay(d), ...perDay.map((g) => g[i])])} />
          </section>
          <section className="card chart-card">
            <h3>Azure OpenAI cost per day</h3>
            <p className="muted small">Estimated from logged tokens and the prices in .env</p>
            <LineChart points={costPerDay} name="Cost" format={usd} axisFormat={(v) => `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`} xLabel={(k) => shortDay(k)} height={220} />
            <TableView columns={['Day', 'Cost']} rows={costPerDay.map((p) => [shortDay(p.x), usd(p.y)])} />
          </section>
        </div>
      )}
      {usage?.byStatus.length > 0 && (
        <div className="bars card">
          {usage.byStatus.map((s) => (
            <button key={s.status} className={`bar-row ${filter === s.status ? 'on' : ''}`} onClick={() => setFilter(filter === s.status ? '' : s.status)}>
              <span className="bar-label">{s.status.replace(/_/g, ' ')}</span>
              <span className="bar"><i style={{ width: `${(s.requests / usage.totals.requests) * 100}%` }} /></span>
              <span className="num">{s.requests}</span>
              <span className="num muted">{s.avg_latency_ms ?? 0} ms</span>
            </button>
          ))}
          <p className="hint">Click a row to filter the log. Pricing used: ${usage.pricingUsdPer1M.inputPer1M} in / ${usage.pricingUsdPer1M.outputPer1M} out / ${usage.pricingUsdPer1M.embeddingPer1M} embedding per million tokens.</p>
        </div>
      )}

      <div className="card flush">
        <table className="ledger audit">
          <thead><tr><th>#</th><th>Time</th><th>Question (masked)</th><th>Outcome</th><th>Prompt</th><th className="num">Tokens</th><th className="num">Cost</th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td className="muted">{r.id}</td>
                <td className="nowrap">{when(r.ts)}</td>
                <td className="q">{r.masked_question}</td>
                <td><Pill tone={tone(r.status)}>{r.status.replace(/_/g, ' ')}</Pill>{r.guardrail_outcome !== 'pass' && <div className="muted small">{r.guardrail_outcome.replace(/_/g, ' ')}</div>}{r.escalated && <div className="small warn-text">escalated</div>}</td>
                <td className="small">{r.prompt_template ? `${r.prompt_template}@${r.prompt_version}` : '—'}</td>
                <td className="num">{r.total_tokens || '—'}</td>
                <td className="num">{Number(r.estimated_cost_usd) ? `$${Number(r.estimated_cost_usd).toFixed(5)}` : '—'}</td>
              </tr>
            ))}
            {rows?.length === 0 && <tr><td colSpan="7" className="empty-line">No requests logged yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
