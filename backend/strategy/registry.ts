import type { AuditActor, AuditService } from '../audit/service';
import type { DB } from '../db/database';
import { AppError } from '../errors';
import { nowIso, uuid } from '../util';
import type { StrategyDescriptor, StrategyEngine } from './contract';
import { lsdfV1Strategy } from './lsdf-v1';
import { placeholderStrategy } from './placeholder';

/**
 * Registered engines. The placeholder stays the default (STRATEGY_ID) until the owner
 * activates DEMIGOD-LSDF-v1.0 (STRATEGY_ID=demigod-lsdf or Admin → Strategies).
 * DEMIGOD-SDCRT-v1.0 (sdcrt-v1.ts) remains an unimplemented slot.
 */
export const ENGINES: StrategyEngine[] = [placeholderStrategy, lsdfV1Strategy];

const ACTIVE_KEY = 'ACTIVE_STRATEGY_ID';

export function describe(engine: StrategyEngine): StrategyDescriptor {
  const { id, version, name, description, placeholder, supportedTimeframes, minCandles, higherTimeframes } = engine;
  return { id, version, name, description, placeholder, supportedTimeframes, minCandles, higherTimeframes };
}

export class StrategyRegistry {
  private readonly engines = new Map<string, StrategyEngine>();
  private activeId: string;

  constructor(
    private readonly db: DB,
    private readonly audit: AuditService,
    engines: StrategyEngine[],
    defaultId: string,
  ) {
    for (const e of engines) {
      if (this.engines.has(e.id)) throw new Error(`Duplicate strategy id ${e.id}`);
      this.engines.set(e.id, e);
    }
    if (!this.engines.has(defaultId)) throw new Error(`STRATEGY_ID "${defaultId}" is not a registered strategy (${[...this.engines.keys()].join(', ')}).`);
    this.activeId = defaultId;
  }

  /** Records every registered strategy version and restores the admin-selected active strategy. */
  async init(): Promise<void> {
    for (const e of this.engines.values()) {
      await this.db
        .insertInto('strategy_versions')
        .values({ id: uuid(), strategy_id: e.id, version: e.version, name: e.name, description: e.description, placeholder: e.placeholder ? 1 : 0, first_registered_at: nowIso() })
        .onConflict((oc) => oc.columns(['strategy_id', 'version']).doNothing())
        .execute();
    }
    const stored = await this.db.selectFrom('app_config').select('value').where('key', '=', ACTIVE_KEY).executeTakeFirst();
    if (stored && this.engines.has(stored.value)) this.activeId = stored.value;
  }

  get active(): StrategyEngine {
    return this.engines.get(this.activeId)!;
  }

  list(): StrategyDescriptor[] {
    return [...this.engines.values()].map(describe);
  }

  async versions() {
    return this.db.selectFrom('strategy_versions').selectAll().orderBy('first_registered_at', 'desc').execute();
  }

  async setActive(actor: AuditActor, id: string): Promise<void> {
    if (!this.engines.has(id)) throw new AppError('NOT_FOUND', `Strategy ${id} is not registered.`);
    const previous = this.active;
    const now = nowIso();
    await this.db
      .insertInto('app_config')
      .values({ key: ACTIVE_KEY, value: id, updated_by: actor.userId, updated_at: now })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: id, updated_by: actor.userId, updated_at: now }))
      .execute();
    this.activeId = id;
    await this.audit.record(actor, {
      action: 'strategy.version_changed',
      targetType: 'strategy',
      targetId: id,
      metadata: { from: `${previous.id}@${previous.version}`, to: `${this.active.id}@${this.active.version}` },
    });
  }
}
