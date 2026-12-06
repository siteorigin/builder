import { fromBase64Url } from '../../src/shared/live/crypto';
import { MAX_GUESTS, MAX_PREVIEW_REQUESTS_IN_FLIGHT, PREVIEW_RESPONSE_WINDOW } from '../../src/shared/live/limits';
import type { Frame } from '../../src/shared/live/messages';
import {
  base64UrlByteLength,
  PREVIEW_CACHE_CONTROL,
  PreviewStream,
  isPreviewLocation,
  previewChunkCost,
  type PreviewAbortCode,
  type PreviewMethod
} from '../../src/shared/live/preview';
import { INTERNAL_HEADERS, textResponse } from './http';
import { randomToken } from './tokens';

/**
 * Carries guests' preview requests to the host's socket and the host's answers back as streamed HTTP responses. It
 * lives only in the room object's memory: an open request keeps the object awake, so nothing here needs to survive
 * hibernation.
 *
 * A body is paced by the guest's reading. Each request gives the host credit to spend on its body (a chunk spends its
 * bytes and the overhead of holding it, previewChunkCost), and each chunk the guest reads gives its spend back, so
 * what a response holds unread and what its host may still send never pass PREVIEW_RESPONSE_WINDOW together. A host
 * that sends past its credit breaks the protocol and its response is stopped. The room's responses share one budget:
 * every GET is sure of a small window, which the room keeps for every request it could have open at once, and a
 * response grows from there, up to the whole window, from a pool all of them draw on. A request holds its guest's
 * slot, and its share of the budget, until its body has been read to the end or the request has failed.
 */

const KiB = 1024;
const MiB = 1024 * KiB;
/** What all of a room's responses may hold unread, and allow their hosts to send, at once. */
export const MAX_UNREAD_BYTES_PER_ROOM = 16 * MiB;
/**
 * The credit every GET starts with whatever the room's other responses hold, so a response whose guest is reading is
 * never stalled behind others whose guests are not. It is kept for each request the room could have open at once.
 */
export const GUARANTEED_CREDIT_BYTES = 64 * KiB;
/** The rest of the room's budget, which responses draw on to grow past their guaranteed credit. */
export const SHARED_CREDIT_BYTES = MAX_UNREAD_BYTES_PER_ROOM - MAX_GUESTS * MAX_PREVIEW_REQUESTS_IN_FLIGHT * GUARANTEED_CREDIT_BYTES;
/**
 * The most the guest's reader is handed at once. A chunk can be 256 KiB, which a very slow connection takes longer than
 * the idle deadline to take in; handed over in slices, it reads often enough that each read keeps the deadline fresh.
 */
export const READ_SLICE_BYTES = 16 * KiB;

type HostPreviewFrame = Frame<
  'host-to-relay',
  'preview:response-head' | 'preview:response-chunk' | 'preview:response-end' | 'preview:abort'
>;
type ToHost = Frame<'relay-to-host', 'preview:request' | 'preview:credit' | 'preview:abort'>;

export interface TunnelOptions {
  /** Send a frame to the host on this connection; false when that connection is gone. */
  sendToHost(hostConnectionId: string, frame: ToHost): boolean;
  headTimeoutMs: number;
  /** How long the host may go without a frame, and, once it has sent the end, how long the guest may go without reading. */
  idleTimeoutMs: number;
}

export interface PreviewOpen {
  roomId: string;
  guestId: string;
  hostConnectionId: string;
  method: PreviewMethod;
  target: string;
  headers: Array<[string, string]>;
  /** Aborted when the guest's browser goes away. */
  signal: AbortSignal | null;
}

