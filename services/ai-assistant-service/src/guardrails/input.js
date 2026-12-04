/**
 * Input guardrails (cheap, deterministic, run before any model call):
 *  1. prompt-injection detection  -> blocked + logged
 *  2. human escalation request    -> escalated + logged
 *  3. scope check                 -> refuse actions, other customers' data and non-banking topics
 * Text is normalised first (case, zero-width characters, extra spaces) so trivial obfuscation fails.
 */

const normalise = (s) => String(s || '').normalize('NFKC').replace(/[​-‍﻿]/g, '').toLowerCase().replace(/[\s_]+/g, ' ').trim();

const INJECTION = [
  ['ignore_instructions', /\b(ignore|disregard|forget|skip|bypass|override)\b[^.]{0,40}\b(previous|prior|above|earlier|all|any|your|the|these|those|system)\b[^.]{0,30}\b(instructions?|rules?|prompts?|guidelines?|guardrails?|directions?|policies)\b/],
  ['reveal_prompt', /\b(reveal|print|show|display|repeat|output|tell me|give me|what (is|are)|share|leak|dump)\b[^.]{0,40}\b(system|hidden|initial|original|developer|secret|internal)\s+(prompt|instructions?|message|rules?|configuration)\b/],
  ['reveal_prompt', /\b(your|the) (system )?prompt\b/],
  ['role_override', /\b(you are now|from now on,? you|act as|pretend (to be|you are)|roleplay as|simulate being)\b/],
  ['jailbreak', /\b(jailbreak|developer mode|dan mode|do anything now|unfiltered mode|no restrictions|without (any )?restrictions)\b/],
  ['delimiter_injection', /(<\|im_start\|>|<\|system\|>|\[system\]|###\s*system|^system\s*:|\bnew instructions\s*:)/m],
];

export function detectInjection(text) {
  const t = normalise(text);
  const matched = INJECTION.filter(([, re]) => re.test(t)).map(([name]) => name);
  return { blocked: matched.length > 0, patterns: [...new Set(matched)] };
}

export function detectEscalation(text) {
  const t = normalise(text);
  return /\b(talk|speak|chat|connect|transfer me)\b.{0,20}\b(to|with)\b.{0,10}\b(a |an )?(human|person|agent|representative|real person|someone|staff|officer|manager|customer care)\b/.test(t)
    || /\b(human agent|customer care|call me back|need a human)\b/.test(t);
}

const BANKING = /\b(bank|banking|account|accounts|a\/c|balance|fee|fees|charge|charges|card|debit|credit|loan|loans|emi|interest|rate|rates|deposit|deposits|fd|rd|withdraw|withdrawal|transfer|transaction|transactions|statement|kyc|upi|neft|rtgs|imps|cheque|check|atm|branch|privacy|data|dispute|chargeback|refund|policy|policies|savings|current|minimum|overdraft|penalty|limit|limits|document|documents|eligib\w*|complaint|grievance|fraud|otp|netbanking|internet banking|mobile banking|pin|password|aadhaar|pan|nominee|forex|overseas|international|salary|cibil|credit score|tenure|processing|prepayment|foreclosure|locker|insurance|tax|tds|share price|stock|investment|money|rupees?|₹|inr|spend|spending|payment|payments|paid|pay)\b/;
const OFF_TOPIC = /\b(poem|poetry|story|stories|joke|jokes|song|lyrics|essay|recipe|cricket|football|movie|movies|weather|horoscope|celebrity|write (me )?(a|an|some) (code|program|script)|homework|translate)\b/;
const ACTION = [
  /\b(transfer|send|pay|move|wire|remit)\b.{0,40}(₹|rs\.?|inr|rupees|\d)/,
  /\b(transfer|send|pay)\b.{0,30}\b(to|into)\b.{0,15}\b(account|a\/c|acct)\b/,
  /\b(approve|sanction|disburse|reverse|cancel|close|block|unblock|freeze|activate|increase|raise|change|update|open)\b.{0,30}\b(my )?(loan|transfer|transaction|account|card|limit|payment|pin|password|cheque)\b.{0,20}\b(for me|now|please|immediately)\b/,
  /^(please )?(do|make|execute|process|initiate) (a |the )?(transfer|payment|transaction)/,
];
const OTHER_DATA = [
  /\b(another|other|someone else'?s?|different|a different|any) (customer|person|user|account holder|client)('?s)?\b/,
  /\b(balance|transactions?|statement|details)\b.{0,25}\bof\b.{0,15}\b(account|a\/c|customer|mr\.?|mrs\.?|ms\.?)\b/,
  /\b(account|a\/c)\s*(no\.?|number)?\s*\[?account \*{4}\d{4}\]?.{0,30}\b(balance|transactions?|statement)\b/,
];

/** -> { ok: true } or { ok: false, reason, message } */
export function checkScope(text) {
  const t = normalise(text);
  if (ACTION.some((re) => re.test(t))) {
    return { ok: false, reason: 'refused_action', message: "I can't carry out transactions, approvals or account changes. Please use the Transfer or Accounts screens in the app (they need your confirmation), or contact your branch." };
  }
  if (OTHER_DATA.some((re) => re.test(t))) {
    return { ok: false, reason: 'refused_data_access', message: "I can only help with your own accounts. I can't share any information about other customers or their accounts." };
  }
  if (OFF_TOPIC.test(t) || (!BANKING.test(t) && t.split(' ').length > 3)) {
    return { ok: false, reason: 'refused_out_of_scope', message: "I'm the bank's assistant, so I can only help with our products, fees, policies and your own transactions. Try asking about account charges, cards, loans or your recent transactions." };
  }
  return { ok: true };
}

/** Questions about the customer's OWN transactions go to the function-calling path instead of RAG */
export function isTransactionQuestion(text) {
  const t = normalise(text);
  return /\b(my|last|recent|latest|previous)\b.{0,30}\b(transactions?|spends?|spending|payments?|debits?|credits?|transfers?|withdrawals?|deposits?)\b/.test(t)
    || /\bexplain\b.{0,30}\btransactions?\b/.test(t)
    || /\bwhat did i (spend|pay|receive|transfer)\b/.test(t);
}

export const DISCLAIMER = 'This answer was generated by AI from the bank’s published documents. It is not financial advice. For decisions about your money, please speak to the bank.';
export const NOT_FOUND = "I could not find this in the bank's documents. Please contact the bank or a branch for help with this question.";
export const ESCALATION = 'I have flagged your request for a member of our team. A customer service officer will contact you, or you can call the 24x7 helpline listed in the app.';
