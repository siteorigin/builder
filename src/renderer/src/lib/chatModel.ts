import type { AppSettings, ChatMessage, ProviderId, ProviderStatus, SettingsPatch } from '@shared/api';
import { localServerKey } from '@shared/local';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { readTurnModel } from '@shared/turn-model';
import { isLocalStudent, studentModel, type LocalStudent } from '@shared/ai-students';

/**
 * The model one chat sends to (#3393): a provider, and a model ID, or null for the local server's own first model
 * (Automatic). The default model in Settings is only where a new chat starts.
 */
export interface ChatModel {
  provider: ProviderId;
  id: string | null;
  /** This chat uses only the specified weights loaded by SiteOrigin Studio, even when they become unavailable. */
  onDevice?: LocalStudent;
  /** Local only: the server it was picked from (`localServerKey`). A pick is not carried over to another server. */
  localServer?: string | null;
  /**
   * The chat routes automatically (#3866): each request goes to the tier that suits it. `provider` and `id` are then
   * the free SiteOrigin AI tier, which is always there to take one, so the composer's checks of the next message have a
   * model to read.
   */
  routed?: true;
}

/** A chat that routes automatically (#3866). */
export const ROUTED_CHAT: ChatModel = { provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id, routed: true };

export const deviceChat = (onDevice: LocalStudent): ChatModel => ({ provider: 'local', id: studentModel(onDevice), onDevice });

const PROVIDERS: readonly ProviderId[] = ['siteorigin', 'openai', 'anthropic', 'local'];
const pickKey = (conversationId: string) => `chat-model:${conversationId}`;

/** A shared preference for both installed sizes. Only offer it when this chat can use the downloaded editor. */
export function deviceThinkingFor(model: ChatModel | null, active: LocalStudent | null, enabled = true): boolean | null {
  if (!active || !model) return null;
  return model.routed || (model.provider === 'local' && model.onDevice === active) ? enabled : null;
}

/**
 * The model picked in a conversation, kept on this computer with its ID so it outlasts a restart, even before the chat's
 * first message (a turn records where it went, not where the next one should go). Null when none was picked.
 */
export function storedPick(conversationId: string): ChatModel | null {
  try {
    const raw = JSON.parse(localStorage.getItem(pickKey(conversationId)) ?? 'null') as Partial<ChatModel> | null;
    if (raw?.onDevice !== undefined) return isLocalStudent(raw.onDevice) ? deviceChat(raw.onDevice) : null;
    if (raw?.routed === true) return { ...ROUTED_CHAT };
    if (!raw || !PROVIDERS.includes(raw.provider as ProviderId)) return null;
    if (raw.id !== null && (typeof raw.id !== 'string' || !raw.id.trim())) return null;
    const localServer = raw.provider === 'local' && typeof raw.localServer === 'string' ? raw.localServer : null;
    return { provider: raw.provider as ProviderId, id: raw.id, ...(raw.provider === 'local' ? { localServer } : {}) };
  } catch {
    return null;
  }
}

export function storePick(conversationId: string, m: ChatModel): void {
  try {
    localStorage.setItem(pickKey(conversationId), JSON.stringify(m));
  } catch {
    // Kept for this session only: the pick still holds until the app quits.
  }
}

/**
 * A conversation that takes another's unsent message along (Start fresh, a draft left unsent) takes the model that
 * message was written for too: `pick` when it is given (the model the chat showed), else the other's own pick.
 */
export function carryPick(
  picks: Readonly<Record<string, ChatModel>>,
  from: string,
  to: string,
  pick?: ChatModel | null
): Record<string, ChatModel> {
  const carried = pick ?? pickFor(picks, from);
  if (!carried) return { ...picks };
  storePick(to, carried);
  return { ...picks, [to]: carried };
}

/** This conversation's pick: the one made this session, else the one kept from an earlier one. */
export const pickFor = (picks: Readonly<Record<string, ChatModel>>, conversationId: string | undefined): ChatModel | undefined =>
  conversationId ? (picks[conversationId] ?? storedPick(conversationId) ?? undefined) : undefined;

type Ai = Pick<AppSettings['ai'], 'provider' | 'models'> &
  Partial<Pick<AppSettings['ai'], 'routing' | 'editorModel'>> & { local: Pick<AppSettings['ai']['local'], 'baseURL'> };

/** The default model: what Settings choose for new chats. With automatic routing on, new chats route (#3866). */
export function defaultChatModel(
  ai: Pick<AppSettings['ai'], 'provider' | 'models'> & Partial<Pick<AppSettings['ai'], 'routing' | 'editorModel'>>
): ChatModel {
  if (ai.routing === 'automatic') return { ...ROUTED_CHAT };
  if (ai.editorModel) return deviceChat(ai.editorModel);
  const id = ai.models[ai.provider]?.trim();
  return { provider: ai.provider, id: id || null };
}

