import { getEncoding } from 'js-tiktoken';

// o200k_base: tokenizer of the GPT-4o / GPT-4.1 family (chat). cl100k_base: text-embedding-3 models.
let chatEnc;
let embedEnc;
const chat = () => (chatEnc ??= getEncoding('o200k_base'));
const embed = () => (embedEnc ??= getEncoding('cl100k_base'));

export const countTokens = (text) => chat().encode(text || '').length;
export const countEmbeddingTokens = (text) => embed().encode(text || '').length;

/** Encode/decode with the embedding tokenizer (chunk sizes are measured in embedding tokens). */
export const encodeForChunking = (text) => embed().encode(text);
export const decodeForChunking = (tokens) => embed().decode(tokens);

/** Approximate tokens of a chat request (messages + ~4 tokens overhead per message). */
export function countMessageTokens(messages) {
  return messages.reduce((n, m) => n + 4 + countTokens(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')), 2);
}
