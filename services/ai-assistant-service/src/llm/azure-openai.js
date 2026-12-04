/**
 * Azure OpenAI client (REST, no SDK) so every behaviour is explicit and testable:
 *  - endpoint, key, API version and deployment names come from environment variables
 *  - retries with exponential back-off + jitter for 429 (honouring Retry-After), 5xx, network errors, timeouts
 *  - per-call timeout (AbortController)
 *  - content-filter results (prompt or completion) surfaced as ContentFilterError, never retried
 *  - token usage read from the API response's `usage` field and logged for every call
 */
import { config } from '../config.js';
import { log } from '../lib/logger.js';

export class LlmError extends Error {
  constructor(code, message, { status, retryable = false, attempts } = {}) {
    super(message);
    this.code = code; this.status = status; this.retryable = retryable; this.attempts = attempts;
  }
}
export class ContentFilterError extends LlmError {
  constructor(stage, categories) {
    super('CONTENT_FILTERED', `Azure OpenAI content filter blocked the ${stage}`, { status: 400 });
    this.stage = stage; this.categories = categories;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt) => Math.min(20000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 400);
// parameters some newer (reasoning) deployments reject; remembered per deployment once detected
const unsupported = new Map();

function filteredCategories(cfr) {
  if (!cfr) return [];
  return Object.entries(cfr).filter(([, v]) => v && (v.filtered || v.detected)).map(([k, v]) => `${k}${v.severity ? `:${v.severity}` : ''}`);
}

async function post(deployment, op, body, { correlationId, task } = {}) {
  const a = config.azure;
  if (!a.endpoint || !a.apiKey || !deployment) throw new LlmError('NOT_CONFIGURED', 'Azure OpenAI is not configured (endpoint, key or deployment missing)');
  const url = `${a.endpoint}/openai/deployments/${encodeURIComponent(deployment)}/${op}?api-version=${encodeURIComponent(a.apiVersion)}`;
  const l = log.child({ correlationId, task, deployment });
  let lastErr;
  for (let attempt = 1; attempt <= a.maxRetries + 1; attempt++) {
    const started = Date.now();
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'api-key': a.apiKey, ...(correlationId ? { 'x-ms-client-request-id': correlationId.slice(0, 36) } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(a.timeoutMs),
      });
    } catch (e) {
      const timeout = e.name === 'TimeoutError' || e.name === 'AbortError';
      lastErr = new LlmError(timeout ? 'TIMEOUT' : 'NETWORK', timeout ? `Azure OpenAI did not respond within ${a.timeoutMs} ms` : `Azure OpenAI unreachable: ${e.message}`, { retryable: true, attempts: attempt });
      if (attempt <= a.maxRetries) { const w = backoff(attempt); l.warn('azure openai call failed, retrying', { code: lastErr.code, attempt, waitMs: w }); await sleep(w); continue; }
      throw lastErr;
    }
    const data = await res.json().catch(() => ({}));
    const latencyMs = Date.now() - started;
    if (res.ok) return { data, latencyMs, attempts: attempt, sent: body };

    const err = data.error || {};
    const msg = err.message || `HTTP ${res.status}`;
    // prompt blocked by the content filter: never retry
    if (res.status === 400 && (err.code === 'content_filter' || err.innererror?.code === 'ResponsibleAIPolicyViolation')) {
      throw new ContentFilterError('prompt', filteredCategories(err.innererror?.content_filter_result));
    }
    // newer deployments may reject sampling params: drop the param and retry immediately
    const bad = res.status === 400 && /unsupported (parameter|value)/i.test(msg) && ['temperature', 'top_p', 'max_tokens'].find((p) => msg.includes(`'${p}'`) || msg.includes(`"${p}"`) || msg.includes(p));
    if (bad && body[bad] !== undefined) {
      unsupported.set(deployment, new Set([...(unsupported.get(deployment) || []), bad]));
      l.warn('deployment does not support a parameter; retrying without it', { param: bad });
      body = adaptBody(deployment, body);
      attempt -= 1; // does not count as a retry
      continue;
    }
    const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
    lastErr = new LlmError(res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`, msg, { status: res.status, retryable, attempts: attempt });
    if (retryable && attempt <= a.maxRetries) {
      const ra = Number(res.headers.get('retry-after-ms')) || Number(res.headers.get('retry-after')) * 1000;
      const w = ra > 0 ? Math.min(ra, 30000) : backoff(attempt);
      l.warn('azure openai returned retryable error', { status: res.status, attempt, waitMs: w });
      await sleep(w);
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

function adaptBody(deployment, body) {
  const skip = unsupported.get(deployment);
  if (!skip) return body;
  const b = { ...body };
  if (skip.has('temperature')) delete b.temperature;
  if (skip.has('top_p')) delete b.top_p;
  if (skip.has('max_tokens') && b.max_tokens !== undefined) { b.max_completion_tokens = Math.max(b.max_tokens, 2000); delete b.max_tokens; }
  return b;
}

/**
 * Chat completion. Returns { message, finishReason, usage, latencyMs, attempts, model, params }.
 * usage = { promptTokens, completionTokens, totalTokens } straight from the API response.
 */
export async function chat({ messages, temperature, topP, maxTokens, tools, toolChoice, jsonMode, correlationId, task = 'chat', deployment = config.azure.chatDeployment }) {
  let body = {
    messages,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { top_p: topP } : {}),
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
    ...(tools ? { tools, tool_choice: toolChoice || 'auto' } : {}),
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };
  body = adaptBody(deployment, body);
  const { data, latencyMs, attempts, sent } = await post(deployment, 'chat/completions', body, { correlationId, task });
  body = sent; // the parameters actually used (some deployments reject sampling parameters)
  const choice = data.choices?.[0] || {};
  const usage = {
    promptTokens: data.usage?.prompt_tokens ?? 0,
    completionTokens: data.usage?.completion_tokens ?? 0,
    totalTokens: data.usage?.total_tokens ?? 0,
  };
  log.info('azure openai chat call', { correlationId, task, deployment, model: data.model, ...usage, latencyMs, attempts, finishReason: choice.finish_reason, temperature: body.temperature, topP: body.top_p, maxTokens: body.max_tokens ?? body.max_completion_tokens });
  if (choice.finish_reason === 'content_filter') throw new ContentFilterError('completion', filteredCategories(choice.content_filter_results));
  return { message: choice.message || {}, finishReason: choice.finish_reason, usage, latencyMs, attempts, model: data.model, params: { temperature: body.temperature, topP: body.top_p, maxTokens: body.max_tokens ?? body.max_completion_tokens } };
}

/** Embeddings for many texts (batched). Returns { vectors, tokens }. */
export async function embed(texts, { correlationId, task = 'embedding', batchSize = 16 } = {}) {
  const vectors = [];
  let tokens = 0;
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const dims = config.azure.embeddingDimensions;
    const { data, latencyMs, attempts } = await post(config.azure.embeddingDeployment, 'embeddings',
      { input: batch, ...(dims && dims !== 1536 ? { dimensions: dims } : {}) }, { correlationId, task });
    const sorted = [...data.data].sort((a, b) => a.index - b.index);
    vectors.push(...sorted.map((d) => d.embedding));
    tokens += data.usage?.prompt_tokens ?? 0;
    log.info('azure openai embedding call', { correlationId, task, deployment: config.azure.embeddingDeployment, inputs: batch.length, promptTokens: data.usage?.prompt_tokens, latencyMs, attempts });
  }
  return { vectors, tokens };
}
