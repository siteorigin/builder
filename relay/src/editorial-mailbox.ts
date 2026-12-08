import { DurableObject } from 'cloudflare:workers';
import { verifyDeviceChallenge, verifyDeviceClaim, verifyRegistration, inviteDigest } from '../../src/shared/editorial/bootstrap';
import { fromBase64Url, newId, randomBytes, toBase64Url, type Bytes } from '../../src/shared/editorial/bytes';
import {
  decisionDigest,
  recipientKeyId,
  recipientsProblem,
  submissionDigest,
  verifyDecisionEnvelope,
  verifySubmissionEnvelope
} from '../../src/shared/editorial/envelope';
import { checkStreamFrames } from '../../src/shared/editorial/frames';
import {
  ACK_DATA_SCHEMA,
  authenticated,
  CHALLENGE_REQUEST_SCHEMA,
  CHUNK_FETCH_DATA_SCHEMA,
  CHUNK_UPLOAD_DATA_SCHEMA,
  CLAIM_DATA_SCHEMA,
  COMMIT_DATA_SCHEMA,
  DECISION_DATA_SCHEMA,
  FETCH_DATA_SCHEMA,
  LEASE_ACQUIRE_DATA_SCHEMA,
  LEASE_DATA_SCHEMA,
  LIST_DATA_SCHEMA,
  LOOKUP_DATA_SCHEMA,
  MAILBOX_WATCH,
  mailboxPath,
  MAX_SMALL_REQUEST_BYTES,
  MAX_ATTACHED_WATCH_SOCKETS,
  MAX_WATCH_SOCKETS,
  REGISTER_DATA_SCHEMA,
  requestDigest,
  REVOKE_DATA_SCHEMA,
  GRANT_STATUS_DATA_SCHEMA,
  STATUS_DATA_SCHEMA,
  SUBMISSION_DATA_SCHEMA,
  verifyChallengeRequest,
  verifyMailboxCreate,
  verifyOwnerChallenge,
  WATCH_CLOSE,
  WATCH_DATA_SCHEMA,
  WATCH_HANDSHAKE_MS,
  WATCH_PING,
  WATCH_PONG,
  type MailboxOperation,
  type MailboxRoute,
  type Proof,
  type WakeMessage
} from '../../src/shared/editorial/mailbox';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import { submissionCipherBytes } from '../../src/shared/editorial/wire';
import type { z } from 'zod';
import { DELETE_BATCH, r2BlobStore } from './blob-store';
import type { Env } from './config';
import { MAILBOX_HEADERS, mailboxJson } from './http';
import { MailboxAttachments } from './mailbox-attachments';
import { MailboxStore, refuse, type CheckedProof, type Outcome, type Sql } from './mailbox-store';

/**
 * One contributor mailbox (README.md, Contributor mailboxes): the owner's grants and their links, the sealed
 * submissions its writers send and the decisions its reviewers return, kept in the object's SQLite database
 * (mailbox-store.ts) until the owner collects them or they expire. Each mailbox ID names one object.
 *
 * The Worker (index.ts) has already checked the request's host, origin, path, method, type and size; the object
 * checks everything a request claims. It verifies signatures and ciphertext first, then hands what verified to the
 * store, whose transaction checks again whatever another request could have changed in the meantime, so an
 * interleaving can never act on a grant, a challenge, a lease or a quota as it was before an await.
 *
 * A submission's attachments are kept in the relay's private R2 bucket, MAILBOX_BLOBS (mailbox-attachments.ts), their
 * chunks sent and fetched one request at a time through the operations below. Without the binding, the mailbox takes
 * submissions with no attachments and refuses the rest.
 *
 * Its alarm is set for the next thing due (grants lapsing, uploads, messages and receipts expiring, challenges and the
 * lease running out, objects to delete) in the same synchronous turn as each change, so the runtime commits the two
 * together: no change is ever stored without the alarm that will expire it. Every operation also expires what is
 * already due first, as of its own time, so a late alarm never extends anyone's access.
 */
