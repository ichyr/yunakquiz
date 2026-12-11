import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedTestAccount } from '../seed/test-account.ts';
import { createHandler, handler, type LambdaHandler } from '../src/lambda.ts';
import { csrfHeaders, strongPassword, testPeppers, uniqueEmail } from './app.ts';
import { createTestDb, resetDatabase, testDatabaseUrl } from './database.ts';

const { db, close } = createTestDb();

beforeAll(() => {
  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.PASSWORD_PEPPERS = testPeppers;
  process.env.MAIL_FROM = 'quiz@test.local';
});
beforeEach(() => resetDatabase(db));
afterAll(() => close());

/** A function-URL event (payload format 2.0). */
function functionUrlEvent(
  method: string,
  path: string,
  {
    headers = {},
    body,
    cookies,
    sourceIp = '203.0.113.9',
  }: {
    headers?: Record<string, string>;
    body?: unknown;
    cookies?: string[];
    sourceIp?: string;
  } = {},
): APIGatewayProxyEventV2 {
  const [rawPath = '/', rawQueryString = ''] = path.split('?');
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString,
    headers: {
      host: 'abc.lambda-url.eu-central-1.on.aws',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(cookies && { cookies }),
    requestContext: {
      accountId: 'anonymous',
      apiId: 'abc',
      domainName: 'abc.lambda-url.eu-central-1.on.aws',
      domainPrefix: 'abc',
      http: { method, path: rawPath, protocol: 'HTTP/1.1', sourceIp, userAgent: 'test' },
      requestId: crypto.randomUUID(),
      routeKey: '$default',
      stage: '$default',
      time: '',
      timeEpoch: Date.now(),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    isBase64Encoded: false,
  };
}

const context = { callbackWaitsForEmptyEventLoop: false } as Context;
const invoke = (h: LambdaHandler, event: APIGatewayProxyEventV2) =>
  h(event, context) as Promise<{
    statusCode: number;
    body: string;
    headers: Record<string, string>;
    cookies?: string[];
  }>;

async function seedAccount() {
  const email = uniqueEmail();
  await seedTestAccount(db, {
    peppers: testPeppers,
    email,
    displayName: `Скаут ${crypto.randomUUID().slice(0, 8)}`,
    password: strongPassword,
  });
  return email;
}

describe('Lambda handler', () => {
  it('answers a health check from a function-URL event', async () => {
    const response = await invoke(handler, functionUrlEvent('GET', '/api/health'));
    expect(response.statusCode).toBe(200);
  });

  it('logs in, and the session cookie works on the next call', async () => {
    const email = await seedAccount();
    const login = await invoke(
      handler,
      functionUrlEvent('POST', '/api/login', {
        headers: csrfHeaders,
        body: { email, password: strongPassword },
      }),
    );
    expect(login.statusCode).toBe(200);
    const setCookie = login.cookies ?? [login.headers['set-cookie'] ?? ''];
    const session = setCookie[0]!.split(';')[0]!;
    expect(session).toMatch(/=./);

    // A function URL delivers the Cookie header as the event's `cookies` array.
    const me = await invoke(handler, functionUrlEvent('GET', '/api/me', { cookies: [session] }));
    expect(me.statusCode).toBe(200);
    expect(JSON.parse(me.body)).toMatchObject({ email });
  });

  it('reads a quiz list and refuses a mutating route without the request header', async () => {
    const read = await invoke(handler, functionUrlEvent('GET', '/api/categories'));
    expect(read.statusCode).toBe(200);

    const refused = await invoke(
      handler,
      functionUrlEvent('POST', '/api/login', { body: { email: 'a@test.local', password: 'x' } }),
    );
    expect(refused.statusCode).toBe(403);
  });

  it('reads the client address from the forwarded header with the configured hop count', async () => {
    const limited = createHandler({ rateLimit: { max: 1, timeWindow: '1 minute' } });
    const call = (client: string) =>
      invoke(
        limited,
        functionUrlEvent('GET', '/api/categories', {
          headers: { 'x-forwarded-for': client },
          sourceIp: '130.176.0.1', // the CloudFront edge: the same for every client
        }),
      ).then((r) => r.statusCode);
    expect(await call('198.51.100.1')).toBe(200);
    expect(await call('198.51.100.2')).toBe(200);
    expect(await call('198.51.100.1')).toBe(429);
  });
});
