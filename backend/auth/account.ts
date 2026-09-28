import type { AuditActor, AuditService } from '../audit/service';
import type { AppConfig } from '../config';
import type { DB } from '../db/database';
import type { UsersTable } from '../db/schema';
import type { EmailSender } from '../email/service';
import { AppError } from '../errors';
import type { Logger } from '../logger';
import { nowIso, randomToken, sha256, uuid } from '../util';
import { hashPassword } from './passwords';

type Purpose = 'VERIFY_EMAIL' | 'RESET_PASSWORD';
const TTL_MINUTES: Record<Purpose, number> = { VERIFY_EMAIL: 24 * 60, RESET_PASSWORD: 30 };

/**
 * Email verification and password reset using single-use tokens.
 * Tokens are 256-bit random values delivered by email and stored only as SHA-256 hashes.
 */
export class AccountService {
  constructor(
    private readonly db: DB,
    private readonly config: AppConfig,
    private readonly email: EmailSender,
    private readonly audit: AuditService,
    private readonly logger: Logger,
  ) {}

  get emailConfigured(): boolean {
    return this.email.configured;
  }

  private link(path: string, token: string) {
    return `${this.config.PUBLIC_APP_URL.replace(/\/$/, '')}${path}?token=${encodeURIComponent(token)}`;
  }

  private async issueToken(userId: string, purpose: Purpose): Promise<string> {
    const now = nowIso();
    // Only the newest token of each purpose is valid.
    await this.db.updateTable('auth_tokens').set({ used_at: now }).where('user_id', '=', userId).where('purpose', '=', purpose).where('used_at', 'is', null).execute();
    const token = randomToken(32);
    await this.db
      .insertInto('auth_tokens')
      .values({ id: uuid(), user_id: userId, purpose, token_hash: sha256(token), expires_at: new Date(Date.now() + TTL_MINUTES[purpose] * 60_000).toISOString(), used_at: null, created_at: now })
      .execute();
    return token;
  }

  /** Atomically marks a token used and returns its user; throws TOKEN_INVALID for unknown/expired/used tokens. */
  private async consumeToken(token: string, purpose: Purpose): Promise<UsersTable> {
    const row = await this.db.selectFrom('auth_tokens').selectAll().where('token_hash', '=', sha256(token)).where('purpose', '=', purpose).executeTakeFirst();
    const invalid = new AppError('TOKEN_INVALID', 'This link is invalid or has expired. Request a new one.');
    if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) throw invalid;
    const res = await this.db.updateTable('auth_tokens').set({ used_at: nowIso() }).where('id', '=', row.id).where('used_at', 'is', null).executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw invalid;
    const user = await this.db.selectFrom('users').selectAll().where('id', '=', row.user_id).executeTakeFirst();
    if (!user || user.disabled === 1) throw invalid;
    return user;
  }

  // ---------------------------------------------------------------- email verification

  async sendVerification(userId: string): Promise<void> {
    if (!this.email.configured) throw new AppError('EMAIL_NOT_CONFIGURED', 'Email is not configured on this server.');
    const user = await this.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
    if (user.email_verified_at) throw new AppError('CONFLICT', 'Your email address is already verified.');
    const token = await this.issueToken(user.id, 'VERIFY_EMAIL');
    await this.email.send({
      to: user.email,
      subject: 'Verify your DEMIGOD AI email address',
      text: `Hello ${user.display_name},\n\nConfirm your email address for DEMIGOD AI:\n\n${this.link('/verify-email', token)}\n\nThis link expires in 24 hours. If you did not create a DEMIGOD account, ignore this email.\n\nDEMIGOD AI — Produced & Licensed by CodePhantom Technologies`,
    });
  }

  /** Best-effort verification email after registration; registration never fails because of email. */
  async sendVerificationAfterRegister(userId: string): Promise<void> {
    if (!this.email.configured) return;
    try {
      await this.sendVerification(userId);
    } catch (e) {
      this.logger.warn('email.verification_send_failed', { userId, error: (e as Error).message });
    }
  }

  async verifyEmail(token: string, ip: string | null): Promise<void> {
    const user = await this.consumeToken(token, 'VERIFY_EMAIL');
    await this.db.updateTable('users').set({ email_verified_at: nowIso(), updated_at: nowIso() }).where('id', '=', user.id).execute();
    await this.audit.record({ userId: user.id, role: user.role, ip }, { action: 'auth.email_verified', targetType: 'user', targetId: user.id });
  }

  // ---------------------------------------------------------------- password reset

  /** Always succeeds for unknown emails (no account enumeration). Fails only when email is not configured. */
  async requestPasswordReset(emailAddress: string, ip: string | null): Promise<void> {
    if (!this.email.configured) throw new AppError('EMAIL_NOT_CONFIGURED', 'Password reset by email is not available on this server. Contact CodePhantom Technologies support.');
    const user = await this.db.selectFrom('users').selectAll().where('email', '=', emailAddress.trim().toLowerCase()).executeTakeFirst();
    await this.audit.record({ userId: user?.id ?? null, role: user?.role ?? null, ip }, { action: 'auth.password_reset_requested', targetType: 'user', targetId: user?.id ?? null, metadata: { known: !!user } });
    if (!user || user.disabled === 1) return;
    const token = await this.issueToken(user.id, 'RESET_PASSWORD');
    await this.email.send({
      to: user.email,
      subject: 'Reset your DEMIGOD AI password',
      text: `Hello ${user.display_name},\n\nA password reset was requested for your DEMIGOD AI account. To choose a new password, open:\n\n${this.link('/reset-password', token)}\n\nThis link expires in 30 minutes and can be used once. If you did not request this, ignore this email — your password has not changed.\n\nDEMIGOD AI — Produced & Licensed by CodePhantom Technologies`,
    });
  }

  /** Sets a new password, clears any lockout and signs the user out everywhere. Two-factor stays enabled. */
  async resetPassword(token: string, newPassword: string, ip: string | null): Promise<void> {
    const user = await this.consumeToken(token, 'RESET_PASSWORD');
    const now = nowIso();
    await this.db
      .updateTable('users')
      .set({ password_hash: await hashPassword(newPassword), failed_login_count: 0, locked_until: null, updated_at: now })
      .where('id', '=', user.id)
      .execute();
    await this.db.updateTable('sessions').set({ revoked_at: now }).where('user_id', '=', user.id).where('revoked_at', 'is', null).execute();
    const actor: AuditActor = { userId: user.id, role: user.role, ip };
    await this.audit.record(actor, { action: 'auth.password_reset', targetType: 'user', targetId: user.id });
  }
}
