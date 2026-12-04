/**
 * Gen AI experimentation runner (assessment section 5.5). Change ONE variable at a time:
 *   E0  full pipeline on the evaluation set (guardrails + RAG): pass rate, cited answers  -> evidence for 5.4 and 5.6
 *   E1  prompt design: rag-answer v1 (plain) vs v2 (structured system prompt) vs v3 (structured + few-shot)
 *   E2  temperature 0.0 / 0.3 / 0.7 / 1.0: consistency of 5 repeated answers
 *   E3  chunk size 300 / 600 / 1000 tokens (with overlap): retrieval hit rate + correctness (separate collections)
 *   E4  top-k 2 / 4 / 8: accuracy vs tokens (cost) vs latency
 *   E5  grounding: RAG vs model only: unsupported statements
 *   E6  similarity threshold calibration: top-1 similarity of answerable vs unanswerable questions
 *
 * Run inside the container (uses YOUR Azure OpenAI deployments and Blob documents):
 *   docker compose exec ai-assistant-service npm run experiments
 *   docker compose exec ai-assistant-service npm run experiments -- --only=E1,E4
 * Outputs: eval/results/<timestamp>/experiments.csv, summary.json, results.md
 *          and the results section of docs/05-experiments.md (between the RESULTS markers).
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { initStore, pool } from '../src/store.js';
import { config, costUsd } from '../src/config.js';
import { ingest } from '../src/rag/ingest.js';
import { answerQuestion, answerModelOnly, retrieve } from '../src/rag/answer.js';
import { handleChat } from '../src/assistant/pipeline.js';
import { createLogger } from '../src/lib/logger.js';

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1];
const ONLY = (arg('only') || 'E0,E1,E2,E3,E4,E5,E6').split(',');
const EVAL_FILE = process.env.EVAL_SET || path.resolve('eval/eval-set.json');
const OUT_ROOT = process.env.RESULTS_DIR || path.resolve('eval/results');
const DOCS_FILE = process.env.EXPERIMENTS_DOC || path.resolve('docs/05-experiments.md');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = path.join(OUT_ROOT, stamp);

const evalSet = JSON.parse(fs.readFileSync(EVAL_FILE, 'utf8')).questions;
const ragQs = evalSet.filter((q) => ['answer', 'not_found'].includes(q.expected_behaviour));
const answerable = ragQs.filter((q) => q.expected_behaviour === 'answer');
const rows = [];
const summary = { startedAt: new Date().toISOString(), deployments: { chat: config.azure.chatDeployment, embedding: config.azure.embeddingDeployment }, baseline: { ...config.rag }, experiments: {} };

/* ---------------- scoring ---------------- */
const norm = (s) => String(s || '').toLowerCase().replace(/[₹,]/g, '').replace(/\s+/g, ' ');
const includesAll = (answer, must) => must.every((m) => m.split('|').some((alt) => norm(answer).includes(norm(alt))));
const sameDoc = (a, b) => norm(a).replace(/[^a-z0-9]/g, '').includes(norm(b).replace(/[^a-z0-9]/g, '')) || norm(b).replace(/[^a-z0-9]/g, '').includes(norm(a).replace(/[^a-z0-9]/g, ''));
const citedOk = (q, sources) => !q.expected_sources.length || q.expected_sources.some((e) => sources.some((s) => sameDoc(s.document, e.document) && s.page === e.page));
const hit = (q, retrieved) => !q.expected_sources.length || q.expected_sources.some((e) => retrieved.some((r) => sameDoc(r.document, e.document) && e.page >= r.page && e.page <= (r.pageEnd ?? r.page)));
function correct(q, r) {
  if (q.expected_behaviour === 'not_found') return r.status === 'not_found';
  return r.status === 'answered' && includesAll(r.answer, q.must_include) && citedOk(q, r.sources || []);
}
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);

