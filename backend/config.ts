// Server configuration, read once from environment variables and validated.
// Secrets are only ever read here and are never serialised to clients.
import { z } from 'zod';
import type { FeatureFlag } from '../shared/domain';

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const num = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : Number(v)))
    .pipe(z.number().finite());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: num(8787),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_APP_URL: z.string().default('http://localhost:5173'),
  CORS_ORIGINS: z.string().default(''),
  TRUST_PROXY: z.string().default('false'),
  SERVE_CLIENT: bool(false),
  CLIENT_DIST_DIR: z.string().default('dist/client'),

  DATABASE_URL: z.string().default('sqlite:./data/demigod.db'),

  SESSION_SECRET: z.string().default(''),
  LICENCE_KEY_PEPPER: z.string().default(''),
  SESSION_TTL_HOURS: num(24 * 14),
  COOKIE_SECURE: z.string().optional(),
  LOGIN_MAX_FAILURES: num(5),
  LOGIN_LOCKOUT_MINUTES: num(15),
  REQUIRE_STAFF_MFA: z.string().optional(),

  // Feature-flag ceilings. The database can only further restrict these.
  AI_ANALYSIS_ENABLED: bool(true),
  DEMI_ENABLED: bool(true),
  SCANNER_ENABLED: bool(true),
  PAPER_EXECUTION_ENABLED: bool(true),
  LIVE_EXECUTION_ENABLED: bool(false),
  AUTO_MODE_ENABLED: bool(false),
  PUSH_NOTIFICATIONS_ENABLED: bool(true),
  REGISTRATION_ENABLED: bool(true),
  EXECUTION_HALTED: bool(false),

  // Execution safety limits (server-enforced).
  MAX_RISK_PER_TRADE_PERCENT: num(2),
  MAX_OPEN_POSITIONS: num(5),
  SIGNAL_EXPIRY_CANDLES: num(3),
  MAX_SIGNAL_AGE_MINUTES: num(240),

  // AI provider.
  AI_PROVIDER: z.enum(['none', 'anthropic']).default('none'),
  ANTHROPIC_API_KEY: z.string().default(''),
  AI_MODEL: z.string().default('claude-opus-5'),
  AI_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  AI_REFUSAL_FALLBACK: bool(true),
  AI_TIMEOUT_MS: num(120_000),

  // Market data.
  MARKET_DATA_PROVIDER: z.enum(['none', 'twelvedata']).default('none'),
  TWELVEDATA_API_KEY: z.string().default(''),
  MARKET_DATA_SYMBOL_MAP: z.string().default(''),
  MARKET_DATA_STALE_CANDLES: num(3),

  // Hybrid analysis: automatically request an advisory AI review for each new strategy signal (costs AI usage).
  HYBRID_AI_REVIEW: bool(false),

  // Strategy.
  STRATEGY_ID: z.string().default('demigod-placeholder'),

  // Scanner scheduler (run on exactly one instance).
  SCANNER_SCHEDULER_ENABLED: bool(false),
  SCANNER_INTERVAL_SECONDS: num(300),

  // Web push (VAPID).
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:support@example.com'),

  // Email (verification, password reset, notifications).
  EMAIL_PROVIDER: z.enum(['none', 'smtp', 'log']).default('none'),
  EMAIL_FROM: z.string().default('DEMIGOD AI <no-reply@example.com>'),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: num(587),
  SMTP_SECURE: bool(false),
  SMTP_USER: z.string().default(''),
  SMTP_PASSWORD: z.string().default(''),
  REQUIRE_EMAIL_VERIFICATION: bool(false),

  // Shared rate-limit store for multi-instance deployments (optional).
  REDIS_URL: z.string().default(''),
  RATE_LIMIT_ENABLED: z.string().optional(),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

export interface AppConfig extends Env {
  isProduction: boolean;
  corsOrigins: string[];
  cookieSecure: boolean;
  /** Staff (ADMIN / CODEPHANTOM_ADMIN) must complete TOTP MFA to use admin APIs. Defaults to true in production. */
  requireStaffMfa: boolean;
  /** Defaults to on everywhere except the test environment. */
  rateLimitEnabled: boolean;
  trustProxy: boolean | number | string;
  flagCeilings: Record<FeatureFlag, boolean>;
  symbolMap: Record<string, string>;
}

const DEV_SECRET = 'dev-only-insecure-secret-change-me-0000000000';

export function loadConfig(source: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const env = parsed.data;
  const isProduction = env.NODE_ENV === 'production';

  for (const key of ['SESSION_SECRET', 'LICENCE_KEY_PEPPER'] as const) {
    if (!env[key]) {
      if (isProduction) throw new Error(`${key} must be set in production (32+ random characters).`);
      env[key] = DEV_SECRET;
    } else if (isProduction && env[key].length < 32) {
      throw new Error(`${key} must be at least 32 characters in production.`);
    }
  }
  if (env.EMAIL_PROVIDER === 'log' && isProduction) {
    throw new Error('EMAIL_PROVIDER=log writes emails (including reset links) to logs and is not allowed in production.');
  }
  if (env.EMAIL_PROVIDER === 'smtp' && !env.SMTP_HOST) throw new Error('EMAIL_PROVIDER=smtp requires SMTP_HOST.');
  if (env.REQUIRE_EMAIL_VERIFICATION && env.EMAIL_PROVIDER === 'none') {
    throw new Error('REQUIRE_EMAIL_VERIFICATION=true needs an EMAIL_PROVIDER.');
  }
  if (env.AI_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY && isProduction) {
    throw new Error('AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY.');
  }

  let symbolMap: Record<string, string> = {};
  if (env.MARKET_DATA_SYMBOL_MAP) {
    try {
      symbolMap = z.record(z.string(), z.string()).parse(JSON.parse(env.MARKET_DATA_SYMBOL_MAP));
    } catch {
      throw new Error('MARKET_DATA_SYMBOL_MAP must be a JSON object of {"DEMIGOD_SYMBOL":"PROVIDER_SYMBOL"}.');
    }
  }

  const trustProxy =
    env.TRUST_PROXY === 'true' ? true : env.TRUST_PROXY === 'false' ? false : /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY;

  return {
    ...env,
    isProduction,
    corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProduction,
    rateLimitEnabled: env.RATE_LIMIT_ENABLED ? ['1', 'true', 'yes', 'on'].includes(env.RATE_LIMIT_ENABLED.toLowerCase()) : env.NODE_ENV !== 'test',
    requireStaffMfa: env.REQUIRE_STAFF_MFA ? ['1', 'true', 'yes', 'on'].includes(env.REQUIRE_STAFF_MFA.toLowerCase()) : isProduction,
    trustProxy,
    symbolMap,
    flagCeilings: {
      AI_ANALYSIS_ENABLED: env.AI_ANALYSIS_ENABLED,
      DEMI_ENABLED: env.DEMI_ENABLED,
      SCANNER_ENABLED: env.SCANNER_ENABLED,
      PAPER_EXECUTION_ENABLED: env.PAPER_EXECUTION_ENABLED,
      LIVE_EXECUTION_ENABLED: env.LIVE_EXECUTION_ENABLED,
      AUTO_MODE_ENABLED: env.AUTO_MODE_ENABLED,
      PUSH_NOTIFICATIONS_ENABLED: env.PUSH_NOTIFICATIONS_ENABLED,
      REGISTRATION_ENABLED: env.REGISTRATION_ENABLED,
    },
  };
}