interface Pending {
  requestId: string;
  roomId: string;
  guestId: string;
  hostConnectionId: string;
  method: PreviewMethod;
  stream: PreviewStream;
  /** Answers the guest's request; null once it has been answered. */
  respond: ((response: Response) => void) | null;
  /** The body's controller, once the response has a body. */
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  /** The answer has no body (HEAD, 204, 205, 304), so nothing waits to read it. */
  bodyless: boolean;
  /** The host has sent its last frame for this request (its end or an abort), or was told to stop. */
  hostDone: boolean;
  /** Chunks received and not yet wholly read, in order: each one's bytes, how far the guest has read, and its cost. */
  queue: Array<{ bytes: Uint8Array; at: number; cost: number }>;
  /** What the queue counts against the budgets: each chunk's cost (previewChunkCost). */
  held: number;
  /** What the host may still spend on the body: granted, and not yet spent on a chunk. */
  credit: number;
  /** The host sent the end: once the queue is read the body closes. */
  ended: boolean;
  /** Set when the body must fail instead of closing. */
  failure: Error | null;
  /** Wakes a read waiting for the next bytes. */
  wake: (() => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
  detach: () => void;
}

interface Failure {
  /** The status for a request still waiting for its head. */
  status: number;
  message: string;
  /** What to tell the host, when it is still sending. */
  abort: PreviewAbortCode | null;
  /** The guest's access ended: a refusal of the room's own, which the Worker shows the viewer's frame as one. */
  refused?: boolean;
}

const BODYLESS_STATUSES = new Set([204, 205, 304]);
/** What a response counts against the budgets: what it holds unread, and what its host may still send. */
const committed = (pending: Pending) => pending.held + pending.credit;
/** The least credit a host can send anything with: one byte, and its chunk's overhead. */
const SENDABLE = previewChunkCost(1);

export class PreviewTunnel {
  private readonly pending = new Map<string, Pending>();
  private roomHeld = 0;

  constructor(private readonly options: TunnelOptions) {}

  /** How many of this guest's requests are open, counting responses whose body the guest is still reading. */
  inFlight(guestId: string): number {
    let count = 0;
    for (const pending of this.pending.values()) if (pending.guestId === guestId) count++;
    return count;
  }

  /** What the room's open responses hold unread, as counted against the budgets. */
  get heldBytes(): number {
    return this.roomHeld;
  }

  /** What the room's open responses count against its budget: what they hold unread, and what their hosts may still send. */
  get committedBytes(): number {
    let total = 0;
    for (const pending of this.pending.values()) total += committed(pending);
    return total;
  }

  /** Ask the host for a preview address. Resolves with the response once its head arrives, or with an error status. */
  open(request: PreviewOpen): Promise<Response> {
    // Only a GET has a body to spend credit on. One the room cannot give its guaranteed window is answered at once:
    // the room never has that many requests open while its guests keep to their share.
    const credit = request.method === 'GET' ? this.headroom(0) : 0;
    if (request.method === 'GET' && credit < GUARANTEED_CREDIT_BYTES)
      return Promise.resolve(textResponse(503, 'The preview is busy. Try again shortly.', { 'retry-after': '1' }));
    const pending: Pending = {
      requestId: randomToken(12),
      roomId: request.roomId,
      guestId: request.guestId,
      hostConnectionId: request.hostConnectionId,
      method: request.method,
      stream: new PreviewStream(request.method),
      respond: null,
      controller: null,
      bodyless: false,
      hostDone: false,
      queue: [],
      held: 0,
      credit,
      ended: false,
      failure: null,
      wake: null,
      timer: null,
      detach: () => {}
    };
    const answered = new Promise<Response>((resolve) => (pending.respond = resolve));
    this.pending.set(pending.requestId, pending);

    const signal = request.signal;
    if (signal) {
      const onAbort = () => this.fail(pending, { status: 499, message: 'The request was canceled.', abort: 'CANCELLED' });
      if (signal.aborted) {
        onAbort();
        return answered;
      }
      signal.addEventListener('abort', onAbort);
      pending.detach = () => signal.removeEventListener('abort', onAbort);
    }

    const sent = this.options.sendToHost(request.hostConnectionId, {
      type: 'preview:request',
      requestId: pending.requestId,
      guestId: request.guestId,
      method: request.method,
      target: request.target,
      headers: request.headers,
      credit
    });
    if (!sent) this.fail(pending, { status: 503, message: 'The host is not connected right now.', abort: null });
    else this.arm(pending, this.options.headTimeoutMs, { status: 504, message: 'The host did not answer in time.', abort: 'TIMEOUT' });
    return answered;
  }

