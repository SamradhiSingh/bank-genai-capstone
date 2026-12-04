import { randomUUID, createHash } from 'node:crypto';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth } from './lib/auth.js';
import { createPool, initDb, withTx } from './lib/db.js';
import { callService } from './lib/http-client.js';
import { createRedis, publish } from './lib/events.js';
import { AppError, badRequest, conflict, forbidden, unprocessable } from './lib/errors.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 3004);
const ACCOUNT_URL = process.env.ACCOUNT_SERVICE_URL || 'http://localhost:3003';
const MAX_AMOUNT_PAISE = 10_00_000_00; // ₹10,00,000 per transaction
const pool = createPool(log);
const redis = createRedis(log);

const MIGRATION = `
CREATE TABLE IF NOT EXISTS transactions (
  id               UUID PRIMARY KEY,
  request_id       TEXT UNIQUE NOT NULL,       -- idempotency key supplied by the client
  request_hash     TEXT NOT NULL,              -- detects the same key reused for a different request
  type             TEXT NOT NULL CHECK (type IN ('DEPOSIT','WITHDRAWAL','TRANSFER')),
  account_id       UUID NOT NULL,              -- source (or the only account for deposit/withdrawal)
  counterparty_id  UUID,                       -- destination of a transfer
  amount_paise     BIGINT NOT NULL CHECK (amount_paise > 0),
  description      TEXT,
  status           TEXT NOT NULL CHECK (status IN ('PENDING','COMPLETED','FAILED')),
  failure_code     TEXT,
  failure_message  TEXT,
  initiated_by     UUID NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at     TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS ledger_entries (
  id              BIGSERIAL PRIMARY KEY,
  transaction_id  UUID NOT NULL REFERENCES transactions(id),
  account_id      UUID NOT NULL,
  account_number  TEXT NOT NULL,
  direction       TEXT NOT NULL CHECK (direction IN ('CREDIT','DEBIT')),
  amount_paise    BIGINT NOT NULL,
  balance_after   BIGINT NOT NULL,
  counterparty    TEXT,                        -- masked account number of the other side
  description     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, account_id)
);
CREATE INDEX IF NOT EXISTS ledger_account_time_idx ON ledger_entries(account_id, created_at DESC, id DESC);
-- Transactional outbox: the event row is written in the same DB transaction as the money movement,
-- then a relay publishes it to the broker. No event is lost if the broker or notification-service is down.
CREATE TABLE IF NOT EXISTS outbox (
  id            BIGSERIAL PRIMARY KEY,
  event_id      UUID UNIQUE NOT NULL,
  type          TEXT NOT NULL,
  payload       JSONB NOT NULL,
  correlation_id TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at  TIMESTAMPTZ,
  attempts      INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox(created_at) WHERE published_at IS NULL;`;

const rupees = (p) => Math.round(p) / 100;
const mask = (acctNo) => (acctNo ? `XXXX${String(acctNo).slice(-4)}` : null);

function parseAmount(v) {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw badRequest('amount must be a positive number (in rupees)');
  const paise = Math.round(n * 100);
  if (Math.abs(paise - n * 100) > 1e-6) throw badRequest('amount can have at most 2 decimal places');
  if (paise > MAX_AMOUNT_PAISE) throw badRequest(`amount cannot exceed ₹${(MAX_AMOUNT_PAISE / 100).toLocaleString('en-IN')} per transaction`);
  return paise;
}
function parseRequestId(v, required) {
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest('requestId is required for transfers (use a new UUID per transfer; reuse it only to retry)');
    return randomUUID();
  }
  const id = String(v);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw badRequest('requestId must be 8-64 characters (letters, digits, - or _)');
  return id;
}

const txView = (t, extra = {}) => ({
  id: t.id, requestId: t.request_id, type: t.type, status: t.status, amount: rupees(t.amount_paise),
  accountId: t.account_id, counterpartyAccountId: t.counterparty_id, description: t.description,
  failure: t.failure_code ? { code: t.failure_code, message: t.failure_message } : undefined,
  createdAt: t.created_at, completedAt: t.completed_at, ...extra,
});

/** Ownership check through account-service (sync REST with the caller's token): 403/404 propagate */
const getOwnAccount = (req, id) => callService(ACCOUNT_URL, `/accounts/${encodeURIComponent(id)}`, { token: req.token, correlationId: req.correlationId });

