import { createHash, randomUUID } from 'node:crypto';
import { and, like, ne } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';
import { users } from '../src/db/schema.ts';
import { createPasswordHasher, parsePeppers } from '../src/passwords.ts';
import { createUser } from '../src/users.ts';

// Parallel logins against a running API (issue #102, docs/load-test.md).

/** `.invalid` is reserved (RFC 2606), so this pattern cannot match a real person's address. */
const EMAIL_DOMAIN = 'load-test.invalid';

/** Deletes every load test Account, including those an interrupted run left. Sessions cascade. */
export async function removeLoadAccounts(db: Db): Promise<number> {
  const removed = await db
    .delete(users)
    .where(and(like(users.email, `%@${EMAIL_DOMAIN}`), ne(users.role, 'admin')))
    .returning({ id: users.id });
  return removed.length;
}

export async function runLoadTest({
  db,
  peppers,
  origin,
  logins,
}: {
  db: Db;
  /** PASSWORD_PEPPERS of the API under test, or every login answers 401. */
  peppers: string;
  /** The web address of the stack (CloudFront), or a local API. */
  origin: string;
  logins: number;
}) {
  const hasher = createPasswordHasher(parsePeppers(peppers));
  const password = `load test ${randomUUID()}`;
  const run = randomUUID().slice(0, 8);
  await removeLoadAccounts(db);

  const count = { ok: 0, rateLimited: 0, throttled: 0 };
  /** What else went wrong, by status. */
  const failures: Record<string, number> = {};
  const durations: number[] = [];
  let start = new Date();
  let end = start;
  let removed = 0;
  try {
    const emails: string[] = [];
    for (let n = 1; n <= logins; n++) {
      const email = `${run}-${n}@${EMAIL_DOMAIN}`;
      // Verified, so the unverified cleanup and no mail are involved.
      const created = await createUser(db, hasher, {
        email,
        displayName: `Load test ${run} ${n}`,
        password,
        interfaceLanguage: 'uk',
        verifiedAt: new Date(),
      });
      if (!created.ok) throw new Error(`Test Account not created: ${created.reason}`);
      emails.push(email);
    }

    const login = async (email: string) => {
      const body = JSON.stringify({ email, password });
      const sent = performance.now();
      try {
        const response = await fetch(`${origin.replace(/\/$/, '')}/api/login`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'yunakquiz-load-test',
            // CloudFront needs the body hash to sign a POST to the function URL.
            'x-amz-content-sha256': createHash('sha256').update(body).digest('hex'),
          },
          body,
          signal: AbortSignal.timeout(30_000),
        });
        const text = await response.text();
        if (response.ok) {
          count.ok++;
          durations.push(performance.now() - sent);
        } else if (response.status !== 429) {
          failures[response.status] = (failures[response.status] ?? 0) + 1;
        } else if (text.includes('Too many requests')) {
          // The API's own limiters say this (src/app.ts, src/auth.ts). Lambda does not.
          count.rateLimited++;
        } else {
          count.throttled++;
        }
      } catch {
        failures['no response'] = (failures['no response'] ?? 0) + 1;
      }
    };
    start = new Date();
    await Promise.all(emails.map(login));
    end = new Date();
  } finally {
    removed = await removeLoadAccounts(db);
  }

  durations.sort((a, b) => a - b);
  // Nearest rank, over successful logins only. Null when none succeeded.
  const percentile = (p: number) => {
    const value = durations[Math.ceil((p / 100) * durations.length) - 1];
    return value === undefined ? null : Math.round(value);
  };
  const MINUTE = 60_000;
  return {
    logins,
    ...count,
    failed: Object.values(failures).reduce((sum, n) => sum + n, 0),
    failures,
    durationMs: { p50: percentile(50), p95: percentile(95), max: percentile(100) },
    /** Whole minutes around the burst, for the CloudWatch queries. */
    window: {
      start: new Date(Math.floor(start.getTime() / MINUTE) * MINUTE).toISOString(),
      end: new Date(Math.ceil((end.getTime() + 1) / MINUTE) * MINUTE).toISOString(),
    },
    removed,
  };
}
