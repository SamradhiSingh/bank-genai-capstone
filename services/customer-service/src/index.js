import { randomUUID } from 'node:crypto';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth, requireRole } from './lib/auth.js';
import { createPool, initDb } from './lib/db.js';
import { badRequest, conflict, notFound } from './lib/errors.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 3002);
const pool = createPool(log);

const MIGRATION = `
CREATE TABLE IF NOT EXISTS customers (
  id              UUID PRIMARY KEY,
  user_id         UUID UNIQUE NOT NULL,
  full_name       TEXT NOT NULL,
  phone           TEXT NOT NULL,
  date_of_birth   DATE NOT NULL,
  address         TEXT NOT NULL,
  pan_masked      TEXT,
  kyc_status      TEXT NOT NULL DEFAULT 'PENDING' CHECK (kyc_status IN ('PENDING','VERIFIED','REJECTED')),
  kyc_verified_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);`;

const PHONE_RE = /^[6-9]\d{9}$/;
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
const view = (c) => c && ({
  id: c.id, userId: c.user_id, fullName: c.full_name, phone: c.phone,
  dateOfBirth: c.date_of_birth instanceof Date ? c.date_of_birth.toISOString().slice(0, 10) : c.date_of_birth,
  address: c.address, panMasked: c.pan_masked, kycStatus: c.kyc_status, kycVerifiedAt: c.kyc_verified_at, createdAt: c.created_at,
});

function validate(body) {
  const fullName = String(body?.fullName || '').trim();
  const phone = String(body?.phone || '').replace(/\D/g, '').slice(-10);
  const dob = String(body?.dateOfBirth || '');
  const address = String(body?.address || '').trim();
  if (fullName.length < 2) throw badRequest('Enter your full name');
  if (!PHONE_RE.test(phone)) throw badRequest('Enter a valid 10-digit Indian mobile number');
  const d = new Date(dob);
  const age = (Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000);
  if (Number.isNaN(d.getTime()) || age < 18 || age > 120) throw badRequest('You must be at least 18 years old (dateOfBirth as YYYY-MM-DD)');
  if (address.length < 5) throw badRequest('Enter your address');
  return { fullName, phone, dob, address };
}

const app = createApp();
healthRoute(app, { database: () => pool.query('SELECT 1') });

/** B2: create my profile */
app.post('/customers', requireAuth, async (req, res) => {
  const v = validate(req.body);
  const existing = await pool.query('SELECT 1 FROM customers WHERE user_id=$1', [req.user.id]);
  if (existing.rowCount) throw conflict('You already have a customer profile. Use PUT /customers/me to update it.');
  const { rows } = await pool.query(
    `INSERT INTO customers (id,user_id,full_name,phone,date_of_birth,address) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [randomUUID(), req.user.id, v.fullName, v.phone, v.dob, v.address]);
  req.log.info('customer profile created', { customerId: rows[0].id });
  res.status(201).json(view(rows[0]));
});

app.get('/customers/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM customers WHERE user_id=$1', [req.user.id]);
  if (!rows[0]) throw notFound('No customer profile yet. Create one with POST /customers.');
  res.json(view(rows[0]));
});

app.put('/customers/me', requireAuth, async (req, res) => {
  const v = validate(req.body);
  const { rows } = await pool.query(
    `UPDATE customers SET full_name=$2, phone=$3, date_of_birth=$4, address=$5, updated_at=now() WHERE user_id=$1 RETURNING *`,
    [req.user.id, v.fullName, v.phone, v.dob, v.address]);
  if (!rows[0]) throw notFound('No customer profile yet. Create one with POST /customers.');
  res.json(view(rows[0]));
});

/** KYC (mock verification: PAN format check). Only a masked PAN is stored. */
app.post('/customers/me/kyc', requireAuth, async (req, res) => {
  const pan = String(req.body?.pan || '').toUpperCase().replace(/\s/g, '');
  if (!PAN_RE.test(pan)) throw badRequest('PAN must look like ABCDE1234F');
  const masked = `${pan.slice(0, 2)}XXXXX${pan.slice(-3)}`;
  const { rows } = await pool.query(
    `UPDATE customers SET pan_masked=$2, kyc_status='VERIFIED', kyc_verified_at=now(), updated_at=now() WHERE user_id=$1 RETURNING *`,
    [req.user.id, masked]);
  if (!rows[0]) throw notFound('Create your profile before KYC');
  req.log.info('kyc verified', { customerId: rows[0].id });
  res.json(view(rows[0]));
});

/** ADMIN: list customers */
app.get('/customers', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM customers ORDER BY created_at DESC LIMIT 200');
  res.json(rows.map(view));
});

finishApp(app);
await initDb(pool, log, MIGRATION);
listen(app, PORT, log);