/**
 * Core money movement, shared by deposit, withdrawal and transfer.
 *  1. idempotency: same requestId + same request => return the stored result (no second debit)
 *  2. record PENDING
 *  3. account-service applies balance changes atomically (also idempotent on requestId)
 *  4. one DB transaction: COMPLETED + ledger entries (running balance) + outbox event
 */
async function move(req, { type, requestId, accountId, counterpartyId, amountPaise, description, postings, ledger, event }) {
  const hash = createHash('sha256').update(JSON.stringify({ type, accountId, counterpartyId, amountPaise, user: req.user.id })).digest('hex');
  const existing = (await pool.query('SELECT * FROM transactions WHERE request_id=$1', [requestId])).rows[0];
  let tx = existing;
  if (existing) {
    if (existing.request_hash !== hash) throw conflict('This requestId was already used for a different request. Use a new requestId.');
    if (existing.status === 'COMPLETED') {
      req.log.info('idempotent replay', { requestId, transactionId: existing.id });
      return { replay: true, tx: existing };
    }
    if (existing.status === 'FAILED') throw unprocessable(existing.failure_code, existing.failure_message, { transactionId: existing.id, replay: true });
    // PENDING: a previous attempt did not finish; resume it (postings are idempotent too)
  } else {
    try {
      tx = (await pool.query(
        `INSERT INTO transactions (id,request_id,request_hash,type,account_id,counterparty_id,amount_paise,description,status,initiated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9) RETURNING *`,
        [randomUUID(), requestId, hash, type, accountId, counterpartyId || null, amountPaise, description || null, req.user.id])).rows[0];
    } catch (e) {
      if (e.code === '23505') return move(req, { type, requestId, accountId, counterpartyId, amountPaise, description, postings, ledger, event }); // concurrent duplicate
      throw e;
    }
  }

  let applied;
  try {
    applied = await callService(ACCOUNT_URL, '/internal/postings', {
      method: 'POST', internal: true, correlationId: req.correlationId, timeoutMs: 8000,
      body: { requestId, postings: postings(tx) },
    });
  } catch (e) {
    if (e.status === 422 || e.status === 404) {
      await pool.query(`UPDATE transactions SET status='FAILED', failure_code=$2, failure_message=$3, completed_at=now() WHERE id=$1`, [tx.id, e.code, e.message]);
      throw e;
    }
    // timeout / unavailable: outcome unknown; the client can safely retry with the same requestId
    throw new AppError(503, 'TRANSACTION_PENDING', 'The bank could not confirm this transaction yet. Retry with the same requestId; you will not be charged twice.', { transactionId: tx.id, requestId });
  }
  const bal = Object.fromEntries(applied.balances.map((b) => [b.accountId, b]));

  const done = await withTx(pool, async (c) => {
    const t = (await c.query(`UPDATE transactions SET status='COMPLETED', completed_at=now() WHERE id=$1 AND status='PENDING' RETURNING *`, [tx.id])).rows[0]
      || (await c.query('SELECT * FROM transactions WHERE id=$1', [tx.id])).rows[0];
    for (const l of ledger(bal)) {
      await c.query(
        `INSERT INTO ledger_entries (transaction_id,account_id,account_number,direction,amount_paise,balance_after,counterparty,description)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (transaction_id, account_id) DO NOTHING`,
        [t.id, l.accountId, l.accountNumber, l.direction, amountPaise, l.balanceAfter, l.counterparty || null, description || null]);
    }
    const ev = event(t, bal);
    await c.query('INSERT INTO outbox (event_id,type,payload,correlation_id) VALUES ($1,$2,$3,$4)', [ev.payload.eventId, ev.type, ev.payload, req.correlationId]);
    return t;
  });
  req.log.info(`${type.toLowerCase()} completed`, { transactionId: done.id, requestId, amountPaise });
  return { replay: false, tx: done, balances: bal };
}

const app = createApp();
healthRoute(app, {
  database: () => pool.query('SELECT 1'),
  broker: async () => (await redis.ping()) === 'PONG' || 'down',
  outbox: async () => `${(await pool.query('SELECT COUNT(*)::int c FROM outbox WHERE published_at IS NULL')).rows[0].c} unpublished`,
});

function customerOnly(req) { if (req.user.role !== 'CUSTOMER') throw forbidden('Only customers can move money'); }

