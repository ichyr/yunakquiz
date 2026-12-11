import { deleteUnverifiedAccounts } from '../src/cleanup.ts';
import { requireDatabaseUrl } from '../src/db/url.ts';
import { createDb } from '../src/db/client.ts';

// Run daily from a scheduler: pnpm --filter @yunakquiz/api db:cleanup-unverified
const { db, close } = createDb(requireDatabaseUrl());
try {
  const removed = await deleteUnverifiedAccounts(db);
  console.log(`Removed ${removed} unverified Account(s) older than 7 days`);
} finally {
  await close();
}
