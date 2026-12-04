import { pool } from './store.js';
import { costUsd } from './config.js';

/** One audit row per AI request. Only the PII-masked question is stored, never the raw text. */
export async function writeAudit(e) {
  const usage = e.usage || {};
  const cost = costUsd({ promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, embeddingTokens: e.embeddingTokens });
  const { rows } = await pool.query(
    `INSERT INTO ai_audit_log (user_id, correlation_id, endpoint, status, guardrail_outcome, guardrail_details, masked_question,
       prompt_template, prompt_version, model_deployment, temperature, top_p, max_tokens, prompt_tokens, completion_tokens, total_tokens,
       embedding_tokens, estimated_cost_usd, retrieved_sources, tool_calls, confidence, escalated, latency_ms, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING id`,
    [e.userId || null, e.correlationId || null, e.endpoint, e.status, e.guardrailOutcome, e.guardrailDetails || null, e.maskedQuestion || null,
      e.template?.id || null, e.template?.version || null, e.deployment || null, e.params?.temperature ?? null, e.params?.topP ?? null, e.params?.maxTokens ?? null,
      usage.promptTokens || 0, usage.completionTokens || 0, usage.totalTokens || 0, e.embeddingTokens || 0, cost,
      e.retrieved ? JSON.stringify(e.retrieved) : null, e.toolCalls ? JSON.stringify(e.toolCalls) : null, e.confidence || null, !!e.escalated, e.latencyMs || null, e.error || null]);
  return { id: Number(rows[0].id), estimatedCostUsd: cost };
}
