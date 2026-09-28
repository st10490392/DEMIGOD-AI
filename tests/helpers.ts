// Test harness. Everything here is TEST-ONLY: the fixture market-data provider,
// fake AI provider and test strategy are never registered in production code.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import type { Timeframe } from '../shared/domain';
import { TIMEFRAME_MINUTES } from '../shared/domain';
import type { AICompletion, AIProvider } from '../backend/ai/provider';
import { createApp } from '../backend/app';
import { loadConfig } from '../backend/config';
import { createContext, type AppContext, type ContextOverrides } from '../backend/context';
import { createDatabase } from '../backend/db/database';
import { AppError } from '../backend/errors';
import type { Candle, MarketDataProvider } from '../backend/market-data/types';
import { noTrade, type StrategyContext, type StrategyEngine, type StrategyResult } from '../backend/strategy/contract';
import { placeholderStrategy } from '../backend/strategy/placeholder';

export const TEST_PASSWORD = 'correct-horse-battery';

export class FixtureMarketDataProvider implements MarketDataProvider {
  readonly id = 'test-fixture';
  readonly configured = true;
  failWith: AppError | null = null;
  lagCandles = 0;
  price = 1.1;
  /** When set, returned instead of the generated series (test scenarios). */
  override: Candle[] | null = null;
  constructor(private readonly now: () => Date = () => new Date()) {}
  async fetchCandles(_s: string, tf: Timeframe, limit: number): Promise<Candle[]> {
    if (this.failWith) throw this.failWith;
    if (this.override) return this.override;
    const tfMs = TIMEFRAME_MINUTES[tf] * 60_000;
    const lastOpen = Math.floor(this.now().getTime() / tfMs) * tfMs - this.lagCandles * tfMs;
    const out: Candle[] = [];
    for (let i = limit - 1; i >= 0; i--) {
      const p = this.price + i * 0.0001;
      out.push({ time: new Date(lastOpen - i * tfMs).toISOString(), open: p, high: p + 0.0005, low: p - 0.0005, close: p, volume: 100 });
    }
    return out; // includes the still-forming bar, like a real provider
  }
  async fetchQuote() {
    if (this.failWith) throw this.failWith;
    return { price: this.price, time: this.now().toISOString() };
  }
}

export class FakeAIProvider implements AIProvider {
  readonly id = 'fake-ai';
  readonly model = 'fake-model-1';
  readonly configured = true;
  replies: string[] = [];
  lastSystem = '';
  lastMessages: { role: string; content: string }[] = [];
  async chat(req: { system: string; messages: { role: string; content: string }[] }): Promise<AICompletion> {
    this.lastSystem = req.system;
    this.lastMessages = req.messages;
    return { text: this.replies.shift() ?? 'ok', provider: this.id, model: this.model };
  }
  async analyzeImage(req: { system: string }): Promise<AICompletion> {
    this.lastSystem = req.system;
    return { text: this.replies.shift() ?? '{}', provider: this.id, model: this.model };
  }
}

/** TEST-ONLY strategy: emits a BUY on every evaluation when `mode` is 'buy'. Contains no real rules. */
export function makeTestStrategy(mode: { value: 'buy' | 'none' | 'throw' | 'invalid' }): StrategyEngine {
  return {
    id: 'test-strategy',
    version: 'TEST-1.0',
    name: 'Test strategy',
    description: 'test only',
    placeholder: false,
    supportedTimeframes: ['M15', 'H1'],
    minCandles: 20,
    higherTimeframes: [],
    evaluate(ctx: StrategyContext): StrategyResult {
      if (mode.value === 'throw') throw new Error('boom');
      if (mode.value === 'none') return noTrade(this, ctx, ['no setup']);
      const last = ctx.candles.at(-1)!;
      const entry = Number(last.close.toFixed(5));
      return {
        strategyId: this.id,
        strategyVersion: this.version,
        symbol: ctx.symbol,
        timeframe: ctx.timeframe,
        direction: 'BUY',
        entry,
        stopLoss: mode.value === 'invalid' ? entry + 0.001 : Number((entry - 0.001).toFixed(5)),
        takeProfits: [Number((entry + 0.002).toFixed(5))],
        riskReward: null,
        confidence: 70,
        setupReasons: ['test reason'],
        invalidationReason: 'close below stop',
        candleTime: last.time,
        detectedAt: ctx.now.toISOString(),
        status: 'CANDIDATE',
      };
    },
  };
}

