import { z } from 'zod';
import {
  DISPLAY_NAME_MAX,
  GUEST_FRAME_HEADROOM_BYTES,
  GUEST_ID_RE,
  GUEST_ROLES,
  LIVE_PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  MAX_GUESTS,
  MAX_HOST_GRACE_MS,
  MAX_MESSAGE_LENGTH,
  MAX_CURSOR_CHAT_CHARS,
  MAX_ID_LENGTH,
  MAX_PREVIEW_HEADERS,
  MAX_PREVIEW_RESPONSE_BYTES,
  MAX_SELECTION_DEPTH,
  MAX_VIEWPORT_WIDTH,
  MIN_VIEWPORT_WIDTH,
  PREVIEW_CHUNK_BYTES,
  PREVIEW_RESPONSE_WINDOW,
  PROJECT_NAME_MAX,
  REQUEST_ID_RE,
  ROOM_ID_RE
} from './limits';
import { normalizeDisplayName } from './names';
import { cleanChatText } from './chat';
import { fromBase64Url, isHostPublicKey, NONCE_BYTES, NONCE_RE, SIGNATURE_BYTES, SIGNATURE_RE } from './crypto';
import { SESSION_DURATION_IDS } from './expiry';
import { LIVE_METHODS } from './roles';
import {
  isPreviewHeaderName,
  isPreviewHeaderValue,
  isPreviewLocation,
  isPreviewTarget,
  PREVIEW_ABORT_CODES,
  PREVIEW_METHODS
} from './preview';

/**
 * Every frame of a live session, as JSON text over WebSocket, in four directions: host to relay, relay to host, guest
 * to relay and relay to guest. Each direction has its own union, so a frame that is valid one way (a host's command,
 * a relay's forwarded request carrying a guest ID) is refused when it arrives another way. Every object is strict:
 * a field the contract does not name is an error, never dropped. On an established socket the room is implicit, and
 * who sent a frame is what the relay knows of the socket, never what the frame claims.
 *
 * Times are integer milliseconds since the epoch on the relay's clock, which owns every deadline; `now` on the
 * frames that carry deadlines lets the other side show them without trusting its own clock.
 *
 * This module imports nothing of the app at all, not even its types, so the relay builds it on its own.
 */

// ---------------------------------------------------------------------------
// Fields

export { normalizeDisplayName };

/** A name exactly as `normalizeDisplayName` gives it: the sender normalizes, the reader refuses anything else. */
const label = (max: number) =>
  z
    .string()
    .refine((s) => normalizeDisplayName(s, max) === s, { message: `Must be 1 to ${max} characters, trimmed, with no control characters.` });
const id = (re: RegExp) => z.string().regex(re);
/** Canonical unpadded base64url of exactly `bytes` bytes. */
const b64 = (re: RegExp, bytes: number) =>
  z
    .string()
    .regex(re)
    .refine((s) => fromBase64Url(s)?.length === bytes, { message: `Must be ${bytes} bytes as unpadded base64url.` });

const roomId = id(ROOM_ID_RE);
const guestId = id(GUEST_ID_RE);
const requestId = id(REQUEST_ID_RE);
const time = z.number().int().nonnegative();
const version = z.literal(LIVE_PROTOCOL_VERSION);
const role = z.enum(GUEST_ROLES);
const message = z.string().max(MAX_MESSAGE_LENGTH);
const publicKey = z.string().refine(isHostPublicKey, { message: 'Must be a usable Ed25519 public key, 32 bytes as unpadded base64url.' });
const signature = b64(SIGNATURE_RE, SIGNATURE_BYTES);
const nonce = b64(NONCE_RE, NONCE_BYTES);
const displayName = label(DISPLAY_NAME_MAX);
const projectName = label(PROJECT_NAME_MAX);

const msg = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) => z.object({ type: z.literal(type), ...shape }).strict();

// ---------------------------------------------------------------------------
// Room, host identity and admission

/** What happened to a guest's place in the room, as the guest is told it. */
export const GUEST_STATUSES = ['pending', 'admitted', 'declined', 'kicked', 'expired', 'locked', 'ended'] as const;
export type GuestStatus = (typeof GUEST_STATUSES)[number];

/**
 * A host opens a room on the relay's host socket. The relay picks the room ID and the start time, and the session
 * ends `duration` after it starts (capped at 24 hours), on the relay's clock.
 */