export class EditorialMailbox extends DurableObject<Env> {
  private readonly store: MailboxStore;
  /** The mailbox's attachments, or null on a relay without the bucket's binding. */
  private readonly attachments: MailboxAttachments | null;
  /** The alarm as last set, or undefined when unknown (after waking, once it has fired, or after a failed write). */
  private alarmAt: number | null | undefined = undefined;
  /** The last alarm write, which the alarm handler waits for so that a failed one fails the alarm and is retried. */
  private alarmWrite: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql: Sql = { exec: (query, ...bindings) => ctx.storage.sql.exec(query, ...bindings) };
    // The next deadline is read inside the transaction, so anything that throws rolls back the whole change; the alarm
    // is set straight after, in the same synchronous turn, so Cloudflare commits the two together.
    this.store = new MailboxStore(
      sql,
      (fn) => {
        let next: number | null = null;
        const result = ctx.storage.transactionSync(() => {
          const value = fn();
          next = this.store.nextDeadline();
          return value;
        });
        this.schedule(next);
        return result;
      },
      // The object's own ID names its objects in the bucket: unique to this mailbox at this origin.
      ctx.id.toString()
    );
    this.attachments = env.MAILBOX_BLOBS ? new MailboxAttachments(this.store, r2BlobStore(env.MAILBOX_BLOBS)) : null;
    // The owner's wakeup socket pings while it is held: answered here without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(WATCH_PING, WATCH_PONG));
  }

  override async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get(MAILBOX_HEADERS.origin) ?? '';
    const mailboxId = request.headers.get(MAILBOX_HEADERS.mailbox) ?? '';
    const operation = new URL(request.url).pathname.slice(1);
    if (operation === MAILBOX_WATCH) return this.openWatch(origin, mailboxId);
    let body: unknown;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return mailboxResponse(refuse(400, 'bad_request'));
    }
    const answer = mailboxResponse(await this.answer(origin, mailboxId, operation as MailboxOperation | '', body));
    // A message joined the owner's inbox: its wakeup socket is told, once the change it rode in is stored.
    const queued = this.store.takeQueued();
    if (queued !== null) this.wake(queued);
    // The lease changed hands, or was let go: a socket held for anyone but its holder now goes.
    else if (operation.startsWith('lease/')) this.retireStale(Date.now());
    return answer;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The owner's wakeup socket (MAILBOX_WATCH)

  /**
   * Accept a wakeup socket, unanswered: its first frame proves the owner and names the lease it holds (webSocketMessage).
   * Hibernatable, so a held socket keeps no object awake; what it is held for is its attachment.
   */
  private openWatch(origin: string, mailboxId: string): Response {
    const now = Date.now();
    // None for a mailbox never made here.
    if (!this.store.exists()) return mailboxResponse(refuse(404, 'no_mailbox'));
    this.sweepWatchers(now);
    if (this.ctx.getWebSockets().length >= MAX_ATTACHED_WATCH_SOCKETS)
      return mailboxResponse(refuse(429, 'rate_limited', { retryAfter: WATCH_HANDSHAKE_MS / 1000 }));
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ origin, mailboxId, openedAt: now, holderId: null } satisfies WatchAttachment);
    // More than a mailbox ever needs: the one waiting longest for its first frame goes, never one the owner proved,
    // so sockets anyone can open never push the owner's out. With none waiting, the newcomer goes. Only open ones
    // count: one closing already (its peer yet to answer) takes no place, and is never the one chosen.
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
    if (open.length > MAX_WATCH_SOCKETS) {
      const waiting = open.filter((ws) => ws !== server && watcherOf(ws).holderId === null);
      const oldest = waiting.length ? waiting.reduce((a, b) => (watcherOf(a).openedAt <= watcherOf(b).openedAt ? a : b)) : server;
      closeWatcher(oldest, WATCH_CLOSE.busy, 'Too many wakeup sockets.');
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const watcher = watcherOf(ws);
    // Only the first frame means anything; a socket already held says nothing more (its pings are answered unread).
    if (watcher.holderId !== null) return;
    if (typeof message !== 'string' || message.length > MAX_SMALL_REQUEST_BYTES)
      return closeWatcher(ws, WATCH_CLOSE.refused, 'bad_request');
    // Its first frame came too late, whether or not anything swept it meanwhile.
    if (Date.now() - watcher.openedAt >= WATCH_HANDSHAKE_MS) return closeWatcher(ws, WATCH_CLOSE.timeout, 'timeout');
    let body: unknown;
    try {
      body = JSON.parse(message);
    } catch {
      return closeWatcher(ws, WATCH_CLOSE.refused, 'bad_request');
    }
    const held = await this.withProof(
      watcher.origin,
      watcher.mailboxId,
      MAILBOX_WATCH,
      WATCH_DATA_SCHEMA,
      body,
      ['owner'],
      // As of when the store is asked, after the proof's signature was checked: the lease as it is then.
      async (proof, data) => this.store.watch(proof, data.lease, Date.now())
    );
    if (!held.ok) return closeWatcher(ws, held.error === 'stale_lease' ? WATCH_CLOSE.stale : WATCH_CLOSE.refused, held.error);
    // Proved, but closed meanwhile (pushed out past the cap, swept): nothing to hold, and the holder's open socket stays.
    if (ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - watcher.openedAt >= WATCH_HANDSHAKE_MS) return closeWatcher(ws, WATCH_CLOSE.timeout, 'timeout');
    const { holderId, seq } = held.body as { holderId: string; seq: number };
    // One socket for the lease's holder: an earlier one of its own (a reconnect whose old socket has not closed) goes.
    for (const other of this.ctx.getWebSockets())
      if (other !== ws && watcherOf(other).holderId === holderId) closeWatcher(other, WATCH_CLOSE.replaced, 'Replaced.');
    ws.serializeAttachment({ ...watcher, holderId } satisfies WatchAttachment);
    sendWake(ws, seq);
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      if (code === 1000 || code === 1001 || (code >= 3000 && code <= 4999)) ws.close(code);
      else ws.close();
    } catch {
      // Already closed.
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    closeWatcher(ws, 1011, 'error');
  }

  /**
   * Tell the lease holder's socket that `seq` is in the inbox. A socket held for anyone else (a lease since lapsed or
   * taken over) is closed, so its consumer knows to take the lease again; one never answered in time is closed too.
   */
  private wake(seq: number): void {
    const now = Date.now();
    const holder = this.retireStale(now);
    for (const ws of this.ctx.getWebSockets()) if (holder !== null && watcherOf(ws).holderId === holder) sendWake(ws, seq);
  }

  /**
   * Close every socket held for anyone but the lease's holder now (a lease since lapsed, let go or taken over), so its
   * consumer knows to take the lease again, and every one never answered in time. Gives back the holder.
   */
  private retireStale(now: number): string | null {
    this.sweepWatchers(now);
    const holder = this.store.leaseHolder(now);
    for (const ws of this.ctx.getWebSockets()) {
      const { holderId } = watcherOf(ws);
      if (holderId !== null && holderId !== holder) closeWatcher(ws, WATCH_CLOSE.stale, 'stale_lease');
    }
    return holder;
  }

  /** Close every socket whose first frame never came in time. */
  private sweepWatchers(now: number): void {
    for (const ws of this.ctx.getWebSockets()) {
      const w = watcherOf(ws);
      if (w.holderId === null && now - w.openedAt >= WATCH_HANDSHAKE_MS) closeWatcher(ws, WATCH_CLOSE.timeout, 'timeout');
    }
  }

  override async alarm(): Promise<void> {
    // The alarm that woke us is spent; expiring what is due sets the next one. If that cannot be set, the alarm fails
    // and Cloudflare runs it again.
    this.alarmAt = undefined;
    this.alarmWrite = Promise.resolve();
    this.store.expireDue(Date.now());
    // Then the objects due for deletion. A deletion that fails is put off and tried again by a later alarm; without the
    // bucket's binding (taken away after objects were written) they can only be put off, so the alarm never spins.
    if (this.attachments) await this.attachments.drain();
    else this.store.claimDeletions(Date.now(), DELETE_BATCH);
    await this.alarmWrite;
  }

  /**
   * Set the alarm for the next thing due, or clear it when nothing is. Called in the same synchronous turn as the
   * transaction it follows and not awaited, so the runtime coalesces the alarm with that transaction's writes and
   * commits them atomically; a failed write breaks the object before its answer is sent.
   */
  private schedule(next: number | null): void {
    if (next === this.alarmAt) return;
    let write: Promise<void>;
    try {
      write = next === null ? this.ctx.storage.deleteAlarm() : this.ctx.storage.setAlarm(next);
    } catch (error) {
      // The change is already committed: never fail its request after the fact. The next change sets the alarm, and
      // an alarm handler that cannot set its successor fails, so Cloudflare runs it again.
      console.error('Could not set the mailbox’s alarm', error);
      this.alarmWrite = Promise.reject(error);
      this.alarmWrite.catch(() => {});
      return;
    }
    this.alarmAt = next;
    this.alarmWrite = write;
    write.catch((error: unknown) => {
      if (this.alarmAt === next) this.alarmAt = undefined;
      console.error('Could not set the mailbox’s alarm', error);
    });
  }

  private async answer(origin: string, mailboxId: string, operation: MailboxOperation | '', body: unknown): Promise<Outcome> {
    const now = () => Date.now();
    switch (operation) {
      case '':
        return this.create(origin, mailboxId, body);
      case 'challenges': {
        // Asked for with the principal's own key, so no one else can use up its challenges (CHALLENGE_REQUEST_SCHEMA).
        const parsed = CHALLENGE_REQUEST_SCHEMA.safeParse(body);
        if (!parsed.success) return refuse(400, 'bad_request');
        const { principal, requestDigest: digest, requestId } = parsed.data;
        const owner = this.store.owner();
        if (!owner) return refuse(404, 'no_mailbox');
        if (principal.kind === 'owner') {
          if (!(await verifyChallengeRequest(origin, mailboxId, owner.signingKey, parsed.data))) return refuse(401, 'unauthenticated');
          const issued = this.store.ownerChallenge(digest, requestId, nonce(), now());
          return issued.ok ? { ...issued, body: { kind: 'owner', challenge: issued.body } } : issued;
        }
        const grant = this.store.deviceGrant(principal.grantId);
        if (!grant?.deviceKey) return refuse(403, 'grant_unavailable');
        if (!(await verifyChallengeRequest(origin, mailboxId, grant.deviceKey, parsed.data))) return refuse(401, 'unauthenticated');
        const issued = this.store.deviceChallenge(principal, digest, requestId, nonce(), now());
        return issued.ok ? { ...issued, body: { kind: 'device', challenge: issued.body } } : issued;
      }
      case 'invites/open': {
        const parsed = LOOKUP_DATA_SCHEMA.safeParse(body);
        return parsed.success ? this.store.openInvite(parsed.data.lookupId, now()) : refuse(400, 'bad_request');
      }
      case 'invites/challenge': {
        const parsed = LOOKUP_DATA_SCHEMA.safeParse(body);
        return parsed.success ? this.store.claimChallenge(parsed.data.lookupId, nonce(), now()) : refuse(400, 'bad_request');
      }
      case 'invites/claim':
        return this.claim(body);
      case 'grants/register':
        return this.withProof(origin, mailboxId, operation, REGISTER_DATA_SCHEMA, body, ['owner'], async (proof, data) => {
          const owner = this.store.owner()!;
          const registration = await verifyRegistration(owner.signingKey, data.registration);
          if (!registration || registration.header.mailboxId !== mailboxId) return refuse(422, 'invalid_message');
          if ((await inviteDigest(data.sealed)) !== registration.inviteDigest) return refuse(422, 'invalid_message');
          const bytes = fromBase64Url(data.sealed.iv)!.length + fromBase64Url(data.sealed.ciphertext)!.length;
          return this.store.register(proof, registration, data.sealed, bytes, now());
        });
      case 'grants/revoke':
        return this.withProof(origin, mailboxId, operation, REVOKE_DATA_SCHEMA, body, ['owner'], async (proof, data) =>
          this.store.revoke(proof, data.grantId, data.generation, now())
        );
      case 'grants/status':
        return this.withProof(origin, mailboxId, operation, GRANT_STATUS_DATA_SCHEMA, body, ['owner'], async (proof, data) =>
          this.store.grantStatuses(proof, data.grantIds, now())
        );
      case 'submissions':
        return this.withProof(origin, mailboxId, operation, SUBMISSION_DATA_SCHEMA, body, ['device'], (proof, data) =>
          this.submission(proof, mailboxId, data)
        );
      case 'submissions/chunk':
        return this.withProof(origin, mailboxId, operation, CHUNK_UPLOAD_DATA_SCHEMA, body, ['device'], async (proof, data) => {
          if (!this.attachments) return refuse(422, 'attachments_unsupported');
          const { frame, ...place } = data;
          return this.attachments.putChunk(proof, place, fromBase64Url(frame)!);
        });
      case 'submissions/commit':
        return this.withProof(origin, mailboxId, operation, COMMIT_DATA_SCHEMA, body, ['device'], async (proof, data) =>
          this.attachments ? this.attachments.commit(proof, data) : refuse(422, 'attachments_unsupported')
        );
      case 'submissions/status':
        return this.withProof(origin, mailboxId, operation, STATUS_DATA_SCHEMA, body, ['device'], async (proof, data) =>
          this.store.submissionStatus(proof, data.submissionIds, now())
        );
      case 'inbox/chunk':
      case 'review/chunk': {
        const queue = operation.split('/')[0] as 'inbox' | 'review';
        return this.withProof(
          origin,
          mailboxId,
          operation,
          CHUNK_FETCH_DATA_SCHEMA,
          body,
          queue === 'inbox' ? ['owner'] : ['device'],
          async (proof, { seq, ...place }) =>
            this.attachments ? this.attachments.readChunk(proof, queue, seq, place) : refuse(404, 'not_found')
        );
      }
      case 'decisions':
        return this.withProof(origin, mailboxId, operation, DECISION_DATA_SCHEMA, body, ['owner', 'device'], (proof, data) =>
          this.decision(proof, mailboxId, data)
        );
      case 'inbox/list':
      case 'review/list':
      case 'replies/list': {
        const queue = operation.split('/')[0] as 'inbox' | 'review' | 'replies';
        return this.withProof(
          origin,
          mailboxId,
          operation,
          LIST_DATA_SCHEMA,
          body,
          queue === 'inbox' ? ['owner'] : ['device'],
          async (proof, data) => this.store.list(proof, queue, data.after, data.limit, now())
        );
      }
      case 'inbox/fetch':
      case 'review/fetch':
      case 'replies/fetch': {
        const queue = operation.split('/')[0] as 'inbox' | 'review' | 'replies';
        return this.withProof(
          origin,
          mailboxId,
          operation,
          FETCH_DATA_SCHEMA,
          body,
          queue === 'inbox' ? ['owner'] : ['device'],
          async (proof, data) => this.store.fetch(proof, queue, data.seq, now())
        );
      }
      case 'inbox/ack':
        return this.withProof(origin, mailboxId, operation, ACK_DATA_SCHEMA, body, ['owner'], async (proof, data) => {
          const acked = this.store.ack(proof, data.lease, data.seq, data.messageId, data.digest, now());
          // What the owner has kept is deleted at once; whatever the bucket does not delete now, the alarm retries.
          await this.attachments?.drain();
          return acked;
        });
      case 'lease/acquire':
        return this.withProof(origin, mailboxId, operation, LEASE_ACQUIRE_DATA_SCHEMA, body, ['owner'], async (proof, data) =>
          this.store.acquireLease(proof, data.holderId, now())
        );
      case 'lease/renew':
        return this.withProof(origin, mailboxId, operation, LEASE_DATA_SCHEMA, body, ['owner'], async (proof, data) =>
          this.store.renewLease(proof, data.lease, now())
        );
      case 'lease/release':
        return this.withProof(origin, mailboxId, operation, LEASE_DATA_SCHEMA, body, ['owner'], async (proof, data) =>
          this.store.releaseLease(proof, data.lease, now())
        );
      default:
        return refuse(404, 'not_found');
    }
  }

  /** Create the mailbox for the owner keys its ID is the hash of, signed for this origin by the owner's key. */
  private async create(origin: string, mailboxId: string, body: unknown): Promise<Outcome> {
    const created = await verifyMailboxCreate(origin, body);
    if (!created) return refuse(401, 'unauthenticated');
    if (created.mailboxId !== mailboxId) return refuse(400, 'bad_request');
    return this.store.create(
      {
        mailboxId,
        signingKey: created.signingKey,
        signingKeyId: await signingKeyId(created.signingKey),
        encryptionKey: created.encryptionKey,
        encryptionKeyId: await recipientKeyId(created.encryptionKey)
      },
      Date.now()
    );
  }

  /** A device's claim of a link: verified against the link's registration, then bound (or retried) by the store. */
  private async claim(body: unknown): Promise<Outcome> {
    const parsed = CLAIM_DATA_SCHEMA.safeParse(body);
    if (!parsed.success) return refuse(400, 'bad_request');
    const registration = this.store.linkRegistration(parsed.data.claim.lookupId, Date.now());
    if (!registration) {
      const known = this.store.deviceGrant(parsed.data.claim.grantId);
      return known && (known.state === 'revoked' || known.state === 'expired')
        ? refuse(403, 'grant_unavailable')
        : refuse(404, 'not_found');
    }
    const signed = await verifyDeviceClaim(registration, parsed.data);
    if (!signed) return refuse(401, 'unauthenticated');
    return this.store.claim(signed, await signingKeyId(signed.claim.deviceKey), Date.now());
  }

  /**
   * An authenticated operation: its data parsed, its proof's challenge naming exactly this request, and its signature
   * verified against the owner's key or the bound device's, before `run` checks the rest and calls the store (which
   * spends the challenge in the same transaction as the change).
   */
  private async withProof<T extends z.ZodType>(
    origin: string,
    mailboxId: string,
    operation: MailboxRoute,
    schema: T,
    body: unknown,
    allowed: ReadonlyArray<'owner' | 'device'>,
    run: (proof: CheckedProof, data: z.infer<T>) => Promise<Outcome>
  ): Promise<Outcome> {
    const parsed = authenticated(schema).safeParse(body);
    if (!parsed.success) return refuse(400, 'bad_request');
    // The schema is generic, so its parsed shape is spelled out here.
    const { proof, data } = parsed.data as { proof: Proof; data: z.infer<T> };
    if (!allowed.includes(proof.kind)) return refuse(401, 'unauthenticated');
    const owner = this.store.owner();
    if (!owner) return refuse(404, 'no_mailbox');
    if (proof.challenge.mailboxId !== mailboxId) return refuse(401, 'unauthenticated');
    if (proof.challenge.requestDigest !== (await requestDigest(origin, mailboxPath(mailboxId, operation), data)))
      return refuse(401, 'unauthenticated');
    if (proof.kind === 'owner') {
      if (!(await verifyOwnerChallenge(owner.signingKey, proof.challenge, proof.signature))) return refuse(401, 'unauthenticated');
      return run({ kind: 'owner', challenge: proof.challenge }, data);
    }
    const grant = this.store.deviceGrant(proof.challenge.grantId);
    if (!grant?.deviceKey || !(await verifyDeviceChallenge(grant.deviceKey, proof.challenge, proof.signature)))
      return refuse(401, 'unauthenticated');
    return run({ kind: 'device', challenge: proof.challenge }, data);
  }

  /**
   * A writer's sealed submission: signed by its grant's bound device, sealed to exactly whom its assignment names, with
   * its body. Its attachments' chunks follow it (submissions/chunk), so only its body's frames are checked here.
   */
  private async submission(proof: CheckedProof, mailboxId: string, data: z.infer<typeof SUBMISSION_DATA_SCHEMA>): Promise<Outcome> {
    if (proof.kind !== 'device') return refuse(401, 'unauthenticated');
    const grant = this.store.deviceGrant(proof.challenge.grantId);
    const owner = this.store.owner()!;
    if (!grant?.deviceKey) return refuse(401, 'unauthenticated');
    if (data.envelope.attachments.length > 0 && !this.attachments) return refuse(422, 'attachments_unsupported');
    const envelope = await verifySubmissionEnvelope(data.envelope, grant.deviceKey);
    if (!envelope || envelope.context.mailboxId !== mailboxId || envelope.context.grantId !== grant.grantId)
      return refuse(422, 'invalid_message');
    const assignment = grant.scope.assignments.find((a) => a.assignmentId === envelope.context.assignmentId);
    if (!assignment || recipientsProblem(envelope, owner.encryptionKeyId, assignment)) return refuse(422, 'invalid_message');
    const frames = decodeFrames(data.body);
    if (!frames || !(await checkStreamFrames(envelope.body, frames))) return refuse(422, 'invalid_message');
    const verified = { envelope, digest: await submissionDigest(envelope), body: data.body, cipherBytes: submissionCipherBytes(envelope) };
    return envelope.attachments.length > 0
      ? this.store.openUpload(proof, verified, newId(), Date.now())
      : this.store.submit(proof, verified, Date.now());
  }

  /** A review decision: signed by the owner, or by an Editor grant's bound device, as the request's own proof says. */
  private async decision(proof: CheckedProof, mailboxId: string, data: z.infer<typeof DECISION_DATA_SCHEMA>): Promise<Outcome> {
    const owner = this.store.owner()!;
    const signerKey = proof.kind === 'owner' ? owner.signingKey : this.store.deviceGrant(proof.challenge.grantId)?.deviceKey;
    if (!signerKey) return refuse(401, 'unauthenticated');
    const envelope = await verifyDecisionEnvelope(data.envelope, signerKey);
    if (!envelope || envelope.context.mailboxId !== mailboxId) return refuse(422, 'invalid_message');
    const frames = decodeFrames(data.body);
    if (!frames || !(await checkStreamFrames(envelope.body, frames))) return refuse(422, 'invalid_message');
    return this.store.decide(
      proof,
      {
        envelope,
        digest: await decisionDigest(envelope),
        body: data.body,
        cipherBytes: submissionCipherBytes({ body: envelope.body, attachments: [], wraps: envelope.wraps })
      },
      Date.now()
    );
  }
}

