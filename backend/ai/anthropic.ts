import Anthropic from '@anthropic-ai/sdk';
import { AppError } from '../errors';
import type { AICompletion, AIProvider, ChatTurn, ImageInput } from './provider';

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  refusalFallback: boolean;
  timeoutMs: number;
  client?: Anthropic;
}

/** Claude provider via the official Anthropic SDK. The API key never leaves the server. */
export class AnthropicProvider implements AIProvider {
  readonly id = 'anthropic';
  readonly model: string;
  readonly configured: boolean;
  private readonly client: Anthropic;

  constructor(private readonly opts: AnthropicOptions) {
    this.model = opts.model;
    this.configured = opts.apiKey.length > 0 || !!opts.client;
    this.client = opts.client ?? new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs, maxRetries: 2 });
  }

  private async send(system: string, messages: Anthropic.Beta.BetaMessageParam[], maxTokens: number): Promise<AICompletion> {
    if (!this.configured) throw new AppError('AI_PROVIDER_UNAVAILABLE', 'AI PROVIDER UNAVAILABLE — ANTHROPIC_API_KEY is not set.');
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: maxTokens,
        system,
        messages,
        output_config: { effort: this.opts.effort },
        // Server-side refusal fallback (routes a declined request to a fallback model inside the same call).
        ...(this.opts.refusalFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        throw new AppError('AI_PROVIDER_UNAVAILABLE', 'AI provider rejected the server credentials.');
      }
      if (e instanceof Anthropic.RateLimitError) throw new AppError('AI_PROVIDER_UNAVAILABLE', 'AI provider is rate limiting requests; try again shortly.');
      if (e instanceof Anthropic.BadRequestError) throw new AppError('AI_PROVIDER_ERROR', 'AI provider rejected the request (bad request).');
      if (e instanceof Anthropic.APIConnectionError) throw new AppError('AI_PROVIDER_UNAVAILABLE', 'AI provider is unreachable.');
      if (e instanceof Anthropic.APIError) throw new AppError('AI_PROVIDER_ERROR', `AI provider error (HTTP ${e.status ?? 'unknown'}).`);
      throw new AppError('AI_PROVIDER_ERROR', 'AI provider call failed.');
    }
    if (response.stop_reason === 'refusal') {
      throw new AppError('AI_REFUSED', 'The AI model declined to analyse this request.');
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (!text) throw new AppError('AI_PROVIDER_ERROR', `AI provider returned no text (stop reason: ${response.stop_reason ?? 'unknown'}).`);
    if (response.stop_reason === 'max_tokens') throw new AppError('AI_PROVIDER_ERROR', 'AI response was truncated.');
    return { text, provider: this.id, model: response.model ?? this.model };
  }

  chat(req: { system: string; messages: ChatTurn[]; maxTokens?: number }): Promise<AICompletion> {
    return this.send(
      req.system,
      req.messages.map((m) => ({ role: m.role, content: m.content })),
      req.maxTokens ?? 8000,
    );
  }

  analyzeImage(req: { system: string; prompt: string; image: ImageInput; maxTokens?: number }): Promise<AICompletion> {
    return this.send(
      req.system,
      [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: req.image.mediaType, data: req.image.base64 } },
            { type: 'text', text: req.prompt },
          ],
        },
      ],
      req.maxTokens ?? 8000,
    );
  }
}
