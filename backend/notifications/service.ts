import type { NotificationDTO, SignalDTO } from '../../shared/api-types';
import { userSettingsSchema, type UserSettings } from '../../shared/schemas';
import type { DB } from '../db/database';
import type { EmailSender } from '../email/service';
import type { NotificationsTable } from '../db/schema';
import type { Logger } from '../logger';
import { nowIso, parseJson, uuid } from '../util';

export type NotificationType = NotificationDTO['type'];

export interface NotificationMessage {
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  url?: string;
}

/** A delivery channel. In-app is always available; push and future external channels plug in here. */
export interface NotificationChannel {
  readonly id: string;
  readonly configured: boolean;
  deliver(userId: string, message: NotificationMessage, settings: UserSettings): Promise<void>;
}

export class PushSubscriptionStore {
  constructor(private readonly db: DB) {}

  async save(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    const now = nowIso();
    await this.db
      .insertInto('push_subscriptions')
      .values({ id: uuid(), user_id: userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, created_at: now })
      .onConflict((oc) => oc.column('endpoint').doUpdateSet({ user_id: userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth }))
      .execute();
  }

  async remove(userId: string, endpoint: string) {
    await this.db.deleteFrom('push_subscriptions').where('user_id', '=', userId).where('endpoint', '=', endpoint).execute();
  }

  async removeByEndpoint(endpoint: string) {
    await this.db.deleteFrom('push_subscriptions').where('endpoint', '=', endpoint).execute();
  }

  async forUser(userId: string) {
    return this.db.selectFrom('push_subscriptions').selectAll().where('user_id', '=', userId).execute();
  }
}

type WebPushLike = {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, opts?: { TTL?: number }): Promise<unknown>;
};

/** Web Push (VAPID) channel — works for installed PWAs on Android, desktop, and iOS 16.4+ home-screen apps. */
export class WebPushChannel implements NotificationChannel {
  readonly id = 'web-push';
  readonly configured: boolean;

  constructor(
    private readonly store: PushSubscriptionStore,
    private readonly logger: Logger,
    private readonly webpush: WebPushLike | null,
    vapid: { publicKey: string; privateKey: string; subject: string },
  ) {
    this.configured = !!(webpush && vapid.publicKey && vapid.privateKey);
    if (this.configured) webpush!.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }

  async deliver(userId: string, message: NotificationMessage, settings: UserSettings) {
    if (!this.configured || !settings.notifications.push) return;
    const subs = await this.store.forUser(userId);
    const payload = JSON.stringify({ title: message.title, body: message.body, url: message.url ?? '/notifications', tag: message.data?.signalId ?? undefined });
    await Promise.all(
      subs.map(async (s) => {
        try {
          await this.webpush!.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 });
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) await this.store.removeByEndpoint(s.endpoint);
          else this.logger.warn('push.delivery_failed', { status });
        }
      }),
    );
  }
}

/**
 * Email channel. Sends only to VERIFIED addresses of users who opted in (Settings → Notifications).
 * Never includes secrets; links point back to the app where access is re-checked.
 */
export class EmailNotificationChannel implements NotificationChannel {
  readonly id = 'email';
  constructor(
    private readonly db: DB,
    private readonly email: EmailSender,
    private readonly logger: Logger,
    private readonly appUrl: string,
  ) {}

  get configured() {
    return this.email.configured;
  }

  async deliver(userId: string, message: NotificationMessage, settings: UserSettings) {
    if (!this.email.configured || !settings.notifications.email) return;
    const user = await this.db.selectFrom('users').select(['email', 'email_verified_at', 'disabled']).where('id', '=', userId).executeTakeFirst();
    if (!user || user.disabled === 1 || !user.email_verified_at) return;
    const link = message.url ? `\n\nOpen in DEMIGOD: ${this.appUrl.replace(/\/$/, '')}${message.url}` : '';
    try {
      await this.email.send({ to: user.email, subject: message.title, text: `${message.body}${link}\n\nManage notifications in DEMIGOD → Settings.\nDEMIGOD AI — Produced & Licensed by CodePhantom Technologies` });
    } catch (e) {
      this.logger.warn('notification.email_failed', { error: (e as Error).message });
    }
  }
}

