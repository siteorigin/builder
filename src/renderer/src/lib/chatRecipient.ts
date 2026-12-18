import type { ChatMessage, ProviderId, ProviderStatus } from '@shared/api';
import { leavesComputer, readTurnModel, turnModelText, turnModelTexts, type Recipient, type TurnModel } from '@shared/turn-model';
import { planReplay, sentMessages } from '@shared/earlier-summary';
import { localModelName } from '@shared/local';

/**
 * Where the next message goes, as Settings choose it now. It is never the model of a turn already running: that one
 * is fixed on the turn (`TurnModel`). `id` is null when Settings name no local model and the server picks its own.
 */
export interface NextRecipient {
  provider: ProviderId;
  id: string | null;
  label: string;
  onDevice?: TurnModel['onDevice'];
  /** Local only: the saved server (`localServerKey`), which may be on another machine. */
  localServer?: string | null;
  /** Local only: no model is chosen, and `id` is the one the server offers first now (Automatic). */
  auto?: true;
}

/**
 * The next message's recipient from the chosen provider and the models chosen in Settings. With no local model
 * chosen, `serverModel` is the one the server offers first now (what the main process sends to), when it is known.
 * `localServer` is the saved local server (`localServerKey`), kept on a local recipient.
 */
export function nextRecipient(
  provider: Pick<ProviderStatus, 'id' | 'models'> | undefined,
  models: Partial<Record<ProviderId, string>> | undefined,
  serverModel?: string | null,
  localServer?: string | null
): NextRecipient | null {
  if (!provider) return null;
  const chosen = models?.[provider.id];
  const id = typeof chosen === 'string' && chosen.trim() ? chosen : null;
  const server = provider.id === 'local' && localServer ? { localServer } : {};
  if (!id && provider.id === 'local' && serverModel?.trim())
    return { provider: 'local', id: serverModel, label: localModelName(serverModel), auto: true, ...server };
  if (!id) return { provider: provider.id, id: null, label: provider.id === 'local' ? "server's model" : 'default model', ...server };
  return {
    provider: provider.id,
    id,
    label: provider.models.find((m) => m.id === id)?.label ?? (provider.id === 'local' ? localModelName(id) : id),
    ...server
  };
}

/** Only the direct editor can opt in to Thinking. A server may offer exactly the same model ID. */
export function messageRecipient(
  next: NextRecipient | null,
  { routed, deviceThinking }: { routed: boolean; deviceThinking?: boolean }
): Recipient | undefined {
  if (!next) return undefined;
  const recipient = { provider: next.provider, model: next.id };
  if (routed) return { ...recipient, routed: true };
  if (next.provider !== 'local') return recipient;
  if (next.onDevice) return { ...recipient, onDevice: next.onDevice, ...(deviceThinking ? { deviceThinking: true as const } : {}) };
  return { ...recipient, localServer: next.localServer ?? null, ...(next.auto ? { auto: true as const } : {}) };
}

/** "GPT-6.2 Sol (OpenAI)", or "server's model (Local model)" when the server picks. */
export function recipientText(r: Pick<NextRecipient, 'provider' | 'label' | 'localServer' | 'onDevice'>): string {
  return turnModelText(r);
}

/** Whether two recipients are the same provider and, for a local provider, the same server. */
function sameServer(
  a: { provider: ProviderId; localServer?: string | null; onDevice?: TurnModel['onDevice'] },
  b: { provider: ProviderId; localServer?: string | null; onDevice?: TurnModel['onDevice'] }
): boolean {
  return (
    a.provider === b.provider &&
    (a.provider !== 'local' || (a.onDevice === b.onDevice && (a.localServer ?? null) === (b.localServer ?? null)))
  );
}

/** The model a turn went to, or null for a user message, a turn that never reached a model, or an old transcript. */
export function turnRecipient(m: ChatMessage | null | undefined): TurnModel | null {
  return m?.role === 'assistant' ? readTurnModel(m.model) : null;
}

/**
 * Whether the next message goes where this turn went: the same provider and local server, and the same model ID.
 * While the server's own model is not known yet, a turn the server picked matches (the turn shows which model that
 * was) and one chosen by name does not.
 */
export function sameRecipient(turn: TurnModel, next: NextRecipient): boolean {
  if (!sameServer(turn, next)) return false;
  return next.id === null ? turn.auto === true : turn.id === next.id;
}

/**
 * The assistant turns whose model is said under them, by message ID. A thread usually stays with one model, which the
 * composer already names for the next message, so it is said only where the thread moves to another model: on its first
 * turn when that is not the composer's model, on a turn that went elsewhere than the one before, and on a turn that never
 * got an answer. A turn automatic routing sent (#3866) always says its model and tier, since the next may go elsewhere.
 * Every turn keeps its model in its details.
 */
