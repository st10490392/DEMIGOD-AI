import { z } from 'zod';
import type { AuditActor, AuditService } from '../audit/service';
import type { DB } from '../db/database';
import { AppError } from '../errors';
import { nowIso, parseJson, randomToken, sha256, uuid } from '../util';

export const terminalInfoSchema = z
  .object({
    platform: z.enum(['MT4', 'MT5']),
    terminalBuild: z.number().int().nonnegative().optional(),
    accountServer: z.string().max(100).optional(),
    accountMode: z.enum(['DEMO', 'REAL', 'CONTEST', 'UNKNOWN']).default('UNKNOWN'),
    eaVersion: z.string().max(40),
  })
  .strict();

/**
 * MetaTrader bridge registry. A bridge authenticates with a per-terminal bearer
 * token (shown once, stored hashed). Today the bridge can only report heartbeats;
 * the command channel stays closed while live execution is disabled.
 * The server never receives or stores broker passwords.
 */
export class BridgeService {
  constructor(
    private readonly db: DB,
    private readonly audit: AuditService,
  ) {}

  async createToken(actor: AuditActor & { userId: string }, label: string) {
    const token = `dgb_${randomToken(32)}`;
    const id = uuid();
    await this.db
      .insertInto('bridge_tokens')
      .values({ id, user_id: actor.userId, token_hash: sha256(token), label, terminal_info: null, created_at: nowIso(), last_seen_at: null, revoked_at: null })
      .execute();
    await this.audit.record(actor, { action: 'bridge.token_created', targetType: 'bridge_token', targetId: id, metadata: { label } });
    return { id, label, token };
  }

  async list(userId: string) {
    const rows = await this.db.selectFrom('bridge_tokens').selectAll().where('user_id', '=', userId).orderBy('created_at', 'desc').execute();
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      terminal: parseJson(r.terminal_info, null),
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      revokedAt: r.revoked_at,
      online: !r.revoked_at && !!r.last_seen_at && Date.now() - Date.parse(r.last_seen_at) < 120_000,
    }));
  }

  async revoke(actor: AuditActor & { userId: string }, id: string) {
    const res = await this.db.updateTable('bridge_tokens').set({ revoked_at: nowIso() }).where('id', '=', id).where('user_id', '=', actor.userId).executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0) throw new AppError('NOT_FOUND', 'Bridge token not found.');
    await this.audit.record(actor, { action: 'bridge.token_revoked', targetType: 'bridge_token', targetId: id });
  }

  async authenticate(bearer: string | undefined) {
    if (!bearer?.startsWith('dgb_') || bearer.length > 100) return null;
    const row = await this.db.selectFrom('bridge_tokens').selectAll().where('token_hash', '=', sha256(bearer)).executeTakeFirst();
    if (!row || row.revoked_at) return null;
    return row;
  }

  async heartbeat(tokenId: string, info: z.infer<typeof terminalInfoSchema>) {
    await this.db.updateTable('bridge_tokens').set({ last_seen_at: nowIso(), terminal_info: JSON.stringify(info) }).where('id', '=', tokenId).execute();
  }
}
