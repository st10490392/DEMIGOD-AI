import { PostgresAdapter, sql, type Kysely } from 'kysely';

// Security hardening:
//  - per-account login lockout counters
//  - staff TOTP multi-factor authentication (secret encrypted at rest, replay protection)
//  - sessions record whether MFA was satisfied
//  - audit_events made append-only at the database level (UPDATE/DELETE rejected by trigger)

/* eslint-disable @typescript-eslint/no-explicit-any */
const isPostgres = (db: Kysely<any>) => db.getExecutor().adapter instanceof PostgresAdapter;

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('users').addColumn('failed_login_count', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  await db.schema.alterTable('users').addColumn('locked_until', 'text').execute();
  await db.schema.alterTable('users').addColumn('mfa_secret', 'text').execute();
  await db.schema.alterTable('users').addColumn('mfa_enabled', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  await db.schema.alterTable('users').addColumn('mfa_last_step', 'integer').execute();
  await db.schema.alterTable('sessions').addColumn('mfa_verified', 'integer', (c) => c.notNull().defaultTo(0)).execute();

  if (isPostgres(db)) {
    await sql`
      create or replace function demigod_audit_append_only() returns trigger as $$
      begin
        raise exception 'audit_events is append-only';
      end;
      $$ language plpgsql`.execute(db);
    await sql`create trigger audit_events_append_only before update or delete on audit_events for each row execute function demigod_audit_append_only()`.execute(db);
  } else {
    await sql`create trigger audit_events_no_update before update on audit_events begin select raise(abort, 'audit_events is append-only'); end`.execute(db);
    await sql`create trigger audit_events_no_delete before delete on audit_events begin select raise(abort, 'audit_events is append-only'); end`.execute(db);
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  if (isPostgres(db)) {
    await sql`drop trigger if exists audit_events_append_only on audit_events`.execute(db);
    await sql`drop function if exists demigod_audit_append_only()`.execute(db);
  } else {
    await sql`drop trigger if exists audit_events_no_update`.execute(db);
    await sql`drop trigger if exists audit_events_no_delete`.execute(db);
  }
  await db.schema.alterTable('sessions').dropColumn('mfa_verified').execute();
  for (const c of ['mfa_last_step', 'mfa_enabled', 'mfa_secret', 'locked_until', 'failed_login_count']) {
    await db.schema.alterTable('users').dropColumn(c).execute();
  }
}
