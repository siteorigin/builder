import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type {
  LiveActivity,
  RemoteAi,
  RemoteAiSendResult,
  RemoteEnding,
  RemoteJoinResult,
  RemoteParticipant,
  RemotePresence,
  KeptDraft,
  RemoteState,
  RuntimeState
} from '@shared/api';
import { NO_AI_ACCESS, readAiAccess, readAiTurnEvent, type LiveAiAccess, type LiveAiTurn } from '@shared/live/ai';
import { LIVE_CLOSE_CODES } from '@shared/live/close-codes';
import { CHAT_HOLD_TIMES, heldDue, heldNow, holdCursor, sendsRemark, type HeldCursor } from '@shared/live/chat';
import { Keepalive, KEEPALIVE_INTERVAL_MS, KEEPALIVE_PING, KEEPALIVE_PONG, KEEPALIVE_TIMEOUT_MS } from '@shared/live/keepalive';
import { protocolErrorMessage } from '@shared/live/protocol-error';
import {
  CURSOR_BACKLOG_BYTES,
  CURSOR_IDLE_MS,
  CURSOR_INTERVAL_MS,
  LIVE_PROTOCOL_VERSION,
  MAX_CURSOR_BYTES,
  MAX_ID_LENGTH,
  type GuestRole
} from '@shared/live/limits';
import {
  encodeFrame,
  normalizeDisplayName,
  parseFrame,
  readHistoryState,
  readHistoryUndone,
  NO_LIVE_HISTORY,
  type LiveHistoryState,
  utf8Length,
  type Frame,
  type FrameOf,
  type GuestToRelay,
  type Presence,
  type RpcError
} from '@shared/live/messages';
import {
  withFontNotices,
  type LiveApplyResult,
  type LiveDelivery,
  type LiveProjectChanged,
  type LiveProjectSnapshot
} from '@shared/live/snapshot';
import { isGuestNotes, type GuestNotes, type LiveNoteResult } from '@shared/live/notes';
import { readThemeReleases } from '@catalogue/host-themes';
import { parseInviteLink, relaySocketUrl, roomPreviewOrigin, roomSocketPath } from '@shared/live/relay-url';
import { canCall, readsProject, type LiveMethod } from '@shared/live/roles';
import { checkRpcRequest } from '@shared/live/capabilities';
import { LOCK_COMMAND_SCHEMA, readLockChanged, readLockView, type LockChanged, type LockView } from '@shared/live/element-locks';
import { GuestPreviewServer, redeemPreviewTicket, REMOTE_PREVIEW_HEADER, type RedeemResult } from './guest-preview';
import { isChunkPayload, SnapshotAssembly } from './snapshot-chunks';
import type { LiveSocketFactory } from './host';

/**
 * This app as a guest in another computer's live session: the remote shell's connection (#766), in the main process.
 * One outbound WebSocket to the room's socket on the relay carries the guest's place (the waiting room, admission,
 * role changes and every ending), the host's project as it changes, the others' presence, and the guest's calls into
 * the host's editor (`project.snapshot`, and a collaborator's `project.apply`), which the host checks again before
 * anything runs (host.ts). A collaborator the host allows AI editing also asks the host's AI from here (#769); its own
 * requests' progress comes back to it alone, and is kept here while the join lasts. A dropped connection takes the same place back with the relay's resume token for as long
 * as the relay keeps it.
 *
 * The host's preview is shown through this computer's own loopback server (guest-preview.ts): each preview ticket the
 * relay sends is redeemed here for the preview cookie, which never leaves the main process.
 *
 * The editor reads all of it through `remote:*` events and the `remote` API, by join: one join's state, project and
 * presence never reach the next.
 */

/** How many times notes the host would not give are asked for again, before the next change it tells of. */
const NOTES_RETRIES = 5;

export type RemoteChannel =
  | 'remote:state'
  | 'remote:changed'
  | 'remote:reload'
  | 'remote:presence'
  | 'remote:ai'
  | 'remote:notes'
  | 'remote:undone'
  | 'remote:element-lock';

export interface LiveGuestContext {
  emit(channel: 'remote:state', payload: RemoteState): void;
  emit(channel: 'remote:changed', payload: { joinId: string; snapshot: LiveProjectSnapshot }): void;
  emit(channel: 'remote:reload', payload: { joinId: string; revision: number | null }): void;
  emit(channel: 'remote:presence', payload: RemotePresence): void;
  emit(channel: 'remote:ai', payload: RemoteAi): void;
  emit(channel: 'remote:notes', payload: { joinId: string; notes: GuestNotes }): void;
  emit(channel: 'remote:undone', payload: { joinId: string; label: string }): void;
  /** `change` null: the host forgot every claim (it took the room on a new connection), so each is made again. */
  emit(channel: 'remote:element-lock', payload: { joinId: string; change: LockChanged | null }): void;
}

/** How many of its own AI requests a join keeps, newest last. */
export const REMOTE_AI_TURNS = 50;

export interface LiveGuestTimings {
  /** How long a new connection has to be told its place before it is given up. */
  handshakeMs: number;
  /** How long a call into the host's editor may take before it is given up. */
  callMs: number;
  /** Reconnect delays: doubling from the first, up to the most, each with some jitter. */
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** How long the guest keeps taking its place back after the connection drops: a little past the relay's grace. */
  reconnectForMs: number;
  /** Presence updates this close together go out as one: the relay passes on only a few a second. */
  presenceMs: number;
  /** How long a snapshot the host was too busy to send waits before it is asked for again. */
  busyRetryMs: number;
  /** How long another collaborator's edit shows it as editing (#768). */
  activityMs: number;
  /** How long the host's or another collaborator's pointer stays shown once it stops moving (#4645). */
  cursorMs: number;
  /** How long a cursor chat remark is shown since it was last heard being typed, and once sent (#4646). */
  chatTypingMs: number;
  chatLingerMs: number;
  /**
   * How long a change sent in parts (#3888) may take to arrive whole, from its first part: one that does not is given
   * up, and the project asked for again. A request answered in parts has its call's deadline instead.
   */
  partsMs: number;
  /** How often the guest pings the relay once it has its place (keepalive.ts). */
  keepaliveMs: number;
  /** How long the socket may go without a word from the relay before it is taken for dead and the place taken back. */
  silenceMs: number;
}

export const LIVE_GUEST_TIMINGS: LiveGuestTimings = {
  handshakeMs: 20_000,
  callMs: 30_000,
  backoffBaseMs: 500,
  backoffMaxMs: 10_000,
  reconnectForMs: 150_000,
  presenceMs: 150,
  busyRetryMs: 1_000,
  activityMs: 3_000,
  cursorMs: CURSOR_IDLE_MS,
  ...CHAT_HOLD_TIMES,
  partsMs: 30_000,
  keepaliveMs: KEEPALIVE_INTERVAL_MS,
  silenceMs: KEEPALIVE_TIMEOUT_MS
};

/** What the guest manager needs that tests replace: the socket, the preview server and ticket redemption. */
export interface LiveGuestOptions {
  createSocket?: LiveSocketFactory;
  timings?: Partial<LiveGuestTimings>;
  createPreview?: (refreshing: () => Promise<void> | null) => PreviewServer;
  redeem?: (previewOrigin: string, ticket: string, signal: AbortSignal) => Promise<RedeemResult>;
}

type PreviewServer = Pick<GuestPreviewServer, 'start' | 'setTarget' | 'close' | 'url' | 'secret'>;

/**
 * How the editor's window reaches the host's preview: the loopback server's address, and the header and secret the
 * main process adds to that window's requests to it (guest-preview.ts REMOTE_PREVIEW_HEADER).
 */
export interface RemotePreviewAccess {
  url: string;
  header: string;
  secret: string;
}

const OPEN = 1;
/** How long an `ended` status waits for the close after it, which may say the host stayed away too long. */
const ENDING_CLOSE_WAIT_MS = 1_000;
/** The longest a guest waits before asking again for a project it could not be sent once it is open (#3888). */
const BEHIND_RETRY_MAX_MS = 30_000;
/** Numbers each edit shown, so the editor tells a new one from one it already shows. */
let activitySeq = 0;
/** The host's pointer among the others' (Join.cursors): never a guest ID, which has no colon. */
const HOST_CURSOR = ':host';
/** The code the guest closes a connection it gives up on with (one of the codes a client may send). */
const ABANDONED = 4000;

/** What each ending tells the author, back on the Welcome screen. */
export const ENDING_MESSAGES: Readonly<Record<RemoteEnding, string>> = {
  left: 'You left the live session.',
  declined: 'The host declined your request to join.',
  kicked: 'The host removed you from the live session.',
  'expired-guest': 'Your access to the live session has ended.',
  'expired-session': 'The live session has reached its end.',
  ended: 'The host ended the live session.',
  'host-gone': 'The live session closed because the host did not come back in time.',
  locked: 'The host has locked this live session, so nobody new can join.',
  full: 'This live session is full.',
  replaced: 'Your place in the live session was taken up by another connection.',
  lost: 'The connection to the live session was lost, and your place in it was not kept. Join again with the invite link.',
  unavailable: 'The live session could not be reached. Check the invite link and your connection, then try again.',
  missing: 'There is no live session at this invite link. It may have ended, or the link may be wrong: check it with the host.',
  gone: 'The live session ended while this computer was reconnecting to it.',
  refused: 'The relay refused this connection to the live session.'
};

/** A call's answer; a call the connection let down says whether it left this computer (LiveDelivery, #4650). */
type CallAnswer = { ok: true; result: unknown } | { ok: false; error: RpcError; delivery?: LiveDelivery };