  /** A preview frame from the host on `hostConnectionId`. Frames for requests that ended, or that another host connection owns, are dropped. */
  acceptHostFrame(hostConnectionId: string, frame: HostPreviewFrame): void {
    const pending = this.pending.get(frame.requestId);
    if (!pending || pending.hostConnectionId !== hostConnectionId || pending.hostDone) return;
    const step = pending.stream.accept(frame);
    if (!step.ok) {
      this.fail(pending, { status: 502, message: step.message, abort: step.code });
      return;
    }
    switch (frame.type) {
      case 'preview:abort':
        pending.hostDone = true;
        this.fail(pending, {
          status: frame.code === 'TIMEOUT' ? 504 : frame.code === 'UNAVAILABLE' ? 503 : 502,
          message: `The host stopped the response (${frame.code}).`,
          abort: null
        });
        return;
      case 'preview:response-head':
        this.respondHead(pending, frame);
        this.armIdle(pending);
        return;
      case 'preview:response-chunk': {
        // Checked before the chunk is decoded: a host past its credit has broken the protocol, and nothing it sent is kept.
        if (previewChunkCost(base64UrlByteLength(frame.data)) > pending.credit)
          return this.fail(pending, { status: 502, message: 'The host sent more than the relay allowed it.', abort: 'INVALID_RESPONSE' });
        const bytes = fromBase64Url(frame.data);
        if (!bytes)
          return this.fail(pending, { status: 502, message: 'The host sent a chunk that is not base64url.', abort: 'INVALID_RESPONSE' });
        const spent = previewChunkCost(bytes.byteLength);
        pending.queue.push({ bytes, at: 0, cost: spent });
        pending.credit -= spent;
        pending.held += spent;
        this.roomHeld += spent;
        this.armIdle(pending);
        pending.wake?.();
        return;
      }
      case 'preview:response-end':
        pending.hostDone = true;
        pending.ended = true;
        // What the host did not spend goes back to the room.
        pending.credit = 0;
        if (pending.bodyless) return this.forget(pending);
        if (pending.wake) return pending.wake();
        if (pending.queue.length === 0) return this.finish(pending);
        // What is left is the guest's to read; a guest that stops reading lets it go after the idle deadline.
        this.armIdle(pending);
        return;
    }
  }

  /** Stop every open request of a guest that is no longer allowed to see the preview. */
  abortGuest(guestId: string): void {
    for (const pending of [...this.pending.values()])
      if (pending.guestId === guestId)
        this.fail(pending, { status: 403, message: 'Your access to this live session has ended.', abort: 'CANCELLED', refused: true });
  }

  /** Fail every request the host on this connection was answering: it has gone or been replaced. */
  abortHost(hostConnectionId: string): void {
    for (const pending of [...this.pending.values()])
      if (pending.hostConnectionId === hostConnectionId)
        this.fail(pending, { status: 503, message: 'The host disconnected.', abort: null });
  }

  /** The session is over: fail everything. */
  abortAll(): void {
    for (const pending of [...this.pending.values()])
      this.fail(pending, { status: 404, message: 'This live session has ended.', abort: null });
  }

  private respondHead(pending: Pending, frame: Frame<'host-to-relay', 'preview:response-head'>): void {
    const headers = new Headers();
    for (const [name, value] of frame.headers) {
      // The body is streamed, so the runtime frames it; a length the host claims is checked, not passed on.
      if (name === 'content-length') continue;
      // The preview is the site at its origin's root, so a redirect within it goes to the browser as the host gave it.
      if (name === 'location' && !isPreviewLocation(value)) continue;
      headers.append(name, value);
    }
    headers.set('cache-control', PREVIEW_CACHE_CONTROL);
    pending.bodyless = pending.method === 'HEAD' || BODYLESS_STATUSES.has(frame.status);
    // A response with no body has nothing to spend credit on.
    if (pending.bodyless) pending.credit = 0;
    const body = pending.bodyless
      ? null
      : new ReadableStream<Uint8Array>(
          {
            start: (controller) => {
              pending.controller = controller;
            },
            pull: () => this.pull(pending),
            cancel: () => this.fail(pending, { status: 499, message: 'The guest stopped reading.', abort: 'CANCELLED' })
          },
          { highWaterMark: 0 }
        );
    const respond = pending.respond;
    pending.respond = null;
    respond?.(new Response(body, { status: frame.status, headers }));
  }

