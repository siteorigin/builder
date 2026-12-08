import { DurableObject } from 'cloudflare:workers';
import { LIVE_CLOSE_CODES, type LiveCloseCode } from '../../src/shared/live/close-codes';
import { newNonce, verifyHostChallenge } from '../../src/shared/live/crypto';
import { checkGuestExpiry, checkSessionExpiry, isExpired, sessionExpiresAt, type ExpiryProblem } from '../../src/shared/live/expiry';
import { KEEPALIVE_PING, KEEPALIVE_PONG } from '../../src/shared/live/keepalive';
import {
  CURSOR_BACKLOG_BYTES,
  LIVE_PROTOCOL_VERSION,
  MAX_CURSOR_BYTES,
  MAX_GUESTS,
  MAX_PREVIEW_HEADERS,
  MAX_PREVIEW_REQUESTS_IN_FLIGHT,
  ROOM_ID_RE
} from '../../src/shared/live/limits';
import {
  checkFrame,
  encodeFrame,
  frameLimit,
  parseFrame,
  utf8Length,
  type Frame,
  type FrameError,
  type FrameOf,
  type ProtocolErrorCode
} from '../../src/shared/live/messages';
import { isPreviewHeaderName, isPreviewHeaderValue, isPreviewTarget } from '../../src/shared/live/preview';
import { unsupportedVersionMessage } from '../../src/shared/live/protocol-error';
import { canCall, readsProject } from '../../src/shared/live/roles';
import { sendsRemark } from '../../src/shared/live/chat';
import {
  MAX_ADMISSION_BODY_BYTES,
  PREVIEW_TICKET_TTL_MS,
  TICKET_RE,
  previewCookieHeader,
  previewCookieValues,
  signPreviewCookie,
  verifyPreviewCookie,
  type PreviewGrant
} from './admission';
import { relayConfig, signingKey, type Env, type RelayConfig } from './config';
import { INTERNAL_HEADERS, textResponse } from './http';
import type { RefusalKind } from './pages';
import { PreviewTunnel } from './preview-tunnel';
import { randomToken, sameSecret } from './tokens';
import {
  accessEndsAt,
  freeColorSlot,
  guestRoster,
  hostRoster,
  nextDeadline,
  readAttachment,
  releaseVanished,
  writeAttachment,
  ROOM_KEY,
  type AdmittedGuest,
  type GuestRecord,
  type PendingGuest,
  type RoomSnapshot,
  type SocketAttachment
} from './room-state';

/** A socket's attachment while it still takes part in the room: any phase but `retired`. */
type LiveAttachment = SocketAttachment & { phase: Exclude<SocketAttachment['phase'], 'retired'> };

type ToGuest = FrameOf<'relay-to-guest'>;
type GuestCommand = Frame<'host-to-relay', 'guest:admit' | 'guest:decline' | 'guest:kick' | 'guest:set-role' | 'guest:set-expiry'>;
type GuestStatus = Extract<ToGuest, { type: 'guest:status' }>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Sockets still in their handshake, at most: a room's guests and as many again, so unproven sockets cannot pile up. */
const MAX_HANDSHAKING_SOCKETS = 2 * MAX_GUESTS;
/**
 * Sockets a room holds at all. A socket the relay has closed stays listed until its peer answers the close, so peers
 * that never answer could otherwise pile up and make every pass over the room's sockets slower.
 */
const MAX_ROOM_SOCKETS = 256;
/**
 * Bytes a socket may have queued and not yet sent before the relay stops adding a guest's traffic to it: a guest's
 * calls are refused as unavailable and its presence is dropped, so a guest cannot fill the object's memory by
 * sending faster than the host, or another guest, takes it in.
 */
const MAX_QUEUED_BYTES = 8 * 1024 * 1024;
/**
 * How many presence updates a guest may send in a burst, and how many a second after that. Presence only ever says
 * where someone is now, so what comes faster is dropped: the next update says it again.
 */
const PRESENCE_BURST = 20;
const PRESENCE_PER_SECOND = 10;
/**
 * How many spotlights a guest may send in a burst, and how many a second after that (#768). A spotlight is a click,
 * never a pointer's every move: what comes faster is dropped, and the guest clicks again.
 */
const SPOTLIGHT_BURST = 3;
const SPOTLIGHT_PER_SECOND = 2;
/**
 * How many cursor positions a guest may send in a burst, and how many a second after that (#4645). A guest sends one
 * every CURSOR_INTERVAL_MS at most (20 a second), so a well-behaved one never runs dry; what comes faster is dropped,
 * and the next position says it again. A pointer leaving the canvas (a null) is never counted: it is passed on unless
 * the last one passed on from that guest was a null too (cursorCleared), so it always gets through, and no more often
 * than positions do. What the relay keeps of it may be lost as the room sleeps: a null then gets through once more.
 */
const CURSOR_BURST = 10;
const CURSOR_PER_SECOND = 25;
const OPEN = 1;

/** Why a whole session ends, and what each kind of socket is told. */
const ENDINGS = {
  ended: { code: LIVE_CLOSE_CODES.ENDED, reason: 'The host ended the session.', status: { status: 'ended' } },
  expired: { code: LIVE_CLOSE_CODES.SESSION_EXPIRED, reason: 'The session has ended.', status: { status: 'expired', scope: 'session' } },
  'host-gone': { code: LIVE_CLOSE_CODES.HOST_GONE, reason: 'The host did not come back in time.', status: { status: 'ended' } }
} as const satisfies Record<string, { code: LiveCloseCode; reason: string; status: DistributiveOmit<GuestStatus, 'type'> }>;
type Ending = keyof typeof ENDINGS;

/** Whether a socket has too much queued to take more of a guest's traffic (MAX_QUEUED_BYTES). */
const backedUp = (ws: WebSocket) => ws.bufferedAmount > MAX_QUEUED_BYTES;
/**
 * Whether a socket takes a pointer: a position only while little is queued (CURSOR_BACKLOG_BYTES), so positions never
 * crowd out an edit's answer or a roster; a pointer leaving, or one carrying a remark just sent (#4646, said only
 * once), whenever it takes a guest's traffic at all.
 */
const takesCursor = (ws: WebSocket, cursor: unknown) =>
  cursor && !sendsRemark(cursor) ? ws.bufferedAmount <= CURSOR_BACKLOG_BYTES : !backedUp(ws);
/** Whether a pointer's position is larger than the relay passes on (MAX_CURSOR_BYTES). */
const oversizedCursor = (cursor: unknown) => cursor !== null && utf8Length(JSON.stringify(cursor)) > MAX_CURSOR_BYTES;
const expiryCode = (problem: ExpiryProblem): ProtocolErrorCode => (problem.code === 'ENDED' ? 'WRONG_STATE' : 'INVALID_FRAME');
/** How often a socket's last frame is written to its attachment (see heard): at most this far behind after hibernation. */
const HEARD_CHECKPOINT_MS = 10_000;
const frameErrorCode = (error: FrameError): ProtocolErrorCode =>
  error.code === 'TOO_LARGE' ? 'TOO_LARGE' : error.code === 'INVALID' && error.path === 'version' ? 'UNSUPPORTED_VERSION' : 'INVALID_FRAME';
/** What a refused frame is told: a version it cannot speak names the one this relay does (#4207), whatever the schema says. */
const frameErrorMessage = (error: FrameError): string =>
  frameErrorCode(error) === 'UNSUPPORTED_VERSION' ? unsupportedVersionMessage() : error.message;

/**
 * One live session: its host, its guests and its preview tunnel. Each room ID names one object. Sockets use the
 * hibernation API, so the object can sleep between frames; the room itself is kept in memory and written to the
 * object's storage with every change (room-state.ts), so it outlives the object being evicted or restarted. The alarm
 * ends the session, removes guests whose access has run out, and closes the room when its host stays away too long,
 * even while every socket sleeps; ending the room deletes it from storage with the alarm.
 *
 * The host's frames are applied in the order they arrive: nothing between reading a frame and changing the room waits,
 * except the host's signature check, which spends its nonce first and checks again after.
 */
