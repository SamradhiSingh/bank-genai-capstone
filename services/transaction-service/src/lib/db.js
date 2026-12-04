import pg from 'pg';

// BIGINT (money in paise, counts) comes back as JS numbers; values stay far below 2^53.
pg.types.setTypeParser(20, (v) => Number(v));

export function createPool(log) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_SIZE || 10) });
  pool.on('error', (e) => log.error('postgres pool error', { error: e.message }));
  return pool;
}

/** Wait for the database to accept connections (containers start in parallel), then run migrations. */
export async function initDb(pool, log, migrationSql, { attempts = 30 } = {}) {
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (e) {
      if (i === attempts) throw e;
      log.warn('database not ready, retrying', { attempt: i, error: e.message });
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await pool.query(migrationSql);
  log.info('database ready');
}

/** Run fn(client) inside BEGIN/COMMIT, rolling back on any error. */
export async function withTx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