export function modelLines(messages: readonly ChatMessage[], next: NextRecipient | null): Set<string> {
  const shown = new Set<string>();
  let last: TurnModel | null = null;
  for (const m of messages) {
    const model = turnRecipient(m);
    if (!model) continue;
    const moved = last ? !sameServer(model, last) || model.id !== last.id : !next || !sameRecipient(model, next);
    if (moved || model.unanswered || model.tier) shown.add(m.id);
    if (!model.unanswered) last = model;
  }
  return shown;
}

/** What the composer says before a message goes to a model that has not seen this conversation's recent messages. */
export interface SwitchNotice {
  next: NextRecipient;
  /** The other models those messages were for, newest first. */
  earlier: TurnModel[];
  /** Some of them name no model: they ended before reaching one. */
  unknown: boolean;
  /** The first request started variations. Their replies are in the branches, so only the request is shared here. */
  variations?: true;
  /**
   * They would go off this computer (a hosted provider, or a local provider's server on another machine), and may have
   * been for a server on this computer or for no model yet.
   */
  leavesComputer: boolean;
  /** The chat routes automatically (#3866): the next message may go to any hosted tier, not to `next` alone. */
  routed?: true;
}

/**
 * The notice for the next message, or null when its recipient already has this conversation's recent messages.
 * Each request carries the replayed window and a summary of the turns before it (`sentMessages`), so the recipient has
 * seen every turn in them up to the newest one it answered: only turns after that are new to it. A summarised turn
 * counts like a recent one, since what it said goes out too. A turn it never answered (stopped, refused) does not
 * count, and a turn that names no model may have been for anyone, so both keep the notice. A live-session guest's
 * turns are never replayed to the author's requests, so they neither keep nor end it.
 */
export function switchNotice(messages: readonly ChatMessage[], next: NextRecipient | null, compactions?: unknown): SwitchNotice | null {
  if (!next) return null;
  const earlier: TurnModel[] = [];
  let unknown = false;
  // Where the author compacted the conversation (#4543), its older exchanges may have left the summary for good.
  const mine = authorMessages(messages);
  for (const m of [...sentMessages(mine, planReplay(mine, undefined, compactions))].reverse()) {
    if (m.role !== 'assistant') continue;
    const turn = turnRecipient(m);
    if (!turn) {
      unknown = true;
      continue;
    }
    const same = sameRecipient(turn, next);
    if (same && !turn.unanswered) break;
    if (!same && !earlier.some((t) => sameServer(t, turn) && t.id === turn.id)) earlier.push(turn);
  }
  if (!earlier.length && !unknown) return null;
  const variations = unknown && mine.length === 2 && mine[0].role === 'user' && mine[1].result?.variationIds?.length;
  return {
    next,
    earlier,
    unknown,
    ...(variations ? { variations: true } : {}),
    leavesComputer: leavesComputer(next) && (unknown || earlier.some((t) => !leavesComputer(t)))
  };
}

/**
 * The notice for a chat's next message. A chat that routes automatically (#3866) sends each request to the tier that
 * suits it, so a model it has not used lately is no news in itself; recent messages a model on this computer handled
 * that may now go to a hosted one still are, and are said.
 */
export function chatNotice(
  messages: readonly ChatMessage[],
  next: NextRecipient | null,
  routed: boolean,
  compactions?: unknown
): SwitchNotice | null {
  const n = switchNotice(messages, next, compactions);
  if (!routed) return n;
  return n?.leavesComputer ? { ...n, routed: true } : null;
}

/** The author's own messages, kept as one array per conversation so the composer's replay plan stays cached. */
const authored = new WeakMap<readonly ChatMessage[], readonly ChatMessage[]>();
function authorMessages(messages: readonly ChatMessage[]): readonly ChatMessage[] {
  if (!messages.some((m) => m.guest)) return messages;
  let mine = authored.get(messages);
  if (!mine) authored.set(messages, (mine = messages.filter((m) => !m.guest)));
  return mine;
}

/** "A", "A and B", "A, B and C". */
function names(list: string[]): string {
  return list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

/** The notice in plain words: who gets what, and which models the conversation was with until now. */
export function switchNoticeText(n: SwitchNotice): string {
  if (n.routed && !n.unknown && n.earlier.length && n.earlier.every((t) => t.onDevice))
    return `Automatic routing may send your next message and recent chat with ${names(n.earlier.map((t) => t.label))} to a hosted model. Those messages leave this computer.`;
  const [to, ...from] = turnModelTexts([n.next, ...n.earlier]);
  if (n.routed)
    return `Automatic routing may send your next message to a hosted model with recent messages from your conversation${n.earlier.length ? ` with ${names(from)}` : ''}. Those messages leave this computer.`;
  const withWhom = n.earlier.length ? ` with ${names(from)}` : '';
  const leaves = n.leavesComputer ? ' Those messages leave this computer.' : '';
  if (n.variations) return `Your next message shares the request for variations with ${to}.${leaves}`;
  return `Your next message goes to ${to} with recent messages from your conversation${withWhom}.${leaves}`;
}
