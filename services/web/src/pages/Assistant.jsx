import { useEffect, useRef, useState } from 'react';
import { api, inr } from '../api.js';
import { Header, Pill } from '../ui.jsx';

const SUGGESTED = [
  'What is the minimum balance for a savings account?',
  'How long do I have to dispute a card transaction?',
  'What are the charges for using my card abroad?',
  'Explain my last 3 transactions',
];

const STATUS = {
  answered: ['Answered from bank documents', 'ok'],
  not_found: ['Not in the bank documents', 'plain'],
  escalated: ['Passed to a person', 'warn'],
  refused_out_of_scope: ['Outside banking', 'plain'],
  refused_action: ['Can’t act for you', 'plain'],
  refused_data_access: ['Other customers’ data', 'warn'],
  blocked_injection: ['Blocked: unsafe instruction', 'bad'],
  content_filtered: ['Blocked by content filter', 'bad'],
  blocked_output: ['Answer withheld', 'bad'],
  rate_limited: ['Too many questions', 'warn'],
  format_error: ['Could not format answer', 'warn'],
  error: ['Service unavailable', 'bad'],
};

export default function Assistant({ user }) {
  const [thread, setThread] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(user.role === 'ADMIN');
  const end = useRef(null);

  useEffect(() => {
    const preset = sessionStorage.getItem('kosha.ask');
    if (preset) { sessionStorage.removeItem('kosha.ask'); ask(preset); }
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [thread, busy]);

  async function ask(question) {
    const q = question.trim();
    if (!q || busy) return;
    setText(''); setBusy(true);
    setThread((t) => [...t, { role: 'user', text: q }]);
    const explain = /^explain my last (\d+|three|five) transactions?$/i.exec(q);
    try {
      const { data } = explain
        ? await api('/ai/explain-transactions', { method: 'POST', body: { count: Number(explain[1]) || (explain[1] === 'five' ? 5 : 3) } })
        : await api('/ai/chat', { method: 'POST', body: { question: q } });
      setThread((t) => [...t.slice(0, -1), { ...t.at(-1), masked: data.guardrails?.piiMasked?.length ? data.maskedQuestion : null }, { role: 'assistant', ...data }]);
    } catch (err) {
      setThread((t) => [...t, { role: 'assistant', status: err.status === 429 ? 'rate_limited' : 'error', answer: err.message, error: true }]);
    } finally { setBusy(false); }
  }

  return (
    <div className="assistant">
      <Header title="Ask Kosha" sub="Answers come only from Kosha Bank's published policies, with the page they came from.">
        <label className="switch-row"><input type="checkbox" checked={details} onChange={(e) => setDetails(e.target.checked)} /> Show technical details</label>
      </Header>

      <div className="thread">
        {thread.length === 0 && (
          <div className="starter">
            <p className="muted">Try one of these, or ask your own question.</p>
            <div className="chips">{SUGGESTED.filter((s) => user.role === 'CUSTOMER' || !s.startsWith('Explain')).map((s) => <button key={s} className="chip" onClick={() => ask(s)}>{s}</button>)}</div>
          </div>
        )}
        {thread.map((m, i) => (m.role === 'user' ? <UserBubble key={i} m={m} /> : <Reply key={i} m={m} details={details} />))}
        {busy && <div className="msg bot"><div className="typing" aria-label="Kosha is answering"><i /><i /><i /></div></div>}
        <div ref={end} />
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <textarea rows="2" value={text} maxLength={2000} placeholder="Ask about fees, accounts, cards, loans or your recent transactions"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(text); } }} />
        <button className="btn primary" disabled={busy || !text.trim()}>Ask</button>
      </form>
      <p className="hint center">Don't type card numbers, Aadhaar or passwords. If you do, they are masked before anything is sent or stored.</p>
    </div>
  );
}

