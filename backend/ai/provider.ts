import { AppError } from '../errors';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AICompletion {
  text: string;
  provider: string;
  model: string;
}

export interface ImageInput {
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  base64: string;
}

/**
 * Provider-neutral AI interface used by the chart scanner and DEMI.
 * Implementations must throw AppError('AI_PROVIDER_UNAVAILABLE' | 'AI_PROVIDER_ERROR' | 'AI_REFUSED')
 * instead of returning canned text.
 */
export interface AIProvider {
  readonly id: string;
  readonly model: string | null;
  readonly configured: boolean;
  chat(req: { system: string; messages: ChatTurn[]; maxTokens?: number }): Promise<AICompletion>;
  analyzeImage(req: { system: string; prompt: string; image: ImageInput; maxTokens?: number }): Promise<AICompletion>;
}

export class NotConfiguredAIProvider implements AIProvider {
  readonly id = 'none';
  readonly model = null;
  readonly configured = false;
  private fail(): never {
    throw new AppError('AI_PROVIDER_UNAVAILABLE', 'AI PROVIDER UNAVAILABLE — no AI provider is configured on this server (set AI_PROVIDER and its API key).');
  }
  async chat(): Promise<AICompletion> {
    this.fail();
  }
  async analyzeImage(): Promise<AICompletion> {
    this.fail();
  }
}
