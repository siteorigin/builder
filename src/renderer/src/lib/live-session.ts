import type { AppSettings, LiveHostState, LiveRun, ProviderStatus } from '@shared/api';
import { sessionDeadline, type SessionDuration } from '@shared/live/expiry';
import {
  GUEST_ROLES,
  MAX_ID_LENGTH,
  MAX_SELECTION_DEPTH,
  MAX_VIEWPORT_WIDTH,
  MIN_VIEWPORT_WIDTH,
  type GuestRole
} from '@shared/live/limits';
import type { ElementRef } from '@shared/types';
import type { Participant, Presence } from '@shared/live/messages';
import { isPreviewTarget } from '@shared/live/preview';

/**
 * What the toolbar's Share control shows of the host's live session (src/main/live/host.ts runs it): the pill, the
 * time left, the choices for extending the session and a guest's access, and where the host is for guests following
 * it. Times are on the relay's clock: `at` is the relay's time now (see RelayClock), never this computer's.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A session that has a room: running, or taking its room back after the relay connection dropped. */
export type LiveRoomState = Extract<LiveHostState, { phase: 'active' | 'reconnecting' }>;
export type WaitingGuest = Extract<Participant, { status: 'pending' }>;
export type AdmittedGuest = Extract<Participant, { status: 'admitted' }>;

export const IDLE_LIVE: LiveHostState = { phase: 'idle', lastError: null };

