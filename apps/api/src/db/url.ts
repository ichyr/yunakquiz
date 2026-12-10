import { isLocalEnvironment } from '../env.ts';

/** In production the database URL must name a TLS mode, so an unencrypted connection cannot ship. */
export function assertSecureDatabaseUrl(databaseUrl: string): void {
  if (isLocalEnvironment()) return;
  const sslmode = new URL(databaseUrl).searchParams.get('sslmode');
  if (!sslmode || sslmode === 'disable') {
    throw new Error(
      'DATABASE_URL must set sslmode (for example sslmode=verify-full) when NODE_ENV is not development or test',
    );
  }
}