export class SessionRoom extends DurableObject<Env> {
  private room: RoomSnapshot | null;
  private readonly config: RelayConfig;
  private readonly tunnel: PreviewTunnel;
  /** Each guest's presence budget (PRESENCE_BURST), and when it was last counted, kept while it holds its place. */
  private readonly presenceBudget = new Map<string, { tokens: number; at: number }>();
  /** Each guest's spotlight budget (SPOTLIGHT_BURST), kept as the presence budget is. */
  private readonly spotlightBudget = new Map<string, { tokens: number; at: number }>();
  /** Each guest's budget for pointer positions (CURSOR_BURST), kept as the presence budget is. */
  private readonly cursorBudget = new Map<string, { tokens: number; at: number }>();
  /** The guests whose pointer was last passed on as leaving, so a repeat says nothing new and is dropped. */
  private readonly cursorCleared = new Set<string>();
  /** The alarm as last set, or undefined when unknown (after waking, once it has fired, or after a failed write). */
  private alarmAt: number | null | undefined = undefined;
  /** The latest write of the alarm, so the alarm handler can wait for it and fail (to be retried) if it failed. */
  private alarmWrite: Promise<void> = Promise.resolve();
  /** Whether this instance has squared the stored room with its open sockets yet (see wake). */
  private woken = false;
  /**
   * When each established socket last sent a frame, by connection ID, since this instance started. Memory only: an
   * object hibernates only once its sockets are quiet, and their pings, answered without waking it, are counted by the
   * runtime (lastHeard).
   */
  private readonly heardAt = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = relayConfig(env);
    this.tunnel = new PreviewTunnel({
      sendToHost: (connectionId, frame) => {
        const ws = this.socket(connectionId);
        return ws ? this.send(ws, 'relay-to-host', frame) : false;
      },
      headTimeoutMs: this.config.previewHeadTimeoutMs,
      idleTimeoutMs: this.config.previewIdleTimeoutMs
    });
    this.room = ctx.storage.kv.get<RoomSnapshot>(ROOM_KEY) ?? null;
    // Hosts and guests ping while connected (keepalive.ts): answered here without waking the object, and counted.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(KEEPALIVE_PING, KEEPALIVE_PONG));
  }

  /**
   * Once per instance, before anything reads the room: square the room storage gave back with the sockets that are
   * still open. After hibernation they all are. After a restart (a deployment, a reset) none is, and whoever was on
   * one is away from now, with its grace to come back (releaseVanished): the runtime never told this instance they
   * closed. Not done in the constructor, so an alarm that woke the object is not rescheduled before it has run.
   */
  private wake(now: number): void {
    if (this.woken) return;
    this.woken = true;
    if (!this.room) return;
    const released = releaseVanished(
      this.room,
      (connectionId) => this.socket(connectionId)?.readyState === OPEN,
      now,
      this.config.guestGraceMs
    );
    if (!released.changed) return;
    this.changed();
    this.expireDue(now);
    if (!this.room) return;
    if (released.host) this.sendHostAvailability();
    this.sendRosters();
    this.scheduleAlarm();
  }

  override async fetch(request: Request): Promise<Response> {
    this.wake(Date.now());
    const path = new URL(request.url).pathname;
    // Preview requests arrive by the preview host, which named this object (index.ts); they are for the room it holds.
    if (path === '/admission' || path === '/preview') {
      const roomId = this.room?.roomId;
      if (!roomId)
        return textResponse(
          404,
          'There is no live session here. It may have ended.',
          path === '/preview' ? pageHeaders('session-ended') : {}
        );
      return path === '/admission' ? this.redeemTicket(roomId, request) : this.preview(roomId, request);
    }
    const roomId = request.headers.get(INTERNAL_HEADERS.room) ?? '';
    if (!ROOM_ID_RE.test(roomId)) return textResponse(400, 'Bad request.');
    if (path === '/create') return this.openHostSocket(roomId);
    if (path === '/connect') return this.openRoomSocket(roomId);
    return textResponse(404, 'Not found.');
  }

  override async alarm(): Promise<void> {
    this.alarmAt = undefined;
    const now = Date.now();
    this.wake(now);
    this.expireDue(now);
    this.retireSilent(now);
    // A failed write throws here, so the runtime retries the alarm rather than leaving the room with none.
    await this.writeAlarm();
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.wake(Date.now());
    const heard = this.live(ws);
    if (!heard) return;
    this.heard(ws, heard, Date.now());
    this.expireDue(Date.now());
    const attachment = this.live(ws);
    if (!attachment) return;
    const asHost = attachment.phase === 'creating' || attachment.phase === 'challenged' || attachment.phase === 'host';
    if (typeof message !== 'string') {
      const limit = frameLimit(asHost ? 'host-to-relay' : 'guest-to-relay');
      if (message.byteLength > limit) this.tooLarge(ws, asHost ? 'relay-to-host' : 'relay-to-guest', `Frames are at most ${limit} bytes.`);
      else
        this.refuse(
          ws,
          asHost ? 'relay-to-host' : 'relay-to-guest',
          'INVALID_FRAME',
          'Frames are JSON text.',
          attachment.phase !== 'host' && attachment.phase !== 'guest'
        );
      return;
    }
    switch (attachment.phase) {
      case 'creating':
        return this.onCreating(ws, attachment, message);
      case 'unclassified':
        return this.onUnclassified(ws, attachment, message);
      case 'challenged':
        return this.onChallenged(ws, attachment, message);
      case 'host':
        return this.onHost(ws, attachment, message);
      case 'guest':
        return this.onGuest(ws, attachment, message);
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.wake(Date.now());
    // Finish the closing handshake with the peer's own code, or with none. Never 1000 in place of another: to a guest,
    // 1000 says the session ended, and a browser that closes a page's socket as it reloads (1001, Going Away) may still
    // tell that page the answer, as Firefox does (#1528). 1005 and 1006 only describe a close; they cannot be sent.
    try {
      if (code === 1000 || code === 1001 || (code >= 3000 && code <= 4999)) ws.close(code);
      else ws.close();
    } catch {
      // Already closed.
    }
    this.socketGone(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.wake(Date.now());
    this.socketGone(ws);
  }

  // ---------------------------------------------------------------------------
  // Opening sockets

  /** A host opening a new room: its first frame must be room:create. */
  private openHostSocket(roomId: string): Response {
    // Room IDs are 120 random bits; one that is already open is never handed out twice.
    if (this.room) return textResponse(409, 'That room is already open.');
    return this.accept(roomId, 'creating');
  }

  /** A host reconnecting, or a guest joining, on the room's own socket. The Worker says a 404 here as NO_ROOM (index.ts connect). */
  private openRoomSocket(roomId: string): Response {
    this.expireDue(Date.now());
    if (!this.room || this.room.roomId !== roomId) return textResponse(404, 'There is no live session here. It may have ended.');
    return this.accept(roomId, 'unclassified');
  }

  private accept(roomId: string, phase: 'creating' | 'unclassified'): Response {
    if (this.ctx.getWebSockets().length >= MAX_ROOM_SOCKETS)
      return textResponse(503, 'Too many connections are open to this room. Try again shortly.');
    const handshaking = this.handshaking();
    if (handshaking.length >= MAX_HANDSHAKING_SOCKETS) {
      // The socket that has waited longest gives way, so sockets that never finish their handshake cannot keep a
      // returning host or a new guest out: a newcomer is the last to be displaced while it proves itself.
      const deadline = (ws: WebSocket) => readAttachment(ws)?.deadline ?? 0;
      const oldest = handshaking.reduce((a, b) => (deadline(a) <= deadline(b) ? a : b));
      this.send(oldest, readAttachment(oldest)?.phase === 'unclassified' ? 'relay-to-guest' : 'relay-to-host', {
        type: 'protocol:error',
        code: 'WRONG_STATE',
        message: 'The connection was not set up in time.'
      });
      this.retire(oldest, LIVE_CLOSE_CODES.HANDSHAKE_TIMEOUT, 'The handshake took too long.');
    }
    const [client, server] = Object.values(new WebSocketPair());
    const connectionId = randomToken(12);
    // The connection ID is the socket's tag, so a connection can be found by it after the object wakes.
    this.ctx.acceptWebSocket(server, [connectionId]);
    writeAttachment(server, { connectionId, phase, roomId, deadline: Date.now() + this.config.handshakeTimeoutMs });
    this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------------------------------------------------------------------------
  // Handshakes

  private onCreating(ws: WebSocket, attachment: SocketAttachment, text: string): void {
    const frame = this.read(ws, 'host-to-relay', text, true);
    if (!frame) return;
    if (frame.type !== 'room:create') return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'Open the room with room:create first.', true);
    if (this.room) return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'That room is already open.', true);
    const now = Date.now();
    this.room = {
      roomId: attachment.roomId,
      publicKey: frame.publicKey,
      projectName: frame.projectName,
      startedAt: now,
      expiresAt: sessionExpiresAt(frame.duration, now),
      locked: false,
      hostConnectionId: attachment.connectionId,
      hostGraceMs: this.config.hostGraceMs,
      hostGraceUntil: null,
      hostPage: null,
      guests: []
    };
    this.setPhase(ws, attachment, { phase: 'host', deadline: null });
    this.changed();
    this.sendRoomReady(ws, now);
    this.scheduleAlarm();
  }

  /** The first frame on a room socket says what it is: a host asking for its room back, or a guest asking to join. */
  private onUnclassified(ws: WebSocket, attachment: SocketAttachment, text: string): void {
    const room = this.room;
    if (!room) return this.retire(ws, LIVE_CLOSE_CODES.ENDED, 'The session has ended.');
    // Both first frames are small; bound them before anything is parsed.
    const limit = frameLimit('guest-to-relay');
    if (text.length > limit || utf8Length(text) > limit) return this.tooLarge(ws, 'relay-to-guest', `Frames are at most ${limit} bytes.`);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return this.refuse(ws, 'relay-to-guest', 'INVALID_FRAME', 'The frame is not JSON.', true);
    }
    const type = value && typeof value === 'object' ? (value as { type?: unknown }).type : undefined;
    if (type === 'host:reconnect') {
      const checked = checkFrame('host-to-relay', value);
      if (!checked.ok || checked.frame.type !== 'host:reconnect')
        return this.refuse(
          ws,
          'relay-to-host',
          checked.ok ? 'INVALID_FRAME' : frameErrorCode(checked.error),
          checked.ok ? 'Not a reconnect.' : frameErrorMessage(checked.error),
          true
        );
      if (checked.frame.roomId !== room.roomId) return this.refuse(ws, 'relay-to-host', 'AUTH_FAILED', 'That is not this room.', true);
      const nonce = newNonce();
      this.setPhase(ws, attachment, { phase: 'challenged', nonce });
      this.send(ws, 'relay-to-host', { type: 'host:challenge', roomId: room.roomId, nonce });
      return;
    }
    if (type === 'guest:join') {
      const checked = checkFrame('guest-to-relay', value);
      if (!checked.ok || checked.frame.type !== 'guest:join')
        return this.refuse(
          ws,
          'relay-to-guest',
          checked.ok ? 'INVALID_FRAME' : frameErrorCode(checked.error),
          checked.ok ? 'Not a join request.' : frameErrorMessage(checked.error),
          true
        );
      return this.join(ws, attachment, checked.frame);
    }
    this.refuse(ws, 'relay-to-guest', 'WRONG_STATE', 'Join the room, or reconnect as its host, first.', true);
  }

  private async onChallenged(ws: WebSocket, attachment: SocketAttachment, text: string): Promise<void> {
    const frame = this.read(ws, 'host-to-relay', text, true);
    if (!frame) return;
    if (frame.type !== 'host:proof') return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'Answer the challenge with host:proof.', true);
    const room = this.room;
    if (!room) return this.retire(ws, LIVE_CLOSE_CODES.ENDED, 'The session has ended.');
    if (!attachment.nonce || frame.roomId !== room.roomId || !sameSecret(frame.nonce, attachment.nonce))
      return this.refuse(ws, 'relay-to-host', 'AUTH_FAILED', 'That is not the challenge this connection was sent.', true);
    // The nonce is spent before anything waits, so it can be answered once only.
    this.setPhase(ws, attachment, { nonce: undefined });
    const verified = await verifyHostChallenge(room.publicKey, { roomId: room.roomId, nonce: frame.nonce }, frame.signature);

    // Anything may have happened while the signature was checked: look again at the room and at this socket.
    const now = Date.now();
    this.expireDue(now);
    const current = this.live(ws);
    if (!current || current.phase !== 'challenged' || current.connectionId !== attachment.connectionId || ws.readyState !== OPEN) return;
    if (!this.room || this.room.roomId !== room.roomId) return this.retire(ws, LIVE_CLOSE_CODES.ENDED, 'The session has ended.');
    if (!verified) return this.refuse(ws, 'relay-to-host', 'AUTH_FAILED', 'The signature does not match this room’s host key.', true);
    this.installHost(ws, current, now);
  }

  /** A proven host takes the room: any earlier host connection is replaced, and the previews it was answering fail. */
  private installHost(ws: WebSocket, attachment: SocketAttachment, now: number): void {
    const room = this.room!;
    const previous = room.hostConnectionId;
    room.hostConnectionId = attachment.connectionId;
    room.hostGraceUntil = null;
    this.setPhase(ws, attachment, { phase: 'host', deadline: null, nonce: undefined });
    // Stored before the old connection is told it was replaced, as with every change a peer hears of.
    this.changed();
    if (previous && previous !== attachment.connectionId) {
      this.tunnel.abortHost(previous);
      const old = this.socket(previous);
      if (old) this.retire(old, LIVE_CLOSE_CODES.REPLACED, 'The host connected again elsewhere.');
    }
    this.sendRoomReady(ws, now);
    // Guests are told the host is here whether it was away or took over from a connection still open: what they sent
    // that connection may never have reached it, so they tell it again where they are.
    this.sendHostAvailability();
    this.scheduleAlarm();
  }

  private join(ws: WebSocket, attachment: SocketAttachment, frame: Frame<'guest-to-relay', 'guest:join'>): void {
    const room = this.room!;
    const now = Date.now();
    if (frame.resumeToken !== undefined) {
      const token = frame.resumeToken;
      const guest = room.guests.find((g) => sameSecret(g.resumeToken, token));
      if (!guest)
        return this.refuse(ws, 'relay-to-guest', 'AUTH_FAILED', 'That place in the room is no longer held. Ask to join again.', true);
      // A guest takes its own place back, whether the room is locked or full, and its old socket gives way.
      const previous = guest.connectionId;
      guest.connectionId = attachment.connectionId;
      guest.reconnectUntil = null;
      this.setPhase(ws, attachment, { phase: 'guest', guestId: guest.guestId, deadline: null });
      if (guest.status === 'admitted') this.issueTicket(guest, now);
      // Stored before the old socket is told it gave way, as with every change a peer hears of.
      this.changed();
      if (previous && previous !== attachment.connectionId) {
        const old = this.socket(previous);
        if (old) this.retire(old, LIVE_CLOSE_CODES.REPLACED, 'You joined again from another connection.');
      }
      if (guest.status === 'pending')
        this.send(ws, 'relay-to-guest', {
          type: 'guest:status',
          status: 'pending',
          guestId: guest.guestId,
          resumeToken: guest.resumeToken
        });
      else {
        this.sendAdmitted(guest, now);
        // A guest taking its place over from a connection still open (one that dropped without the relay hearing yet)
        // is announced as gone and then back, as one that dropped is: the others let go of whatever its old connection
        // showed them, and tell the new one where they are.
        if (previous !== null && previous !== attachment.connectionId) {
          guest.connectionId = null;
          this.sendRosters();
          guest.connectionId = attachment.connectionId;
        }
        // Everyone is told it is back (the roster says who is connected), the returning guest too.
        this.sendRosters();
        this.sendHostPage(guest);
      }
      this.sendHostAvailability(ws);
      this.scheduleAlarm();
      return;
    }
    if (room.locked) {
      this.send(ws, 'relay-to-guest', { type: 'guest:status', status: 'locked' });
      return this.retire(ws, LIVE_CLOSE_CODES.REFUSED, 'The room is locked.');
    }
    if (room.guests.length >= MAX_GUESTS) {
      this.send(ws, 'relay-to-guest', {
        type: 'protocol:error',
        code: 'ROOM_FULL',
        message: `The room already holds ${MAX_GUESTS} guests.`
      });
      return this.retire(ws, LIVE_CLOSE_CODES.REFUSED, 'The room is full.');
    }
    const guest: PendingGuest = {
      guestId: randomToken(12),
      displayName: frame.displayName,
      status: 'pending',
      connectionId: attachment.connectionId,
      reconnectUntil: null,
      resumeToken: randomToken(32)
    };
    room.guests.push(guest);
    this.setPhase(ws, attachment, { phase: 'guest', guestId: guest.guestId, deadline: null });
    this.changed();
    this.send(ws, 'relay-to-guest', { type: 'guest:status', status: 'pending', guestId: guest.guestId, resumeToken: guest.resumeToken });
    this.sendHostAvailability(ws);
    this.sendRosters();
    this.scheduleAlarm();
  }

  // ---------------------------------------------------------------------------
  // The host's frames

  private onHost(ws: WebSocket, attachment: SocketAttachment, text: string): void {
    const room = this.room;
    if (!room || room.hostConnectionId !== attachment.connectionId)
      return this.retire(ws, LIVE_CLOSE_CODES.REPLACED, 'Another connection is the host now.');
    const frame = this.read(ws, 'host-to-relay', text, false);
    if (!frame) return;
    const now = Date.now();
    switch (frame.type) {
      case 'room:create':
      case 'host:reconnect':
      case 'host:proof':
        return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'This connection is already the room’s host.', false);
      case 'guest:admit':
      case 'guest:decline':
      case 'guest:kick':
      case 'guest:set-role':
      case 'guest:set-expiry':
        return this.onGuestCommand(ws, room, frame, now);
      case 'room:set-expiry': {
        const check = checkSessionExpiry(frame.expiresAt, { startedAt: room.startedAt, currentExpiresAt: room.expiresAt }, now);
        if (!check.ok) return this.refuse(ws, 'relay-to-host', expiryCode(check), check.message, false);
        const admitted = room.guests.filter((g): g is AdmittedGuest => g.status === 'admitted');
        const before = new Map(admitted.map((g) => [g.guestId, accessEndsAt(g, room)]));
        room.expiresAt = check.expiresAt;
        // A guest whose access now ends at another time gets a fresh grant, and a ticket for a cookie that says so.
        const regranted = admitted.filter((g) => accessEndsAt(g, room) !== before.get(g.guestId));
        for (const guest of regranted) this.regrant(guest, now);
        this.changed();
        this.sendRoomState(now);
        for (const guest of regranted) this.sendAdmitted(guest, now);
        this.scheduleAlarm();
        return;
      }
      case 'room:set-locked':
        room.locked = frame.locked;
        this.changed();
        this.sendRoomState(now);
        return;
      case 'room:end':
        return this.teardown('ended');
      case 'preview:response-head':
      case 'preview:response-chunk':
      case 'preview:response-end':
      case 'preview:abort':
        return this.tunnel.acceptHostFrame(attachment.connectionId, frame);
      case 'preview:reload': {
        const reload = { type: 'preview:reload', ...(frame.revision !== undefined ? { revision: frame.revision } : {}) } as const;
        for (const guestWs of this.admittedSockets()) this.send(guestWs, 'relay-to-guest', reload);
        return;
      }
      case 'rpc:response': {
        const { guestId, ...reply } = frame;
        const target = this.admittedSocket(guestId);
        if (!target) return;
        // The project's documents never reach a viewer (#4324), even as the answer to a request it made before the host
        // made it one: each part of the answer is refused instead, and the guest's call ends at the first.
        if (reply.method === 'project.snapshot' && reply.ok && !this.readsProject(guestId))
          return void this.send(target, 'relay-to-guest', {
            type: 'rpc:response',
            requestId: reply.requestId,
            method: reply.method,
            ok: false,
            error: { code: 'PERMISSION_DENIED', message: 'A viewer is not sent the host’s project.', recoverable: false }
          });
        // A guest too far behind to take a whole project, or the whole list of notes, is told so instead, in a few bytes.
        // Any other answer is small and goes as it is: an edit's says it was saved, and so does a note's.
        if (backedUp(target) && reply.ok && (reply.method === 'project.snapshot' || reply.method === 'notes.list'))
          return void this.send(target, 'relay-to-guest', {
            type: 'rpc:response',
            requestId: reply.requestId,
            method: reply.method,
            ok: false,
            error: { code: 'UNAVAILABLE', message: 'Your connection is too far behind. Try again shortly.', recoverable: true }
          });
        this.send(target, 'relay-to-guest', reply);
        return;
      }
      case 'rpc:event': {
        const { guestId, ...event } = frame;
        const documents = event.event === 'project:changed';
        // The project's documents (a snapshot, a part of one, or word of one) go to guests that read them, never to a
        // viewer (#4324), whether the host sent them to everyone or to that guest alone.
        const targets = (guestId === undefined ? this.admittedGuestIds() : [guestId]).flatMap((id) => {
          const ws = documents && !this.readsProject(id) ? null : this.admittedSocket(id);
          return ws ? [ws] : [];
        });
        // A guest too far behind to take another whole project is told, in a few bytes, that it missed one, and asks
        // for the project once it has caught up: its queue never grows by a snapshot per change.
        const missed = { ...event, payload: { kind: 'missed' } };
        for (const target of targets) this.send(target, 'relay-to-guest', documents && backedUp(target) ? missed : event);
        return;
      }
      case 'presence:update': {
        const { pageId, viewportWidth, previewPath } = frame.presence;
        const page = room.hostPage;
        if (!page || page.pageId !== pageId || page.viewportWidth !== viewportWidth || page.previewPath !== previewPath) {
          room.hostPage = { pageId, viewportWidth, previewPath };
          this.changed();
        }
        for (const guestWs of this.admittedSockets())
          this.send(guestWs, 'relay-to-guest', { type: 'presence:changed', participant: { kind: 'host' }, presence: frame.presence });
        return;
      }
      case 'cursor:update': {
        // The host's pointer, to everyone let in: like its presence, a guest following it sees where it is.
        if (oversizedCursor(frame.cursor)) return;
        const changed = { type: 'cursor:changed', participant: { kind: 'host' }, cursor: frame.cursor } as const;
        for (const guestWs of this.admittedSockets()) if (takesCursor(guestWs, frame.cursor)) this.send(guestWs, 'relay-to-guest', changed);
        return;
      }
      case 'activity:edit': {
        // Only the other collaborators are told who is editing what: a viewer is shown none of it, and the editor knows.
        const editor = room.guests.find((g) => g.guestId === frame.guestId);
        if (editor?.status !== 'admitted') return;
        const edited = { type: 'activity:edited', guestId: frame.guestId, target: frame.target } as const;
        for (const guest of room.guests) {
          if (guest === editor || guest.status !== 'admitted' || guest.role !== 'collaborator' || !guest.connectionId) continue;
          const target = this.socket(guest.connectionId);
          if (target && !backedUp(target)) this.send(target, 'relay-to-guest', edited);
        }
        return;
      }
    }
  }

  private onGuestCommand(ws: WebSocket, room: RoomSnapshot, frame: GuestCommand, now: number): void {
    const guest = room.guests.find((g) => g.guestId === frame.guestId);
    if (!guest) return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'No guest with that ID is in the room.', false);
    switch (frame.type) {
      case 'guest:admit': {
        if (guest.status !== 'pending') return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'That guest is already admitted.', false);
        const check = checkGuestExpiry(frame.guestExpiresAt, room.expiresAt, now);
        if (!check.ok) return this.refuse(ws, 'relay-to-host', expiryCode(check), check.message, false);
        const admitted: AdmittedGuest = {
          ...guest,
          status: 'admitted',
          role: frame.role,
          guestExpiresAt: check.expiresAt,
          grantVersion: 1,
          ticket: null,
          ticketUntil: null,
          colorSlot: freeColorSlot(room)
        };
        room.guests[room.guests.indexOf(guest)] = admitted;
        this.issueTicket(admitted, now);
        this.changed();
        this.sendAdmitted(admitted, now);
        this.sendRosters();
        this.sendHostPage(admitted);
        this.scheduleAlarm();
        return;
      }
      case 'guest:decline':
        if (guest.status !== 'pending')
          return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'That guest is already admitted; remove it instead.', false);
        this.removeGuest(guest, { status: 'declined' }, 'The host declined your request to join.');
        break;
      case 'guest:kick':
        this.removeGuest(guest, { status: 'kicked' }, 'The host removed you from the session.');
        break;
      case 'guest:set-role':
      case 'guest:set-expiry': {
        if (guest.status !== 'admitted') return this.refuse(ws, 'relay-to-host', 'WRONG_STATE', 'Admit that guest first.', false);
        const before = { role: guest.role, guestExpiresAt: guest.guestExpiresAt, endsAt: accessEndsAt(guest, room) };
        if (frame.type === 'guest:set-role') guest.role = frame.role;
        else {
          const check = checkGuestExpiry(frame.guestExpiresAt, room.expiresAt, now, guest.guestExpiresAt);
          if (!check.ok) return this.refuse(ws, 'relay-to-host', expiryCode(check), check.message, false);
          guest.guestExpiresAt = check.expiresAt;
        }
        // Only a grant that really changed replaces the guest's cookie: repeating a command leaves it working.
        if (guest.role !== before.role || accessEndsAt(guest, room) !== before.endsAt) this.regrant(guest, now);
        this.changed();
        if (guest.role !== before.role || guest.guestExpiresAt !== before.guestExpiresAt) this.sendAdmitted(guest, now);
        break;
      }
    }
    this.sendRosters();
    this.scheduleAlarm();
  }

  // ---------------------------------------------------------------------------
  // A guest's frames

  private onGuest(ws: WebSocket, attachment: SocketAttachment, text: string): void {
    const room = this.room;
    const guest = room && attachment.guestId ? room.guests.find((g) => g.guestId === attachment.guestId) : undefined;
    if (!room || !guest || guest.connectionId !== attachment.connectionId)
      return this.retire(ws, LIVE_CLOSE_CODES.REPLACED, 'This connection no longer holds a place in the room.');
    const frame = this.read(ws, 'guest-to-relay', text, false);
    if (!frame) return;
    switch (frame.type) {
      case 'guest:join':
        return this.refuse(ws, 'relay-to-guest', 'WRONG_STATE', 'You have already joined.', false);
      case 'guest:leave':
        // Its socket closes with the place: the guest has already let go of the session on its side.
        this.removeGuest(guest, null, 'You left the session.');
        this.sendRosters();
        this.scheduleAlarm();
        return;
      case 'presence:update': {
        if (guest.status !== 'admitted') return this.refuse(ws, 'relay-to-guest', 'FORBIDDEN', 'The host has not let you in yet.', false);
        // Viewers follow the session; collaborators show the others where they are and what they have selected (#765).
        if (guest.role !== 'collaborator')
          return this.refuse(ws, 'relay-to-guest', 'FORBIDDEN', 'Only collaborators share where they are.', false);
        if (!this.spend(this.presenceBudget, guest.guestId, PRESENCE_BURST, PRESENCE_PER_SECOND)) return;
        const changed = {
          type: 'presence:changed',
          participant: { kind: 'guest', guestId: guest.guestId },
          presence: frame.presence
        } as const;
        const host = this.hostSocket();
        if (host && !backedUp(host)) this.send(host, 'relay-to-host', changed);
        for (const target of this.admittedSockets()) if (target !== ws && !backedUp(target)) this.send(target, 'relay-to-guest', changed);
        return;
      }
      case 'spotlight:point': {
        // Any guest let in may point, a viewer too: only the host is shown it (#768).
        if (guest.status !== 'admitted') return this.refuse(ws, 'relay-to-guest', 'FORBIDDEN', 'The host has not let you in yet.', false);
        if (!this.spend(this.spotlightBudget, guest.guestId, SPOTLIGHT_BURST, SPOTLIGHT_PER_SECOND)) return;
        const host = this.hostSocket();
        if (host && !backedUp(host))
          this.send(host, 'relay-to-host', { type: 'spotlight:pointed', guestId: guest.guestId, spotlight: frame.spotlight });
        return;
      }
      case 'cursor:update': {
        // Collaborators show the others their pointer, as they show where they are (#4645). One that has just stopped
        // being one may still have moves on their way: they are dropped quietly, never answered at the pointer's pace.
        if (guest.status !== 'admitted' || guest.role !== 'collaborator') return;
        if (frame.cursor) {
          if (!this.spend(this.cursorBudget, guest.guestId, CURSOR_BURST, CURSOR_PER_SECOND)) return;
          // Well formed but larger than any pointer needs: refused (at most at the budget's pace), the room left as it is.
          if (oversizedCursor(frame.cursor))
            return this.refuse(ws, 'relay-to-guest', 'INVALID_FRAME', `A pointer is at most ${MAX_CURSOR_BYTES} bytes.`, false);
          this.cursorCleared.delete(guest.guestId);
        } else if (this.cursorCleared.has(guest.guestId)) return;
        else this.cursorCleared.add(guest.guestId);
        const changed = { type: 'cursor:changed', participant: { kind: 'guest', guestId: guest.guestId }, cursor: frame.cursor } as const;
        const host = this.hostSocket();
        if (host && takesCursor(host, frame.cursor)) this.send(host, 'relay-to-host', changed);
        for (const target of this.admittedSockets())
          if (target !== ws && takesCursor(target, frame.cursor)) this.send(target, 'relay-to-guest', changed);
        return;
      }
      case 'rpc:request': {
        const deny = (code: 'PERMISSION_DENIED' | 'UNAVAILABLE', message: string, recoverable: boolean) =>
          void this.send(ws, 'relay-to-guest', {
            type: 'rpc:response',
            requestId: frame.requestId,
            method: frame.method,
            ok: false,
            error: { code, message, recoverable }
          });
        const method = frame.method;
        if (guest.status !== 'admitted') return deny('PERMISSION_DENIED', 'The host has not let you in yet.', true);
        if (!canCall(guest.role, method)) return deny('PERMISSION_DENIED', `A ${guest.role} cannot call ${method}.`, false);
        const host = this.hostSocket();
        if (host && backedUp(host)) return deny('UNAVAILABLE', 'The host is not keeping up right now. Try again shortly.', true);
        if (
          !host ||
          !this.send(host, 'relay-to-host', {
            type: 'rpc:request',
            guestId: guest.guestId,
            requestId: frame.requestId,
            method,
            args: frame.args
          })
        )
          return deny('UNAVAILABLE', 'The host is not connected right now.', true);
        return;
      }
    }
  }

  /** Take one of a guest's budget (`burst` at most, refilled `perSecond` a second); false when none is left. */
  private spend(budgets: Map<string, { tokens: number; at: number }>, guestId: string, burst: number, perSecond: number): boolean {
    const now = Date.now();
    const budget = budgets.get(guestId) ?? { tokens: burst, at: now };
    budget.tokens = Math.min(burst, budget.tokens + ((now - budget.at) * perSecond) / 1000);
    budget.at = now;
    budgets.set(guestId, budget);
    if (budget.tokens < 1) return false;
    budget.tokens--;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Preview admission and the tunnel

  private async redeemTicket(roomId: string, request: Request): Promise<Response> {
    const keyReady = signingKey(this.env);
    if (!keyReady) return textResponse(503, 'This relay is not configured to serve previews.');
    const body = await request.text();
    if (body.length > MAX_ADMISSION_BODY_BYTES) return textResponse(413, 'That request is too large.');
    let ticket: unknown;
    try {
      ticket = (JSON.parse(body) as { ticket?: unknown } | null)?.ticket;
    } catch {
      ticket = undefined;
    }
    if (typeof ticket !== 'string' || !TICKET_RE.test(ticket))
      return textResponse(400, 'Send the preview ticket the relay gave you, as {"ticket": "…"}.');
    const key = await keyReady;

    // From here to spending the ticket nothing waits, so one ticket is redeemed once, however many ask at once.
    const now = Date.now();
    this.expireDue(now);
    const room = this.room;
    if (!room || room.roomId !== roomId) return textResponse(404, 'There is no live session here. It may have ended.');
    const guest = room.guests.find((g): g is AdmittedGuest => g.status === 'admitted' && g.ticket !== null && sameSecret(g.ticket, ticket));
    if (!guest || guest.ticketUntil === null || isExpired(guest.ticketUntil, now))
      return textResponse(403, 'That preview ticket has already been used or has expired.');
    guest.ticket = null;
    guest.ticketUntil = null;
    this.changed();
    const grant: PreviewGrant = {
      roomId,
      guestId: guest.guestId,
      role: guest.role,
      expiresAt: accessEndsAt(guest, room),
      grantVersion: guest.grantVersion
    };

    const value = await signPreviewCookie(key, grant);
    const secure = request.headers.get(INTERNAL_HEADERS.secure) === '1';
    return new Response(null, {
      status: 204,
      headers: { 'set-cookie': previewCookieHeader(value, grant, Date.now(), secure), 'cache-control': 'no-store' }
    });
  }

  private async preview(roomId: string, request: Request): Promise<Response> {
    const keyReady = signingKey(this.env);
    if (!keyReady) return textResponse(503, 'This relay is not configured to serve previews.', pageHeaders('unavailable'));
    const method = request.headers.get(INTERNAL_HEADERS.method);
    const target = request.headers.get(INTERNAL_HEADERS.target) ?? '';
    if ((method !== 'GET' && method !== 'HEAD') || !isPreviewTarget(target))
      return textResponse(400, 'Bad request.', pageHeaders('not-found'));
    const key = await keyReady;
    let grant: PreviewGrant | null = null;
    for (const value of previewCookieValues(request.headers.get('cookie'), request.headers.get(INTERNAL_HEADERS.secure) === '1')) {
      const claimed = await verifyPreviewCookie(key, value);
      if (claimed && claimed.roomId === roomId) {
        grant = claimed;
        break;
      }
    }

    // Checked against the room as it is now, with nothing waiting between the check and the request reaching the host.
    const now = Date.now();
    if (!grant || isExpired(grant.expiresAt, now))
      return textResponse(401, 'Join this live session to see its preview.', pageHeaders('preview-private', true));
    this.expireDue(now);
    const room = this.room;
    if (!room || room.roomId !== roomId)
      return textResponse(404, 'There is no live session here. It may have ended.', pageHeaders('session-ended'));
    const guest = room.guests.find((g) => g.guestId === grant.guestId);
    if (
      !guest ||
      guest.status !== 'admitted' ||
      guest.grantVersion !== grant.grantVersion ||
      guest.role !== grant.role ||
      accessEndsAt(guest, room) !== grant.expiresAt
    )
      return textResponse(403, 'You no longer have access to this preview.', pageHeaders('access-ended', true));
    if (!room.hostConnectionId || !this.socket(room.hostConnectionId))
      return textResponse(503, 'The host is not connected right now.', { 'retry-after': '5', ...pageHeaders('host-away') });
    if (this.tunnel.inFlight(guest.guestId) >= MAX_PREVIEW_REQUESTS_IN_FLIGHT)
      return textResponse(429, 'Too many preview requests at once.', { 'retry-after': '1', ...pageHeaders('busy') });
    const headers: Array<[string, string]> = [];
    for (const [name, value] of request.headers) {
      if (headers.length < MAX_PREVIEW_HEADERS && isPreviewHeaderName(name, 'request') && isPreviewHeaderValue(value))
        headers.push([name, value]);
    }
    return this.tunnel.open({
      roomId,
      guestId: guest.guestId,
      hostConnectionId: room.hostConnectionId,
      method,
      target,
      headers,
      signal: request.signal
    });
  }

  // ---------------------------------------------------------------------------
  // Time

  /**
   * Apply everything that is due at `now`: the session's end, the host's grace, guests' access and kept places, and
   * unfinished handshakes. Runs on the alarm and before anything that depends on who may still do what.
   */
  private expireDue(now: number): void {
    for (const ws of this.handshaking()) {
      const attachment = readAttachment(ws);
      if (attachment?.deadline != null && now >= attachment.deadline) {
        const direction = attachment.phase === 'unclassified' ? 'relay-to-guest' : 'relay-to-host';
        this.send(ws, direction, { type: 'protocol:error', code: 'WRONG_STATE', message: 'The connection was not set up in time.' });
        this.retire(ws, LIVE_CLOSE_CODES.HANDSHAKE_TIMEOUT, 'The handshake took too long.');
      }
    }
    const room = this.room;
    if (!room) return;
    if (isExpired(room.expiresAt, now)) return this.teardown('expired');
    if (room.hostConnectionId === null && room.hostGraceUntil !== null && now >= room.hostGraceUntil) return this.teardown('host-gone');
    let changed = false;
    for (const guest of [...room.guests]) {
      if (guest.status === 'admitted' && guest.guestExpiresAt !== null && isExpired(guest.guestExpiresAt, now)) {
        this.removeGuest(guest, { status: 'expired', scope: 'guest' }, 'Your access to this session has ended.');
        changed = true;
      } else if (guest.connectionId === null && guest.reconnectUntil !== null && now >= guest.reconnectUntil) {
        this.removeGuest(guest, null, '');
        changed = true;
      }
    }
    if (changed) {
      this.sendRosters();
      this.scheduleAlarm();
    }
  }

  /** Set the alarm for the next thing due, or clear it when nothing is. A failed write is retried on the next change. */
  private scheduleAlarm(): void {
    this.writeAlarm().catch((error: unknown) => console.error('Could not set the room’s alarm', error));
  }

  private writeAlarm(): Promise<void> {
    const handshakes: number[] = [];
    for (const ws of this.handshaking()) {
      const deadline = readAttachment(ws)?.deadline;
      if (typeof deadline === 'number') handshakes.push(deadline);
    }
    const due = nextDeadline(this.room, handshakes);
    const silence = this.nextSilence();
    const next = silence === null ? due : Math.min(due ?? Infinity, silence);
    // While sockets are watched the alarm is never put later: an earlier one only checks them a little early, and is
    // not written again for every frame that moves a deadline on.
    const keep = silence !== null && next !== null && typeof this.alarmAt === 'number' && this.alarmAt < next;
    if (next !== this.alarmAt && !keep) {
      this.alarmAt = next;
      const write = next === null ? this.ctx.storage.deleteAlarm() : this.ctx.storage.setAlarm(next);
      this.alarmWrite = write.catch((error: unknown) => {
        if (this.alarmAt === next) this.alarmAt = undefined;
        throw error;
      });
    }
    return this.alarmWrite;
  }

  // ---------------------------------------------------------------------------
  // Room changes

  private socketGone(ws: WebSocket): void {
    const attachment = readAttachment(ws);
    if (attachment) this.heardAt.delete(attachment.connectionId);
    if (attachment && attachment.phase !== 'retired') {
      writeAttachment(ws, { ...attachment, phase: 'retired' });
      this.release(attachment);
    }
    this.scheduleAlarm();
  }

  /**
   * A socket stopped holding its place: if it is still the host's or a guest's current connection, that one is now
   * away, with its grace to come back. A socket that was already replaced or removed changes nothing.
   */
  private release(attachment: SocketAttachment): void {
    const room = this.room;
    if (!room) return;
    const now = Date.now();
    if (attachment.phase === 'host' && room.hostConnectionId === attachment.connectionId) {
      room.hostConnectionId = null;
      room.hostGraceUntil = now + room.hostGraceMs;
      this.tunnel.abortHost(attachment.connectionId);
      this.changed();
      this.sendHostAvailability();
    } else if (attachment.phase === 'guest') {
      const guest = room.guests.find((g) => g.guestId === attachment.guestId);
      if (!guest || guest.connectionId !== attachment.connectionId) return;
      guest.connectionId = null;
      guest.reconnectUntil = now + this.config.guestGraceMs;
      this.changed();
      // Its place is kept, but the others stop showing where it was at once: the roster says it is not connected.
      if (guest.status === 'admitted') this.sendRosters();
    }
  }

  /**
   * Take a guest out of the room: its previews stop, it is told why when `status` says, and its socket closes. The room
   * is stored without it first, so the guest is never told it is out of a room that a restart would bring it back to.
   */
  private removeGuest(guest: GuestRecord, status: DistributiveOmit<GuestStatus, 'type'> | null, reason: string): void {
    const room = this.room!;
    room.guests = room.guests.filter((g) => g !== guest);
    this.changed();
    this.presenceBudget.delete(guest.guestId);
    this.spotlightBudget.delete(guest.guestId);
    this.cursorBudget.delete(guest.guestId);
    this.cursorCleared.delete(guest.guestId);
    this.tunnel.abortGuest(guest.guestId);
    const ws = guest.connectionId ? this.socket(guest.connectionId) : null;
    if (!ws) return;
    if (status) this.send(ws, 'relay-to-guest', { type: 'guest:status', ...status } as GuestStatus);
    this.retire(ws, LIVE_CLOSE_CODES.REMOVED, reason);
  }

  /** End the session: everyone is told and disconnected, previews fail, and nothing of the room is kept, in storage either. */
  private teardown(ending: Ending): void {
    const { code, reason, status } = ENDINGS[ending];
    this.room = null;
    // Cleared before anyone is told: the runtime holds back what is sent after it until it is done, so a restart never
    // brings back a room its peers were told had ended. Retiring the sockets below leaves no alarm behind: once the
    // last of them is retired there is nothing left to set one for.
    this.alarmAt = null;
    this.alarmWrite = Promise.all([this.ctx.storage.deleteAlarm(), this.ctx.storage.deleteAll()]).then(() => {});
    this.alarmWrite.catch((error: unknown) => console.error('Could not clear the room’s storage', error));
    this.tunnel.abortAll();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.live(ws);
      if (!attachment) continue;
      if (attachment.phase === 'guest') this.send(ws, 'relay-to-guest', { type: 'guest:status', ...status });
      this.retire(ws, code, reason);
    }
  }

  /** A new grant for an admitted guest whose role or end of access changed: old cookies stop working, a new ticket replaces them. */
  private regrant(guest: AdmittedGuest, now: number): void {
    guest.grantVersion++;
    this.issueTicket(guest, now);
  }

  private issueTicket(guest: AdmittedGuest, now: number): void {
    guest.ticket = randomToken(32);
    guest.ticketUntil = Math.min(now + PREVIEW_TICKET_TTL_MS, accessEndsAt(guest, this.room!));
  }

  /**
   * Record a change: the room is written to storage, so it is there however the object next wakes. The write is
   * synchronous and goes out with the frames that follow it: the runtime holds those back until it is stored.
   */
  private changed(): void {
    if (this.room) this.ctx.storage.kv.put(ROOM_KEY, this.room);
  }

  // ---------------------------------------------------------------------------
  // Sockets and sending

  /** A socket's attachment while it still takes part in the room; null once it is retired. */
  private live(ws: WebSocket): LiveAttachment | null {
    const attachment = readAttachment(ws);
    return attachment && attachment.phase !== 'retired' ? (attachment as LiveAttachment) : null;
  }

  private setPhase(ws: WebSocket, attachment: SocketAttachment, patch: Partial<Omit<SocketAttachment, 'connectionId' | 'roomId'>>): void {
    // A socket's silence is counted from when it is established: it has not had the chance to ping before.
    const established = (patch.phase === 'host' || patch.phase === 'guest') && attachment.phase !== patch.phase;
    writeAttachment(ws, { ...attachment, ...patch, ...(established ? { since: Date.now() } : {}) });
  }

  // ---------------------------------------------------------------------------
  // Keepalive

  /** The host's and guests' sockets, each with its attachment: the ones watched for silence. */
  private established(): Array<{ ws: WebSocket; attachment: SocketAttachment }> {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const attachment = this.live(ws);
      return attachment && (attachment.phase === 'host' || attachment.phase === 'guest') ? [{ ws, attachment }] : [];
    });
  }

  /** When a socket last said anything: a frame, a ping the runtime answered, or being established. */
  /**
   * A socket sent a frame: kept in memory, and written to its attachment once every HEARD_CHECKPOINT_MS, so the room
   * still knows roughly when after it hibernates (a socket busy sending frames may have its pings queued behind them).
   */
  private heard(ws: WebSocket, attachment: SocketAttachment, now: number): void {
    this.heardAt.set(attachment.connectionId, now);
    if (
      (attachment.phase === 'host' || attachment.phase === 'guest') &&
      now - (attachment.heard ?? attachment.since ?? 0) >= HEARD_CHECKPOINT_MS
    )
      writeAttachment(ws, { ...attachment, heard: now });
  }

  private lastHeard(ws: WebSocket, attachment: SocketAttachment): number {
    return Math.max(
      attachment.since ?? 0,
      attachment.heard ?? 0,
      this.heardAt.get(attachment.connectionId) ?? 0,
      this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0
    );
  }

  /** When the socket that has been quiet longest is due to be taken for dead, or null when none is watched. */
  private nextSilence(): number | null {
    let next = Infinity;
    for (const { ws, attachment } of this.established())
      next = Math.min(next, this.lastHeard(ws, attachment) + this.config.keepaliveTimeoutMs);
    return Number.isFinite(next) ? next : null;
  }

  /**
   * Close every socket that has said nothing, not even a ping, for the keepalive timeout: the connection under it has
   * gone without a close (a NAT that dropped it, a peer that slept). Its place is released as if it had closed, with the
   * grace to come back, so the others stop showing it at once and a host or guest that is still there takes it back.
   */
  private retireSilent(now: number): void {
    if (!this.room) return;
    for (const { ws, attachment } of this.established())
      if (now - this.lastHeard(ws, attachment) >= this.config.keepaliveTimeoutMs)
        this.retire(ws, LIVE_CLOSE_CODES.UNRESPONSIVE, 'Nothing was heard from this connection in time.');
  }

  private socket(connectionId: string): WebSocket | null {
    for (const ws of this.ctx.getWebSockets(connectionId)) if (this.live(ws)) return ws;
    return null;
  }

  private hostSocket(): WebSocket | null {
    return this.room?.hostConnectionId ? this.socket(this.room.hostConnectionId) : null;
  }

  private admittedSocket(guestId: string): WebSocket | null {
    const guest = this.room?.guests.find((g) => g.guestId === guestId);
    return guest?.status === 'admitted' && guest.connectionId ? this.socket(guest.connectionId) : null;
  }

  /** The guests let in, by ID. */
  private admittedGuestIds(): string[] {
    return (this.room?.guests ?? []).flatMap((guest) => (guest.status === 'admitted' ? [guest.guestId] : []));
  }

  /** Whether the guest let in as `guestId` is sent the host's project documents now: not a viewer (#4324). */
  private readsProject(guestId: string): boolean {
    const guest = this.room?.guests.find((g) => g.guestId === guestId);
    return guest?.status === 'admitted' && readsProject(guest.role);
  }

  private admittedSockets(): WebSocket[] {
    return (this.room?.guests ?? []).flatMap((guest) => {
      const ws = guest.status === 'admitted' && guest.connectionId ? this.socket(guest.connectionId) : null;
      return ws ? [ws] : [];
    });
  }

  private handshaking(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => {
      const phase = readAttachment(ws)?.phase;
      return phase === 'creating' || phase === 'unclassified' || phase === 'challenged';
    });
  }

  /**
   * Close a socket for good: it is marked first, so nothing it sends afterwards is read and a wake-up never counts it,
   * and the place it held is released as if it had dropped. `reason` must be short ASCII: a close reason over 123 bytes
   * makes the close throw.
   */
  private retire(ws: WebSocket, code: LiveCloseCode, reason: string): void {
    const attachment = readAttachment(ws);
    if (attachment) this.heardAt.delete(attachment.connectionId);
    if (attachment && attachment.phase !== 'retired') {
      writeAttachment(ws, { ...attachment, phase: 'retired', nonce: undefined });
      this.release(attachment);
      this.scheduleAlarm();
    }
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  private send<D extends 'relay-to-host' | 'relay-to-guest'>(ws: WebSocket, direction: D, frame: FrameOf<D>): boolean {
    const encoded = encodeFrame(direction, frame);
    if (!encoded.ok) {
      console.error(`Could not send a ${frame.type} frame ${direction}: ${encoded.error.message}`);
      return false;
    }
    try {
      ws.send(encoded.frame);
      return true;
    } catch {
      return false;
    }
  }

  /** Read a frame arriving from `direction`'s sender, answering any problem. Null when there was one. */
  private read<D extends 'host-to-relay' | 'guest-to-relay'>(
    ws: WebSocket,
    direction: D,
    text: string,
    closeOnError: boolean
  ): FrameOf<D> | null {
    const parsed = parseFrame(direction, text);
    if (parsed.ok) return parsed.frame;
    const reply = direction === 'host-to-relay' ? 'relay-to-host' : 'relay-to-guest';
    if (parsed.error.code === 'TOO_LARGE') this.tooLarge(ws, reply, parsed.error.message);
    else this.refuse(ws, reply, frameErrorCode(parsed.error), frameErrorMessage(parsed.error), closeOnError);
    return null;
  }

  /** Refuse a frame with a protocol:error, and on a socket still in its handshake close it. */
  private refuse(
    ws: WebSocket,
    direction: 'relay-to-host' | 'relay-to-guest',
    code: ProtocolErrorCode,
    message: string,
    close: boolean
  ): void {
    this.send(ws, direction, { type: 'protocol:error', code, message });
    if (close) this.retire(ws, LIVE_CLOSE_CODES.POLICY, 'Protocol error.');
  }

  /** A frame over the limit is refused and its socket closed: the peer is not keeping to the protocol. */
  private tooLarge(ws: WebSocket, direction: 'relay-to-host' | 'relay-to-guest', message: string): void {
    this.send(ws, direction, { type: 'protocol:error', code: 'TOO_LARGE', message });
    this.retire(ws, LIVE_CLOSE_CODES.TOO_LARGE, 'Frame too large.');
  }

  private sendRoomReady(ws: WebSocket, now: number): void {
    const room = this.room!;
    this.send(ws, 'relay-to-host', {
      type: 'room:ready',
      version: LIVE_PROTOCOL_VERSION,
      roomId: room.roomId,
      startedAt: room.startedAt,
      expiresAt: room.expiresAt,
      locked: room.locked,
      hostGraceMs: room.hostGraceMs,
      now
    });
    this.send(ws, 'relay-to-host', { type: 'room:roster', participants: hostRoster(room) });
  }

  private sendRoomState(now: number): void {
    const room = this.room!;
    const frame = { type: 'room:state', startedAt: room.startedAt, expiresAt: room.expiresAt, locked: room.locked, now } as const;
    const host = this.hostSocket();
    if (host) this.send(host, 'relay-to-host', frame);
    for (const ws of this.admittedSockets()) this.send(ws, 'relay-to-guest', frame);
  }

  private sendRosters(): void {
    const room = this.room;
    if (!room) return;
    const host = this.hostSocket();
    if (host) this.send(host, 'relay-to-host', { type: 'room:roster', participants: hostRoster(room) });
    const participants = guestRoster(room);
    for (const ws of this.admittedSockets()) this.send(ws, 'relay-to-guest', { type: 'room:roster', participants });
  }

  /**
   * Tell guests whether the host is connected: one guest's socket when it has just joined or resumed, or every
   * guest's, waiting or admitted, when the host's socket has just dropped or a proven host has come back.
   */
  private sendHostAvailability(to?: WebSocket): void {
    const room = this.room;
    if (!room) return;
    const frame = { type: 'host:availability', connected: room.hostConnectionId !== null } as const;
    const targets = to
      ? [to]
      : room.guests.flatMap((guest) => {
          const ws = guest.connectionId ? this.socket(guest.connectionId) : null;
          return ws ? [ws] : [];
        });
    for (const ws of targets) this.send(ws, 'relay-to-guest', frame);
  }

  /**
   * Tell a guest just let in, or back, where the host is, so it can follow the host before the host next moves. The
   * selection is not kept, so it is sent as none; the host's next presence brings it.
   */
  private sendHostPage(guest: AdmittedGuest): void {
    const page = this.room?.hostPage;
    const ws = guest.connectionId ? this.socket(guest.connectionId) : null;
    if (!page || !ws) return;
    this.send(ws, 'relay-to-guest', { type: 'presence:changed', participant: { kind: 'host' }, presence: { ...page, selection: null } });
  }

  /** Tell an admitted guest its grant as it stands, with its ticket for the preview while one is unused. */
  private sendAdmitted(guest: AdmittedGuest, now: number): void {
    const room = this.room!;
    const ws = guest.connectionId ? this.socket(guest.connectionId) : null;
    if (!ws) return;
    const frame: ToGuest = {
      type: 'guest:status',
      status: 'admitted',
      guestId: guest.guestId,
      role: guest.role,
      guestExpiresAt: guest.guestExpiresAt,
      sessionExpiresAt: room.expiresAt,
      projectName: room.projectName,
      ...(guest.ticket ? { previewTicket: guest.ticket } : {}),
      now
    };
    this.send(ws, 'relay-to-guest', frame);
  }
}

/**
 * The marks on the room's own answer to a preview request: the page a browser opening it is shown (relay/src/pages.ts),
 * and, for access it no longer honours, that it is a refusal the viewer's frame reports as one. The Worker strips both.
 */
function pageHeaders(kind: RefusalKind, refused = false): Record<string, string> {
  return { [INTERNAL_HEADERS.page]: kind, ...(refused ? { [INTERNAL_HEADERS.refused]: '1' } : {}) };
}
