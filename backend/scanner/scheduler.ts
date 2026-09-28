import type { Timeframe } from '../../shared/domain';
import type { FlagService } from '../flags/service';
import type { LicensingService } from '../licensing/service';
import type { Logger } from '../logger';
import type { MarketDataService } from '../market-data/service';
import type { MarketMonitor, MonitorResult } from '../monitor/service';
import type { SettingsService } from '../settings/service';
import type { SignalService } from '../signals/service';
import type { ScannerService } from './service';

/**
 * Background scanner. Runs server-side so signals and notifications are produced
 * without the client being open. Enable on exactly ONE instance
 * (SCANNER_SCHEDULER_ENABLED=true) to avoid duplicate work.
 */
export class ScannerScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  lastRunAt: string | null = null;
  lastError: string | null = null;

  constructor(
    private readonly deps: {
      scanner: ScannerService;
      settings: SettingsService;
      licensing: LicensingService;
      signals: SignalService;
      flags: FlagService;
      marketData: MarketDataService;
      monitor: MarketMonitor;
      logger: Logger;
      intervalSeconds: number;
    },
  ) {}

  get active() {
    return this.timer !== null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), Math.max(60, this.deps.intervalSeconds) * 1000);
    this.timer.unref();
    this.deps.logger.info('scanner.scheduler_started', { intervalSeconds: this.deps.intervalSeconds });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass. Exposed for tests and for an admin "run now". */
  async tick(): Promise<{ scanned: number; failed: number; skipped: string | null; monitor?: MonitorResult }> {
    if (this.running) return { scanned: 0, failed: 0, skipped: 'already running' };
    this.running = true;
    let scanned = 0;
    let failed = 0;
    try {
      await this.deps.signals.expireStale();
      // Monitor open paper positions / signals first (independent of the scanner flag).
      const monitor = await this.deps.monitor.run();
      if (!(await this.deps.flags.isEnabled('SCANNER_ENABLED'))) return { scanned, failed, skipped: 'scanner disabled', monitor };
      if (!this.deps.marketData.configured) return { scanned, failed, skipped: 'market data not configured', monitor };
      for (const { userId, settings } of await this.deps.settings.usersWithAutoScan()) {
        const status = await this.deps.licensing.statusFor(userId, null);
        // Background scans require a licence that is itself valid (device checks apply to interactive use).
        if (!status.licence || !['ACTIVE', 'DEVICE_NOT_ACTIVATED'].includes(status.state) || !status.licence.entitlements.includes('scanner')) continue;
        for (const symbol of settings.defaultSymbols) {
          for (const tf of settings.defaultTimeframes as Timeframe[]) {
            try {
              await this.deps.scanner.scan(userId, symbol, tf, 'SCHEDULER');
              scanned++;
            } catch {
              failed++; // already recorded as a FAILED scan in history
            }
          }
        }
      }
      this.lastError = null;
      return { scanned, failed, skipped: null, monitor };
    } catch (e) {
      this.lastError = (e as Error).message;
      this.deps.logger.error('scanner.tick_failed', { error: this.lastError });
      return { scanned, failed, skipped: 'error' };
    } finally {
      this.lastRunAt = new Date().toISOString();
      this.running = false;
    }
  }
}