function UserBubble({ m }) {
  return (
    <div className="msg me">
      <div className="bubble">{m.text}</div>
      {m.masked && <div className="masked">Sent as: {m.masked}</div>}
    </div>
  );
}

function Reply({ m, details }) {
  const [label, tone] = m.route === 'tool' && m.status === 'answered' ? ['From your transactions', 'ok'] : STATUS[m.status] || [m.status, 'plain'];
  const g = m.guardrails || {};
  return (
    <div className="msg bot">
      <div className="bubble">
        <div className="reply-head">
          <Pill tone={tone}>{label}</Pill>
          {m.confidence && <Pill tone="plain" title="Model's own confidence in this answer">confidence {m.confidence}</Pill>}
          {g.piiMasked?.length > 0 && <Pill tone="warn">masked {g.piiMasked.join(', ').toLowerCase()}</Pill>}
        </div>
        <p className="answer">{m.answer}</p>

        {m.transactions?.length > 0 && (
          <table className="ledger compact">
            <tbody>
              {m.transactions.map((t, i) => (
                <tr key={i}>
                  <td className={`num ${t.direction === 'CREDIT' ? 'cr' : 'dr'}`}>{t.direction === 'CREDIT' ? '+' : '−'}{inr(t.amount)}</td>
                  <td>{t.explanation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {m.sources?.length > 0 && (
          <div className="sources">
            <span className="muted small">Sources</span>
            {m.sources.map((s) => <span className="source" key={s.document + s.page} title={s.blobPath}>{s.document}<b>p.{s.page}</b></span>)}
          </div>
        )}
        {m.escalated && <div className="note warn small">A member of our team will follow up. Reference {m.auditId}.</div>}
        {m.disclaimer && !m.error && <p className="disclaimer">{m.disclaimer}</p>}

        {details && !m.error && (
          <details className="tech">
            <summary>How this answer was made</summary>
            <dl>
              <dt>Route</dt><dd>{m.route || (m.status?.startsWith('blocked') || m.status?.startsWith('refused') ? 'stopped by input guardrail' : 'rag')}</dd>
              <dt>Prompt</dt><dd>{m.prompt || 'none (no model call)'}</dd>
              <dt>Model</dt><dd>{m.model || '—'}</dd>
              <dt>Tokens</dt><dd>{m.usage ? `${m.usage.promptTokens} in · ${m.usage.completionTokens} out · ${m.usage.embeddingTokens} embedding` : '—'}</dd>
              <dt>Cost</dt><dd>{m.usage ? `$${m.usage.estimatedCostUsd.toFixed(6)}` : '—'}</dd>
              <dt>Guardrails</dt><dd>scope {g.scope || '—'} · injection {g.injection?.blocked ? `blocked (${g.injection.patterns.join(', ')})` : 'clear'}</dd>
              <dt>Audit</dt><dd>#{m.auditId}</dd>
            </dl>
            {m.toolCalls?.length > 0 && (
              <>
                <h4>Tool calls</h4>
                <ul className="tools">{m.toolCalls.map((t, i) => <li key={i}><code>{t.name}({JSON.stringify(t.arguments)})</code> → {t.status}{t.rows != null ? `, ${t.rows} rows` : ''}</li>)}</ul>
              </>
            )}
            {m.retrieval?.chunks?.length > 0 && (
              <>
                <h4>Retrieved passages (top {m.retrieval.topK}, threshold {m.retrieval.threshold})</h4>
                <ul className="chunks">
                  {m.retrieval.chunks.map((c, i) => (
                    <li key={i}><span className="sim" style={{ '--w': `${Math.round((c.similarity || 0) * 100)}%` }}>{(c.similarity ?? 0).toFixed(3)}</span>{c.document} p.{c.page}{c.pageEnd && c.pageEnd !== c.page ? `–${c.pageEnd}` : ''}</li>
                  ))}
                </ul>
              </>
            )}
          </details>
        )}
      </div>
    </div>
  );
}
