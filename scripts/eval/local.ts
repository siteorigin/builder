import type { AgentModelAdapter } from '@agent/types';
import { LocalAdapter, listLocalModels } from '@agent/local';
import {
  checkLocalBaseURL,
  DEFAULT_LOCAL_SETTINGS,
  LOCAL_CONTEXT_MAX,
  LOCAL_CONTEXT_MIN,
  localContextWindow,
  type LocalToolMode
} from '@shared/local';
import { localModelProfile, type PromptProfile } from '@shared/local-models';

const TOOL_MODES: LocalToolMode[] = ['auto', 'native', 'constrained-json'];
const PROMPTS: PromptProfile[] = ['full', 'minimal'];

export interface LocalRunFlags {
  baseURL?: string;
  model?: string;
  toolMode?: string;
  allowRemote?: boolean;
  /** A key for a hosted server (an open model's host, such as DeepSeek or Fireworks), sent as a bearer token. */
  apiKey?: string;
  /**
   * The system message the model is sent, over its profile's: `minimal` runs a model fine-tuned for SiteOrigin Studio (#3862)
   * lean, such as the hosted fine-tuned tier, whose name no profile knows.
   */
  prompt?: string;
  /** The context size, as set in Settings: caps what the server reports, to benchmark a small window. */
  contextWindow?: string;
}

/**
 * A benchmark run against a local model server, built the way the app builds one: the same adapter, the same
 * loopback rule, and tool calling chosen by the model's capability profile unless `toolMode` overrides it.
 */
export async function resolveLocalRun(
  flags: LocalRunFlags,
  fetchImpl?: typeof globalThis.fetch
): Promise<{ model: string; remote: boolean; make: () => AgentModelAdapter }> {
  const toolMode = (flags.toolMode ?? 'auto') as LocalToolMode;
  if (!TOOL_MODES.includes(toolMode)) throw new Error(`Unknown --tool-mode "${flags.toolMode}". Use ${TOOL_MODES.join(', ')}.`);
  if (flags.prompt !== undefined && !PROMPTS.includes(flags.prompt as PromptProfile))
    throw new Error(`Unknown --prompt "${flags.prompt}". Use ${PROMPTS.join(', ')}.`);
  const contextWindow = flags.contextWindow === undefined ? undefined : localContextWindow(Number(flags.contextWindow));
  if (contextWindow === null)
    throw new Error(
      `--context-window must be a whole number of tokens from ${LOCAL_CONTEXT_MIN} to ${LOCAL_CONTEXT_MAX}, not "${flags.contextWindow}".`
    );
  const allowRemote = flags.allowRemote === true;
  const url = checkLocalBaseURL(flags.baseURL ?? DEFAULT_LOCAL_SETTINGS.baseURL, allowRemote);
  if (!url.ok) throw new Error(url.message.replace('Turn on “Allow a server on another machine”', 'Pass --allow-remote'));
  let model = flags.model;
  if (!model) {
    // Nothing is sent to another machine before the run is confirmed, not even a model lookup.
    if (url.remote) throw new Error('A server on another machine needs --model.');
    const found = await listLocalModels({ baseURL: url.url }, fetchImpl ? { fetch: fetchImpl } : {});
    if (!found.ok) throw new Error(found.message ?? 'Could not reach the local server.');
    if (!found.models.length) throw new Error('The local server has no models loaded.');
    model = found.models[0];
  }
  if (flags.apiKey !== undefined && !url.remote) throw new Error('A key is sent only to a server on another machine (--allow-remote).');
  if (flags.apiKey !== undefined && !url.url.startsWith('https://'))
    throw new Error('A key is sent only over HTTPS: give the server an https:// address.');
  const endpoint = {
    baseURL: url.url,
    model,
    allowRemote,
    toolMode,
    ...(contextWindow ? { contextWindow } : {}),
    ...(flags.apiKey ? { apiKey: flags.apiKey } : {})
  };
  const profile = flags.prompt ? { ...localModelProfile(model), prompt: flags.prompt as PromptProfile } : undefined;
  return {
    model,
    remote: url.remote,
    make: () => new LocalAdapter(endpoint, { ...(fetchImpl ? { fetch: fetchImpl } : {}), ...(profile ? { profile } : {}) })
  };
}