  /**
   * Hand the guest's reader the next slice of the body, waiting for the host when there is none yet. A chunk read to
   * its end is given back to a host still sending, with more when the room can spare it.
   */
  private pull(pending: Pending): Promise<void> | void {
    const controller = pending.controller!;
    if (pending.failure) {
      controller.error(pending.failure);
      return;
    }
    const next = pending.queue[0];
    if (next) {
      const hostsTurn = !this.guestsTurn(pending);
      const slice = next.bytes.subarray(next.at, next.at + READ_SLICE_BYTES);
      next.at += slice.byteLength;
      const whole = next.at === next.bytes.byteLength;
      if (whole) {
        pending.queue.shift();
        pending.held -= next.cost;
        this.roomHeld -= next.cost;
      }
      controller.enqueue(slice);
      // That was the last of it: the body ends once this slice is read.
      if (pending.ended && pending.queue.length === 0) return this.finish(pending);
      if (whole && !pending.hostDone) {
        const bytes = this.headroom(committed(pending));
        pending.credit += bytes;
        if (
          bytes > 0 &&
          !this.options.sendToHost(pending.hostConnectionId, { type: 'preview:credit', requestId: pending.requestId, bytes })
        )
          return this.fail(pending, { status: 503, message: 'The host disconnected.', abort: null });
      }
      // A read is the guest's progress: while it was the guest's turn, the deadline starts afresh for whoever's turn it
      // is now. While the host could send all along, its deadline runs on from its last frame, however the guest reads.
      if (!hostsTurn) this.armIdle(pending);
      return;
    }
    if (pending.ended) return this.finish(pending);
    return new Promise<void>((resolve) => {
      pending.wake = () => {
        pending.wake = null;
        resolve();
      };
    }).then(() => this.pull(pending));
  }

  /** The body has been read to its end: close it and let the request go. */
  private finish(pending: Pending): void {
    try {
      pending.controller?.close();
    } catch {
      // Already closed or failed.
    }
    this.forget(pending);
  }

  /** End a request that did not finish: answer it with an error, or fail its body midway, and tell the host to stop. */
  private fail(pending: Pending, failure: Failure): void {
    if (!this.pending.has(pending.requestId)) return;
    if (failure.abort && !pending.hostDone)
      this.options.sendToHost(pending.hostConnectionId, { type: 'preview:abort', requestId: pending.requestId, code: failure.abort });
    pending.hostDone = true;
    this.forget(pending);
    const respond = pending.respond;
    pending.respond = null;
    if (respond) return respond(textResponse(failure.status, failure.message, failure.refused ? { [INTERNAL_HEADERS.refused]: '1' } : {}));
    pending.failure = new Error(failure.message);
    // A read waiting for bytes fails as it wakes; otherwise the body fails now, so a reader waiting on it is told.
    if (pending.wake) return pending.wake();
    try {
      pending.controller?.error(pending.failure);
    } catch {
      // Already closed or failed.
    }
  }

  /** Let a request go: its timer, its listener, its credit and whatever of its body is still held. */
  private forget(pending: Pending): void {
    this.clearTimer(pending);
    pending.detach();
    this.roomHeld -= pending.held;
    pending.held = 0;
    pending.credit = 0;
    pending.queue = [];
    this.pending.delete(pending.requestId);
  }

  /**
   * How much more a response that counts `now` against the budgets may be given: up to its window, within what is
   * left of its guaranteed credit and the room's shared pool, and never past the room's budget.
   */
  private headroom(now: number): number {
    let shared = 0;
    let total = 0;
    for (const pending of this.pending.values()) {
      shared += Math.max(0, committed(pending) - GUARANTEED_CREDIT_BYTES);
      total += committed(pending);
    }
    return Math.max(
      0,
      Math.min(
        PREVIEW_RESPONSE_WINDOW - now,
        Math.max(0, GUARANTEED_CREDIT_BYTES - now) + SHARED_CREDIT_BYTES - shared,
        MAX_UNREAD_BYTES_PER_ROOM - total
      )
    );
  }

  /**
   * (Re)start the deadline for what this request waits on next: the host's next frame while it may send, or the
   * guest's next read once the host has sent all it may (or everything there is).
   */
  private armIdle(pending: Pending): void {
    this.arm(
      pending,
      this.options.idleTimeoutMs,
      this.guestsTurn(pending)
        ? { status: 504, message: 'The preview was not read in time.', abort: pending.hostDone ? null : 'TIMEOUT' }
        : { status: 504, message: 'The host stopped sending.', abort: 'TIMEOUT' }
    );
  }

  /** Whether the response waits on its guest: the host has sent its end, or all its credit allows. */
  private guestsTurn(pending: Pending): boolean {
    return pending.ended || (!pending.bodyless && pending.credit < SENDABLE);
  }

  private arm(pending: Pending, ms: number, failure: Failure): void {
    this.clearTimer(pending);
    pending.timer = setTimeout(() => {
      pending.timer = null;
      this.fail(pending, failure);
    }, ms);
  }

  private clearTimer(pending: Pending): void {
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.timer = null;
  }
}
