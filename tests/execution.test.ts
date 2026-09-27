import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, FixtureMarketDataProvider, idem, licensedUser, makeTestStrategy, nowIso, staffLogin, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

async function setup(env: Record<string, string> = {}, withMarketData = false) {
  t = await createTestApp(env, withMarketData ? { marketDataProvider: new FixtureMarketDataProvider() } : {});
  const u = await licensedUser(t);
  await u.c.put('/api/settings', { risk: { accountBalance: 5000, riskPercent: 1 } });
  const s = await u.c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'H1', direction: 'BUY', entry: 1.1, stopLoss: 1.095, takeProfits: [1.11] });
  expect(s.status).toBe(201);
  return { u, signalId: s.body.id as string };
}

const open = (signalId: string, extra: object = {}) => ({ idempotencyKey: idem(), command: 'OPEN_TRADE', venue: 'PAPER', signalId, requestedAt: nowIso(), ...extra });

describe('paper execution', () => {
  it('signal → approval → execution request → simulated position → close → recorded outcome', async () => {
    const { u, signalId } = await setup();
    const res = await u.c.post('/api/execution', open(signalId));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ACCEPTED');
    const pos = res.body.position;
    expect(pos.venue).toBe('PAPER');
    expect(pos.fillSource).toBe('SIGNAL_ENTRY_SIMULATED'); // honest: no market data configured
    expect(pos.fillPrice).toBe(1.1);
    expect(pos.riskAmount).toBe(50);
    expect((await u.c.get(`/api/signals/${signalId}`)).body.status).toBe('ACTIVE');

    // Closing without market data requires a user-entered exit price
    const noPrice = await u.c.post('/api/execution', { idempotencyKey: idem(), command: 'CLOSE_TRADE', venue: 'PAPER', positionId: pos.id, requestedAt: nowIso() });
    expect(noPrice.body.error.code).toBe('MARKET_DATA_NOT_CONFIGURED');
    const close = await u.c.post('/api/execution', { idempotencyKey: idem(), command: 'CLOSE_TRADE', venue: 'PAPER', positionId: pos.id, exitPrice: 1.11, requestedAt: nowIso() });
    expect(close.body.position.status).toBe('CLOSED');
    expect(close.body.position.realizedR).toBe(2);
    expect(close.body.position.exitSource).toBe('USER_ENTERED');
    const sig = (await u.c.get(`/api/signals/${signalId}`)).body;
    expect(sig.status).toBe('COMPLETED');
    expect(sig.outcome).toBe('WIN');
    expect(sig.outcomeSource).toBe('PAPER_POSITION');
    expect((await u.c.get('/api/signals/stats')).body.paper).toMatchObject({ closed: 1, wins: 1, totalR: 2 });
  });

  it('uses live quotes for fills when market data is configured', async () => {
    const { u, signalId } = await setup({}, true);
    const res = await u.c.post('/api/execution', open(signalId));
    expect(res.body.position.fillSource).toBe('MARKET_QUOTE');
  });

  it('is idempotent: replaying the same request returns the same result without a second order', async () => {
    const { u, signalId } = await setup();
    const body = open(signalId);
    const a = await u.c.post('/api/execution', body);
    const b = await u.c.post('/api/execution', body);
    expect(b.status).toBe(200);
    expect(b.body.idempotentReplay).toBe(true);
    expect(b.body.requestId).toBe(a.body.requestId);
    expect(b.body.position.id).toBe(a.body.position.id);
    expect((await u.c.get('/api/positions')).body.items).toHaveLength(1);
    // Reusing a key for a different payload is refused
    const c = await u.c.post('/api/execution', { ...body, requestedRiskPercent: 0.5 });
    expect(c.body.error.code).toBe('CONFLICT');
  });

  it('prevents duplicate orders for the same signal with a new idempotency key', async () => {
    const { u, signalId } = await setup();
    expect((await u.c.post('/api/execution', open(signalId))).status).toBe(200);
    const dup = await u.c.post('/api/execution', open(signalId));
    expect(dup.body.error.code).toMatch(/DUPLICATE_ORDER|SIGNAL_NOT_EXECUTABLE/);
  });

  it('enforces max risk and max open positions server-side', async () => {
    const { u, signalId } = await setup({ MAX_OPEN_POSITIONS: '1', MAX_RISK_PER_TRADE_PERCENT: '2' });
    const risky = await u.c.post('/api/execution', open(signalId, { requestedRiskPercent: 5 }));
    expect(risky.body.error.code).toBe('RISK_LIMIT_EXCEEDED');
    expect((await u.c.post('/api/execution', open(signalId))).status).toBe(200);
    const s2 = await u.c.post('/api/signals/manual', { symbol: 'GBPUSD', timeframe: 'H1', direction: 'SELL', entry: 1.3, stopLoss: 1.31, takeProfits: [1.28] });
    expect((await u.c.post('/api/execution', open(s2.body.id))).body.error.code).toBe('POSITION_LIMIT_REACHED');
  });

  it('rejects stale signals and stale requests', async () => {
    const { u, signalId } = await setup();
    const oldReq = await u.c.post('/api/execution', open(signalId, { requestedAt: new Date(Date.now() - 3_600_000).toISOString() }));
    expect(oldReq.body.error.code).toBe('EXECUTION_REJECTED');
    await t.ctx.db.updateTable('signals').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).where('id', '=', signalId).execute();
    expect((await u.c.post('/api/execution', open(signalId))).body.error.code).toBe('SIGNAL_EXPIRED');
  });

  it('refuses rejected and NO_TRADE signals', async () => {
    const { u, signalId } = await setup();
    await u.c.post(`/api/signals/${signalId}/reject`, { reason: 'not my setup' });
    expect((await u.c.post('/api/execution', open(signalId))).body.error.code).toBe('SIGNAL_NOT_EXECUTABLE');
  });

  it("cannot execute another user's signal", async () => {
    const { signalId } = await setup();
    const other = await licensedUser(t);
    expect((await other.c.post('/api/execution', open(signalId))).status).toBe(404);
  });

  it('requires the paper_execution entitlement', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const lic = (await u.c.get('/api/licence/status')).body.licence;
    await t.ctx.licensing.update({ userId: null, role: 'TEST' }, lic.id, { entitlements: ['scanner'] });
    expect((await u.c.post('/api/execution', open('00000000-0000-4000-8000-000000000000'))).body.error.code).toBe('ENTITLEMENT_MISSING');
  });
});

