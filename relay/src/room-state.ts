import { guestAccessEndsAt } from '../../src/shared/live/expiry';
import type { GuestRole } from '../../src/shared/live/limits';
import type { Participant } from '../../src/shared/live/messages';

/**
 * A room as the relay holds it: in the SessionRoom's memory, and written to its Durable Object storage (ROOM_KEY) with
 * every change, so the room outlives the object being evicted, hibernating or restarted by a deployment. When the
 * session ends, expires or its host stays away too long, the stored copy is deleted with the alarm.
 */
export interface RoomSnapshot {
  roomId: string;
  /** The host's Ed25519 public key, base64url: what a reconnecting host must prove it holds. */
  publicKey: string;
  projectName: string;
  startedAt: number;
  expiresAt: number;
  locked: boolean;
  /** The connection the host is on, or null while it is away. */
  hostConnectionId: string | null;
  /**
   * How long the room waits for its host to prove itself again after its connection drops: the relay's setting when
   * the room opened, told to the host in room:ready, so a deployment that changes the setting never changes it for a
   * room already open.
   */
  hostGraceMs: number;
  /** While the host is away: when the room closes unless it proves itself again. */
  hostGraceUntil: number | null;
  /**
   * The page the host's latest presence was on, without its selection, so a guest let in or back later can follow the
   * host before it next moves; null until the host has said. It changes only when the host goes to another page or
   * width, never with each selection, so it costs a storage write only then. A host that reconnects keeps it.
   */
  hostPage: HostPage | null;
  /** In the order they asked to join. */
  guests: GuestRecord[];
}

interface GuestBase {
  guestId: string;
  displayName: string;
  /** The connection the guest is on, or null while its socket is down and its place is kept. */
  connectionId: string | null;
  /** While the guest's socket is down: when its place is given up. */
  reconnectUntil: number | null;
  /** What the guest presents to take its place back. Only this guest is ever told it. */
  resumeToken: string;
}

export interface PendingGuest extends GuestBase {
  status: 'pending';
}

export interface AdmittedGuest extends GuestBase {
  status: 'admitted';
  role: GuestRole;
  /** The guest's own end of access; null when it lasts until the session ends. */
  guestExpiresAt: number | null;
  /**
   * Bumped whenever the role or the end of access changes. A preview cookie names the version it was minted for, so
   * a cookie from before a change (an old role, a longer grant) stops working even when it would match again later.
   */
  grantVersion: number;
  /** The single-use ticket the guest redeems for its preview cookie, while it is unused and not yet expired. */
  ticket: string | null;
  ticketUntil: number | null;
  /** The guest's place in the palette (0 to MAX_GUESTS - 1): the lowest no other admitted guest held when it was let in. */
  colorSlot: number;
}

export type GuestRecord = PendingGuest | AdmittedGuest;

/**
 * What a socket is in its room. Tags are fixed when a socket is accepted, so everything that changes lives here and
 * is written back with each change.
 * - `creating`: opened on the host route; its first frame must be room:create.
 * - `unclassified`: opened on the room's route; its first frame says whether it is a host or a guest.
 * - `challenged`: claimed to be the host and was sent a nonce to sign.
 * - `host` / `guest`: established.
 * - `retired`: replaced, removed or closing; nothing it sends is read.
 */
export type SocketPhase = 'creating' | 'unclassified' | 'challenged' | 'host' | 'guest' | 'retired';

export interface SocketAttachment {
  connectionId: string;
  phase: SocketPhase;
  /** The room this socket belongs to, as the Worker named it. */
  roomId: string;
  /** Until the socket is established: when it is closed for not finishing its handshake. */
  deadline: number | null;
  /** The challenge nonce a `challenged` socket must sign, until it answers. Single use. */
  nonce?: string;
  /** Whose socket a `guest` socket is. */
  guestId?: string;
  /** When the socket was established (`host` or `guest`): its silence is counted from here until it says anything. */
  since?: number;
  /** When it last sent a frame, as last written (session-room.ts heard): what it said is known after hibernation. */
  heard?: number;
}

/** The storage key the room is kept under (see RoomSnapshot). */
export const ROOM_KEY = 'room';

/** Where the host is: what of its presence a guest needs to follow it. */
export interface HostPage {
  pageId: string | null;
  viewportWidth: number;
  previewPath: string | null;
}