const roomCreate = msg('room:create', { version, publicKey, duration: z.enum(SESSION_DURATION_IDS), projectName });
/**
 * The relay's answer once a room is opened or a host has proved itself again: the room as it stands, and how long the
 * relay keeps it for the host after the host's connection drops (`hostGraceMs`), which is how long the host tries to
 * take it back.
 */
const roomReady = msg('room:ready', {
  version,
  roomId,
  startedAt: time,
  expiresAt: time,
  locked: z.boolean(),
  hostGraceMs: z.number().int().min(1).max(MAX_HOST_GRACE_MS),
  now: time
});
/** A host that lost its socket asks for its room back on the room's socket. */
const hostReconnect = msg('host:reconnect', { version, roomId });
/** The relay's single-use nonce for the host to sign (crypto.ts has the exact bytes). */
const hostChallenge = msg('host:challenge', { roomId, nonce });
const hostProof = msg('host:proof', { roomId, nonce, signature });

/**
 * The relay's proof that a socket is the guest it gave this token to, while it waits or after it is admitted, so a
 * guest whose connection drops takes its own place back (and nobody else's). Never shown to anyone but that guest.
 */
const resumeToken = z.string().regex(/^[A-Za-z0-9_-]{22,128}$/);
/** A guest asks to join, or with its resume token rejoins as the guest it was. */
const guestJoin = msg('guest:join', { version, displayName, resumeToken: resumeToken.optional() });
/**
 * A guest gives its place up for good: waiting or admitted, it leaves the room at once, rather than having its place
 * kept for it through the relay's reconnect grace as when a connection drops.
 */
const guestLeave = msg('guest:leave', {});
const guestAdmit = msg('guest:admit', { guestId, role, guestExpiresAt: time.nullable() });
const guestDecline = msg('guest:decline', { guestId });
const guestKick = msg('guest:kick', { guestId });
const guestSetRole = msg('guest:set-role', { guestId, role });
/** Null takes the guest's own deadline away: it stays until the session ends. */
const guestSetExpiry = msg('guest:set-expiry', { guestId, guestExpiresAt: time.nullable() });
const roomSetExpiry = msg('room:set-expiry', { expiresAt: time });
/** A locked room turns away new join requests; everyone already in stays. */
const roomSetLocked = msg('room:set-locked', { locked: z.boolean() });
/** The host ends the session, also when it closes or switches the project. */
const roomEnd = msg('room:end', {});
const roomState = msg('room:state', { startedAt: time, expiresAt: time, locked: z.boolean(), now: time });
/**
 * Whether the room's host is connected, as guests are told it: on joining or resuming, and whenever the host's socket
 * drops (the room then waits out the host's reconnect grace) or a proven host takes the room back. Guests waiting to
 * be let in are told too, so a waiting room can say the host is reconnecting; it says nothing else about the room.
 */
const hostAvailability = msg('host:availability', { connected: z.boolean() });

/**
 * A short-lived, single-use ticket an admitted guest redeems at the room's admission path for its preview cookie, so
 * no credential ever travels in a link or a preview address.
 */
const previewTicket = z.string().regex(/^[A-Za-z0-9_-]{16,256}$/);
const guestStatus = z.discriminatedUnion('status', [
  msg('guest:status', { status: z.literal('pending'), guestId, resumeToken }),
  msg('guest:status', {
    status: z.literal('admitted'),
    guestId,
    role,
    guestExpiresAt: time.nullable(),
    sessionExpiresAt: time,
    projectName,
    previewTicket: previewTicket.optional(),
    now: time
  }),
  msg('guest:status', { status: z.literal('declined') }),
  msg('guest:status', { status: z.literal('kicked') }),
  msg('guest:status', { status: z.literal('expired'), scope: z.enum(['guest', 'session']) }),
  msg('guest:status', { status: z.literal('locked') }),
  msg('guest:status', { status: z.literal('ended') })
]);

/**
 * `colorSlot` is the guest's own place in the room's palette, given by the relay when it is let in and kept while it
 * holds its place, so everyone in the session shows a guest in the same color and no two guests in it share one.
 * `connected` says whether its socket is up now: one whose connection dropped keeps its place for a while, but is
 * shown nowhere on the canvas until it is back.
 */
