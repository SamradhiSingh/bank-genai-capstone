import { AppError } from './errors.js';

/**
 * Synchronous REST call to another service: timeout, correlation ID propagation,
 * and downstream errors turned into clear AppErrors.
 */
export async function callService(baseUrl, path, { method = 'GET', body, token, correlationId, internal = false, timeoutMs = 5000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(baseUrl.replace(/\/$/, '') + path, {
      method,
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        ...(correlationId ? { 'x-correlation-id': correlationId } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(internal ? { 'x-internal-key': process.env.INTERNAL_API_KEY } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    const name = new URL(baseUrl).hostname;
    if (e.name === 'AbortError') throw new AppError(504, 'UPSTREAM_TIMEOUT', `${name} did not respond within ${timeoutMs} ms`);
    throw new AppError(503, 'UPSTREAM_UNAVAILABLE', `${name} is unavailable`);
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error || {};
    throw new AppError(res.status, e.code || 'UPSTREAM_ERROR', e.message || `Upstream error ${res.status}`, e.details);
  }
  return data;
}
