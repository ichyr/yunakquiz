import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';

const script = new URL('smoke.mjs', import.meta.url).pathname;
const cookie = 'sid=abc; Path=/; HttpOnly; Secure; SameSite=Lax';

/** A healthy deployed stack; `faults` breaks one behaviour. */
async function runSmoke(faults = {}) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const send = (status, payload, headers = {}) => {
      response.writeHead(status, headers);
      response.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
    };
    const signedIn = request.headers.cookie === 'sid=abc';
    // CloudFront's and the API's rules for mutating requests.
    if (
      request.method === 'POST' &&
      (request.headers['x-amz-content-sha256'] !==
        createHash('sha256').update(body).digest('hex') ||
        !request.headers['x-requested-with'])
    ) {
      return send(403, {});
    }
    switch (`${request.method} ${request.url}`) {
      case 'GET /':
        return send(200, faults.web ?? '<div id="root"></div>', { 'content-type': 'text/html' });
      case 'GET /api/health':
        return send(faults.health ?? 200, { status: 'ok' });
      case 'POST /api/login':
        if (JSON.parse(body).password !== 'right') return send(401, {});
        return send(200, {}, { 'set-cookie': faults.cookie ?? cookie });
      case 'GET /api/me':
        return send(200, signedIn && !faults.session ? { id: 'u1' } : null);
      case 'POST /api/logout':
        return send(204, '');
      case 'GET /function-url':
        return send(faults.direct ?? 403, {});
      default:
        return send(404, {});
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    return await new Promise((resolve) => {
      execFile(
        'node',
        [script],
        {
          env: {
            ...process.env,
            WEB_URL: origin,
            FUNCTION_URL: `${origin}/function-url`,
            SMOKE_EMAIL: 'smoke@example.test',
            SMOKE_PASSWORD: faults.password ?? 'right',
            SMOKE_RETRY_MS: '1',
          },
        },
        (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }),
      );
    });
  } finally {
    server.close();
  }
}

test('passes on a healthy stack', async () => {
  const { code, output } = await runSmoke();
  assert.equal(code, 0, output);
});

for (const [name, faults, message] of [
  ['the web app is not served', { web: '<Error>AccessDenied</Error>' }, /web app/],
  ['the API is unhealthy', { health: 503 }, /\/api\/health/],
  ['the login is refused', { password: 'wrong' }, /login/],
  ['the cookie lacks Secure', { cookie: 'sid=abc; Path=/; HttpOnly; SameSite=Lax' }, /cookie/],
  ['the cookie does not sign the next request in', { session: true }, /\/api\/me/],
  ['the function URL answers directly', { direct: 200 }, /function URL/],
]) {
  test(`fails when ${name}`, async () => {
    const { code, output } = await runSmoke(faults);
    assert.equal(code, 1, output);
    assert.match(output, message);
    assert.doesNotMatch(output, /smoke@example\.test|sid=abc/);
  });
}