const admittedParticipant = z
  .object({
    guestId,
    displayName,
    status: z.literal('admitted'),
    role,
    guestExpiresAt: time.nullable(),
    colorSlot: z
      .number()
      .int()
      .min(0)
      .max(MAX_GUESTS - 1),
    connected: z.boolean()
  })
  .strict();
const participant = z.discriminatedUnion('status', [
  z.object({ guestId, displayName, status: z.literal('pending') }).strict(),
  admittedParticipant
]);
/** Everyone in the room, as the host sees it: those waiting too (its join requests). */
const hostRoster = msg('room:roster', { participants: z.array(participant).max(MAX_GUESTS) });
/** The room as guests see it: the admitted only. Nobody waiting is ever shown to a guest. */
const guestRoster = msg('room:roster', { participants: z.array(admittedParticipant).max(MAX_GUESTS) });

export const PROTOCOL_ERROR_CODES = [
  'INVALID_FRAME',
  'TOO_LARGE',
  'UNSUPPORTED_VERSION',
  'WRONG_STATE',
  'AUTH_FAILED',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'RATE_LIMITED',
  'FORBIDDEN',
  'INTERNAL'
] as const;
export type ProtocolErrorCode = (typeof PROTOCOL_ERROR_CODES)[number];
/** The relay refusing a frame or a step. An RPC's own failure is its rpc:response instead. */
const protocolError = msg('protocol:error', { code: z.enum(PROTOCOL_ERROR_CODES), message, requestId: requestId.optional() });

// ---------------------------------------------------------------------------
// Preview tunnel

const headers = (direction: 'request' | 'response') =>
  z
    .array(
      z.tuple([
        z.string().refine((n) => isPreviewHeaderName(n, direction), { message: `Not a ${direction} header the preview passes on.` }),
        z.string().refine(isPreviewHeaderValue, { message: 'Not a valid header value.' })
      ])
    )
    .max(MAX_PREVIEW_HEADERS);

/**
 * A guest's browser asking for a preview address; `target` is the path (and query) on the room's preview origin.
 * `credit` is what the host may spend on the body before the relay gives more (PREVIEW_RESPONSE_WINDOW).
 */
const previewCreditBytes = z.number().int().min(0).max(PREVIEW_RESPONSE_WINDOW);
const previewRequest = msg('preview:request', {
  requestId,
  guestId,
  method: z.enum(PREVIEW_METHODS),
  target: z.string().refine(isPreviewTarget, { message: 'Not a path within the preview.' }),
  headers: headers('request'),
  credit: previewCreditBytes
});
/** More credit for a response's body, given back as the guest reads what the host sent. */
const previewCredit = msg('preview:credit', { requestId, bytes: previewCreditBytes.min(1) });
const previewResponseHead = msg('preview:response-head', {
  requestId,
  status: z.number().int().min(200).max(599),
  // A redirect names a place in the preview, which is the site at the root of the room's own preview origin.
  headers: headers('response').refine((list) => list.every(([name, value]) => name !== 'location' || isPreviewLocation(value)), {
    message: 'A redirect must stay within the preview.'
  })
});
/** Chunks are numbered from zero with no gaps; each holds 1 to 256 KiB of the body. */
const previewResponseChunk = msg('preview:response-chunk', {
  requestId,
  seq: z.number().int().nonnegative(),
  data: z.string().refine(
    (s) => {
      const n = s.length <= Math.ceil((PREVIEW_CHUNK_BYTES * 4) / 3) ? fromBase64Url(s)?.length : undefined;
      return n !== undefined && n >= 1 && n <= PREVIEW_CHUNK_BYTES;
    },
    { message: `Must be 1 to ${PREVIEW_CHUNK_BYTES} bytes as unpadded base64url.` }
  )
});
const previewResponseEnd = msg('preview:response-end', { requestId, totalBytes: z.number().int().min(0).max(MAX_PREVIEW_RESPONSE_BYTES) });
/** Either end stops a response, before its head or midway. */
const previewAbort = msg('preview:abort', { requestId, code: z.enum(PREVIEW_ABORT_CODES) });
/**
 * The project changed or the preview restarted: guests reload what they show. `revision` is the project revision a
 * page loaded from now on shows, when the host knows it, so a guest's editor can tell a page that is behind the
 * project it holds from one that is not (#766).
 */
const previewReload = msg('preview:reload', { revision: time.optional() });

// ---------------------------------------------------------------------------
// Remote BuilderApi calls

