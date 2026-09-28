import type { ActivationDTO, LicenceDTO, LicenceState, LicenceStatusDTO } from '../../shared/api-types';
import {
  ENTITLEMENTS,
  PRODUCER_NAME,
  type Entitlement,
  type LicencePlan,
  type LicenceType,
} from '../../shared/domain';
import type { AuditActor, AuditService } from '../audit/service';
import type { AppConfig } from '../config';
import { isPostgres, type DB } from '../db/database';
import type { LicencesTable } from '../db/schema';
import { AppError } from '../errors';
import { nowIso, parseJson, uuid } from '../util';
import { generateLicenceKey, hashLicenceKey, licenceKeyHint, normaliseLicenceKey } from './keys';

export interface IssueLicenceInput {
  type: LicenceType;
  plan?: LicencePlan;
  maxDevices?: number;
  expiresAt?: string | null;
  durationDays?: number;
  entitlements?: Entitlement[];
  issuedToEmail?: string | null;
  assignToUserId?: string | null;
  notes?: string | null;
}

const DEFAULT_DEVICES: Record<LicenceType, number> = { TRIAL: 1, STANDARD: 2, PROFESSIONAL: 3, FOUNDER: 5 };
const DEFAULT_DAYS: Partial<Record<LicenceType, number>> = { TRIAL: 14, STANDARD: 365, PROFESSIONAL: 365 };

const isExpired = (l: Pick<LicencesTable, 'expires_at'>, now = Date.now()) => l.expires_at !== null && Date.parse(l.expires_at) <= now;

