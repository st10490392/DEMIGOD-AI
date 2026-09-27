import { z } from 'zod';
import { validateTradeGeometry } from '../../shared/risk';
import { directionSchema, timeframeSchema } from '../../shared/schemas';
import type { StrategyDescriptor, StrategyResult } from './contract';

const price = z.number().finite().positive();

export const strategyResultSchema = z.object({
  strategyId: z.string().min(1),
  strategyVersion: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  direction: directionSchema,
  entry: price.nullable(),
  stopLoss: price.nullable(),
  takeProfits: z.array(price).max(5),
  riskReward: z.number().finite().nonnegative().nullable(),
  confidence: z.number().min(0).max(100).nullable(),
  setupReasons: z.array(z.string().min(1).max(500)).max(20),
  invalidationReason: z.string().max(500).nullable(),
  candleTime: z.string().datetime().nullable(),
  detectedAt: z.string().datetime(),
  status: z.enum(['CANDIDATE', 'NO_SETUP']),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

export interface StrategyValidation {
  ok: boolean;
  issues: string[];
  result: StrategyResult | null;
}

/**
 * Validates a strategy's output before it can become a signal. A strategy
 * cannot bypass these checks: identity must match the registered engine,
 * trade geometry must be coherent, and a BUY/SELL must carry reasons.
 */
export function validateStrategyResult(engine: StrategyDescriptor, raw: unknown, expected: { symbol: string; timeframe: string }): StrategyValidation {
  const parsed = strategyResultSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join('.') || 'result'}: ${i.message}`), result: null };
  }
  const r = parsed.data as StrategyResult;
  const issues: string[] = [];
  if (r.strategyId !== engine.id || r.strategyVersion !== engine.version) issues.push('Result strategy id/version does not match the registered engine.');
  if (r.symbol !== expected.symbol || r.timeframe !== expected.timeframe) issues.push('Result symbol/timeframe does not match the scan request.');
  if (r.direction === 'NO_TRADE') {
    if (r.status !== 'NO_SETUP') issues.push('NO_TRADE results must have status NO_SETUP.');
  } else {
    if (r.status !== 'CANDIDATE') issues.push('BUY/SELL results must have status CANDIDATE.');
    if (engine.placeholder) issues.push('Placeholder strategies may not emit BUY/SELL candidates.');
    if (r.setupReasons.length === 0) issues.push('BUY/SELL candidates must include at least one setup reason.');
    issues.push(...validateTradeGeometry(r.direction, r.entry, r.stopLoss, r.takeProfits));
  }
  return { ok: issues.length === 0, issues, result: r };
}
