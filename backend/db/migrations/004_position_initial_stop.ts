import type { Kysely } from 'kysely';

// Realised R must be measured against the risk taken at entry, not a stop that was
// later moved (e.g. to breakeven). Store the initial stop; backfill existing rows.

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('positions').addColumn('initial_stop_loss', 'double precision').execute();
  await db.updateTable('positions').set((eb: any) => ({ initial_stop_loss: eb.ref('stop_loss') })).execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('positions').dropColumn('initial_stop_loss').execute();
}
