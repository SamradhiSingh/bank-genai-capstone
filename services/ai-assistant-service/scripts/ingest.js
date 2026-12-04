// CLI: run ingestion from Azure Blob Storage into the vector DB.
//   docker compose exec ai-assistant-service npm run ingest            (incremental)
//   docker compose exec ai-assistant-service npm run ingest -- --force (re-embed everything)
import { initStore, pool, collectionStats } from '../src/store.js';
import { ingest } from '../src/rag/ingest.js';

await initStore();
const report = await ingest({ force: process.argv.includes('--force'), trigger: 'cli' });
console.log(JSON.stringify(report, null, 2));
const s = await collectionStats('main');
console.table(s.documents.map((d) => ({ document: d.document_name, pages: d.pages, chunks: d.stored_chunks, etag: d.etag })));
await pool.end();
process.exit(0);