/**
 * A `BuilderApi` method by its dotted name (`project.apply`). A guest's frame may name any such method, so the relay
 * can refuse one no guest may call with a reason, answering the request it came with; only the methods a guest may
 * call (roles.ts) are ever passed on to the host or answered by it.
 */
const method = z.string().regex(/^[a-z][A-Za-z]{0,31}\.[a-z][A-Za-z]{0,63}$/);
const liveMethod = z.enum(LIVE_METHODS);
/** Arguments travel as given; the host checks them against the method before anything runs. */
const args = z.array(z.unknown()).max(8);

/**
 * The engine's own refusals (every ToolErrorCode, which capabilities.ts checks), and what a live session adds: no
 * permission, access ended, read-only, too large, and so on.
 */
export const RPC_ERROR_CODES = [
  'INVALID_ARGUMENT',
  'STALE_REVISION',
  'SCOPE_MISMATCH',
  'PATH_DENIED',
  'VALIDATION_FAILED',
  'CONFLICT',
  'CANCELLED',
  'BUSY',
  'PERMISSION_DENIED',
  'EXPIRED',
  'READ_ONLY',
  'TOO_LARGE',
  'UNAVAILABLE',
  'INTERNAL'
] as const;
export type RpcErrorCode = (typeof RPC_ERROR_CODES)[number];

const rpcError = z
  .object({ code: z.enum(RPC_ERROR_CODES), message, recoverable: z.boolean(), operationIndex: z.number().int().nonnegative().optional() })
  .strict();
export type RpcError = z.infer<typeof rpcError>;

/** The host answers only the methods it was passed; the relay may also refuse any method a guest named. */
const rpcResponse = <E extends z.ZodRawShape, N extends typeof method | typeof liveMethod>(extra: E, named: N) =>
  z.discriminatedUnion('ok', [
    msg('rpc:response', { ...extra, requestId, method: liveMethod, ok: z.literal(true), result: z.unknown() }),
    msg('rpc:response', { ...extra, requestId, method: named, ok: z.literal(false), error: rpcError })
  ]);

/**
 * The host's editor events guests follow. Payloads are the host's own, made safe to share before they are sent.
 * `ai:access` (whether the host lets a collaborator use its AI, and how many requests are left) and `ai:turn` (that
 * collaborator's own AI request as it runs) go only to the one guest they are about, never to everyone (shared/live/ai.ts).
 * `notes:changed` says the project's pinned notes changed (#770), to everyone. `history:undone` tells one guest the host
 * undid a History step of theirs (#2192), and `history:state` what that guest's own Undo and Redo would take now (#4648).
 * `lock:changed` tells one collaborator its claim on the element it selected changed (#4647, element-locks.ts).
 */
export const LIVE_EVENTS = [
  'project:changed',
  'runtime:status',
  'ai:access',
  'ai:turn',
  'notes:changed',
  'history:undone',
  'history:state',
  'lock:changed'
] as const;
/** The events the host sends one guest alone: a frame of one with no guest named is never sent, nor passed on. */
export const PRIVATE_LIVE_EVENTS: readonly LiveEvent[] = ['ai:access', 'ai:turn', 'history:undone', 'history:state', 'lock:changed'];
export type LiveEvent = (typeof LIVE_EVENTS)[number];

/** The longest step name a `history:undone` event carries. */
export const LIVE_UNDONE_LABEL_MAX = 200;
/** The `history:undone` payload: the step the host undid, named as the host's History names it. */
export interface LiveHistoryUndone {
  label: string;
}
/** A `history:undone` payload as the guest reads it, or null when it is not one. */
export function readHistoryUndone(payload: unknown): LiveHistoryUndone | null {
  const label = (payload as { label?: unknown } | null)?.label;
  return typeof label === 'string' && label.trim() ? { label: label.trim().slice(0, LIVE_UNDONE_LABEL_MAX) } : null;
}
/**
 * A step of a guest's own that its Undo or Redo would take (#4648): the ID it is asked for by (`project.undo` and
 * `project.redo`) and its name, as the guest named the edit.
 */
export interface LiveHistoryOffer {
  entryId: string;
  label: string;
  /** Why the guest can't take it itself now, when it can't: the host has narrowed its access since it made that edit. */
  blocked?: string;
}
/**
 * The `history:state` payload: what one guest's Undo and Redo would take now, each null when there is nothing of its
 * own to take. Only that guest's own steps are ever named in it, never the host's or another guest's.
 */
