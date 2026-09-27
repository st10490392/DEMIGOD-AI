import { afterEach, describe, expect, it } from 'vitest';
import { formatSignalNotification } from '../backend/notifications/service';
import { createTestApp, FakeAIProvider, licensedUser, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

describe('DEMI assistant', () => {
  it('returns AI_PROVIDER_UNAVAILABLE instead of a canned answer and persists nothing', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const res = await u.c.post('/api/demi/messages', { content: 'Why was my last setup detected?' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_PROVIDER_UNAVAILABLE');
    expect((await u.c.get('/api/demi/conversations')).body.items).toHaveLength(0);
  });

  it('grounds replies in stored signals, states that live data is absent, and persists the conversation', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push('First answer', 'Second answer');
    t = await createTestApp({}, { aiProvider: ai });
    const u = await licensedUser(t);
    const sig = await u.c.post('/api/signals/manual', { symbol: 'NAS100', timeframe: 'M15', direction: 'BUY', entry: 20000, stopLoss: 19950, takeProfits: [20100] });
    const first = await u.c.post('/api/demi/messages', { content: 'Explain this setup', signalId: sig.body.id });
    expect(first.status).toBe(200);
    expect(first.body.reply).toBe('First answer');
    expect(ai.lastSystem).toMatch(/Market data: NOT CONFIGURED/);
    expect(ai.lastSystem).toMatch(/PLACEHOLDER/);
    expect(ai.lastSystem).toContain('NAS100');
    expect(ai.lastSystem).toContain('FOCUS SIGNAL');

    const second = await u.c.post('/api/demi/messages', { conversationId: first.body.conversationId, content: 'And the risk?' });
    expect(second.body.conversationId).toBe(first.body.conversationId);
    const conv = await u.c.get(`/api/demi/conversations/${first.body.conversationId}`);
    expect(conv.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(conv.body.messages[1].model).toBe('fake-model-1');
  });

  it("cannot read another user's conversation", async () => {
    const ai = new FakeAIProvider();
    t = await createTestApp({}, { aiProvider: ai });
    const a = await licensedUser(t);
    const b = await licensedUser(t);
    const conv = await a.c.post('/api/demi/messages', { content: 'hello' });
    expect((await b.c.get(`/api/demi/conversations/${conv.body.conversationId}`)).status).toBe(404);
  });
});

describe('history', () => {
  it('lists scans and signals with versions and reasons, and records user outcomes without fabricating them', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const s = await u.c.post('/api/signals/manual', { symbol: 'XAUUSD', timeframe: 'H4', direction: 'SELL', entry: 2400, stopLoss: 2420, takeProfits: [2360], note: 'Weekly supply' });
    await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' }); // fails: no market data

    const signals = (await u.c.get('/api/signals')).body.items;
    expect(signals).toHaveLength(1);
    expect(signals[0].outcome).toBeNull();
    expect(signals[0].setupReasons).toEqual(['Weekly supply']);

    const scans = (await u.c.get('/api/scans')).body.items;
    expect(scans[0].strategyVersion).toBe('0.0.0-placeholder');
    expect(scans[0].outcome).toBe('FAILED');

    const rec = await u.c.post(`/api/signals/${s.body.id}/outcome`, { outcome: 'LOSS', resultR: -1, note: 'stopped out' });
    expect(rec.body.outcome).toBe('LOSS');
    expect(rec.body.outcomeSource).toBe('USER_RECORDED');

    expect((await u.c.get('/api/signals?source=MANUAL')).body.items).toHaveLength(1);
    expect((await u.c.get('/api/signals?source=STRATEGY')).body.items).toHaveLength(0);
    expect((await u.c.get('/api/scans?outcome=FAILED')).body.items).toHaveLength(1);
  });

  it('enforces the signal lifecycle', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const s = await u.c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'H1', direction: 'BUY', entry: 1.1, stopLoss: 1.09, takeProfits: [1.12] });
    expect((await u.c.post(`/api/signals/${s.body.id}/approve`)).body.status).toBe('APPROVED');
    expect((await u.c.post(`/api/signals/${s.body.id}/reject`)).body.error.code).toBe('CONFLICT');
    expect((await u.c.post(`/api/signals/${s.body.id}/cancel`)).body.status).toBe('CANCELLED');
  });

  it('expires open signals past their expiry', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const s = await u.c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'H1', direction: 'BUY', entry: 1.1, stopLoss: 1.09, takeProfits: [1.12] });
    await t.ctx.db.updateTable('signals').set({ expires_at: new Date(Date.now() - 1).toISOString() }).where('id', '=', s.body.id).execute();
    expect(await t.ctx.signals.expireStale()).toBe(1);
    expect((await u.c.get(`/api/signals/${s.body.id}`)).body.status).toBe('EXPIRED');
  });
});

describe('notifications', () => {
  it('formats the DEMIGOD signal notification', () => {
    const n = formatSignalNotification({ id: 'x', symbol: 'NAS100', timeframe: 'M15', direction: 'BUY', entry: 20000, stopLoss: 19950, takeProfits: [20100, 20200], riskReward: 2, strategyVersion: 'DEMIGOD-SDCRT-v1.0', source: 'STRATEGY' });
    expect(n.title).toBe('DEMIGOD SIGNAL');
    expect(n.body).toBe(['NAS100 — M15', 'BUY candidate', '', 'Entry: 20000', 'SL: 19950', 'TP: 20100 / 20200', 'R:R: 1:2.00', '', 'Strategy: DEMIGOD-SDCRT-v1.0', '', 'Review setup'].join('\n'));
    expect(n.url).toBe('/signals/x');
  });

  it('respects preferences and supports mark-as-read', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    await t.ctx.notifications.notify(u.userId, { type: 'SYSTEM', title: 'A', body: 'a' });
    await u.c.put('/api/settings', { notifications: { system: false } });
    await t.ctx.notifications.notify(u.userId, { type: 'SYSTEM', title: 'B', body: 'b' });
    const list = await u.c.get('/api/notifications');
    expect(list.body.items.map((n: { title: string }) => n.title)).toEqual(['A']);
    expect(list.body.unread).toBe(1);
    await u.c.post('/api/notifications/read', { ids: 'all' });
    expect((await u.c.get('/api/notifications')).body.unread).toBe(0);
  });

  it('refuses push subscription when VAPID is not configured', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const res = await u.c.post('/api/push/subscribe', { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'x', auth: 'y' } });
    expect(res.body.error.code).toBe('FEATURE_DISABLED');
  });
});
