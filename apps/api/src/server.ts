import { SESClient } from '@aws-sdk/client-ses';
import closeWithGrace from 'close-with-grace';
import { buildApp } from './app.ts';
import { createDb } from './db/client.ts';
import { assertSecureDatabaseUrl } from './db/url.ts';
import { createSesMailer } from './mailer.ts';
import { parsePeppers } from './passwords.ts';
import { parseRegistrationMode } from './registration-mode.ts';
import { isLocalEnvironment, optionalEnv, requireEnv } from './env.ts';

// Fail before anything else starts: no pepper, no API (ADR 0008).
const passwordPeppers = requireEnv('PASSWORD_PEPPERS');
parsePeppers(passwordPeppers);

const databaseUrl = requireEnv('DATABASE_URL');
assertSecureDatabaseUrl(databaseUrl);
// DB_POOL_SIZE: connections per instance. Unset keeps the default of 10; Lambda sets 1 or 2.
const poolSizeEnv = optionalEnv('DB_POOL_SIZE', '');
const poolSize = poolSizeEnv === '' ? undefined : Number(poolSizeEnv);
if (poolSize !== undefined && (!Number.isInteger(poolSize) || poolSize < 1)) {
  throw new Error('DB_POOL_SIZE must be a positive integer');
}
const { db, close } = createDb(databaseUrl, {
  poolSize,
  onError: (error) => app.log.error(error, 'Idle database client error'),
});
// TRUST_PROXY: number of proxy hops in front of the API (e.g. 1 behind one load balancer).
// Unset means no proxy, so X-Forwarded-For is ignored and cannot spoof the rate limit.
const trustProxyHops = Number(optionalEnv('TRUST_PROXY', '0'));
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0) {
  throw new Error('TRUST_PROXY must be a non-negative integer (number of proxy hops)');
}
// SES client reads AWS_REGION, credentials and AWS_ENDPOINT_URL (LocalStack in dev) from the environment.
const mailer = createSesMailer({ client: new SESClient({}), from: requireEnv('MAIL_FROM') });
const app = buildApp({
  db,
  passwordPeppers,
  mailer,
  logger: true,
  webBaseUrl: optionalEnv('WEB_BASE_URL', 'http://localhost:5173'),
  // Comma-separated origins allowed to call the API with cookies. Unset: same origin only.
  corsOrigins: optionalEnv('CORS_ORIGINS', '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  secureCookies: !isLocalEnvironment(),
  trustProxy: trustProxyHops > 0 ? trustProxyHops : false,
  registrationMode: parseRegistrationMode(optionalEnv('REGISTRATION_MODE', 'open')),
});

// On SIGINT/SIGTERM (or a fatal error): stop accepting connections, drain in-flight
// requests, then end the pool. Force-exit if that takes longer than `delay`.
closeWithGrace({ delay: 10_000 }, async ({ signal, err }) => {
  if (err) app.log.error(err, 'Closing after fatal error');
  else app.log.info({ signal }, 'Closing on signal');
  await app.close();
  await close();
  app.log.info('Closed');
});

await app.listen({
  host: optionalEnv('HOST', '0.0.0.0'),
  port: Number(optionalEnv('PORT', '3000')),
});
