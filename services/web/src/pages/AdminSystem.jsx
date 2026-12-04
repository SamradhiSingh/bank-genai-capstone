import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ErrorNote, Header, Pill } from '../ui.jsx';

export default function AdminSystem() {
  const [health, setHealth] = useState(null);
  const [config, setConfig] = useState(null);
  const [error, setError] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);

  // /health answers 503 when something is down, but the body still lists every service, so read it directly.
  const check = () => fetch('/api/health').then((r) => r.json()).then((d) => { setHealth(d); setCheckedAt(new Date()); }).catch(() => setHealth({ status: 'DOWN', services: {} }));
  useEffect(() => { check(); api('/ai/config').then(({ data }) => setConfig(data)).catch(setError); const t = setInterval(check, 10000); return () => clearInterval(t); }, []);

  return (
    <>
      <Header title="System health" sub={checkedAt ? `Checked ${checkedAt.toLocaleTimeString('en-IN')} · refreshes every 10 seconds` : undefined}>
        {health && <Pill tone={health.status === 'UP' ? 'ok' : 'bad'}>{health.status === 'UP' ? 'All services up' : 'Degraded'}</Pill>}
      </Header>
      <ErrorNote error={error} />
      <div className="health-grid">
        {health && Object.entries(health.services).map(([name, s]) => (
          <div key={name} className={`card health ${s.status === 'UP' ? '' : 'down'}`}>
            <div className="row between"><strong>{name}</strong><span className={`dot ${s.status === 'UP' ? 'up' : 'down'}`} aria-label={s.status} /></div>
            <ul>{Object.entries(s.checks || {}).map(([k, v]) => <li key={k}><span className="muted">{k}</span> {String(v)}</li>)}{s.error && <li className="dr">{s.error}</li>}</ul>
          </div>
        ))}
      </div>

      {config && (
        <div className="split">
          <div className="card">
            <h3>Azure OpenAI</h3>
            <dl className="kv">
              <dt>Chat deployment</dt><dd>{config.deployments.chat}</dd>
              <dt>Embedding deployment</dt><dd>{config.deployments.embedding}</dd>
              <dt>API version</dt><dd>{config.deployments.apiVersion}</dd>
              <dt>Active prompts</dt><dd>{Object.entries(config.prompts.active || {}).map(([k, v]) => `${k}@${v}`).join(', ')}</dd>
            </dl>
          </div>
          <div className="card">
            <h3>Retrieval & limits</h3>
            <dl className="kv">
              <dt>Chunk size / overlap</dt><dd>{config.rag.chunkSizeTokens} / {config.rag.chunkOverlapTokens} tokens</dd>
              <dt>Top-k / threshold</dt><dd>{config.rag.topK} / {config.rag.similarityThreshold}</dd>
              <dt>Context budget</dt><dd>{config.rag.maxContextTokens} tokens</dd>
              <dt>Per-user limit</dt><dd>{config.limits.rateLimitPerMinute} questions / minute</dd>
              <dt>Max question</dt><dd>{config.limits.maxInputChars} characters</dd>
            </dl>
          </div>
        </div>
      )}
    </>
  );
}