/** Names in a sentence, at most `max` of them: "Ann, Mo and 3 more". */
export function namesOf(names: string[], max = 2): string {
  if (names.length <= max) return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

export const hasRoom = (state: LiveHostState): state is LiveRoomState => state.phase === 'active' || state.phase === 'reconnecting';

/** The session a command names, or null while there is none. */
export const liveRun = (state: LiveHostState): LiveRun | null =>
  state.phase === 'idle' ? null : { workspaceKey: state.workspaceKey, runId: state.runId };

/** Whether two states are the same session (a command for one never reaches the other). */
export const sameRun = (a: LiveRun | null, b: LiveRun | null) => !!a && !!b && a.workspaceKey === b.workspaceKey && a.runId === b.runId;

/**
 * Whether `state` is for the project opening the editor shows. A state for an opening that has gone (a late event
 * from the session that closed with it) shows as no session at all.
 */
export const liveFor = (state: LiveHostState, workspaceKey: string | null | undefined): LiveHostState =>
  state.phase === 'idle' || state.workspaceKey === workspaceKey ? state : IDLE_LIVE;

export const DURATION_CHOICES: ReadonlyArray<{ id: SessionDuration; label: string }> = [
  { id: '30m', label: '30 minutes' },
  { id: '2h', label: '2 hours' },
  { id: '8h', label: '8 hours' },
  { id: 'project', label: 'Until closed' }
];

export const ROLE_LABELS: Readonly<Record<GuestRole, string>> = {
  viewer: 'Viewer',
  'copy-editor': 'Copy editor',
  collaborator: 'Collaborator'
};

/** The roles the host picks from for a guest, from the least it may do to the most. */
export const OFFERED_ROLES: readonly GuestRole[] = GUEST_ROLES;

/** What each role may do, as the Share popover says it under the guests in the session (#1318). */
export const ROLES_HINT =
  'Viewers watch. Copy editors change the words and pictures on your pages, but not the layout, styles or where links go. Collaborators can change those too.';

/**
 * The relay's clock, read when a state arrived and carried forward on this computer's monotonic clock, so a change to
 * this computer's clock between states moves no countdown and no grant.
 */
export interface RelayClock {
  relayAt: number;
  monoAt: number;
}
export const readRelayClock = (state: LiveRoomState, now = Date.now(), mono = performance.now()): RelayClock => ({
  relayAt: now + state.relayClockOffsetMs,
  monoAt: mono
});
/** The relay's time now, from its clock as last read. */
export const relayNow = (clock: RelayClock, mono = performance.now()) => Math.round(clock.relayAt + (mono - clock.monoAt));

/** How long is left of the session, never below zero. */
export const remainingMs = (state: LiveRoomState, at: number) => Math.max(0, state.expiresAt - at);

/** A span as the toolbar says it: `1h 05m`, `12m`, `45s`. Rounded up, so a session never reads as over before it is. */
export function formatSpan(ms: number): string {
  if (ms <= 0) return '0s';
  if (ms < MINUTE) return `${Math.ceil(ms / 1000)}s`;
  const minutes = Math.ceil(ms / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** A span in words, for screen readers and titles: `1 hour 5 minutes`, `12 minutes`, `45 seconds`. */
export function spanWords(ms: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (ms < MINUTE) return plural(Math.max(0, Math.ceil(ms / 1000)), 'second');
  const minutes = Math.ceil(ms / MINUTE);
  if (minutes < 60) return plural(minutes, 'minute');
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${plural(h, 'hour')} ${plural(m, 'minute')}` : plural(h, 'hour');
}

/** How often the time left should be redrawn: every second in its last minute, otherwise as each minute turns. */
export function tickMs(state: LiveRoomState, at: number): number {
  const left = remainingMs(state, at);
  if (left <= MINUTE) return 1000;
  // Wake as the rounded-up minute changes, and never wait long.
  return Math.min(MINUTE, (left % MINUTE || MINUTE) + 50);
}

/**
 * The name the host sees for each guest (#1796): their own, unless someone else in the session (waiting or in it) has
 * the same one, ignoring case. Then the first to arrive keeps it, and each one after is numbered in the order they
 * arrived ("Clara (2)"), skipping a number someone already goes by, so no two rows, buttons or dialogs read the same.
 * `shown` are names still on screen for guests no longer in the roster (a request just declined, held a moment in
 * Share): those are taken too, so the guest after one never shows under the same name beside it.
 */
export function distinctNames(
  participants: readonly Pick<Participant, 'guestId' | 'displayName'>[],
  shown: Iterable<string> = []
): Map<string, string> {
  const key = (name: string) => name.trim().toLocaleLowerCase();
  const held = [...shown].map(key);
  const taken = new Set([...participants.map((p) => key(p.displayName)), ...held]);
  const seen = new Map<string, number>(held.map((k) => [k, 1]));
  const names = new Map<string, string>();
  for (const p of participants) {
    const k = key(p.displayName);
    let n = (seen.get(k) ?? 0) + 1;
    if (n === 1) {
      seen.set(k, 1);
      names.set(p.guestId, p.displayName);
      continue;
    }
    while (taken.has(key(`${p.displayName} (${n})`))) n++;
    seen.set(k, n);
    taken.add(key(`${p.displayName} (${n})`));
    names.set(p.guestId, `${p.displayName} (${n})`);
  }
  return names;
}

/** The session's guests, each by the name the host sees (see distinctNames). */
const namedGuests = (state: LiveHostState, shown?: Iterable<string>): Participant[] => {
  if (!hasRoom(state)) return [];
  const names = distinctNames(state.participants, shown);
  return state.participants.map((p) => (names.get(p.guestId) === p.displayName ? p : { ...p, displayName: names.get(p.guestId)! }));
};
export const waitingGuests = (state: LiveHostState, shown?: Iterable<string>): WaitingGuest[] =>
  namedGuests(state, shown).filter((p): p is WaitingGuest => p.status === 'pending');
export const admittedGuests = (state: LiveHostState, shown?: Iterable<string>): AdmittedGuest[] =>
  namedGuests(state, shown).filter((p): p is AdmittedGuest => p.status === 'admitted');

/** What the Share button says: its text, the fuller words for its name, and its weight. */
export interface LivePill {
  kind: 'idle' | 'busy' | 'live' | 'reconnecting';
  text: string;
  label: string;
}

/** `waiting`: how many requests are still to be answered, when some are answered and not yet let go by the roster. */
export function livePill(state: LiveHostState, at: number, waiting = waitingGuests(state).length): LivePill {
  switch (state.phase) {
    case 'idle':
      return { kind: 'idle', text: 'Share', label: 'Share: start a live session' };
    case 'starting':
      return { kind: 'busy', text: 'Starting…', label: 'Share: the live session is starting' };
    case 'stopping':
      return { kind: 'busy', text: 'Ending…', label: 'Share: the live session is ending' };
    case 'reconnecting': {
      const people = admittedGuests(state).length;
      const words = [
        `${people} ${people === 1 ? 'guest' : 'guests'}`,
        ...(waiting ? [`${waiting} waiting to join`] : []),
        ...(state.locked ? ['locked'] : [])
      ];
      return { kind: 'reconnecting', text: 'Reconnecting…', label: `Share: the live session is reconnecting, ${words.join(', ')}` };
    }
    case 'active': {
      const people = admittedGuests(state).length;
      const left = remainingMs(state, at);
      const timed = state.duration !== 'project';
      const words = [
        `${people} ${people === 1 ? 'guest' : 'guests'}`,
        ...(waiting ? [`${waiting} waiting to join`] : []),
        ...(state.locked ? ['locked'] : []),
        ...(timed ? [`${spanWords(left)} left`] : [])
      ];
      return { kind: 'live', text: timed ? `Live, ${formatSpan(left)} left` : 'Live', label: `Share: live session, ${words.join(', ')}` };
    }
  }
}

export interface TimeChoice {
  label: string;
  /** On the relay's clock; null for no end of its own. */
  expiresAt: number | null;
}

/**
 * How far the session can be extended: by 30 minutes, 1, 2 or 8 hours, or to the 24-hour cap, each only while it
 * stays within the cap (a session is never quietly cut short to fit). Nothing for a session that already lasts as
 * long as it can.
 */
export function extendChoices(state: LiveRoomState): TimeChoice[] {
  const cap = sessionDeadline(state.startedAt);
  const steps: Array<[number, string]> = [
    [30 * MINUTE, '30 minutes more'],
    [HOUR, '1 hour more'],
    [2 * HOUR, '2 hours more'],
    [8 * HOUR, '8 hours more']
  ];
  const choices: TimeChoice[] = steps
    .filter(([ms]) => state.expiresAt + ms <= cap)
    .map(([ms, label]) => ({ label, expiresAt: state.expiresAt + ms }));
  if (cap > state.expiresAt && !choices.some((c) => c.expiresAt === cap)) choices.push({ label: 'To the 24-hour limit', expiresAt: cap });
  return choices;
}

/** A time of day on the relay's clock, as this computer shows it. */
export const clockTime = (state: LiveRoomState, at: number) =>
  new Date(at - state.relayClockOffsetMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** A time on the relay's clock as a time of day, with "tomorrow" when it falls on the next day from `now`. */
export function clockDay(state: LiveRoomState, at: number, now: number): string {
  const when = new Date(at - state.relayClockOffsetMs);
  const today = new Date(now - state.relayClockOffsetMs);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const time = clockTime(state, at);
  if (when.toDateString() === today.toDateString()) return time;
  if (when.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${when.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
}

/**
 * The ends a guest's own access can be given: until the session ends, or for 15 or 30 minutes, 1 or 2 hours from now,
 * each only while it ends before the session does. Read at the moment one is picked, so "for 15 minutes" means from then.
 */
export function guestExpiryChoices(state: LiveRoomState, at: number): Array<TimeChoice & { id: string }> {
  const steps: Array<[string, number, string]> = [
    ['15m', 15 * MINUTE, 'For 15 minutes'],
    ['30m', 30 * MINUTE, 'For 30 minutes'],
    ['1h', HOUR, 'For 1 hour'],
    ['2h', 2 * HOUR, 'For 2 hours']
  ];
  return [
    { id: 'session', label: 'Whole session', expiresAt: null },
    ...steps.filter(([, ms]) => at + ms < state.expiresAt).map(([id, ms, label]) => ({ id, label, expiresAt: at + ms }))
  ];
}

/** How long a guest has left, in words, or null when its access lasts as long as the session. */
export function guestTimeLeft(state: LiveRoomState, guest: AdmittedGuest, at: number): string | null {
  if (guest.guestExpiresAt === null || guest.guestExpiresAt >= state.expiresAt) return null;
  return `${formatSpan(Math.max(0, guest.guestExpiresAt - at))} left`;
}

/** What a screen reader hears when guests start waiting: their names, together when they asked at once. */
export function joinNotice(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} wants to join the live session`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} want to join the live session`;
}

/**
 * Where the host is in the editor, for guests following it: the page the canvas shows (`pageId`, null for a view that
 * is not one page, such as a collection's layout) and its address in the preview (`route`, null when the canvas shows
 * nothing the preview serves, such as a component edited everywhere), at the canvas's width. An ID or address guests
 * could not follow is sent as none.
 */
export function hostPresence(view: { pageId: string | null; route: string | null }, viewport: number): Presence {
  const width = Math.min(
    MAX_VIEWPORT_WIDTH,
    Math.max(MIN_VIEWPORT_WIDTH, Math.round(Number.isFinite(viewport) ? viewport : MIN_VIEWPORT_WIDTH))
  );
  const pageId = view.pageId && view.pageId.length <= MAX_ID_LENGTH ? view.pageId : null;
  return { pageId, viewportWidth: width, selection: null, previewPath: view.route === null ? null : previewPathOf(view.route) };
}

/**
 * A selection the others in a live session can be shown (#766): on the page shown (or its header or footer), within the
 * protocol's bounds, as a plain copy. Null for anything else: a component edited everywhere, a layout, nothing.
 */
export function sharedSelection(selection: ElementRef | null, pageId: string | null): ElementRef | null {
  if (!selection || !pageId) return null;
  const { owner } = selection;
  if (!(owner.kind === 'page' && owner.id === pageId) && owner.kind !== 'shell') return null;
  const ids = [
    owner.id,
    selection.nodeId,
    ...selection.instancePath,
    ...(selection.itemPath ?? []),
    selection.partId ?? '',
    selection.slot ?? ''
  ];
  if (
    ids.some((id) => id.length > MAX_ID_LENGTH) ||
    selection.instancePath.length > MAX_SELECTION_DEPTH ||
    (selection.itemPath?.length ?? 0) > MAX_SELECTION_DEPTH
  )
    return null;
  return {
    owner: { kind: owner.kind, id: owner.id },
    instancePath: [...selection.instancePath],
    nodeId: selection.nodeId,
    ...(selection.partId ? { partId: selection.partId } : {}),
    ...(selection.itemPath ? { itemPath: [...selection.itemPath] } : {}),
    ...(selection.slot ? { slot: selection.slot } : {})
  };
}

/** An address as a URL serializes its path and query (so it compares equal to what a guest's browser reports), or null. */
export function previewPathOf(route: string): string | null {
  const base = 'http://preview.invalid';
  try {
    const url = new URL(route, base);
    const path = `${url.pathname}${url.search}`;
    return url.origin === base && route.startsWith('/') && isPreviewTarget(path) && /^[\x21-\x7e]+$/.test(path) && !/["<>`{}]/.test(path)
      ? path
      : null;
  } catch {
    return null;
  }
}

/** Whether to send a presence: only a change from what was last sent, for the same session. */
export const presenceKey = (run: LiveRun, presence: Presence) => `${run.workspaceKey}\n${run.runId}\n${JSON.stringify(presence)}`;

/**
 * Why this computer's AI can't take a collaborator's requests now, as the Share menu says it beside Allow AI editing
 * (#1805), or null while it can, or while Settings and the providers are still loading. As Chat does, it counts no
 * provider chosen, the chosen one without a key (or a server address), and a local server that failed its last check.
 */
export function hostAiProblem(providers: readonly ProviderStatus[], settings: Pick<AppSettings, 'ai'> | null): string | null {
  if (!settings || providers.length === 0) return null;
  if (settings.ai?.enabled === false) return 'AI features are off in App settings, so collaborators can’t use AI.';
  const provider = providers.find((p) => p.id === settings.ai.provider);
  if (!provider?.configured) return 'Connect an AI provider in App settings to let collaborators use AI.';
  if (provider.id === 'local' && provider.check && !provider.check.ok)
    return 'Your local AI server didn’t respond the last time it was checked. Check it in App settings to let collaborators use AI.';
  return null;
}
