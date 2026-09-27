import { describe, expect, it } from 'vitest';
import { assessRisk, riskReward, validateTradeGeometry } from '../shared/risk';

describe('risk engine', () => {
  it('computes stop distance, R:R per target and risk amount', () => {
    const r = assessRisk({ direction: 'BUY', entry: 1.1, stopLoss: 1.095, takeProfits: [1.11, 1.12], accountBalance: 10_000, riskPercent: 1 });
    expect(r.valid).toBe(true);
    expect(r.stopDistance).toBeCloseTo(0.005, 10);
    expect(r.targets.map((t) => t.riskReward)).toEqual([2, 4]);
    expect(r.primaryRiskReward).toBe(2);
    expect(r.riskAmount).toBe(100);
    expect(r.positionSizeLots).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/Position size not calculated/);
  });

  it('sizes positions only when instrument metadata permits', () => {
    const r = assessRisk({
      direction: 'SELL',
      entry: 1.1,
      stopLoss: 1.105,
      takeProfits: [1.09],
      accountBalance: 10_000,
      riskPercent: 1,
      instrument: { pointSize: 0.0001, valuePerPointPerLot: 10, lotStep: 0.01, minLot: 0.01, maxLot: 100 },
    });
    expect(r.stopDistancePoints).toBe(50);
    // $100 risk / (50 points * $10) = 0.2 lots
    expect(r.positionSizeLots).toBe(0.2);
  });

  it('rejects incoherent geometry for each direction', () => {
    expect(validateTradeGeometry('BUY', 1.1, 1.2, [1.3])).toContain('BUY stop loss must be below entry.');
    expect(validateTradeGeometry('BUY', 1.1, 1.0, [1.05])).toContain('BUY take-profit targets must be above entry.');
    expect(validateTradeGeometry('SELL', 1.1, 1.0, [1.0])).toContain('SELL stop loss must be above entry.');
    expect(validateTradeGeometry('SELL', null, 1.2, [])).toHaveLength(2);
    expect(validateTradeGeometry('NO_TRADE', null, null, [])).toEqual([]);
  });

  it('enforces maximum risk percent and warns on low R:R', () => {
    const r = assessRisk({ direction: 'BUY', entry: 100, stopLoss: 90, takeProfits: [105], accountBalance: 1000, riskPercent: 5 }, { maxRiskPercent: 2, minRiskReward: 1.5 });
    expect(r.valid).toBe(false);
    expect(r.errors.join(' ')).toMatch(/exceeds the maximum/);
    expect(r.warnings.join(' ')).toMatch(/below the preferred minimum/);
  });

  it('never profiles NO_TRADE', () => {
    expect(assessRisk({ direction: 'NO_TRADE', entry: null, stopLoss: null, takeProfits: [] }).valid).toBe(false);
    expect(riskReward(10, 10, 12)).toBe(0);
  });
});
