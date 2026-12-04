/**
 * TEST DOUBLE ONLY: a small HTTP server that speaks the Azure OpenAI REST API shape
 * (chat/completions incl. tool calls + JSON mode, embeddings, 429, content filter, timeouts).
 * Used by `npm test` and local pipeline tests without spending Azure credits. Production uses Azure OpenAI.
 *
 * Test triggers inside the user text: TRIGGER429 (two 429s then success), TRIGGERFILTER (prompt filtered),
 * TRIGGERFILTEROUT (completion filtered), TRIGGERTIMEOUT (slow), BADJSON (first answer invalid JSON).
 */
import http from 'node:http';
import { createHash } from 'node:crypto';

const DIMS = Number(process.env.EMBEDDING_DIMENSIONS || 1536);
const STOP = new Set('a an and are as at be by can do does for from has have how i if in is it its me my of on or the to was what when where which who will with you your am any this that'.split(' '));
const SYN = { abroad: 'overseas', foreign: 'overseas', international: 'overseas', fee: 'charge', fees: 'charges', minimum: 'minimum', complain: 'dispute', complaint: 'dispute' };
const words = (t) => String(t).toLowerCase().replace(/[^a-z0-9₹ ]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map((w) => SYN[w] || w.replace(/(ies|es|s)$/, ''));

export function fakeEmbedding(text) {
  const v = new Array(DIMS).fill(0);
  for (const w of words(text)) {
    const h = createHash('md5').update(w).digest();
    for (let k = 0; k < 3; k++) v[h.readUInt16BE(k * 2) % DIMS] += k === 0 ? 1 : 0.5;
  }
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

const tok = (s) => Math.ceil(String(s || '').length / 4);
const counters = new Map();

function ragAnswer(userText, json, bad) {
  const q = (userText.match(/QUESTION:\s*([\s\S]*)$/) || [, userText])[1].trim();
  const blocks = [...userText.matchAll(/\[(\d+)\] Document: (.+?) \| Pages?: (\d+)(?:-\d+)?\n([\s\S]*?)(?=\n\n\[\d+\] Document:|\n\nQUESTION:|$)/g)]
    .map((m) => ({ document: m[2], page: Number(m[3]), text: m[4] }));
  const qw = new Set(words(q));
  const scored = blocks.map((b) => ({ ...b, score: words(b.text).filter((w) => qw.has(w)).length })).sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!json) return best ? best.text.split(/(?<=[.!?])\s/).slice(0, 2).join(' ') : 'I do not know.';
  if (bad) return 'Sure! Here is the answer: ' + (best?.text.slice(0, 80) || '');
  // behave like a grounded model: if a specific term of the question appears in no passage, say "not found"
  const GENERIC = new Set(['what', 'which', 'when', 'where', 'does', 'have', 'with', 'from', 'that', 'this', 'there', 'your', 'about', 'much', 'many', 'long', 'bank', 'kosha', 'charge', 'charges', 'rate', 'rates', 'interest', 'need', 'apply', 'month', 'each', 'there', 'will', 'would', 'should', 'could', 'they', 'them', 'than', 'into', 'over']);
  const all = blocks.map((b) => b.text.toLowerCase()).join(' ');
  const missing = [...qw].filter((w) => w.length >= 4 && !GENERIC.has(w) && !all.includes(w.replace(/s$/, '')));
  if (!best || best.score < 2 || missing.length) return JSON.stringify({ answer: 'The documents do not cover this.', sources: [], confidence: 'low', not_found: true });
  const sentence = best.text.split(/(?<=[.!?])\s/).sort((a, b) => words(b).filter((w) => qw.has(w)).length - words(a).filter((w) => qw.has(w)).length)[0];
  const used = scored.filter((b) => b.score >= Math.max(2, best.score - 1)).slice(0, 2);
  return JSON.stringify({ answer: sentence, sources: used.map((b) => ({ document: b.document, page: b.page })), confidence: used.length > 1 ? 'medium' : 'high', not_found: false });
}

export function startMock(port = 0) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const send = (status, obj, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
      if (req.headers['api-key'] !== (process.env.MOCK_API_KEY || 'test-key')) return send(401, { error: { code: '401', message: 'Access denied due to invalid subscription key.' } });
      const m = req.url.match(/^\/openai\/deployments\/([^/]+)\/(chat\/completions|embeddings)\?api-version=/);
      if (!m) return send(404, { error: { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } });
      const [, deployment, op] = m;
      const b = JSON.parse(body || '{}');
      if (op === 'embeddings') {
        const inputs = Array.isArray(b.input) ? b.input : [b.input];
        return send(200, { object: 'list', model: 'text-embedding-3-small', data: inputs.map((t, i) => ({ object: 'embedding', index: i, embedding: fakeEmbedding(t) })), usage: { prompt_tokens: inputs.reduce((a, t) => a + tok(t), 0), total_tokens: inputs.reduce((a, t) => a + tok(t), 0) } });
      }
      const msgs = b.messages || [];
      const lastUser = [...msgs].reverse().find((x) => x.role === 'user')?.content || '';
      const all = msgs.map((x) => x.content || '').join('\n');
      const key = req.headers['x-ms-client-request-id'] || 'k';
      if (deployment.includes('reasoning') && b.temperature !== undefined) return send(400, { error: { code: 'unsupported_parameter', message: "Unsupported parameter: 'temperature' is not supported with this model." } });
      if (lastUser.includes('TRIGGER429')) {
        const n = (counters.get(key) || 0) + 1; counters.set(key, n);
        if (n <= 2) return send(429, { error: { code: '429', message: 'Requests to the ChatCompletions_Create Operation have exceeded the rate limit.' } }, { 'retry-after': '1' });
      }
      if (lastUser.includes('TRIGGERFILTEROUT')) return send(200, { model: 'gpt-4.1-mini', choices: [{ index: 0, finish_reason: 'content_filter', message: { role: 'assistant', content: '' }, content_filter_results: { violence: { filtered: true, severity: 'medium' } } }], usage: { prompt_tokens: tok(all), completion_tokens: 0, total_tokens: tok(all) } });
      if (lastUser.includes('TRIGGERFILTER')) return send(400, { error: { code: 'content_filter', message: "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.", innererror: { code: 'ResponsibleAIPolicyViolation', content_filter_result: { hate: { filtered: true, severity: 'high' } } } } });
      if (lastUser.includes('TRIGGERTIMEOUT')) await new Promise((r) => setTimeout(r, Number(process.env.MOCK_SLOW_MS || 3000)));

      let message;
      const hasTool = msgs.some((x) => x.role === 'tool');
      if (b.tools && !hasTool) {
        const sys = msgs[0]?.content || '';
        const accounts = JSON.parse((sys.match(/\(the only account_id values you may use\): (\[.*?\])\n/) || [, '[]'])[1]);
        const wanted = (lastUser.match(/ACCOUNT_ID=([0-9a-f-]{36})/) || [])[1];
        const target = wanted || (accounts.find((a) => a.selected) || accounts[0] || {}).account_id || 'unknown';
        const limit = Number((lastUser.match(/last (\d+)|last (three|five)/i) || [])[1]) || 3;
        message = { role: 'assistant', content: null, tool_calls: [{ id: `call_${Date.now()}`, type: 'function', function: { name: 'get_recent_transactions', arguments: JSON.stringify({ account_id: target, limit }) } }] };
      } else if (hasTool) {
        const data = JSON.parse([...msgs].reverse().find((x) => x.role === 'tool').content);
        if (data.error) message = { role: 'assistant', content: JSON.stringify({ summary: 'I can only discuss your own accounts, so I could not look at that account.', transactions: [], confidence: 'high' }) };
        else {
          const tx = data.transactions.map((t) => ({ date: String(t.date).slice(0, 10), amount: t.amount, direction: t.direction === 'CREDIT' ? 'in' : 'out', explanation: `${t.direction === 'CREDIT' ? 'Money came in' : 'Money went out'}: ₹${t.amount} (${t.type.toLowerCase()}${t.counterparty ? `, ${t.counterparty}` : ''}). Balance after: ₹${t.balanceAfter}.` }));
          message = { role: 'assistant', content: JSON.stringify({ summary: `Your last ${tx.length} transactions on account ${data.accountNumber}: ${tx.map((t) => `${t.direction === 'in' ? '+' : '-'}₹${t.amount}`).join(', ')}. Current balance ₹${data.currentBalance}.`, transactions: tx, confidence: 'high' }) };
        }
      } else {
        const isRepair = lastUser.startsWith('Your reply was invalid');
        const userForRag = isRepair ? msgs.filter((x) => x.role === 'user').at(-2)?.content || '' : lastUser;
        message = { role: 'assistant', content: ragAnswer(userForRag, !!b.response_format, userForRag.includes('BADJSON') && !isRepair) };
      }
      return send(200, { id: 'chatcmpl-mock', model: 'gpt-4.1-mini', choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }], usage: { prompt_tokens: tok(all), completion_tokens: tok(message.content || JSON.stringify(message.tool_calls)), total_tokens: tok(all) + tok(message.content || JSON.stringify(message.tool_calls)) } });
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (process.argv[1] && process.argv[1].endsWith('mock-azure-openai.js')) {
  const s = await startMock(Number(process.env.MOCK_PORT || 7070));
  console.log(`mock Azure OpenAI on http://localhost:${s.address().port}`);
}
