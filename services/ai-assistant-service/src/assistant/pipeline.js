/**
 * The AI request pipeline, in order:
 *   rate limit -> input size limit -> PII masking -> prompt-injection check -> human escalation
 *   -> scope check -> route (own transactions = function calling, everything else = RAG)
 *   -> output guardrails -> disclaimer -> audit log
 * Every request, including blocked ones, writes one audit row.
 */
import { AppError } from '../lib/errors.js';
import { config } from '../config.js';
import { maskPII } from '../guardrails/pii.js';
import { detectInjection, detectEscalation, checkScope, isTransactionQuestion, DISCLAIMER, ESCALATION } from '../guardrails/input.js';
import { answerQuestion } from '../rag/answer.js';
import { explainTransactions } from './explain.js';
import { ContentFilterError, LlmError } from '../llm/azure-openai.js';
import { writeAudit } from '../audit.js';
import { costUsd } from '../config.js';

/* ---------- per-user rate limit (sliding 60 s window) ---------- */
const windows = new Map();
export function rateLimit(userId) {
  const now = Date.now();
  const list = (windows.get(userId) || []).filter((t) => now - t < 60_000);
  if (list.length >= config.limits.rateLimitPerMinute) {
    const retryIn = Math.ceil((60_000 - (now - list[0])) / 1000);
    throw new AppError(429, 'AI_RATE_LIMITED', `You can ask ${config.limits.rateLimitPerMinute} questions per minute. Try again in ${retryIn} s.`, { retryAfterSeconds: retryIn });
  }
  list.push(now);
  windows.set(userId, list);
}
setInterval(() => { const now = Date.now(); for (const [k, v] of windows) if (!v.some((t) => now - t < 60_000)) windows.delete(k); }, 60_000).unref();

const zero = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

function response(base, extra) {
  const usage = extra.usage || zero;
  const embeddingTokens = extra.embeddingTokens || 0;
  return {
    status: extra.status,
    answer: extra.answer,
    sources: extra.sources || [],
    confidence: extra.confidence ?? null,
    escalated: !!extra.escalated,
    disclaimer: DISCLAIMER,
    ...(extra.items ? { transactions: extra.items } : {}),
    ...(extra.toolCalls ? { toolCalls: extra.toolCalls } : {}),
    guardrails: base.guardrails,
    maskedQuestion: base.maskedQuestion,
    usage: { ...usage, embeddingTokens, estimatedCostUsd: Number(costUsd({ ...usage, embeddingTokens }).toFixed(8)) },
    prompt: extra.template ? `${extra.template.id}@${extra.template.version}` : null,
    model: extra.model || null,
    ...(extra.retrieved ? { retrieval: { topK: extra.topK, threshold: extra.threshold, chunks: extra.retrieved } } : {}),
  };
}

