import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

// Builds dist/lambda.zip: the API bundled with @yunakquiz/core, plus the Linux arm64 build
// of @node-rs/argon2 (a native addon, so it stays outside the bundle). Run: pnpm bundle:lambda
const started = performance.now();
const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'dist/lambda');
const zip = join(root, 'dist/lambda.zip');
rmSync(out, { recursive: true, force: true });
rmSync(zip, { force: true });

await build({
  // One zip, two functions: the API (`lambda.handler`) and the daily cleanup
  // (`cleanup-lambda.handler`).
  entryPoints: [join(root, 'src/lambda.ts'), join(root, 'src/cleanup-lambda.ts')],
  outdir: out,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  minify: true,
  external: ['@node-rs/argon2'],
  // Bundled CommonJS dependencies call require().
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});

// The JS loader of @node-rs/argon2, and its arm64 glibc binary taken from npm (the installed
// optional dependency is for the build machine).
const argonDir = dirname(createRequire(import.meta.url).resolve('@node-rs/argon2/package.json'));
const { version } = JSON.parse(readFileSync(join(argonDir, 'package.json'), 'utf8'));
const scope = join(out, 'node_modules/@node-rs');
const argonOut = join(scope, 'argon2');
mkdirSync(argonOut, { recursive: true });
for (const file of ['index.js', 'package.json']) cpSync(join(argonDir, file), join(argonOut, file));
const binary = `@node-rs/argon2-linux-arm64-gnu@${version}`;
const tarball = execFileSync('npm', ['pack', binary, '--pack-destination', out, '--silent'], {
  cwd: out,
  encoding: 'utf8',
}).trim();
mkdirSync(join(scope, 'argon2-linux-arm64-gnu'));
execFileSync('tar', [
  '-xzf',
  join(out, tarball),
  '-C',
  join(scope, 'argon2-linux-arm64-gnu'),
  '--strip-components=1',
]);
rmSync(join(out, tarball));

execFileSync('zip', ['-qr', zip, '.'], { cwd: out });
const mb = (statSync(zip).size / 1024 / 1024).toFixed(2);
const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.log(`Built ${zip}: ${mb} MB in ${seconds}s`);
