// Kysely table types. Portable across SQLite and PostgreSQL:
// ids are app-generated UUID text, timestamps are ISO-8601 text (UTC),
// booleans are integers (0/1), JSON documents are text.

export interface UsersTable {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: string;
  disabled: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  failed_login_count: number;
  locked_until: string | null;
  /** AES-256-GCM encrypted TOTP secret (see backend/auth/mfa.ts). */
  mfa_secret: string | null;
  mfa_enabled: number;
  mfa_last_step: number | null;
  email_verified_at: string | null;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  token_hash: string;
  installation_hash: string | null;
  user_agent: string | null;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  mfa_verified: number;
}

export interface LicencesTable {
  id: string;
  key_hash: string;
  key_hint: string;
  type: string;
  plan: string;
  status: string;
  issuer: string;
  user_id: string | null;
  issued_to_email: string | null;
  max_devices: number;
  entitlements: string;
  commercial_redistribution: number;
  issued_by: string | null;
  issued_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  status_reason: string | null;
  notes: string | null;
  updated_at: string;
}

export interface LicenceActivationsTable {
  id: string;
  licence_id: string;
  user_id: string;
  installation_hash: string;
  device_label: string;
  platform: string | null;
  activated_at: string;
  last_seen_at: string;
  deactivated_at: string | null;
}

export interface ScansTable {
  id: string;
  user_id: string;
  kind: string;
  trigger: string;
  symbol: string | null;
  timeframe: string | null;
  strategy_id: string | null;
  strategy_version: string | null;
  ai_provider: string | null;
  ai_model: string | null;
  image_sha256: string | null;
  outcome: string;
  failure_code: string | null;
  failure_message: string | null;
  result: string | null;
  signal_id: string | null;
  market_data_as_of: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface SignalsTable {
  id: string;
  user_id: string;
  source: string;
  strategy_id: string | null;
  strategy_version: string | null;
  analysis_mode: string;
  ai_provider: string | null;
  ai_model: string | null;
  symbol: string;
  timeframe: string;
  direction: string;
  entry: number | null;
  stop_loss: number | null;
  take_profits: string;
  risk_reward: number | null;
  confidence: number | null;
  setup_reasons: string;
  invalidation_reason: string | null;
  warnings: string;
  risk: string | null;
  status: string;
  scan_id: string | null;
  candle_time: string | null;
  detected_at: string;
  expires_at: string | null;
  reviewed_at: string | null;
  outcome: string | null;
  outcome_source: string | null;
  outcome_r: number | null;
  outcome_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface StrategyVersionsTable {
  id: string;
  strategy_id: string;
  version: string;
  name: string;
  description: string;
  placeholder: number;
  first_registered_at: string;
}

export interface NotificationsTable {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  data: string | null;
  read_at: string | null;
  created_at: string;
}

export interface PushSubscriptionsTable {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
}

export interface UserSettingsTable {
  user_id: string;
  data: string;
  updated_at: string;
}

export interface ConversationsTable {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessagesTable {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  provider: string | null;
  model: string | null;
  created_at: string;
}

export interface ExecutionRequestsTable {
  id: string;
  user_id: string;
  idempotency_key: string;
  command: string;
  venue: string;
  signal_id: string | null;
  position_id: string | null;
  payload: string;
  status: string;
  reject_code: string | null;
  reject_reason: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface PositionsTable {
  id: string;
  user_id: string;
  signal_id: string;
  venue: string;
  symbol: string;
  side: string;
  order_type: string;
  entry_price: number;
  fill_price: number;
  fill_source: string;
  stop_loss: number;
  /** Stop at entry; realised R is measured against this. Null only for legacy rows. */
  initial_stop_loss: number | null;
  take_profit: number | null;
  volume_lots: number | null;
  risk_amount: number | null;
  risk_percent: number | null;
  status: string;
  opened_at: string;
  closed_at: string | null;
  exit_price: number | null;
  exit_source: string | null;
  realized_r: number | null;
  close_reason: string | null;
}

export interface BridgeTokensTable {
  id: string;
  user_id: string;
  token_hash: string;
  label: string;
  terminal_info: string | null;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

export interface AuditEventsTable {
  id: string;
  actor_user_id: string | null;
  actor_role: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  metadata: string | null;
  created_at: string;
}

export interface FeatureFlagsTable {
  key: string;
  enabled: number;
  updated_by: string | null;
  updated_at: string;
}

export interface AppConfigTable {
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: string;
}

export interface AuthTokensTable {
  id: string;
  user_id: string;
  purpose: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface MfaRecoveryCodesTable {
  id: string;
  user_id: string;
  code_hash: string;
  used_at: string | null;
  created_at: string;
}

export interface SignalReviewsTable {
  id: string;
  signal_id: string;
  user_id: string;
  provider: string;
  model: string;
  prompt_version: string;
  verdict: string;
  summary: string;
  risks: string;
  data_used: string;
  trigger: string;
  created_at: string;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  licences: LicencesTable;
  licence_activations: LicenceActivationsTable;
  scans: ScansTable;
  signals: SignalsTable;
  strategy_versions: StrategyVersionsTable;
  notifications: NotificationsTable;
  push_subscriptions: PushSubscriptionsTable;
  user_settings: UserSettingsTable;
  conversations: ConversationsTable;
  conversation_messages: ConversationMessagesTable;
  execution_requests: ExecutionRequestsTable;
  positions: PositionsTable;
  bridge_tokens: BridgeTokensTable;
  audit_events: AuditEventsTable;
  feature_flags: FeatureFlagsTable;
  app_config: AppConfigTable;
  auth_tokens: AuthTokensTable;
  mfa_recovery_codes: MfaRecoveryCodesTable;
  signal_reviews: SignalReviewsTable;
}
