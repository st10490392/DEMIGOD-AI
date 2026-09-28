// Zod schemas shared by client and server.
import { z } from 'zod';
import {
  ANALYSIS_MODES,
  DIRECTIONS,
  EXECUTION_COMMANDS,
  EXECUTION_VENUES,
  ORDER_TYPES,
  SIGNAL_OUTCOMES,
  TIMEFRAMES,
} from './domain';

export const symbolSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9._-]{2,20}$/, 'Symbol must be 2–20 characters (letters, digits, . _ -).');

export const timeframeSchema = z.enum(TIMEFRAMES);
export const directionSchema = z.enum(DIRECTIONS);
const price = z.number().finite().positive();

// ---------------------------------------------------------------- settings

export const userSettingsSchema = z.object({
  analysisMode: z.enum(ANALYSIS_MODES).default('ANALYSIS'),
  defaultSymbols: z.array(symbolSchema).max(20).default(['EURUSD', 'XAUUSD', 'NAS100']),
  defaultTimeframes: z.array(timeframeSchema).max(7).default(['M15', 'H1']),
  autoScan: z.boolean().default(false),
  risk: z
    .object({
      accountBalance: z.number().finite().positive().nullable().default(null),
      accountCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('USD'),
      riskPercent: z.number().finite().positive().max(10).default(1),
      minRiskReward: z.number().finite().min(0).max(20).default(1.5),
    })
    .default({ accountBalance: null, accountCurrency: 'USD', riskPercent: 1, minRiskReward: 1.5 }),
  notifications: z
    .object({
      inApp: z.boolean().default(true),
      push: z.boolean().default(false),
      email: z.boolean().default(false),
      signals: z.boolean().default(true),
      execution: z.boolean().default(true),
      system: z.boolean().default(true),
    })
    .default({ inApp: true, push: false, email: false, signals: true, execution: true, system: true }),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;
export const defaultUserSettings = (): UserSettings => userSettingsSchema.parse({});

// -------------------------------------------------------- AI chart analysis

/**
 * The exact JSON object the AI provider must return for chart analysis.
 * Anything that does not satisfy this schema is rejected as AI_OUTPUT_INVALID —
 * it is never downgraded into a NO TRADE result or treated as a trade.
 */
export const aiChartAnalysisSchema = z
  .object({
    chartReadable: z.boolean(),
    priceScaleReadable: z.boolean(),
    instrument: z.string().trim().max(30).nullable(),
    timeframe: z.string().trim().max(10).nullable(),
    direction: directionSchema,
    entry: price.nullable(),
    stopLoss: price.nullable(),
    takeProfits: z.array(price).max(5),
    confidence: z.number().min(0).max(100),
    reasoning: z.array(z.string().max(600)).max(12),
    warnings: z.array(z.string().max(600)).max(12),
  })
  .strict();
export type AiChartAnalysis = z.infer<typeof aiChartAnalysisSchema>;

// --------------------------------------------------------------- execution

export const executionRequestSchema = z
  .object({
    idempotencyKey: z.string().trim().min(8).max(100),
    command: z.enum(EXECUTION_COMMANDS),
    venue: z.enum(EXECUTION_VENUES).default('PAPER'),
    signalId: z.string().uuid().optional(),
    positionId: z.string().uuid().optional(),
    orderType: z.enum(ORDER_TYPES).default('MARKET'),
    requestedRiskPercent: z.number().finite().positive().max(100).optional(),
    stopLoss: price.optional(),
    takeProfit: price.optional(),
    exitPrice: price.optional(),
    requestedAt: z.string().datetime(),
  })
  .strict();
export type ExecutionRequestInput = z.infer<typeof executionRequestSchema>;

export const recordOutcomeSchema = z
  .object({
    outcome: z.enum(SIGNAL_OUTCOMES),
    resultR: z.number().finite().min(-100).max(100).nullable().optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

export const manualSignalSchema = z
  .object({
    symbol: symbolSchema,
    timeframe: timeframeSchema,
    direction: z.enum(['BUY', 'SELL']),
    entry: price,
    stopLoss: price,
    takeProfits: z.array(price).min(1).max(5),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();
