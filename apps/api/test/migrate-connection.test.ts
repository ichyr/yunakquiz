import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createMigrationDb } from '../src/db/migrate.ts';
import { testDatabaseUrl } from './database.ts';

describe('migration connection', () => {
  it('has no statement timeout, unlike the API connection', async () => {
    const { db, close } = createMigrationDb(testDatabaseUrl);
    try {
      const result = await db.execute<{ statement_timeout: string }>(sql`show statement_timeout`);
      expect(result.rows[0]?.statement_timeout).toBe('0');
    } finally {
      await close();
    }
  });
});
