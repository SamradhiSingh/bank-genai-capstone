import jwt from 'jsonwebtoken';
import { unauthorized, forbidden } from './errors.js';

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) {
  console.error(JSON.stringify({ level: 'error', service: process.env.SERVICE_NAME, msg: 'JWT_SECRET must be set (16+ characters)' }));
  process.exit(1);
}

/**
 * Defence in depth: the gateway already validated the token with auth-service,
 * but every service verifies the JWT signature again before trusting it.
 */
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(unauthorized());
  try {
    const p = jwt.verify(token, SECRET, { algorithms: ['HS256'], issuer: 'auth-service' });
    req.user = { id: p.sub, role: p.role, email: p.email };
    req.token = token;
    req.log = req.log.child({ userId: p.sub });
    next();
  } catch {
    next(unauthorized('Your session has expired or is invalid. Please log in again.'));
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : next(forbidden(`This action needs the ${roles.join(' or ')} role`));

/** Service-to-service calls that never go through the gateway carry a shared internal key. */
export function requireInternal(req, res, next) {
  const key = process.env.INTERNAL_API_KEY;
  if (!key || req.headers['x-internal-key'] !== key) return next(forbidden('Internal endpoint'));
  next();
}
