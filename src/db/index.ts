import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });

    global._postgresPool.on('error', (err: Error & { code?: string }) => {
      const msg = err?.message || String(err);
      const isTransientDisconnect =
        err?.code === '57P01' ||
        err?.code === 'ECONNRESET' ||
        err?.code === 'ETIMEDOUT' ||
        /connection terminated unexpectedly/i.test(msg);

      if (isTransientDisconnect) {
        console.warn(`[db] Idle SQL pool client disconnected (${err?.code || msg}); pool will reconnect on next query.`);
        return;
      }

      console.error('[db] Unexpected error on idle SQL pool client:', err?.code || '', msg);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
