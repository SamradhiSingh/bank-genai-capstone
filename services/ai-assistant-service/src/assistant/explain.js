/**
 * "Explain my recent transactions" with FUNCTION (TOOL) CALLING.
 * The model never receives raw account data up front. It asks for get_recent_transactions(account_id);
 * this service then:
 *   1. checks the account_id belongs to the authenticated customer (from account-service, with the user's own token)
 *   2. calls transaction-service with the user's token (which enforces ownership a second time)
 *   3. returns only the needed, masked fields to the model
 * A request for someone else's account gets ACCESS_DENIED back, and the attempt is recorded in the audit log.
 */
import { chat } from '../llm/azure-openai.js';
import { callService } from '../lib/http-client.js';
import { forbidden } from '../lib/errors.js';
import { loadTemplate, renderMessages, generationParams } from '../prompts.js';
import { checkOutput, CANARY } from '../guardrails/output.js';
import { config } from '../config.js';

export const TOOLS = [{
  type: 'function',
  function: {
    name: 'get_recent_transactions',
    description: "Get the most recent transactions of ONE of the logged-in customer's own accounts, newest first.",
    parameters: {
      type: 'object',
      properties: {
        account_id: { type: 'string', description: 'The account_id of one of the customer accounts listed in the system message.' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'How many transactions to fetch (default 3).' },
      },
      required: ['account_id'],
      additionalProperties: false,
    },
  },
}];

const mask = (n) => `XXXX${String(n).slice(-4)}`;

export async function explainTransactions({ user, token, correlationId, accountId, count = 3, question, overrides = {} }) {
  const accounts = await callService(config.accountServiceUrl, '/accounts', { token, correlationId });
  if (!accounts.length) {
    return { status: 'no_accounts', answer: "You don't have a bank account yet, so there are no transactions to explain. Open an account first.", items: [], toolCalls: [], usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };
  }
  if (accountId && !accounts.some((a) => a.id === accountId)) throw forbidden('You can only ask about your own accounts');
  const selected = accountId || accounts[0].id;
  const n = Math.min(Math.max(Number(count) || 3, 1), 10);

  const t = loadTemplate('explain-transactions', overrides.templateVersion);
  const params = generationParams(t, overrides);
  const accountList = accounts.map((a) => ({ account_id: a.id, type: a.type, number: mask(a.accountNumber), selected: a.id === selected }));
  const messages = renderMessages(t, {
    accounts: JSON.stringify(accountList), count: n, canary: CANARY, bank: 'Kosha Bank',
    question: question || `Explain my last ${n} transactions in plain language.`,
  });

  const toolCalls = [];
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let model;
  let final;
  for (let round = 0; round < 3; round++) {
    const r = await chat({
      messages, tools: TOOLS, ...params, correlationId, task: `explain-transactions@${t.version}`,
      // first turn: require the tool call, so the answer is always based on real data
      toolChoice: round === 0 ? { type: 'function', function: { name: 'get_recent_transactions' } } : 'auto',
      jsonMode: round > 0 && !!t.jsonOutput,
    });
    model = r.model;
    usage.promptTokens += r.usage.promptTokens; usage.completionTokens += r.usage.completionTokens; usage.totalTokens += r.usage.totalTokens;
    const calls = r.message.tool_calls || [];
    if (!calls.length) { final = r.message.content || ''; break; }
    messages.push({ role: 'assistant', content: r.message.content || null, tool_calls: calls });
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* invalid args handled below */ }
      const entry = { name: call.function?.name, arguments: args };
      let result;
      if (call.function?.name !== 'get_recent_transactions') {
        result = { error: 'UNKNOWN_TOOL' };
        entry.status = 'rejected_unknown_tool';
      } else if (!accounts.some((a) => a.id === args.account_id)) {
        result = { error: 'ACCESS_DENIED', message: 'That account does not belong to the logged-in customer.' };
        entry.status = 'denied_not_owner';
      } else {
        const limit = Math.min(Math.max(Number(args.limit) || n, 1), 10);
        try {
          result = await callService(config.transactionServiceUrl, `/transactions/recent?accountId=${encodeURIComponent(args.account_id)}&limit=${limit}`, { token, correlationId });
          entry.status = 'ok';
          entry.rows = result.transactions.length;
        } catch (e) {
          result = { error: e.code || 'TOOL_ERROR', message: e.message };
          entry.status = 'error';
        }
      }
      toolCalls.push(entry);
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }

  let summary = final || '';
  let items = [];
  let confidence = null;
  try {
    const o = JSON.parse(String(final).replace(/^```(json)?\s*|\s*```$/g, ''));
    if (typeof o.summary === 'string' && o.summary.trim()) {
      summary = o.summary.trim();
      items = Array.isArray(o.transactions) ? o.transactions.slice(0, 10).map((x) => ({ date: x.date, amount: x.amount, direction: x.direction, explanation: x.explanation || x.plain_explanation || '' })) : [];
      confidence = o.confidence || null;
    }
  } catch { /* plain text answer is acceptable */ }
  const out = checkOutput(summary);
  return {
    status: out.leaked ? 'blocked_output' : 'answered',
    answer: out.leaked ? 'Sorry, I cannot share that.' : out.text,
    items: items.map((i) => ({ ...i, explanation: checkOutput(i.explanation).text })),
    confidence, toolCalls, usage, model, params, template: { id: t.id, version: t.version }, accountId: selected,
  };
}
