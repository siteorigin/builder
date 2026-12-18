import type { ProviderId } from './api';
import { ESCALATION_REASONS, ESCALATION_TEXT, TIER_LABELS, type AiTier, type EscalationReason } from './ai-routing';
import { checkLocalBaseURL, localModelName, localModelNames, localServerKey } from './local';
import { isLocalStudent, studentModel, type LocalStudent } from './ai-students';

/**
 * The provider and model that handled one AI turn, frozen when the turn started. Settings may name another model by
 * the time the turn ends; this is what actually received the request.
 */
export interface TurnModel {
  provider: ProviderId;
  /** The model ID the request was sent with. */
  id: string;
  /** The model's name as Settings showed it then: the ID for a custom model, `localModelName` for a local one. */
  label: string;
  /** The weights SiteOrigin Studio used directly. A user-configured server can offer the same model ID. */
  onDevice?: LocalStudent;
  /** Settings named no local model, so the server's own model took the request. */
  auto?: true;
  /** Local only: the server the request went to, as `localServerKey` gives it. It says whether that is this computer. */
  localServer?: string;
  /**
   * The turn ended before the model answered (stopped while it waited, refused, never delivered): it was for this
   * model, which may not have its messages. Absent while the turn runs and once the model has answered.
   */
  unanswered?: true;
  /** Automatic routing chose this model (#3866), as this tier. Absent for a turn sent to the chat's own model. */
  tier?: AiTier;
  /**
   * The lower tier that tried the request first and handed it on (#3866): its model, and why. Its changes were undone
   * before this model was sent anything.
   */
  escalatedFrom?: EscalatedFrom;
}

/** The model an escalated turn was tried on first, and why it was handed on. */
export interface EscalatedFrom {
  provider: ProviderId;
  id: string;
  label: string;
  tier: AiTier;
  localServer?: string;
  reason: EscalationReason;
}

/**
 * The recipient a message was sent for, as the composer named it (its conversation's model, #3393): a run that would go
 * elsewhere (the local server now offers another model, or its address changed) is refused before anything is sent.
 * `model` is null when the local server picks and which model it offers was not known.
 */
export interface Recipient {
  /** A chat pinned to SiteOrigin Studio's loaded weights, or an automatic attempt on them. Never a server. */
  onDevice?: LocalStudent;
  /** One direct editor send only. Permission to propose a design question, never to send one without review. */
  deviceAdvice?: 'low' | 'high';
  /** Let the installed editor model reason before replying to this message. Omitted for a fast reply. */
  deviceThinking?: true;
  provider: ProviderId;
  model: string | null;
  /** Local only: the server the composer named (`localServerKey`), so a message is never sent to another one. */
  localServer?: string | null;
  /** Local only: the conversation leaves the model to the server (Automatic), and `model` is the one it offered first. */
  auto?: true;
  /**
   * The chat routes automatically (#3866): each request goes to the tier that suits it, so `provider` and `model` name
   * only the free tier the composer shows, and no single recipient is checked.
   */
  routed?: true;
}

/** A recipient from the renderer, or null when it cannot be read. */
export function readRecipient(raw: unknown, options?: { allowOnDevice: boolean }): Recipient | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<Record<keyof Recipient, unknown>>;
  if (typeof r.provider !== 'string' || !Object.hasOwn(PROVIDER_LABELS, r.provider)) return null;
  if (r.model !== null && (typeof r.model !== 'string' || !r.model.trim())) return null;
  const level = r.deviceAdvice;
  if (level !== undefined && (r.onDevice === undefined || (level !== 'low' && level !== 'high'))) return null;
  if (r.deviceThinking !== undefined && (r.onDevice === undefined || r.deviceThinking !== true)) return null;
  if (r.onDevice !== undefined) {
    // A pinned chat must never become an automatic request or a call to a server with the same model ID.
    if (
      !options?.allowOnDevice ||
      r.provider !== 'local' ||
      r.localServer !== undefined ||
      r.auto !== undefined ||
      r.routed !== undefined ||
      !isLocalStudent(r.onDevice) ||
      studentModel(r.onDevice) !== r.model
    )
      return null;
    return {
      provider: 'local',
      model: r.model,
      onDevice: r.onDevice,
      ...(level ? { deviceAdvice: level } : {}),
      ...(r.deviceThinking ? { deviceThinking: true as const } : {})
    };
  }
  if (r.routed === true) return { provider: r.provider as ProviderId, model: r.model, routed: true };
  if (r.provider !== 'local') return { provider: r.provider as ProviderId, model: r.model };
  if (r.localServer !== undefined && r.localServer !== null && !readLocalServer(r.localServer)) return null;
  return {
    provider: 'local',
    model: r.model,
    localServer: readLocalServer(r.localServer),
    ...(r.auto === true ? { auto: true as const } : {})
  };
}