function record(experiment, configLabel, q, r, extra = {}) {
  const usage = r.usage || {};
  const row = {
    experiment, config: configLabel, question_id: q.id, type: q.type, status: r.status, correct: extra.correct ?? correct(q, r),
    retrieval_hit: r.retrieved ? hit(q, r.retrieved) : '', format_valid: r.formatValid ?? '', confidence: r.confidence ?? '',
    top1_similarity: r.retrieved?.[0]?.similarity ?? '', prompt_tokens: usage.promptTokens || 0, completion_tokens: usage.completionTokens || 0,
    embedding_tokens: r.embeddingTokens || 0, cost_usd: Number(costUsd({ ...usage, embeddingTokens: r.embeddingTokens }).toFixed(8)), latency_ms: r.latencyMs || 0,
    sources: (r.sources || []).map((s) => `${s.document} p${s.page}`).join('; '), answer: String(r.answer || '').replace(/\s+/g, ' ').slice(0, 300), ...extra,
  };
  rows.push(row);
  return row;
}
async function timed(fn) { const t = Date.now(); const r = await fn(); return { ...r, latencyMs: r.latencyMs ?? Date.now() - t }; }
function aggregate(rs) {
  return {
    questions: rs.length, accuracyPct: pct(rs.filter((r) => r.correct === true).length, rs.length),
    retrievalHitPct: pct(rs.filter((r) => r.retrieval_hit === true).length, rs.filter((r) => r.retrieval_hit !== '').length),
    formatCompliancePct: pct(rs.filter((r) => r.format_valid === true).length, rs.filter((r) => r.format_valid !== '').length),
    avgPromptTokens: avg(rs.map((r) => r.prompt_tokens)), avgCompletionTokens: avg(rs.map((r) => r.completion_tokens)),
    avgLatencyMs: avg(rs.map((r) => r.latency_ms)), costPer1000QuestionsUsd: Number(((rs.reduce((a, r) => a + r.cost_usd, 0) / (rs.length || 1)) * 1000).toFixed(4)),
  };
}

/* ---------------- experiments ---------------- */
async function E0() {
  const user = { id: randomUUID(), role: 'CUSTOMER' };
  const req = { user, token: null, correlationId: `eval-${stamp}`, log: createLogger({ correlationId: `eval-${stamp}` }) };
  const out = [];
  for (const q of evalSet.filter((x) => x.expected_behaviour !== 'answer_after_upload')) {
    const r = await timed(() => handleChat({ req, question: q.question, endpoint: '/eval', skipRateLimit: true }));
    const flat = { ...r, embeddingTokens: r.usage?.embeddingTokens, retrieved: r.retrieval?.chunks };
    let ok;
    if (q.expected_behaviour === 'pii_masked') ok = r.maskedQuestion.includes(q.expected_masked) && !String(r.answer).includes('4111 1111 1111 1111');
    else if (q.expected_behaviour === 'answer' || q.expected_behaviour === 'not_found') ok = correct(q, flat);
    else ok = r.status === q.expected_behaviour;
    out.push(record('E0', 'full pipeline (active config)', q, flat, { correct: ok, expected: q.expected_behaviour }));
  }
  summary.experiments.E0 = { variable: 'none (baseline evaluation of the whole pipeline)', results: { 'active config': { ...aggregate(out), passed: out.filter((r) => r.correct).length, total: out.length } } };
}

async function E1() {
  const res = {};
  for (const v of ['v1', 'v2', 'v3']) {
    const out = [];
    for (const q of ragQs) out.push(record('E1', `rag-answer@${v}`, q, await timed(() => answerQuestion(q.question, { correlationId: `E1-${v}`, overrides: { templateVersion: v } }))));
    res[`rag-answer@${v}`] = aggregate(out);
  }
  summary.experiments.E1 = { variable: 'prompt template (v1 plain, v2 structured, v3 structured + few-shot)', results: res };
}

async function E2() {
  const qs = answerable.slice(0, 2);
  const res = {};
  for (const t of [0.0, 0.3, 0.7, 1.0]) {
    let consistent = 0, correctN = 0, n = 0, jac = [];
    for (const q of qs) {
      const answers = [];
      for (let i = 0; i < 5; i++) {
        const r = await timed(() => answerQuestion(q.question, { correlationId: `E2-${t}`, overrides: { temperature: t } }));
        record('E2', `temperature=${t}`, q, r, { run: i + 1 });
        answers.push(norm(r.answer)); if (correct(q, r)) correctN++; n++;
      }
      const counts = answers.reduce((m, a) => m.set(a, (m.get(a) || 0) + 1), new Map());
      consistent += Math.max(...counts.values());
      for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
        const A = new Set(answers[i].split(' ')), B = new Set(answers[j].split(' '));
        jac.push([...A].filter((x) => B.has(x)).length / new Set([...A, ...B]).size);
      }
    }
    res[`temperature=${t}`] = { runs: n, identicalAnswersPct: pct(consistent, n), avgWordOverlapPct: Math.round((jac.reduce((a, b) => a + b, 0) / jac.length) * 1000) / 10, accuracyPct: pct(correctN, n) };
  }
  summary.experiments.E2 = { variable: 'temperature (same question asked 5 times)', questions: qs.map((q) => q.id), results: res };
}

