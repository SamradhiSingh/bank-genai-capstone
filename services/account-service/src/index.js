import { randomUUID, randomInt } from 'node:crypto';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth, requireInternal } from './lib/auth.js';
import { createPool, initDb, withTx } from './lib/db.js';
import { callService } from './lib/http-client.js';
import { AppError, badRequest, forbidden, notFound, unprocessable } from './lib/errors.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 3003);
const CUSTOMER_URL = process.env.CUSTOMER_SERVICE_URL || 'http://localhost:3002';
const MAX_ACCOUNTS = 5;
const pool = createPool(log);

const MIGRATION = `
CREATE TABLE IF NOT EXISTS accounts (
  id             UUID PRIMARY KEY,
  account_number TEXT UNIQUE NOT NULL,
  owner_user_id  UUID NOT NULL,
  holder_name    TEXT NOT NULL,
  type           TEXT NOT NULL CHECK (type IN ('SAVINGS','CURRENT')),
  balance_paise  BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  currency       TEXT NOT NULL DEFAULT 'INR',
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FROZEN','CLOSED')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS accounts_owner_idx ON accounts(owner_user_id);
-- Idempotency at the balance level: a request_id is applied at most once
CREATE TABLE IF NOT EXISTS applied_postings (
  request_id TEXT PRIMARY KEY,
  result     JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;

const rupees = (p) => Math.round(p) / 100;
const view = (a) => ({
  id: a.id, accountNumber: a.account_number, type: a.type, holderName: a.holder_name,
  balance: rupees(a.balance_paise), currency: a.currency, status: a.status, ownerUserId: a.owner_user_id, createdAt: a.created_at,
});

/** 12-digit account number with a Luhn-style check digit (catches typos in transfers) */
function newAccountNumber(type) {
  const base = (type === 'SAVINGS' ? '50' : '60') + String(randomInt(0, 1e9)).padStart(9, '0');
  let sum = 0;
  [...base].reverse().forEach((d, i) => { let n = Number(d); if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } sum += n; });
  return base + ((10 - (sum % 10)) % 10);
}

async function ownAccountOr403(id, user) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Account not found');
  const { rows } = await pool.query('SELECT * FROM accounts WHERE id=$1', [id]);
  if (!rows[0]) throw notFound('Account not found');
  if (user.role !== 'ADMIN' && rows[0].owner_user_id !== user.id) {
    throw forbidden('You can only access your own accounts'); // B7
  }
  return rows[0];
}

const app = createApp();
healthRoute(app, { database: () => pool.query('SELECT 1') });

/** B2: open a SAVINGS or CURRENT account (needs a customer profile); balance starts at zero */
app.post('/accounts', requireAuth, async (req, res) => {
  const type = String(req.body?.type || 'SAVINGS').toUpperCase();
  if (!['SAVINGS', 'CURRENT'].includes(type)) throw badRequest('type must be SAVINGS or CURRENT');
  if (req.user.role !== 'CUSTOMER') throw forbidden('Only customers can open accounts');
  // synchronous REST call to customer-service, with the caller's token and our correlation ID
  let profile;
  try {
    profile = await callService(CUSTOMER_URL, '/customers/me', { token: req.token, correlationId: req.correlationId });
  } catch (e) {
    if (e.status === 404) throw unprocessable('PROFILE_REQUIRED', 'Create your customer profile before opening an account');
    throw e;
  }
  const count = await pool.query('SELECT COUNT(*)::int AS c FROM accounts WHERE owner_user_id=$1', [req.user.id]);
  if (count.rows[0].c >= MAX_ACCOUNTS) throw unprocessable('ACCOUNT_LIMIT', `You can hold at most ${MAX_ACCOUNTS} accounts`);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const { rows } = await pool.query(
        `INSERT INTO accounts (id,account_number,owner_user_id,holder_name,type) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [randomUUID(), newAccountNumber(type), req.user.id, profile.fullName, type]);
      req.log.info('account opened', { accountId: rows[0].id, type });
      return res.status(201).json(view(rows[0]));
    } catch (e) {
      if (e.code !== '23505') throw e; // retry only on account-number collision
    }
  }
  throw new AppError(500, 'ACCOUNT_NUMBER_EXHAUSTED', 'Could not generate an account number');
});

