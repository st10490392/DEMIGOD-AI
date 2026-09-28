import type { Store } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { createClient } from 'redis';
import webpush from 'web-push';
import { AnthropicProvider } from './ai/anthropic';
import { ChartAnalysisService } from './ai/chart-analysis';
import { SignalReviewService } from './ai/signal-review';
import { NotConfiguredAIProvider, type AIProvider } from './ai/provider';
import { AccountService } from './auth/account';
import { AuditService } from './audit/service';
import { AuthService } from './auth/service';
import { BridgeService } from './bridge/service';
import type { AppConfig } from './config';
import { createDatabase, migrateToLatest, type DB } from './db/database';
import { createEmailSender, type EmailSender } from './email/service';
import { DemiContextBuilder, DemiService } from './demi/service';
import { Mt5BridgeAdapter, PaperExecutionAdapter } from './execution/adapters';
import { ExecutionService } from './execution/service';
import { FlagService } from './flags/service';
import { LicensingService } from './licensing/service';
import { createLogger, type Logger } from './logger';
import { NotConfiguredMarketDataProvider, TwelveDataProvider } from './market-data/providers';
import { InstrumentService } from './market-data/instruments';
import { MarketDataService } from './market-data/service';
import { MarketMonitor } from './monitor/service';
import type { MarketDataProvider } from './market-data/types';
import { EmailNotificationChannel, NotificationService, PushSubscriptionStore, WebPushChannel, type NotificationChannel } from './notifications/service';
import { ScannerScheduler } from './scanner/scheduler';
import { ScannerService } from './scanner/service';
import { SettingsService } from './settings/service';
import { SignalService } from './signals/service';
import type { StrategyEngine } from './strategy/contract';
import { ENGINES, StrategyRegistry } from './strategy/registry';

export interface AppContext {
  config: AppConfig;
  db: DB;
  logger: Logger;
  audit: AuditService;
  flags: FlagService;
  auth: AuthService;
  email: EmailSender;
  accounts: AccountService;
  licensing: LicensingService;
  marketData: MarketDataService;
  instruments: InstrumentService;
  strategies: StrategyRegistry;
  signals: SignalService;
  settings: SettingsService;
  notifications: NotificationService;
  pushStore: PushSubscriptionStore;
  pushChannel: WebPushChannel;
  ai: AIProvider;
  chartAnalysis: ChartAnalysisService;
  reviews: SignalReviewService;
  scanner: ScannerService;
  scheduler: ScannerScheduler;
  monitor: MarketMonitor;
  demi: DemiService;
  execution: ExecutionService;
  bridge: BridgeService;
  /** Shared rate-limit store factory (Redis) when REDIS_URL is set. */
  rateLimitStore?: (prefix: string) => Store;
  redisPing?: () => Promise<boolean>;
  close(): Promise<void>;
}

export interface ContextOverrides {
  db?: DB;
  logger?: Logger;
  marketDataProvider?: MarketDataProvider;
  aiProvider?: AIProvider;
  emailSender?: EmailSender;
  strategies?: StrategyEngine[];
  extraChannels?: NotificationChannel[];
  now?: () => Date;
}

