/**
 * Ingestion: Azure Blob Storage -> text with pages -> token chunks with overlap -> Azure OpenAI embeddings -> pgvector.
 * Re-ingestion is incremental and never duplicates chunks:
 *  - same ETag as last time  -> skipped (unchanged)
 *  - new or changed ETag     -> old chunks for that blob deleted and new ones inserted in ONE transaction
 *  - blob no longer present  -> its chunks removed
 */
import { createHash } from 'node:crypto';
import { listBlobs, downloadBlob } from './blob.js';
import { extractPages } from './extract.js';
import { chunkPages } from './chunker.js';
import { embed } from '../llm/azure-openai.js';
import { pool, toVector } from '../store.js';
import { withTx } from '../lib/db.js';
import { config } from '../config.js';
import { log } from '../lib/logger.js';

let running = Promise.resolve();
const docName = (n) => n.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const chunkId = (blobPath, c) => `${blobPath}#p${c.page}${c.pageEnd !== c.page ? `-${c.pageEnd}` : ''}-c${c.index}-${createHash('sha1').update(c.text).digest('hex').slice(0, 10)}`;

/** Serialised: only one ingestion runs at a time (also across replicas, via a Postgres advisory lock). */
export function ingest(opts = {}) {
  const run = running.then(() => doIngest(opts));
  running = run.catch(() => {});
  return run;
}

async function doIngest({ collection = 'main', chunkTokens = config.rag.chunkSizeTokens, overlapTokens = config.rag.chunkOverlapTokens, only, force = false, trigger = 'manual', correlationId } = {}) {
  const l = log.child({ correlationId, collection });
  const started = Date.now();
  const report = { collection, trigger, chunkTokens, overlapTokens, added: [], updated: [], unchanged: [], removed: [], failed: [], chunksWritten: 0, embeddingTokens: 0 };
  const lock = await pool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock(hashtext($1))', [`ingest:${collection}`]);
    const run = await pool.query('INSERT INTO ingestion_runs (collection, trigger) VALUES ($1,$2) RETURNING id', [collection, trigger]);
    const blobs = await listBlobs();
    const known = Object.fromEntries((await pool.query('SELECT blob_path, etag, chunk_size, chunk_overlap FROM rag_documents WHERE collection=$1', [collection])).rows.map((r) => [r.blob_path, r]));
    l.info('ingestion started', { blobs: blobs.length, known: Object.keys(known).length, trigger });

    for (const b of blobs) {
      if (only && b.name !== only) continue;
      const prev = known[b.blobPath];
      if (!force && prev && prev.etag === b.etag && prev.chunk_size === chunkTokens && prev.chunk_overlap === overlapTokens) {
        report.unchanged.push(b.name);
        continue;
      }
      try {
        const buffer = await downloadBlob(b.name);
        const pages = await extractPages(b.name, buffer);
        const chunks = chunkPages(pages, { chunkTokens, overlapTokens });
        if (!chunks.length) throw new Error('no extractable text');
        const name = docName(b.name);
        // the document name and page travel with the text into the embedding (better retrieval)
        const { vectors, tokens } = await embed(chunks.map((c) => `${name} (${c.pageEnd !== c.page ? `pages ${c.page}-${c.pageEnd}` : `page ${c.page}`}): ${c.text}`), { correlationId, task: 'ingest' });
        await withTx(pool, async (c) => {
          await c.query('DELETE FROM rag_chunks WHERE collection=$1 AND blob_path=$2', [collection, b.blobPath]);
          for (let i = 0; i < chunks.length; i++) {
            const ch = chunks[i];
            await c.query(
              `INSERT INTO rag_chunks (collection,chunk_id,blob_path,document_name,page,page_end,chunk_index,content,token_count,etag,uploaded_at,embedding)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::vector) ON CONFLICT (collection, chunk_id) DO NOTHING`,
              [collection, chunkId(b.blobPath, ch), b.blobPath, name, ch.page, ch.pageEnd, ch.index, ch.text, ch.tokens, b.etag, b.uploadedAt || null, toVector(vectors[i])]);
          }
          await c.query(
            `INSERT INTO rag_documents (collection,blob_path,document_name,etag,content_type,size_bytes,uploaded_at,pages,chunk_count,chunk_size,chunk_overlap,embedding_tokens,ingested_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
             ON CONFLICT (collection, blob_path) DO UPDATE SET document_name=EXCLUDED.document_name, etag=EXCLUDED.etag, content_type=EXCLUDED.content_type,
               size_bytes=EXCLUDED.size_bytes, uploaded_at=EXCLUDED.uploaded_at, pages=EXCLUDED.pages, chunk_count=EXCLUDED.chunk_count,
               chunk_size=EXCLUDED.chunk_size, chunk_overlap=EXCLUDED.chunk_overlap, embedding_tokens=EXCLUDED.embedding_tokens, ingested_at=now()`,
            [collection, b.blobPath, name, b.etag, b.contentType, b.size, b.uploadedAt || null, pages.length, chunks.length, chunkTokens, overlapTokens, tokens]);
        });
        (prev ? report.updated : report.added).push({ name: b.name, pages: pages.length, chunks: chunks.length });
        report.chunksWritten += chunks.length;
        report.embeddingTokens += tokens;
        l.info(prev ? 'document re-ingested (changed)' : 'document ingested', { blob: b.blobPath, pages: pages.length, chunks: chunks.length, embeddingTokens: tokens });
      } catch (e) {
        report.failed.push({ name: b.name, error: e.message });
        l.error('document ingestion failed', { blob: b.blobPath, error: e.message });
      }
    }

    if (!only) {
      const present = new Set(blobs.map((b) => b.blobPath));
      for (const path of Object.keys(known)) {
        if (present.has(path)) continue;
        await withTx(pool, async (c) => {
          await c.query('DELETE FROM rag_chunks WHERE collection=$1 AND blob_path=$2', [collection, path]);
          await c.query('DELETE FROM rag_documents WHERE collection=$1 AND blob_path=$2', [collection, path]);
        });
        report.removed.push(path);
        l.info('document removed from index (blob deleted)', { blob: path });
      }
    }
    const totals = await pool.query('SELECT COUNT(*)::int AS chunks, COUNT(DISTINCT blob_path)::int AS docs FROM rag_chunks WHERE collection=$1', [collection]);
    report.totalChunks = totals.rows[0].chunks;
    report.totalDocuments = totals.rows[0].docs;
    report.ms = Date.now() - started;
    await pool.query('UPDATE ingestion_runs SET finished_at=now(), report=$2 WHERE id=$1', [run.rows[0].id, report]);
    l.info('ingestion finished', { added: report.added.length, updated: report.updated.length, unchanged: report.unchanged.length, removed: report.removed.length, failed: report.failed.length, totalChunks: report.totalChunks, embeddingTokens: report.embeddingTokens, ms: report.ms });
    return report;
  } finally {
    await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [`ingest:${collection}`]).catch(() => {});
    lock.release();
  }
}