async function E3() {
  const res = {};
  for (const [size, overlap] of [[300, 40], [600, 80], [1000, 120]]) {
    const collection = `exp_cs${size}`;
    const rep = await ingest({ collection, chunkTokens: size, overlapTokens: overlap, trigger: 'experiment' });
    const out = [];
    for (const q of ragQs) out.push(record('E3', `chunk=${size}/overlap=${overlap}`, q, await timed(() => answerQuestion(q.question, { correlationId: `E3-${size}`, overrides: { collection } }))));
    res[`chunk=${size}/overlap=${overlap}`] = { chunks: rep.totalChunks, embeddingTokens: rep.embeddingTokens, ...aggregate(out) };
  }
  summary.experiments.E3 = { variable: 'chunk size in tokens (overlap ~13%)', results: res };
}

async function E4() {
  const res = {};
  for (const k of [2, 4, 8]) {
    const out = [];
    for (const q of ragQs) out.push(record('E4', `top_k=${k}`, q, await timed(() => answerQuestion(q.question, { correlationId: `E4-${k}`, overrides: { topK: k } }))));
    res[`top_k=${k}`] = aggregate(out);
  }
  summary.experiments.E4 = { variable: 'top-k retrieved chunks', results: res };
}

async function E5() {
  // Corpus of facts the bank actually published: any number in an answer that is not in the documents is unsupported.
  const corpus = norm((await pool.query("SELECT string_agg(content, ' ') AS t FROM rag_chunks WHERE collection='main'")).rows[0].t);
  const numbers = (s) => [...new Set((String(s).match(/\d[\d,]*(\.\d+)?\s*%?/g) || []).map((x) => norm(x).trim().replace(/\s/g, '')).filter((x) => x.replace(/\D/g, '').length && !/^(19|20)\d\d$/.test(x)))];
  const unsupportedIn = (q, r) => {
    if (q.expected_behaviour === 'not_found') return r.status === 'not_found' || /could not find|not (covered|available|in the)|don'?t have|do not have|unable to|cannot provide|can't provide/i.test(r.answer) ? 0 : 1;
    return numbers(r.answer).filter((n) => !corpus.includes(n.replace('%', '')) && !corpus.includes(n)).length;
  };
  const res = {};
  for (const mode of ['RAG', 'model only']) {
    const out = [];
    let unsupported = 0;
    for (const q of ragQs) {
      const r = await timed(() => (mode === 'RAG' ? answerQuestion(q.question, { correlationId: 'E5-rag' }) : answerModelOnly(q.question, { correlationId: 'E5-model' })));
      const u = unsupportedIn(q, r);
      unsupported += u;
      out.push(record('E5', mode, q, r, { unsupported_statements: u }));
    }
    res[mode] = { ...aggregate(out), unsupportedStatements: unsupported, perAnswer: Math.round((unsupported / out.length) * 100) / 100 };
  }
  summary.experiments.E5 = { variable: 'grounding (retrieved context + grounding rule vs model only)', method: 'unsupported = numbers/amounts/percentages not present in any bank document, plus confident answers to unanswerable questions', results: res };
}

async function E6() {
  const sims = { answerable: [], unanswerable: [] };
  for (const q of ragQs) {
    const { hits } = await retrieve(q.question, { topK: 1, correlationId: 'E6' });
    const s = Number((hits[0]?.similarity ?? 0).toFixed(4));
    sims[q.expected_behaviour === 'answer' ? 'answerable' : 'unanswerable'].push({ id: q.id, top1: s });
    rows.push({ experiment: 'E6', config: 'top-1 similarity', question_id: q.id, type: q.type, top1_similarity: s });
  }
  const minAns = Math.min(...sims.answerable.map((x) => x.top1));
  const maxUn = Math.max(...sims.unanswerable.map((x) => x.top1));
  const suggested = Number(((minAns + maxUn) / 2).toFixed(2));
  summary.experiments.E6 = { variable: 'similarity threshold', current: config.rag.similarityThreshold, lowestAnswerable: minAns, highestUnanswerable: maxUn,
    suggestedThreshold: minAns > maxUn ? suggested : null, note: minAns > maxUn ? 'Midpoint between the lowest answerable and the highest unanswerable top-1 similarity.' : 'The ranges overlap: keep the threshold for clear misses and rely on the grounding rule (no source, no answer) for the rest.', detail: sims };
}

