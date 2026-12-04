// Structured JSON logger. Every line carries the service name and, when known, the correlation ID.
const SERVICE = process.env.SERVICE_NAME || 'service';
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = LEVELS[process.env.LOG_LEVEL || 'info'] ?? 20;

function write(level, msg, fields = {}) {
  if ((LEVELS[level] ?? 20) < MIN) return;
  const line = { ts: new Date().toISOString(), level, service: SERVICE, msg, ...fields };
  (level === 'error' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n');
}

export function createLogger(base = {}) {
  return {
    debug: (msg, f) => write('debug', msg, { ...base, ...f }),
    info: (msg, f) => write('info', msg, { ...base, ...f }),
    warn: (msg, f) => write('warn', msg, { ...base, ...f }),
    error: (msg, f) => write('error', msg, { ...base, ...f }),
    child: (more) => createLogger({ ...base, ...more }),
  };
}

export const log = createLogger();
