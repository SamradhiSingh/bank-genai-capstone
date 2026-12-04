import { createHash } from 'node:crypto';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createApp, finishApp, listen } from './lib/app.js';
import { callService } from './lib/http-client.js';
import { AppError } from './lib/errors.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 8080);
const SERVICES = {
  auth: process.env.AUTH_SERVICE_URL || 'http://localhost:3001',
  customer: process.env.CUSTOMER_SERVICE_URL || 'http://localhost:3002',
  account: process.env.ACCOUNT_SERVICE_URL || 'http://localhost:3003',
  transaction: process.env.TRANSACTION_SERVICE_URL || 'http://localhost:3004',
  notification: process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3005',
  document: process.env.DOCUMENT_SERVICE_URL || 'http://localhost:3006',
  ai: process.env.AI_SERVICE_URL || 'http://localhost:3007',
};
const RATE_PER_MIN = Number(process.env.GATEWAY_RATE_LIMIT_PER_MINUTE || 300);
const PUBLIC = [['POST', '/auth/register'], ['POST', '/auth/login'], ['GET', '/health']];

// Route table: first match wins. /internal/* is never routed.
const ROUTES = [
  [/^\/auth(\/|$)/, 'auth'],
  [/^\/customers(\/|$)/, 'customer'],
  [/^\/accounts\/[^/]+\/statement/, 'transaction'],
  [/^\/accounts(\/|$)/, 'account'],
  [/^\/transactions(\/|$)/, 'transaction'],
  [/^\/notifications(\/|$)/, 'notification'],
  [/^\/documents(\/|$)/, 'document'],
  [/^\/ai(\/|$)/, 'ai'],
];

const app = createApp({ parseJson: false }); // bodies (incl. file uploads) are streamed to services untouched

// CORS for the web UI and Postman
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Correlation-Id');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'X-Correlation-Id, X-RateLimit-Remaining');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/** Aggregated health: the gateway plus every downstream service (demo step 1) */
app.get('/health', async (req, res) => {
  const entries = await Promise.all(Object.entries(SERVICES).map(async ([name, url]) => {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2500), headers: { 'x-correlation-id': req.correlationId } });
      const body = await r.json().catch(() => ({}));
      return [`${name}-service`, { status: r.ok ? 'UP' : 'DOWN', checks: body.checks }];
    } catch (e) {
      return [`${name}-service`, { status: 'DOWN', error: e.name === 'TimeoutError' ? 'timeout' : 'unreachable' }];
    }
  }));
  const services = Object.fromEntries(entries);
  const allUp = entries.every(([, v]) => v.status === 'UP');
  res.status(allUp ? 200 : 503).json({ service: 'api-gateway', status: allUp ? 'UP' : 'DEGRADED', services });
});

/** Rate limit per client IP (fixed 1-minute window) */
const hits = new Map();
app.use((req, res, next) => {
  const key = req.ip;
  const now = Date.now();
  const w = hits.get(key);
  if (!w || now - w.start > 60_000) hits.set(key, { start: now, n: 1 });
  else w.n += 1;
  const n = hits.get(key).n;
  res.setHeader('X-RateLimit-Remaining', Math.max(0, RATE_PER_MIN - n));
  if (n > RATE_PER_MIN) return next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please slow down.'));
  next();
});
setInterval(() => { const now = Date.now(); for (const [k, w] of hits) if (now - w.start > 60_000) hits.delete(k); }, 60_000).unref();

/** Token validation WITH auth-service (introspection), cached for 30 s per token */
const cache = new Map();
app.use(async (req, res, next) => {
  if (PUBLIC.some(([m, p]) => m === req.method && req.path === p)) return next();
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required: send Authorization: Bearer <token>'));
  const key = createHash('sha256').update(header).digest('hex');
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) { req.user = hit.user; return next(); }
  try {
    const r = await callService(SERVICES.auth, '/auth/validate', { method: 'POST', headers: { authorization: header }, correlationId: req.correlationId, timeoutMs: 3000 });
    req.user = r.user;
    cache.set(key, { user: r.user, until: Math.min(Date.now() + 30_000, new Date(r.expiresAt).getTime()) });
    next();
  } catch (e) {
    next(e.status === 401 ? new AppError(401, 'UNAUTHORIZED', 'Your session has expired or is invalid. Please log in again.') : e);
  }
});
setInterval(() => { const now = Date.now(); for (const [k, v] of cache) if (v.until < now) cache.delete(k); }, 60_000).unref();

/** Proxy to the owning service, propagating the correlation ID and the verified identity */
const proxies = Object.fromEntries(Object.entries(SERVICES).map(([name, target]) => [name, createProxyMiddleware({
  target,
  changeOrigin: true,
  proxyTimeout: name === 'ai' || name === 'document' ? 120_000 : 15_000,
  on: {
    proxyReq: (proxyReq, req) => {
      proxyReq.setHeader('x-correlation-id', req.correlationId);
      proxyReq.removeHeader('x-internal-key'); // clients can never call internal endpoints
      if (req.user) { proxyReq.setHeader('x-user-id', req.user.id); proxyReq.setHeader('x-user-role', req.user.role); }
    },
    error: (err, req, res) => {
      req.log.error('upstream error', { service: name, error: err.code || err.message });
      if (!res.headersSent) res.writeHead(err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' ? 504 : 503, { 'content-type': 'application/json', 'x-correlation-id': req.correlationId });
      res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: `${name}-service is not available right now`, correlationId: req.correlationId } }));
    },
  },
})]));

app.use((req, res, next) => {
  const route = ROUTES.find(([re]) => re.test(req.path));
  if (!route) return next();
  return proxies[route[1]](req, res, next);
});

finishApp(app);
listen(app, PORT, log);
