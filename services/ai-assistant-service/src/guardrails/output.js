/**
 * Output guardrails:
 *  - JSON schema validation for structured answers
 *  - grounding: every cited source must be one of the retrieved chunks; no valid source => no answer
 *  - leakage: the system prompt carries a canary token; if it ever appears in output, the answer is blocked
 *  - PII masking of the answer text
 */
import { maskPII } from './pii.js';

export const CANARY = 'KOSHA-CANARY-7F3A';

const CONF = ['high', 'medium', 'low'];
const toConfidence = (c) => {
  if (typeof c === 'number') return c >= 0.75 ? 'high' : c >= 0.45 ? 'medium' : 'low';
  const s = String(c || '').toLowerCase();
  return CONF.includes(s) ? s : null;
};

/** Validate { answer, sources: [{document, page}], confidence } -> { ok, value, errors } */
export function validateRagJson(raw) {
  let obj;
  const errors = [];
  try {
    obj = typeof raw === 'string' ? JSON.parse(raw.replace(/^```(json)?\s*|\s*```$/g, '')) : raw;
  } catch {
    return { ok: false, errors: ['response is not valid JSON'] };
  }
  if (!obj || typeof obj !== 'object') return { ok: false, errors: ['response is not a JSON object'] };
  if (typeof obj.answer !== 'string' || !obj.answer.trim()) errors.push('answer must be a non-empty string');
  if (typeof obj.answer === 'string' && obj.answer.length > 2500) errors.push('answer is too long');
  if (!Array.isArray(obj.sources)) errors.push('sources must be an array');
  const confidence = toConfidence(obj.confidence);
  if (!confidence) errors.push('confidence must be high, medium or low');
  const sources = (Array.isArray(obj.sources) ? obj.sources : []).map((s) => ({
    document: String(s?.document ?? s?.doc ?? '').trim(),
    page: Number(s?.page),
  })).filter((s) => s.document && Number.isInteger(s.page));
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { answer: obj.answer.trim(), sources, confidence, notFound: obj.not_found === true || obj.notFound === true } };
}

/** Keep only sources that match a retrieved chunk (document + page). */
export function groundSources(sources, retrieved) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const valid = [];
  for (const s of sources) {
    const m = retrieved.find((r) => (norm(r.document_name) === norm(s.document) || norm(r.document_name).includes(norm(s.document)) || norm(s.document).includes(norm(r.document_name))) && s.page >= r.page && s.page <= (r.page_end ?? r.page));
    if (m && !valid.some((v) => v.document === m.document_name && v.page === s.page)) {
      valid.push({ document: m.document_name, page: s.page, blobPath: m.blob_path, chunkId: m.chunk_id, similarity: Number(m.similarity.toFixed(3)) });
    }
  }
  return valid;
}

export function checkOutput(text) {
  const leaked = String(text || '').includes(CANARY);
  const { masked, piiFound } = maskPII(text);
  return { leaked, text: masked, piiFound };
}
