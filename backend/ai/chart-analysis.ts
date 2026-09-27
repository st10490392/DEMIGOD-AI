import { validateTradeGeometry } from '../../shared/risk';
import { aiChartAnalysisSchema, type AiChartAnalysis } from '../../shared/schemas';
import { AppError } from '../errors';
import type { AIProvider, ImageInput } from './provider';

export const CHART_ANALYSIS_PROMPT_VERSION = 'chart-analysis-v1';

const SYSTEM = `You are the DEMIGOD AI chart-analysis module, produced by CodePhantom Technologies.
You analyse a single trading-chart screenshot supplied by the user.

Rules:
- Report only what is visible in the image. Never invent prices, instruments or timeframes.
- If the price axis is not legible, set priceScaleReadable=false and set entry, stopLoss and takeProfits to null/[].
- If the instrument or timeframe cannot be read from the chart, return null for it.
- If there is no clear, well-defined setup, return direction "NO_TRADE". NO_TRADE is a valid, respectable answer.
- For BUY: stopLoss < entry < every takeProfit. For SELL: stopLoss > entry > every takeProfit.
- confidence is your honest 0–100 estimate of setup clarity, not a win probability.
- This is educational analysis, not financial advice, and does not guarantee any outcome.

Respond with ONLY a single JSON object, no markdown fences, no commentary, matching exactly:
{
  "chartReadable": boolean,
  "priceScaleReadable": boolean,
  "instrument": string | null,
  "timeframe": string | null,
  "direction": "BUY" | "SELL" | "NO_TRADE",
  "entry": number | null,
  "stopLoss": number | null,
  "takeProfits": number[],
  "confidence": number,
  "reasoning": string[],
  "warnings": string[]
}`;

export interface ChartAnalysisOutcome {
  analysis: AiChartAnalysis;
  /** True only when the output passed schema AND trade-geometry validation AND the price scale was readable. */
  tradeable: boolean;
  validationIssues: string[];
  provider: string;
  model: string;
  promptVersion: string;
}

/** Extracts one JSON object from model text. Tolerates code fences; nothing else. */
export function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new AppError('AI_OUTPUT_INVALID', 'AI response did not contain a JSON object.');
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new AppError('AI_OUTPUT_INVALID', 'AI response was not valid JSON.');
  }
}

/**
 * Validates AI output. Schema failures throw AI_OUTPUT_INVALID (shown as ANALYSIS FAILED).
 * Schema-valid but incoherent trades are returned with tradeable=false and explicit issues —
 * never silently converted into a trade and never silently converted into NO TRADE.
 */
export function validateChartAnalysis(raw: unknown): { analysis: AiChartAnalysis; tradeable: boolean; issues: string[] } {
  const parsed = aiChartAnalysisSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      'AI_OUTPUT_INVALID',
      'AI output failed schema validation.',
      parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    );
  }
  const a = parsed.data;
  const issues: string[] = [];
  if (a.direction !== 'NO_TRADE') {
    if (!a.chartReadable) issues.push('AI marked the chart as unreadable but still proposed a trade.');
    if (!a.priceScaleReadable) issues.push('Price scale not readable — levels cannot be trusted.');
    issues.push(...validateTradeGeometry(a.direction, a.entry, a.stopLoss, a.takeProfits));
  }
  return { analysis: a, tradeable: a.direction !== 'NO_TRADE' && issues.length === 0, issues };
}

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export function parseImageDataUrl(dataUrl: string): ImageInput {
  const m = DATA_URL_RE.exec(dataUrl);
  if (!m) throw new AppError('VALIDATION_FAILED', 'Image must be a base64 PNG, JPEG, WEBP or GIF data URL.');
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes > MAX_IMAGE_BYTES) throw new AppError('VALIDATION_FAILED', 'Image is larger than 5 MB.');
  const buf = Buffer.from(m[2].slice(0, 16), 'base64');
  const magicOk =
    (m[1] === 'image/png' && buf[0] === 0x89 && buf[1] === 0x50) ||
    (m[1] === 'image/jpeg' && buf[0] === 0xff && buf[1] === 0xd8) ||
    (m[1] === 'image/webp' && buf.subarray(0, 4).toString('ascii') === 'RIFF') ||
    (m[1] === 'image/gif' && buf.subarray(0, 3).toString('ascii') === 'GIF');
  if (!magicOk) throw new AppError('VALIDATION_FAILED', 'Image content does not match its declared type.');
  return { mediaType: m[1] as ImageInput['mediaType'], base64: m[2] };
}

export class ChartAnalysisService {
  constructor(private readonly provider: AIProvider) {}

  async analyze(image: ImageInput, hints: { symbol?: string; timeframe?: string }): Promise<ChartAnalysisOutcome> {
    const hintText = [
      hints.symbol ? `The user says the instrument is ${hints.symbol}. Verify against the chart; if it contradicts, add a warning.` : '',
      hints.timeframe ? `The user says the timeframe is ${hints.timeframe}. Verify against the chart; if it contradicts, add a warning.` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const completion = await this.provider.analyzeImage({
      system: SYSTEM,
      prompt: `Analyse this chart and return the JSON object.${hintText ? `\n${hintText}` : ''}`,
      image,
    });
    const { analysis, tradeable, issues } = validateChartAnalysis(extractJsonObject(completion.text));
    return { analysis, tradeable, validationIssues: issues, provider: completion.provider, model: completion.model, promptVersion: CHART_ANALYSIS_PROMPT_VERSION };
  }
}
