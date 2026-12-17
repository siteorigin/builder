import { modelInfo } from '@agent/models';
import { chooseRoute, type RouteOptions } from '@agent/routing';
import type { RouteFacts } from '@shared/chat-route';
import type { AgentModelAdapter } from '@agent/types';
import type { AiRouting } from '@shared/ai-routing';
import type { ProviderId } from '@shared/api';
import type { StartupChatError, StartupChatModel, StartupChatModelChoice } from '@shared/startup-chat';
import { leavesComputer, type Recipient } from '@shared/turn-model';
import type { BundledModel } from './bundled-model';

/**
 * The model a startup chat run (#5337) goes to: the model bundled with the app (#128) while it is ready, else the model
 * Settings give the assistant, as the editor's chat would send a question to it; or the model the author chose for the
 * startup chat alone. Choosing one never changes Settings.
 */

/** A provider's adapter as the editor's chat opens it (`orchestratorDeps.adapter` in src/main/app/providers.ts). */
export type OpenedProvider = {
  teacher?: import('@shared/teacher-endpoints').TeacherEndpointId;
  adapter: AgentModelAdapter;
  model: string;
  provider: ProviderId;
  auto?: boolean;
  localServer?: string;
};

export interface StartupModelDeps {
  bundled: BundledModel;
  /** How Settings route a chat with no model of its own (#3866). */
  routing(): Promise<AiRouting>;
  /** The model Settings give a request that names none, with fixed routing; null when none is set up. */
  defaultRecipient(): Promise<Recipient | null>;
  /** The tiers automatic routing may send a request to now. */
  routes(): Promise<RouteOptions>;
  /** The computer is offline (#5178): only a model on this computer can take a request. */
  offline(): boolean;
  /**
   * The adapter for `want`, from Settings as they are now, or why there is none. A local recipient is opened only on the
   * server it names, checked against the same reading of Settings the server is opened from: nothing, a probe included,
   * reaches another one.
   */
  open(want: Recipient, signal: AbortSignal): Promise<OpenedProvider | { error: string; repair?: 'settings' | 'key' }>;
  /**
   * The local server Settings name now (as `localServerKey` gives it): `open` reaches that one, so a local model meant
   * for another is refused before anything, a probe included, is sent to it. Without it, only the opened one is checked.
   */
  localServer?(): Promise<string | null>;
}

/** The model a run goes to: its adapter, how the chat names it, and the bundled model's generation it was opened in. */
export interface StartupModel {
  adapter: AgentModelAdapter;
  model: StartupChatModel;
  /** The bundled model's generation, when it is the bundled model: a change of it means the model stopped or was replaced. */
  generation?: number;
}

/** A question about choosing a design, as routing reads it: no selection, nothing built, nothing attached. */
const QUESTION: RouteFacts = {
  mode: 'ask',
  reach: 'page',
  selections: 0,
  build: false,
  code: false,
  continuesLowerTier: false,
  attachedChars: 0,
  pictures: false,
  branches: 0
};

const BUNDLED_NOT_READY = 'The AI model on this computer isn’t ready yet. Try again once it is, or choose another model.';
const NONE_SET_UP = 'Choose an AI provider in Settings to use the assistant.';
const NONE_REACHABLE = 'No AI model can take the request now: this computer is offline, and no model on it is set up.';
const NO_TIER = 'No AI model is set up for automatic routing. Choose an AI provider in Settings.';
const OFFLINE = 'This computer is offline, so nothing was sent. Try again once it is back online, or choose a model on this computer.';
export const MOVED =
  'The model chosen for this chat isn’t the one that would answer now: the local AI server in Settings changed, or offers another model first. Choose the model again.';

const unavailable = (message: string, repair?: 'settings' | 'key'): { error: StartupChatError } => ({
  error: { code: 'unavailable', message, ...(repair ? { repair } : {}) }
});

function openBundled(bundled: BundledModel): StartupModel | null {
  let opened: ReturnType<BundledModel['open']>;
  try {
    opened = bundled.open();
  } catch {
    return null;
  }
  if (!opened) return null;
  return {
    adapter: opened.adapter,
    generation: opened.generation,
    model: {
      source: 'bundled',
      id: opened.model,
      label: bundled.status().model ?? opened.model,
      vision: opened.adapter.capabilities().vision === true,
      leavesComputer: false
    }
  };
}

/**
 * The model for a run, opened, or why none can take it. `choice` left out: the bundled model while it is ready, else
 * the default Settings give the assistant (its fixed model, or the tier automatic routing gives a question).
 */
export async function resolveStartupModel(
  choice: StartupChatModelChoice | undefined,
  deps: StartupModelDeps,
  signal: AbortSignal
): Promise<StartupModel | { error: StartupChatError }> {
  if (choice === 'bundled') return openBundled(deps.bundled) ?? unavailable(BUNDLED_NOT_READY);
  if (choice === undefined) {
    const bundled = openBundled(deps.bundled);
    if (bundled) return bundled;
  }
  let want: Recipient | null;
  let tier: StartupChatModel['tier'];
  if (choice !== undefined && choice !== 'automatic') want = choice;
  else if (choice === 'automatic' || (await deps.routing()) === 'automatic') {
    const options = await deps.routes();
    const route = chooseRoute(QUESTION, options);
    if (!route) return unavailable(options.offline ? NONE_REACHABLE : NO_TIER, 'settings');
    want = route.start.recipient;
    tier = route.start.tier;
    // Automatic routing can choose the same loaded model as Welcome (when offline).
    // Keep its generation and abort on removal, without asking a configured server.
    if (want.onDevice) {
      const local = openBundled(deps.bundled);
      if (!local || local.model.id !== want.model) return unavailable(BUNDLED_NOT_READY);
      return { ...local, model: { ...local.model, tier } };
    }
  } else {
    want = await deps.defaultRecipient();
    if (!want) return unavailable(NONE_SET_UP, 'settings');
  }
  // A request bound to a model over the network is not sent while the computer is offline, as the editor's chat (#5178).
  if (want.provider !== 'local' && deps.offline()) return unavailable(OFFLINE);
  if (want.provider === 'local' && deps.localServer && (want.localServer ?? null) !== (await deps.localServer())) return unavailable(MOVED);
  const opened = await deps.open(want, signal);
  if ('error' in opened) return unavailable(opened.error, opened.repair);
  // The request goes only to the model it was meant for, as the editor's chat checks it: a local server may offer
  // another model first now, or Settings may name another server.
  const server = opened.provider === 'local' ? (opened.localServer ?? null) : null;
  if (
    want.provider !== opened.provider ||
    (want.model !== null && want.model !== opened.model) ||
    (want.provider === 'local' && (want.localServer ?? null) !== server)
  )
    return unavailable(MOVED);
  return {
    adapter: opened.adapter,
    model: {
      source: opened.provider,
      id: opened.model,
      label: modelInfo(opened.provider, opened.model).label,
      ...(opened.localServer ? { localServer: opened.localServer } : {}),
      ...(opened.auto ? { auto: true as const } : {}),
      ...(tier ? { tier } : {}),
      vision: opened.adapter.capabilities().vision === true,
      leavesComputer: leavesComputer({ provider: opened.provider, localServer: opened.localServer ?? null })
    }
  };
}