export const sameChatModel = (a: ChatModel | null | undefined, b: ChatModel | null | undefined) =>
  !!a && !!b && !!a.routed === !!b.routed && a.onDevice === b.onDevice && a.provider === b.provider && (a.id ?? null) === (b.id ?? null);

/**
 * Whether a chat can still send to `m`: its provider is set up, a hosted model is one it lists (or the custom ID saved in
 * Developer mode), and a local one is on the saved server.
 */
function reachable(m: ChatModel & { localServer?: string | null }, ai: Ai, providers: readonly ProviderStatus[]): boolean {
  const status = providers.find((p) => p.id === m.provider);
  if (!status?.configured) return false;
  if (m.provider === 'local') return (m.localServer ?? null) === localServerKey(ai.local.baseURL);
  return !!m.id && (status.models.some((x) => x.id === m.id) || ai.models[m.provider]?.trim() === m.id);
}

/**
 * The model a chat uses now. A model picked in it stays its own; with none picked, it keeps the model its latest turn
 * went to (the author's, not a live-session guest's) while that model can still be reached, or while only its provider's
 * setup is missing, and keeps routing when automatic routing sent that turn (#3866); otherwise it starts from the default.
 */
export function chatModelFor(
  ai: Ai,
  providers: readonly ProviderStatus[],
  messages: readonly ChatMessage[] | undefined,
  picked: ChatModel | undefined
): ChatModel {
  // A pick stays this chat's even while its provider can't take a message (the composer says so and offers the setup),
  // except a local one from a server that is no longer the saved one: its models were that server's.
  if (picked?.onDevice) return deviceChat(picked.onDevice);
  if (picked?.routed) return { ...ROUTED_CHAT };
  if (picked && !(picked.provider === 'local' && (picked.localServer ?? null) !== localServerKey(ai.local.baseURL)))
    return { provider: picked.provider, id: picked.id };
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages![i];
    if (m.role !== 'assistant' || m.guest) continue;
    const turn = readTurnModel(m.model);
    if (!turn) continue;
    // A turn routing sent names the tier it went to, not a model the chat chose: the chat goes on routing.
    if (turn.tier) return { ...ROUTED_CHAT };
    if (turn.onDevice) return deviceChat(turn.onDevice);
    const model: ChatModel = { provider: turn.provider, id: turn.provider === 'local' && turn.auto ? null : turn.id };
    if (reachable({ ...model, localServer: turn.localServer ?? null }, ai, providers)) return model;
    // A provider that isn't set up now keeps the chat on its model, as a pick does: the composer says so and offers the
    // setup, rather than sending the conversation to the default nobody picked for it. A model its provider no longer
    // offers, or a local one from another server, starts over from the default.
    const sameServer = turn.provider !== 'local' || (turn.localServer ?? null) === localServerKey(ai.local.baseURL);
    if (sameServer && !providers.find((p) => p.id === turn.provider)?.configured) return model;
    break;
  }
  return defaultChatModel(ai);
}

/**
 * Settings as a chat sees them: its own provider, and its model in place of that provider's default, so everything that
 * works out where a message goes (`nextRecipient`, the model menu) reads the chat's model.
 */
export function chatAi<T extends Ai>(ai: T, model: ChatModel): T {
  // The compatible server and its model list stay independent of SiteOrigin Studio's loaded weights.
  if (model.onDevice) return ai;
  return { ...ai, provider: model.provider, models: { ...ai.models, [model.provider]: model.id ?? '' } };
}

/**
 * The change that makes `m` the default model, as the composer's model menu would save it for that provider. A chat
 * that routes makes routing the default; a model made the default turns routing off, so new chats start with it.
 */
export function defaultPatch(m: ChatModel, ai: Ai): SettingsPatch {
  // A bundled model may be available to only this conversation. Settings alone activates an installed editor.
  if (m.onDevice) return {};
  if (m.routed) return { ai: { routing: 'automatic' } };
  if (m.provider !== 'local')
    return {
      ai: {
        provider: m.provider,
        ...(ai.editorModel ? { editorModel: null } : {}),
        models: { [m.provider]: m.id ?? '' },
        ...(ai.routing === 'automatic' ? { routing: 'fixed' as const } : {})
      }
    };
  // Each local server keeps its own choice, so the choice is saved for the saved server.
  const server = localServerKey(ai.local.baseURL);
  const fixed = { ...(ai.routing === 'automatic' ? { routing: 'fixed' as const } : {}), ...(ai.editorModel ? { editorModel: null } : {}) };
  return server
    ? { ai: { provider: 'local', local: { modelsByServer: { [server]: m.id ?? '' } }, ...fixed } }
    : { ai: { provider: 'local', models: { local: m.id ?? '' }, ...fixed } };
}
