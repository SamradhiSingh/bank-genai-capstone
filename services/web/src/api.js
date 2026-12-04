// Thin client for the API gateway. Every call goes through /api (nginx or the Vite proxy -> api-gateway).
const BASE = import.meta.env.VITE_API_BASE || '/api';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details;
    this.correlationId = body?.error?.correlationId;
  }
}

let token = sessionStorage.getItem('kosha.token');
let onUnauthorized = () => {};
export const session = {
  get token() { return token; },
  set(t) { token = t; t ? sessionStorage.setItem('kosha.token', t) : sessionStorage.removeItem('kosha.token'); },
  onUnauthorized(fn) { onUnauthorized = fn; },
};

export const newRequestId = () => crypto.randomUUID();

export async function api(path, { method = 'GET', body, form, signal } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method, headers, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined), signal });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: { message: text } }; }
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized();
    throw new ApiError(res.status, data);
  }
  return { data, status: res.status, correlationId: res.headers.get('x-correlation-id') };
}

export const inr = (n) => (n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const groupAcct = (n) => String(n || '').replace(/(\d{4})(?=\d)/g, '$1 ');
export const when = (d) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const day = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
