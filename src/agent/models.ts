import type { ProviderId } from '@shared/api';
import { localModelName } from '@shared/local';
import { localModelProfile } from '@shared/local-models';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { ModelCapabilities, ToolSelection } from './types';
import type { PromptProfile } from '@shared/local-models';

export {
  DEFAULT_LOCAL_PROFILE,
  LOCAL_MODEL_PROFILES,
  localModelProfile,
  type LocalModelProfile,
  type PromptProfile
} from '@shared/local-models';

/** Tested model list. The settings screen also accepts a custom model ID. */
export const PROVIDER_MODELS: Record<
  ProviderId,
  Array<{ id: string; label: string; note?: string; contextWindow: number; maxOutput: number }>
> = {
  // The free tier serves one model, and takes no other (#3865).
  siteorigin: [
    {
      id: SITEORIGIN_AI_MODEL.id,
      label: SITEORIGIN_AI_MODEL.label,
      note: SITEORIGIN_AI_MODEL.note,
      contextWindow: SITEORIGIN_AI_MODEL.contextWindow,
      maxOutput: SITEORIGIN_AI_MODEL.maxOutput
    }
  ],
  openai: [
    {
      id: 'gpt-6.2-sol',
      label: 'GPT-6.2 Sol',
      note: 'Recommended for everyday writing and edits',
      contextWindow: 400000,
      maxOutput: 32000
    },
    {
      id: 'gpt-6.2-astra',
      label: 'GPT-6.2 Astra',
      note: 'For complex edits with several requirements',
      contextWindow: 400000,
      maxOutput: 32000
    },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', note: 'For small edits you can easily review', contextWindow: 272000, maxOutput: 16000 }
  ],
  anthropic: [
    {
      id: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5',
      note: 'Recommended for everyday writing and edits',
      contextWindow: 200000,
      maxOutput: 32000
    },
    {
      id: 'claude-haiku-5-5',
      label: 'Claude Haiku 5.5',
      note: 'For short rewrites and wording tweaks',
      contextWindow: 200000,
      maxOutput: 16000
    },
    {
      id: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      note: 'For complex edits with several requirements',
      contextWindow: 200000,
      maxOutput: 32000
    }
  ],
  // Local models are discovered from the running server.
  local: []
};

/**
 * Limits for a model. A custom ID gets a generous output budget, because reasoning models spend part of it
 * thinking; the adapters lower it automatically if the model rejects it.
 */
export function modelInfo(provider: ProviderId, id: string) {
  if (provider === 'local') {
    const p = localModelProfile(id);
    return { id, label: localModelName(id), contextWindow: p.contextWindow, maxOutput: p.maxOutput };
  }
  return PROVIDER_MODELS[provider].find((m) => m.id === id) ?? { id, label: id, contextWindow: 128000, maxOutput: 32000 };
}

/**
 * Whether a hosted model takes a picture beside a tool's result and can see it (#3273): every model the app lists for
 * OpenAI and Anthropic does. A custom model ID, and the free SiteOrigin tier's text-only model, are taken not to: a tool
 * gives them its text alone. A local model's adapter decides for itself, from what the server reports about the loaded
 * model and the model's profile (#3864).
 */
export function modelSees(provider: ProviderId, id: string): boolean {
  return (provider === 'openai' || provider === 'anthropic') && PROVIDER_MODELS[provider].some((m) => m.id === id);
}

/**
 * Why a model can't read a picture it was sent (#4261): the free SiteOrigin tier serves a text-only model, and any
 * other model the app can't tell sees pictures is named.
 */
export function noVisionMessage(provider: ProviderId, id: string): string {
  if (provider === 'siteorigin') return 'The free SiteOrigin AI model reads text only, so it can’t read images.';
  return `${modelInfo(provider, id).label || 'This model'} can’t read images.`;
}

/**
 * How a provider's model was trained to be asked (#3861): the free SiteOrigin tier is fine-tuned for a minimal system
 * message and a short list of the tools relevant to each turn; the frontier providers take the whole prompt and every
 * tool. The prompt profile (#3862), tool selection (#3863) and routing between tiers (#3866) read this.
 */
export function modelProfile(provider: ProviderId): { prompt: PromptProfile; toolSelection: ToolSelection } {
  return provider === 'siteorigin' ? { prompt: 'minimal', toolSelection: 'intelligent' } : { prompt: 'full', toolSelection: 'all' };
}

/**
 * What the free SiteOrigin tier's model can do (#3865), as its adapter reports it and as a teacher run on a frontier
 * model is held to (#4919, teacher.ts): native tools, its window and output cap, no pictures, and its fine-tuned profile.
 */
export function siteOriginCapabilities(): ModelCapabilities {
  return {
    toolCalling: 'native',
    streaming: true,
    strictSchemas: false,
    parallelToolCalls: true,
    contextWindowTokens: SITEORIGIN_AI_MODEL.contextWindow,
    maxOutputTokens: SITEORIGIN_AI_MODEL.maxOutput,
    contextWindowKnown: true,
    vision: false,
    ...modelProfile('siteorigin')
  };
}
