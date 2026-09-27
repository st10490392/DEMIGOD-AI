// Domain constants shared by the DEMIGOD client and server.
// The server is always authoritative; the client uses these for display only.

export const PRODUCT_NAME = 'DEMIGOD AI';
export const PRODUCER_NAME = 'CodePhantom Technologies';
export const PRODUCER_ATTRIBUTION = 'Produced & Licensed by CodePhantom Technologies';
export const APP_VERSION = '2.0.0';

export const DIRECTIONS = ['BUY', 'SELL', 'NO_TRADE'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export type TradeSide = Exclude<Direction, 'NO_TRADE'>;

export const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const TIMEFRAME_MINUTES: Record<Timeframe, number> = {
  M1: 1,
  M5: 5,
  M15: 15,
  M30: 30,
  H1: 60,
  H4: 240,
  D1: 1440,
};

export const SIGNAL_STATUSES = [
  'DETECTED',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'ACTIVE',
  'COMPLETED',
  'INVALIDATED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type SignalStatus = (typeof SIGNAL_STATUSES)[number];

/** Where a signal came from. Only STRATEGY (and future HYBRID) signals may ever be executed live. */
export const SIGNAL_SOURCES = ['STRATEGY', 'AI_CHART', 'MANUAL', 'HYBRID'] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];

export const SIGNAL_OUTCOMES = ['WIN', 'LOSS', 'BREAKEVEN', 'NOT_TAKEN'] as const;
export type SignalOutcome = (typeof SIGNAL_OUTCOMES)[number];

export const ANALYSIS_MODES = ['ANALYSIS', 'CONFIRM', 'AUTO'] as const;
export type AnalysisMode = (typeof ANALYSIS_MODES)[number];

export const ROLES = ['USER', 'ADMIN', 'CODEPHANTOM_ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const LICENCE_TYPES = ['TRIAL', 'STANDARD', 'PROFESSIONAL', 'FOUNDER'] as const;
export type LicenceType = (typeof LICENCE_TYPES)[number];

export const LICENCE_PLANS = ['SUBSCRIPTION', 'LIFETIME'] as const;
export type LicencePlan = (typeof LICENCE_PLANS)[number];

export const LICENCE_STATUSES = ['ACTIVE', 'SUSPENDED', 'REVOKED'] as const;
export type LicenceStatus = (typeof LICENCE_STATUSES)[number];

/** Features a licence can entitle. Live execution is deliberately not an entitlement yet. */
export const ENTITLEMENTS = ['scanner', 'ai_chart', 'demi', 'paper_execution', 'notifications'] as const;
export type Entitlement = (typeof ENTITLEMENTS)[number];

export const EXECUTION_COMMANDS = [
  'OPEN_TRADE',
  'CLOSE_TRADE',
  'MODIFY_STOP',
  'MODIFY_TARGET',
  'CANCEL_PENDING',
] as const;
export type ExecutionCommand = (typeof EXECUTION_COMMANDS)[number];

export const EXECUTION_VENUES = ['PAPER', 'LIVE'] as const;
export type ExecutionVenue = (typeof EXECUTION_VENUES)[number];

export const ORDER_TYPES = ['MARKET', 'LIMIT', 'STOP'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const FEATURE_FLAGS = [
  'AI_ANALYSIS_ENABLED',
  'DEMI_ENABLED',
  'SCANNER_ENABLED',
  'PAPER_EXECUTION_ENABLED',
  'LIVE_EXECUTION_ENABLED',
  'AUTO_MODE_ENABLED',
  'PUSH_NOTIFICATIONS_ENABLED',
  'REGISTRATION_ENABLED',
] as const;
export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

export function isTradeSide(d: Direction): d is TradeSide {
  return d === 'BUY' || d === 'SELL';
}
