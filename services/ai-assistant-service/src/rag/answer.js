/**
 * RAG query pipeline:
 *  1. embed the question (Azure OpenAI embedding deployment)
 *  2. top-k similarity search in pgvector
 *  3. nothing above the similarity threshold -> safe "not found", WITHOUT calling the chat model
 *  4. build the prompt from the versioned template, with retrieved chunks as numbered context (token budget enforced)
 *  5. chat completion in JSON mode -> validate schema (one repair attempt) -> keep only sources that were retrieved
 *  6. no valid source => no answer (grounding rule)
 */
import { embed, chat } from '../llm/azure-openai.js';
import { countTokens, countMessageTokens } from '../llm/tokens.js';
import { searchChunks } from '../store.js';
import { loadTemplate, renderMessages, generationParams } from '../prompts.js';
import { validateRagJson, groundSources, checkOutput, CANARY } from '../guardrails/output.js';
import { NOT_FOUND } from '../guardrails/input.js';
import { config } from '../config.js';

const addUsage = (a, b) => ({ promptTokens: a.promptTokens + (b.promptTokens || 0), completionTokens: a.completionTokens + (b.completionTokens || 0), totalTokens: a.totalTokens + (b.totalTokens || 0) });

export async function retrieve(question, { topK = config.rag.topK, collection = 'main', correlationId } = {}) {
  const { vectors, tokens } = await embed([question], { correlationId, task: 'query-embedding' });
  const hits = await searchChunks(vectors[0], { k: topK, collection });
  return { hits, embeddingTokens: tokens };
}

/** Pack retrieved chunks into the context, best first, until the token budget is used. */
export function buildContext(chunks, maxTokens = config.rag.maxContextTokens) {
  const parts = [];
  const used = [];
  let total = 0;
  for (const c of chunks) {
    const pages = c.page_end && c.page_end !== c.page ? `Pages: ${c.page}-${c.page_end}` : `Page: ${c.page}`;
    const block = `[${used.length + 1}] Document: ${c.document_name} | ${pages}\n${c.content}`;
    const n = countTokens(block);
    if (total + n > maxTokens && used.length) break;
    parts.push(block);
    used.push(c);
    total += n;
  }
  return { text: parts.join('\n\n'), used, tokens: total };
}

export async function answerQuestion(question, { correlationId, overrides = {} } = {}) {
  const started = Date.now();
  const topK = overrides.topK ?? config.rag.topK;
  const threshold = overrides.threshold ?? config.rag.similarityThreshold;
  const collection = overrides.collection ?? 'main';
  const t = loadTemplate('rag-answer', overrides.templateVersion);
  const params = generationParams(t, overrides);
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  const { hits, embeddingTokens } = await retrieve(question, { topK, collection, correlationId });
  const retrieved = hits.map((h) => ({ document: h.document_name, page: h.page, pageEnd: h.page_end, similarity: Number(h.similarity.toFixed(4)), chunkId: h.chunk_id, passed: h.similarity >= threshold }));
  const passing = hits.filter((h) => h.similarity >= threshold);
  const base = { template: { id: t.id, version: t.version }, params, retrieved, threshold, topK, embeddingTokens };

  if (!passing.length) {
    return { ...base, status: 'not_found', answer: NOT_FOUND, sources: [], confidence: 'low', usage, modelCalled: false, latencyMs: Date.now() - started };
  }

  const ctx = buildContext(passing);
  const messages = renderMessages(t, { context: ctx.text, question, canary: CANARY, bank: 'Kosha Bank' });
  const estimatedPromptTokens = countMessageTokens(messages);
  let r = await chat({ messages, ...params, jsonMode: !!t.jsonOutput, correlationId, task: `rag-answer@${t.version}` });
  usage = addUsage(usage, r.usage);
  const model = r.model;
  const out = { ...base, model, estimatedPromptTokens, contextTokens: ctx.tokens, chunksInContext: ctx.used.length };

  if (!t.jsonOutput) {
    // plain-text templates (used only in experiment E1): no structured sources to verify
    const o = checkOutput(r.message.content || '');
    return { ...out, status: o.leaked ? 'blocked_output' : 'answered', answer: o.leaked ? NOT_FOUND : o.text, sources: [], confidence: null, formatValid: false, usage, latencyMs: Date.now() - started, raw: r.message.content };
  }

  let v = validateRagJson(r.message.content);
  let repaired = false;
  if (!v.ok) {
    // one repair attempt: show the model its invalid output and the validation errors
    const repair = [...messages, { role: 'assistant', content: r.message.content || '' },
      { role: 'user', content: `Your reply was invalid: ${v.errors.join('; ')}. Reply again with ONLY a JSON object: {"answer": string, "sources": [{"document": string, "page": number}], "confidence": "high"|"medium"|"low", "not_found": boolean}.` }];
    r = await chat({ messages: repair, ...params, jsonMode: true, correlationId, task: `rag-answer@${t.version}:repair` });
    usage = addUsage(usage, r.usage);
    v = validateRagJson(r.message.content);
    repaired = true;
  }
  if (!v.ok) {
    return { ...out, status: 'format_error', answer: NOT_FOUND, sources: [], confidence: 'low', formatValid: false, repaired, validationErrors: v.errors, usage, latencyMs: Date.now() - started, raw: r.message.content };
  }

  const sources = groundSources(v.value.sources, ctx.used);
  const o = checkOutput(v.value.answer);
  if (o.leaked) return { ...out, status: 'blocked_output', answer: NOT_FOUND, sources: [], confidence: 'low', formatValid: true, repaired, usage, latencyMs: Date.now() - started };
  if (v.value.notFound || sources.length === 0) {
    // grounding rule: no verifiable source => no answer
    return { ...out, status: 'not_found', answer: NOT_FOUND, sources: [], confidence: 'low', formatValid: true, repaired, ungrounded: !v.value.notFound, usage, latencyMs: Date.now() - started, raw: r.message.content };
  }
  return { ...out, status: 'answered', answer: o.text, sources, confidence: v.value.confidence, formatValid: true, repaired, outputPiiMasked: o.piiFound, usage, latencyMs: Date.now() - started, raw: r.message.content };
}

/** Experiment E5 baseline: the same question with NO retrieval and no grounding rules */
export async function answerModelOnly(question, { correlationId, overrides = {} } = {}) {
  const t = loadTemplate('model-only', overrides.templateVersion);
  const params = generationParams(t, overrides);
  const r = await chat({ messages: renderMessages(t, { question, bank: 'Kosha Bank' }), ...params, correlationId, task: `model-only@${t.version}` });
  return { status: 'answered', answer: r.message.content || '', sources: [], usage: r.usage, template: { id: t.id, version: t.version }, params, model: r.model };
}