describe('execution safety controls', () => {
  it('LIVE execution is disabled by default and cannot be enabled from the UI or admin console', async () => {
    const { u, signalId } = await setup();
    const live = await u.c.post('/api/execution', open(signalId, { venue: 'LIVE' }));
    expect(live.status).toBe(403);
    expect(live.body.error.code).toBe('LIVE_EXECUTION_DISABLED');

    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    const flip = await cp.c.put('/api/admin/flags/LIVE_EXECUTION_ENABLED', { enabled: true });
    expect(flip.status).toBe(403);
    expect(await t.ctx.flags.isEnabled('LIVE_EXECUTION_ENABLED')).toBe(false);
    const flipAuto = await cp.c.put('/api/admin/flags/AUTO_MODE_ENABLED', { enabled: true });
    expect(flipAuto.status).toBe(403);
    // Clients cannot select AUTO mode either
    expect((await u.c.put('/api/settings', { analysisMode: 'AUTO' })).body.error.code).toBe('AUTO_MODE_DISABLED');
  });

  it('even with both flag layers on, the live adapter refuses (no reviewed bridge)', async () => {
    const { u } = await setup({ LIVE_EXECUTION_ENABLED: 'true' });
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    await cp.c.put('/api/admin/flags/LIVE_EXECUTION_ENABLED', { enabled: true });
    // LIVE requires a STRATEGY signal; manual signals are never live-eligible
    const s = await u.c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'M15', direction: 'BUY', entry: 1.2, stopLoss: 1.19, takeProfits: [1.22] });
    expect((await u.c.post('/api/execution', open(s.body.id, { venue: 'LIVE' }))).body.error.code).toBe('SIGNAL_NOT_EXECUTABLE');
    await t.ctx.db.updateTable('signals').set({ source: 'STRATEGY' }).where('id', '=', s.body.id).execute();
    expect((await u.c.post('/api/execution', open(s.body.id, { venue: 'LIVE' }))).body.error.code).toBe('LIVE_EXECUTION_DISABLED');
  });

  it('the global kill switch halts all execution and is audited', async () => {
    const { u, signalId } = await setup();
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    expect((await cp.c.post('/api/admin/execution/kill-switch', { halted: true, reason: 'broker incident' })).status).toBe(200);
    const res = await u.c.post('/api/execution', open(signalId));
    expect(res.status).toBe(423);
    expect(res.body.error.code).toBe('EXECUTION_HALTED');
    await cp.c.post('/api/admin/execution/kill-switch', { halted: false, reason: 'resolved' });
    expect((await u.c.post('/api/execution', open(signalId))).status).toBe(200);
    const actions = (await cp.c.get('/api/admin/audit')).body.items.map((a: { action: string }) => a.action);
    expect(actions).toContain('execution.kill_switch_engaged');
    expect(actions).toContain('execution.kill_switch_released');
    expect(actions).toContain('execution.rejected');
    expect(actions).toContain('execution.accepted');
  });

  it('EXECUTION_HALTED in the environment cannot be released from the console', async () => {
    const { u, signalId } = await setup({ EXECUTION_HALTED: 'true' });
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    await cp.c.post('/api/admin/execution/kill-switch', { halted: false, reason: 'try release' });
    expect((await u.c.post('/api/execution', open(signalId))).body.error.code).toBe('EXECUTION_HALTED');
  });

  it('PAPER_EXECUTION_ENABLED=false blocks paper trading', async () => {
    const { u, signalId } = await setup({ PAPER_EXECUTION_ENABLED: 'false' });
    expect((await u.c.post('/api/execution', open(signalId))).body.error.code).toBe('FEATURE_DISABLED');
  });

  it('AUTO execution path does nothing while AUTO_MODE_ENABLED is off', async () => {
    t = await createTestApp({ STRATEGY_ID: 'test-strategy' }, { marketDataProvider: new FixtureMarketDataProvider(), strategies: [makeTestStrategy({ value: 'buy' })] });
    const u = await licensedUser(t);
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    const row = await t.ctx.db.selectFrom('signals').selectAll().where('id', '=', res.body.signal.id).executeTakeFirstOrThrow();
    expect(await t.ctx.execution.autoExecute(u.userId, row)).toBeNull();
    expect((await u.c.get('/api/positions')).body.items).toHaveLength(0);
  });
});
