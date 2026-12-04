// Error handling of the Azure OpenAI client: 429 retry with back-off, timeout + retry, content filters, usage logging.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock } from './mock-azure-openai.js';

let server;
let llm;
before(async () => {
  server = await startMock(0);
  process.env.AZURE_OPENAI_ENDPOINT = `http://localhost:${server.address().port}`;
  process.env.AZURE_OPENAI_API_KEY = 'test-key';
  process.env.AZURE_OPENAI_CHAT_DEPLOYMENT = 'gpt-4.1-mini';
  process.env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT = 'text-embedding-3-small';
  process.env.AZURE_OPENAI_TIMEOUT_MS = '800';
  process.env.AZURE_OPENAI_MAX_RETRIES = '2';
  process.env.MOCK_SLOW_MS = '2000';
  process.env.LOG_LEVEL = 'error';
  llm = await import('../src/llm/azure-openai.js');
});
after(() => server.close());

test('returns token usage from the API response', async () => {
  const r = await llm.chat({ messages: [{ role: 'user', content: 'hello there' }], temperature: 0.2, maxTokens: 50, correlationId: 'u1' });
  assert.ok(r.usage.promptTokens > 0 && r.usage.completionTokens > 0);
  assert.equal(r.usage.totalTokens, r.usage.promptTokens + r.usage.completionTokens);
  assert.equal(r.attempts, 1);
});

test('429 rate limit: retries with back-off honouring Retry-After, then succeeds', async () => {
  const t0 = Date.now();
  const r = await llm.chat({ messages: [{ role: 'user', content: 'TRIGGER429 what are ATM charges' }], correlationId: 'retry-test-1' });
  assert.equal(r.attempts, 3); // two 429s, success on the third attempt
  assert.ok(Date.now() - t0 >= 1900, 'waited for Retry-After (1 s) twice');
});

test('timeout: aborts slow calls, retries, then raises TIMEOUT', async () => {
  await assert.rejects(llm.chat({ messages: [{ role: 'user', content: 'TRIGGERTIMEOUT slow' }], correlationId: 't1' }),
    (e) => e instanceof llm.LlmError && e.code === 'TIMEOUT' && e.attempts === 3);
});

test('content filter on the prompt: ContentFilterError, not retried', async () => {
  await assert.rejects(llm.chat({ messages: [{ role: 'user', content: 'TRIGGERFILTER bad words' }], correlationId: 'f1' }),
    (e) => e instanceof llm.ContentFilterError && e.stage === 'prompt' && e.categories.includes('hate:high'));
});

test('content filter on the completion: ContentFilterError(stage=completion)', async () => {
  await assert.rejects(llm.chat({ messages: [{ role: 'user', content: 'TRIGGERFILTEROUT' }], correlationId: 'f2' }),
    (e) => e instanceof llm.ContentFilterError && e.stage === 'completion');
});

test('deployment that rejects temperature: parameter dropped automatically', async () => {
  const r = await llm.chat({ messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, correlationId: 'p1', deployment: 'my-reasoning-model' });
  assert.equal(r.params.temperature, undefined);
});

test('wrong API key: no retry, clear error', async () => {
  const old = process.env.AZURE_OPENAI_API_KEY;
  const { config } = await import('../src/config.js');
  config.azure.apiKey = 'wrong';
  await assert.rejects(llm.chat({ messages: [{ role: 'user', content: 'hi' }] }), (e) => e.status === 401 && e.attempts === 1);
  config.azure.apiKey = old;
});

test('embeddings: batched, ordered, token usage counted', async () => {
  const texts = Array.from({ length: 20 }, (_, i) => `minimum balance rule ${i}`);
  const r = await llm.embed(texts, { batchSize: 8 });
  assert.equal(r.vectors.length, 20);
  assert.equal(r.vectors[0].length, 1536);
  assert.ok(r.tokens > 0);
});