/** A server address as `localServerKey` gives it, or null for anything else. */
function readLocalServer(raw: unknown): string | null {
  return typeof raw === 'string' && localServerKey(raw) === raw ? raw : null;
}

/** The host (and port) of a local provider's server when it is on another machine, or null when it is this computer. */
export function remoteServerHost(localServer: string | null | undefined): string | null {
  if (!localServer) return null;
  const check = checkLocalBaseURL(localServer, true);
  return check.ok && check.remote ? new URL(check.url).host : null;
}

/** Whether a message to this recipient leaves this computer: a hosted provider, or a local provider's remote server. */
export function leavesComputer(r: { provider: ProviderId; localServer?: string | null }): boolean {
  return r.provider !== 'local' || remoteServerHost(r.localServer) !== null;
}

/** The provider's name, with a local provider's server on another machine named as such: "Remote server (10.0.0.5:8080)". */
export function providerLabel(provider: ProviderId, localServer?: string | null): string {
  const host = provider === 'local' ? remoteServerHost(localServer) : null;
  return host ? `Remote server (${host})` : PROVIDER_LABELS[provider];
}

/** In the order Settings and the model menu list them: the free tier first, since it needs no setup (#3865). */
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  siteorigin: 'SiteOrigin AI',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  local: 'Local model'
};

/** How many earlier messages of a conversation each new request carries to the model. */
export const REPLAYED_MESSAGES = 12;

/** The earlier messages a new request in this conversation sends to the model with it. */
/** The longest answer to a question replayed to later requests in full; a longer one is replayed cut short. */
export const MAX_REPLAYED_ANSWER = 4000;

export function replayedHistory<T>(messages: readonly T[]): T[] {
  return messages.slice(-REPLAYED_MESSAGES);
}

/** A turn's model as read back from a transcript: anything malformed reads as unknown rather than shown broken. */
export function readTurnModel(raw: unknown): TurnModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<Record<keyof TurnModel, unknown>>;
  if (typeof m.provider !== 'string' || !Object.hasOwn(PROVIDER_LABELS, m.provider)) return null;
  if (typeof m.id !== 'string' || !m.id.trim()) return null;
  const label = typeof m.label === 'string' && m.label.trim() ? m.label : m.provider === 'local' ? localModelName(m.id) : m.id;
  const localServer = m.provider === 'local' ? readLocalServer(m.localServer) : null;
  const tier = readTier(m.tier);
  const escalatedFrom = tier ? readEscalatedFrom(m.escalatedFrom) : null;
  const onDevice =
    m.provider === 'local' &&
    (m.tier === undefined || tier === 'local') &&
    m.localServer === undefined &&
    m.auto !== true &&
    isLocalStudent(m.onDevice) &&
    studentModel(m.onDevice) === m.id
      ? m.onDevice
      : undefined;
  return {
    provider: m.provider as ProviderId,
    id: m.id,
    label,
    ...(onDevice ? { onDevice } : {}),
    ...(m.auto === true && m.provider === 'local' ? { auto: true as const } : {}),
    ...(localServer ? { localServer } : {}),
    ...(m.unanswered === true ? { unanswered: true as const } : {}),
    ...(tier ? { tier } : {}),
    ...(escalatedFrom ? { escalatedFrom } : {})
  };
}

const readTier = (v: unknown): AiTier | null => (typeof v === 'string' && Object.hasOwn(TIER_LABELS, v) ? (v as AiTier) : null);

