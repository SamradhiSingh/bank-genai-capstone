import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth, requireRole } from './lib/auth.js';
import { createPool, initDb } from './lib/db.js';
import { createRedis, consume, STREAM } from './lib/events.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 3005);
const GROUP = 'notification-service';
const pool = createPool(log);
const redis = createRedis(log);

const MIGRATION = `
CREATE TABLE IF NOT EXISTS notifications (
  id             UUID PRIMARY KEY,
  event_id       UUID NOT NULL,
  user_id        UUID NOT NULL,
  type           TEXT NOT NULL,
  channel        TEXT NOT NULL DEFAULT 'IN_APP',
  title          TEXT NOT NULL,
  message        TEXT NOT NULL,
  correlation_id TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at        TIMESTAMPTZ,
  UNIQUE (event_id, user_id)          -- idempotent: a redelivered event never creates a duplicate
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, created_at DESC);`;

const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** event -> notification records (one per user to notify) */
function toNotifications(type, p) {
  switch (type) {
    case 'transfer.completed': return [
      { userId: p.fromUserId, title: 'Money sent', message: `${inr(p.amount)} sent from ${p.fromAccount} to ${p.toAccount}.` },
      ...(p.toUserId && p.toUserId !== p.fromUserId ? [{ userId: p.toUserId, title: 'Money received', message: `${inr(p.amount)} received in ${p.toAccount} from ${p.fromAccount}.` }] : []),
    ];
    case 'deposit.completed': return [{ userId: p.userId, title: 'Deposit received', message: `${inr(p.amount)} deposited into ${p.accountNumber}. Balance: ${inr(p.balanceAfter)}.` }];
    case 'withdrawal.completed': return [{ userId: p.userId, title: 'Withdrawal', message: `${inr(p.amount)} withdrawn from ${p.accountNumber}. Balance: ${inr(p.balanceAfter)}.` }];
    case 'user.login': return [{ userId: p.userId, title: 'New login', message: `New sign-in to your account at ${new Date(p.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST. If this wasn't you, change your password.` }];
    default: return [];
  }
}

async function handleEvent(ev, l) {
  const items = toNotifications(ev.type, ev.payload);
  for (const n of items) {
    const r = await pool.query(
      `INSERT INTO notifications (id,event_id,user_id,type,title,message,correlation_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (event_id, user_id) DO NOTHING`,
      [randomUUID(), ev.eventId, n.userId, ev.type, n.title, n.message, ev.correlationId || null]);
    l.info(r.rowCount ? 'notification recorded' : 'duplicate event ignored', { userId: n.userId });
  }
}

const app = createApp();
healthRoute(app, {
  database: () => pool.query('SELECT 1'),
  broker: async () => (await redis.ping()) === 'PONG' || 'down',
  consumer: async () => {
    const groups = await redis.xinfo('GROUPS', STREAM).catch(() => []);
    const g = groups.map((x) => Object.fromEntries(x.reduce((a, v, i, arr) => (i % 2 ? a : [...a, [v, arr[i + 1]]]), []))).find((x) => x.name === GROUP);
    return g ? `pending ${g.pending}, lag ${g.lag ?? 'n/a'}` : 'not started';
  },
});

const view = (n) => ({ id: n.id, type: n.type, title: n.title, message: n.message, channel: n.channel, createdAt: n.created_at, readAt: n.read_at, correlationId: n.correlation_id });

app.get('/notifications', requireAuth, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100', [req.user.id]);
  res.json({ unread: rows.filter((n) => !n.read_at).length, items: rows.map(view) });
});

app.post('/notifications/read-all', requireAuth, async (req, res) => {
  const r = await pool.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  res.json({ marked: r.rowCount });
});

app.get('/notifications/all', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 200');
  res.json(rows.map((n) => ({ ...view(n), userId: n.user_id })));
});

finishApp(app);
await initDb(pool, log, MIGRATION);
listen(app, PORT, log);
await consume(redis, { group: GROUP, consumer: os.hostname(), handler: handleEvent, log, types: ['transfer.completed', 'deposit.completed', 'withdrawal.completed', 'user.login'] });
