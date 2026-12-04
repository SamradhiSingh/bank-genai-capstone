/**
 * Token-based chunking with overlap.
 *  - sizes are measured in tokens of the embedding model's tokenizer (cl100k_base)
 *  - chunks may span a page break; each chunk records the page it starts on and ends on (for citations),
 *    so small chunks give precise page citations and large chunks give more context (experiment E3)
 *  - chunks end on sentence boundaries where possible; the last ~overlap tokens of a chunk
 *    are repeated at the start of the next one so a rule split across chunks is still found
 */
import { encodeForChunking, decodeForChunking } from '../llm/tokens.js';

function sentences(text) {
  // split after . ! ? or a line break, keeping the delimiter with the sentence
  return text.match(/[^.!?\n]+(?:[.!?]+["')\]]?|\n+|$)/g)?.map((s) => s.trim()).filter(Boolean) || [];
}

export function chunkPages(pages, { chunkTokens = 600, overlapTokens = 80 } = {}) {
  if (overlapTokens >= chunkTokens) throw new Error('overlap must be smaller than chunk size');
  // 1) sentence units across the whole document, each tagged with its page
  const units = [];
  for (const { page, text } of pages) {
    for (const s of sentences(text)) {
      const toks = encodeForChunking(s);
      if (toks.length <= chunkTokens) units.push({ text: s, n: toks.length, page });
      else for (let i = 0; i < toks.length; i += chunkTokens - overlapTokens) {
        const part = toks.slice(i, i + chunkTokens);
        units.push({ text: decodeForChunking(part), n: part.length, page }); // very long sentence: hard split
      }
    }
  }
  // 2) pack units into chunks of at most chunkTokens, repeating ~overlapTokens of trailing sentences
  const chunks = [];
  let cur = [];
  let n = 0;
  let fresh = 0; // units added since the last emitted chunk (overlap carry-over excluded)
  const emit = () => {
    // a chunk that spans pages carries [p.N] markers, so the model can cite the exact page of each fact
    const spans = cur[0].page !== cur.at(-1).page;
    const text = cur.map((u, i) => (spans && (i === 0 || u.page !== cur[i - 1].page) ? `[p.${u.page}] ${u.text}` : u.text)).join(' ');
    chunks.push({ page: cur[0].page, pageEnd: cur.at(-1).page, index: chunks.length, text, tokens: n });
    const carry = [];
    let c = 0;
    for (let i = cur.length - 1; i >= 0 && c + cur[i].n <= overlapTokens; i--) { carry.unshift(cur[i]); c += cur[i].n; }
    cur = carry.length === cur.length ? [] : carry;
    n = cur.reduce((a, u) => a + u.n, 0);
    fresh = 0;
  };
  for (const u of units) {
    if (n + u.n > chunkTokens && fresh > 0) emit();
    cur.push(u);
    n += u.n;
    fresh += 1;
  }
  if (fresh > 0) emit();
  return chunks;
}
