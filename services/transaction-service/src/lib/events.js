import Redis from 'ioredis';

/**
 * Event bus on Redis Streams.
 *  - publish(): XADD to the stream (events survive restarts; stream capped at ~100k)
 *  - consume(): consumer group with XREADGROUP, XACK only after the handler succeeds,
 *    and pending (unacknowledged) messages re-delivered on restart -> at-least-once delivery.
 */
export const STREAM = process.env.EVENT_STREAM || 'bank-events';

export function createRedis(log) {
  const r = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { maxRetriesPerRequest: 2, lazyConnect: false });
  r.on('error', (e) => log.warn('redis error', { error: e.message }));
  return r;
}

export async function publish(redis, type, payload, correlationId) {
  return redis.xadd(STREAM, 'MAXLEN', '~', '100000', '*',
    'type', type, 'eventId', payload.eventId, 'correlationId', correlationId || '', 'payload', JSON.stringify(payload));
}

export async function consume(redis, { group, consumer, handler, log, types }) {
  try {
    await redis.xgroup('CREATE', STREAM, group, '0', 'MKSTREAM');
  } catch (e) {
    if (!String(e.message).includes('BUSYGROUP')) throw e;
  }
  const toObj = (fields) => { const o = {}; for (let i = 0; i < fields.length; i += 2) o[fields[i]] = fields[i + 1]; return o; };
  const handle = async (id, fields) => {
    const m = toObj(fields);
    if (types && !types.includes(m.type)) { await redis.xack(STREAM, group, id); return; }
    const l = log.child({ correlationId: m.correlationId, eventId: m.eventId, eventType: m.type });
    try {
      await handler({ id, type: m.type, eventId: m.eventId, correlationId: m.correlationId, payload: JSON.parse(m.payload || '{}') }, l);
      await redis.xack(STREAM, group, id);
    } catch (e) {
      l.error('event handler failed; will retry', { error: e.message });
    }
  };
  let pendingFirst = true;
  const reader = redis.duplicate();
  (async function loop() {
    for (;;) {
      try {
        // first read our own pending (delivered but never acked) messages, then new ones
        const res = await reader.xreadgroup('GROUP', group, consumer, 'COUNT', 20, 'BLOCK', pendingFirst ? 0 : 5000, 'STREAMS', STREAM, pendingFirst ? '0' : '>');
        const entries = res?.[0]?.[1] || [];
        if (pendingFirst && entries.length === 0) { pendingFirst = false; continue; }
        for (const [id, fields] of entries) await handle(id, fields);
        if (pendingFirst) await new Promise((r) => setTimeout(r, 1000)); // pause between retries of failed events
      } catch (e) {
        log.warn('event consumer error, retrying', { error: e.message });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  })();
  log.info('event consumer started', { stream: STREAM, group, consumer });
}
