/**
 * What the app knows about local models, shared by the adapter, which budgets a run by it, and the composer, which
 * warns by it: both work out a model's context window here, so they cannot disagree.
 */
import { DEFAULT_LOCAL_CONTEXT_WINDOW } from './local';

/**
 * How much instruction a model's system message carries (#3862). `full`: the whole instructional prompt, for a general
 * model. `minimal`: a model fine-tuned for Builder, which has its conventions in its weights, gets a few lines of identity,
 * scope and the rules the request's state calls for (read-only, Content mode, locks), beside the editor context and the
 * run's tools, as their short descriptions.
 */
export type PromptProfile = 'full' | 'minimal';

/** What the app needs to know about one local model. */
export interface LocalModelProfile {
  toolCalling: 'native' | 'constrained-json';
  /** The context assumed when neither Settings nor the server gives a size. */
  contextWindow: number;
  maxOutput: number;
  temperature: number;
  /** The system message the model is sent: `full` unless the model was fine-tuned for Builder (see PromptProfile). */
  prompt: PromptProfile;
  /** Parameter count and context length are independent. Even a wide-window small model gets single-field edits. */
  toolSelection?: 'compact';
  /** The largest context the model itself takes, named when a server has loaded it with less than its profile. */
  capacity?: { name: string; tokens: number };
  /**
   * The model takes pictures (#3864). What the server reports about the model it has loaded wins over this: the same
   * weights can be served without their vision part.
   */
  vision?: boolean;
}

/** Any model without its own entry: grammar-constrained JSON, which does not depend on its chat template. */
export const DEFAULT_LOCAL_PROFILE: LocalModelProfile = {
  toolCalling: 'constrained-json',
  contextWindow: DEFAULT_LOCAL_CONTEXT_WINDOW,
  maxOutput: 8192,
  temperature: 0.2,
  prompt: 'full'
};

// Both Qwen3.5 models have a native 262,144-token window. Use a smaller cache when the server
// has not reported its actual context. The reply allowance follows Qwen's guidance for general use.
const SMALL_QWEN = { contextWindow: 131_072, maxOutput: 32_768, toolSelection: 'compact' } as const;

/** Per-model overrides for compatible servers, first match wins. Builder's own loader reports its profile directly. */
export const LOCAL_MODEL_PROFILES: Array<{ match: RegExp; profile: Partial<LocalModelProfile> }> = [
  // Qwen3.5 models take pictures as well as text.
  // Qwen3.5-2B, as servers name it: a repository or alias, a GGUF file name with its quantization, or Ollama's
  // `qwen3.5:2b`. Only the last part of a path counts, so a folder never names another model's file. Half the native
  // context keeps llama.cpp's cache (about 12 KiB a token in f16) near 1.5 GiB, within an ordinary laptop's memory.
  {
    match: /(?<![a-z0-9])qwen[-_]?3\.5[-_:]2b(?![a-z0-9])(?![^\\/]*[\\/])/i,
    profile: {
      ...SMALL_QWEN,
      capacity: { name: 'Qwen3.5-2B', tokens: 262_144 },
      vision: true
    }
  },
  // Qwen3.5-0.8B has the 2B's attention layers, so the same context costs the same cache.
  {
    match: /(?<![a-z0-9])qwen[-_]?3\.5[-_:]0\.8b(?![a-z0-9])(?![^\\/]*[\\/])/i,
    profile: {
      ...SMALL_QWEN,
      capacity: { name: 'Qwen3.5-0.8B', tokens: 262_144 },
      vision: true
    }
  },
  // Qwen3.5-4B keeps about 32 KiB a token in f16, so a quarter of its native context holds the cache near 2 GiB.
  {
    match: /(?<![a-z0-9])qwen[-_]?3\.5[-_:]4b(?![a-z0-9])(?![^\\/]*[\\/])/i,
    profile: { contextWindow: 65_536, maxOutput: 16_384, capacity: { name: 'Qwen3.5-4B', tokens: 262_144 }, vision: true }
  }
];

/**
 * Model families whose chat template opens the `<think>` block in the prompt, so a reply starts inside the reasoning
 * and only its `</think>` shows where the answer begins. Qwen3-Coder and Qwen3's 2507 instruct models do not reason. Only
 * the last part of a path counts, as for the profiles.
 */
const THINKS_IN_PROMPT =
  /(?<![a-z0-9])(?:qwen[-_]?3(?![0-9])(?![-_]?coder)(?![^\\/]*instruct[-_]?2507)|qwq|deepseek[-_]?r1(?![0-9]))(?![^\\/]*[\\/])/i;

export function thinksInPrompt(id: string): boolean {
  return THINKS_IN_PROMPT.test(id);
}

export function localModelProfile(id: string, profiles = LOCAL_MODEL_PROFILES): LocalModelProfile {
  return { ...DEFAULT_LOCAL_PROFILE, ...profiles.find((p) => p.match.test(id))?.profile };
}

/**
 * The context a run on a local model plans against: the smaller of what the author set and what the server reported,
 * and the profile's size when neither is known (`known` false: it is only assumed).
 */
export function localWindow(
  configured: number | null | undefined,
  reported: number | null | undefined,
  profile: Pick<LocalModelProfile, 'contextWindow'>
): { tokens: number; known: boolean } {
  const sizes = [configured, reported].filter((n): n is number => typeof n === 'number');
  return sizes.length ? { tokens: Math.min(...sizes), known: true } : { tokens: profile.contextWindow, known: false };
}
