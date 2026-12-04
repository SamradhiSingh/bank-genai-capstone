# 01 · Generative AI use cases for Kosha Bank

Kosha Bank is a fictional Indian retail bank. This note decides where generative AI helps the bank, where it must not be used, and which two use cases this capstone implements.

## Candidate use cases

| # | Use case | Value | Data needed | Risk if wrong |
|---|----------|-------|-------------|---------------|
| 1 | **Policy and product Q&A (RAG)**: customers ask about fees, limits, eligibility and procedures and get an answer with the page it came from | Fewer branch and call-centre queries, consistent answers 24x7, answers traceable to an approved document | Bank policy documents in Azure Blob Storage (terms, fee schedule, loan policy, dispute procedure, privacy policy) | Wrong fee or deadline quoted, so the customer is charged, misses a dispute window or files a complaint. Mitigated by grounding, citations, threshold and a "not found" answer |
| 2 | **Plain-language explanation of my recent transactions** (function calling) | Customers understand their statement without calling ("what was this ₹1,850 debit?") | The logged-in customer's own ledger entries, fetched through `transaction-service` with the customer's token | Leaking another customer's data, or misdescribing a debit. Mitigated by ownership checks on every tool call, masked account numbers and the data coming from the ledger, not from the model |
| 3 | Complaint triage and drafting replies for staff | Faster first response, consistent tone | Complaint text, case history, policies | A wrong category delays a regulated complaint. Needs a human in the loop |
| 4 | Agent assist in the contact centre: summarise the call and suggest the policy section | Shorter handling time | Call transcript (contains PII), policies | PII exposure; agent over-trusts a wrong suggestion |
| 5 | Loan document pre-check: list what is missing from an application | Fewer back-and-forths | Uploaded KYC and income documents | Wrongly telling a customer they are eligible. Must never make the credit decision |

## What this capstone implements

- **(a) Policy and product Q&A via RAG**: `POST /ai/chat`, answers only from documents in the `bank-policies` container, with citations (document and page).
- **(b) Transaction explanation for the logged-in customer**: `POST /ai/explain-transactions` (also reached from `/ai/chat` when the question is about "my transactions"). The model calls the `get_recent_transactions(account_id)` tool; the service checks that the account belongs to the caller before running it.

Use cases 3 to 5 are out of scope. They need staff tooling and human review that this prototype does not have.

## What generative AI must not do in this bank

- **Move money or change anything.** No transfers, approvals, card blocks or limit changes. Transfers go through the app screens, which need the customer's own confirmation and an idempotent request ID. The assistant refuses these requests (`refused_action`).
- **Make credit, KYC or fraud decisions.** It can quote the loan eligibility policy; it cannot say "you are approved".
- **Give financial, investment or tax advice.** Every answer carries a disclaimer.
- **Answer from memory.** If the bank's documents don't cover a question, it says so instead of guessing.
- **See or reveal other customers' data.** Tools are scoped to the authenticated user; requests about other customers are refused.
- **Store raw personal data.** Card numbers, Aadhaar, phone numbers and emails are masked before the model and before the audit log.