/** A fresh challenge nonce: 32 random bytes. */
const nonce = () => toBase64Url(randomBytes(32));

/** What a wakeup socket carries through hibernation: where it was opened, when, and whose lease it is held for. */
interface WatchAttachment {
  origin: string;
  mailboxId: string;
  openedAt: number;
  /** The lease holder it is held for, once its first frame proved the owner; null until then. */
  holderId: string | null;
}

/** A wakeup socket's attachment; one without (never this mailbox's) reads as unanswered since the epoch, and is swept. */
function watcherOf(ws: WebSocket): WatchAttachment {
  const a = ws.deserializeAttachment() as Partial<WatchAttachment> | null;
  return {
    origin: typeof a?.origin === 'string' ? a.origin : '',
    mailboxId: typeof a?.mailboxId === 'string' ? a.mailboxId : '',
    openedAt: typeof a?.openedAt === 'number' ? a.openedAt : 0,
    holderId: typeof a?.holderId === 'string' ? a.holderId : null
  };
}

function sendWake(ws: WebSocket, seq: number): void {
  try {
    ws.send(JSON.stringify({ seq } satisfies WakeMessage));
  } catch {
    // Closing already: its consumer lists the inbox when it opens another.
  }
}

function closeWatcher(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed.
  }
}

/** Frames as bytes, or null when one is not canonical base64url (the schema already checked each one is). */
function decodeFrames(frames: readonly string[]): Bytes[] | null {
  const out: Bytes[] = [];
  for (const frame of frames) {
    const bytes = fromBase64Url(frame);
    if (!bytes) return null;
    out.push(bytes);
  }
  return out;
}

/** A store's outcome as the mailbox's HTTP answer. */
function mailboxResponse(outcome: Outcome): Response {
  if (outcome.ok) return mailboxJson(outcome.status, outcome.body);
  const { error, limit, retryAfter } = outcome;
  return mailboxJson(outcome.status, { error, ...(limit ? { limit } : {}) }, retryAfter ? { 'retry-after': String(retryAfter) } : {});
}
