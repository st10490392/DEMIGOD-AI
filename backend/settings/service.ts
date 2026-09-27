import { userSettingsSchema, type UserSettings } from '../../shared/schemas';
import type { DB } from '../db/database';
import { AppError } from '../errors';
import type { FlagService } from '../flags/service';
import { nowIso, parseJson } from '../util';

export class SettingsService {
  constructor(
    private readonly db: DB,
    private readonly flags: FlagService,
  ) {}

  async get(userId: string): Promise<UserSettings> {
    const row = await this.db.selectFrom('user_settings').select('data').where('user_id', '=', userId).executeTakeFirst();
    const parsed = userSettingsSchema.safeParse(parseJson(row?.data, {}));
    return parsed.success ? parsed.data : userSettingsSchema.parse({});
  }

  async update(userId: string, patch: unknown): Promise<UserSettings> {
    const current = await this.get(userId);
    const merged = deepMerge(current, patch);
    const parsed = userSettingsSchema.safeParse(merged);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Invalid settings.', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    // AUTO mode can only be selected when the server permits it. It is re-checked at execution time too.
    if (parsed.data.analysisMode === 'AUTO' && current.analysisMode !== 'AUTO' && !(await this.flags.isEnabled('AUTO_MODE_ENABLED'))) {
      throw new AppError('AUTO_MODE_DISABLED', 'AUTO mode is disabled on this server.');
    }
    const data = JSON.stringify(parsed.data);
    const now = nowIso();
    await this.db
      .insertInto('user_settings')
      .values({ user_id: userId, data, updated_at: now })
      .onConflict((oc) => oc.column('user_id').doUpdateSet({ data, updated_at: now }))
      .execute();
    return parsed.data;
  }

  async usersWithAutoScan(): Promise<{ userId: string; settings: UserSettings }[]> {
    const rows = await this.db.selectFrom('user_settings').innerJoin('users', 'users.id', 'user_settings.user_id').select(['user_settings.user_id', 'user_settings.data']).where('users.disabled', '=', 0).execute();
    return rows
      .map((r) => ({ userId: r.user_id, settings: userSettingsSchema.safeParse(parseJson(r.data, {})) }))
      .filter((r) => r.settings.success && r.settings.data.autoScan)
      .map((r) => ({ userId: r.userId, settings: (r.settings as { data: UserSettings }).data }));
  }
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (typeof base !== 'object' || base === null || Array.isArray(base) || typeof patch !== 'object' || patch === null || Array.isArray(patch)) return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = deepMerge(out[k], v);
  }
  return out;
}
