import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handler } from '../src/cleanup-lambda.ts';
import { users } from '../src/db/schema.ts';
import { createTestDb, resetDatabase, testDatabaseUrl } from './database.ts';

const { db, close } = createTestDb();
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => resetDatabase(db));
afterAll(async () => {
  vi.unstubAllEnvs();
  await close();
});

const account = (name: string, ageDays: number, verified = false) => ({
  email: `${name}@test.local`,
  displayName: name,
  passwordHash: 'x',
  pepperVersion: 'v1',
  createdAt: new Date(Date.now() - ageDays * DAY),
  ...(verified && { verifiedAt: new Date() }),
});

describe('cleanup Lambda handler', () => {
  it('removes Accounts unverified for 7 days, and logs and returns how many', async () => {
    vi.stubEnv('DATABASE_URL', testDatabaseUrl);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await db
      .insert(users)
      .values([account('stale', 8), account('recent', 6), account('verified', 30, true)]);

    await expect(handler()).resolves.toEqual({ removed: 1 });

    expect(log).toHaveBeenCalledWith('Removed 1 unverified Account(s) older than 7 days');
    const left = await db.select({ displayName: users.displayName }).from(users);
    expect(left.map((user) => user.displayName).toSorted()).toEqual(['recent', 'verified']);
    log.mockRestore();
  });
});
