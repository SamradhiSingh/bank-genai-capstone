import { useEffect, useRef, useState } from 'react';
import { api, when } from '../api.js';
import { ErrorNote, Header, Pill } from '../ui.jsx';
import { HBars } from '../charts.jsx';

const kb = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function AdminDocuments() {
  const [docs, setDocs] = useState(null);
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState('');
  const [report, setReport] = useState(null);
  const file = useRef(null);

  const load = async () => {
    try {
      const [d, s] = await Promise.all([api('/documents'), api('/ai/stats')]);
      setDocs(d.data); setStats(s.data);
    } catch (e) { setError(e); }
  };
  useEffect(() => { load(); }, []);
  // Uploads are indexed automatically (document.uploaded event); poll briefly so the chunk counts appear.
  const watch = () => { let n = 0; const t = setInterval(() => { load(); if (++n > 6) clearInterval(t); }, 2000); };

  async function upload(e) {
    e.preventDefault();
    const f = file.current.files[0];
    if (!f) return;
    const form = new FormData(); form.append('file', f);
    setBusy('upload'); setError(null);
    try { await api('/documents', { method: 'POST', form }); file.current.value = ''; await load(); watch(); } catch (err) { setError(err); } finally { setBusy(''); }
  }
  async function remove(name) {
    if (!window.confirm(`Delete ${name} from Blob Storage? Kosha will stop using it for answers.`)) return;
    setBusy(name);
    try { await api(`/documents/${encodeURIComponent(name)}`, { method: 'DELETE' }); await load(); watch(); } catch (err) { setError(err); } finally { setBusy(''); }
  }
  async function ingest(force) {
    setBusy('ingest'); setError(null);
    try { setReport((await api('/ai/ingest', { method: 'POST', body: { force } })).data); await load(); } catch (err) { setError(err); } finally { setBusy(''); }
  }
  const indexed = Object.fromEntries((stats?.documents || []).map((d) => [d.blob_path.split('/').pop(), d]));

  return (
    <>
      <Header title="Policy documents" sub={docs ? `Azure Blob Storage container “${docs.container}” · ${stats?.totalChunks ?? 0} chunks in the vector index` : undefined}>
        <button className="btn" disabled={!!busy} onClick={() => ingest(false)}>{busy === 'ingest' ? 'Indexing…' : 'Re-index changes'}</button>
        <button className="btn" disabled={!!busy} onClick={() => ingest(true)}>Rebuild index</button>
      </Header>

      <form className="card upload" onSubmit={upload}>
        <div>
          <h3>Upload a policy</h3>
          <p className="muted">PDF, Word, text or Markdown, up to 15 MB. Kosha indexes it within a few seconds and starts citing it.</p>
        </div>
        <input ref={file} type="file" accept=".pdf,.docx,.txt,.md" required />
        <button className="btn primary" disabled={!!busy}>{busy === 'upload' ? 'Uploading…' : 'Upload'}</button>
      </form>
      <ErrorNote error={error} />
      {report && (
        <div className="note ok" role="status">
          Indexed in {(report.ms / 1000).toFixed(1)} s: {report.added.length} added, {report.updated.length} updated, {report.unchanged.length} unchanged, {report.removed.length} removed
          {report.failed.length > 0 && `, ${report.failed.length} failed`} · {report.chunksWritten} chunks, {report.embeddingTokens} embedding tokens.
        </div>
      )}

      {stats?.documents?.length > 0 && (
        <div className="chart-grid">
          <section className="card chart-card">
            <h3>Chunks per document</h3>
            <p className="muted small">What is in the vector index ({stats.totalChunks} chunks, {stats.totalTokens?.toLocaleString('en-IN')} tokens)</p>
            <HBars items={stats.documents.map((d) => ({ label: d.document_name, value: d.stored_chunks }))} />
          </section>
          <section className="card chart-card">
            <h3>Last ingestion</h3>
            {stats.lastRun ? (
              <dl className="kv">
                <dt>When</dt><dd>{when(stats.lastRun.finished_at || stats.lastRun.started_at)}</dd>
                <dt>Trigger</dt><dd>{stats.lastRun.trigger}</dd>
                <dt>Added / updated</dt><dd>{stats.lastRun.report?.added?.length ?? 0} / {stats.lastRun.report?.updated?.length ?? 0}</dd>
                <dt>Unchanged (skipped)</dt><dd>{stats.lastRun.report?.unchanged?.length ?? 0}</dd>
                <dt>Chunks written</dt><dd>{stats.lastRun.report?.chunksWritten ?? 0}</dd>
                <dt>Embedding tokens</dt><dd>{stats.lastRun.report?.embeddingTokens ?? 0}</dd>
                <dt>Took</dt><dd>{((stats.lastRun.report?.ms ?? 0) / 1000).toFixed(1)} s</dd>
              </dl>
            ) : <p className="muted">No ingestion has run yet.</p>}
          </section>
        </div>
      )}

      <div className="card flush">
        <table className="ledger">
          <thead><tr><th>Document</th><th>Size</th><th>Uploaded</th><th>Index</th><th className="num">Pages</th><th className="num">Chunks</th><th /></tr></thead>
          <tbody>
            {docs?.items.map((d) => {
              const ix = indexed[d.name];
              return (
                <tr key={d.name}>
                  <td><strong>{ix?.document_name || d.name}</strong><div className="muted small">{d.blobPath}</div></td>
                  <td>{kb(d.size)}</td>
                  <td>{when(d.lastModified)}</td>
                  <td>{!ix ? <Pill tone="warn">waiting</Pill> : ix.etag === d.etag ? <Pill tone="ok">current</Pill> : <Pill tone="warn">outdated</Pill>}</td>
                  <td className="num">{ix?.pages ?? '—'}</td>
                  <td className="num">{ix?.stored_chunks ?? '—'}</td>
                  <td className="num">
                    <a className="link" href={`/api/documents/${encodeURIComponent(d.name)}`} onClick={(e) => { e.preventDefault(); download(d.name); }}>Open</a>{' '}
                    <button className="link danger" disabled={busy === d.name} onClick={() => remove(d.name)}>Delete</button>
                  </td>
                </tr>
              );
            })}
            {docs?.items.length === 0 && <tr><td colSpan="7" className="empty-line">No documents yet. Upload the bank's policies so Kosha can answer from them.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

async function download(name) {
  const res = await fetch(`/api/documents/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${sessionStorage.getItem('kosha.token')}` } });
  const url = URL.createObjectURL(await res.blob());
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
