import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export function createDb(
  connectionString: string,
  {
    onError,
    poolSize,
    statementTimeout = 10_000,
  }: {
    onError?: (error: Error) => void;
    poolSize?: number | undefined;
    /** Milliseconds, or `false` to leave the server's default (no timeout). */
    statementTimeout?: number | false;
  } = {},
) {
  const pool = new pg.Pool({
    connectionString,
    // Unset keeps the pg default of 10; Lambda passes 1 or 2.
    ...(poolSize === undefined ? {} : { max: poolSize }),
    connectionTimeoutMillis: 5_000,
    statement_timeout: statementTimeout,
  });
  // An idle client that loses its connection emits 'error'; unhandled, it crashes the process.
  pool.on('error', (error) => onError?.(error));
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return { db, close: () => pool.end() };
}

export type Db = ReturnType<typeof createDb>['db'];