export interface LiveHistoryState {
  undo: LiveHistoryOffer | null;
  redo: LiveHistoryOffer | null;
}
/** Nothing of a guest's own to undo or redo. */
export const NO_LIVE_HISTORY: LiveHistoryState = Object.freeze({ undo: null, redo: null });
/** Text the host sent to show, as a name is shown (normalizeDisplayName): cut to `max`, or null when nothing safe is left. */
const shownText = (raw: string, max: number) => normalizeDisplayName([...raw.trim()].slice(0, max).join(''), max);
const readOffer = (value: unknown): LiveHistoryOffer | null | undefined => {
  if (value === null) return null;
  const { entryId, label, blocked } = (value ?? {}) as { entryId?: unknown; label?: unknown; blocked?: unknown };
  if (typeof entryId !== 'string' || !/^\S+$/u.test(entryId) || entryId.length > MAX_ID_LENGTH || typeof label !== 'string')
    return undefined;
  if (blocked !== undefined && typeof blocked !== 'string') return undefined;
  const offer: LiveHistoryOffer = { entryId, label: shownText(label, LIVE_UNDONE_LABEL_MAX) ?? 'Edit' };
  // Held back by the host, though its reason can't be shown: still held back.
  if (blocked !== undefined) offer.blocked = shownText(blocked, MAX_MESSAGE_LENGTH) ?? 'Only the host can take this step now.';
  return offer;
};
/** A `history:state` payload as the guest reads it, or null when it is not one. */
export function readHistoryState(payload: unknown): LiveHistoryState | null {
  if (!payload || typeof payload !== 'object') return null;
  const { undo, redo } = payload as { undo?: unknown; redo?: unknown };
  const [u, r] = [readOffer(undo), readOffer(redo)];
  return u === undefined || r === undefined ? null : { undo: u, redo: r };
}
const rpcEvent = <E extends z.ZodRawShape>(extra: E) => msg('rpc:event', { ...extra, event: z.enum(LIVE_EVENTS), payload: z.unknown() });

// ---------------------------------------------------------------------------
// Presence

const shortId = z.string().min(1).max(MAX_ID_LENGTH);
/** The editor's ElementRef, as presence and notes carry it (capabilities.ts checks the two stay the same). */
const OWNER_KINDS = ['page', 'shell', 'component', 'template', 'archive'] as const;
export const ELEMENT_REF_SCHEMA = z
  .object({
    owner: z.object({ kind: z.enum(OWNER_KINDS), id: shortId }).strict(),
    instancePath: z.array(shortId).max(MAX_SELECTION_DEPTH),
    nodeId: shortId,
    partId: shortId.optional(),
    itemPath: z.array(shortId).max(MAX_SELECTION_DEPTH).optional(),
    slot: shortId.optional()
  })
  .strict();
const elementRef = ELEMENT_REF_SCHEMA;
/** The editor's ElementRef as the live contract reads it, for checks outside this module (capabilities.ts). */
export const ELEMENT_REF = elementRef;
/**
 * Where a page is in the preview: the path and query on the room's preview origin, as a URL serializes them. Printable
 * ASCII, less what a URL serializer would percent-encode in a path or query, so it compares equal to the address the
 * guest's browser reports for the same page.
 */
export const PREVIEW_PATH_SCHEMA = z
  .string()
  .refine((path) => /^[\x21-\x7e]+$/.test(path) && !/["<>`{}]/.test(path) && isPreviewTarget(path), {
    message: 'Not a path within the preview, in its URL-encoded form.'
  });
const previewPath = PREVIEW_PATH_SCHEMA;
/**
 * What a participant is looking at, replacing whatever it showed before. Null clears a page or a selection.
 * `previewPath` is where that page is in the preview (the path and query on the room's preview origin, as a URL
 * serializes them: ASCII, with anything else percent-encoded), so a guest following the host can show the same page
 * and tell when it already is; null when the participant is on nothing the preview serves. A guest in the browser
 * cannot read its own preview's address, and sends null.
 */
const presence = z
  .object({
    pageId: shortId.nullable(),
    viewportWidth: z.number().int().min(MIN_VIEWPORT_WIDTH).max(MAX_VIEWPORT_WIDTH),
    selection: elementRef.nullable(),
    previewPath: previewPath.nullable()
  })
  .strict();
