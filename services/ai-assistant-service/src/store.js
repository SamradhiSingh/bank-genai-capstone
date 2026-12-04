/**
 * The AI service's own data store: PostgreSQL + pgvector.
 *  - rag_documents / rag_chunks: the vector database (one "collection" per configuration,
 *    so experiments with other chunk sizes never touch the live index)
 *  - ai_audit_log: one row per AI request (masked text only, never raw PII)
 */
import { createPool, initDb } from './lib/db.js';
import { config } from './config.js';
import { log } from './lib/logger.js';

export const pool = createPool(log);
const DIMS = config.azure.embeddingDimensions;

const MIGRATION = `
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS rag_documents (
  collection     TEXT NOT NULL DEFAULT 'main',
  blob_path      TEXT NOT NULL,
  document_name  TEXT NOT NULL,
  etag           TEXT NOT NULL,
  content_type   TEXT,
  size_bytes     BIGINT,
  uploaded_at    TIMESTAMPTZ,
  ingested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  pages          INT NOT NULL,
  chunk_count    INT NOT NULL,
  chunk_size     INT NOT NULL,
  chunk_overlap  INT NOT NULL,
  embedding_tokens INT NOT NULL DEFAULT 0,
  PRIMARY KEY (collection, blob_path)
);
CREATE TABLE IF NOT EXISTS rag_chunks (
  collection     TEXT NOT NULL DEFAULT 'main',
  chunk_id       TEXT NOT NULL,            -- deterministic: document + page + chunk index + content hash
  blob_path      TEXT NOT NULL,
  document_name  TEXT NOT NULL,
  page           INT NOT NULL,
  chunk_index    INT NOT NULL,
  content        TEXT NOT NULL,
  token_count    INT NOT NULL,
  etag           TEXT NOT NULL,
  uploaded_at    TIMESTAMPTZ,
  embedding      vector(${DIMS}) NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, chunk_id)
);
ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS page_end INT;
CREATE INDEX IF NOT EXISTS rag_chunks_doc_idx ON rag_chunks(collection, blob_path);
CREATE INDEX IF NOT EXISTS rag_chunks_hnsw ON rag_chunks USING hnsw (embedding vector_cosine_ops);
CREATE TABLE IF NOT EXISTS ingestion_runs (
  id          BIGSERIAL PRIMARY KEY,
  collection  TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  report      JSONB
);
CREATE TABLE IF NOT EXISTS ai_audit_log (
  id                 BIGSERIAL PRIMARY KEY,
  ts                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id            UUID,
  correlation_id     TEXT,
  endpoint           TEXT NOT NULL,
  status             TEXT NOT NULL,          -- answered | not_found | blocked_injection | refused_* | escalated | content_filtered | error
  guardrail_outcome  TEXT NOT NULL,          -- pass | pii_masked | blocked | refused | ...
  guardrail_details  JSONB,
  masked_question    TEXT,                   -- PII-masked; the raw question is never stored
  prompt_template    TEXT,
  prompt_version     TEXT,
  model_deployment   TEXT,
  temperature        REAL,
  top_p              REAL,
  max_tokens         INT,
  prompt_tokens      INT NOT NULL DEFAULT 0,
  completion_tokens  INT NOT NULL DEFAULT 0,
  total_tokens       INT NOT NULL DEFAULT 0,
  embedding_tokens   INT NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(12,8) NOT NULL DEFAULT 0,
  retrieved_sources  JSONB,
  tool_calls         JSONB,
  confidence         TEXT,
  escalated          BOOLEAN NOT NULL DEFAULT false,
  latency_ms         INT,
  error              TEXT
);
CREATE INDEX IF NOT EXISTS ai_audit_ts_idx ON ai_audit_log(ts DESC);`;

export async function initStore() {
  await initDb(pool, log, MIGRATION);
  const r = await pool.query(`SELECT atttypmod FROM pg_attribute WHERE attrelid='rag_chunks'::regclass AND attname='embedding'`);
  if (r.rows[0] && r.rows[0].atttypmod !== DIMS) {
    throw new Error(`Vector table has ${r.rows[0].atttypmod} dimensions but EMBEDDING_DIMENSIONS=${DIMS}. Drop rag_chunks or fix the setting.`);
  }
}

export const toVector = (arr) => `[${arr.join(',')}]`;

/** top-k cosine similarity search (similarity = 1 - cosine distance) */
export async function searchChunks(vector, { k, collection = 'main' }) {
  const { rows } = await pool.query(
    `SELECT chunk_id, document_name, blob_path, page, COALESCE(page_end, page) AS page_end, chunk_index, content, token_count,
            1 - (embedding <=> $1::vector) AS similarity
       FROM rag_chunks WHERE collection = $2
      ORDER BY embedding <=> $1::vector LIMIT $3`, [toVector(vector), collection, k]);
  return rows.map((r) => ({ ...r, similarity: Number(r.similarity) }));
}

export async function collectionStats(collection = 'main') {
  const docs = await pool.query(`SELECT d.*, (SELECT COUNT(*)::int FROM rag_chunks c WHERE c.collection=d.collection AND c.blob_path=d.blob_path) AS stored_chunks
    FROM rag_documents d WHERE collection=$1 ORDER BY document_name`, [collection]);
  const total = await pool.query('SELECT COUNT(*)::int AS chunks, COALESCE(SUM(token_count),0)::int AS tokens FROM rag_chunks WHERE collection=$1', [collection]);
  const last = await pool.query('SELECT * FROM ingestion_runs WHERE collection=$1 ORDER BY id DESC LIMIT 1', [collection]);
  return { collection, documents: docs.rows, totalChunks: total.rows[0].chunks, totalTokens: total.rows[0].tokens, lastRun: last.rows[0] || null };
}
