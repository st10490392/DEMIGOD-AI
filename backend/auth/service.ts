import type { UserDTO } from '../../shared/api-types';
import type { Role } from '../../shared/domain';
import type { AuditActor, AuditService } from '../audit/service';
import type { AppConfig } from '../config';
import type { DB } from '../db/database';
import type { UsersTable } from '../db/schema';
import { AppError, isUniqueViolation } from '../errors';
import type { FlagService } from '../flags/service';
import { hmac, nowIso, randomToken, sha256, uuid } from '../util';
import { getDummyHash, hashPassword, verifyPassword } from './passwords';

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  sessionId: string;
  installationHash: string | null;
}

export const toUserDTO = (u: UsersTable): UserDTO => ({
  id: u.id,
  email: u.email,
  displayName: u.display_name,
  role: u.role as Role,
  createdAt: u.created_at,
  disabled: u.disabled === 1,
});

const INSTALLATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AuthService {
  constructor(
    private readonly db: DB,
    private readonly config: AppConfig,
    private readonly flags: FlagService,
    private readonly audit: AuditService,
  ) {}

  /** Installation identifiers are app-generated random UUIDs; only their keyed hash is stored. */
  hashInstallation(installationId: string | undefined | null): string | null {
    if (!installationId || !INSTALLATION_RE.test(installationId)) return null;
    return hmac(this.config.LICENCE_KEY_PEPPER, `installation:${installationId.toLowerCase()}`);
  }

  async createUser(input: { email: string; password: string; displayName: string; role?: Role }): Promise<UsersTable> {
    const now = nowIso();
    const row: UsersTable = {
      id: uuid(),
      email: input.email.trim().toLowerCase(),
      display_name: input.displayName.trim(),
      password_hash: await hashPassword(input.password),
      role: input.role ?? 'USER',
      disabled: 0,
      created_at: now,
      updated_at: now,
      last_login_at: null,
    };
    try {
      await this.db.insertInto('users').values(row).execute();
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError('CONFLICT', 'An account with this email already exists.');
      throw e;
    }
    return row;
  }

  async register(input: { email: string; password: string; displayName: string }, actor: AuditActor) {
    if (!(await this.flags.isEnabled('REGISTRATION_ENABLED'))) {
      throw new AppError('REGISTRATION_DISABLED', 'Self-service registration is disabled. Contact CodePhantom Technologies.');
    }
    const user = await this.createUser(input); // role is always USER for self-registration
    await this.audit.record({ ...actor, userId: user.id, role: user.role }, { action: 'auth.register', targetType: 'user', targetId: user.id });
    return user;
  }

  async login(email: string, password: string, meta: { installationId?: string; userAgent?: string; ip?: string | null }) {
    const user = await this.db.selectFrom('users').selectAll().where('email', '=', email.trim().toLowerCase()).executeTakeFirst();
    const ok = user ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, await getDummyHash()), false);
    if (!user || !ok || user.disabled === 1) {
      await this.audit.record(
        { userId: user?.id ?? null, role: user?.role ?? null, ip: meta.ip },
        { action: 'auth.login_failed', targetType: 'user', targetId: user?.id ?? null, metadata: { reason: user?.disabled ? 'disabled' : 'bad_credentials' } },
      );
      throw new AppError('INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    const token = randomToken(32);
    const now = nowIso();
    const session = {
      id: uuid(),
      user_id: user.id,
      token_hash: sha256(token),
      installation_hash: this.hashInstallation(meta.installationId),
      user_agent: meta.userAgent?.slice(0, 300) ?? null,
      created_at: now,
      expires_at: new Date(Date.now() + this.config.SESSION_TTL_HOURS * 3_600_000).toISOString(),
      last_seen_at: now,
      revoked_at: null,
    };
    await this.db.insertInto('sessions').values(session).execute();
    await this.db.updateTable('users').set({ last_login_at: now }).where('id', '=', user.id).execute();
    await this.audit.record({ userId: user.id, role: user.role, ip: meta.ip }, { action: 'auth.login', targetType: 'session', targetId: session.id });
    return { token, user, expiresAt: session.expires_at };
  }

  async authenticate(token: string, installationId?: string): Promise<AuthenticatedUser | null> {
    if (!token || token.length > 200) return null;
    const row = await this.db
      .selectFrom('sessions')
      .innerJoin('users', 'users.id', 'sessions.user_id')
      .select([
        'sessions.id as session_id',
        'sessions.expires_at',
        'sessions.revoked_at',
        'sessions.last_seen_at',
        'users.id as user_id',
        'users.email',
        'users.display_name',
        'users.role',
        'users.disabled',
      ])
      .where('sessions.token_hash', '=', sha256(token))
      .executeTakeFirst();
    if (!row || row.revoked_at || row.disabled === 1 || Date.parse(row.expires_at) <= Date.now()) return null;
    if (Date.now() - Date.parse(row.last_seen_at) > 60_000) {
      await this.db.updateTable('sessions').set({ last_seen_at: nowIso() }).where('id', '=', row.session_id).execute();
    }
    return {
      id: row.user_id,
      email: row.email,
      displayName: row.display_name,
      role: row.role as Role,
      sessionId: row.session_id,
      installationHash: this.hashInstallation(installationId),
    };
  }

  async logout(sessionId: string) {
    await this.db.updateTable('sessions').set({ revoked_at: nowIso() }).where('id', '=', sessionId).execute();
  }

  async revokeAllSessions(userId: string) {
    await this.db.updateTable('sessions').set({ revoked_at: nowIso() }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
  }

  async changePassword(user: AuthenticatedUser, current: string, next: string, ip: string | null) {
    const row = await this.db.selectFrom('users').selectAll().where('id', '=', user.id).executeTakeFirstOrThrow();
    if (!(await verifyPassword(current, row.password_hash))) throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect.');
    await this.db.updateTable('users').set({ password_hash: await hashPassword(next), updated_at: nowIso() }).where('id', '=', user.id).execute();
    await this.db
      .updateTable('sessions')
      .set({ revoked_at: nowIso() })
      .where('user_id', '=', user.id)
      .where('id', '!=', user.sessionId)
      .where('revoked_at', 'is', null)
      .execute();
    await this.audit.record({ userId: user.id, role: user.role, ip }, { action: 'auth.password_changed', targetType: 'user', targetId: user.id });
  }
}