type PendingCall = {
  method: string;
  resolve: (answer: CallAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
  /** The snapshot this call is being answered with in parts (#3888), from the first part to the last. */
  parts?: SnapshotAssembly;
};

interface Join {
  joinId: string;
  relayUrl: string;
  roomId: string;
  displayName: string;
  socketUrl: string;
  previewOrigin: string;
  phase: 'joining' | 'waiting' | 'admitted';
  socket: WebSocket | null;
  /** Bumped for every new socket, so what arrives on an old one is ignored. */
  socketSeq: number;
  /** The socket has been told its place since it opened (a status arrived). */
  placed: boolean;
  resumeToken: string | null;
  guestId: string | null;
  role: GuestRole;
  projectName: string;
  guestExpiresAt: number | null;
  sessionExpiresAt: number;
  /** The relay's clock as last read (`now` on a frame) and this process's monotonic clock then. */
  relayAt: number;
  monoAt: number;
  hostConnected: boolean;
  reconnecting: boolean;
  lostSince: number | null;
  retries: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  /** Pings the relay while the current socket holds the place, and gives the socket up once the relay falls silent. */
  keepalive: Keepalive | null;
  /** What the last join on the current socket ran into, for the close that follows. */
  refusal: 'resume' | 'full' | null;
  /** This guest's requests to the host's AI (#769): what the host allows, the requests made, and the one running. */
  ai: { access: LiveAiAccess; turns: LiveAiTurn[]; activeRunId: string | null; workingSince?: number };
  /** What this guest's own Undo and Redo would take in the host's project, as the host last said (#4648). */
  history: LiveHistoryState;
  calls: Map<string, PendingCall>;
  nextCall: number;
  participants: RemoteParticipant[];
  hostPresence: Presence | null;
  guestPresence: Map<string, Presence>;
  /** Where this app is, as the editor last said: sent while a collaborator, and again on every return. */
  ownPresence: Presence | null;
  presenceSent: string | null;
  presenceTimer: ReturnType<typeof setTimeout> | null;
  /** The others connected when this app's presence was last sent with them listed, so one who arrives or comes back is sent it. */
  presentedTo: Set<string>;
  /** Each other collaborator's latest edit (#768), until it is no longer shown, and the one timer that takes them off. */
  activity: Map<string, LiveActivity & { until: number }>;
  /**
   * Where the host's pointer is and each other collaborator's (#4645, the host's keyed HOST_CURSOR), until it has stood
   * still for `cursorMs`: taken off by the activity timer too, as its cursor chat remark is once its time is up (#4646).
   */
  cursors: Map<string, HeldCursor>;
  activityTimer: ReturnType<typeof setTimeout> | null;
  /**
   * When the editor was last told where everyone is (performance.now()), and the telling a pointer's move waits for:
   * the moves of every pointer together reach it at most every CURSOR_INTERVAL_MS, however many there are.
   */
  presenceAt: number;
  cursorsTimer: ReturnType<typeof setTimeout> | null;
  /** The host's project as last received, and the snapshot being asked for. */
  latest: LiveProjectSnapshot | null;
  /**
   * The host has answered a request for its project since this guest was let in, saying which revision its preview
   * serves: only then is the project handed to the editor, so its first page is never taken for a later revision.
   */
  opened: boolean;
  /** The last request for the host's project failed. */
  fetchFailed: boolean;
  fetching: Promise<LiveProjectSnapshot | null> | null;
  refetch: boolean;
  /**
   * Each time this guest is made a viewer it counts up (#4324): an answer to a request made before that is of a time
   * the guest no longer reads, even once it reads the project again.
   */
  readings: number;
  busyTimer: ReturnType<typeof setTimeout> | null;
  /** Requests for the project in a row that could not be answered after it was opened, for the delay before the next. */
  behindRetries: number;
  /** The socket the host's availability was last reported on (its socketSeq), so a second report on it is a takeover. */
  availabilityOn: number;
  /** A change the host is sending in parts (#3888), and the deadline for its last part. */
  pushParts: SnapshotAssembly | null;
  pushTimer: ReturnType<typeof setTimeout> | null;
  /**
   * The host's pinned notes (#770) as last received, once the editor has asked for them (null before), and the request
   * for them under way: asked again whenever the host says they changed, and on coming back.
   */
  notes: GuestNotes | null;
  /** The editor has asked for the notes this join: from then on they are kept read, also after a read that failed. */
  notesWanted: boolean;
  notesFetch: Promise<GuestNotes | null> | null;
  notesRefetch: boolean;
  /** Asks again for notes that could not be read (BUSY, the relay's backlog), a few times, each later than the last. */
  notesTimer: ReturnType<typeof setTimeout> | null;
  notesRetries: number;
  /** The last read of the notes failed: what is kept may be behind the host's. */
  notesStale: boolean;
  /**
   * What this guest typed for the host's project that the host does not have yet (#4650), kept for the editor while the
   * connection is down, by the id the editor gives it (the field and the revision typing began at). Only in this
   * process's memory, never on disk, and gone with the join or the guest's editing: made a viewer, it is let go.
   */
  drafts: Map<string, KeptDraft>;
  tooLarge: boolean;
  hostRuntime: RuntimeState['state'] | null;
  /** The latest project revision the host said its preview serves (preview:reload), or null before it said one. */
  previewRevision: number | null;
  preview: {
    server: PreviewServer | null;
    /** The loopback address, once the first cookie is in place; it stays the same for the whole join. */
    url: string | null;
    problem: string | null;
    lastTicket: string | null;
    queued: string | null;
    redeeming: Promise<void> | null;
    abort: AbortController | null;
    /** One automatic retry, by taking the place back for a fresh ticket, per ticket that failed. */
    retried: boolean;
  };
  /**
   * The session ended with a status (`ended`) whose close, arriving next, may say more (the host stayed away too
   * long): the ending waits a moment for it.
   */
  endingAs: RemoteEnding | null;
  endingTimer: ReturnType<typeof setTimeout> | null;
  /** Answers join(), until the relay has said where the guest stands. */
  joined: ((result: RemoteJoinResult) => void) | null;
  ended: boolean;
}

const unavailable = (message: string): RpcError => ({ code: 'UNAVAILABLE', message, recoverable: true });

/**
 * A call's arguments as the host receives them: written as JSON, so a field left undefined is not there at all. Null
 * for arguments that can't be written (a BigInt, a cycle), which could never be sent.
 */
function asSent(args: unknown[]): unknown[] | null {
  try {
    return JSON.parse(JSON.stringify(args)) as unknown[];
  } catch {
    return null;
  }
}

/** The most drafts one join keeps for the editor (#4650), and the most one of them may hold, as JSON. */
export const GUEST_DRAFTS_MAX = 200;
export const GUEST_DRAFT_BYTES_MAX = 512 * 1024;

/** A draft the editor asked to keep, when it is one: a copy of it, cut loose from the editor's own. */
function readGuestDraft(value: unknown): KeptDraft | null {
  if (!isRecord(value)) return null;
  const { id, kind, seq, at, data } = value;
  if (typeof id !== 'string' || !id || id.length > 512 || typeof kind !== 'string' || !kind || kind.length > 64) return null;
  if (!Number.isSafeInteger(seq) || (seq as number) < 0 || typeof at !== 'number' || !Number.isFinite(at)) return null;
  let json: string | undefined;
  try {
    json = JSON.stringify(data);
  } catch {
    return null;
  }
  if (json === undefined || json.length > GUEST_DRAFT_BYTES_MAX) return null;
  return { id, kind, seq: seq as number, at, data: JSON.parse(json) as unknown };
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

const SEVERITIES: ReadonlySet<unknown> = new Set(['error', 'warning', 'info']);

/** Whether a value is one of Project health's findings, as the editor reads them. */
const isDiagnostic = (d: unknown): boolean =>
  isRecord(d) &&
  SEVERITIES.has(d.severity) &&
  typeof d.code === 'string' &&
  typeof d.message === 'string' &&
  (d.owner === undefined || (isRecord(d.owner) && typeof d.owner.kind === 'string' && typeof d.owner.id === 'string')) &&
  ['nodeId', 'site', 'entryId'].every((key) => d[key] === undefined || typeof d[key] === 'string');

/**
 * Whether a value is a snapshot as guests are sent them, with the documents the editor opens it by: the site and its
 * home page, the pages, components, tokens, assets and collections. Anything less is never shown. Its Project health
 * findings are kept to those the editor can read.
 */
function isSnapshot(value: unknown): value is LiveProjectSnapshot {
  if (!isRecord(value) || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) return false;
  if (
    typeof value.readOnly !== 'boolean' ||
    typeof value.aiBusy !== 'boolean' ||
    !isRecord(value.runtime) ||
    typeof value.runtime.state !== 'string'
  )
    return false;
  // What a copy editor may change, by design: lists of property names.
  if (
    !isRecord(value.copyEditable) ||
    !Object.values(value.copyEditable).every((props) => Array.isArray(props) && props.every((p) => typeof p === 'string'))
  )
    return false;
  // Project health's findings, when the host could send them (#1797): only those the editor can count and say. One it
  // could not never keeps the documents from being shown; findings that are no list are as good as not sent.
  if (Array.isArray(value.diagnostics)) value.diagnostics = value.diagnostics.filter(isDiagnostic);
  else delete value.diagnostics;
  // The definitions the host vouches are as the app bundles them, by hash (#2184): anything else vouches for none.
  if (!isRecord(value.shipped) || !Object.values(value.shipped).every((hash) => typeof hash === 'string')) delete value.shipped;
  // The releases those come from (#4995): only with them, and only each one named by a theme ID, version and digest.
  const releases = value.shipped ? readThemeReleases(value.releases) : undefined;
  if (releases) value.releases = releases;
  else delete value.releases;
  const state = value.state;
  if (!isRecord(state) || !isRecord(state.site) || typeof state.site.homePageId !== 'string' || !Array.isArray(state.site.pageOrder))
    return false;
  if (!isRecord(state.pages) || !Object.hasOwn(state.pages, state.site.homePageId) || !isRecord(state.pages[state.site.homePageId]))
    return false;
  return ['components', 'tokens', 'assets', 'collections', 'manifest'].every((key) => isRecord(state[key]));
}

/** The revision a snapshot the host was asked for says its preview serves, when it says (host.ts adds it to the answer). */
const previewRevisionOf = (value: unknown): number | null => {
  const at = isRecord(value) ? value.previewRevision : undefined;
  return typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 ? at : null;
};

export class LiveGuestManager {
  /** The join under way, from asking to join until it ends. */
  private current: Join | null = null;
  /** Requests sent to the host's AI and not answered yet: AI features turned off meanwhile stop each once the host names it, even if they are on again by then (#3385). */
  private readonly pendingAi = new Set<{ stop: boolean }>();
  private lastEnded: { reason: RemoteEnding; message: string } | null = null;
  private readonly createSocket: LiveSocketFactory;
  private readonly createPreview: NonNullable<LiveGuestOptions['createPreview']>;
  private readonly redeem: NonNullable<LiveGuestOptions['redeem']>;
  private readonly timings: LiveGuestTimings;
  /** The preview's address and secret changed: the main process lets the editor's window reach it, or stops. */
  onPreviewAccess: ((access: RemotePreviewAccess | null) => void) | null = null;
  private access: RemotePreviewAccess | null = null;

  constructor(
    private readonly ctx: LiveGuestContext,
    options: LiveGuestOptions = {}
  ) {
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.createPreview = options.createPreview ?? ((refreshing) => new GuestPreviewServer(refreshing));
    this.redeem = options.redeem ?? ((origin, ticket, signal) => redeemPreviewTicket(origin, ticket, { signal }));
    this.timings = { ...LIVE_GUEST_TIMINGS, ...options.timings };
  }

  /** How the editor reaches the host's preview, once it may; null otherwise. */
  get previewAccess(): RemotePreviewAccess | null {
    return this.access;
  }

  /** Whether this app holds, or is asking for, a place in a live session. */
  get active(): boolean {
    return this.current !== null;
  }

  get state(): RemoteState {
    const join = this.current;
    if (!join) return { phase: 'idle', ended: this.lastEnded };
    const base = {
      joinId: join.joinId,
      relayUrl: join.relayUrl,
      roomId: join.roomId,
      displayName: join.displayName,
      hostConnected: join.hostConnected,
      reconnecting: join.reconnecting
    };
    if (join.phase !== 'admitted' || !join.guestId) return { ...base, phase: join.phase === 'joining' ? 'joining' : 'waiting' };
    return {
      ...base,
      phase: 'admitted',
      guestId: join.guestId,
      role: join.role,
      projectName: join.projectName,
      guestExpiresAt: join.guestExpiresAt,
      sessionExpiresAt: join.sessionExpiresAt,
      relayClockOffsetMs: this.relayNow(join) - Date.now(),
      hostRuntime: join.hostRuntime,
      previewRevision: join.previewRevision,
      previewUrl: join.preview.url,
      previewProblem: join.preview.problem,
      tooLarge: join.tooLarge,
      participants: join.participants.map((p) => ({ ...p })),
      // A viewer edits nothing, so it undoes nothing, whatever was said before it was made one.
      history: readsProject(join.role) ? join.history : NO_LIVE_HISTORY
    };
  }

  // -------------------------------------------------------------------------
  // Joining and leaving

  /**
   * Ask for a place in the live session an invite link names, under a display name. Resolves once the relay has said
   * where the guest stands (waiting, or let straight back in), or with why it could not join.
   */
  async join(opts: unknown): Promise<RemoteJoinResult> {
    const { inviteLink, displayName: rawName } = (opts ?? {}) as { inviteLink?: unknown; displayName?: unknown };
    const invite = parseInviteLink(inviteLink);
    if (!invite) return { ok: false, message: 'Paste the whole invite link the host shared, such as https://siteorigin.link/s/….' };
    const displayName = normalizeDisplayName(rawName);
    if (!displayName) return { ok: false, message: 'Enter the name the host will see, up to 40 characters.' };
    if (this.current) return { ok: false, message: 'Leave the live session you are in before joining another.' };
    // Held from the first moment, before anything is awaited: a project opened here, or Leave, meanwhile ends it.
    const join: Join = {
      joinId: randomUUID(),
      relayUrl: invite.relayUrl,
      roomId: invite.roomId,
      displayName,
      socketUrl: relaySocketUrl(invite.relayUrl, roomSocketPath(invite.roomId)),
      previewOrigin: '',
      phase: 'joining',
      socket: null,
      socketSeq: 0,
      placed: false,
      resumeToken: null,
      guestId: null,
      role: 'viewer',
      projectName: '',
      guestExpiresAt: null,
      sessionExpiresAt: 0,
      relayAt: Date.now(),
      monoAt: performance.now(),
      hostConnected: true,
      reconnecting: false,
      lostSince: null,
      retries: 0,
      retryTimer: null,
      handshakeTimer: null,
      keepalive: null,
      refusal: null,
      ai: { access: NO_AI_ACCESS, turns: [], activeRunId: null },
      history: NO_LIVE_HISTORY,
      calls: new Map(),
      nextCall: 0,
      participants: [],
      hostPresence: null,
      guestPresence: new Map(),
      ownPresence: null,
      presenceSent: null,
      presenceTimer: null,
      presentedTo: new Set(),
      activity: new Map(),
      cursors: new Map(),
      presenceAt: -Infinity,
      cursorsTimer: null,
      activityTimer: null,
      latest: null,
      opened: false,
      fetchFailed: false,
      fetching: null,
      refetch: false,
      readings: 0,
      busyTimer: null,
      behindRetries: 0,
      availabilityOn: -1,
      pushParts: null,
      pushTimer: null,
      notes: null,
      notesWanted: false,
      notesFetch: null,
      notesRefetch: false,
      notesTimer: null,
      notesRetries: 0,
      notesStale: false,
      drafts: new Map(),
      tooLarge: false,
      hostRuntime: null,
      previewRevision: null,
      preview: { server: null, url: null, problem: null, lastTicket: null, queued: null, redeeming: null, abort: null, retried: false },
      endingAs: null,
      endingTimer: null,
      joined: null,
      ended: false
    };
    this.current = join;
    this.lastEnded = null;
    const result = new Promise<RemoteJoinResult>((resolve) => (join.joined = resolve));
    this.publish();
    try {
      join.previewOrigin = await roomPreviewOrigin(invite.relayUrl, invite.roomId);
    } catch (error) {
      if (this.current === join) this.current = null;
      join.ended = true;
      join.joined = null;
      this.lastEnded = null;
      this.publish();
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    // Left, or ended by a project opened here, while the preview's address was worked out.
    if (join.ended) return result;
    this.connect(join);
    return result;
  }

  /** Leave the live session: the relay is told, so the host sees the place given up at once, and everything here goes. */
  leave(): void {
    const join = this.current;
    if (!join) return;
    this.sendFrame(join, { type: 'guest:leave' });
    this.end(join, 'left');
  }

  /** Let go of everything, as the app quits: the place is given up, as Leave gives it up. */
  dispose(): void {
    const join = this.current;
    if (!join) return;
    this.sendFrame(join, { type: 'guest:leave' });
    this.end(join, 'left', false);
  }

  private connect(join: Join): void {
    this.closeSocket(join);
    if (join.retryTimer) clearTimeout(join.retryTimer);
    join.retryTimer = null;
    const seq = ++join.socketSeq;
    join.refusal = null;
    join.placed = false;
    let socket: WebSocket;
    try {
      socket = this.createSocket(join.socketUrl);
    } catch {
      return this.onClose(join, null);
    }
    join.socket = socket;
    join.handshakeTimer = setTimeout(() => {
      if (join.socketSeq !== seq || join.placed) return;
      this.closeSocket(join, ABANDONED);
      this.onClose(join, null);
    }, this.timings.handshakeMs);
    socket.addEventListener('open', () => {
      if (join.socketSeq !== seq || join.ended) return;
      this.sendFrame(join, {
        type: 'guest:join',
        version: LIVE_PROTOCOL_VERSION,
        displayName: join.displayName,
        ...(join.resumeToken ? { resumeToken: join.resumeToken } : {})
      });
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      if (join.socketSeq !== seq || join.ended) return;
      // Anything at all from the relay says the socket is alive; the pong says nothing more.
      join.keepalive?.heard();
      if (event.data === KEEPALIVE_PONG) return;
      const read = parseFrame('relay-to-guest', event.data);
      // A frame this guest cannot read is the relay's to have refused; there is nothing to answer it with.
      if (read.ok) this.onFrame(join, read.frame);
    });
    socket.addEventListener('close', (event: CloseEvent) => {
      if (join.socketSeq !== seq) return;
      join.socket = null;
      this.stopKeepalive(join);
      this.onClose(join, event.code);
    });
    // A socket that fails also closes; the close says what happened.
    socket.addEventListener('error', () => undefined);
  }

  /** Close the current socket, if any, without treating it as a drop. */
  private closeSocket(join: Join, code = 1000): void {
    if (join.handshakeTimer) clearTimeout(join.handshakeTimer);
    join.handshakeTimer = null;
    this.stopKeepalive(join);
    const socket = join.socket;
    join.socket = null;
    join.socketSeq++;
    if (socket && socket.readyState <= OPEN) {
      try {
        socket.close(code);
      } catch {
        // Already closing.
      }
    }
  }

  private sendFrame(join: Join, frame: GuestToRelay): boolean {
    const socket = join.socket;
    if (!socket || socket.readyState !== OPEN) return false;
    const encoded = encodeFrame('guest-to-relay', frame);
    if (!encoded.ok) return false;
    try {
      socket.send(encoded.frame);
      return true;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // What the relay says

  private onFrame(join: Join, frame: FrameOf<'relay-to-guest'>): void {
    switch (frame.type) {
      case 'guest:status':
        return this.onStatus(join, frame);
      case 'room:state':
        join.sessionExpiresAt = frame.expiresAt;
        this.readClock(join, frame.now);
        return this.publish();
      case 'host:availability': {
        const back = !join.hostConnected && frame.connected;
        const gone = join.hostConnected && !frame.connected;
        // Connected again on a socket already told so: the host took the room on a new connection while its old one was
        // still open, and the old one answers nothing more, a project part way through being sent included (#3888).
        const replaced = join.hostConnected && frame.connected && join.availabilityOn === join.socketSeq;
        join.availabilityOn = join.socketSeq;
        join.hostConnected = frame.connected;
        // The host answers nothing asked of the connection it lost: what was waiting is answered now, not at its deadline.
        if (gone || replaced) this.failCalls(join, 'The host’s connection to the live session dropped.');
        // Its pointer goes with it (a connection that replaced its old one too), and shows again only once it moves on
        // the connection it is on now. Where it was is no longer known either: it says again once it holds the room
        // (onRoster in host.ts).
        const pointer = (!frame.connected || replaced) && join.cursors.delete(HOST_CURSOR);
        // So did whatever this app had selected to edit (#4647): the editor claims it again.
        if (replaced && join.role === 'collaborator' && join.phase === 'admitted')
          this.ctx.emit('remote:element-lock', { joinId: join.joinId, change: null });
        const place = (gone || replaced) && join.hostPresence !== null;
        if (place) join.hostPresence = null;
        if (pointer || place) {
          this.publishPresence(join);
          this.armActivity(join);
        }
        // Whatever the host changed while it was away reaches the editor now.
        if ((back || replaced) && join.phase === 'admitted') {
          void this.fetchSnapshot(join);
          if (join.notesWanted) {
            join.notesRetries = 0;
            void this.fetchNotes(join);
          }
          this.reload(join);
        }
        // A host back, or on a connection that replaced one still open, may not have heard where this app is: told
        // again, as it is now.
        if (frame.connected && join.phase === 'admitted') {
          join.presenceSent = null;
          this.schedulePresence(join);
        }
        return this.publish();
      }
      case 'room:roster': {
        join.participants = frame.participants.map((p) => ({
          guestId: p.guestId,
          displayName: p.displayName,
          role: p.role,
          colorSlot: p.colorSlot,
          connected: p.connected
        }));
        // Only collaborators share where they are, and only while connected: anyone gone, away, or made a viewer, is no
        // longer shown anywhere.
        const shown = (id: string) => join.participants.some((p) => p.guestId === id && p.role === 'collaborator' && p.connected);
        let dropped = false;
        for (const marks of [join.guestPresence, join.activity, join.cursors])
          for (const id of [...marks.keys()]) if (id !== HOST_CURSOR && !shown(id)) dropped = marks.delete(id) || dropped;
        if (dropped) {
          this.publishPresence(join);
          this.armActivity(join);
        }
        // Someone who has just arrived, or come back, has heard nothing of where this app is: told once, as it is now.
        const others = join.participants.filter((p) => p.guestId !== join.guestId && p.connected).map((p) => p.guestId);
        if (others.some((id) => !join.presentedTo.has(id))) {
          join.presenceSent = null;
          this.schedulePresence(join);
        }
        join.presentedTo = new Set(others);
        return this.publish();
      }
      case 'preview:reload':
        if (frame.revision !== undefined) this.notePreviewRevision(join, frame.revision);
        return this.reload(join);
      case 'rpc:response': {
        const call = join.calls.get(frame.requestId);
        if (!call) return;
        let answer: { ok: true; result: unknown } | { ok: false; error: RpcError } = frame.ok
          ? { ok: true, result: frame.result }
          : { ok: false, error: frame.error };
        // The project in parts (#3888): the call waits for the last, within its own deadline, and is answered with the
        // whole; a part out of turn, or one that does not add up, answers it as unavailable, so it is asked for again.
        if (frame.ok && frame.method === call.method && call.method === 'project.snapshot' && isChunkPayload(frame.result)) {
          call.parts ??= SnapshotAssembly.start(frame.result) ?? undefined;
          const step = call.parts
            ? call.parts.add(frame.result)
            : { ok: false as const, reason: 'The first part of the project did not come first.' };
          if (step.ok && !step.done) return;
          // What the parts make must be the project they said they were.
          const whole = step.ok && (step.value as { revision?: unknown } | null)?.revision === call.parts?.revision;
          answer =
            step.ok && whole
              ? { ok: true, result: step.value }
              : { ok: false, error: unavailable('The host’s project arrived incomplete. Try again shortly.') };
        }
        join.calls.delete(frame.requestId);
        clearTimeout(call.timer);
        // An answer for another method than was asked is no answer to this call.
        if (frame.method !== call.method)
          return call.resolve({
            ok: false,
            error: {
              code: 'INTERNAL',
              message: 'The host’s answer could not be read. Check the page before trying again.',
              recoverable: false
            }
          });
        return call.resolve(answer);
      }
      case 'rpc:event':
        return this.onEvent(join, frame);
      case 'presence:changed': {
        if (frame.participant.kind === 'host') join.hostPresence = frame.presence;
        else if (frame.participant.guestId !== join.guestId) join.guestPresence.set(frame.participant.guestId, frame.presence);
        return this.publishPresence(join);
      }
      case 'cursor:changed': {
        // The host's pointer while it is connected, and each other collaborator's while the roster lists it connected.
        const key = frame.participant.kind === 'host' ? HOST_CURSOR : frame.participant.guestId;
        const from = frame.participant.kind === 'guest' ? join.participants.find((p) => p.guestId === key) : null;
        if (
          frame.participant.kind === 'host' ? !join.hostConnected : key === join.guestId || from?.role !== 'collaborator' || !from.connected
        )
          return;
        // Its cursor chat remark (#4646) is held for its own time (holdCursor), so one whose clear was lost is not left showing.
        if (frame.cursor) join.cursors.set(key, holdCursor(join.cursors.get(key), frame.cursor, performance.now(), this.timings));
        else if (!join.cursors.delete(key)) return;
        // A pointer leaving is shown at once; a move, with every other made meanwhile, once its turn comes.
        if (frame.cursor) this.publishCursors(join);
        else this.publishPresence(join);
        return this.armActivity(join);
      }
      case 'activity:edited': {
        // Another collaborator's edit, shown for a moment while the roster lists them connected.
        const editor = join.participants.find((p) => p.guestId === frame.guestId);
        if (frame.guestId === join.guestId || join.role !== 'collaborator' || editor?.role !== 'collaborator' || !editor.connected) return;
        join.activity.set(frame.guestId, { seq: ++activitySeq, target: frame.target, until: performance.now() + this.timings.activityMs });
        this.publishPresence(join);
        return this.armActivity(join);
      }
      case 'protocol:error': {
        // A relay on another protocol version turns away every join (#4207): end with which side to update, before the
        // close it sends could be read as a link or a connection at fault.
        if (frame.code === 'UNSUPPORTED_VERSION' && !frame.requestId && !join.placed)
          return this.end(join, 'refused', true, protocolErrorMessage(frame));
        if (frame.code === 'AUTH_FAILED' && join.resumeToken) join.refusal = 'resume';
        else if (frame.code === 'ROOM_FULL') join.refusal = 'full';
        const call = frame.requestId ? join.calls.get(frame.requestId) : undefined;
        if (call && frame.requestId) {
          join.calls.delete(frame.requestId);
          clearTimeout(call.timer);
          const code: RpcError['code'] =
            frame.code === 'TOO_LARGE'
              ? 'TOO_LARGE'
              : frame.code === 'RATE_LIMITED'
                ? 'BUSY'
                : frame.code === 'FORBIDDEN'
                  ? 'PERMISSION_DENIED'
                  : 'INTERNAL';
          call.resolve({ ok: false, error: { code, message: protocolErrorMessage(frame), recoverable: code === 'BUSY' } });
        }
        return;
      }
    }
  }

  private onStatus(join: Join, frame: Frame<'relay-to-guest', 'guest:status'>): void {
    switch (frame.status) {
      case 'pending':
        this.placed(join);
        join.guestId = frame.guestId;
        join.resumeToken = frame.resumeToken;
        join.phase = 'waiting';
        this.answerJoin(join);
        return this.publish();
      case 'admitted': {
        const back = join.reconnecting;
        this.placed(join);
        const returning = join.phase === 'admitted';
        // Only a collaborator shares where it is: any other role stops sending it.
        const demoted = join.role === 'collaborator' && frame.role !== 'collaborator';
        // Made a viewer: the host's project is no longer this guest's to read (#4324).
        const unread = returning && readsProject(join.role) && !readsProject(frame.role);
        join.phase = 'admitted';
        join.guestId = frame.guestId;
        join.role = frame.role;
        join.projectName = frame.projectName;
        join.guestExpiresAt = frame.guestExpiresAt;
        join.sessionExpiresAt = frame.sessionExpiresAt;
        this.readClock(join, frame.now);
        if (frame.previewTicket) this.queueTicket(join, frame.previewTicket);
        if (demoted) {
          this.clearOwnPresence(join);
          // Only a collaborator is shown the others' edits.
          if (join.activity.size) {
            join.activity.clear();
            this.publishPresence(join);
          }
          // Only a collaborator has AI: the host has stopped this guest's request, and turned AI off until it says otherwise.
          this.loseAi(join, `The host made you ${frame.role === 'viewer' ? 'a viewer' : 'a copy editor'}, so this request was stopped.`);
        } else this.schedulePresence(join);
        if (unread) this.forgetProject(join);
        // On first admission, and on taking the place back after a drop (changes may have been missed), the host's
        // project is asked for; a role or deadline changing on a live connection needs no new copy, but a viewer made
        // one that reads the project (holding none) asks for it. A viewer never does (fetchSnapshot).
        if (!returning || back || !join.latest) void this.fetchSnapshot(join);
        // Notes the editor already holds may have changed while the connection was down.
        if (join.notesWanted && back) {
          join.notesRetries = 0;
          void this.fetchNotes(join);
        }
        this.answerJoin(join);
        return this.publish();
      }
      case 'declined':
        return this.end(join, 'declined');
      case 'kicked':
        return this.end(join, 'kicked');
      case 'locked':
        return this.end(join, 'locked');
      case 'ended':
        // The close that follows says whether the host ended it or stayed away too long.
        if (join.endingAs) return;
        join.endingAs = 'ended';
        join.endingTimer = setTimeout(() => this.end(join, 'ended'), ENDING_CLOSE_WAIT_MS);
        return;
      case 'expired':
        return this.end(join, frame.scope === 'guest' ? 'expired-guest' : 'expired-session');
    }
  }

  /** The socket has been told its place: any reconnecting is over, and whatever was owed while it was away goes now. */
  private placed(join: Join): void {
    join.placed = true;
    if (join.handshakeTimer) clearTimeout(join.handshakeTimer);
    join.handshakeTimer = null;
    const was = join.reconnecting;
    join.reconnecting = false;
    join.lostSince = null;
    join.retries = 0;
    join.presenceSent = null;
    this.watch(join);
    if (was) this.reload(join);
  }

  /**
   * Watch the socket that holds the place, once per socket: one that goes silent (a NAT that dropped it, a computer that
   * slept) is given up as if it had dropped, and the place taken back on another with the resume token.
   */
  private watch(join: Join): void {
    const socket = join.socket;
    if (join.keepalive || !socket) return;
    const seq = join.socketSeq;
    join.keepalive = new Keepalive({
      ping: () => {
        if (join.socketSeq === seq && socket.readyState === OPEN) socket.send(KEEPALIVE_PING);
      },
      dead: () => {
        if (join.socketSeq !== seq || join.ended) return;
        this.closeSocket(join, ABANDONED);
        this.onClose(join, null);
      },
      buffered: () => socket.bufferedAmount ?? 0,
      intervalMs: this.timings.keepaliveMs,
      timeoutMs: this.timings.silenceMs
    });
    join.keepalive.start();
  }

  private stopKeepalive(join: Join): void {
    join.keepalive?.stop();
    join.keepalive = null;
  }

  private answerJoin(join: Join): void {
    const joined = join.joined;
    join.joined = null;
    joined?.({ ok: true, state: this.state });
  }

  private onEvent(join: Join, frame: Frame<'relay-to-guest', 'rpc:event'>): void {
    if (join.phase !== 'admitted') return;
    if (frame.event === 'ai:access') {
      const access = readAiAccess(frame.payload);
      if (!access) return;
      // Only a collaborator is ever allowed: one that says otherwise to a viewer is taken as no.
      if (access.allowed && join.role === 'collaborator') this.setAi(join, { ...join.ai, access });
      else this.loseAi(join, 'The host turned off AI editing for you, so this request was stopped.');
      return;
    }
    if (frame.event === 'ai:turn') return this.onAiTurn(join, frame.payload);
    // What this guest's own Undo and Redo would take now (#4648): the editor offers them as the host says.
    if (frame.event === 'history:state') {
      const history = readHistoryState(frame.payload);
      if (!history || JSON.stringify(history) === JSON.stringify(join.history)) return;
      join.history = history;
      return this.publish();
    }
    // The host undid a change of this guest's (#2192): the editor says so, for the project it shows.
    if (frame.event === 'history:undone') {
      const undone = readHistoryUndone(frame.payload);
      if (undone && this.current === join && !join.ended && join.opened)
        this.ctx.emit('remote:undone', { joinId: join.joinId, label: undone.label });
      return;
    }
    // This app's claim on the element it selected changed (#4647): the editor is told, while it is a collaborator.
    if (frame.event === 'lock:changed') {
      const change = readLockChanged(frame.payload);
      if (change && join.role === 'collaborator' && this.current === join && !join.ended)
        this.ctx.emit('remote:element-lock', { joinId: join.joinId, change });
      return;
    }
    // The notes changed: asked for again, once the editor has wanted them.
    if (frame.event === 'notes:changed') {
      join.notesRetries = 0;
      if (join.notesWanted) void this.fetchNotes(join);
      return;
    }
    if (frame.event === 'runtime:status') {
      const state = (frame.payload as { state?: unknown } | null)?.state;
      if (typeof state === 'string') {
        join.hostRuntime = state as RuntimeState['state'];
        this.publish();
      }
      return;
    }
    // The project's documents are not a viewer's (#4324): any that reach one anyway are passed over.
    if (frame.event === 'project:changed' && !readsProject(join.role)) return;
    const changed = frame.payload as LiveProjectChanged | null;
    if (changed?.kind === 'chunk') return this.onPart(join, changed);
    if (changed?.kind === 'snapshot' && isSnapshot(changed.snapshot)) return this.accept(join, changed.snapshot);
    if (changed?.kind === 'too-large') {
      // Asking for it would fail the same way until a smaller one: the editor keeps showing the last that fitted.
      join.tooLarge = true;
      return this.publish();
    }
    if (changed?.kind === 'missed') {
      // The relay passed on none of a change, or not all of it: what came of it is no use.
      this.dropPush(join);
      void this.fetchSnapshot(join);
    }
  }

  /**
   * Made a viewer (#4324): everything of the host's project this guest held or was being sent is let go, and the
   * editor is told by the state it is sent (a viewer's has no project). A request for it still waiting is answered as
   * refused, so nothing it brings is kept; a change arriving in parts is given up, and the rest of it passed over.
   */
  private forgetProject(join: Join): void {
    join.readings++;
    join.drafts.clear();
    this.dropPush(join);
    for (const [requestId, call] of join.calls) {
      if (call.method !== 'project.snapshot') continue;
      join.calls.delete(requestId);
      clearTimeout(call.timer);
      call.resolve({
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: 'The host made you a viewer: you follow the preview.', recoverable: false }
      });
    }
    if (join.busyTimer) clearTimeout(join.busyTimer);
    join.busyTimer = null;
    join.behindRetries = 0;
    join.refetch = false;
    join.latest = null;
    join.opened = false;
    join.fetchFailed = false;
    join.tooLarge = false;
  }

  /**
   * A part of a change too large for one frame (#3888). Its first starts it, replacing any change still arriving; the
   * rest must follow in order, and the last hands the whole to the editor as any change. One that does not add up, or
   * a change that does not arrive whole in time, is given up and the project asked for instead; a later part of a change
   * already given up is passed over.
   */
  private onPart(join: Join, payload: unknown): void {
    const first = SnapshotAssembly.start(payload);
    // A first part that cannot be read starts nothing, and the rest of it would be passed over: asked for instead.
    if (!first && (payload as { seq?: unknown }).seq === 0) {
      this.dropPush(join);
      return void this.fetchSnapshot(join);
    }
    if (first) {
      this.dropPush(join);
      join.pushParts = first;
      join.pushTimer = setTimeout(() => {
        join.pushTimer = null;
        if (join.pushParts !== first) return;
        join.pushParts = null;
        if (!join.ended && this.current === join) void this.fetchSnapshot(join);
      }, this.timings.partsMs);
    }
    const parts = join.pushParts;
    if (!parts) return;
    const step = parts.add(payload);
    if (step.ok && !step.done) return;
    this.dropPush(join);
    if (step.ok && isSnapshot(step.value) && step.value.revision === parts.revision) return this.accept(join, step.value);
    void this.fetchSnapshot(join);
  }

  /** Stop putting a change together: what came of it is let go, with its deadline. */
  private dropPush(join: Join): void {
    if (join.pushTimer) clearTimeout(join.pushTimer);
    join.pushTimer = null;
    join.pushParts = null;
  }

  /** Take a snapshot of the host's project, unless it is older than the one already shown. */
  private accept(join: Join, snapshot: LiveProjectSnapshot): void {
    if (join.ended || this.current !== join || !readsProject(join.role)) return;
    if (join.latest && snapshot.revision < join.latest.revision) return;
    withFontNotices(snapshot);
    const runtimeChanged = join.hostRuntime !== snapshot.runtime.state;
    const sizeChanged = join.tooLarge;
    join.latest = snapshot;
    join.tooLarge = false;
    join.hostRuntime = snapshot.runtime.state;
    if (join.opened) this.ctx.emit('remote:changed', { joinId: join.joinId, snapshot });
    // Not handed over yet (the first request failed, or was too large): a project the host could send now is asked for.
    else if (!join.fetching) void this.fetchSnapshot(join);
    if (runtimeChanged || sizeChanged) this.publish();
  }

  /**
   * Ask the host for its project now: on joining, on coming back, and when a change was missed. One request at a
   * time; asked for again meanwhile, it is asked once more when the first is answered.
   */
  private fetchSnapshot(join: Join): Promise<LiveProjectSnapshot | null> {
    // A viewer follows the preview and is never sent the project (#4324): nothing is asked for.
    if (!readsProject(join.role)) return Promise.resolve(null);
    if (join.fetching) {
      join.refetch = true;
      return join.fetching;
    }
    const run = (async (): Promise<LiveProjectSnapshot | null> => {
      for (;;) {
        join.refetch = false;
        const reading = join.readings;
        const answer = await this.call(join, 'project.snapshot', []);
        if (join.ended || this.current !== join) return null;
        // Made a viewer while it was asked for: whatever came is not kept, and nothing is asked again.
        if (!readsProject(join.role)) return null;
        // Made a viewer and then more than one again before the answer was taken: it is of the time before, and the
        // project is asked for afresh.
        if (join.readings !== reading) continue;
        join.fetchFailed = !(answer.ok && isSnapshot(answer.result));
        if (answer.ok && isSnapshot(answer.result)) {
          // Answered: a request still waiting its turn to ask again is not needed.
          join.behindRetries = 0;
          if (join.busyTimer) clearTimeout(join.busyTimer);
          join.busyTimer = null;
          const at = previewRevisionOf(answer.result);
          // A raised revision while a page is shown reloads it, so the canvas counts it as what it now shows.
          if (at !== null && this.notePreviewRevision(join, at) && join.opened) this.reload(join);
          const { previewRevision: _at, ...snapshot } = answer.result as LiveProjectSnapshot & { previewRevision?: unknown };
          const first = !join.opened;
          join.opened = true;
          this.accept(join, snapshot);
          // A newer copy that came while this was asked for is handed over now too.
          if (first && join.latest && join.latest !== snapshot)
            this.ctx.emit('remote:changed', { joinId: join.joinId, snapshot: join.latest });
        } else if (!answer.ok && answer.error.code === 'TOO_LARGE') {
          join.tooLarge = true;
          this.publish();
        } else if (!answer.ok && answer.error.recoverable && !join.busyTimer) {
          // The host lets a guest ask only so often, and may be briefly unable to answer: asked again shortly, so a guest
          // let in never waits for a project that is not coming. Once the project is open, a request that could not be
          // answered (the relay holding back a whole project, or a part of one, from a connection too far behind) is asked
          // again too, less often each time, while the host is there to answer: no later change may come to bring the
          // editor up to date (#3888). A host away is asked once it is back.
          const behind = join.opened && answer.error.code !== 'BUSY';
          if (!behind || (join.hostConnected && !join.reconnecting)) {
            const delay = behind
              ? Math.min(BEHIND_RETRY_MAX_MS, this.timings.busyRetryMs * 2 ** join.behindRetries++)
              : this.timings.busyRetryMs;
            join.busyTimer = setTimeout(() => {
              join.busyTimer = null;
              // Not while the host or the connection is away: their return asks for the project.
              // Nor while a request is already under way: its answer is the one waited for.
              if (!join.ended && join.hostConnected && !join.reconnecting && !join.fetching) void this.fetchSnapshot(join);
            }, delay);
          }
        }
        if (!join.refetch) return join.latest;
      }
    })();
    join.fetching = run;
    void run.finally(() => {
      if (join.fetching === run) join.fetching = null;
    });
    return run;
  }

  // -------------------------------------------------------------------------
  // Calls into the host's editor

  private call(join: Join, method: LiveMethod, args: unknown[]): Promise<CallAnswer> {
    if (join.ended || join.phase !== 'admitted')
      return Promise.resolve({ ok: false, error: unavailable('You are not in the live session.'), delivery: 'unsent' });
    // Arguments the host would refuse are refused here, with its words, and nothing is sent (#4566): as they will
    // arrive, written as JSON. A method this guest's role may not call is still asked of the host, which may have
    // changed the role since this guest heard.
    const sent = asSent(args);
    if (!sent)
      return Promise.resolve({
        ok: false,
        error: { code: 'INVALID_ARGUMENT', message: 'That change could not be read, so nothing was sent.', recoverable: false }
      });
    const checked = checkRpcRequest(join.role, method, sent);
    if (!checked.ok && checked.error.code === 'INVALID_ARGUMENT') return Promise.resolve({ ok: false, error: checked.error });
    const requestId = `g${++join.nextCall}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!join.calls.delete(requestId)) return;
        resolve({
          ok: false,
          error: {
            code: 'UNAVAILABLE',
            message:
              method === 'project.apply'
                ? 'The host did not answer in time. Your edit may still be made: check the page before trying again.'
                : 'The host did not answer in time.',
            recoverable: true
          },
          delivery: 'uncertain'
        });
      }, this.timings.callMs);
      join.calls.set(requestId, { method, resolve, timer });
      if (!this.sendFrame(join, { type: 'rpc:request', requestId, method, args })) {
        join.calls.delete(requestId);
        clearTimeout(timer);
        // Only a socket that is down is the connection's doing: a frame that could not be encoded never will be.
        const down = !join.socket || join.socket.readyState !== OPEN;
        resolve({
          ok: false,
          error: unavailable(
            join.reconnecting
              ? 'The connection to the live session dropped. Try again once it is back.'
              : 'The live session’s connection is down.'
          ),
          ...(down ? { delivery: 'unsent' as const } : {})
        });
      }
    });
  }

  /**
   * Every call still waiting is answered as unavailable: the relay answers nothing for a connection it let go. A change
   * part way through arriving in parts is let go too: the rest of it is not coming.
   */
  private failCalls(join: Join, message: string): void {
    this.dropPush(join);
    const calls = [...join.calls.values()];
    join.calls.clear();
    for (const call of calls) {
      clearTimeout(call.timer);
      call.resolve({
        ok: false,
        error: {
          code: 'UNAVAILABLE',
          message:
            call.method === 'project.apply'
              ? `${message} Your edit may still have been made: check the page before trying again.`
              : message,
          recoverable: true
        },
        delivery: 'uncertain'
      });
    }
  }

  /** The host's project as guests are given it: the copy last received, else asked for now. Null when not in a session. */
  async snapshot(joinId: unknown, fresh: unknown = false): Promise<LiveProjectSnapshot | null> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted' || !readsProject(join.role)) return null;
    // Asked fresh (an edit refused as out of date checks what the host has now), the host is asked again; and the
    // project is handed over only once the host has answered for it (`opened`).
    if (fresh === true || !join.opened) {
      // Not yet handed over, the request already under way (the one made on admission) is the one waited for.
      await (fresh !== true && join.fetching ? join.fetching : this.fetchSnapshot(join));
      if (this.current !== join || join.fetchFailed || !join.opened) return null;
    }
    return join.latest;
  }

  /** Make a collaborator's or copy editor's edit in the host's project. The host checks it again, and it lands through the host's own pipeline. */
  async apply(joinId: unknown, batch: unknown): Promise<LiveApplyResult> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted')
      return { ok: false, error: unavailable('You are no longer in that live session.') };
    if (!canCall(join.role, 'project.apply'))
      return {
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: 'The host has made you a viewer: you can watch, but not edit.', recoverable: false }
      };
    if (!join.hostConnected)
      return { ok: false, error: unavailable('The host is reconnecting. Try again in a moment.'), delivery: 'unsent' };
    // An edit to a project this guest cannot see as it is now would land blind.
    if (join.tooLarge)
      return {
        ok: false,
        error: {
          code: 'TOO_LARGE',
          message: 'The host’s project is too large to share in a live session right now, so editing is paused.',
          recoverable: true
        }
      };
    const answer = await this.call(join, 'project.apply', [batch]);
    if (!answer.ok) return { ok: false, error: answer.error, ...(answer.delivery ? { delivery: answer.delivery } : {}) };
    const result = answer.result as { revision?: unknown; results?: unknown } | null;
    if (!result || !Number.isSafeInteger(result.revision))
      return {
        ok: false,
        error: { code: 'INTERNAL', message: 'The host’s answer could not be read. Check the page before trying again.', recoverable: false }
      };
    return {
      ok: true,
      revision: result.revision as number,
      results: Array.isArray(result.results) ? (result.results as Array<Record<string, string | string[]>>) : []
    };
  }

  /**
   * Undo or redo this guest's own edit in the host's project (#4648): the step the host last offered it (`entryId`,
   * from its `history:state`). The host takes it back or puts it back on its own, as a new step of its History, only
   * while it is still that step and nobody else has changed what it changed.
   */
  async stepHistory(joinId: unknown, direction: unknown, entryId: unknown): Promise<LiveApplyResult> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted')
      return { ok: false, error: unavailable('You are no longer in that live session.') };
    if (direction !== 'undo' && direction !== 'redo')
      return { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'Say whether to undo or redo.', recoverable: false } };
    const method = direction === 'undo' ? 'project.undo' : 'project.redo';
    if (!canCall(join.role, method))
      return {
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: 'The host has made you a viewer: you can watch, but not edit.', recoverable: false }
      };
    if (typeof entryId !== 'string' || !entryId || entryId.length > MAX_ID_LENGTH)
      return { ok: false, error: { code: 'INVALID_ARGUMENT', message: `Nothing of yours to ${direction}.`, recoverable: false } };
    if (!join.hostConnected)
      return { ok: false, error: unavailable('The host is reconnecting. Try again in a moment.'), delivery: 'unsent' };
    if (join.tooLarge)
      return {
        ok: false,
        error: {
          code: 'TOO_LARGE',
          message: 'The host’s project is too large to share in a live session right now, so editing is paused.',
          recoverable: true
        }
      };
    const answer = await this.call(join, method, [{ entryId }]);
    if (!answer.ok) return { ok: false, error: answer.error, ...(answer.delivery ? { delivery: answer.delivery } : {}) };
    const revision = (answer.result as { revision?: unknown } | null)?.revision;
    if (!Number.isSafeInteger(revision))
      return {
        ok: false,
        error: { code: 'INTERNAL', message: 'The host’s answer could not be read. Check the page before trying again.', recoverable: false }
      };
    return { ok: true, revision: revision as number, results: [] };
  }

  // -------------------------------------------------------------------------
  // What the guest typed that the host does not have yet (#4650)

  /** The join named, while this guest may edit the host's project in it; null otherwise. */
  private editingJoin(joinId: unknown): Join | null {
    const join = this.current;
    return join && join.joinId === joinId && join.phase === 'admitted' && !join.ended && canCall(join.role, 'project.apply') ? join : null;
  }

  /** The drafts kept for the join named, oldest first; none once the join or the guest's editing has ended. */
  drafts(joinId: unknown): KeptDraft[] {
    const join = this.editingJoin(joinId);
    return join ? [...join.drafts.values()] : [];
  }

  /**
   * Keep a draft for the join named, in place of the one kept under its ID: the editor's calls arrive in the order it
   * made them, and its versions count again from the start once it is loaded again, so the latest always wins. Kept in
   * memory only, and only while the guest may edit: whether it was kept.
   */
  keepDraft(joinId: unknown, draft: unknown): boolean {
    const join = this.editingJoin(joinId);
    const kept = join ? readGuestDraft(draft) : null;
    if (!join || !kept) return false;
    if (!join.drafts.has(kept.id) && join.drafts.size >= GUEST_DRAFTS_MAX) return false;
    join.drafts.set(kept.id, kept);
    return true;
  }

  /** Let a kept draft go, up to version `upTo` (whichever version when not given): a newer version kept since stays. */
  dropDraft(joinId: unknown, id: unknown, upTo?: unknown): void {
    const join = this.current;
    if (!join || join.joinId !== joinId || typeof id !== 'string') return;
    if (upTo !== undefined && !Number.isSafeInteger(upTo)) return;
    const was = join.drafts.get(id);
    if (was && (upTo === undefined || was.seq <= (upTo as number))) join.drafts.delete(id);
  }

  // -------------------------------------------------------------------------
  // The host's AI (#769)

  /** This app's requests to the host's AI in the join named, or null when not admitted. */
  ai(joinId: unknown): RemoteAi | null {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted') return null;
    return this.aiState(join);
  }

  /**
   * Ask the host's AI to edit the page or selection named. The host checks again whether it allows this guest, and how
   * many requests it has left; the request runs on the host's computer. Resolves once it is running, or refused.
   */
  async aiSend(joinId: unknown, text: unknown, context: unknown): Promise<RemoteAiSendResult> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted')
      return { ok: false, message: 'You are no longer in that live session.' };
    if (join.role !== 'collaborator' || !join.ai.access.allowed)
      return { ok: false, message: 'The host hasn’t allowed you to use its AI.' };
    if (join.ai.access.turnsLeft === 0) return { ok: false, message: 'You have made all the AI requests the host allowed.' };
    if (!join.hostConnected) return { ok: false, message: 'The host is reconnecting. Try again in a moment.' };
    if (join.ai.activeRunId) return { ok: false, message: 'Your last request is still running.' };
    const pending = { stop: false };
    this.pendingAi.add(pending);
    let answer: { ok: true; result: unknown } | { ok: false; error: RpcError };
    try {
      answer = await this.call(join, 'ai.send', [text, context]);
    } finally {
      this.pendingAi.delete(pending);
    }
    if (!answer.ok) return { ok: false, message: answer.error.message };
    const runId = (answer.result as { runId?: unknown } | null)?.runId;
    if (typeof runId !== 'string' || !runId) return { ok: false, message: 'The host’s answer could not be read.' };
    // Its turn may already be here; until it ends, it is the request this guest has running.
    if (this.current === join && !join.ai.turns.find((t) => t.runId === runId)?.result)
      this.setAi(join, { ...join.ai, activeRunId: runId });
    // AI features were turned off while the host took it: stopped now the host has named it, and the words kept.
    if (pending.stop) {
      void this.aiStop(join.joinId, runId);
      return { ok: false, message: 'AI features were turned off, so this request was stopped.' };
    }
    return { ok: true, runId };
  }

  /** Stop this guest's own request on the host's AI, if one runs: its AI features were turned off (#3385). */
  stopOwnAi(): void {
    for (const pending of this.pendingAi) pending.stop = true;
    const join = this.current;
    const runId = join?.phase === 'admitted' ? join.ai.activeRunId : null;
    if (join && runId) void this.aiStop(join.joinId, runId);
  }

  /** Stop this guest's own request, as the host would: undone, or with `keep` (#6943) kept so far. False when it was not running. */
  async aiStop(joinId: unknown, runId: unknown, how?: unknown): Promise<boolean> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted' || typeof runId !== 'string') return false;
    const answer = await this.call(join, 'ai.stop', how === 'keep' ? [runId, how] : [runId]);
    return answer.ok;
  }

  /** Answer the question this guest's request is waiting on; false when it is no longer waiting. */
  async aiAnswer(joinId: unknown, runId: unknown, questionId: unknown, given: unknown): Promise<boolean> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted' || typeof runId !== 'string' || typeof questionId !== 'string')
      return false;
    // Words, or an image the question offered, by its ID alone: nothing else of what the renderer passed goes.
    const id = given && typeof given === 'object' ? (given as { assetId?: unknown }).assetId : undefined;
    const value = typeof given === 'string' ? given : typeof id === 'string' && id ? { assetId: id } : null;
    if (value === null) return false;
    const answer = await this.call(join, 'ai.answer', [runId, questionId, value]);
    return answer.ok && answer.result === true;
  }

  /** The host sent this guest's request as it stands, or a piece of its reply. */
  private onAiTurn(join: Join, payload: unknown): void {
    const event = readAiTurnEvent(payload);
    if (!event) return;
    const turns = join.ai.turns;
    const runId = event.kind === 'text' ? event.runId : event.turn.runId;
    const at = turns.findIndex((t) => t.runId === runId);
    // A request that has ended here stays ended, whatever late word of it still comes.
    if (turns[at]?.result && (event.kind === 'text' || !event.turn.result)) return;
    if (event.kind === 'text') {
      const turn = turns[at];
      // A piece that does not follow the reply as held was sent after something missed: the next whole turn mends it.
      if (!turn || turn.reply.length !== event.at) return;
      const next = [...turns];
      next[at] = { ...turn, reply: turn.reply + event.text };
      return this.setAi(join, { ...join.ai, turns: next });
    }
    const turn = event.turn;
    const next = at >= 0 ? turns.map((t, i) => (i === at ? turn : t)) : [...turns, turn].slice(-REMOTE_AI_TURNS);
    const activeRunId = turn.result ? (join.ai.activeRunId === turn.runId ? null : join.ai.activeRunId) : turn.runId;
    // Its working time, from this computer's clock (#6942): the last request's is never carried to another's.
    let workingSince = activeRunId === join.ai.activeRunId ? join.ai.workingSince : undefined;
    if (turn.runId === activeRunId) workingSince = turn.workingMs === undefined ? undefined : Date.now() - turn.workingMs;
    this.setAi(join, { access: join.ai.access, turns: next, activeRunId, ...(workingSince === undefined ? {} : { workingSince }) });
  }

  /**
   * The host took this guest's AI away: the request it had running was stopped there, and nothing more of it comes, so
   * it ends here with why.
   */
  private loseAi(join: Join, why: string): void {
    const turns = join.ai.turns.map((t): LiveAiTurn =>
      t.result ? t : { ...t, status: 'cancelled', question: null, result: { status: 'cancelled', summary: why, changes: [] } }
    );
    this.setAi(join, { access: NO_AI_ACCESS, turns, activeRunId: null });
  }

  private aiState(join: Join): RemoteAi {
    const { access, turns, activeRunId, workingSince } = join.ai;
    return { joinId: join.joinId, access, turns, activeRunId, ...(workingSince === undefined ? {} : { workingSince }) };
  }

  private setAi(join: Join, ai: Join['ai']): void {
    join.ai = ai;
    if (this.current === join && !join.ended) this.ctx.emit('remote:ai', this.aiState(join));
  }

  // -------------------------------------------------------------------------
  // Pinned notes (#770)

  /** Ask the host for its notes now, one request at a time; asked for again meanwhile, once more after. */
  private fetchNotes(join: Join): Promise<GuestNotes | null> {
    if (join.notesFetch) {
      join.notesRefetch = true;
      return join.notesFetch;
    }
    const run = (async (): Promise<GuestNotes | null> => {
      for (;;) {
        join.notesRefetch = false;
        const answer = await this.call(join, 'notes.list', []);
        if (join.ended || this.current !== join) return null;
        // With where each note is, in words, as the host names it: an editor names them from its own copy of the
        // project, but a viewer holds none (#4324), and its window lists them by these.
        const read = answer.ok && isGuestNotes(answer.result);
        join.notesStale = !read;
        if (read) {
          join.notesRetries = 0;
          const { notes, guestNotes, places, paths } = answer.result as GuestNotes;
          this.takeNotes(join, { notes, guestNotes, places, paths });
        }
        // Not read: asked again shortly, so a change the host told of is never missed for good. While the host or this
        // connection is away, its return asks instead.
        // A host that keeps refusing is asked no more until the next change it tells of.
        else if (
          !join.notesTimer &&
          join.phase === 'admitted' &&
          join.hostConnected &&
          !join.reconnecting &&
          join.notesRetries < NOTES_RETRIES
        )
          join.notesTimer = setTimeout(
            () => {
              join.notesTimer = null;
              if (!join.ended && this.current === join && join.phase === 'admitted') void this.fetchNotes(join);
            },
            this.timings.busyRetryMs * 2 ** join.notesRetries++
          );
        if (!join.notesRefetch) return read ? join.notes : null;
      }
    })();
    join.notesFetch = run;
    void run.finally(() => {
      if (join.notesFetch === run) join.notesFetch = null;
    });
    return run;
  }

  private takeNotes(join: Join, notes: GuestNotes): void {
    join.notes = notes;
    this.ctx.emit('remote:notes', { joinId: join.joinId, notes });
  }

  /** The host's notes: the copy last received, else asked for now. Null when not in a session, or they could not be read. */
  async notes(joinId: unknown): Promise<GuestNotes | null> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted') return null;
    join.notesWanted = true;
    // Asked again by the editor (its Notes opened): notes that could not be read last time are asked for now.
    if (join.notesStale) join.notesRetries = 0;
    return join.notes && !join.notesStale ? join.notes : ((await this.fetchNotes(join)) ?? join.notes);
  }

  addNote(joinId: unknown, draft: unknown): Promise<LiveNoteResult> {
    return this.noteCall(joinId, 'notes.add', [draft], false);
  }

  resolveNote(joinId: unknown, id: unknown, resolved: unknown): Promise<LiveNoteResult> {
    return this.noteCall(joinId, 'notes.resolve', [id, resolved], true);
  }

  /** `onlyResolved`: the host deletes it only while it is still resolved (Clear resolved, #4033). */
  deleteNote(joinId: unknown, id: unknown, onlyResolved?: unknown): Promise<LiveNoteResult> {
    return this.noteCall(joinId, 'notes.delete', onlyResolved === true ? [id, true] : [id], true);
  }

  /** A change to the host's notes; the host checks it again, and keeps it. */
  private async noteCall(joinId: unknown, method: LiveMethod, args: unknown[], collaborator: boolean): Promise<LiveNoteResult> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.phase !== 'admitted')
      return { ok: false, message: 'You are no longer in that live session.' };
    if (collaborator && join.role !== 'collaborator')
      return { ok: false, message: 'Only the host and collaborators can resolve or delete notes.' };
    if (!join.hostConnected) return { ok: false, message: 'The host is reconnecting. Try again in a moment.' };
    join.notesWanted = true;
    const answer = await this.call(join, method, args);
    if (!answer.ok) {
      // A change the host may have made before the connection let go: the notes are read again, and nobody sends a
      // note twice without looking.
      if (answer.error.code !== 'UNAVAILABLE') return { ok: false, message: answer.error.message };
      if (this.current === join) void this.fetchNotes(join);
      return {
        ok: false,
        message: `${answer.error.message.replace(/\s*Try again.*$/, '')} The change may have been made: look at the notes before trying again.`
      };
    }
    // The host answers that the change was made; the notes as they are now are read again.
    const notes = this.current === join ? await this.fetchNotes(join) : null;
    return notes ? { ok: true, notes } : { ok: true };
  }

  // -------------------------------------------------------------------------
  // Presence

  /** Where this app is in the editor, for the others: shared while it is a collaborator. The latest is kept and resent. */
  presence(joinId: unknown, presence: unknown): boolean {
    const join = this.current;
    if (!join || join.joinId !== joinId) return false;
    // Checked as the relay will read it, so nothing is sent it would refuse.
    if (!encodeFrame('guest-to-relay', { type: 'presence:update', presence: presence as Presence }).ok) return false;
    join.ownPresence = presence as Presence;
    this.schedulePresence(join);
    return true;
  }

  private schedulePresence(join: Join): void {
    if (join.presenceTimer || !join.ownPresence) return;
    join.presenceTimer = setTimeout(() => {
      join.presenceTimer = null;
      if (join.ended || join.phase !== 'admitted' || join.role !== 'collaborator' || !join.ownPresence) return;
      const text = JSON.stringify(join.ownPresence);
      if (text === join.presenceSent) return;
      if (this.sendFrame(join, { type: 'presence:update', presence: join.ownPresence })) join.presenceSent = text;
    }, this.timings.presenceMs);
  }

  /**
   * Where this app's pointer is on its canvas (#4645), or null when it left it, for the others: sent at once while a
   * collaborator whose socket is open, and never kept or sent again, since the next move says where it is. False when it
   * was not sent.
   */
  cursor(joinId: unknown, cursor: unknown): boolean {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.ended || join.phase !== 'admitted' || join.role !== 'collaborator') return false;
    // A position is not queued behind a backlog (CURSOR_BACKLOG_BYTES); a pointer leaving always is, and so is a remark
    // just sent (#4646), which is said only once.
    if (cursor !== null && !sendsRemark(cursor) && (join.socket?.bufferedAmount ?? 0) > CURSOR_BACKLOG_BYTES) return false;
    // Nor one larger than the relay passes on (anything not a pointer at all is refused as the frame is checked).
    if (cursor !== null && cursorBytes(cursor) > MAX_CURSOR_BYTES) return false;
    // Checked as the relay will read it: nothing it would refuse is sent.
    return this.sendFrame(join, { type: 'cursor:update', cursor } as GuestToRelay);
  }

  /**
   * Claim the element this app selected (or nothing), or take over the one its claim waits for (#4647), while a
   * collaborator and the host is there: answered with the claim as the host keeps it, or null when the host could not
   * be asked or did not answer. Sent at once, after whatever this app sent before it, so the host reads claims in the
   * order they were made.
   */
  async elementLock(joinId: unknown, command: unknown): Promise<LockView | null> {
    const join = this.current;
    if (!join || join.joinId !== joinId || join.ended || join.phase !== 'admitted' || join.role !== 'collaborator') return null;
    if (!join.hostConnected || !LOCK_COMMAND_SCHEMA.safeParse(command).success) return null;
    const answer = await this.call(join, 'live.elementLock', [command]);
    // Made a viewer or a copy editor while it was asked: what it answered is about a claim that no longer counts.
    if (!answer.ok || this.current !== join || join.ended || join.role !== 'collaborator') return null;
    return readLockView(answer.result);
  }

  /** A viewer shares nothing: what it last said stops being sent. */
  private clearOwnPresence(join: Join): void {
    if (join.presenceTimer) clearTimeout(join.presenceTimer);
    join.presenceTimer = null;
    join.presenceSent = null;
  }

  /** Tell the editor where the pointers are now, or once CURSOR_INTERVAL_MS has passed since it was last told. */
  private publishCursors(join: Join): void {
    if (join.cursorsTimer) return;
    const wait = join.presenceAt + CURSOR_INTERVAL_MS - performance.now();
    if (wait <= 0) return this.publishPresence(join);
    join.cursorsTimer = setTimeout(() => {
      join.cursorsTimer = null;
      if (!join.ended) this.publishPresence(join);
    }, wait);
  }

  /**
   * Stop showing where the others are: the connection dropped, so nothing shown of them, their pointers included, is
   * known to be true now. The relay tells the socket that takes the place back where the host is, and the others say
   * again once it is back.
   */
  private clearPresence(join: Join): void {
    if (!join.hostPresence && !join.guestPresence.size && !join.activity.size && !join.cursors.size) return;
    join.hostPresence = null;
    join.guestPresence.clear();
    join.activity.clear();
    join.cursors.clear();
    this.publishPresence(join);
    this.armActivity(join);
  }

  private publishPresence(join: Join): void {
    if (this.current !== join) return;
    // Everything as it is now, every pointer's last move included.
    if (join.cursorsTimer) clearTimeout(join.cursorsTimer);
    join.cursorsTimer = null;
    join.presenceAt = performance.now();
    const activity = Object.fromEntries([...join.activity].map(([guestId, { until: _until, ...shown }]) => [guestId, shown]));
    const cursors = [...join.cursors].filter(([key]) => key !== HOST_CURSOR).map(([guestId, { cursor }]) => [guestId, cursor] as const);
    this.ctx.emit('remote:presence', {
      joinId: join.joinId,
      host: join.hostPresence,
      guests: Object.fromEntries(join.guestPresence),
      activity,
      hostCursor: join.cursors.get(HOST_CURSOR)?.cursor ?? null,
      cursors: Object.fromEntries(cursors)
    });
  }

  /** Take edits and pointers off once their time is up: one timer, for the soonest. */
  private armActivity(join: Join): void {
    if (join.activityTimer) clearTimeout(join.activityTimer);
    join.activityTimer = null;
    const due = Math.min(...[...join.activity.values()].map((a) => a.until), ...[...join.cursors.values()].map(heldDue));
    if (!Number.isFinite(due)) return;
    join.activityTimer = setTimeout(
      () => {
        join.activityTimer = null;
        if (join.ended) return;
        const now = performance.now();
        let changed = false;
        for (const [id, a] of join.activity) if (a.until <= now) changed = join.activity.delete(id) || changed;
        // A pointer that stood still too long goes; one whose remark's time is up stays, without it (#4646).
        for (const [id, held] of join.cursors) {
          const left = heldNow(held, now);
          if (left === held) continue;
          if (left) join.cursors.set(id, left);
          else join.cursors.delete(id);
          changed = true;
        }
        if (changed) this.publishPresence(join);
        this.armActivity(join);
      },
      Math.max(0, due - performance.now())
    );
  }

  // -------------------------------------------------------------------------
  // The preview

  /** Redeem tickets one at a time, newest last, so the cookie kept is always the newest grant's. */
  private queueTicket(join: Join, ticket: string): void {
    if (ticket === join.preview.lastTicket) return;
    join.preview.lastTicket = ticket;
    join.preview.queued = ticket;
    join.preview.redeeming ??= Promise.resolve().then(() => this.drainTickets(join));
  }

  private async drainTickets(join: Join): Promise<void> {
    const preview = join.preview;
    try {
      if (join.ended) return;
      if (!preview.server) preview.server = this.createPreview(() => preview.redeeming);
      const url = await preview.server.start();
      while (preview.queued && !join.ended) {
        const ticket = preview.queued;
        preview.queued = null;
        const abort = new AbortController();
        preview.abort = abort;
        const result = await this.redeem(join.previewOrigin, ticket, abort.signal);
        if (preview.abort === abort) preview.abort = null;
        if (join.ended || this.current !== join) return;
        // A newer grant is on its way, and this cookie is already out of date: only the newest one is used.
        if (preview.queued) continue;
        if (result.ok) {
          preview.server.setTarget({ origin: join.previewOrigin, cookie: result.cookie });
          const first = preview.url === null;
          preview.url = url;
          preview.problem = null;
          this.setAccess({ url, header: REMOTE_PREVIEW_HEADER, secret: preview.server.secret });
          preview.retried = false;
          // The canvas, if it is showing the preview, loads it again with the new grant.
          if (!first) this.reload(join);
        } else if (!preview.retried && join.socket?.readyState === OPEN) {
          // A ticket can be lost on the way (a network that blinked): taking the place back brings a fresh one.
          preview.retried = true;
          this.closeSocket(join, ABANDONED);
          this.onClose(join, null);
        } else {
          // The grant before it is revoked: nothing is served with it, and the editor says why.
          preview.server.setTarget(null);
          preview.problem = 'The host’s preview could not be opened. Leave the session and join again to try once more.';
        }
        this.publish();
      }
    } catch (error) {
      if (!join.ended) {
        preview.problem = `The host’s preview could not be shown: ${error instanceof Error ? error.message : String(error)}`;
        this.publish();
      }
    } finally {
      preview.redeeming = null;
    }
  }

  private reload(join: Join): void {
    if (join.ended || this.current !== join || join.phase !== 'admitted' || !join.preview.url) return;
    this.ctx.emit('remote:reload', { joinId: join.joinId, revision: join.previewRevision });
  }

  // -------------------------------------------------------------------------
  // Drops and endings

  /** The current socket closed (`code` from the relay), or was given up here (null). */
  private onClose(join: Join, code: number | null): void {
    if (join.ended) return;
    if (join.handshakeTimer) clearTimeout(join.handshakeTimer);
    join.handshakeTimer = null;
    if (join.endingAs) return this.end(join, code === LIVE_CLOSE_CODES.HOST_GONE ? 'host-gone' : join.endingAs);
    if (join.refusal === 'resume') return this.end(join, 'lost');
    switch (code) {
      case LIVE_CLOSE_CODES.REPLACED:
        return this.end(join, 'replaced');
      case LIVE_CLOSE_CODES.SESSION_EXPIRED:
        return this.end(join, 'expired-session');
      case LIVE_CLOSE_CODES.HOST_GONE:
        return this.end(join, 'host-gone');
      case LIVE_CLOSE_CODES.REMOVED:
        return this.end(join, 'kicked');
      case LIVE_CLOSE_CODES.REFUSED:
        return this.end(join, join.refusal === 'full' ? 'full' : 'locked');
      case LIVE_CLOSE_CODES.POLICY:
      case LIVE_CLOSE_CODES.TOO_LARGE:
        return this.end(join, 'refused');
      case LIVE_CLOSE_CODES.NO_ROOM:
        // The relay has no room at this link (#4209): there never was one, or it ended (a place held in it with it)
        // while this computer was away, for a reason the relay no longer has to say.
        return this.end(join, join.resumeToken ? 'gone' : 'missing');
      case null:
        // Given up here rather than closed by the relay: what follows says why.
        break;
    }
    // Never given a place: a room that ended before this socket said what it was is not there either; anything else
    // is a relay that could not be reached, or that refused the connection without saying why.
    if (!join.resumeToken) return this.end(join, code === LIVE_CLOSE_CODES.ENDED ? 'missing' : 'unavailable');
    // The relay closes with ENDED only when the room it held this place in is gone.
    if (code === LIVE_CLOSE_CODES.ENDED) return this.end(join, 'ended');
    this.scheduleReconnect(join);
  }

  private scheduleReconnect(join: Join): void {
    const now = performance.now();
    if (!join.reconnecting) {
      join.reconnecting = true;
      join.lostSince = now;
      // Nothing is heard of its request while away, a question or its end included: no time is counted until the host
      // says again how long it has worked (#6942).
      if (join.ai.workingSince !== undefined)
        this.setAi(join, { access: join.ai.access, turns: join.ai.turns, activeRunId: join.ai.activeRunId });
      this.failCalls(join, 'The connection to the live session dropped.');
      // Away from the relay, nothing is heard of the others, nor a pointer moving or leaving: none shows again until it
      // says where it is once this app is back.
      this.clearPresence(join);
    }
    if (now - (join.lostSince ?? now) > this.timings.reconnectForMs) return this.end(join, 'lost');
    if (this.endIfExpired(join)) return;
    const delay = Math.min(this.timings.backoffMaxMs, this.timings.backoffBaseMs * 2 ** join.retries) * (0.75 + Math.random() * 0.5);
    join.retries++;
    if (join.retryTimer) clearTimeout(join.retryTimer);
    join.retryTimer = setTimeout(() => {
      join.retryTimer = null;
      if (!join.ended && !this.endIfExpired(join)) this.connect(join);
    }, delay);
    this.publish();
  }

  /** Access that ended while the connection was down has ended here too (the relay would say so on return): true if so. */
  private endIfExpired(join: Join): boolean {
    if (join.phase !== 'admitted') return false;
    const at = this.relayNow(join);
    if (join.guestExpiresAt !== null && at >= join.guestExpiresAt) this.end(join, 'expired-guest');
    else if (join.sessionExpiresAt > 0 && at >= join.sessionExpiresAt) this.end(join, 'expired-session');
    return join.ended;
  }

  /**
   * End this join, whichever way: the socket, the preview and every timer go, every call waiting is answered, and the
   * editor is told why: `message`, or what `reason` always says. Safe to call more than once.
   */
  private end(join: Join, reason: RemoteEnding, publish = true, message = ENDING_MESSAGES[reason]): void {
    if (join.ended) return;
    join.ended = true;
    join.drafts.clear();
    this.closeSocket(join);
    for (const timer of [
      join.retryTimer,
      join.presenceTimer,
      join.busyTimer,
      join.endingTimer,
      join.activityTimer,
      join.notesTimer,
      join.cursorsTimer
    ])
      if (timer) clearTimeout(timer);
    join.retryTimer =
      join.presenceTimer =
      join.busyTimer =
      join.endingTimer =
      join.activityTimer =
      join.notesTimer =
      join.cursorsTimer =
        null;
    this.failCalls(join, reason === 'left' ? 'You left the live session.' : message);
    join.preview.abort?.abort();
    join.preview.queued = null;
    const server = join.preview.server;
    join.preview.server = null;
    void server?.close();
    if (this.current === join) this.setAccess(null);
    const joined = join.joined;
    join.joined = null;
    if (this.current === join) this.current = null;
    this.lastEnded = { reason, message };
    joined?.({ ok: false, message });
    if (publish) this.publish();
  }

  // -------------------------------------------------------------------------

  /**
   * The host said its preview serves `revision` (a reload, or a snapshot asked for): the latest is kept and shown.
   * True when it raised one already known.
   */
  private notePreviewRevision(join: Join, revision: number): boolean {
    if (join.previewRevision !== null && revision <= join.previewRevision) return false;
    const raised = join.previewRevision !== null;
    join.previewRevision = revision;
    this.publish();
    return raised;
  }

  private readClock(join: Join, now: number): void {
    join.relayAt = now;
    join.monoAt = performance.now();
  }

  private relayNow(join: Join): number {
    return Math.round(join.relayAt + (performance.now() - join.monoAt));
  }

  private setAccess(access: RemotePreviewAccess | null): void {
    if (this.access?.url === access?.url && this.access?.secret === access?.secret) return;
    this.access = access;
    this.onPreviewAccess?.(access);
  }

  private publish(): void {
    this.ctx.emit('remote:state', this.state);
  }
}

/** The UTF-8 bytes of a pointer's JSON, as the relay measures it; 0 for what JSON cannot carry (checked as a frame). */
function cursorBytes(cursor: unknown): number {
  try {
    return utf8Length(JSON.stringify(cursor) ?? '');
  } catch {
    return 0;
  }
}
