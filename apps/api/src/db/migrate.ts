import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { requireDatabaseUrl } from './url.ts';
import { createDb, type Db } from './client.ts';

const migrationsFolder = new URL('../../drizzle', import.meta.url).pathname;

export function migrateDatabase(db: Db) {
  return migrate(db, { migrationsFolder });
}

/** A migration may run longer than the API's statement timeout allows. */
export function createMigrationDb(databaseUrl: string) {
  return createDb(databaseUrl, { statementTimeout: false });
}

if (import.meta.main) {
  const { db, close } = createMigrationDb(requireDatabaseUrl());
  await migrateDatabase(db);
  await close();
  console.log('Migrations applied');
}