export class LicensingService {
  constructor(
    private readonly db: DB,
    private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private hash(normalised: string) {
    return hashLicenceKey(this.config.LICENCE_KEY_PEPPER, normalised);
  }

  // ------------------------------------------------------------------ issue

  /** Issues a licence. The plaintext key is returned exactly once and never stored. */
  async issue(actor: AuditActor, input: IssueLicenceInput): Promise<{ key: string; licence: LicenceDTO }> {
    const isFounder = input.type === 'FOUNDER';
    const plan: LicencePlan = isFounder ? 'LIFETIME' : (input.plan ?? 'SUBSCRIPTION');
    let expiresAt: string | null = null;
    if (plan === 'SUBSCRIPTION') {
      if (input.expiresAt) expiresAt = new Date(input.expiresAt).toISOString();
      else {
        const days = input.durationDays ?? DEFAULT_DAYS[input.type] ?? 365;
        expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
      }
      if (Date.parse(expiresAt) <= Date.now()) throw new AppError('VALIDATION_FAILED', 'Expiry must be in the future.');
    }

    let userId: string | null = input.assignToUserId ?? null;
    if (userId) {
      const u = await this.db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst();
      if (!u) throw new AppError('NOT_FOUND', 'User to assign the licence to was not found.');
    } else if (input.issuedToEmail) {
      // If that email already belongs to a VERIFIED account, bind directly. Unverified accounts are never auto-bound.
      const u = await this.db.selectFrom('users').select(['id', 'email_verified_at']).where('email', '=', input.issuedToEmail.trim().toLowerCase()).executeTakeFirst();
      if (u?.email_verified_at) userId = u.id;
    }

    const key = generateLicenceKey();
    const normalised = normaliseLicenceKey(key)!;
    const now = nowIso();
    const row: LicencesTable = {
      id: uuid(),
      key_hash: this.hash(normalised),
      key_hint: licenceKeyHint(normalised),
      type: input.type,
      plan,
      status: 'ACTIVE',
      issuer: PRODUCER_NAME,
      user_id: userId,
      issued_to_email: input.issuedToEmail?.trim().toLowerCase() || null,
      max_devices: input.maxDevices ?? DEFAULT_DEVICES[input.type],
      entitlements: JSON.stringify(input.entitlements?.length ? [...new Set(input.entitlements)] : [...ENTITLEMENTS]),
      // Commercial redistribution is never implied by any licence type, including FOUNDER.
      commercial_redistribution: 0,
      issued_by: actor.userId,
      issued_at: now,
      expires_at: expiresAt,
      revoked_at: null,
      status_reason: null,
      notes: input.notes?.trim() || null,
      updated_at: now,
    };
    await this.db.insertInto('licences').values(row).execute();
    await this.audit.record(actor, {
      action: isFounder ? 'licence.issued_founder' : 'licence.issued',
      targetType: 'licence',
      targetId: row.id,
      metadata: { type: row.type, plan, maxDevices: row.max_devices, expiresAt, assignedUserId: userId, issuedToEmail: row.issued_to_email, keyHint: row.key_hint },
    });
    return { key, licence: await this.toDTO(row) };
  }

  // -------------------------------------------------------------- activation

  async activate(
    actor: AuditActor & { userId: string },
    userEmail: string,
    emailVerified: boolean,
    rawKey: string,
    installationHash: string | null,
    device: { label: string; platform: string | null },
  ): Promise<LicenceStatusDTO> {
    if (!installationHash) throw new AppError('INSTALLATION_REQUIRED', 'This installation has no valid installation identifier.');
    const normalised = normaliseLicenceKey(rawKey);
    const invalid = async (reason: string) => {
      await this.audit.record(actor, { action: 'licence.activation_rejected', targetType: 'licence', metadata: { reason } });
    };
    if (!normalised) {
      await invalid('malformed');
      throw new AppError('LICENCE_INVALID', 'Licence key format is invalid.');
    }
    const licence = await this.db.selectFrom('licences').selectAll().where('key_hash', '=', this.hash(normalised)).executeTakeFirst();
    if (!licence) {
      await invalid('unknown_key');
      throw new AppError('LICENCE_INVALID', 'Licence key was not recognised.');
    }
    this.assertUsable(licence);
    if (licence.user_id && licence.user_id !== actor.userId) {
      await invalid('assigned_to_other');
      throw new AppError('LICENCE_ASSIGNED_TO_OTHER', 'This licence is assigned to a different account.');
    }
    if (!licence.user_id && licence.issued_to_email && licence.issued_to_email !== userEmail.toLowerCase()) {
      await invalid('email_mismatch');
      throw new AppError('LICENCE_ASSIGNED_TO_OTHER', 'This licence was issued to a different email address.');
    }
    // Binding a licence by email must prove the account owns that email address (prevents
    // someone registering the licensee's email first). Enforced whenever email verification is available.
    const mustVerify = this.config.REQUIRE_EMAIL_VERIFICATION || (!licence.user_id && !!licence.issued_to_email && this.config.EMAIL_PROVIDER !== 'none');
    if (mustVerify && !emailVerified) {
      await invalid('email_not_verified');
      throw new AppError('EMAIL_NOT_VERIFIED', 'Verify your email address (Settings → Account) before activating this licence.');
    }

    await this.db.transaction().execute(async (trx) => {
      // PostgreSQL: lock the licence row so concurrent activations cannot exceed max_devices.
      // (SQLite serialises write transactions on its single connection.)
      if (isPostgres(this.db)) await trx.selectFrom('licences').select('id').where('id', '=', licence.id).forUpdate().execute();
      if (!licence.user_id) {
        // Bind the licence to this account. Conditional update prevents two accounts racing for the same key.
        const res = await trx
          .updateTable('licences')
          .set({ user_id: actor.userId, updated_at: nowIso() })
          .where('id', '=', licence.id)
          .where('user_id', 'is', null)
          .executeTakeFirst();
        if (Number(res.numUpdatedRows) !== 1) throw new AppError('LICENCE_ASSIGNED_TO_OTHER', 'This licence was just claimed by another account.');
      }
      const existing = await trx
        .selectFrom('licence_activations')
        .selectAll()
        .where('licence_id', '=', licence.id)
        .where('installation_hash', '=', installationHash)
        .executeTakeFirst();
      const now = nowIso();
      if (existing && !existing.deactivated_at) {
        await trx.updateTable('licence_activations').set({ last_seen_at: now, device_label: device.label }).where('id', '=', existing.id).execute();
        return;
      }
      const active = await trx
        .selectFrom('licence_activations')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('licence_id', '=', licence.id)
        .where('deactivated_at', 'is', null)
        .executeTakeFirstOrThrow();
      if (Number(active.n) >= licence.max_devices) {
        throw new AppError('DEVICE_LIMIT_REACHED', `This licence is already active on ${licence.max_devices} device(s). Deactivate a device or contact support.`);
      }
      if (existing) {
        await trx
          .updateTable('licence_activations')
          .set({ deactivated_at: null, activated_at: now, last_seen_at: now, device_label: device.label, platform: device.platform, user_id: actor.userId })
          .where('id', '=', existing.id)
          .execute();
      } else {
        await trx
          .insertInto('licence_activations')
          .values({
            id: uuid(),
            licence_id: licence.id,
            user_id: actor.userId,
            installation_hash: installationHash,
            device_label: device.label,
            platform: device.platform,
            activated_at: now,
            last_seen_at: now,
            deactivated_at: null,
          })
          .execute();
      }
    });

    await this.audit.record(actor, { action: 'licence.device_activated', targetType: 'licence', targetId: licence.id, metadata: { device: device.label, platform: device.platform } });
    return this.statusFor(actor.userId, installationHash);
  }

  private assertUsable(l: LicencesTable) {
    if (l.status === 'REVOKED') throw new AppError('LICENCE_REVOKED', 'This licence has been revoked.');
    if (l.status === 'SUSPENDED') throw new AppError('LICENCE_SUSPENDED', 'This licence is suspended.');
    if (isExpired(l)) throw new AppError('LICENCE_EXPIRED', 'This licence has expired.');
  }

  async deactivateActivation(actor: AuditActor, activationId: string, ownerUserId?: string) {
    let q = this.db.selectFrom('licence_activations').selectAll().where('id', '=', activationId);
    if (ownerUserId) q = q.where('user_id', '=', ownerUserId);
    const act = await q.executeTakeFirst();
    if (!act) throw new AppError('NOT_FOUND', 'Device activation not found.');
    await this.db.updateTable('licence_activations').set({ deactivated_at: nowIso() }).where('id', '=', activationId).execute();
    await this.audit.record(actor, { action: 'licence.device_deactivated', targetType: 'licence', targetId: act.licence_id, metadata: { activationId } });
  }

  // ------------------------------------------------------------ entitlement

  private async primaryLicence(userId: string): Promise<LicencesTable | undefined> {
    const rows = await this.db.selectFrom('licences').selectAll().where('user_id', '=', userId).execute();
    const score = (l: LicencesTable) => (l.status === 'ACTIVE' && !isExpired(l) ? 2 : 0) + (l.expires_at === null ? 1 : 0);
    return rows.sort((a, b) => score(b) - score(a) || b.issued_at.localeCompare(a.issued_at))[0];
  }

  async statusFor(userId: string, installationHash: string | null, staff = false): Promise<LicenceStatusDTO> {
    const licence = await this.primaryLicence(userId);
    if (!licence) return { state: staff ? 'STAFF' : 'NO_LICENCE', licence: null, activations: [], entitlements: staff ? [...ENTITLEMENTS] : [] };
    const activations = await this.db
      .selectFrom('licence_activations')
      .selectAll()
      .where('licence_id', '=', licence.id)
      .orderBy('activated_at', 'desc')
      .execute();
    const dto = await this.toDTO(licence);
    const current = installationHash ? activations.find((a) => a.installation_hash === installationHash && !a.deactivated_at) : undefined;
    let state: LicenceState;
    if (licence.status === 'REVOKED') state = 'REVOKED';
    else if (licence.status === 'SUSPENDED') state = 'SUSPENDED';
    else if (isExpired(licence)) state = 'EXPIRED';
    else if (!current) state = 'DEVICE_NOT_ACTIVATED';
    else state = 'ACTIVE';
    if (staff && state !== 'ACTIVE') state = 'STAFF';
    if (current && Date.now() - Date.parse(current.last_seen_at) > 5 * 60_000) {
      await this.db.updateTable('licence_activations').set({ last_seen_at: nowIso() }).where('id', '=', current.id).execute();
    }
    return {
      state,
      licence: dto,
      activations: activations.map((a) => this.activationDTO(a, installationHash)),
      entitlements: state === 'ACTIVE' ? dto.entitlements : staff ? [...ENTITLEMENTS] : [],
    };
  }

  /** Throws the precise licence error when the caller may not use `feature` from this installation. */
  async assertEntitled(userId: string, installationHash: string | null, feature: Entitlement, staff: boolean): Promise<void> {
    if (staff) return; // CodePhantom/ADMIN staff operate the platform without a customer licence.
    const s = await this.statusFor(userId, installationHash);
    switch (s.state) {
      case 'NO_LICENCE':
        throw new AppError('LICENCE_REQUIRED', 'An active DEMIGOD licence is required.');
      case 'REVOKED':
        throw new AppError('LICENCE_REVOKED', 'Your DEMIGOD licence has been revoked.');
      case 'SUSPENDED':
        throw new AppError('LICENCE_SUSPENDED', 'Your DEMIGOD licence is suspended.');
      case 'EXPIRED':
        throw new AppError('LICENCE_EXPIRED', 'Your DEMIGOD licence has expired.');
      case 'DEVICE_NOT_ACTIVATED':
        if (!installationHash) throw new AppError('INSTALLATION_REQUIRED', 'This installation is not identified.');
        throw new AppError('DEVICE_NOT_ACTIVATED', 'This device is not activated on your licence.');
      default:
        if (!s.entitlements.includes(feature)) throw new AppError('ENTITLEMENT_MISSING', `Your licence does not include ${feature.replace('_', ' ')}.`);
    }
  }

  // ------------------------------------------------------------------ admin

  async list(opts: { limit: number; offset: number; status?: string; type?: string; q?: string }) {
    let q = this.db.selectFrom('licences').leftJoin('users', 'users.id', 'licences.user_id').selectAll('licences').select('users.email as user_email');
    if (opts.status) q = q.where('licences.status', '=', opts.status);
    if (opts.type) q = q.where('licences.type', '=', opts.type);
    if (opts.q) {
      const like = `%${opts.q.toLowerCase()}%`;
      q = q.where((eb) => eb.or([eb('users.email', 'like', like), eb('licences.issued_to_email', 'like', like), eb('licences.key_hint', '=', opts.q!.toUpperCase())]));
    }
    const rows = await q.orderBy('licences.issued_at', 'desc').limit(opts.limit).offset(opts.offset).execute();
    return Promise.all(rows.map((r) => this.toDTO(r, r.user_email)));
  }

  async get(id: string) {
    const l = await this.db.selectFrom('licences').selectAll().where('id', '=', id).executeTakeFirst();
    if (!l) throw new AppError('NOT_FOUND', 'Licence not found.');
    const activations = await this.db.selectFrom('licence_activations').selectAll().where('licence_id', '=', id).orderBy('activated_at', 'desc').execute();
    return { licence: await this.toDTO(l), activations: activations.map((a) => this.activationDTO(a, null)) };
  }

  async setStatus(actor: AuditActor, id: string, status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED', reason: string) {
    const l = await this.db.selectFrom('licences').selectAll().where('id', '=', id).executeTakeFirst();
    if (!l) throw new AppError('NOT_FOUND', 'Licence not found.');
    if (l.status === 'REVOKED' && status !== 'REVOKED') throw new AppError('CONFLICT', 'Revoked licences cannot be reinstated; issue a new licence.');
    const now = nowIso();
    await this.db
      .updateTable('licences')
      .set({ status, status_reason: reason, revoked_at: status === 'REVOKED' ? now : l.revoked_at, updated_at: now })
      .where('id', '=', id)
      .execute();
    const action = status === 'REVOKED' ? 'licence.revoked' : status === 'SUSPENDED' ? 'licence.suspended' : 'licence.reinstated';
    await this.audit.record(actor, { action, targetType: 'licence', targetId: id, metadata: { reason, previous: l.status } });
    return this.get(id);
  }

  async resetActivations(actor: AuditActor, id: string, reason: string) {
    await this.get(id);
    const res = await this.db
      .updateTable('licence_activations')
      .set({ deactivated_at: nowIso() })
      .where('licence_id', '=', id)
      .where('deactivated_at', 'is', null)
      .executeTakeFirst();
    await this.audit.record(actor, { action: 'licence.activations_reset', targetType: 'licence', targetId: id, metadata: { reason, deactivated: Number(res.numUpdatedRows) } });
    return this.get(id);
  }

  async update(actor: AuditActor, id: string, patch: { maxDevices?: number; expiresAt?: string | null; notes?: string | null; entitlements?: Entitlement[]; assignToUserId?: string | null }) {
    const { licence } = await this.get(id);
    const set: Partial<LicencesTable> = { updated_at: nowIso() };
    if (patch.maxDevices !== undefined) set.max_devices = patch.maxDevices;
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.entitlements) set.entitlements = JSON.stringify([...new Set(patch.entitlements)]);
    if (patch.expiresAt !== undefined) {
      if (licence.plan === 'LIFETIME' && patch.expiresAt !== null) throw new AppError('VALIDATION_FAILED', 'Lifetime licences do not expire.');
      set.expires_at = patch.expiresAt ? new Date(patch.expiresAt).toISOString() : null;
      if (licence.plan === 'SUBSCRIPTION' && !set.expires_at) throw new AppError('VALIDATION_FAILED', 'Subscription licences require an expiry date.');
    }
    if (patch.assignToUserId !== undefined) {
      if (patch.assignToUserId) {
        const u = await this.db.selectFrom('users').select('id').where('id', '=', patch.assignToUserId).executeTakeFirst();
        if (!u) throw new AppError('NOT_FOUND', 'User not found.');
      }
      set.user_id = patch.assignToUserId;
    }
    await this.db.updateTable('licences').set(set).where('id', '=', id).execute();
    await this.audit.record(actor, { action: 'licence.updated', targetType: 'licence', targetId: id, metadata: patch as Record<string, unknown> });
    return this.get(id);
  }

