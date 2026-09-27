// DEMIGOD Risk Engine — pure, deterministic calculations.
// Independent from strategy detection. Used by the server (authoritative) and
// by the client for instant previews. Makes no profit claims.

import type { Direction } from './domain';

export interface InstrumentSpec {
  /** Smallest quoted price increment used to express stop distance in points (e.g. 0.0001 for EURUSD pips). */
  pointSize?: number;
  /** Account-currency value of a 1-point move for 1.0 lot. Required for position sizing. */
  valuePerPointPerLot?: number;
  minLot?: number;
  maxLot?: number;
  lotStep?: number;
}

export interface RiskInput {
  direction: Direction;
  entry: number | null;
  stopLoss: number | null;
  takeProfits: number[];
  accountBalance?: number | null;
  riskPercent?: number | null;
  instrument?: InstrumentSpec | null;
}

export interface RiskLimits {
  maxRiskPercent: number;
  minRiskReward: number;
}

export interface TargetRisk {
  price: number;
  distance: number;
  riskReward: number;
}

export interface RiskAssessment {
  valid: boolean;
  errors: string[];
  warnings: string[];
  stopDistance: number | null;
  stopDistancePoints: number | null;
  riskAmount: number | null;
  positionSizeLots: number | null;
  targets: TargetRisk[];
  primaryRiskReward: number | null;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Checks that entry / stop / targets are on the correct sides for the direction. */
export function validateTradeGeometry(
  direction: Direction,
  entry: number | null,
  stopLoss: number | null,
  takeProfits: number[],
): string[] {
  if (direction === 'NO_TRADE') return [];
  const errors: string[] = [];
  if (!finite(entry) || entry <= 0) errors.push('Entry price is required and must be positive.');
  if (!finite(stopLoss) || stopLoss <= 0) errors.push('Stop loss is required and must be positive.');
  if (takeProfits.length === 0) errors.push('At least one take-profit target is required.');
  if (takeProfits.some((tp) => !finite(tp) || tp <= 0)) errors.push('Take-profit targets must be positive numbers.');
  if (errors.length) return errors;
  const e = entry as number;
  const sl = stopLoss as number;
  if (direction === 'BUY') {
    if (sl >= e) errors.push('BUY stop loss must be below entry.');
    if (takeProfits.some((tp) => tp <= e)) errors.push('BUY take-profit targets must be above entry.');
  } else {
    if (sl <= e) errors.push('SELL stop loss must be above entry.');
    if (takeProfits.some((tp) => tp >= e)) errors.push('SELL take-profit targets must be below entry.');
  }
  return errors;
}

export function riskReward(entry: number, stopLoss: number, target: number): number {
  const risk = Math.abs(entry - stopLoss);
  if (risk === 0) return 0;
  return Math.abs(target - entry) / risk;
}

function roundDownToStep(value: number, step: number): number {
  const steps = Math.floor(value / step + 1e-9);
  return Number((steps * step).toFixed(8));
}

export function assessRisk(input: RiskInput, limits?: Partial<RiskLimits>): RiskAssessment {
  const result: RiskAssessment = {
    valid: false,
    errors: [],
    warnings: [],
    stopDistance: null,
    stopDistancePoints: null,
    riskAmount: null,
    positionSizeLots: null,
    targets: [],
    primaryRiskReward: null,
  };

  if (input.direction === 'NO_TRADE') {
    result.errors.push('NO_TRADE has no risk profile.');
    return result;
  }

  result.errors.push(...validateTradeGeometry(input.direction, input.entry, input.stopLoss, input.takeProfits));
  if (result.errors.length) return result;

  const entry = input.entry as number;
  const stop = input.stopLoss as number;
  result.stopDistance = Number(Math.abs(entry - stop).toFixed(10));
  result.targets = input.takeProfits.map((price) => ({
    price,
    distance: Number(Math.abs(price - entry).toFixed(10)),
    riskReward: Number(riskReward(entry, stop, price).toFixed(2)),
  }));
  result.primaryRiskReward = result.targets[0]?.riskReward ?? null;

  const spec = input.instrument ?? undefined;
  if (spec?.pointSize && spec.pointSize > 0) {
    result.stopDistancePoints = Number((result.stopDistance / spec.pointSize).toFixed(2));
  }

  const { accountBalance, riskPercent } = input;
  if (finite(riskPercent)) {
    if (riskPercent <= 0) result.errors.push('Risk percent must be greater than zero.');
    if (limits?.maxRiskPercent !== undefined && riskPercent > limits.maxRiskPercent) {
      result.errors.push(`Risk ${riskPercent}% exceeds the maximum allowed ${limits.maxRiskPercent}%.`);
    }
  }
  if (finite(accountBalance) && accountBalance <= 0) result.errors.push('Account balance must be greater than zero.');

  if (finite(accountBalance) && finite(riskPercent) && accountBalance > 0 && riskPercent > 0) {
    result.riskAmount = Number(((accountBalance * riskPercent) / 100).toFixed(2));
    if (spec?.valuePerPointPerLot && spec.valuePerPointPerLot > 0 && result.stopDistancePoints) {
      const rawLots = result.riskAmount / (result.stopDistancePoints * spec.valuePerPointPerLot);
      const step = spec.lotStep && spec.lotStep > 0 ? spec.lotStep : 0.01;
      let lots = roundDownToStep(rawLots, step);
      if (spec.maxLot && lots > spec.maxLot) {
        lots = spec.maxLot;
        result.warnings.push('Position size capped at the instrument maximum lot size.');
      }
      if (spec.minLot && lots < spec.minLot) {
        result.warnings.push('Calculated size is below the minimum lot; the trade would exceed the requested risk.');
        lots = 0;
      }
      result.positionSizeLots = lots;
    } else {
      result.warnings.push('Position size not calculated: instrument point size and value per point are required.');
    }
  }

  if (limits?.minRiskReward !== undefined && result.primaryRiskReward !== null) {
    if (result.primaryRiskReward < limits.minRiskReward) {
      result.warnings.push(
        `Primary R:R 1:${result.primaryRiskReward} is below the preferred minimum 1:${limits.minRiskReward}.`,
      );
    }
  }

  result.valid = result.errors.length === 0;
  return result;
}
