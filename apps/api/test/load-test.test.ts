import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runLoadTest } from '../scripts/load-test.ts';
import { users } from '../src/db/schema.ts';
import { buildAuthApp, testPeppers } from './app.ts';
import { createTestDb, resetDatabase } from './database.ts';

const { db, close } = createTestDb();

beforeEach(() => resetDatabase(db));
afterAll(close);

/** The real API on a real port, with production's login limits unless a test says otherwise. */
async function withApi<T>(
  options: Parameters<typeof buildAuthApp>[1],
  run: (origin: string) => Promise<T>,
): Promise<T> {
  const { app } = buildAuthApp(db, options);
  await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    return await run(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
  } finally {
    await app.close();
  }
}

const load = (origin: string) => runLoadTest({ db, peppers: testPeppers, origin, logins: 30 });

const accountsLeft = async () =>
  (await db.select({ email: users.email }).from(users)).map((user) => user.email);

describe('load test', () => {
  it('logs its own Accounts in, then removes them and leaves the others', async () => {
    await db.insert(users).values({
      email: 'scout@test.local',
      displayName: 'Scout',
      passwordHash: 'x',
      pepperVersion: 'v1',
    });

    const report = await withApi({ authLimits: { perIp: { max: 100 } } }, load);

    expect(report).toMatchObject({ ok: 30, rateLimited: 0, throttled: 0, failed: 0, removed: 30 });
    expect(await accountsLeft()).toEqual(['scout@test.local']);
  });

  it("counts the API's own rate limit apart from failures", async () => {
    // Production's limits: 20 logins per client address per 15 minutes, per instance.
    const report = await withApi({}, load);

    expect(report).toMatchObject({ ok: 20, rateLimited: 10, throttled: 0, failed: 0 });
    expect(await accountsLeft()).toEqual([]);
  });

  it('tells a Lambda throttle from a failure, and still removes its Accounts', async () => {
    // A stack that is not the API: CloudFront's body hash rule, then a throttle or an error.
    let requests = 0;
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const hash = createHash('sha256').update(body).digest('hex');
      if (request.headers['x-amz-content-sha256'] !== hash) {
        response.writeHead(403).end();
      } else if (++requests <= 4) {
        response.writeHead(429).end('{"Reason":"ConcurrentInvocationLimitExceeded"}');
      } else if (requests === 5) {
        response.destroy();
      } else {
        response.writeHead(502).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const report = await load(origin);

      expect(report).toMatchObject({ ok: 0, rateLimited: 0, throttled: 4, failed: 26 });
      expect(report.failures).toEqual({ '502': 25, 'no response': 1 });
      expect(await accountsLeft()).toEqual([]);
    } finally {
      server.close();
    }
  });
});