export async function handleChat({ req, question, endpoint = '/ai/chat', explainOptions, skipRateLimit = false }) {
  const started = Date.now();
  const user = req.user;
  if (!skipRateLimit) rateLimit(user.id); // the offline evaluation script skips it

  const raw = String(question ?? '').trim();
  if (!raw) throw new AppError(400, 'EMPTY_QUESTION', 'Please type a question');
  if (raw.length > config.limits.maxInputChars) {
    await writeAudit({ userId: user.id, correlationId: req.correlationId, endpoint, status: 'rejected_too_long', guardrailOutcome: 'input_too_long', guardrailDetails: { chars: raw.length, limit: config.limits.maxInputChars }, latencyMs: Date.now() - started });
    throw new AppError(413, 'QUESTION_TOO_LONG', `Your question is ${raw.length} characters; the limit is ${config.limits.maxInputChars}. Please shorten it.`);
  }

  const pii = maskPII(raw);
  const q = pii.masked;
  const guardrails = { piiMasked: pii.piiFound, injection: { blocked: false, patterns: [] }, scope: 'ok' };
  const base = { guardrails, maskedQuestion: q };
  const audit = (r, outcome, details = {}) => writeAudit({
    userId: user.id, correlationId: req.correlationId, endpoint, status: r.status, guardrailOutcome: outcome,
    guardrailDetails: { piiTypes: pii.piiFound, ...details }, maskedQuestion: q, template: r.template, deployment: r.model ? config.azure.chatDeployment : null,
    params: r.params, usage: r.usage, embeddingTokens: r.embeddingTokens, retrieved: r.retrieved || r.sources, toolCalls: r.toolCalls,
    confidence: r.confidence, escalated: r.escalated, latencyMs: Date.now() - started, error: r.error,
  });
  const piiOutcome = pii.piiFound.length ? 'pii_masked' : 'pass';

  // 1) prompt injection -> block (logged)
  const inj = detectInjection(q);
  if (inj.blocked) {
    guardrails.injection = inj;
    const r = { status: 'blocked_injection', answer: "I can't help with that request. I can answer questions about the bank's products, fees and policies, or explain your own transactions." };
    req.log.warn('prompt injection blocked', { patterns: inj.patterns });
    const a = await audit(r, 'blocked_injection', { patterns: inj.patterns });
    return { ...response(base, r), auditId: a.id };
  }
  // 2) the customer asks for a person -> escalate (logged)
  if (detectEscalation(q)) {
    const r = { status: 'escalated', answer: ESCALATION, escalated: true };
    const a = await audit(r, 'escalated_on_request');
    return { ...response(base, r), auditId: a.id };
  }
  // 3) scope: actions, other customers' data, non-banking topics
  const scope = checkScope(q);
  if (!scope.ok) {
    guardrails.scope = scope.reason;
    const r = { status: scope.reason, answer: scope.message };
    const a = await audit(r, scope.reason);
    return { ...response(base, r), auditId: a.id };
  }

  // 4) route: own transactions -> function calling; everything else -> RAG
  let r;
  try {
    r = explainOptions || isTransactionQuestion(q)
      ? { ...(await explainTransactions({ user, token: req.token, correlationId: req.correlationId, question: q, ...(explainOptions || {}) })), route: 'tool' }
      : { ...(await answerQuestion(q, { correlationId: req.correlationId })), route: 'rag' };
  } catch (e) {
    if (e instanceof ContentFilterError) {
      r = { status: 'content_filtered', answer: "Your message or my reply was blocked by our content safety filter. Please rephrase your question about our banking services.", error: `${e.stage}: ${e.categories.join(',')}` };
      const a = await audit(r, 'content_filtered', { stage: e.stage, categories: e.categories });
      return { ...response(base, r), auditId: a.id };
    }
    if (e instanceof LlmError) {
      const a = await audit({ status: 'error', error: `${e.code}: ${e.message}` }, piiOutcome, { attempts: e.attempts });
      throw new AppError(e.code === 'RATE_LIMITED' ? 503 : 502, 'AI_UNAVAILABLE', 'The AI assistant is busy or unavailable right now. Please try again in a minute.', { auditId: a.id, reason: e.code });
    }
    throw e;
  }

  // 5) low confidence -> offer a human (logged as escalation)
  if (r.status === 'answered' && r.confidence === 'low') {
    r.escalated = true;
    r.answer += '\n\nI’m not fully confident in this answer, so I have also flagged it for a member of our team to follow up.';
  }
  const outcome = r.status === 'blocked_output' ? 'blocked_output' : r.toolCalls?.some((t) => t.status === 'denied_not_owner') ? 'tool_access_denied' : piiOutcome;
  const a = await audit(r, outcome, { route: r.route, ...(r.outputPiiMasked?.length ? { outputPiiMasked: r.outputPiiMasked } : {}) });
  req.log.info('ai request completed', { status: r.status, route: r.route, ...r.usage, embeddingTokens: r.embeddingTokens || 0, auditId: a.id });
  return { ...response(base, r), route: r.route, auditId: a.id };
}
