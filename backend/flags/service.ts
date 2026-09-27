import { FEATURE_FLAGS, type FeatureFlag } from '../../shared/domain';
import type { FlagStateDTO } from '../../shared/api-types';
import type { AuditActor, AuditService } from '../audit/service';
import type { AppConfig } from '../config';
import type { DB } from '../db/database';
import { AppError } from '../errors';
import { nowIso } from '../util';

/** Flags that can move money or act without a human. They default to OFF in storage too. */
export const DANGEROUS_FLAGS: ReadonlySet<FeatureFlag> = new Set(['LIVE_EXECUTION_ENABLED', 'AUTO_MODE_ENABLED']);

const HALT_KEY = 'EXECUTION_HALTED';

/**
 * Feature flags with a two-layer model:
 *   effective = environment ceiling AND stored (database) value
 * The environment (deployment config) is the ceiling. The admin console can only
 * switch features off, or back on up to that ceiling. No client input can exceed it.
 */
export class FlagService {
  private cache: { flags: Map<string, boolean>; halted: boolean; at: number } | null = null;
  private static readonly TTL_MS = 2_000;

  constructor(
    private readonly db: DB,
    private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private async load() {
    if (this.cache && Date.now() - this.cache.at < FlagService.TTL_MS) return this.cache;
    const rows = await this.db.selectFrom('feature_flags').selectAll().execute();
    const flags = new Map<string, boolean>();
    let halted = false;
    for (const r of rows) {
      if (r.key === HALT_KEY) halted = r.enabled === 1;
      else flags.set(r.key, r.enabled === 1);
    }
    this.cache = { flags, halted, at: Date.now() };
    return this.cache;
  }

  invalidate() {
    this.cache = null;
  }

  private storedDefault(flag: FeatureFlag) {
    return !DANGEROUS_FLAGS.has(flag);
  }

  async isEnabled(flag: FeatureFlag): Promise<boolean> {
    if (!this.config.flagCeilings[flag]) return false;
    const { flags } = await this.load();
    return flags.get(flag) ?? this.storedDefault(flag);
  }

  async require(flag: FeatureFlag, message?: string): Promise<void> {
    if (!(await this.isEnabled(flag))) {
      throw new AppError('FEATURE_DISABLED', message ?? `${flag.replace(/_/g, ' ').toLowerCase()} is disabled on this server.`);
    }
  }

  /** Global execution kill switch. Environment OR database can engage it; either one halts everything. */
  async isExecutionHalted(): Promise<boolean> {
    if (this.config.EXECUTION_HALTED) return true;
    return (await this.load()).halted;
  }

  async list(): Promise<{ flags: FlagStateDTO[]; executionHalted: { effective: boolean; env: boolean; stored: boolean } }> {
    const { flags, halted } = await this.load();
    return {
      flags: FEATURE_FLAGS.map((key) => {
        const stored = flags.get(key) ?? this.storedDefault(key);
        const envCeiling = this.config.flagCeilings[key];
        return { key, stored, envCeiling, effective: envCeiling && stored, lockedByEnvironment: !envCeiling, dangerous: DANGEROUS_FLAGS.has(key) };
      }),
      executionHalted: { effective: this.config.EXECUTION_HALTED || halted, env: this.config.EXECUTION_HALTED, stored: halted },
    };
  }

  async set(actor: AuditActor, flag: FeatureFlag, enabled: boolean): Promise<void> {
    if (enabled && !this.config.flagCeilings[flag]) {
      throw new AppError('FORBIDDEN', `${flag} is disabled by the server environment and cannot be enabled from the admin console.`);
    }
    await this.upsert(flag, enabled, actor.userId);
    await this.audit.record(actor, {
      action: DANGEROUS_FLAGS.has(flag) ? 'flag.dangerous_changed' : 'flag.changed',
      targetType: 'feature_flag',
      targetId: flag,
      metadata: { enabled },
    });
  }

  async setExecutionHalted(actor: AuditActor, halted: boolean, reason: string): Promise<void> {
    await this.upsert(HALT_KEY, halted, actor.userId);
    await this.audit.record(actor, {
      action: halted ? 'execution.kill_switch_engaged' : 'execution.kill_switch_released',
      targetType: 'kill_switch',
      targetId: HALT_KEY,
      metadata: { reason, envHalted: this.config.EXECUTION_HALTED },
    });
  }

  private async upsert(key: string, enabled: boolean, by: string | null) {
    const values = { key, enabled: enabled ? 1 : 0, updated_by: by, updated_at: nowIso() };
    await this.db
      .insertInto('feature_flags')
      .values(values)
      .onConflict((oc) => oc.column('key').doUpdateSet({ enabled: values.enabled, updated_by: by, updated_at: values.updated_at }))
      .execute();
    this.invalidate();
  }
}