export async function createContext(config: AppConfig, o: ContextOverrides = {}): Promise<AppContext> {
  const logger = o.logger ?? createLogger(config.LOG_LEVEL, config.NODE_ENV === 'test');
  const db = o.db ?? (await createDatabase(config.DATABASE_URL));
  await migrateToLatest(db);

  const audit = new AuditService(db, logger);
  const flags = new FlagService(db, config, audit);
  const auth = new AuthService(db, config, flags, audit);
  const email = o.emailSender ?? createEmailSender(config, logger);
  const accounts = new AccountService(db, config, email, audit, logger);
  const licensing = new LicensingService(db, config, audit);

  const provider =
    o.marketDataProvider ??
    (config.MARKET_DATA_PROVIDER === 'twelvedata' && config.TWELVEDATA_API_KEY ? new TwelveDataProvider(config.TWELVEDATA_API_KEY) : new NotConfiguredMarketDataProvider());
  const marketData = new MarketDataService(provider, { staleAfterCandles: config.MARKET_DATA_STALE_CANDLES, symbolOverrides: config.symbolMap, now: o.now });

  const instruments = new InstrumentService(marketData);
  const strategies = new StrategyRegistry(db, audit, o.strategies ?? ENGINES, config.STRATEGY_ID);
  await strategies.init();

  const signals = new SignalService(db, audit, { expiryCandles: config.SIGNAL_EXPIRY_CANDLES, now: o.now });
  const settings = new SettingsService(db, flags);

  const pushStore = new PushSubscriptionStore(db);
  const pushChannel = new WebPushChannel(pushStore, logger, webpush, { publicKey: config.VAPID_PUBLIC_KEY, privateKey: config.VAPID_PRIVATE_KEY, subject: config.VAPID_SUBJECT });
  const emailChannel = new EmailNotificationChannel(db, email, logger, config.PUBLIC_APP_URL);
  const notifications = new NotificationService(db, logger, [pushChannel, emailChannel, ...(o.extraChannels ?? [])]);

  const ai =
    o.aiProvider ??
    (config.AI_PROVIDER === 'anthropic' && config.ANTHROPIC_API_KEY
      ? new AnthropicProvider({ apiKey: config.ANTHROPIC_API_KEY, model: config.AI_MODEL, effort: config.AI_EFFORT, refusalFallback: config.AI_REFUSAL_FALLBACK, timeoutMs: config.AI_TIMEOUT_MS })
      : new NotConfiguredAIProvider());
  const chartAnalysis = new ChartAnalysisService(ai);
  const reviews = new SignalReviewService({ db, ai, flags, audit, signals, marketData });

  const scanner = new ScannerService({
    db,
    logger,
    audit,
    flags,
    marketData,
    instruments,
    strategies,
    signals,
    settings,
    notifications,
    chartAnalysis,
    ai,
    maxRiskPercent: config.MAX_RISK_PER_TRADE_PERCENT,
    now: o.now,
  });

  const execution = new ExecutionService({
    db,
    logger,
    audit,
    flags,
    signals,
    settings,
    notifications,
    instruments,
    adapters: { PAPER: new PaperExecutionAdapter(marketData), LIVE: new Mt5BridgeAdapter() },
    limits: {
      maxRiskPercent: config.MAX_RISK_PER_TRADE_PERCENT,
      maxOpenPositions: config.MAX_OPEN_POSITIONS,
      maxSignalAgeMinutes: config.MAX_SIGNAL_AGE_MINUTES,
      maxRequestSkewMinutes: 5,
    },
    now: o.now,
  });

  // AUTO mode hook: only fires when the user chose AUTO *and* the server flag allows it (checked again inside).
  scanner.onSignal = async (userId, signal, userSettings) => {
    // Hybrid mode (optional): attach an advisory AI review. It cannot alter the signal.
    if (config.HYBRID_AI_REVIEW && ai.configured && signal.source === 'STRATEGY') {
      await reviews.review(userId, signal.id, 'AUTO').catch((e) => logger.warn('hybrid.review_failed', { signalId: signal.id, error: (e as Error).message }));
    }
    if (userSettings.analysisMode !== 'AUTO') return;
    try {
      await execution.autoExecute(userId, signal);
    } catch (e) {
      logger.warn('auto.execution_rejected', { signalId: signal.id, error: (e as Error).message });
    }
  };

  const monitor = new MarketMonitor({ db, logger, marketData, signals, execution, notifications, now: o.now });
  const scheduler = new ScannerScheduler({ scanner, settings, licensing, signals, flags, marketData, monitor, logger, intervalSeconds: config.SCANNER_INTERVAL_SECONDS });
  const demi = new DemiService(db, ai, flags, new DemiContextBuilder(signals, strategies, marketData, db));
  const bridge = new BridgeService(db, audit);

  let redis: ReturnType<typeof createClient> | null = null;
  if (config.REDIS_URL) {
    // No offline queue: during a Redis outage commands fail fast and the limiter fails open.
    redis = createClient({ url: config.REDIS_URL, disableOfflineQueue: true });
    redis.on('error', (e: Error) => logger.warn('redis.error', { error: e.message }));
    await redis.connect();
  }
  const redisClient = redis;

  return {
    config,
    db,
    logger,
    audit,
    flags,
    auth,
    email,
    accounts,
    licensing,
    marketData,
    instruments,
    strategies,
    signals,
    settings,
    notifications,
    pushStore,
    pushChannel,
    ai,
    chartAnalysis,
    reviews,
    scanner,
    scheduler,
    monitor,
    demi,
    execution,
    bridge,
    rateLimitStore: redisClient ? (prefix: string) => new RedisStore({ prefix, sendCommand: (...args: string[]) => redisClient.sendCommand(args) }) : undefined,
    redisPing: redisClient ? async () => (await redisClient.ping().catch(() => '')) === 'PONG' : undefined,
    async close() {
      scheduler.stop();
      if (redisClient?.isOpen) await redisClient.quit();
      await db.destroy();
    },
  };
}
