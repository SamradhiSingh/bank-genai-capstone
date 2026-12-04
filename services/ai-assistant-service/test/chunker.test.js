import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkPages } from '../src/rag/chunker.js';
import { countEmbeddingTokens } from '../src/llm/tokens.js';

const page = Array.from({ length: 80 }, (_, i) => `Rule ${i + 1}: customers in metro branches must keep a monthly average balance of ten thousand rupees.`).join(' ');

for (const [size, overlap] of [[300, 40], [600, 80], [1000, 120]]) {
  test(`chunks of ${size} tokens with ${overlap} overlap stay within size and overlap`, () => {
    const chunks = chunkPages([{ page: 1, text: page }, { page: 2, text: 'Page two has one short rule.' }], { chunkTokens: size, overlapTokens: overlap });
    for (const c of chunks) assert.ok(c.tokens <= size && countEmbeddingTokens(c.text) <= size + 5);
    const plain = (t) => t.replace(/\[p\.\d+\] /g, ''); // page markers are added per chunk
    for (let i = 1; i < chunks.length; i++) {
      const firstSentence = plain(chunks[i].text).split(/(?<=\.)\s/)[0];
      assert.ok(plain(chunks[i - 1].text).includes(firstSentence), 'next chunk starts with sentences repeated from the previous chunk (overlap)');
    }
    for (const c of chunks) assert.ok(c.pageEnd >= c.page); // page range recorded for citations
    assert.equal(chunks.at(-1).pageEnd, 2);
  });
}

test('overlap must be smaller than chunk size', () => {
  assert.throws(() => chunkPages([{ page: 1, text: 'x' }], { chunkTokens: 100, overlapTokens: 100 }));
});

test('small pages are merged into bigger chunks when the chunk size allows (page range kept)', () => {
  const pages = [1, 2, 3, 4].map((p) => ({ page: p, text: `Page ${p} says the fee for service ${p} is ${p * 100} rupees per year. Customers can ask the branch for details.` }));
  const small = chunkPages(pages, { chunkTokens: 30, overlapTokens: 5 });
  const big = chunkPages(pages, { chunkTokens: 1000, overlapTokens: 100 });
  assert.ok(small.length > big.length);
  assert.equal(big.length, 1);
  assert.deepEqual([big[0].page, big[0].pageEnd], [1, 4]);
});