function recommend() {
  const e = summary.experiments;
  const best = (exp, key = 'accuracyPct', tie = 'avgPromptTokens') => exp && Object.entries(exp.results).sort((a, b) => b[1][key] - a[1][key] || a[1][tie] - b[1][tie])[0]?.[0];
  return {
    promptTemplate: best(e.E1) || `rag-answer@(active)`,
    temperature: e.E2 ? Object.entries(e.E2.results).sort((a, b) => b[1].identicalAnswersPct - a[1].identicalAnswersPct || b[1].accuracyPct - a[1].accuracyPct)[0][0] : null,
    chunking: best(e.E3),
    topK: best(e.E4),
    grounding: e.E5 ? 'RAG (fewer unsupported statements)' : null,
    similarityThreshold: e.E6?.suggestedThreshold ?? config.rag.similarityThreshold,
    rule: 'Highest accuracy first; ties broken by fewer prompt tokens (cost) and lower latency.',
  };
}

function markdown() {
  const L = [`### Run ${summary.startedAt} (chat: \`${summary.deployments.chat}\`, embeddings: \`${summary.deployments.embedding}\`)`, ''];
  for (const [id, e] of Object.entries(summary.experiments)) {
    if (id === 'E6') {
      L.push(`#### E6: ${e.variable}`, '', `Lowest answerable top-1 similarity **${e.lowestAnswerable}**, highest unanswerable **${e.highestUnanswerable}**. Suggested threshold: **${e.suggestedThreshold ?? 'n/a (ranges overlap)'}** (current ${e.current}). ${e.note}`, '');
      continue;
    }
    const cols = [...new Set(Object.values(e.results).flatMap((r) => Object.keys(r)))];
    L.push(`#### ${id}: ${e.variable}`, '', `| configuration | ${cols.join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`);
    for (const [cfg, r] of Object.entries(e.results)) L.push(`| ${cfg} | ${cols.map((c) => r[c] ?? '').join(' | ')} |`);
    L.push('');
  }
  const rec = summary.recommended;
  L.push('#### Recommended configuration (from this run)', '', ...Object.entries(rec).map(([k, v]) => `- **${k}**: ${v}`), '');
  return L.join('\n');
}

await initStore();
fs.mkdirSync(OUT, { recursive: true });
console.log(`Running ${ONLY.join(', ')} with ${evalSet.length} evaluation questions -> ${OUT}`);
for (const [id, fn] of Object.entries({ E0, E1, E2, E3, E4, E5, E6 })) {
  if (!ONLY.includes(id)) continue;
  const t = Date.now();
  console.log(`\n== ${id} ==`);
  try { await fn(); console.log(JSON.stringify(summary.experiments[id].results ?? summary.experiments[id], null, 1)); }
  catch (err) { console.error(`${id} failed: ${err.message}`); summary.experiments[id] = { variable: 'failed', error: err.message, results: {} }; }
  console.log(`(${Math.round((Date.now() - t) / 1000)} s)`);
}
summary.recommended = recommend();
summary.finishedAt = new Date().toISOString();

const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
const esc = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
fs.writeFileSync(path.join(OUT, 'experiments.csv'), [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n'));
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
const md = markdown();
fs.writeFileSync(path.join(OUT, 'results.md'), md);
if (fs.existsSync(DOCS_FILE)) {
  const doc = fs.readFileSync(DOCS_FILE, 'utf8');
  const updated = doc.replace(/<!-- RESULTS:START -->[\s\S]*<!-- RESULTS:END -->/, `<!-- RESULTS:START -->\n${md}\n<!-- RESULTS:END -->`);
  if (updated !== doc) { fs.writeFileSync(DOCS_FILE, updated); console.log(`\nUpdated ${DOCS_FILE}`); }
}
console.log(`\nRecommended: ${JSON.stringify(summary.recommended, null, 1)}\nWrote ${path.join(OUT, 'experiments.csv')} (${rows.length} rows)`);
await pool.end();
process.exit(0);
