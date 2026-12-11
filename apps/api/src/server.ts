import closeWithGrace from 'close-with-grace';
import { buildAppFromEnv } from './config.ts';
import { optionalEnv } from './env.ts';

const { app, close } = buildAppFromEnv();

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
