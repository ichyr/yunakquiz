import { isLocalEnvironment, requireEnv } from '../env.ts';

// Modes that make pg use TLS. `disable`, `allow`, `prefer` and typos are refused.
const tlsModes = new Set(['require', 'verify-ca', 'verify-full', 'no-verify']);

/** In production the database URL must name a TLS mode, so an unencrypted connection cannot ship. */
export function assertSecureDatabaseUrl(databaseUrl: string): void {
  if (isLocalEnvironment()) return;
  let sslmode: string | null;
  try {
    sslmode = new URL(databaseUrl).searchParams.get('sslmode');
  } catch {
    // Never echo the URL: it holds the password.
    throw new Error('DATABASE_URL is not a valid URL (escape special characters in the password)');
  }
  if (!sslmode || !tlsModes.has(sslmode)) {
    throw new Error(
      'DATABASE_URL must set sslmode to require, verify-ca or verify-full when NODE_ENV is not development or test',
    );
  }
}

/** The `DATABASE_URL` of an entry point (server, migrate, seed, cleanup), checked for TLS. */
export function requireDatabaseUrl(): string {
  const databaseUrl = requireEnv('DATABASE_URL');
  assertSecureDatabaseUrl(databaseUrl);
  return databaseUrl;
}
