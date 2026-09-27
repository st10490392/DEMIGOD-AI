import type { DB } from '../db/database';
import { redact, type Logger } from '../logger';
import { nowIso, parseJson, uuid } from '../util';

export interface AuditActor {
  userId: string | null;
  role: string | null;
  ip?: string | null;
}

export const SYSTEM_ACTOR: AuditActor = { userId: null, role: 'SYSTEM', ip: null };

export interface AuditEntry {
  action: string;
  targetType?: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

/** Append-only audit trail for administrative, security and execution events. Secrets are redacted. */
export class AuditService {
  constructor(
    private readonly db: DB,
    private readonly logger: Logger,
  ) {}

  /** Pass `executor` when inside a transaction (SQLite has a single connection). */
  async record(actor: AuditActor, entry: AuditEntry, executor: DB = this.db): Promise<void> {
    try {
      await executor
        .insertInto('audit_events')
        .values({
          id: uuid(),
          actor_user_id: actor.userId,
          actor_role: actor.role,
          action: entry.action,
          target_type: entry.targetType ?? null,
          target_id: entry.targetId ?? null,
          ip: actor.ip ?? null,
          metadata: entry.metadata ? JSON.stringify(redact(entry.metadata)) : null,
          created_at: nowIso(),
        })
        .execute();
    } catch (e) {
      // Audit failures must be visible to operators but must not leak to clients.
      this.logger.error('audit.write_failed', { action: entry.action, error: (e as Error).message });
    }
  }

  async list(opts: { limit: number; before?: string; action?: string }) {
    let q = this.db.selectFrom('audit_events').selectAll().orderBy('created_at', 'desc').limit(opts.limit);
    if (opts.before) q = q.where('created_at', '<', opts.before);
    if (opts.action) q = q.where('action', '=', opts.action);
    const rows = await q.execute();
    return rows.map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      ip: r.ip,
      metadata: parseJson<Record<string, unknown> | null>(r.metadata, null),
      createdAt: r.created_at,
    }));
  }
}
