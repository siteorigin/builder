/**
 * The owner's side of the contributor mailbox's protocol (#4341, shared/editorial/mailbox.ts): plain HTTPS requests to
 * the relay's mailbox origin, each proved with the owner's P-256 key against a challenge issued for exactly that
 * request, and the wakeup WebSocket that tells the owner's sync when something new arrives. Nothing here is specific
 * to Cloudflare or to any relay: any server that speaks the protocol at `w.<relay host>` will do.
 *
 * Every answer is read within a bound and parsed with the protocol's own schema before anything trusts it, redirects
 * are refused, and a refusal comes back as a MailboxRequestError carrying the relay's stable code. Network failures
 * reject too, as code `network`: the sync decides what to try again and when.
 */
import type { z } from 'zod';
import { fromBase64Url, type Bytes } from '@shared/editorial/bytes';
import {
  CHALLENGE_RESPONSE_SCHEMA,
  CHUNK_RESPONSE_SCHEMA,
  ERROR_RESPONSE_SCHEMA,
  GRANT_STATUS_SCHEMA,
  GRANT_STATUSES_SCHEMA,
  LEASE_RESPONSE_SCHEMA,
  MAILBOX_WATCH,
  mailboxOrigin,
  mailboxPath,
  MESSAGE_SCHEMA,
  PAGE_SCHEMA,
  RECEIPT_SCHEMA,
  requestDigest,
  signChallengeRequest,
  signMailboxCreate,
  signOwnerChallenge,
  WAKE_MESSAGE_SCHEMA,
  WATCH_PING,
  WATCH_PONG,
  type GrantStanding,
  type GrantStatus,
  type Lease,
  type MailboxError,
  type MailboxLimit,
  type MailboxMessage,
  type MailboxOperation,
  type MailboxRoute,
  type Page,
  type Receipt
} from '@shared/editorial/mailbox';
import type { SigningKeyPair } from '@shared/editorial/signatures';
import type { DecisionEnvelope, GrantRegistration, SealedInvite } from '@shared/editorial/wire';

/** The largest answer read from the relay: a fetched message's body and envelope, or one chunk, with room to spare. */
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;
/** How long one request may take, answer and all, before it is given up as a network failure. */
const REQUEST_MS = 60_000;

/** An HTTP answer, as much of one as the client reads. */
export interface TransportResponse {
  status: number;
  headers: { get(name: string): string | null };
  /** Its body as it arrives, when the transport has it: read only as far as the bound. */
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

/** The answer's body as text, refused past `max` bytes before more of it is read. */
async function boundedText(response: TransportResponse, max: number): Promise<string | null> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > max) return null;
  if (!response.body) {
    const text = await response.text();
    return Buffer.byteLength(text, 'utf8') > max ? null : text;
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** One open wakeup socket, from the client's side. */
export interface WakeSocket {
  send(text: string): void;
  close(): void;
}

/** What the socket tells the client: opened, a text frame, closed (with the relay's code and reason). */
export interface WakeSocketEvents {
  open(): void;
  message(text: string): void;
  close(code: number, reason: string): void;
}

/** How the client reaches the relay: HTTP requests and WebSockets. Tests give their own; the app uses the platform's. */
export interface MailboxTransport {
  fetch(
    url: string,
    init: { method: 'POST' | 'PUT'; headers: Record<string, string>; body: string; signal?: AbortSignal }
  ): Promise<TransportResponse>;
  socket(url: string, events: WakeSocketEvents): WakeSocket;
}

/** The platform's own fetch and WebSocket: what the app's main process reaches the relay with. */
export const platformTransport: MailboxTransport = {
  fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
  socket(url, events) {
    const ws = new WebSocket(url);
    ws.onopen = () => events.open();
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') events.message(e.data);
    };
    ws.onclose = (e) => events.close(e.code, e.reason);
    // An error is followed by a close, which says it.
    ws.onerror = () => undefined;
    return {
      send: (text) => ws.send(text),
      close: () => ws.close()
    };
  }
};

/** A request the relay refused, or that never reached it (`network`), or whose answer was not the protocol's (`protocol`). */
export class MailboxRequestError extends Error {
  constructor(
    readonly code: MailboxError | 'network' | 'protocol',
    readonly status: number,
    message: string,
    readonly limit?: MailboxLimit,
    /** When to try again, in milliseconds, when the relay said. */
    readonly retryAfterMs?: number
  ) {
    super(message);
  }
}

