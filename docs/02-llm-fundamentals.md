# 02 · LLM fundamentals in this application

## Tokens, context window, hallucination and grounding

**Tokens.** A model reads and writes tokens, pieces of words of roughly 3 to 4 English characters. Price, latency and limits are all counted in tokens. This service counts them locally with `js-tiktoken` (to budget the context before a call) and records the real counts from the `usage` field of every Azure OpenAI response (`prompt_tokens`, `completion_tokens`, `total_tokens`). Embedding tokens are recorded too.

**Context window.** This is the maximum number of tokens (system prompt, few-shot examples, retrieved passages, question and answer) that one call can hold. Modern deployments have large windows, but a bigger prompt costs more and is slower, and relevant facts can get lost in a long context. So the service keeps a fixed budget: `MAX_CONTEXT_TOKENS=4000` for retrieved passages, and drops the lowest-ranked passages if they don't fit.

**Hallucination.** A language model predicts plausible text. When it doesn't know, it can still produce a confident, fluent and wrong answer, such as an invented fee or a made-up deadline. Lowering the temperature does not fix this; it only makes the wrong answer repeatable.

**Why grounding matters in a bank.** A wrong fee or dispute deadline is a mis-sold product or a regulatory complaint, not a harmless mistake. So the assistant is grounded:
1. It answers only from passages retrieved from the bank's approved documents.
2. It must cite the document and page; citations that were not among the retrieved passages are removed, and an answer with no valid source is not shown.
3. If no passage is similar enough (`SIMILARITY_THRESHOLD`), the model is **not called** and the customer gets "I could not find this in the bank's documents".
Experiment E5 measures the difference between RAG and model-only answers.

## Logging tokens on every call

Every response from `/ai/chat` and `/ai/explain-transactions` includes:

```json
"usage": { "promptTokens": 1295, "completionTokens": 69, "totalTokens": 1364, "embeddingTokens": 13, "estimatedCostUsd": 0.000629 }
```

The same numbers go to the audit log (`ai_audit_log`) and the service log lines `azure openai chat call` and `azure openai embedding call` (with deployment, latency, attempts and the parameters actually sent). `GET /ai/usage` (admin) adds them up.

## Input limit

`MAX_INPUT_CHARS=2000`, about 500 tokens. Longer questions are **rejected** with HTTP 413 and an explanation, not silently cut: truncating a question could change its meaning (for example dropping "not"). A real customer question is 10 to 60 words; 2,000 characters leaves room for a pasted message while stopping prompt-stuffing and cost abuse. Rejections are audited (`rejected_too_long`).

## Generation parameters per task

Each prompt template carries its own parameters, and `TEMPERATURE`, `TOP_P` and `MAX_OUTPUT_TOKENS` in `.env` override them for every task. (A per-request override exists only inside the experiment runner.)

| Task (template) | temperature | top_p | max_tokens | Why |
|---|---|---|---|---|
| Policy answer (`rag-answer@v3`) | 0.1 | 1.0 | 500 | Facts must be quoted exactly and repeatably. Near-zero temperature gives the same answer each time (E2); 500 tokens is enough for a 2 to 4 sentence answer in JSON |
| Transaction explanation (`explain-transactions@v1`) | 0.3 | 1.0 | 600 | Facts come from the tool, so a little variation in wording reads more naturally; up to 10 rows need more output room |
| Model-only baseline (`model-only@v1`, E5 only) | 0.1 | 1.0 | 400 | Same settings as RAG, so the experiment changes only one thing: grounding |

`top_p` stays at 1.0: change temperature *or* top_p, not both. Reasoning deployments (o-series and some newer GPT models) reject `temperature` and `top_p`; the client detects the 400 error, retries without them and logs which parameters were actually sent. For experiment E2, use a deployment that accepts temperature (for example `gpt-4.1-mini`).

## Cost per 1,000 questions

Formula used by `/ai/usage` and the experiment runner:

```
cost per question = prompt_tokens × input_price + completion_tokens × output_price + embedding_tokens × embedding_price   (prices per token)
cost per 1,000 questions = average cost per logged question × 1,000
```

Prices come from `.env` (`PRICE_INPUT_PER_1M_USD`, `PRICE_OUTPUT_PER_1M_USD`, `PRICE_EMBEDDING_PER_1M_USD`). **Set them from the Azure OpenAI pricing page for your deployment type and region** (https://azure.microsoft.com/pricing/details/azure-openai/). The page loads prices dynamically, and they change with model version, region and deployment type (Global, Data Zone, Regional). The shipped defaults (USD 0.40 input / 1.60 output per 1M tokens for gpt-4.1-mini, 0.02 for text-embedding-3-small) are assumptions to replace, not quoted prices.

Worked example with those default prices and a typical RAG answer of 1,300 prompt tokens, 70 completion tokens and 15 embedding tokens:

| | tokens | price / 1M | cost |
|---|---|---|---|
| prompt | 1,300 | $0.40 | $0.000520 |
| completion | 70 | $1.60 | $0.000112 |
| embedding | 15 | $0.02 | $0.0000003 |
| **per question** | | | **≈ $0.00063** |
| **per 1,000 questions** | | | **≈ $0.63 (≈ ₹54 at ₹85/USD)** |

Most of the prompt is the system prompt and few-shot examples (about 700 tokens), which is why E1 records tokens per template. Blocked, refused and "not found" questions cost little or nothing because the model is never called, so the measured average in `/ai/usage` is lower than the RAG-only figure. Record your measured value from your Azure run here:

<!-- COST:START -->
_Fill in after running on Azure: measured average tokens per answered question, cost per 1,000 questions (USD and INR), date and prices used._
<!-- COST:END -->
