import os from 'node:os';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth, requireRole } from './lib/auth.js';
import { createRedis, consume } from './lib/events.js';
import { badRequest } from './lib/errors.js';
import { log } from './lib/logger.js';
import { config, assertAzureConfigured } from './config.js';
import { pool, initStore, collectionStats } from './store.js';
import { ingest } from './rag/ingest.js';
import { blobContainer } from './rag/blob.js';
import { registry, listTemplates } from './prompts.js';
import { handleChat } from './assistant/pipeline.js';

const missing = assertAzureConfigured();
if (missing.length) log.warn('Azure settings missing; AI calls will fail until they are set', { missing });

const redis = createRedis(log);
const app = createApp({ jsonLimit: '64kb' });
healthRoute(app, {
  vectorDb: async () => `${(await pool.query("SELECT COUNT(*)::int c FROM rag_chunks WHERE collection='main'")).rows[0].c} chunks indexed`,
  blobStorage: async () => { await blobContainer().getProperties(); return `container ${config.blob.container} reachable`; },
  azureOpenAI: async () => (missing.length ? `not configured: ${missing.join(', ')}` : `deployments ${config.azure.chatDeployment} + ${config.azure.embeddingDeployment}`),
  prompts: async () => `active ${Object.entries(registry().active).map(([k, v]) => `${k}@${v}`).join(', ')}`,
});

/** Ask a question: returns answer, sources (document + page), confidence, token usage */
app.post('/ai/chat', requireAuth, async (req, res) => {
  res.json(await handleChat({ req, question: req.body?.question ?? req.body?.message }));
});

/** Explain the logged-in customer's recent transactions (function calling) */
app.post('/ai/explain-transactions', requireAuth, async (req, res) => {
  if (req.user.role !== 'CUSTOMER') throw badRequest('Only customers have transactions to explain');
  const count = Number(req.body?.count || 3);
  const question = req.body?.question || `Explain my last ${count} transactions in plain language.`;
  res.json(await handleChat({ req, question, endpoint: '/ai/explain-transactions', explainOptions: { accountId: req.body?.accountId, count } }));
});

/** ADMIN: (re-)run ingestion from Blob Storage. Unchanged blobs are skipped; changed ones replaced. */
app.post('/ai/ingest', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const report = await ingest({ force: req.body?.force === true, only: req.body?.document, trigger: 'api', correlationId: req.correlationId });
  res.json(report);
});

/** ADMIN: vector database statistics (documents, chunks per document, last run) */
app.get('/ai/stats', requireAuth, requireRole('ADMIN'), async (req, res) => {
  res.json(await collectionStats(req.query.collection || 'main'));
});

/** ADMIN: audit log (masked questions only) */
app.get('/ai/audit', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 500);
  const { rows } = await pool.query(
    `SELECT * FROM ai_audit_log WHERE ($1::text IS NULL OR status=$1 OR guardrail_outcome=$1) ORDER BY id DESC LIMIT $2`, [req.query.status || null, limit]);
  res.json(rows);
});

/** ADMIN: token usage and cost, including the estimated cost per 1,000 questions */
app.get('/ai/usage', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const { rows } = await pool.query(`
    SELECT status, COUNT(*)::int AS requests,
           COALESCE(SUM(prompt_tokens),0)::int AS prompt_tokens, COALESCE(SUM(completion_tokens),0)::int AS completion_tokens,
           COALESCE(SUM(embedding_tokens),0)::int AS embedding_tokens, COALESCE(SUM(estimated_cost_usd),0)::float AS cost_usd,
           ROUND(AVG(latency_ms))::int AS avg_latency_ms
      FROM ai_audit_log GROUP BY status ORDER BY requests DESC`);
  const total = rows.reduce((a, r) => ({ requests: a.requests + r.requests, cost: a.cost + r.cost_usd, p: a.p + r.prompt_tokens, c: a.c + r.completion_tokens, e: a.e + r.embedding_tokens }), { requests: 0, cost: 0, p: 0, c: 0, e: 0 });
  const answered = rows.filter((r) => r.status === 'answered');
  const ans = answered.reduce((a, r) => ({ n: a.n + r.requests, cost: a.cost + r.cost_usd, p: a.p + r.prompt_tokens, c: a.c + r.completion_tokens }), { n: 0, cost: 0, p: 0, c: 0 });
  const perQ = total.requests ? total.cost / total.requests : 0;
  res.json({
    pricingUsdPer1M: config.pricing,
    totals: { requests: total.requests, promptTokens: total.p, completionTokens: total.c, embeddingTokens: total.e, costUsd: Number(total.cost.toFixed(6)) },
    averages: {
      tokensPerAnsweredQuestion: ans.n ? { prompt: Math.round(ans.p / ans.n), completion: Math.round(ans.c / ans.n) } : null,
      costPerQuestionUsd: Number(perQ.toFixed(8)),
    },
    costPer1000Questions: { usd: Number((perQ * 1000).toFixed(4)), inr: Number((perQ * 1000 * config.pricing.usdToInr).toFixed(2)), basis: 'average over all logged requests (blocked and not-found requests cost little or nothing)' },
    byStatus: rows,
  });
});

/** ADMIN: active configuration and prompt versions */
app.get('/ai/config', requireAuth, requireRole('ADMIN'), (req, res) => {
  res.json({ rag: config.rag, generation: config.generation, limits: config.limits, deployments: { chat: config.azure.chatDeployment, embedding: config.azure.embeddingDeployment, apiVersion: config.azure.apiVersion }, prompts: registry(), templates: listTemplates() });
});

finishApp(app);

await initStore();
listen(app, config.port, log);

// Re-ingest automatically when document-service reports an upload or deletion (debounced)
let timer;
const pending = new Set();
await consume(redis, {
  group: 'ai-assistant-ingestion', consumer: os.hostname(), log, types: ['document.uploaded', 'document.deleted'],
  handler: async (ev, l) => {
    pending.add(ev.payload.name);
    l.info('document change received; ingestion scheduled', { document: ev.payload.name });
    clearTimeout(timer);
    timer = setTimeout(() => {
      pending.clear();
      ingest({ trigger: 'event', correlationId: ev.correlationId }).catch((e) => log.error('event-triggered ingestion failed', { error: e.message }));
    }, 2000);
  },
});