/** List my accounts (ADMIN: all accounts) */
app.get('/accounts', requireAuth, async (req, res) => {
  const { rows } = req.user.role === 'ADMIN'
    ? await pool.query('SELECT * FROM accounts ORDER BY created_at DESC LIMIT 500')
    : await pool.query('SELECT * FROM accounts WHERE owner_user_id=$1 ORDER BY created_at', [req.user.id]);
  res.json(rows.map(view));
});

/** B7: view one account; 403 if it belongs to another customer */
app.get('/accounts/:id', requireAuth, async (req, res) => {
  res.json(view(await ownAccountOr403(req.params.id, req.user)));
});

/* ------------- internal endpoints (transaction-service only, never routed by the gateway) ------------- */

/** Resolve a destination account number for a transfer (minimal data, no balance) */
app.get('/internal/accounts/by-number/:number', requireInternal, async (req, res) => {
  const { rows } = await pool.query('SELECT id, account_number, owner_user_id, status FROM accounts WHERE account_number=$1', [req.params.number]);
  if (!rows[0]) throw notFound('No account with that number');
  res.json({ id: rows[0].id, accountNumber: rows[0].account_number, ownerUserId: rows[0].owner_user_id, status: rows[0].status });
});

/**
 * Apply postings atomically: all balance changes in ONE database transaction, rows locked in a fixed
 * order (no deadlocks), no balance may go negative, and the same requestId is applied at most once.
 * body: { requestId, postings: [{ accountId, amountPaise (+credit / -debit) }] }
 */
app.post('/internal/postings', requireInternal, async (req, res) => {
  const { requestId, postings } = req.body || {};
  if (!requestId || !Array.isArray(postings) || postings.length === 0 || postings.length > 2) throw badRequest('requestId and 1-2 postings are required');
  for (const p of postings) if (!Number.isInteger(p.amountPaise) || p.amountPaise === 0) throw badRequest('amountPaise must be a non-zero integer');

  const result = await withTx(pool, async (c) => {
    const done = await c.query('SELECT result FROM applied_postings WHERE request_id=$1', [requestId]);
    if (done.rowCount) return { ...done.rows[0].result, replay: true };
    const ids = [...new Set(postings.map((p) => p.accountId))].sort();
    const { rows } = await c.query('SELECT * FROM accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
    if (rows.length !== ids.length) throw notFound('Account not found');
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    for (const p of postings) {
      const a = byId[p.accountId];
      if (a.status !== 'ACTIVE') throw unprocessable('ACCOUNT_NOT_ACTIVE', `Account ${a.account_number} is ${a.status.toLowerCase()}`);
      if (a.balance_paise + p.amountPaise < 0) {
        throw unprocessable('INSUFFICIENT_FUNDS', `Insufficient funds: available balance is ₹${rupees(a.balance_paise).toFixed(2)}`,
          { availableBalance: rupees(a.balance_paise) });
      }
      a.balance_paise += p.amountPaise;
    }
    for (const id of ids) await c.query('UPDATE accounts SET balance_paise=$2, updated_at=now() WHERE id=$1', [id, byId[id].balance_paise]);
    const out = { requestId, balances: ids.map((id) => ({ accountId: id, accountNumber: byId[id].account_number, ownerUserId: byId[id].owner_user_id, balancePaise: byId[id].balance_paise })) };
    await c.query('INSERT INTO applied_postings (request_id,result) VALUES ($1,$2)', [requestId, out]);
    return out;
  });
  req.log.info(result.replay ? 'postings replayed (idempotent)' : 'postings applied', { requestId });
  res.json(result);
});

finishApp(app);
await initDb(pool, log, MIGRATION);
listen(app, PORT, log);