  async counts() {
    const rows = await this.db.selectFrom('licences').select(['status', 'type', (eb) => eb.fn.countAll<number>().as('n')]).groupBy(['status', 'type']).execute();
    return rows.map((r) => ({ status: r.status, type: r.type, count: Number(r.n) }));
  }

  // ------------------------------------------------------------ serialisers

  private async toDTO(l: LicencesTable, userEmail?: string | null): Promise<LicenceDTO> {
    const active = await this.db
      .selectFrom('licence_activations')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('licence_id', '=', l.id)
      .where('deactivated_at', 'is', null)
      .executeTakeFirstOrThrow();
    return {
      id: l.id,
      keyHint: l.key_hint,
      type: l.type as LicenceType,
      plan: l.plan as LicencePlan,
      status: l.status as LicenceDTO['status'],
      issuer: l.issuer,
      issuedAt: l.issued_at,
      expiresAt: l.expires_at,
      maxDevices: l.max_devices,
      entitlements: parseJson<Entitlement[]>(l.entitlements, []),
      commercialRedistribution: l.commercial_redistribution === 1,
      userId: l.user_id,
      userEmail: userEmail ?? undefined,
      issuedToEmail: l.issued_to_email,
      activeDevices: Number(active.n),
      notes: l.notes,
    };
  }

  private activationDTO(
    a: { id: string; licence_id: string; installation_hash: string; device_label: string; platform: string | null; activated_at: string; last_seen_at: string; deactivated_at: string | null },
    currentInstallation: string | null,
  ): ActivationDTO {
    return {
      id: a.id,
      licenceId: a.licence_id,
      deviceLabel: a.device_label,
      platform: a.platform,
      activatedAt: a.activated_at,
      lastSeenAt: a.last_seen_at,
      deactivatedAt: a.deactivated_at,
      current: !!currentInstallation && a.installation_hash === currentInstallation && !a.deactivated_at,
    };
  }
}
