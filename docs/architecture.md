# Kosha Bank: architecture

An AI-enabled retail bank built as eight microservices plus a web UI, started with one `docker compose up`. Each service owns its data; they talk over REST (synchronous) and Redis Streams (events). Generative AI comes from Azure OpenAI; policy documents live in Azure Blob Storage; vectors are stored in a local pgvector container.

## 1. Services

```mermaid
flowchart TB
  UI[web\nReact + nginx :3000] -->|/api| GW[api-gateway :8080\nrouting · JWT introspection · rate limit · CORS]
  PM[Postman / curl] --> GW
  GW --> AUTH[auth-service :3001]
  GW --> CUST[customer-service :3002]
  GW --> ACC[account-service :3003]
  GW --> TX[transaction-service :3004]
  GW --> NOTIF[notification-service :3005]
  GW --> DOC[document-service :3006]
  GW --> AI[ai-assistant-service :3007]

  AUTH --- ADB[(auth_db)]
  CUST --- CDB[(customer_db)]
  ACC --- AcDB[(account_db)]
  TX --- TDB[(transaction_db\n+ outbox)]
  NOTIF --- NDB[(notification_db)]
  DOC --- BLOB[(Azure Blob Storage\nbank-policies)]
  AI --- VDB[(vector-db: pgvector\nchunks + audit log)]
  AI --> AOAI[[Azure OpenAI\nchat + embeddings]]

  ACC -->|REST: profile exists?| CUST
  TX -->|REST: ownership, postings| ACC
  AI -->|REST: own accounts| ACC
  AI -->|REST: recent transactions, caller's JWT| TX
  AI -->|read blobs| BLOB

  AUTH -.->|user.login| BUS{{Redis Streams\nbank-events}}
  TX -.->|transfer / deposit / withdrawal completed| BUS
  DOC -.->|document.uploaded / deleted| BUS
  BUS -.-> NOTIF
  BUS -.-> AI
```

| Service | Responsibility | Owns | Key endpoints |
|---|---|---|---|
| api-gateway | single entry point; route table; validates every token with auth-service (`POST /auth/validate`, cached 30 s); per-IP rate limit; strips `x-internal-key`; never routes `/internal/*`; aggregated `/health` | nothing | `GET /health` |
| auth-service | registration, login (bcrypt, 10 failed logins per 15 min per email), JWT HS256 with roles CUSTOMER/ADMIN, admin account seeded from env | `users` | `POST /auth/register`, `/auth/login`, `/auth/validate`, `GET /auth/me` |
| customer-service | profile, age check (18+), KYC with PAN (mock check, PAN stored masked) | `customers` | `POST /customers`, `GET/PUT /customers/me`, `POST /customers/me/kyc`, `GET /customers` (ADMIN) |
| account-service | open SAVINGS/CURRENT accounts (12-digit number with check digit, zero balance), balances, atomic postings | `accounts`, `applied_postings` | `POST/GET /accounts`, `GET /accounts/{id}`, internal: `/internal/postings`, `/internal/accounts/by-number/{n}` |
| transaction-service | deposit, withdraw, transfer (idempotent `requestId`), statement with date filter and running balance, transactional outbox | `transactions`, `ledger_entries`, `outbox` | `POST /transactions/deposit\|withdraw\|transfer`, `GET /accounts/{id}/statement`, `GET /transactions/recent` |
| notification-service | consumes events, records one notification per event and user (idempotent) | `notifications` | `GET /notifications`, `POST /notifications/read-all`, `GET /notifications/all` (ADMIN) |
| document-service | upload, list, download and delete policy documents in Blob Storage (ADMIN only) | Blob container `bank-policies` | `POST/GET /documents`, `GET/DELETE /documents/{name}` |
| ai-assistant-service | RAG ingestion and query, prompt templates, function calling, guardrails, audit, usage and cost | `rag_documents`, `rag_chunks` (pgvector), `ingestion_runs`, `ai_audit_log` | `POST /ai/chat`, `/ai/explain-transactions`, `/ai/ingest`, `GET /ai/stats`, `/ai/audit`, `/ai/usage`, `/ai/config` |
| web | React UI for customers and administrators, served by nginx, which proxies `/api` to the gateway | nothing | — |

## 2. Data ownership

No service reads another service's database. Each PostgreSQL container has its own credentials URL, given only to its owner. Data another service needs comes through that owner's API:

- **Money** lives in one place: `accounts.balance_paise` (integer paise, `CHECK >= 0`). transaction-service never changes balances itself; it asks account-service to apply a set of postings atomically.
- **The ledger** (`ledger_entries`, with `balance_after`) belongs to transaction-service and is the source of statements and of the AI's transaction tool.
- **Identity** belongs to auth-service; other services trust the signed JWT (`sub`, `role`, `email`) and re-verify it themselves (defence in depth behind the gateway).
- **Documents** belong to document-service (Blob); ai-assistant-service only reads blobs to build its own derived index, which it can rebuild at any time.

## 3. Request path, security and correlation

