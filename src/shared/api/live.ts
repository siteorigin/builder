/** Live sessions, as the host and as a guest see them. Part of `@shared/api`. */
import type { LiveAiAccess, LiveAiTurn } from '../live/ai';
import type { LockChanged } from '../live/element-locks';
import type { SessionDuration } from '../live/expiry';
import type { GuestRole } from '../live/limits';
import type { Cursor, ElementTarget, LiveHistoryState, Participant, Presence, Spotlight } from '../live/messages';
import type { RuntimeState } from './project';

// ---------------------------------------------------------------------------
// Hosting a live session (src/shared/live/ has the wire protocol; src/main/live/ the host)

/**
 * One live session, in the project opening it was started in. Every host command names it, so a command meant for a
 * session that has ended (or for another opening of the project) is refused rather than reaching the next one.
 */
export interface LiveRun {
  /** The snapshot's `workspaceKey` the session was started in. */
  workspaceKey: string;
  /** This session, of the ones started in that opening. */
  runId: string;
}

/** The room as the relay last confirmed it. Times are on the relay's clock, in milliseconds since the epoch. */
export interface LiveRoom {
  roomId: string;
  /** The link guests open, on the relay the session uses: `<relay>/s/<roomId>`. */
  inviteUrl: string;
  /** The project's name as guests are shown it. */
  projectName: string;
  duration: SessionDuration;
  startedAt: number;
  expiresAt: number;
  /** The relay's clock less this computer's, as last measured: the relay's time now is `Date.now() + relayClockOffsetMs`. */
  relayClockOffsetMs: number;
  /** A locked room turns away new join requests. */
  locked: boolean;
  /** Whether guests may leave pinned notes (#770): Allow guest notes, on until the host turns it off. */
  guestNotes: boolean;
  /** Everyone in the room: those waiting to be let in, and those admitted with their role and access. */
  participants: Participant[];
}

/**
 * What the host's live session is doing. `reconnecting`: the relay connection dropped and the host is taking the room
 * back; guests keep their places, but nothing reaches them until it does, and commands other than stop are refused.
 * `lastError`: the latest thing the relay refused, or, when idle, why the last session ended on its own (null when
 * the host ended it).
 */
export type LiveHostState =
  | { phase: 'idle'; lastError: string | null }
  | (LiveRun & { phase: 'starting' | 'stopping' })
  | (LiveRun &
      LiveRoom & { phase: 'active' | 'reconnecting'; previewReady: boolean; lastError: string | null; ai: Record<string, LiveAiGrant> });

/**
 * What the host lets one admitted guest do with its AI (#769), by guest ID in LiveHostState: off for every guest until
 * the host turns it on for a collaborator, and off again whenever it stops being one. `turnLimit` is how many requests
 * it may make while it is in the session (null: no limit), and `turnsUsed` how many it has made.
 */
export interface LiveAiGrant {
  allowed: boolean;
  turnLimit: number | null;
  turnsUsed: number;
}

/** Where a guest just pointed (#768). `seq` tells a new spotlight from one already shown. */
export interface LiveSpotlight {
  seq: number;
  spotlight: Spotlight;
}

/** A collaborator's edit just made (#768): the one element it changed, or null for more or other than one. */
export interface LiveActivity {
  seq: number;
  target: ElementTarget | null;
}

/**
 * Where the live session's collaborators are in the project, as each last said, by guest ID (`live:presence`), with
 * each guest's latest spotlight and each collaborator's latest edit while they are shown: sent whenever any of them
 * changes, and when a guest leaves, drops its connection, or stops being a collaborator.
 */
export interface LivePresence extends LiveRun {
  guests: Record<string, Presence>;
  spotlights: Record<string, LiveSpotlight>;
  activity: Record<string, LiveActivity>;
  /** Where each collaborator's pointer is on its canvas (#4645), while it is moving or has stopped for under CURSOR_IDLE_MS. */
  cursors: Record<string, Cursor>;
}

/**
 * The host's own claim on the element it selected changed without its asking (#4647, `live:element-lock`): a
 * collaborator it waited for let go, so it edits it now, or one took it over from it (`change.takenBy`).
 */
export interface LiveElementLock extends LiveRun {
  change: LockChanged;
}

/** A guest asking to join, sent once when it starts waiting (`live:request`). */
export interface LiveJoinRequest extends LiveRun {
  roomId: string;
  guestId: string;
  displayName: string;
}