export interface MailboxClient {
  /** The relay's mailbox origin the client speaks to. */
  readonly origin: string;
  readonly mailboxId: string;
  /** Create the mailbox for the owner's keys: `created`, or `exists` when it was already (a retry whose answer was lost). */
  create(encryptionKey: string): Promise<'created' | 'exists'>;
  register(data: { registration: GrantRegistration; sealed: SealedInvite }): Promise<GrantStatus>;
  revoke(data: { grantId: string; generation: number }): Promise<GrantStatus>;
  /** How the mailbox holds these grants now (#4344): each one it holds, claimed or not; one it never saw is left out. */
  grantStatuses(grantIds: readonly string[]): Promise<GrantStanding[]>;
  acquireLease(holderId: string): Promise<{ lease: Lease; expiresAt: number }>;
  renewLease(lease: Lease): Promise<{ lease: Lease; expiresAt: number }>;
  releaseLease(lease: Lease): Promise<void>;
  list(after: number, limit?: number): Promise<Page>;
  fetchMessage(seq: number): Promise<MailboxMessage>;
  chunk(seq: number, attachmentId: string, index: number): Promise<Bytes>;
  ack(lease: Lease, receipt: Pick<Receipt, 'seq' | 'messageId' | 'digest'>): Promise<void>;
  decide(envelope: DecisionEnvelope, frames: readonly string[]): Promise<Receipt>;
  /**
   * Open the wakeup socket for `lease`: `wake` is called with the inbox's newest sequence number once the relay holds
   * it, and again each time a message arrives; `closed` once it ends, for whatever reason. Never rejects: a socket that
   * cannot be opened is closed at once.
   */
  watch(lease: Lease, events: { wake(seq: number): void; closed(code: number, reason: string): void }): { close(): void };
}

export interface MailboxClientOptions {
  /** The relay's address (checkRelayUrl), the one the mailbox was made at. */
  relay: string;
  mailboxId: string;
  owner: SigningKeyPair;
  transport?: MailboxTransport;
  /** Called off: every request under way is let go. */
  signal?: AbortSignal;
}