export interface TestApp {
  ctx: AppContext;
  app: ReturnType<typeof createApp>;
  close(): Promise<void>;
}

export async function createTestApp(env: Record<string, string> = {}, overrides: ContextOverrides = {}): Promise<TestApp> {
  const pgUrl = process.env.TEST_DATABASE_URL;
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: pgUrl ?? 'sqlite::memory:', SESSION_SECRET: 'test-secret-'.padEnd(40, 'x'), LICENCE_KEY_PEPPER: 'test-pepper-'.padEnd(40, 'y'), ...env });
  let db = overrides.db;
  if (!db && pgUrl) {
    db = await createDatabase(pgUrl);
    await sql`drop schema public cascade`.execute(db);
    await sql`create schema public`.execute(db);
  }
  const ctx = await createContext(config, { strategies: [placeholderStrategy], ...overrides, db });
  const app = createApp(ctx);
  return { ctx, app, close: () => ctx.close() };
}

export type Agent = ReturnType<typeof request.agent>;

export function client(app: TestApp['app'], installationId: string = randomUUID()) {
  const agent = request.agent(app);
  const h = { 'X-DEMIGOD-Client': 'web', 'X-DEMIGOD-Installation': installationId };
  return {
    installationId,
    agent,
    get: (url: string) => agent.get(url).set(h),
    post: (url: string, body?: object) => agent.post(url).set(h).send(body ?? {}),
    put: (url: string, body?: object) => agent.put(url).set(h).send(body ?? {}),
    patch: (url: string, body?: object) => agent.patch(url).set(h).send(body ?? {}),
    delete: (url: string) => agent.delete(url).set(h),
  };
}
export type Client = ReturnType<typeof client>;

export async function registerAndLogin(t: TestApp, email = `user-${randomUUID().slice(0, 8)}@example.com`, installationId?: string) {
  const c = client(t.app, installationId);
  const reg = await c.post('/api/auth/register', { email, password: TEST_PASSWORD, displayName: 'Test User' });
  if (reg.status !== 201) throw new Error(`register failed ${reg.status} ${JSON.stringify(reg.body)}`);
  const login = await c.post('/api/auth/login', { email, password: TEST_PASSWORD });
  if (login.status !== 200) throw new Error(`login failed ${login.status}`);
  return { c, email, userId: reg.body.user.id as string };
}

export async function staffLogin(t: TestApp, role: 'ADMIN' | 'CODEPHANTOM_ADMIN') {
  const email = `${role.toLowerCase()}-${randomUUID().slice(0, 6)}@codephantom.test`;
  const u = await t.ctx.auth.createUser({ email, password: TEST_PASSWORD, displayName: role, role });
  const c = client(t.app);
  const login = await c.post('/api/auth/login', { email, password: TEST_PASSWORD });
  if (login.status !== 200) throw new Error('staff login failed');
  return { c, userId: u.id, email };
}

/** Registers a USER, issues a STANDARD licence to them and activates this installation. */
export async function licensedUser(t: TestApp, opts: { maxDevices?: number } = {}) {
  const u = await registerAndLogin(t);
  const { key } = await t.ctx.licensing.issue({ userId: null, role: 'TEST' }, { type: 'STANDARD', maxDevices: opts.maxDevices ?? 2, assignToUserId: u.userId });
  const act = await u.c.post('/api/licence/activate', { licenceKey: key });
  if (act.status !== 200) throw new Error(`activation failed ${act.status} ${JSON.stringify(act.body)}`);
  return { ...u, key };
}

export const nowIso = () => new Date().toISOString();
export const idem = () => `idem-${randomUUID()}`;
