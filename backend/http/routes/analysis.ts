import express, { Router } from 'express';
import { z } from 'zod';
import { assessRisk } from '../../../shared/risk';
import { executionRequestSchema, manualSignalSchema, recordOutcomeSchema, symbolSchema, timeframeSchema } from '../../../shared/schemas';
import { parseImageDataUrl } from '../../ai/chart-analysis';
import type { AppContext } from '../../context';
import { actorOf, parse, requireAuth, requireEntitlement } from '../middleware';
import { limiter } from '../rate-limit';

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().datetime().optional(),
});

export function analysisRoutes(ctx: AppContext) {
  const r = Router();
  r.use(requireAuth);
  const scanLimit = limiter(ctx, { name: 'scan', windowMinutes: 1, limit: 30, perUser: true });
  const aiLimit = limiter(ctx, { name: 'ai', windowMinutes: 1, limit: 10, perUser: true });

  // ---------------------------------------------------------------- market data
  r.get('/market/symbols', (_req, res) => {
    res.json({ configured: ctx.marketData.configured, provider: ctx.marketData.provider.id, symbols: ctx.marketData.listSymbols().map(({ symbol, description, assetClass }) => ({ symbol, description, assetClass })) });
  });

  r.get('/market/candles', requireEntitlement(ctx, 'scanner'), scanLimit, async (req, res) => {
    const q = parse(z.object({ symbol: symbolSchema, timeframe: timeframeSchema, limit: z.coerce.number().int().min(10).max(1000).default(200) }), req.query);
    res.json(await ctx.marketData.getCandles(q.symbol, q.timeframe, q.limit));
  });

  // ---------------------------------------------------------------- scanners
  r.post('/scanner/scan', requireEntitlement(ctx, 'scanner'), scanLimit, async (req, res) => {
    const body = parse(z.object({ symbol: symbolSchema, timeframe: timeframeSchema }).strict(), req.body);
    res.json(await ctx.scanner.scan(req.user!.id, body.symbol, body.timeframe, 'USER'));
  });

  r.post('/scanner/chart', express.json({ limit: '7mb' }), requireEntitlement(ctx, 'ai_chart'), aiLimit, async (req, res) => {
    const body = parse(
      z
        .object({
          image: z.string().max(7_500_000),
          symbol: symbolSchema.optional(),
          timeframe: timeframeSchema.optional(),
          saveAsSignal: z.boolean().default(false),
        })
        .strict(),
      req.body,
    );
    const image = parseImageDataUrl(body.image);
    res.json(await ctx.scanner.scanChart(req.user!.id, image, { symbol: body.symbol, timeframe: body.timeframe, saveAsSignal: body.saveAsSignal }));
  });

  r.get('/scans', async (req, res) => {
    const q = parse(listQuery.extend({ kind: z.enum(['STRATEGY', 'AI_CHART']).optional(), outcome: z.enum(['SIGNAL', 'NO_TRADE', 'FAILED', 'NOT_TRADEABLE']).optional() }), req.query);
    res.json({ items: await ctx.scanner.listScans(req.user!.id, q) });
  });

  r.get('/scans/:id', async (req, res) => {
    res.json(await ctx.scanner.getScan(req.user!.id, String(req.params.id)));
  });

  // ---------------------------------------------------------------- risk
  r.post('/risk/assess', async (req, res) => {
    const body = parse(
      z
        .object({
          direction: z.enum(['BUY', 'SELL']),
          entry: z.number().finite(),
          stopLoss: z.number().finite(),
          takeProfits: z.array(z.number().finite()).max(5),
          symbol: symbolSchema.optional(),
          accountBalance: z.number().finite().nullable().optional(),
          riskPercent: z.number().finite().nullable().optional(),
          instrument: z
            .object({ pointSize: z.number().positive().optional(), valuePerPointPerLot: z.number().positive().optional(), minLot: z.number().positive().optional(), maxLot: z.number().positive().optional(), lotStep: z.number().positive().optional() })
            .nullable()
            .optional(),
        })
        .strict(),
      req.body,
    );
    const settings = await ctx.settings.get(req.user!.id);
    const resolved = body.symbol && !body.instrument ? await ctx.instruments.resolve(body.symbol, settings.risk.accountCurrency) : null;
    const { symbol: _symbol, ...input } = body;
    res.json({ ...assessRisk({ ...input, instrument: body.instrument ?? resolved?.spec }, { maxRiskPercent: ctx.config.MAX_RISK_PER_TRADE_PERCENT, minRiskReward: settings.risk.minRiskReward }), instrument: resolved });
  });

  r.get('/risk/instrument', async (req, res) => {
    const q = parse(z.object({ symbol: symbolSchema, currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional() }), req.query);
    const settings = await ctx.settings.get(req.user!.id);
    res.json(await ctx.instruments.resolve(q.symbol, q.currency ?? settings.risk.accountCurrency));
  });

  // ---------------------------------------------------------------- signals
  r.get('/signals', async (req, res) => {
    const q = parse(
      listQuery.extend({ status: z.string().max(20).optional(), symbol: symbolSchema.optional(), source: z.enum(['STRATEGY', 'AI_CHART', 'MANUAL', 'HYBRID']).optional() }),
      req.query,
    );
    const rows = await ctx.signals.list(req.user!.id, q);
    res.json({ items: rows.map((s) => ctx.signals.toDTO(s)) });
  });

  r.get('/signals/stats', async (req, res) => {
    res.json({ signals: await ctx.signals.stats(req.user!.id), paper: await ctx.execution.paperStats(req.user!.id) });
  });

  r.post('/signals/manual', async (req, res) => {
    const body = parse(manualSignalSchema, req.body);
    const settings = await ctx.settings.get(req.user!.id);
    const instrument = await ctx.instruments.resolve(body.symbol, settings.risk.accountCurrency);
    const risk = assessRisk(
      { ...body, accountBalance: settings.risk.accountBalance, riskPercent: settings.risk.riskPercent, instrument: instrument.spec },
      { maxRiskPercent: ctx.config.MAX_RISK_PER_TRADE_PERCENT, minRiskReward: settings.risk.minRiskReward },
    );
    if (!risk.valid && risk.stopDistance === null) return res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'Invalid trade geometry.', details: risk.errors } });
    const s = await ctx.signals.create({
      userId: req.user!.id,
      source: 'MANUAL',
      analysisMode: settings.analysisMode,
      symbol: body.symbol,
      timeframe: body.timeframe,
      direction: body.direction,
      entry: body.entry,
      stopLoss: body.stopLoss,
      takeProfits: body.takeProfits,
      riskReward: risk.primaryRiskReward,
      confidence: null,
      setupReasons: body.note ? [body.note] : ['Manual setup entered by the user.'],
      warnings: [...risk.warnings, 'Manual setup — not produced by the DEMIGOD strategy.'],
      risk,
    });
    await ctx.signals.forceStatus(s!.id, 'PENDING_REVIEW');
    await ctx.audit.record(actorOf(req), { action: 'signal.manual_created', targetType: 'signal', targetId: s!.id });
    res.status(201).json(ctx.signals.toDTO({ ...s!, status: 'PENDING_REVIEW' }));
  });

  r.get('/signals/:id', async (req, res) => {
    res.json(ctx.signals.toDTO(await ctx.signals.get(req.user!.id, String(req.params.id))));
  });

  for (const [action, status] of [
    ['approve', 'APPROVED'],
    ['reject', 'REJECTED'],
    ['cancel', 'CANCELLED'],
  ] as const) {
    r.post(`/signals/:id/${action}`, async (req, res) => {
      const body = parse(z.object({ reason: z.string().trim().max(500).optional() }).strict(), req.body ?? {});
      const row = await ctx.signals.transition(actorOf(req), String(req.params.id), status, body.reason);
      res.json(ctx.signals.toDTO(row));
    });
  }

  r.get('/signals/:id/reviews', async (req, res) => {
    res.json({ items: await ctx.reviews.list(req.user!.id, String(req.params.id)) });
  });

  r.post('/signals/:id/reviews', requireEntitlement(ctx, 'ai_chart'), aiLimit, async (req, res) => {
    res.status(201).json(await ctx.reviews.review(req.user!.id, String(req.params.id), 'USER'));
  });

  r.post('/signals/:id/outcome', async (req, res) => {
    const body = parse(recordOutcomeSchema, req.body);
    res.json(ctx.signals.toDTO(await ctx.signals.recordOutcome(actorOf(req), String(req.params.id), body)));
  });

  // ---------------------------------------------------------------- execution
  r.post('/execution', requireEntitlement(ctx, 'paper_execution'), limiter(ctx, { name: 'execution', windowMinutes: 1, limit: 30, perUser: true }), async (req, res) => {
    const body = parse(executionRequestSchema, req.body);
    res.json(await ctx.execution.execute(actorOf(req), body, 'USER'));
  });

  r.get('/positions', async (req, res) => {
    const q = parse(z.object({ status: z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), req.query);
    res.json({ items: await ctx.execution.listPositions(req.user!.id, q) });
  });

  r.get('/execution/requests', async (req, res) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    res.json({ items: await ctx.execution.listRequests(req.user!.id, q.limit) });
  });

  return r;
}
