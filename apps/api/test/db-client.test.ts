import { spawn, spawnSync } from 'node:child_process';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDb } from '../src/db/client.ts';
import { testDatabaseUrl } from './database.ts';

async function distinctBackends(poolSize?: number) {
  const { db, close } = createDb(testDatabaseUrl, poolSize === undefined ? {} : { poolSize });
  try {
    const rows = await Promise.all(
      Array.from({ length: 4 }, () =>
        db.execute<{ pid: number }>(sql`select pg_sleep(0.2), pg_backend_pid() as pid`),
      ),
    );
    return new Set(rows.map((result) => result.rows[0]?.pid)).size;
  } finally {
    await close();
  }
}

describe('database client pool size', () => {
  it('uses one connection when the pool size is 1', async () => {
    expect(await distinctBackends(1)).toBe(1);
  });

  it('opens several connections when no pool size is given', async () => {
    expect(await distinctBackends()).toBeGreaterThan(1);
  });
});

const productionEnv = {
  ...process.env,
  NODE_ENV: 'production',
  PASSWORD_PEPPERS: 'v1:' + 'a'.repeat(20),
  MAIL_FROM: 'noreply@yunakquiz.test',
  PORT: '0',
  HOST: '127.0.0.1',
};

describe('startup pool size check', () => {
  it.each(['0', 'abc', '1.5', '0x2', '1e1'])('refuses DB_POOL_SIZE=%s', (value) => {
    const result = spawnSync('node', ['src/server.ts'], {
      env: {
        ...productionEnv,
        DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db?sslmode=require',
        DB_POOL_SIZE: value,
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('DB_POOL_SIZE');
  });
});

describe('production startup database URL check', () => {
  it.each([
    ['names no sslmode', 'postgres://u:p@127.0.0.1:1/db'],
    ['sets sslmode=disable', 'postgres://u:p@127.0.0.1:1/db?sslmode=disable'],
    ['sets sslmode=prefer', 'postgres://u:p@127.0.0.1:1/db?sslmode=prefer'],
  ])('refuses to start when the URL %s', (_label, url) => {
    const result = spawnSync('node', ['src/server.ts'], {
      env: { ...productionEnv, DATABASE_URL: url },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('sslmode');
  });

  it.each([
    'src/db/migrate.ts',
    'seed/run.ts',
    'seed/first-admin-run.ts',
    'scripts/cleanup-unverified.ts',
  ])('refuses to run %s without sslmode', (script) => {
    const result = spawnSync('node', [script], {
      env: { ...productionEnv, DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('sslmode');
  });

  it('does not print the URL when it is malformed', () => {
    const result = spawnSync('node', ['src/server.ts'], {
      env: { ...productionEnv, DATABASE_URL: 'postgres://u:s3cret@pass@@host/db' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toContain('s3cret');
  });

  it('starts with sslmode=verify-full', async () => {
    const child = spawn('node', ['src/server.ts'], {
      env: { ...productionEnv, DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db?sslmode=verify-full' },
    });
    try {
      const output = await new Promise<string>((resolve, reject) => {
        let text = '';
        const timer = setTimeout(() => reject(new Error(`no start: ${text}`)), 15_000);
        const onData = (chunk: Buffer) => {
          text += chunk.toString();
          if (text.includes('Server listening')) {
            clearTimeout(timer);
            resolve(text);
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', () => reject(new Error(`exited: ${text}`)));
      });
      expect(output).toContain('Server listening');
    } finally {
      child.kill();
    }
  });

  it('still starts in development without sslmode', async () => {
    const child = spawn('node', ['src/server.ts'], {
      env: {
        ...productionEnv,
        NODE_ENV: 'development',
        DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db',
      },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        let text = '';
        const timer = setTimeout(() => reject(new Error(`no start: ${text}`)), 15_000);
        const onData = (chunk: Buffer) => {
          text += chunk.toString();
          if (text.includes('Server listening')) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', () => reject(new Error(`exited: ${text}`)));
      });
    } finally {
      child.kill();
    }
  });
});
