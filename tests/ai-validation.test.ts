import { describe, expect, it } from 'vitest';
import { extractJsonObject, parseImageDataUrl, validateChartAnalysis } from '../backend/ai/chart-analysis';
import { AppError } from '../backend/errors';
import { failureKindFor } from '../shared/errors';

const valid = {
  chartReadable: true,
  priceScaleReadable: true,
  instrument: 'EURUSD',
  timeframe: 'H1',
  direction: 'BUY',
  entry: 1.1,
  stopLoss: 1.095,
  takeProfits: [1.11],
  confidence: 62,
  reasoning: ['Higher low formed at support'],
  warnings: [],
};

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('AI output validation', () => {
  it('accepts a coherent structured response', () => {
    const r = validateChartAnalysis(extractJsonObject(JSON.stringify(valid)));
    expect(r.tradeable).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it('extracts JSON from fenced output', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('throws AI_OUTPUT_INVALID for non-JSON, never NO_TRADE', () => {
    expect(() => extractJsonObject('I think it is a buy')).toThrowError(AppError);
    try {
      extractJsonObject('{not json}');
    } catch (e) {
      expect((e as AppError).code).toBe('AI_OUTPUT_INVALID');
      expect(failureKindFor((e as AppError).code)).toBe('ANALYSIS_FAILED');
    }
  });

  it('throws on schema violations (missing fields, extra fields, bad enums)', () => {
    for (const bad of [{ ...valid, direction: 'LONG' }, { ...valid, extra: 1 }, { direction: 'BUY' }, { ...valid, confidence: 150 }, { ...valid, entry: -1 }]) {
      expect(() => validateChartAnalysis(bad)).toThrowError(/schema validation/);
    }
  });

  it('marks incoherent trades as NOT tradeable with explicit issues', () => {
    const r = validateChartAnalysis({ ...valid, stopLoss: 1.2 });
    expect(r.tradeable).toBe(false);
    expect(r.issues.join(' ')).toMatch(/stop loss must be below entry/);
  });

  it('refuses levels when the price scale is not readable', () => {
    const r = validateChartAnalysis({ ...valid, priceScaleReadable: false });
    expect(r.tradeable).toBe(false);
    expect(r.issues.join(' ')).toMatch(/Price scale not readable/);
  });

  it('treats NO_TRADE as valid but not tradeable', () => {
    const r = validateChartAnalysis({ ...valid, direction: 'NO_TRADE', entry: null, stopLoss: null, takeProfits: [] });
    expect(r.tradeable).toBe(false);
    expect(r.issues).toEqual([]);
  });

  it('validates image data URLs by declared type and magic bytes', () => {
    expect(parseImageDataUrl(PNG_1PX).mediaType).toBe('image/png');
    expect(() => parseImageDataUrl('data:image/jpeg;base64,' + PNG_1PX.split(',')[1])).toThrow(/does not match/);
    expect(() => parseImageDataUrl('data:text/html;base64,PGh0bWw+')).toThrow(/data URL/);
  });
});