function readEscalatedFrom(raw: unknown): EscalatedFrom | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Partial<Record<keyof EscalatedFrom, unknown>>;
  const tier = readTier(e.tier);
  if (!tier || typeof e.provider !== 'string' || !Object.hasOwn(PROVIDER_LABELS, e.provider) || typeof e.id !== 'string' || !e.id.trim())
    return null;
  if (typeof e.reason !== 'string' || !(ESCALATION_REASONS as readonly string[]).includes(e.reason)) return null;
  const label = typeof e.label === 'string' && e.label.trim() ? e.label : e.provider === 'local' ? localModelName(e.id) : e.id;
  const localServer = e.provider === 'local' ? readLocalServer(e.localServer) : null;
  return {
    provider: e.provider as ProviderId,
    id: e.id,
    label,
    tier,
    ...(localServer ? { localServer } : {}),
    reason: e.reason as EscalationReason
  };
}

/**
 * What a routed turn says of its tier (#3866), or null for a turn sent to the chat's own model: "Frontier tier", or
 * "Frontier tier, escalated from … (SiteOrigin AI) on the Free hosted tier after its changes failed their checks".
 */
export function turnTierText(t: Pick<TurnModel, 'tier' | 'escalatedFrom'>): string | null {
  if (!t.tier) return null;
  const tier = `${TIER_LABELS[t.tier]} tier`;
  const from = t.escalatedFrom;
  if (!from) return tier;
  return `${tier}, escalated from ${turnModelText(from)} on the ${TIER_LABELS[from.tier]} tier after ${ESCALATION_TEXT[from.reason]}`;
}

/** A direct local reply names its location once. The details keep the full routing decision. */
export function turnByline(t: TurnModel, view: 'message' | 'details'): string {
  const tier = turnTierText(t);
  if (t.onDevice && !t.escalatedFrom) return view === 'details' && tier ? `${t.label} on the ${tier}` : `${t.label} on this computer`;
  return turnModelText(t) + (tier ? ` on the ${tier}` : '');
}

/** "studio-a (Local model)" or "studio-a (Remote server at 10.0.0.5:8080)": the model, then where the request went. */
export function turnModelText(t: Pick<TurnModel, 'provider' | 'label' | 'onDevice'> & { localServer?: string | null }): string {
  if (t.onDevice && t.provider === 'local' && !t.localServer) return `${t.label} on this computer`;
  const host = t.provider === 'local' ? remoteServerHost(t.localServer) : null;
  return `${t.label} (${host ? `Remote server at ${host}` : PROVIDER_LABELS[t.provider]})`;
}

/** A local model's full ID where its name is shortened to a file name (`localModelName`), for a tooltip; else undefined. */
export function fullModelId(t: { provider: ProviderId; id?: string | null; label: string }): string | undefined {
  return t.provider === 'local' && t.id && t.id !== t.label ? t.id : undefined;
}

/**
 * `turnModelText` for several recipients said together. Two local servers on this computer (different ports) read the
 * same, so when the plain text of recipients on different servers collides, each local one names its address:
 * "studio-a (Local model at 127.0.0.1:8080)". Two local models whose file names read the same say the folders that tell
 * them apart (`localModelNames`), whichever servers they are on.
 */
export function turnModelTexts(
  input: ReadonlyArray<Pick<TurnModel, 'provider' | 'label'> & { id?: string | null; localServer?: string | null }>
): string[] {
  const list = input.map((t, i) => {
    if (t.provider !== 'local' || !t.id) return t;
    const ids = input
      .filter((o, j) => j !== i && o.provider === 'local' && o.id && o.id !== t.id && o.label === t.label)
      .map((o) => o.id as string);
    return ids.length ? { ...t, label: localModelNames([t.id, ...ids]).get(t.id) ?? t.id } : t;
  });
  const plain = list.map(turnModelText);
  const clashes = (i: number): typeof list =>
    list.filter((o, j) => j !== i && plain[j] === plain[i] && (o.localServer ?? null) !== (list[i].localServer ?? null));
  return list.map((t, i) => {
    const others = clashes(i);
    const url =
      others.length && t.provider === 'local' && t.localServer && !remoteServerHost(t.localServer) ? safeUrl(t.localServer) : null;
    if (!url) return plain[i];
    // The host and port; the scheme and path too only when another clashing server shares that host and port.
    const base = url.host;
    const same = others.map((o) => (o.localServer ? safeUrl(o.localServer) : null)).filter((u) => u && u.host === base);
    const where = same.length ? `${url.protocol}//${base}${url.pathname.replace(/\/$/, '')}` : base;
    return `${t.label} (${PROVIDER_LABELS.local} at ${where})`;
  });
}

function safeUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