export function createMailboxClient(opts: MailboxClientOptions): MailboxClient {
  const origin = mailboxOrigin(opts.relay);
  const transport = opts.transport ?? platformTransport;
  const { mailboxId, owner } = opts;
  const url = (route?: MailboxRoute) => `${origin}${mailboxPath(mailboxId, route)}`;

  /** Send one request and read its answer, within the bound; refusals reject. */
  const send = async (
    method: 'POST' | 'PUT',
    route: MailboxRoute | undefined,
    body: unknown
  ): Promise<{ status: number; json: unknown }> => {
    const deadline = AbortSignal.timeout(REQUEST_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    let response: TransportResponse;
    try {
      response = await transport.fetch(url(route), {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
      });
    } catch (e) {
      throw new MailboxRequestError('network', 0, `The relay could not be reached: ${(e as Error).message}`);
    }
    let text: string | null;
    try {
      text = await boundedText(response, MAX_ANSWER_BYTES);
    } catch (e) {
      throw new MailboxRequestError('network', response.status, `The relay’s answer was cut off: ${(e as Error).message}`);
    }
    if (text === null)
      throw new MailboxRequestError(response.status >= 500 ? 'network' : 'protocol', response.status, 'The relay’s answer was too large.');
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        // An error page from something on the way (a proxy's 502): the connection's trouble, tried again.
        throw new MailboxRequestError(response.status >= 500 ? 'network' : 'protocol', response.status, 'The relay’s answer was not JSON.');
      }
    }
    if (response.status >= 200 && response.status < 300) return { status: response.status, json };
    const refusal = ERROR_RESPONSE_SCHEMA.safeParse(json);
    if (!refusal.success)
      throw new MailboxRequestError(
        response.status >= 500 ? 'network' : 'protocol',
        response.status,
        `The relay answered ${response.status}.`
      );
    const after = Number(response.headers.get('retry-after'));
    throw new MailboxRequestError(
      refusal.data.error,
      response.status,
      `The relay refused the request (${refusal.data.error}).`,
      refusal.data.limit,
      Number.isFinite(after) && after > 0 ? after * 1000 : undefined
    );
  };

  /** A proof for one request: a challenge for exactly it, asked for and answered with the owner's key. */
  const prove = async (route: MailboxRoute, data: unknown) => {
    const digest = await requestDigest(origin, mailboxPath(mailboxId, route), data);
    const asked = await signChallengeRequest(origin, mailboxId, owner, { kind: 'owner' }, digest);
    const issued = CHALLENGE_RESPONSE_SCHEMA.safeParse((await send('POST', 'challenges', asked)).json);
    if (!issued.success || issued.data.kind !== 'owner')
      throw new MailboxRequestError('protocol', 200, 'The relay’s challenge was not the owner’s.');
    const { challenge } = issued.data;
    if (challenge.mailboxId !== mailboxId || challenge.requestDigest !== digest)
      throw new MailboxRequestError('protocol', 200, 'The relay’s challenge was for another request.');
    return { kind: 'owner' as const, challenge, signature: await signOwnerChallenge(owner, challenge) };
  };

  /** An authenticated operation, its answer parsed with `schema` (null: an answer with no body). */
  async function call<T>(operation: MailboxOperation, data: unknown, schema: z.ZodType<T>): Promise<T>;
  async function call(operation: MailboxOperation, data: unknown, schema: null): Promise<void>;
  async function call<T>(operation: MailboxOperation, data: unknown, schema: z.ZodType<T> | null): Promise<T | void> {
    const proof = await prove(operation, data);
    const { json } = await send('POST', operation, { proof, data });
    if (!schema) return;
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new MailboxRequestError('protocol', 200, `The relay’s answer to ${operation} was not the protocol’s.`);
    return parsed.data;
  }

  return {
    origin,
    mailboxId,
    async create(encryptionKey) {
      const body = await signMailboxCreate(origin, owner, encryptionKey);
      if (body.mailboxId !== mailboxId) throw new MailboxRequestError('protocol', 0, 'The owner’s keys name another mailbox.');
      const { status } = await send('PUT', undefined, body);
      return status === 201 ? 'created' : 'exists';
    },
    register: (data) => call('grants/register', data, GRANT_STATUS_SCHEMA),
    revoke: (data) => call('grants/revoke', data, GRANT_STATUS_SCHEMA),
    async grantStatuses(grantIds) {
      if (!grantIds.length) return [];
      const asked = new Set(grantIds);
      const { grants } = await call('grants/status', { grantIds: [...grantIds] }, GRANT_STATUSES_SCHEMA);
      // Only the grants asked about, each once: anything else in the answer is the relay's mistake, never taken.
      const seen = new Set<string>();
      return grants.filter((g) => asked.has(g.grantId) && !seen.has(g.grantId) && seen.add(g.grantId));
    },
    acquireLease: (holderId) => call('lease/acquire', { holderId }, LEASE_RESPONSE_SCHEMA),
    renewLease: (lease) => call('lease/renew', { lease }, LEASE_RESPONSE_SCHEMA),
    releaseLease: (lease) => call('lease/release', { lease }, null),
    list: (after, limit) => call('inbox/list', { after, ...(limit ? { limit } : {}) }, PAGE_SCHEMA),
    fetchMessage: (seq) => call('inbox/fetch', { seq }, MESSAGE_SCHEMA),
    async chunk(seq, attachmentId, index) {
      const { frame } = await call('inbox/chunk', { seq, attachmentId, index }, CHUNK_RESPONSE_SCHEMA);
      const bytes = fromBase64Url(frame);
      if (!bytes) throw new MailboxRequestError('protocol', 200, 'The relay’s chunk was not base64url.');
      return bytes;
    },
    ack: (lease, r) => call('inbox/ack', { lease, seq: r.seq, messageId: r.messageId, digest: r.digest }, null),
    decide: (envelope, frames) => call('decisions', { envelope, body: frames }, RECEIPT_SCHEMA),
    watch(lease, events) {
      let ended = false;
      let socket: WakeSocket | null = null;
      let pinger: ReturnType<typeof setInterval> | null = null;
      let heard = Date.now();
      const end = (code: number, reason: string) => {
        if (ended) return;
        ended = true;
        if (pinger) clearInterval(pinger);
        try {
          socket?.close();
        } catch {
          // Already closed.
        }
        events.closed(code, reason);
      };
      const data = { lease };
      // The proof is made first, so the socket opens only once there is something to say on it.
      void prove(MAILBOX_WATCH, data).then(
        (proof) => {
          if (ended) return;
          const ws = origin.replace(/^http/, 'ws') + mailboxPath(mailboxId, MAILBOX_WATCH);
          try {
            socket = transport.socket(ws, {
              open: () => {
                if (ended) return;
                socket?.send(JSON.stringify({ proof, data }));
                heard = Date.now();
                // A socket can stay open long after the connection under it has gone: a ping now and then finds out, and
                // one that hears nothing back for two pings and a little over is given up as dropped.
                pinger = setInterval(() => {
                  if (Date.now() - heard > 2 * WATCH_PING_MS + 10_000) return end(1006, 'silent');
                  try {
                    socket?.send(WATCH_PING);
                  } catch {
                    end(1006, 'ping');
                  }
                }, WATCH_PING_MS);
                pinger.unref?.();
              },
              message: (text) => {
                heard = Date.now();
                if (ended || text === WATCH_PONG) return;
                let parsed: unknown;
                try {
                  parsed = JSON.parse(text);
                } catch {
                  return;
                }
                const wake = WAKE_MESSAGE_SCHEMA.safeParse(parsed);
                if (wake.success) events.wake(wake.data.seq);
              },
              close: (code, reason) => end(code, reason)
            });
          } catch (e) {
            end(1006, (e as Error).message);
          }
        },
        (e: unknown) => end(1006, e instanceof Error ? e.message : String(e))
      );
      return { close: () => end(1000, 'closed') };
    }
  };
}

/** How often the wakeup socket pings the relay while it is open. */
export const WATCH_PING_MS = 30_000;