const presenceUpdate = msg('presence:update', { presence });
const presenceChanged = msg('presence:changed', {
  participant: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('host') }).strict(),
    z.object({ kind: z.literal('guest'), guestId }).strict()
  ]),
  presence
});

// ---------------------------------------------------------------------------
// Spotlight

/** A share of the page's whole width or height, from its left or top edge. */
const fraction = z.number().min(0).max(1);
/**
 * Where a guest pointed on the page its preview shows (#768), for the host's canvas to flash a ring there: the page's
 * address, the element pointed at when the page names one (null otherwise), and the point itself as shares of the
 * page's whole width and height, so the ring lands near it whatever width the host shows the page at.
 */
const spotlight = z.object({ previewPath, target: elementRef.nullable(), x: fraction, y: fraction }).strict();
/** A guest points at something: passed on to the host alone, and never kept. */
const spotlightPoint = msg('spotlight:point', { spotlight });
/** The relay names the guest that pointed; the host never takes a guest's word for it. */
const spotlightPointed = msg('spotlight:pointed', { guestId, spotlight });

/**
 * A collaborator's edit has just been made on the host (#768), and what it changed when that is one element (null for
 * an edit of several, or of the page): the host tells the other collaborators, so they see who is editing what. Sent
 * only once the host has saved it, and never kept.
 */
const activityEdit = msg('activity:edit', { guestId, target: elementRef.nullable() });
const activityEdited = msg('activity:edited', { guestId, target: elementRef.nullable() });

// ---------------------------------------------------------------------------
// Cursors

/** A share of a width or height that JSON can carry: finite, from 0 to 1. */
const share = z.number().finite().min(0).max(1);
const point = z.object({ x: share, y: share }).strict();
/**
 * Where a participant's pointer is on the page its canvas shows (#4645): the page's address, the point as shares of the
 * page's whole width and height, and, when the pointer is on an element the editor names, that element with the point
 * as shares of the element's own box. Each reader places it on its own canvas: within the element where it shows, so
 * it lands on the same spot of it at any width, and at the page's point where it does not.
 *
 * `chat` is the remark typed beside the pointer (#4646), as it is typed (`typing`) or once sent with Enter: never kept,
 * and gone with the pointer, or with the next cursor sent without one.
 *
 * Every field is bounded (an ElementRef's IDs and depth, a remark's length), so the largest cursor is a few KiB: a longer
 * one is refused as any malformed frame is, and the socket it came on stays open.
 */
export const CURSOR_SCHEMA = z
  .object({
    previewPath,
    page: point,
    target: z.object({ ref: elementRef, x: share, y: share }).strict().nullable(),
    chat: z
      .object({
        text: z
          .string()
          .max(MAX_CURSOR_CHAT_CHARS)
          .refine((t) => cleanChatText(t) === t, 'A remark carries no control characters.'),
        typing: z.boolean(),
        // Which of its sender's remarks this is: a remark sent with the same words as the last is still another.
        id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
      })
      .strict()
      .optional()
  })
  .strict();
const cursor = CURSOR_SCHEMA;
/**
 * A participant's pointer moved on its canvas, or (null) left it, or its canvas went to another page. Sent at most every
 * CURSOR_INTERVAL_MS (limits.ts), and never kept: a reader shows it for CURSOR_IDLE_MS unless another comes.
 */
const cursorUpdate = msg('cursor:update', { cursor: cursor.nullable() });
/** The relay names whose pointer it is; nobody takes the sender's word for it. */
const cursorChanged = msg('cursor:changed', {
  participant: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('host') }).strict(),
    z.object({ kind: z.literal('guest'), guestId }).strict()
  ]),
  cursor: cursor.nullable()
});

// ---------------------------------------------------------------------------
// The four directions

const HOST_TO_RELAY = z.discriminatedUnion('type', [
  roomCreate,
  hostReconnect,
  hostProof,
  guestAdmit,
  guestDecline,
  guestKick,
  guestSetRole,
  guestSetExpiry,
  roomSetExpiry,
  roomSetLocked,
  roomEnd,
  previewResponseHead,
  previewResponseChunk,
  previewResponseEnd,
  previewAbort,
  previewReload,
  // The host answers the guest that asked, and sends events to one guest or, with no guest ID, to all admitted.
  rpcResponse({ guestId }, liveMethod),
  rpcEvent({ guestId: guestId.optional() }),
  presenceUpdate,
  activityEdit,
  cursorUpdate
]);

