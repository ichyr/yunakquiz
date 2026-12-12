import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Loads the unzipped bundle in a Linux arm64 container, then hashes and verifies a password
// with the bundled argon2 binary. Needs Docker. Run: pnpm check:lambda (after bundle:lambda)
const dir = join(new URL('..', import.meta.url).pathname, 'dist/lambda');
if (!existsSync(join(dir, 'lambda.mjs'))) throw new Error('Run pnpm bundle:lambda first');

const script = `
const { createRequire } = require('node:module');
const { hash, verify } = require('@node-rs/argon2');
(async () => {
  const mod = await import('/var/task/lambda.mjs');
  if (typeof mod.handler !== 'function') throw new Error('bundle exports no handler');
  const cleanup = await import('/var/task/cleanup-lambda.mjs');
  if (typeof cleanup.handler !== 'function') throw new Error('bundle exports no cleanup handler');
  const h = await hash('correct horse');
  if (!(await verify(h, 'correct horse')) || (await verify(h, 'wrong'))) throw new Error('argon2 verify failed');
  console.log('arm64 bundle ok:', process.arch, h.slice(0, 20));
})().catch((e) => { console.error(e); process.exit(1); });
`;
// The Lambda Node.js 24 runtime is Amazon Linux 2023 on arm64; node:24-slim is the glibc stand-in.
execFileSync(
  'docker',
  [
    'run',
    '--rm',
    '--platform',
    'linux/arm64',
    '-v',
    `${dir}:/var/task:ro`,
    '-w',
    '/var/task',
    'node:24-slim',
    'node',
    '-e',
    script,
  ],
  { stdio: 'inherit' },
);
