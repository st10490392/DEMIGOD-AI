import { PRODUCER_NAME } from '../../shared/domain';
import type { AIProvider, ChatTurn } from '../ai/provider';
import type { DB } from '../db/database';
import { AppError } from '../errors';
import type { FlagService } from '../flags/service';
import type { MarketDataService } from '../market-data/service';
import type { SignalService } from '../signals/service';
import type { StrategyRegistry } from '../strategy/registry';
import { nowIso, uuid } from '../util';

const MAX_HISTORY_TURNS = 20;

/**
 * Builds DEMI's grounding context strictly from data the server actually holds.
 * DEMI is told explicitly what it does NOT have (e.g. live prices) so it cannot claim it.
 */
export class DemiContextBuilder {
  constructor(
    private readonly signals: SignalService,
    private readonly strategies: StrategyRegistry,
    private readonly marketData: MarketDataService,
    private readonly db: DB,
  ) {}

  async build(userId: string, focusSignalId?: string): Promise<string> {
    const strat = this.strategies.active;
    const recent = await this.signals.list(userId, { limit: 10 });
    const lines: string[] = [];
    lines.push(`Current UTC time: ${new Date().toISOString()}`);
    lines.push(
      `Active deterministic strategy: ${strat.name} (${strat.version})${strat.placeholder ? ' — PLACEHOLDER: the final DEMIGOD strategy has NOT been integrated; it produces no trade setups.' : ''}`,
    );
    lines.push(
      this.marketData.configured
        ? `Market data provider configured: ${this.marketData.provider.id}. You have NOT been given any live prices in this conversation unless they appear below.`
        : 'Market data: NOT CONFIGURED. You have NO live or recent prices. Never state or estimate current prices.',
    );
    if (focusSignalId) {
      const s = this.signals.toDTO(await this.signals.get(userId, focusSignalId));
      lines.push('', 'FOCUS SIGNAL (the user is asking about this one):', JSON.stringify(s, null, 1));
      const review = await this.db.selectFrom('signal_reviews').selectAll().where('signal_id', '=', focusSignalId).orderBy('created_at', 'desc').executeTakeFirst();
      if (review) lines.push(`Latest advisory AI review (${review.created_at}, ${review.model}, data: ${review.data_used}): ${review.verdict} — ${review.summary}`);
    }
    if (recent.length) {
      lines.push('', "User's most recent DEMIGOD signals (from the DEMIGOD database):");
      for (const r of recent.map((x) => this.signals.toDTO(x))) {
        lines.push(
          `- ${r.detectedAt} ${r.symbol} ${r.timeframe} ${r.direction} source=${r.source} strategy=${r.strategyVersion ?? 'n/a'} entry=${r.entry ?? '—'} SL=${r.stopLoss ?? '—'} TP=${r.takeProfits.join('/') || '—'} R:R=${r.riskReward ?? '—'} status=${r.status} outcome=${r.outcome ?? 'not recorded'}`,
        );
      }
    } else {
      lines.push('', 'The user has no DEMIGOD signals recorded yet.');
    }
    return lines.join('\n');
  }
}

const SYSTEM_PROMPT = `You are DEMI, the trading assistant inside DEMIGOD AI (technology by ${PRODUCER_NAME}).

You help users understand trading concepts, DEMIGOD signals, risk management and their own signal history.

Hard rules:
- Ground every statement about the user's signals in the DEMIGOD CONTEXT block. If something is not there, say you do not have it.
- You do not have live market data unless it is explicitly present in the context. Never invent or estimate current prices.
- Never promise or imply guaranteed profits. Trading involves substantial risk of loss.
- Do not describe the final DEMIGOD strategy's rules: if the context marks the strategy as a placeholder, say the strategy has not been integrated yet.
- AI chart analyses are separate from the deterministic DEMIGOD strategy — keep them distinct when explaining.
- You cannot place, modify or close trades. Direct users to the Signals screen, where execution requires explicit approval.
- Be concise and practical. Use plain text with short lists where helpful.`;

export class DemiService {
  constructor(
    private readonly db: DB,
    private readonly ai: AIProvider,
    private readonly flags: FlagService,
    private readonly context: DemiContextBuilder,
  ) {}

  async listConversations(userId: string) {
    const rows = await this.db.selectFrom('conversations').selectAll().where('user_id', '=', userId).orderBy('updated_at', 'desc').limit(50).execute();
    return rows.map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at }));
  }

  async getConversation(userId: string, id: string) {
    const conv = await this.db.selectFrom('conversations').selectAll().where('id', '=', id).where('user_id', '=', userId).executeTakeFirst();
    if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found.');
    const messages = await this.db.selectFrom('conversation_messages').selectAll().where('conversation_id', '=', id).orderBy('created_at', 'asc').execute();
    return {
      id: conv.id,
      title: conv.title,
      createdAt: conv.created_at,
      updatedAt: conv.updated_at,
      messages: messages.map((m) => ({ id: m.id, role: m.role as 'user' | 'assistant', content: m.content, provider: m.provider, model: m.model, createdAt: m.created_at })),
    };
  }

  async deleteConversation(userId: string, id: string) {
    const res = await this.db.deleteFrom('conversations').where('id', '=', id).where('user_id', '=', userId).executeTakeFirst();
    if (Number(res.numDeletedRows) === 0) throw new AppError('NOT_FOUND', 'Conversation not found.');
  }

  /** Sends a message. Nothing is persisted if the provider fails — no canned fallback answers. */
  async send(userId: string, input: { conversationId?: string; content: string; signalId?: string }) {
    await this.flags.require('DEMI_ENABLED', 'DEMI is disabled on this server.');
    let conversationId = input.conversationId;
    let history: ChatTurn[] = [];
    if (conversationId) {
      const conv = await this.getConversation(userId, conversationId);
      history = conv.messages.slice(-MAX_HISTORY_TURNS).map((m) => ({ role: m.role, content: m.content }));
    }
    const ctx = await this.context.build(userId, input.signalId);
    const completion = await this.ai.chat({
      system: `${SYSTEM_PROMPT}\n\n<DEMIGOD_CONTEXT>\n${ctx}\n</DEMIGOD_CONTEXT>`,
      messages: [...history, { role: 'user', content: input.content }],
    });

    const now = nowIso();
    await this.db.transaction().execute(async (trx) => {
      if (!conversationId) {
        conversationId = uuid();
        await trx
          .insertInto('conversations')
          .values({ id: conversationId, user_id: userId, title: input.content.slice(0, 60), created_at: now, updated_at: now })
          .execute();
      } else {
        await trx.updateTable('conversations').set({ updated_at: now }).where('id', '=', conversationId).execute();
      }
      await trx
        .insertInto('conversation_messages')
        .values([
          { id: uuid(), conversation_id: conversationId, role: 'user', content: input.content, provider: null, model: null, created_at: now },
          { id: uuid(), conversation_id: conversationId, role: 'assistant', content: completion.text, provider: completion.provider, model: completion.model, created_at: new Date(Date.parse(now) + 1).toISOString() },
        ])
        .execute();
    });
    return { conversationId: conversationId!, reply: completion.text, provider: completion.provider, model: completion.model };
  }
}