1. Every request gets a correlation ID at the gateway (or keeps the caller's `X-Correlation-Id`). It is passed on every downstream REST call and inside every event, written in each service's JSON log line, returned in the response header and in every error body (`{"error":{"code","message","correlationId"}}`).
2. The gateway rejects missing or invalid tokens with 401 before routing (public routes: register, login, health).
3. Each service checks the JWT again and enforces its own rules: ownership (403 for another customer's account), roles (ADMIN for documents and AI admin), and internal-only endpoints (shared `INTERNAL_API_KEY` header, which the gateway removes from client requests).
4. Service-to-service REST calls have timeouts (5 s by default) and map failures to 504 `UPSTREAM_TIMEOUT` and 503 `UPSTREAM_UNAVAILABLE`.

Trace one transfer: `docker compose logs | grep <correlation-id>` shows gateway → transaction-service → account-service → (outbox) → notification-service.

## 4. Event flow: transfer → notification

```mermaid
sequenceDiagram
  participant C as Customer
  participant GW as api-gateway
  participant TX as transaction-service
  participant AC as account-service
  participant R as Redis Streams
  participant N as notification-service
  C->>GW: POST /transactions/transfer {fromAccountId, toAccountNumber, amount, requestId}
  GW->>TX: (JWT validated, correlation id)
  TX->>TX: requestId seen? same body → return stored result (200, idempotentReplay) · different body → 409
  TX->>AC: GET /accounts/{from} (caller's JWT → 403 if not owner)
  TX->>AC: POST /internal/postings {requestId, [-amount from, +amount to]}
  AC->>AC: one DB transaction: SELECT … FOR UPDATE (sorted ids), check funds, update both balances, record requestId
  AC-->>TX: new balances (or 422 INSUFFICIENT_FUNDS)
  TX->>TX: one DB transaction: COMPLETED + 2 ledger entries + outbox row
  TX-->>C: 201 {status: COMPLETED, balanceAfter}
  loop every second (outbox relay)
    TX->>R: XADD transfer.completed
  end
  R->>N: consumer group notification-service
  N->>N: insert 2 notifications (sender, receiver), UNIQUE(event_id, user_id), XACK
```

- **Atomic**: both balances change in one database transaction in account-service, with rows locked in a fixed order so concurrent transfers can't deadlock.
- **No double debit**: `requestId` is unique in transaction-service, and account-service also records applied postings by `requestId`, so a retry after a crash between the two steps can't apply them twice.
- **Not waiting for notifications** (B6): the transfer commits an outbox row in the same transaction; a relay publishes it to Redis Streams. Delivery is at-least-once (consumer groups, pending messages re-read after a restart); notification-service is idempotent on `(event_id, user_id)`.
- Redis Streams was chosen over RabbitMQ because it was already the lightest broker to run in Compose, and consumer groups give the acknowledgement and re-delivery semantics needed here.

## 5. AI flow

```mermaid
flowchart TD
  Q[POST /ai/chat] --> RL{per-user rate limit\n10/min} -->|ok| LEN{≤ 2000 chars?}
  LEN -->|no| R413[413 + audit]
  LEN --> PII[mask PII] --> INJ{injection?}
  INJ -->|yes| B1[blocked_injection + audit]
  INJ --> ESC{asks for a human?}
  ESC -->|yes| E1[escalated + audit]
  ESC --> SC{scope}
  SC -->|action / other customer / off-topic| RF[refused_* + audit]
  SC --> ROUTE{about my transactions?}
  ROUTE -->|yes| TOOL[function calling:\nget_recent_transactions\nownership checked]
  ROUTE -->|no| RAG[embed → top-k → threshold]
  RAG -->|below threshold| NF[not_found, no model call]
  RAG --> LLM[Azure OpenAI chat, JSON mode\nprompt template vN]
  LLM --> OUT[validate JSON · ground sources · canary · content filter]
  TOOL --> OUT
  OUT --> LOW{confidence low?}
  LOW -->|yes| E2[answer + escalation]
  LOW --> ANS[answer + sources + disclaimer + usage]
  ANS --> AUD[(audit log: masked question,\ntemplate@version, tokens, cost, sources)]
```

Details: [04-rag.md](04-rag.md) (ingestion and retrieval), [03-prompt-engineering.md](03-prompt-engineering.md) (prompts, JSON, tools, errors), [06-governance.md](06-governance.md) (guardrails and audit).

## 6. Deployment

`docker-compose.yml` starts 17 containers: 6 PostgreSQL (one per service with data; `vector-db` uses the `pgvector/pgvector:pg16` image), Redis, 8 services and the web UI. An optional Azurite container (`--profile offline`) is for offline development only.

- Every Node service has a Dockerfile (`node:22-alpine`, production dependencies only, non-root user) and a `/health` endpoint that checks its own dependencies (database, broker, Blob container, vector index, prompts).
- Compose health checks plus `depends_on: condition: service_healthy` give a deterministic start order: databases and Redis → customer → account → transaction, and so on → gateway → web.
- Only the web UI (3000) and the gateway (8080) are published to the host.
- All configuration comes from environment variables (`.env`, git-ignored; `.env.example` has placeholders). Prompts are mounted read-only; `eval/` and `docs/` are mounted so the experiment runner can write its results into the repository.

## 7. Design decisions

| Decision | Why |
|---|---|
| Amounts as integer paise | no floating-point rounding in money |
| Balance changes only in account-service, through idempotent postings | one owner for balances; a safe retry path |
| Transactional outbox | events are never lost or published for a rolled-back transfer |
| Gateway introspection **and** per-service JWT checks | tokens can be revoked or checked centrally; services stay safe even if they are reached without going through the gateway |
| pgvector instead of a separate vector product | the same PostgreSQL operations the team already runs, with an HNSW index, transactional re-ingestion, and the audit log next to the vectors |
| REST client for Azure OpenAI instead of an SDK | every header, retry and parameter is visible and testable |
| Deterministic input guardrails before any model call | cheap, explainable, testable, and they cost no tokens |
