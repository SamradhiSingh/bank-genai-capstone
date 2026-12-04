import express from 'express';
import { randomUUID } from 'node:crypto';
import { createLogger } from './logger.js';
import { AppError } from './errors.js';

const SERVICE = process.env.SERVICE_NAME || 'service';

/**
 * Express app with the platform conventions:
 *  - X-Correlation-Id read from the request (or created) and echoed back
 *  - req.log: a logger bound to the correlation ID
 *  - one access-log line per request
 */
export function createApp({ jsonLimit = '1mb', parseJson = true } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  if (parseJson) app.use(express.json({ limit: jsonLimit }));
  app.use((req, res, next) => {
    const cid = String(req.headers['x-correlation-id'] || '').slice(0, 64) || randomUUID();
    req.correlationId = cid;
    req.log = createLogger({ correlationId: cid });
    res.setHeader('X-Correlation-Id', cid);
    const start = Date.now();
    res.on('finish', () => {
      if (req.path === '/health') return;
      req.log.info('request', { method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Date.now() - start, userId: req.user?.id });
    });
    next();
  });
  return app;
}

/** GET /health: liveness + readiness. checks = { name: async () => detailsOrTrue } */
export function healthRoute(app, checks = {}) {
  app.get('/health', async (req, res) => {
    const results = {};
    let ok = true;
    for (const [name, fn] of Object.entries(checks)) {
      try {
        const r = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000))]);
        results[name] = typeof r === 'string' ? r : 'up';
      } catch (e) {
        ok = false;
        results[name] = `down: ${e.message}`;
      }
    }
    res.status(ok ? 200 : 503).json({ service: SERVICE, status: ok ? 'UP' : 'DOWN', checks: results, uptimeSeconds: Math.round(process.uptime()) });
  });
}

/** 404 + error handler: structured JSON errors, never stack traces */
export function finishApp(app) {
  app.use((req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}`, correlationId: req.correlationId } });
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') err = new AppError(400, 'BAD_JSON', 'Request body is not valid JSON');
    if (err.type === 'entity.too.large') err = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) (req.log || console).error('unhandled error', { error: err.message, stack: err.stack?.split('\n').slice(0, 4).join(' | ') });
    res.status(status).json({
      error: {
        code: err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'ERROR'),
        message: status >= 500 && !(err instanceof AppError) ? 'Something went wrong. Please try again.' : err.message,
        ...(err.details ? { details: err.details } : {}),
        correlationId: req.correlationId,
      },
    });
  });
}

export function listen(app, port, log) {
  const server = app.listen(port, (err) => {
    if (err) { log.error('failed to start', { error: err.message, port }); process.exit(1); }
    log.info(`${SERVICE} listening`, { port });
  });
  server.on('error', (err) => { log.error('server error', { error: err.message, code: err.code, port }); process.exit(1); });
  const stop = () => { log.info('shutting down'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return server;
}