const TYPE_PREF: Record<NotificationType, keyof UserSettings['notifications'] | null> = {
  SIGNAL: 'signals',
  EXECUTION: 'execution',
  SYSTEM: 'system',
  LICENCE: null, // licence notices are always delivered
};

export function formatSignalNotification(s: Pick<SignalDTO, 'id' | 'symbol' | 'timeframe' | 'direction' | 'entry' | 'stopLoss' | 'takeProfits' | 'riskReward' | 'strategyVersion' | 'source'>): NotificationMessage {
  const fmt = (n: number | null | undefined) => (n === null || n === undefined ? '—' : String(n));
  const lines = [
    `${s.symbol} — ${s.timeframe}`,
    `${s.direction} candidate`,
    '',
    `Entry: ${fmt(s.entry)}`,
    `SL: ${fmt(s.stopLoss)}`,
    `TP: ${s.takeProfits.length ? s.takeProfits.join(' / ') : '—'}`,
    `R:R: ${s.riskReward ? `1:${s.riskReward.toFixed(2)}` : '—'}`,
    '',
    `Strategy: ${s.strategyVersion ?? s.source}`,
    '',
    'Review setup',
  ];
  return { type: 'SIGNAL', title: 'DEMIGOD SIGNAL', body: lines.join('\n'), data: { signalId: s.id }, url: `/signals/${s.id}` };
}

/** Backend-originated notifications: persisted in-app, then fanned out to configured channels. */
export class NotificationService {
  constructor(
    private readonly db: DB,
    private readonly logger: Logger,
    private readonly channels: NotificationChannel[],
  ) {}

  channelStatus() {
    return this.channels.map((c) => ({ id: c.id, configured: c.configured }));
  }

  private async settingsFor(userId: string): Promise<UserSettings> {
    const row = await this.db.selectFrom('user_settings').select('data').where('user_id', '=', userId).executeTakeFirst();
    return userSettingsSchema.parse(parseJson(row?.data, {}));
  }

  async notify(userId: string, message: NotificationMessage): Promise<NotificationsTable | null> {
    const settings = await this.settingsFor(userId);
    const pref = TYPE_PREF[message.type];
    if (pref && !settings.notifications[pref]) return null;
    let row: NotificationsTable | null = null;
    if (settings.notifications.inApp || message.type === 'LICENCE') {
      row = { id: uuid(), user_id: userId, type: message.type, title: message.title, body: message.body, data: message.data ? JSON.stringify(message.data) : null, read_at: null, created_at: nowIso() };
      await this.db.insertInto('notifications').values(row).execute();
    }
    for (const ch of this.channels) {
      try {
        await ch.deliver(userId, message, settings);
      } catch (e) {
        this.logger.warn('notification.channel_failed', { channel: ch.id, error: (e as Error).message });
      }
    }
    return row;
  }

  async list(userId: string, opts: { limit: number; unreadOnly?: boolean }) {
    let q = this.db.selectFrom('notifications').selectAll().where('user_id', '=', userId).orderBy('created_at', 'desc').limit(opts.limit);
    if (opts.unreadOnly) q = q.where('read_at', 'is', null);
    const rows = await q.execute();
    const unread = await this.db
      .selectFrom('notifications')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('user_id', '=', userId)
      .where('read_at', 'is', null)
      .executeTakeFirstOrThrow();
    return { items: rows.map(toNotificationDTO), unread: Number(unread.n) };
  }

  async markRead(userId: string, ids: string[] | 'all') {
    let q = this.db.updateTable('notifications').set({ read_at: nowIso() }).where('user_id', '=', userId).where('read_at', 'is', null);
    if (ids !== 'all') q = q.where('id', 'in', ids.length ? ids : ['__none__']);
    await q.execute();
  }
}

export const toNotificationDTO = (r: NotificationsTable): NotificationDTO => ({
  id: r.id,
  type: r.type as NotificationType,
  title: r.title,
  body: r.body,
  data: parseJson(r.data, null),
  readAt: r.read_at,
  createdAt: r.created_at,
});
