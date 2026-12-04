import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth } from './lib/auth.js';
import { createPool, initDb } from './lib/db.js';
import { createRedis, publish } from './lib/events.js';
import { badRequest, conflict, unauthorized, AppError } from './lib/errors.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 3001);
const JWT_SECRET = process.env.JWT_SECRET;
const TOKEN_TTL = process.env.JWT_TTL || '2h';
const pool = createPool(log);
const redis = createRedis(log);

const MIGRATION = `
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  full_name     TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'CUSTOMER' CHECK (role IN ('CUSTOMER','ADMIN')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const issueToken = (u) => jwt.sign({ role: u.role, email: u.email, name: u.full_name }, JWT_SECRET,
  { subject: u.id, expiresIn: TOKEN_TTL, issuer: 'auth-service', algorithm: 'HS256' });
const publicUser = (u) => ({ id: u.id, email: u.email, fullName: u.full_name, role: u.role, createdAt: u.created_at });

// Simple brute-force protection: 10 failed logins per email per 15 minutes
const failures = new Map();
function tooManyFailures(email) {
  const now = Date.now();
  const list = (failures.get(email) || []).filter((t) => now - t < 15 * 60_000);
  failures.set(email, list);
  return list.length >= 10;
}

const app = createApp();
healthRoute(app, { database: () => pool.query('SELECT 1'), broker: async () => (await redis.ping()) === 'PONG' || 'down' });

/** B1: register (always as CUSTOMER) */
app.post('/auth/register', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const fullName = String(req.body?.fullName || '').trim();
  const password = String(req.body?.password || '');
  if (!EMAIL_RE.test(email)) throw badRequest('Enter a valid email address');
  if (fullName.length < 2) throw badRequest('Enter your full name');
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password))
    throw badRequest('Password must be at least 8 characters and contain letters and numbers');
  const exists = await pool.query('SELECT 1 FROM users WHERE email=$1', [email]);
  if (exists.rowCount) throw conflict('An account with this email already exists');
  const { rows } = await pool.query(
    'INSERT INTO users (id,email,full_name,password_hash) VALUES ($1,$2,$3,$4) RETURNING *',
    [randomUUID(), email, fullName, await bcrypt.hash(password, 10)]);
  req.log.info('user registered', { userId: rows[0].id });
  res.status(201).json({ user: publicUser(rows[0]), token: issueToken(rows[0]), tokenType: 'Bearer', expiresIn: TOKEN_TTL });
});

/** B1: login -> JWT; publishes a user.login event for notification-service */
app.post('/auth/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (tooManyFailures(email)) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again in 15 minutes.');
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password, u.password_hash))) {
    failures.get(email)?.push(Date.now()) ?? failures.set(email, [Date.now()]);
    throw unauthorized('Email or password is incorrect');
  }
  failures.delete(email);
  await pool.query('UPDATE users SET last_login_at=now() WHERE id=$1', [u.id]);
  publish(redis, 'user.login', { eventId: randomUUID(), userId: u.id, at: new Date().toISOString(), ip: req.ip }, req.correlationId)
    .catch((e) => req.log.warn('could not publish login event', { error: e.message }));
  req.log.info('user logged in', { userId: u.id });
  res.json({ user: publicUser(u), token: issueToken(u), tokenType: 'Bearer', expiresIn: TOKEN_TTL });
});

/** Token introspection used by api-gateway */
app.post('/auth/validate', async (req, res) => {
  const header = req.headers.authorization || '';
  const token = req.body?.token || (header.startsWith('Bearer ') ? header.slice(7) : '');
  try {
    const p = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], issuer: 'auth-service' });
    res.json({ valid: true, user: { id: p.sub, role: p.role, email: p.email }, expiresAt: new Date(p.exp * 1000).toISOString() });
  } catch (e) {
    res.status(401).json({ valid: false, error: { code: 'INVALID_TOKEN', message: e.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token', correlationId: req.correlationId } });
  }
});

app.get('/auth/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [req.user.id]);
  if (!rows[0]) throw unauthorized('Account no longer exists');
  res.json(publicUser(rows[0]));
});

finishApp(app);

async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || '').toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return log.warn('ADMIN_EMAIL / ADMIN_PASSWORD not set: no admin user seeded');
  await pool.query(
    `INSERT INTO users (id,email,full_name,password_hash,role) VALUES ($1,$2,'Bank Administrator',$3,'ADMIN')
     ON CONFLICT (email) DO NOTHING`, [randomUUID(), email, await bcrypt.hash(password, 10)]);
  log.info('admin user ready', { email });
}

await initDb(pool, log, MIGRATION);
await seedAdmin();
listen(app, PORT, log);
