import { sql, type Kysely } from 'kysely';

// Initial DEMIGOD schema. Written with portable column types so the same
// migration runs on SQLite (dev/test/single node) and PostgreSQL (production).

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function up(db: Kysely<any>): Promise<void> {
  const price = 'double precision' as const;

  await db.schema
    .createTable('users')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('email', 'text', (c) => c.notNull().unique())
    .addColumn('display_name', 'text', (c) => c.notNull())
    .addColumn('password_hash', 'text', (c) => c.notNull())
    .addColumn('role', 'text', (c) => c.notNull().defaultTo('USER').check(sqlIn('role', ['USER', 'ADMIN', 'CODEPHANTOM_ADMIN'])))
    .addColumn('disabled', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .addColumn('last_login_at', 'text')
    .execute();

  await db.schema
    .createTable('sessions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('token_hash', 'text', (c) => c.notNull().unique())
    .addColumn('installation_hash', 'text')
    .addColumn('user_agent', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .addColumn('last_seen_at', 'text', (c) => c.notNull())
    .addColumn('revoked_at', 'text')
    .execute();
  await db.schema.createIndex('sessions_user_idx').on('sessions').column('user_id').execute();

  await db.schema
    .createTable('licences')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('key_hash', 'text', (c) => c.notNull().unique())
    .addColumn('key_hint', 'text', (c) => c.notNull())
    .addColumn('type', 'text', (c) => c.notNull().check(sqlIn('type', ['TRIAL', 'STANDARD', 'PROFESSIONAL', 'FOUNDER'])))
    .addColumn('plan', 'text', (c) => c.notNull().check(sqlIn('plan', ['SUBSCRIPTION', 'LIFETIME'])))
    .addColumn('status', 'text', (c) => c.notNull().check(sqlIn('status', ['ACTIVE', 'SUSPENDED', 'REVOKED'])))
    .addColumn('issuer', 'text', (c) => c.notNull())
    .addColumn('user_id', 'text', (c) => c.references('users.id').onDelete('set null'))
    .addColumn('issued_to_email', 'text')
    .addColumn('max_devices', 'integer', (c) => c.notNull())
    .addColumn('entitlements', 'text', (c) => c.notNull())
    .addColumn('commercial_redistribution', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('issued_by', 'text')
    .addColumn('issued_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text')
    .addColumn('revoked_at', 'text')
    .addColumn('status_reason', 'text')
    .addColumn('notes', 'text')
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('licences_user_idx').on('licences').column('user_id').execute();

  await db.schema
    .createTable('licence_activations')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('licence_id', 'text', (c) => c.notNull().references('licences.id').onDelete('cascade'))
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('installation_hash', 'text', (c) => c.notNull())
    .addColumn('device_label', 'text', (c) => c.notNull())
    .addColumn('platform', 'text')
    .addColumn('activated_at', 'text', (c) => c.notNull())
    .addColumn('last_seen_at', 'text', (c) => c.notNull())
    .addColumn('deactivated_at', 'text')
    .addUniqueConstraint('licence_activations_licence_installation_uq', ['licence_id', 'installation_hash'])
    .execute();

  await db.schema
    .createTable('strategy_versions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('strategy_id', 'text', (c) => c.notNull())
    .addColumn('version', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('description', 'text', (c) => c.notNull())
    .addColumn('placeholder', 'integer', (c) => c.notNull())
    .addColumn('first_registered_at', 'text', (c) => c.notNull())
    .addUniqueConstraint('strategy_versions_uq', ['strategy_id', 'version'])
    .execute();

  await db.schema
    .createTable('scans')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('kind', 'text', (c) => c.notNull().check(sqlIn('kind', ['STRATEGY', 'AI_CHART'])))
    .addColumn('trigger', 'text', (c) => c.notNull())
    .addColumn('symbol', 'text')
    .addColumn('timeframe', 'text')
    .addColumn('strategy_id', 'text')
    .addColumn('strategy_version', 'text')
    .addColumn('ai_provider', 'text')
    .addColumn('ai_model', 'text')
    .addColumn('image_sha256', 'text')
    .addColumn('outcome', 'text', (c) => c.notNull().check(sqlIn('outcome', ['SIGNAL', 'NO_TRADE', 'FAILED', 'NOT_TRADEABLE'])))
    .addColumn('failure_code', 'text')
    .addColumn('failure_message', 'text')
    .addColumn('result', 'text')
    .addColumn('signal_id', 'text')
    .addColumn('market_data_as_of', 'text')
    .addColumn('duration_ms', 'integer')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('scans_user_created_idx').on('scans').columns(['user_id', 'created_at']).execute();

  await db.schema
    .createTable('signals')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('source', 'text', (c) => c.notNull().check(sqlIn('source', ['STRATEGY', 'AI_CHART', 'MANUAL', 'HYBRID'])))
    .addColumn('strategy_id', 'text')
    .addColumn('strategy_version', 'text')
    .addColumn('analysis_mode', 'text', (c) => c.notNull())
    .addColumn('ai_provider', 'text')
    .addColumn('ai_model', 'text')
    .addColumn('symbol', 'text', (c) => c.notNull())
    .addColumn('timeframe', 'text', (c) => c.notNull())
    .addColumn('direction', 'text', (c) => c.notNull().check(sqlIn('direction', ['BUY', 'SELL', 'NO_TRADE'])))
    .addColumn('entry', price)
    .addColumn('stop_loss', price)
    .addColumn('take_profits', 'text', (c) => c.notNull())
    .addColumn('risk_reward', price)
    .addColumn('confidence', price)
    .addColumn('setup_reasons', 'text', (c) => c.notNull())
    .addColumn('invalidation_reason', 'text')
    .addColumn('warnings', 'text', (c) => c.notNull())
    .addColumn('risk', 'text')
    .addColumn(
      'status',
      'text',
      (c) =>
        c.notNull().check(
          sqlIn('status', ['DETECTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'ACTIVE', 'COMPLETED', 'INVALIDATED', 'EXPIRED', 'CANCELLED']),
        ),
    )
    .addColumn('scan_id', 'text')
    .addColumn('candle_time', 'text')
    .addColumn('detected_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text')
    .addColumn('reviewed_at', 'text')
    .addColumn('outcome', 'text')
    .addColumn('outcome_source', 'text')
    .addColumn('outcome_r', price)
    .addColumn('outcome_note', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    // One signal per strategy version / market / closed candle / direction per user.
    .addUniqueConstraint('signals_dedupe_uq', ['user_id', 'strategy_id', 'strategy_version', 'symbol', 'timeframe', 'candle_time', 'direction'])
    .execute();
  await db.schema.createIndex('signals_user_detected_idx').on('signals').columns(['user_id', 'detected_at']).execute();
  await db.schema.createIndex('signals_status_idx').on('signals').column('status').execute();

  await db.schema
    .createTable('notifications')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('type', 'text', (c) => c.notNull())
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('data', 'text')
    .addColumn('read_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('notifications_user_idx').on('notifications').columns(['user_id', 'created_at']).execute();

  await db.schema
    .createTable('push_subscriptions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('endpoint', 'text', (c) => c.notNull().unique())
    .addColumn('p256dh', 'text', (c) => c.notNull())
    .addColumn('auth', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();

  await db.schema
    .createTable('user_settings')
    .addColumn('user_id', 'text', (c) => c.primaryKey().references('users.id').onDelete('cascade'))
    .addColumn('data', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();

  await db.schema
    .createTable('conversations')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();

  await db.schema
    .createTable('conversation_messages')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('conversation_id', 'text', (c) => c.notNull().references('conversations.id').onDelete('cascade'))
    .addColumn('role', 'text', (c) => c.notNull().check(sqlIn('role', ['user', 'assistant'])))
    .addColumn('content', 'text', (c) => c.notNull())
    .addColumn('provider', 'text')
    .addColumn('model', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('conversation_messages_conv_idx').on('conversation_messages').columns(['conversation_id', 'created_at']).execute();

  await db.schema
    .createTable('positions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('signal_id', 'text', (c) => c.notNull().references('signals.id').onDelete('cascade'))
    .addColumn('venue', 'text', (c) => c.notNull().check(sqlIn('venue', ['PAPER', 'LIVE'])))
    .addColumn('symbol', 'text', (c) => c.notNull())
    .addColumn('side', 'text', (c) => c.notNull().check(sqlIn('side', ['BUY', 'SELL'])))
    .addColumn('order_type', 'text', (c) => c.notNull())
    .addColumn('entry_price', price, (c) => c.notNull())
    .addColumn('fill_price', price, (c) => c.notNull())
    .addColumn('fill_source', 'text', (c) => c.notNull())
    .addColumn('stop_loss', price, (c) => c.notNull())
    .addColumn('take_profit', price)
    .addColumn('volume_lots', price)
    .addColumn('risk_amount', price)
    .addColumn('risk_percent', price)
    .addColumn('status', 'text', (c) => c.notNull().check(sqlIn('status', ['OPEN', 'CLOSED', 'CANCELLED'])))
    .addColumn('opened_at', 'text', (c) => c.notNull())
    .addColumn('closed_at', 'text')
    .addColumn('exit_price', price)
    .addColumn('exit_source', 'text')
    .addColumn('realized_r', price)
    .addColumn('close_reason', 'text')
    // Duplicate-order prevention at the database level: one position per signal per user.
    .addUniqueConstraint('positions_user_signal_uq', ['user_id', 'signal_id'])
    .execute();

  await db.schema
    .createTable('execution_requests')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('idempotency_key', 'text', (c) => c.notNull())
    .addColumn('command', 'text', (c) => c.notNull())
    .addColumn('venue', 'text', (c) => c.notNull())
    .addColumn('signal_id', 'text')
    .addColumn('position_id', 'text')
    .addColumn('payload', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().check(sqlIn('status', ['PROCESSING', 'ACCEPTED', 'REJECTED', 'FAILED'])))
    .addColumn('reject_code', 'text')
    .addColumn('reject_reason', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('completed_at', 'text')
    .addUniqueConstraint('execution_requests_idempotency_uq', ['user_id', 'idempotency_key'])
    .execute();

  await db.schema
    .createTable('bridge_tokens')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('token_hash', 'text', (c) => c.notNull().unique())
    .addColumn('label', 'text', (c) => c.notNull())
    .addColumn('terminal_info', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('last_seen_at', 'text')
    .addColumn('revoked_at', 'text')
    .execute();

  await db.schema
    .createTable('audit_events')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('actor_user_id', 'text')
    .addColumn('actor_role', 'text')
    .addColumn('action', 'text', (c) => c.notNull())
    .addColumn('target_type', 'text')
    .addColumn('target_id', 'text')
    .addColumn('ip', 'text')
    .addColumn('metadata', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('audit_events_created_idx').on('audit_events').column('created_at').execute();

  await db.schema
    .createTable('feature_flags')
    .addColumn('key', 'text', (c) => c.primaryKey())
    .addColumn('enabled', 'integer', (c) => c.notNull())
    .addColumn('updated_by', 'text')
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();

  await db.schema
    .createTable('app_config')
    .addColumn('key', 'text', (c) => c.primaryKey())
    .addColumn('value', 'text', (c) => c.notNull())
    .addColumn('updated_by', 'text')
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  for (const t of [
    'app_config',
    'feature_flags',
    'audit_events',
    'bridge_tokens',
    'execution_requests',
    'positions',
    'conversation_messages',
    'conversations',
    'user_settings',
    'push_subscriptions',
    'notifications',
    'signals',
    'scans',
    'strategy_versions',
    'licence_activations',
    'licences',
    'sessions',
    'users',
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

function sqlIn(column: string, values: string[]) {
  return sql`${sql.ref(column)} in (${sql.join(values.map((v) => sql.lit(v)))})`;
}