const RELAY_TO_HOST = z.discriminatedUnion('type', [
  roomReady,
  hostChallenge,
  roomState,
  hostRoster,
  previewRequest,
  previewCredit,
  previewAbort,
  // The relay names the guest a request came from; the host never takes a guest's word for it.
  msg('rpc:request', { guestId, requestId, method: liveMethod, args }),
  presenceChanged,
  spotlightPointed,
  cursorChanged,
  protocolError
]);

const GUEST_TO_RELAY = z.discriminatedUnion('type', [
  guestJoin,
  guestLeave,
  msg('rpc:request', { requestId, method, args }),
  presenceUpdate,
  spotlightPoint,
  cursorUpdate
]);

const RELAY_TO_GUEST = z.discriminatedUnion('type', [
  guestStatus,
  roomState,
  hostAvailability,
  guestRoster,
  previewReload,
  rpcResponse({}, method),
  rpcEvent({}),
  presenceChanged,
  activityEdited,
  cursorChanged,
  protocolError
]);

export const FRAME_SCHEMAS = {
  'host-to-relay': HOST_TO_RELAY,
  'relay-to-host': RELAY_TO_HOST,
  'guest-to-relay': GUEST_TO_RELAY,
  'relay-to-guest': RELAY_TO_GUEST
} as const;
export type Direction = keyof typeof FRAME_SCHEMAS;
export type HostToRelay = z.infer<typeof HOST_TO_RELAY>;
export type RelayToHost = z.infer<typeof RELAY_TO_HOST>;
export type GuestToRelay = z.infer<typeof GUEST_TO_RELAY>;
export type RelayToGuest = z.infer<typeof RELAY_TO_GUEST>;
export type FrameOf<D extends Direction> = z.infer<(typeof FRAME_SCHEMAS)[D]>;
/** One frame type of a direction, such as `Frame<'relay-to-host', 'rpc:request'>`. */
export type Frame<D extends Direction, T extends FrameOf<D>['type']> = Extract<FrameOf<D>, { type: T }>;
export type Presence = z.infer<typeof presence>;
export type Spotlight = z.infer<typeof spotlight>;
export type Cursor = z.infer<typeof cursor>;
export type CursorChat = NonNullable<Cursor['chat']>;
export type ElementTarget = z.infer<typeof elementRef>;
export type Participant = z.infer<typeof participant>;

/** The `type` values a union's options carry; an option that is itself a union (guest:status, rpc:response) has one. */
function typesOf(schema: { options: readonly unknown[] }): ReadonlySet<string> {
  return new Set(
    schema.options
      .map((option) => ((option as { options?: readonly unknown[] }).options?.[0] ?? option) as { shape: { type: { value: string } } })
      .map((o) => o.shape.type.value)
  );
}
/** The frame types each direction carries. */
export const FRAME_TYPES: Readonly<Record<Direction, ReadonlySet<string>>> = {
  'host-to-relay': typesOf(HOST_TO_RELAY),
  'relay-to-host': typesOf(RELAY_TO_HOST),
  'guest-to-relay': typesOf(GUEST_TO_RELAY),
  'relay-to-guest': typesOf(RELAY_TO_GUEST)
};

// ---------------------------------------------------------------------------
// Reading and writing frames

export type FrameErrorCode = 'NOT_TEXT' | 'TOO_LARGE' | 'INVALID_JSON' | 'UNKNOWN_TYPE' | 'INVALID';
export interface FrameError {
  code: FrameErrorCode;
  message: string;
  /** Where in the frame the first problem is, as a dotted path (`presence.selection.nodeId`). */
  path?: string;
}
export type FrameResult<T> = { ok: true; frame: T } | { ok: false; error: FrameError };

/** UTF-8 length of a string, counted without encoding it. A lone surrogate counts as the three bytes it is sent as. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

const fail = (code: FrameErrorCode, message: string, path?: string): { ok: false; error: FrameError } => ({
  ok: false,
  error: path ? { code, message, path } : { code, message }
});

/**
 * Read one frame arriving in `direction`. The size is checked before anything is parsed; then the JSON, the frame's
 * type against what this direction carries, and its every field. Nothing here throws.
 */