/** What the attachment helpers need of a socket, so they run (and are tested) outside the Workers runtime too. */
interface AttachmentHolder {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export function readAttachment(ws: AttachmentHolder): SocketAttachment | null {
  try {
    const value = ws.deserializeAttachment() as SocketAttachment | null;
    return value && typeof value === 'object' && typeof value.connectionId === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** Write a socket's own state onto it. A socket that has already gone away is skipped. */
export function writeAttachment(ws: AttachmentHolder, attachment: SocketAttachment): void {
  try {
    ws.serializeAttachment(attachment);
  } catch {
    // Closed sockets can no longer hold anything, and nothing needs to be kept on them.
  }
}

/**
 * A room read back from storage after a restart names the connections its host and guests were on, but a restart
 * (a deployment, a reset) drops every socket without the object hearing of it. Whoever was on a connection that is no
 * longer open is away from `now`, as if its socket had just dropped: the host with its grace to prove itself again, a
 * guest with its kept place. Grace already running is left as it is. Says whether anything changed, and whether the
 * host was among them.
 */
export function releaseVanished(
  room: RoomSnapshot,
  isOpen: (connectionId: string) => boolean,
  now: number,
  guestGraceMs: number
): { changed: boolean; host: boolean } {
  let changed = false;
  let host = false;
  if (room.hostConnectionId !== null && !isOpen(room.hostConnectionId)) {
    room.hostConnectionId = null;
    room.hostGraceUntil = now + room.hostGraceMs;
    changed = host = true;
  }
  for (const guest of room.guests) {
    if (guest.connectionId === null || isOpen(guest.connectionId)) continue;
    guest.connectionId = null;
    guest.reconnectUntil = now + guestGraceMs;
    changed = true;
  }
  return { changed, host };
}

/** When an admitted guest's access ends, by its own grant or the session's end. */
export function accessEndsAt(guest: AdmittedGuest, room: RoomSnapshot): number {
  return guestAccessEndsAt(guest.guestExpiresAt, room.expiresAt);
}

/** The earliest moment anything in the room is due: what the alarm is set for. Null when nothing is. */
export function nextDeadline(room: RoomSnapshot | null, handshakeDeadlines: Iterable<number>): number | null {
  let next = Infinity;
  for (const deadline of handshakeDeadlines) next = Math.min(next, deadline);
  if (room) {
    next = Math.min(next, room.expiresAt);
    if (room.hostConnectionId === null && room.hostGraceUntil !== null) next = Math.min(next, room.hostGraceUntil);
    for (const guest of room.guests) {
      if (guest.status === 'admitted' && guest.guestExpiresAt !== null) next = Math.min(next, guest.guestExpiresAt);
      if (guest.connectionId === null && guest.reconnectUntil !== null) next = Math.min(next, guest.reconnectUntil);
    }
  }
  return Number.isFinite(next) ? next : null;
}

type AdmittedParticipant = Extract<Participant, { status: 'admitted' }>;
const admittedParticipant = (guest: AdmittedGuest): AdmittedParticipant => ({
  guestId: guest.guestId,
  displayName: guest.displayName,
  status: 'admitted',
  role: guest.role,
  guestExpiresAt: guest.guestExpiresAt,
  colorSlot: guest.colorSlot,
  connected: guest.connectionId !== null
});

/** Everyone in the room as the host sees it: those waiting too. */
export function hostRoster(room: RoomSnapshot): Participant[] {
  return room.guests.map((guest) =>
    guest.status === 'pending'
      ? { guestId: guest.guestId, displayName: guest.displayName, status: 'pending' as const }
      : admittedParticipant(guest)
  );
}

/** The room as admitted guests see it: the admitted only. */
export function guestRoster(room: RoomSnapshot): AdmittedParticipant[] {
  return room.guests.flatMap((guest) => (guest.status === 'admitted' ? [admittedParticipant(guest)] : []));
}

/** The palette place a guest let in now is given: the lowest no admitted guest holds. A room never holds more guests than places. */
export function freeColorSlot(room: RoomSnapshot): number {
  const taken = new Set(room.guests.flatMap((g) => (g.status === 'admitted' ? [g.colorSlot] : [])));
  let slot = 0;
  while (taken.has(slot)) slot++;
  return slot;
}
