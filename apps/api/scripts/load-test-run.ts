import { createDb } from '../src/db/client.ts';
import { requireDatabaseUrl } from '../src/db/url.ts';
import { optionalEnv, requireEnv } from '../src/env.ts';
import { removeLoadAccounts, runLoadTest } from './load-test.ts';

// pnpm --filter @yunakquiz/api load-test            run it (docs/load-test.md)
// pnpm --filter @yunakquiz/api load-test remove     only remove Accounts an interrupted run left
const [action] = process.argv.slice(2);
if (action !== undefined && action !== 'remove') {
  throw new Error('Usage: load-test [remove]');
}
const logins = Number(optionalEnv('LOAD_LOGINS', '30'));
if (!Number.isInteger(logins) || logins < 1) {
  throw new Error('LOAD_LOGINS must be a positive integer');
}

const { db, close } = createDb(requireDatabaseUrl());
try {
  if (action === 'remove') {
    console.log(`Removed ${await removeLoadAccounts(db)} load test Account(s)`);
  } else {
    const report = await runLoadTest({
      db,
      peppers: requireEnv('PASSWORD_PEPPERS'),
      origin: requireEnv('WEB_URL'),
      logins,
    });
    console.log(JSON.stringify(report, null, 2));
    // Not zero unless every login succeeded, so a partial run is not mistaken for a clean one.
    if (report.ok < report.logins) process.exitCode = 1;
  }
} finally {
  await close();
}