/**
 * Why this app's place in another computer's live session ended (#766): it left, the host turned it away or ended
 * the session, its access ran out, or the relay could not keep or find its place.
 */
export type RemoteEnding =
  | 'left'
  | 'declined'
  | 'kicked'
  | 'expired-guest'
  | 'expired-session'
  | 'ended'
  | 'host-gone'
  | 'locked'
  | 'full'
  | 'replaced'
  | 'lost'
  | 'unavailable'
  | 'missing'
  | 'gone'
  | 'refused';

/**
 * Someone admitted to the live session this app is a guest in, as the relay lists them: with their place in the
 * session's palette, and whether their connection is up now.
 */
export interface RemoteParticipant {
  guestId: string;
  displayName: string;
  role: GuestRole;
  colorSlot: number;
  connected: boolean;
}

/** One join of a live session, so a late event from an earlier join never reaches the next. */
export interface RemoteJoin {
  joinId: string;
  /** The relay and room the invite link named. */
  relayUrl: string;
  roomId: string;
  displayName: string;
  /** Whether the host is connected to the relay now: while it is away, edits wait and the preview shows nothing new. */
  hostConnected: boolean;
  /** The connection to the relay dropped and this app is taking its place back. */
  reconnecting: boolean;
}

/**
 * This app as a guest in another computer's live session: the remote shell (#766). `joining`: asking the relay for a
 * place; `waiting`: in the waiting room until the host lets it in; `admitted`: editing (a collaborator) or watching (a
 * viewer) the host's project. `previewUrl` is this computer's own loopback address for the host's preview, once the
 * preview cookie is in place. Times are on the relay's clock: `relayClockOffsetMs` is the relay's less this computer's.
 * `ended` says why the last join ended, until the next.
 */
export type RemoteState =
  | { phase: 'idle'; ended: { reason: RemoteEnding; message: string } | null }
  | (RemoteJoin & { phase: 'joining' | 'waiting' })
  | (RemoteJoin & {
      phase: 'admitted';
      guestId: string;
      role: GuestRole;
      projectName: string;
      guestExpiresAt: number | null;
      sessionExpiresAt: number;
      relayClockOffsetMs: number;
      /** The host's preview, as the host says it is doing. */
      hostRuntime: RuntimeState['state'] | null;
      /** The project revision the host last said its preview serves: a page loaded now shows it or a later one. Null before it said. */
      previewRevision: number | null;
      previewUrl: string | null;
      /** A preview that could not be let in, until it is. */
      previewProblem: string | null;
      /** The host's project is too large to send whole over the relay; the editor shows the last one that fitted. */
      tooLarge: boolean;
      participants: RemoteParticipant[];
      /** What this guest's own Undo and Redo would take in the host's project, as the host last said (#4648). */
      history: LiveHistoryState;
    });

/**
 * Where the others in the live session are, as each last said (`remote:presence`): the host, and collaborators by guest
 * ID, with each other collaborator's latest edit while it is shown (#768).
 */
export interface RemotePresence {
  joinId: string;
  host: Presence | null;
  guests: Record<string, Presence>;
  activity: Record<string, LiveActivity>;
  /** Where the host's pointer is on its canvas (#4645), and each other collaborator's, as LivePresence's `cursors`. */
  hostCursor: Cursor | null;
  cursors: Record<string, Cursor>;
}

export type RemoteJoinResult = { ok: true; state: RemoteState } | { ok: false; message: string };

/**
 * This app's own requests to the host's AI, as a collaborator in its live session (#769): whether the host allows them
 * and how many are left, the requests made in this join (kept on this computer only while it lasts), and the one
 * running now. Every request runs on the host's computer, with its AI provider.
 */
export interface RemoteAi {
  joinId: string;
  access: LiveAiAccess;
  turns: LiveAiTurn[];
  /** This app's request the host's AI is working on, until it ends. */
  activeRunId: string | null;
  /** While that request works (#6942): what its working time counts from, by this computer's clock. */
  workingSince?: number;
}

export type RemoteAiSendResult = { ok: true; runId: string } | { ok: false; message: string };

export type LiveStartResult = { ok: true; inviteUrl: string; state: LiveHostState } | { ok: false; message: string };

/** Whether a host command was sent: the relay's next roster or room state shows it taking effect. */
export type LiveCommandResult = { ok: true } | { ok: false; message: string };
