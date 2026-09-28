import type { ErrorCode } from '../shared/errors';

const STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_LOCKED: 423,
  MFA_REQUIRED: 403,
  MFA_INVALID: 401,
  EMAIL_NOT_CONFIGURED: 503,
  EMAIL_NOT_VERIFIED: 403,
  TOKEN_INVALID: 400,
  FORBIDDEN: 403,
  CSRF_REJECTED: 403,
  REGISTRATION_DISABLED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INSTALLATION_REQUIRED: 400,
  LICENCE_REQUIRED: 402,
  LICENCE_INVALID: 403,
  LICENCE_EXPIRED: 403,
  LICENCE_REVOKED: 403,
  LICENCE_SUSPENDED: 403,
  LICENCE_ASSIGNED_TO_OTHER: 403,
  DEVICE_NOT_ACTIVATED: 403,
  DEVICE_LIMIT_REACHED: 409,
  ENTITLEMENT_MISSING: 403,
  FEATURE_DISABLED: 403,
  MARKET_DATA_NOT_CONFIGURED: 503,
  MARKET_DATA_UNAVAILABLE: 502,
  MARKET_DATA_STALE: 409,
  INSUFFICIENT_MARKET_DATA: 422,
  UNSUPPORTED_SYMBOL: 422,
  STRATEGY_FAILED: 500,
  ANALYSIS_FAILED: 422,
  AI_PROVIDER_UNAVAILABLE: 503,
  AI_PROVIDER_ERROR: 502,
  AI_OUTPUT_INVALID: 422,
  AI_REFUSED: 422,
  EXECUTION_HALTED: 423,
  LIVE_EXECUTION_DISABLED: 403,
  AUTO_MODE_DISABLED: 403,
  EXECUTION_REJECTED: 422,
  SIGNAL_NOT_EXECUTABLE: 422,
  SIGNAL_EXPIRED: 409,
  DUPLICATE_ORDER: 409,
  RISK_LIMIT_EXCEEDED: 422,
  POSITION_LIMIT_REACHED: 409,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code] ?? 400;
    this.details = details;
  }
}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;

/** Detects unique-constraint violations for both SQLite and PostgreSQL. */
export function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  return (
    err?.code === '23505' ||
    err?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    err?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    /UNIQUE constraint failed/i.test(err?.message ?? '')
  );
}
