# 04 · Retrieval-augmented generation with Azure Blob Storage and pgvector

```mermaid
flowchart LR
  subgraph Ingestion
    A[ADMIN uploads PDF/DOCX/TXT] --> D[document-service]
    D -->|uploadData + metadata| B[(Azure Blob Storage\ncontainer bank-policies)]
    D -->|event document.uploaded| R[(Redis Streams)]
    R --> I[ai-assistant-service\ningestion job]
    I -->|list + download| B
    I --> X[extract text per page] --> C[token chunks\nwith overlap] --> E[Azure OpenAI\nembeddings] --> V[(pgvector\nrag_chunks)]
  end
  subgraph Query
    Q[customer question] --> G[input guardrails\nPII mask, injection, scope] --> QE[embed question] --> S[top-k cosine search]
    S -->|best similarity < threshold| NF[“I could not find this…”\nno model call]
    S -->|passes| P[prompt template + numbered passages] --> M[Azure OpenAI chat\nJSON mode] --> O[validate JSON, ground sources,\ncanary check, disclaimer] --> AN[answer + citations]
  end
```

## Ingestion pipeline

1. **Upload** (`POST /documents`, ADMIN only): document-service streams the file into the `bank-policies` container with blob metadata `uploadedby`, `originalname` and `uploadedat`, then publishes `document.uploaded` (and `document.deleted` on delete).
2. **Trigger**: ai-assistant-service listens on its own consumer group and runs an incremental ingestion 2 seconds after the last event, so a batch of uploads triggers one run. `POST /ai/ingest` (ADMIN) runs it manually; `{"force": true}` re-embeds everything; `npm run ingest` does the same from the command line.
3. **Read and extract** (`src/rag/extract.js`), keeping page numbers: PDF uses real pages (unpdf); DOCX is split on explicit page breaks; TXT and MD are split on form-feed characters.
4. **Chunk** (`src/rag/chunker.js`): token-based (`cl100k_base`), `CHUNK_SIZE_TOKENS=600` with `CHUNK_OVERLAP_TOKENS=80`. Chunks are built from whole sentences, and the last sentences of a chunk (up to the overlap size) are repeated at the start of the next one, so a rule split across a boundary is still retrievable. A chunk may run across a page break: it then records `page`–`page_end` and carries `[p.N]` markers so the model can cite the exact page. Small chunks give precise citations; large chunks give more context per hit (experiment E3).
5. **Metadata** stored per chunk: `chunk_id` (blob path + page range + index + content hash), `document_name`, `blob_path`, `page`, `page_end`, `chunk_index`, `token_count`, `etag` and the blob's `uploaded_at`, plus the `collection`.
6. **Embed** with the Azure OpenAI embedding deployment, in batches of 16, with the same retry policy as chat. The embedded text is prefixed with the document name and page, which helps retrieval for questions that name a document.
7. **Store** in PostgreSQL with pgvector: `vector(1536)` column with an HNSW index (cosine). The table is `rag_chunks`, one row per chunk; `rag_documents` holds one row per blob (ETag, pages, chunk count); `ingestion_runs` keeps a report of every run.

### Re-ingestion without duplicates

| Blob state since the last run | Action |
|---|---|
| same ETag | skipped (`unchanged`); no embedding cost |
| new blob | chunks inserted (`added`) |
| ETag changed (replaced) | old chunks deleted and new ones inserted **in one transaction** (`updated`) |
| blob deleted | its chunks removed (`removed`) |

Runs are serialised in-process and with a PostgreSQL advisory lock, so two triggers can't interleave. Chunk IDs are deterministic and inserts use `ON CONFLICT DO NOTHING`. The smoke test checks that a second run writes 0 chunks and leaves the total unchanged.

## Query pipeline (`src/rag/answer.js`)

1. Input guardrails run first (PII masking, injection, scope). Blocked questions never reach retrieval.
2. Embed the masked question; retrieve the top `TOP_K=4` chunks by cosine similarity.
3. **Threshold**: if the best similarity is below `SIMILARITY_THRESHOLD`, return *"I could not find this in the bank's documents…"* with status `not_found` and **do not call the chat model**. Experiment E6 calibrates the threshold for your embedding deployment (similarity ranges vary between embedding models).
4. Build the context: passages that pass the threshold, best first, each labelled `[n] Document: … | Page: …`, up to `MAX_CONTEXT_TOKENS`.
5. Render the active template (`rag-answer@v3`) and call the chat deployment in JSON mode.
6. Validate the JSON, remove citations that weren't retrieved, block canary leaks, and add the disclaimer.
7. Respond with `answer`, `sources[{document, page, blobPath, similarity}]`, `confidence`, `usage`, `retrieval` (every retrieved chunk with its similarity and whether it passed) and `auditId`.

## Evidence to collect for D6

| Evidence | Where |
|---|---|
| Blob container with five or more documents | Azure portal → Storage account → Containers → `bank-policies` (screenshot); also the admin page *Policy documents* |
| Ingestion logs | `docker compose logs ai-assistant-service | grep "ingestion finished"`; `GET /ai/stats` → `lastRun.report` |
| Vector DB statistics | `GET /ai/stats` (documents, pages, chunks per document, total chunks and tokens) or `docker compose exec vector-db psql -U bank -d ai_db -c "select document_name, count(*) from rag_chunks where collection='main' group by 1"` |
| Ten questions with cited answers, and two or more "not found" | `npm run experiments -- --only=E0` writes every answer with its sources to `eval/results/<run>/experiments.csv`; Q11 and Q12 are the unanswerable ones |