/** B3: deposit */
app.post('/transactions/deposit', requireAuth, async (req, res) => {
  customerOnly(req);
  const amountPaise = parseAmount(req.body?.amount);
  const requestId = parseRequestId(req.body?.requestId, false);
  const acct = await getOwnAccount(req, String(req.body?.accountId || ''));
  const r = await move(req, {
    type: 'DEPOSIT', requestId, accountId: acct.id, amountPaise, description: req.body?.description || 'Cash deposit',
    postings: () => [{ accountId: acct.id, amountPaise }],
    ledger: (b) => [{ accountId: acct.id, accountNumber: acct.accountNumber, direction: 'CREDIT', balanceAfter: b[acct.id].balancePaise }],
    event: (t, b) => ({ type: 'deposit.completed', payload: { eventId: randomUUID(), transactionId: t.id, userId: req.user.id, accountNumber: mask(acct.accountNumber), amount: rupees(amountPaise), balanceAfter: rupees(b[acct.id].balancePaise), at: new Date().toISOString() } }),
  });
  const balance = r.balances ? rupees(r.balances[acct.id].balancePaise) : undefined;
  res.status(r.replay ? 200 : 201).json(txView(r.tx, { idempotentReplay: r.replay, balanceAfter: balance }));
});

/** B3: withdraw; above balance -> 422 INSUFFICIENT_FUNDS with a clear message */
app.post('/transactions/withdraw', requireAuth, async (req, res) => {
  customerOnly(req);
  const amountPaise = parseAmount(req.body?.amount);
  const requestId = parseRequestId(req.body?.requestId, false);
  const acct = await getOwnAccount(req, String(req.body?.accountId || ''));
  const r = await move(req, {
    type: 'WITHDRAWAL', requestId, accountId: acct.id, amountPaise, description: req.body?.description || 'Cash withdrawal',
    postings: () => [{ accountId: acct.id, amountPaise: -amountPaise }],
    ledger: (b) => [{ accountId: acct.id, accountNumber: acct.accountNumber, direction: 'DEBIT', balanceAfter: b[acct.id].balancePaise }],
    event: (t, b) => ({ type: 'withdrawal.completed', payload: { eventId: randomUUID(), transactionId: t.id, userId: req.user.id, accountNumber: mask(acct.accountNumber), amount: rupees(amountPaise), balanceAfter: rupees(b[acct.id].balancePaise), at: new Date().toISOString() } }),
  });
  const balance = r.balances ? rupees(r.balances[acct.id].balancePaise) : undefined;
  res.status(r.replay ? 200 : 201).json(txView(r.tx, { idempotentReplay: r.replay, balanceAfter: balance }));
});

/** B4: transfer; both balances change atomically, and repeating the requestId never double-debits */
app.post('/transactions/transfer', requireAuth, async (req, res) => {
  customerOnly(req);
  const amountPaise = parseAmount(req.body?.amount);
  const requestId = parseRequestId(req.body?.requestId, true);
  const from = await getOwnAccount(req, String(req.body?.fromAccountId || ''));
  const toNumber = String(req.body?.toAccountNumber || '').replace(/\s/g, '');
  if (!/^\d{12}$/.test(toNumber)) throw badRequest('toAccountNumber must be a 12-digit account number');
  if (toNumber === from.accountNumber) throw badRequest('You cannot transfer to the same account');
  const to = await callService(ACCOUNT_URL, `/internal/accounts/by-number/${toNumber}`, { internal: true, correlationId: req.correlationId });
  if (to.status !== 'ACTIVE') throw unprocessable('ACCOUNT_NOT_ACTIVE', 'The destination account cannot receive money');
  const desc = String(req.body?.description || '').slice(0, 140) || `Transfer to ${mask(to.accountNumber)}`;

  const r = await move(req, {
    type: 'TRANSFER', requestId, accountId: from.id, counterpartyId: to.id, amountPaise, description: desc,
    postings: () => [{ accountId: from.id, amountPaise: -amountPaise }, { accountId: to.id, amountPaise }],
    ledger: (b) => [
      { accountId: from.id, accountNumber: from.accountNumber, direction: 'DEBIT', balanceAfter: b[from.id].balancePaise, counterparty: mask(to.accountNumber) },
      { accountId: to.id, accountNumber: to.accountNumber, direction: 'CREDIT', balanceAfter: b[to.id].balancePaise, counterparty: mask(from.accountNumber) },
    ],
    event: (t) => ({ type: 'transfer.completed', payload: {
      eventId: randomUUID(), transactionId: t.id, amount: rupees(amountPaise), description: desc,
      fromUserId: req.user.id, fromAccount: mask(from.accountNumber), toUserId: to.ownerUserId, toAccount: mask(to.accountNumber), at: new Date().toISOString() } }),
  });
  const balance = r.balances ? rupees(r.balances[from.id].balancePaise) : undefined;
  res.status(r.replay ? 200 : 201).json(txView(r.tx, { idempotentReplay: r.replay, fromAccount: mask(from.accountNumber), toAccount: mask(to.accountNumber), balanceAfter: balance }));
});

