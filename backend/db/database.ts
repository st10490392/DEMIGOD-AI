import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Kysely, PostgresAdapter, PostgresDialect, SqliteDialect } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { Database } from './schema';
import * as m001 from './migrations/001_initial';
import * as m002 from './migrations/002_security_hardening';
import * as m003 from './migrations/003_account_recovery';
import * as m004 from './migrations/004_position_initial_stop';
import * as m005 from './migrations/005_signal_reviews';

export type DB = Kysely<Database>;

/** Migrations are registered statically so they are bundled with the server build. */
const MIGRATIONS: Record<string, Migration> = {
  '001_initial': m001,
  '002_security_hardening': m002,
  '003_account_recovery': m003,
  '004_position_initial_stop': m004,
  '005_signal_reviews': m005,
};

class StaticMigrationProvider implements MigrationProvider {
  async getMigrations(): Promise<Record<string, Migration>> {
    return MIGRATIONS;
  }
}

export async function createDatabase(url: string): Promise<DB> {
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const pg = await import('pg');
    const Pool = pg.default?.Pool ?? pg.Pool;
    return new Kysely<Database>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: url, max: 10 }) }) });
  }
  if (url.startsWith('sqlite:')) {
    const file = url.slice('sqlite:'.length) || ':memory:';
    const { default: SQLite } = await import('better-sqlite3');
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    const sqlite = new SQLite(file);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
    return new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) });
  }
  throw new Error('DATABASE_URL must start with sqlite: or postgres://');
}

/** True when the database (or transaction) runs on PostgreSQL. */
export const isPostgres = (db: DB): boolean => db.getExecutor().adapter instanceof PostgresAdapter;

/** Migrator over the bundled migrations (also used by tests to verify every `down` step). */
export const createMigrator = (db: DB): Migrator => new Migrator({ db, provider: new StaticMigrationProvider() });

export async function migrateToLatest(db: DB): Promise<string[]> {
  const { error, results } = await createMigrator(db).migrateToLatest();
  if (error) throw error instanceof Error ? error : new Error(String(error));
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}
