import { createDb } from '../src/db/client.ts';
import { requireDatabaseUrl } from '../src/db/url.ts';
import { migrateDatabase } from '../src/db/migrate.ts';

import { seedQuizzes } from './quizzes.ts';
import { seed } from './seed.ts';

const { db, close } = createDb(requireDatabaseUrl());
await migrateDatabase(db);
const { added, skipped } = await seed(db, seedQuizzes);
await close();
console.log(`Seeded Quizzes: ${added} added, ${skipped} already there`);