function parseDate(v, endOfDay) {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest('from/to must be dates like 2026-12-01');
  return new Date(`${v}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`); // dates are in India time
}

/** B5: statement with optional date filter, newest first, with running balance */
app.get('/accounts/:id/statement', requireAuth, async (req, res) => {
  const acct = await getOwnAccount(req, req.params.id);
  const from = parseDate(req.query.from, false);
  const to = parseDate(req.query.to, true);
  if (from && to && from > to) throw badRequest('from must be before to');
  const { rows } = await pool.query(
    `SELECT l.*, t.type, t.request_id FROM ledger_entries l JOIN transactions t ON t.id = l.transaction_id
     WHERE l.account_id=$1 AND ($2::timestamptz IS NULL OR l.created_at >= $2) AND ($3::timestamptz IS NULL OR l.created_at <= $3)
     ORDER BY l.created_at DESC, l.id DESC LIMIT 500`, [acct.id, from, to]);
  res.json({
    account: { id: acct.id, accountNumber: acct.accountNumber, type: acct.type, holderName: acct.holderName, currentBalance: acct.balance },
    period: { from: req.query.from || null, to: req.query.to || null, timezone: 'Asia/Kolkata' },
    count: rows.length,
    entries: rows.map((l) => ({
      date: l.created_at, transactionId: l.transaction_id, type: l.type, direction: l.direction,
      amount: rupees(l.amount_paise), runningBalance: rupees(l.balance_after), counterparty: l.counterparty, description: l.description,
    })),
  });
});

/** Recent activity for one account (used by the AI assistant's get_recent_transactions tool; same ownership rule) */
app.get('/transactions/recent', requireAuth, async (req, res) => {
  const acct = await getOwnAccount(req, String(req.query.accountId || ''));
  const limit = Math.min(Math.max(Number(req.query.limit) || 5, 1), 20);
  const { rows } = await pool.query(
    `SELECT l.*, t.type FROM ledger_entries l JOIN transactions t ON t.id = l.transaction_id
     WHERE l.account_id=$1 ORDER BY l.created_at DESC, l.id DESC LIMIT $2`, [acct.id, limit]);
  res.json({
    accountNumber: mask(acct.accountNumber), accountType: acct.type, currentBalance: acct.balance, currency: 'INR',
    transactions: rows.map((l) => ({ date: l.created_at, type: l.type, direction: l.direction, amount: rupees(l.amount_paise), balanceAfter: rupees(l.balance_after), counterparty: l.counterparty, description: l.description })),
  });
});

finishApp(app);

/* Outbox relay: publish unpublished events to Redis Streams every second (at-least-once). */
async function relayOutbox() {
  try {
    await withTx(pool, async (c) => {
      const { rows } = await c.query('SELECT * FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED');
      for (const r of rows) {
        try {
          await publish(redis, r.type, r.payload, r.correlation_id);
          await c.query('UPDATE outbox SET published_at=now(), attempts=attempts+1 WHERE id=$1', [r.id]);
          log.info('event published', { eventType: r.type, eventId: r.event_id, correlationId: r.correlation_id });
        } catch (e) {
          await c.query('UPDATE outbox SET attempts=attempts+1 WHERE id=$1', [r.id]);
          log.warn('event publish failed; will retry', { eventId: r.event_id, error: e.message });
          break;
        }
      }
    });
  } catch (e) {
    log.warn('outbox relay error', { error: e.message });
  } finally {
    setTimeout(relayOutbox, 1000);
  }
}

await initDb(pool, log, MIGRATION);
listen(app, PORT, log);
relayOutbox();
