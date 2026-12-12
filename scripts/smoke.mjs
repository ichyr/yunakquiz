// Post-deploy smoke test through CloudFront (issue #98, docs/infra.md "Deploy pipeline").
// Env: WEB_URL, FUNCTION_URL, SMOKE_EMAIL, SMOKE_PASSWORD (a verified Account).
import { createHash } from 'node:crypto';

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const origin = env('WEB_URL').replace(/\/$/, '');
const retryMs = Number(process.env.SMOKE_RETRY_MS ?? 5000);

function check(condition, message) {
  if (!condition) throw new Error(`Smoke test failed: ${message}`);
}

const get = (url, headers = {}) => fetch(url, { headers, signal: AbortSignal.timeout(30_000) });

// CloudFront needs the body hash to sign a POST to the function URL, as the web app sends it.
const post = (path, body, headers = {}) => {
  const payload = JSON.stringify(body);
  return fetch(`${origin}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'yunakquiz-smoke',
      'x-amz-content-sha256': createHash('sha256').update(payload).digest('hex'),
      ...headers,
    },
    body: payload,
    signal: AbortSignal.timeout(30_000),
  });
};

const web = await get(`${origin}/`);
check(web.ok && (await web.text()).includes('id="root"'), `the web app at / (${web.status})`);

// Retried: right after a deploy the Lambda is cold and Neon may be waking up.
let health;
for (let attempt = 1; attempt <= 5; attempt++) {
  health = await get(`${origin}/api/health`);
  if (health.ok) break;
  await new Promise((resolve) => setTimeout(resolve, retryMs));
}
check(health.ok, `/api/health answered ${health.status}`);

const login = await post('/api/login', {
  email: env('SMOKE_EMAIL'),
  password: env('SMOKE_PASSWORD'),
});
check(login.ok, `login answered ${login.status}`);
const setCookie = login.headers.getSetCookie().find((value) => value.startsWith('sid=')) ?? '';
for (const attribute of [/; HttpOnly/i, /; Secure/i, /; SameSite=Lax/i]) {
  check(attribute.test(setCookie), `the session cookie is missing or lacks ${attribute.source}`);
}
const cookie = setCookie.split(';')[0];

const me = await get(`${origin}/api/me`, { cookie });
check(me.ok && (await me.json()) !== null, `/api/me did not accept the session cookie`);
await post('/api/logout', {}, { cookie });

const direct = await get(env('FUNCTION_URL'));
check(direct.status === 403, `the function URL answered ${direct.status} directly, expected 403`);

console.log('Smoke test passed');
