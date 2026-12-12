import { deleteUnverifiedAccounts } from './cleanup.ts';
import { createDb } from './db/client.ts';
import { requireDatabaseUrl } from './db/url.ts';

/**
 * Lambda entry point for the daily EventBridge schedule (infra/cleanup.tf). One query a day, so
 * one connection, closed before the function returns. A failure rejects, so Lambda retries it.
 */
export async function handler(): Promise<{ removed: number }> {
  const { db, close } = createDb(requireDatabaseUrl(), { poolSize: 1 });
  try {
    const removed = await deleteUnverifiedAccounts(db);
    console.log(`Removed ${removed} unverified Account(s) older than 7 days`);
    return { removed };
  } finally {
    await close();
  }
}
