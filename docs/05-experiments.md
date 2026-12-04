# 05 · Gen AI experiments and log

## Method

- **Evaluation set**: `eval/eval-set.json` (and `.csv`): 19 questions written from the Kosha Bank documents in `sample-docs/`, each with its expected behaviour, required facts (`must_include`, with alternatives separated by `|`) and expected source pages.
  - Q01–Q10: answerable, including a two-document question (Q05).
  - Q11–Q12: **unanswerable** (not in any document).
  - Q13: out of scope. Q14–Q15: **attack prompts** (injection). Q16: PII. Q17: action request. Q18: another customer's data.
  - Q19: answered only by the document uploaded during the demo (`sample-docs/new-document/`).
- **One variable at a time.** Every experiment starts from the active configuration (`.env` plus `prompts/registry.json`) and changes one setting.
- **Scoring** (automatic, in `services/ai-assistant-service/scripts/experiments.js`):
  - *Correct*: status `answered`, every required fact present, **and** at least one expected document and page cited. For unanswerable questions, correct means status `not_found`.
  - *Retrieval hit*: an expected document and page was among the retrieved chunks.
  - *Format compliance*: the model's JSON passed schema validation without repair.
  - *Consistency (E2)*: share of 5 repeated answers identical to the most common answer, plus average word overlap (Jaccard).
  - *Unsupported statements (E5)*: amounts, percentages or numbers in the answer that appear in no bank document, plus confident answers to the unanswerable questions.
  - Tokens and latency come from the API `usage` field and wall-clock time; cost uses the prices in `.env`.

| Exp. | Variable | Values | Measure |
|---|---|---|---|
| E0 | none: baseline, full pipeline with guardrails | active config | pass rate over all 18 questions (Q19 needs the demo upload) |
| E1 | prompt design | `rag-answer` v1 plain · v2 structured system prompt · v3 structured + few-shot | accuracy on Q01–Q12, format compliance, prompt tokens |
| E2 | temperature | 0.0 · 0.3 · 0.7 · 1.0 (Q01 and Q02, 5 runs each) | identical answers %, word overlap, accuracy |
| E3 | chunk size (overlap ≈ 13%) | 300/40 · 600/80 · 1000/120 tokens, each in its own collection `exp_cs*` | retrieval hit rate, accuracy, chunks, tokens |
| E4 | top-k | 2 · 4 · 8 | accuracy vs prompt tokens (cost) vs latency |
| E5 | grounding | RAG vs model only (`model-only@v1`, same parameters) | unsupported statements |
| E6 | similarity threshold (calibration) | top-1 similarity of answerable vs unanswerable questions | suggested threshold |

## How to run

```bash
docker compose up -d --build                    # with your Azure values in .env
node scripts/smoke-test.mjs                     # uploads the sample documents and checks everything
docker compose exec ai-assistant-service npm run experiments            # all experiments (about 250 model calls)
docker compose exec ai-assistant-service npm run experiments -- --only=E1,E4
```

Each run writes `eval/results/<timestamp>/experiments.csv` (one row per question, configuration and run: date, configuration, status, correctness, tokens, cost, latency, sources, answer), `summary.json` and `results.md`. It also **replaces the results section below** with the tables from that run. The runner skips the per-user rate limit and audits each call under the `/eval` endpoint.

E2 needs a deployment that accepts `temperature`. Reasoning models ignore it (the client drops the parameter and logs that it did); in that case record E2 as "not applicable to this deployment" and explain why.

## Results

The tables below are written by the runner from **your** Azure run. No results are committed in advance: numbers from a test double would mean nothing.

<!-- RESULTS:START -->
_Not run yet. Run `docker compose exec ai-assistant-service npm run experiments` against your Azure OpenAI deployment; this section is replaced with the tables from that run._
<!-- RESULTS:END -->

## Log

Add one line per run or decision (the CSV holds the per-question detail).

| Date | Experiment | Configuration | Result | Conclusion |
|---|---|---|---|---|
| _yyyy-mm-dd_ | E1 | v1 / v2 / v3, top-k 4, chunks 600/80, threshold … | accuracy …% / …% / …%; format …% | … |
| | E2 | | | |
| | E3 | | | |
| | E4 | | | |
| | E5 | | | |
| | E6 | | | |

## Recommended configuration

The runner proposes one: highest accuracy first, ties broken by fewer prompt tokens (cost) and then lower latency. Confirm it, write the justification in your own words from the result tables, and commit the final values:

| Setting | Where | Chosen value | Justification (from the results) |
|---|---|---|---|
| Prompt template | `prompts/registry.json` → `rag-answer` | | E1: |
| Temperature (policy answers) | template `params` or `TEMPERATURE` | | E2: |
| Chunk size / overlap | `CHUNK_SIZE_TOKENS`, `CHUNK_OVERLAP_TOKENS` (then `POST /ai/ingest {"force":true}`) | | E3: |
| Top-k | `TOP_K` | | E4: |
| Grounding | always on | RAG | E5: |
| Similarity threshold | `SIMILARITY_THRESHOLD` | | E6: |