/**
 * The most a frame sent in `direction` may hold, in UTF-8 bytes. A guest's frames leave room for the guest ID the
 * relay adds when it passes them on, so what reaches the host is never over the limit.
 */
export function frameLimit(direction: Direction): number {
  return direction === 'guest-to-relay' ? MAX_FRAME_BYTES - GUEST_FRAME_HEADROOM_BYTES : MAX_FRAME_BYTES;
}

export function parseFrame<D extends Direction>(direction: D, input: unknown): FrameResult<FrameOf<D>> {
  if (typeof input !== 'string') return fail('NOT_TEXT', 'Frames are JSON text.');
  const limit = frameLimit(direction);
  // Every UTF-16 unit is at least one byte, so a string longer than the limit is too large without counting.
  if (input.length > limit || utf8Length(input) > limit) return fail('TOO_LARGE', `Frames are at most ${limit} bytes.`);
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return fail('INVALID_JSON', 'The frame is not JSON.');
  }
  return checkFrame(direction, value);
}

/** A frame's type and every field, for `direction`: what checkFrame checks apart from size. */
function validateFrame<D extends Direction>(direction: D, value: unknown): FrameResult<FrameOf<D>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('INVALID', 'A frame is a JSON object.');
  const type = (value as { type?: unknown }).type;
  if (typeof type !== 'string' || !FRAME_TYPES[direction].has(type))
    return fail(
      'UNKNOWN_TYPE',
      `${typeof type === 'string' ? `"${type.slice(0, 40)}"` : 'A frame with no type'} is not a frame sent ${direction.replace(/-/g, ' ')}.`,
      'type'
    );
  const parsed = FRAME_SCHEMAS[direction].safeParse(value);
  if (parsed.success) {
    const frame = parsed.data as FrameOf<D>;
    // An event about one guest alone (its AI access, its own AI request) never goes to everyone.
    if (
      direction === 'host-to-relay' &&
      frame.type === 'rpc:event' &&
      (frame as { guestId?: string }).guestId === undefined &&
      PRIVATE_LIVE_EVENTS.includes((frame as { event: LiveEvent }).event)
    )
      return fail('INVALID', 'guestId: This event goes to one guest: name it.', 'guestId');
    return { ok: true, frame };
  }
  const issue = parsed.error.issues[0];
  const path = issue.path.map(String).join('.');
  return fail('INVALID', `${path || 'frame'}: ${issue.message}`.slice(0, MAX_MESSAGE_LENGTH), path || undefined);
}

/** A checked frame as JSON text, or why it cannot be: JSON cannot hold it, or it is too large as written. */
function writeFrame(direction: Direction, frame: unknown): FrameResult<string> {
  let text: string;
  try {
    text = JSON.stringify(frame);
  } catch {
    return fail('INVALID', 'The frame cannot be written as JSON.');
  }
  if (utf8Length(text) > frameLimit(direction)) return fail('TOO_LARGE', `Frames are at most ${frameLimit(direction)} bytes as written.`);
  return { ok: true, frame: text };
}

/**
 * Check a frame already read from JSON, as parseFrame does after parsing: its type and fields, then its size as it is
 * written again. The relay rewrites what it passes on, and JSON may write a value longer than it was sent (1e20 as
 * twenty-one digits), so a frame that would grow past the limit is refused here, not by the next reader.
 */
export function checkFrame<D extends Direction>(direction: D, value: unknown): FrameResult<FrameOf<D>> {
  const checked = validateFrame(direction, value);
  if (!checked.ok) return checked;
  const written = writeFrame(direction, checked.frame);
  return written.ok ? checked : written;
}

/**
 * A frame as the text to send in `direction`, read back exactly as its reader will read it, so nothing is sent that
 * would be refused: a result JSON cannot hold (undefined, a BigInt, a cycle) fails here, not at the other end.
 */
export function encodeFrame<D extends Direction>(direction: D, frame: FrameOf<D>): FrameResult<string> {
  const checked = validateFrame(direction, frame);
  if (!checked.ok) return checked;
  const written = writeFrame(direction, checked.frame);
  if (!written.ok) return written;
  // Read back as the reader will. The text is already as JSON writes it, so its size needs no second look.
  const read = validateFrame(direction, JSON.parse(written.frame));
  return read.ok ? written : read;
}
