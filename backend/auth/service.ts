import type { UserDTO } from '../../shared/api-types';
import type { Role } from '../../shared/domain';
import type { AuditActor, AuditService } from '../audit/service';
import type { AppConfig } from '../config';
import type { DB } from '../db/database';
import type { UsersTable } from '../db/schema';
import { AppError, isUniqueViolation } from '../errors';
import type { FlagService } from '../flags/service';
import { randomInt } from 'node:crypto';
import { hmac, nowIso, randomToken, safeEqual, sha256, uuid } from '../util';
import { decryptSecret, encryptSecret, generateTotpSecret, otpauthUri, verifyTotp } from './mfa';
import { getDummyHash, hashPassword, verifyPassword } from './passwords';

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  sessionId: string;
  installationHash: string | null;
  mfaEnabled: boolean;
  /** True when this session was established with (or upgraded by) a TOTP code. */
  mfaVerified: boolean;
  emailVerified: boolean;
}

export const toUserDTO = (u: UsersTable): UserDTO => ({
  id: u.id,
  email: u.email,
  displayName: u.display_name,
  role: u.role as Role,
  createdAt: u.created_at,
  disabled: u.disabled === 1,
  emailVerified: u.email_verified_at !== null,
  mfaEnabled: u.mfa_enabled === 1,
});

export interface LoginMeta {
  installationId?: string;
  userAgent?: string;
  ip?: string | null;
}

export type LoginResult =
  | { mfaRequired: false; token: string; user: UsersTable; expiresAt: string }
  | { mfaRequired: true; challengeToken: string; user: UsersTable };

const INSTALLATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MFA_CHALLENGE_TTL_MS = 5 * 60_000;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Normalises a recovery code as typed by a user (case, spaces, dashes, look-alikes). */
export function normaliseRecoveryCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  if (s.length !== 10) return null;
  for (const ch of s) if (!RECOVERY_ALPHABET.includes(ch)) return null;
  return s;
}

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
      failed_login_count: 0,
      locked_until: null,
      mfa_secret: null,
      mfa_enabled: 0,
      mfa_last_step: null,
      email_verified_at: null,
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

  // ------------------------------------------------------------- lockout

  private isLocked(u: UsersTable): boolean {
    return u.locked_until !== null && Date.parse(u.locked_until) > Date.now();
  }

  private lockedError(): AppError {
    return new AppError('ACCOUNT_LOCKED', `Too many failed sign-in attempts. Try again in up to ${this.config.LOGIN_LOCKOUT_MINUTES} minutes.`);
  }

  /** Counts a failed password or MFA attempt; locks the account after LOGIN_MAX_FAILURES. */
  private async recordFailure(u: UsersTable, ip: string | null | undefined, reason: string) {
    const count = u.failed_login_count + 1;
    const lock = count >= this.config.LOGIN_MAX_FAILURES;
    await this.db
      .updateTable('users')
      .set(lock ? { failed_login_count: 0, locked_until: new Date(Date.now() + this.config.LOGIN_LOCKOUT_MINUTES * 60_000).toISOString() } : { failed_login_count: count })
      .where('id', '=', u.id)
      .execute();
    await this.audit.record({ userId: u.id, role: u.role, ip }, { action: 'auth.login_failed', targetType: 'user', targetId: u.id, metadata: { reason } });
    if (lock) await this.audit.record({ userId: u.id, role: u.role, ip }, { action: 'auth.account_locked', targetType: 'user', targetId: u.id, metadata: { minutes: this.config.LOGIN_LOCKOUT_MINUTES } });
  }

  async unlock(actor: AuditActor, email: string) {
    const res = await this.db.updateTable('users').set({ failed_login_count: 0, locked_until: null }).where('email', '=', email.toLowerCase()).executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0) throw new AppError('NOT_FOUND', 'User not found.');
    await this.audit.record(actor, { action: 'admin.account_unlocked', targetType: 'user', metadata: { email: email.toLowerCase() } });
  }

  // ------------------------------------------------------------- login

  async login(email: string, password: string, meta: LoginMeta): Promise<LoginResult> {
    const user = await this.db.selectFrom('users').selectAll().where('email', '=', email.trim().toLowerCase()).executeTakeFirst();
    if (user && this.isLocked(user)) {
      await verifyPassword(password, await getDummyHash()); // keep timing uniform
      throw this.lockedError();
    }
    const ok = user ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, await getDummyHash()), false);
    if (!user || !ok || user.disabled === 1) {
      if (user && user.disabled !== 1) await this.recordFailure(user, meta.ip, 'bad_credentials');
      else await this.audit.record({ userId: user?.id ?? null, role: user?.role ?? null, ip: meta.ip }, { action: 'auth.login_failed', targetType: 'user', targetId: user?.id ?? null, metadata: { reason: user ? 'disabled' : 'unknown_account' } });
      throw new AppError('INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (user.failed_login_count > 0) await this.db.updateTable('users').set({ failed_login_count: 0 }).where('id', '=', user.id).execute();
    if (user.mfa_enabled === 1) {
      return { mfaRequired: true, challengeToken: this.signChallenge(user.id), user };
    }
    return { mfaRequired: false, ...(await this.createSession(user, meta, false)), user };
  }

  /** Second step of an MFA login: exchanges the short-lived challenge + TOTP code for a session. */
  async completeMfaLogin(challengeToken: string, code: string, meta: LoginMeta) {
    const userId = this.verifyChallenge(challengeToken);
    const user = userId ? await this.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirst() : undefined;
    if (!user || user.disabled === 1 || user.mfa_enabled !== 1 || !user.mfa_secret) throw new AppError('UNAUTHENTICATED', 'Sign-in challenge expired. Sign in again.');
    if (this.isLocked(user)) throw this.lockedError();
    if (!/^\d{6}$/.test(code)) {
      // One-time recovery code path.
      if (!(await this.consumeRecoveryCode(user.id, code))) {
        await this.recordFailure(user, meta.ip, 'bad_recovery_code');
        throw new AppError('MFA_INVALID', 'Recovery code is incorrect or already used.');
      }
      await this.db.updateTable('users').set({ failed_login_count: 0 }).where('id', '=', user.id).execute();
      await this.audit.record({ userId: user.id, role: user.role, ip: meta.ip }, { action: 'auth.mfa_recovery_code_used', targetType: 'user', targetId: user.id, metadata: { remaining: await this.recoveryCodesRemaining(user.id) } });
      return { ...(await this.createSession(user, meta, true)), user };
    }
    const step = verifyTotp(decryptSecret(this.config.SESSION_SECRET, user.mfa_secret), code);
    // Replay protection: a code (time step) can be used once.
    if (step === null || (user.mfa_last_step !== null && step <= user.mfa_last_step)) {
      await this.recordFailure(user, meta.ip, 'bad_mfa_code');
      throw new AppError('MFA_INVALID', 'Authentication code is incorrect or already used.');
    }
    await this.db.updateTable('users').set({ mfa_last_step: step, failed_login_count: 0 }).where('id', '=', user.id).execute();
    return { ...(await this.createSession(user, meta, true)), user };
  }

  private signChallenge(userId: string): string {
    const payload = Buffer.from(JSON.stringify({ u: userId, exp: Date.now() + MFA_CHALLENGE_TTL_MS, n: randomToken(8) })).toString('base64url');
    return `${payload}.${hmac(this.config.SESSION_SECRET, `mfa-challenge:${payload}`)}`;
  }

  private verifyChallenge(token: string): string | null {
    const [payload, sig] = token.split('.');
    if (!payload || !sig || !safeEqual(sig, hmac(this.config.SESSION_SECRET, `mfa-challenge:${payload}`))) return null;
    try {
      const { u, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u: string; exp: number };
      return typeof u === 'string' && exp > Date.now() ? u : null;
    } catch {
      return null;
    }
  }

  private async createSession(user: UsersTable, meta: LoginMeta, mfaVerified: boolean) {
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
      mfa_verified: mfaVerified ? 1 : 0,
    };
    await this.db.insertInto('sessions').values(session).execute();
    await this.db.updateTable('users').set({ last_login_at: now }).where('id', '=', user.id).execute();
    await this.audit.record({ userId: user.id, role: user.role, ip: meta.ip }, { action: 'auth.login', targetType: 'session', targetId: session.id, metadata: { mfa: mfaVerified } });
    return { token, expiresAt: session.expires_at };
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
        'sessions.mfa_verified',
        'users.id as user_id',
        'users.email',
        'users.display_name',
        'users.role',
        'users.disabled',
        'users.mfa_enabled',
        'users.email_verified_at',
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
      mfaEnabled: row.mfa_enabled === 1,
      mfaVerified: row.mfa_enabled === 1 && row.mfa_verified === 1,
      emailVerified: row.email_verified_at !== null,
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

  // ------------------------------------------------------------- MFA enrolment

  /** Starts enrolment: stores a new (not yet active) encrypted secret and returns it once for the authenticator app. */
  async beginMfaSetup(user: AuthenticatedUser) {
    const row = await this.db.selectFrom('users').select(['mfa_enabled']).where('id', '=', user.id).executeTakeFirstOrThrow();
    if (row.mfa_enabled === 1) throw new AppError('CONFLICT', 'Two-factor authentication is already enabled.');
    const secret = generateTotpSecret();
    await this.db.updateTable('users').set({ mfa_secret: encryptSecret(this.config.SESSION_SECRET, secret), updated_at: nowIso() }).where('id', '=', user.id).execute();
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  }

  /** Confirms enrolment with a code from the authenticator app; upgrades the current session to MFA-verified. */
  async enableMfa(user: AuthenticatedUser, code: string, ip: string | null) {
    const row = await this.db.selectFrom('users').selectAll().where('id', '=', user.id).executeTakeFirstOrThrow();
    if (row.mfa_enabled === 1) throw new AppError('CONFLICT', 'Two-factor authentication is already enabled.');
    if (!row.mfa_secret) throw new AppError('VALIDATION_FAILED', 'Start two-factor setup first.');
    const step = verifyTotp(decryptSecret(this.config.SESSION_SECRET, row.mfa_secret), code);
    if (step === null) throw new AppError('MFA_INVALID', 'Authentication code is incorrect.');
    await this.db.updateTable('users').set({ mfa_enabled: 1, mfa_last_step: step, updated_at: nowIso() }).where('id', '=', user.id).execute();
    await this.db.updateTable('sessions').set({ mfa_verified: 1 }).where('id', '=', user.sessionId).execute();
    await this.audit.record({ userId: user.id, role: user.role, ip }, { action: 'auth.mfa_enabled', targetType: 'user', targetId: user.id });
    return { recoveryCodes: await this.replaceRecoveryCodes(user.id) };
  }

  /** Issues a fresh set of recovery codes (old ones stop working). Requires a current TOTP code. */
  async regenerateRecoveryCodes(user: AuthenticatedUser, code: string, ip: string | null) {
    const row = await this.db.selectFrom('users').selectAll().where('id', '=', user.id).executeTakeFirstOrThrow();
    if (row.mfa_enabled !== 1 || !row.mfa_secret) throw new AppError('CONFLICT', 'Two-factor authentication is not enabled.');
    const step = verifyTotp(decryptSecret(this.config.SESSION_SECRET, row.mfa_secret), code);
    if (step === null || (row.mfa_last_step !== null && step <= row.mfa_last_step)) throw new AppError('MFA_INVALID', 'Authentication code is incorrect or already used.');
    await this.db.updateTable('users').set({ mfa_last_step: step }).where('id', '=', user.id).execute();
    const codes = await this.replaceRecoveryCodes(user.id);
    await this.audit.record({ userId: user.id, role: user.role, ip }, { action: 'auth.mfa_recovery_codes_regenerated', targetType: 'user', targetId: user.id });
    return { recoveryCodes: codes };
  }

  async recoveryCodesRemaining(userId: string): Promise<number> {
    const r = await this.db
      .selectFrom('mfa_recovery_codes')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('user_id', '=', userId)
      .where('used_at', 'is', null)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  private hashRecoveryCode(userId: string, normalised: string) {
    return hmac(this.config.LICENCE_KEY_PEPPER, `mfa-recovery:${userId}:${normalised}`);
  }

  private async replaceRecoveryCodes(userId: string): Promise<string[]> {
    await this.db.deleteFrom('mfa_recovery_codes').where('user_id', '=', userId).execute();
    const codes: string[] = [];
    const now = nowIso();
    for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
      let raw = '';
      for (let j = 0; j < 10; j++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
      codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
      await this.db.insertInto('mfa_recovery_codes').values({ id: uuid(), user_id: userId, code_hash: this.hashRecoveryCode(userId, raw), used_at: null, created_at: now }).execute();
    }
    return codes;
  }

  private async consumeRecoveryCode(userId: string, input: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(input);
    if (!normalised) return false;
    const res = await this.db
      .updateTable('mfa_recovery_codes')
      .set({ used_at: nowIso() })
      .where('user_id', '=', userId)
      .where('code_hash', '=', this.hashRecoveryCode(userId, normalised))
      .where('used_at', 'is', null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }

  async disableMfa(user: AuthenticatedUser, password: string, code: string, ip: string | null) {
    const row = await this.db.selectFrom('users').selectAll().where('id', '=', user.id).executeTakeFirstOrThrow();
    if (row.mfa_enabled !== 1 || !row.mfa_secret) throw new AppError('CONFLICT', 'Two-factor authentication is not enabled.');
    if (!(await verifyPassword(password, row.password_hash))) throw new AppError('INVALID_CREDENTIALS', 'Password is incorrect.');
    const step = verifyTotp(decryptSecret(this.config.SESSION_SECRET, row.mfa_secret), code);
    if (step === null || (row.mfa_last_step !== null && step <= row.mfa_last_step)) throw new AppError('MFA_INVALID', 'Authentication code is incorrect or already used.');
    await this.clearMfa(user.id);
    await this.audit.record({ userId: user.id, role: user.role, ip }, { action: 'auth.mfa_disabled', targetType: 'user', targetId: user.id });
  }

  /** Operator recovery (CLI): removes MFA and signs the user out everywhere. */
  async resetMfa(actor: AuditActor, email: string) {
    const row = await this.db.selectFrom('users').select('id').where('email', '=', email.toLowerCase()).executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND', 'User not found.');
    await this.clearMfa(row.id);
    await this.revokeAllSessions(row.id);
    await this.audit.record(actor, { action: 'admin.mfa_reset', targetType: 'user', targetId: row.id });
  }

  private async clearMfa(userId: string) {
    await this.db.updateTable('users').set({ mfa_enabled: 0, mfa_secret: null, mfa_last_step: null, updated_at: nowIso() }).where('id', '=', userId).execute();
    await this.db.deleteFrom('mfa_recovery_codes').where('user_id', '=', userId).execute();
    await this.db.updateTable('sessions').set({ mfa_verified: 0 }).where('user_id', '=', userId).execute();
  }
}
