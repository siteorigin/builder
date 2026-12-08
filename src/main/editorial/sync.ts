/**
 * The owner's sync of a project's contributor mailbox (#4341): one for each writable opening of the bound working
 * copy (keys.ts), and nothing for a copy of the folder. It takes the mailbox's consumer lease and renews it while the
 * project is open, holds the relay's wakeup socket for it (a nudge, never a message), and catches up by listing the
 * inbox from the start on every open, reconnect and nudge: the relay lists only what is still pending, in order, so
 * nothing is skipped and nothing needs a cursor kept between runs.
 *
 * Each message is verified against the owner's own records before anything is kept: the grant, its generation, that it
 * is not revoked or past its time, its device (the owner's registration and the device's claim, never the relay's
 * word), the brief of the assignment it answers, and every frame of every stream (openSubmission, openDecision). A
 * submission is staged (intake.ts: its pictures made safe, then its proposal, then its receipt), then the record of its
 * delivery, signed by the owner, and only once all of that is on the disk for good is the relay told it may let the
 * message go. Should the app stop anywhere before that, the message is still pending and is taken again; anywhere
 * after, what was kept is recognised and nothing is staged twice.
 *
 * An Editor's decision is kept the same way, against the submission it decides as its delivery record has it. The
 * owner's own decisions (replies to a writer) are sealed and kept before they are sent (staging.ts), and sent again as
 * those very bytes until the relay has them.
 *
 * A message that is not one to keep (a grant revoked, a device not the one bound, a frame that does not verify), or
 * that cannot be had (a chunk the relay no longer holds), is left at the relay, which lets it go when it lapses, and
 * the sync goes on with the next.
 *
 * The owner's word that has not reached the relay yet is sent on every pass until it has: a grant issued whose
 * registration's answer was lost (issueGrant), and a revocation made while the relay could not be reached.
 */
import { canonicalJson, fromBase64Url, newId, toBase64Url } from '@shared/editorial/bytes';
import { verifyGrantDevice } from '@shared/editorial/bootstrap';
import {
  decisionDigest,
  NO_ATTACHMENTS,
  openDecision,
  openSubmission,
  submissionDigest,
  verifyDecisionEnvelope
} from '@shared/editorial/envelope';
import { CONSUMER_LEASE_MS, type Lease, type MailboxMessage, type Receipt } from '@shared/editorial/mailbox';
import { signingKeyId } from '@shared/editorial/signatures';
import type { DecisionEnvelope, SubmissionEnvelope } from '@shared/editorial/wire';
import type { IncomingSubmission, IntakeResult } from './intake';
import { effectiveExpiry, generationOf, type EditorialAuthority, type EditorialKeyStore, type StoredGrant, type WorkingCopy } from './keys';
import { MailboxRequestError, type MailboxClient } from './mailbox-client';
import { EditorialConflictError, signDelivery, verifyDelivery, type Delivery, type EditorialStaging } from './staging';

/** How often the lease is renewed: well inside its minute (CONSUMER_LEASE_MS), so a slow request never loses it. */
export const RENEW_MS = 20_000;
/** How often the inbox is listed again with no nudge: a nudge lost on the way costs no more than this. */
export const RECONCILE_MS = 5 * 60_000;
/** The longest wait between tries after a failure. */
const MAX_BACKOFF_MS = 5 * 60_000;
/** The longest wait before the wakeup socket is opened again after it closed; a socket that lasted this long resets it. */
const MAX_WATCH_RETRY_MS = 60_000;
/** How long letting the lease go at stop may take before it is left to lapse. */
const RELEASE_MS = 5_000;
/** How many refused messages are remembered, so one is not fetched again each pass. */
const MAX_REFUSED = 1000;
/** How long a refused message is left alone before it is tried again: a refusal can be this machine's passing trouble. */
const REFUSED_RETRY_MS = 15 * 60_000;
/**
 * How much of the lease's minute is not counted on: the lease is held, here, until this long before the relay could
 * let it lapse, by this machine's monotonic clock from when it was asked for.
 */
const LEASE_MARGIN_MS = 15_000;

/** Something the sync did, for whoever acts on it: approving what it kept unattended, or showing it for review. */
export type SyncEvent =
  | { kind: 'holding' }
  | { kind: 'submission'; submissionId: string }
  | { kind: 'review'; submissionId: string; decisionId: string }
  /** The owner's reply reached the relay (#4345): the Review Inbox says so. */
  | { kind: 'sent'; decisionId: string }
  | { kind: 'refused'; seq: number; reason: string };

export interface MailboxSyncDeps {
  copy: WorkingCopy;
  keys: EditorialKeyStore;
  staging: EditorialStaging;
  /** Stage one opened submission (stageSubmission, with the app's spool and the media worker). */
  stage(incoming: IncomingSubmission): Promise<IntakeResult>;
  /** The relay client for the mailbox (createMailboxClient). */
  client(authority: EditorialAuthority): MailboxClient;
  /** Told when the lease is taken, and of each message kept and each refused. */
  event?(e: SyncEvent): void;
  now?: () => number;
  /** How long to wait before try `attempt` (from 1) after a failure; capped exponential with jitter by default. */
  backoff?: (attempt: number) => number;
  log?: (message: string) => void;
}

export interface MailboxSync {
  /** List the inbox (and send what is waiting to be sent) as soon as it can. */
  wake(): void;
  /** Stop: the socket closed, timers cleared, the lease let go (best-effort). Resolves once nothing more will run. */
  stop(): Promise<void>;
  /** Whether it holds the lease now: taken, and short of when the relay could let it lapse. */
  readonly holding: boolean;
  /**
   * Which unbroken hold of the lease this is, while it is held (null otherwise): renewals keep it, and a lease lost and
   * taken again is another. Work begun under one stops once it is no longer the one.
   */
  readonly period: number | null;
}

const defaultBackoff = (attempt: number) => {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 12));
  return base / 2 + Math.random() * (base / 2);
};

/** Thrown to give up on one message: it is left at the relay. */
class Refused extends Error {}
/** Thrown to stop at once, writing and acknowledging nothing more: the sync was stopped. */
class Stopped extends Error {}
/** Thrown when the lease was lost: everything stops until it is taken again. */
class LeaseLost extends Error {}
/** What the relay was about to be told it may let go is not kept here as it was: it stays at the relay. */
class NotKept extends Refused {}
/** Thrown when this folder no longer takes contributions from the mailbox: this opening's sync ends. */
class Ended extends Error {}

/** A refusal about one message (not the connection, nor the lease): that message is left, and the next taken. */
const aboutMessage = (e: unknown) =>
  e instanceof EditorialConflictError ||
  (e instanceof MailboxRequestError && (e.code === 'not_found' || e.code === 'invalid_message' || e.code === 'protocol'));

const frames = (b64: readonly string[]): Uint8Array[] =>
  b64.map((f) => {
    const bytes = fromBase64Url(f);
    if (!bytes) throw new Refused('A frame is not base64url.');
    return bytes;
  });

export function startMailboxSync(deps: MailboxSyncDeps): MailboxSync {
  const now = deps.now ?? Date.now;
  const backoff = deps.backoff ?? defaultBackoff;
  const log = deps.log ?? (() => undefined);
  /** One holder for this opening: a lease taken whose answer was lost is had again by asking again. */
  const holderId = newId();
  let stopped = false;
  /** The lease to act with while it is held; null once lost or let go. */
  let lease: Lease | null = null;
  /** The newest lease the relay gave, held or not: what is let go at stop. */
  let latest: Lease | null = null;
  /** Until when (performance.now()) the lease is surely still held at the relay. */
  let leaseUntil = 0;
  /** The hold the lease is in: a new one each time it is taken. */
  let holds = 0;
  let renewing = false;
  let client: MailboxClient | null = null;
  let socket: { close(): void } | null = null;
  let renewer: ReturnType<typeof setInterval> | null = null;
  let watchRetry: ReturnType<typeof setTimeout> | null = null;
  let watchFailures = 0;
  /** Wakes the loop's wait. */
  let poke: (() => void) | null = null;
  let wanted = true;
  /** Messages refused in this opening, each until when (Date.now()) it is left alone. */
  const refused = new Map<string, number>();
  /** Grant changes the relay refused for good in this opening: not asked again until the next. */
  const unsayable = new Set<string>();
  /** Replies the relay refused for good, in this opening: not sent again until the next. */
  const unsendable = new Set<string>();
  /**
   * Lease operations, one at a time: a renewal never races an acknowledgement with the token it replaces, nor the
   * lease being taken again.
   */
  let leaseQueue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
    const run = leaseQueue.then(f);
    leaseQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
  const withLease = <T>(f: (l: Lease) => Promise<T>): Promise<T> =>
    inTurn(() => {
      if (!lease || !client || !held()) throw new LeaseLost();
      return f(lease);
    });
  const live = () => {
    if (stopped) throw new Stopped();
  };
  const held = () => !!lease && performance.now() < leaseUntil;

  const wake = () => {
    wanted = true;
    poke?.();
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      t.unref?.();
      function done() {
        clearTimeout(t);
        if (poke === done) poke = null;
        resolve();
      }
      poke = done;
    });

  const closeSocket = () => {
    socket?.close();
    socket = null;
    if (watchRetry) clearTimeout(watchRetry);
    watchRetry = null;
  };
  const dropLease = () => {
    lease = null;
    closeSocket();
    if (renewer) clearInterval(renewer);
    renewer = null;
  };

  const lost = (e: unknown) => e instanceof MailboxRequestError && (e.code === 'stale_lease' || e.code === 'lease_held');
  /** The connection's or the relay's passing trouble: tried again on a later pass. */
  const passing = (e: MailboxRequestError) =>
    e.code === 'network' || e.code === 'rate_limited' || e.status === 401 || e.status === 429 || e.status >= 500;

  /**
   * Hold the wakeup socket for the lease. Closed for any reason while the lease is still held, it is opened again
   * after a wait that grows while sockets keep closing soon after they open, so a refused one is never opened in a loop.
   */
  const openWatch = (c: MailboxClient) => {
    if (!lease || socket || watchRetry || stopped) return;
    const opened = Date.now();
    const mine = c.watch(lease, {
      wake: () => wake(),
      closed: (code, reason) => {
        if (socket !== mine) return;
        socket = null;
        if (stopped || !lease) return;
        log(`editorial sync: wakeup socket closed (${code} ${reason})`);
        watchFailures = Date.now() - opened >= MAX_WATCH_RETRY_MS ? 0 : watchFailures + 1;
        const wait = Math.min(MAX_WATCH_RETRY_MS, 1000 * 2 ** Math.min(watchFailures, 6));
        watchRetry = setTimeout(() => {
          watchRetry = null;
          openWatch(c);
          // A nudge may have been missed while it was closed.
          wake();
        }, wait);
        watchRetry.unref?.();
      }
    });
    socket = mine;
  };

  /** Take the lease, renew it while it is held, and hold the wakeup socket for it. */
  const takeLease = (c: MailboxClient) =>
    inTurn(async () => {
      // Closed while it waited its turn: never taken.
      live();
      const taken = await c.acquireLease(holderId);
      latest = taken.lease;
      live();
      // Renewed at once: a lease this holder had already comes back with whatever time it had left, which is not known
      // here, and a renewal's time is.
      const asked = performance.now();
      const renewed = (await c.renewLease(taken.lease)).lease;
      latest = renewed;
      live();
      // Answered only once its time here was spent: not held, and taken again on the next pass.
      if (performance.now() >= asked + CONSUMER_LEASE_MS - LEASE_MARGIN_MS) throw new LeaseLost();
      lease = renewed;
      leaseUntil = asked + CONSUMER_LEASE_MS - LEASE_MARGIN_MS;
      const period = ++holds;
      const over = () => {
        // Only this hold's: a later one is left as it is.
        if (holds !== period) return;
        dropLease();
        wake();
      };
      renewer = setInterval(() => {
        // One renewal at a time: a slow one is never queued behind by more.
        if (renewing) return;
        renewing = true;
        void withLease(async (l) => {
          const at = performance.now();
          try {
            const next = (await c.renewLease(l)).lease;
            latest = next;
            if (holds !== period || !lease) return;
            // Renewed only after the hold could have lapsed at the relay: that hold is over, and the lease is taken again.
            if (performance.now() >= leaseUntil) return over();
            lease = next;
            leaseUntil = at + CONSUMER_LEASE_MS - LEASE_MARGIN_MS;
          } catch (e) {
            // Lost, or not known to be held: nothing more is acknowledged with it until it is taken again (by the same
            // holder, which has it back as it stands should the relay still hold it for this opening).
            log(`editorial sync: lease renewal failed: ${(e as Error).message}`);
            over();
          }
        })
          // Past its time before it could be renewed: taken again.
          .catch(over)
          .finally(() => (renewing = false));
      }, RENEW_MS);
      renewer.unref?.();
      openWatch(c);
      deps.event?.({ kind: 'holding' });
    });

  /** Fresh from the key store each time: a grant revoked or reissued meanwhile is seen at once. */
  const authorityNow = async (): Promise<EditorialAuthority> => {
    const a = await deps.keys.authority(deps.copy);
    if (!a) throw new Ended('This folder no longer takes contributions from the mailbox.');
    return a;
  };

  /**
   * The grant a message's signer names, checked against the owner's records and the signer's own proof: at its current
   * generation, or one a reissue replaced (generationOf), whose work is taken in for review only.
   */
  const checkSigner = async (
    a: EditorialAuthority,
    msg: MailboxMessage,
    grantId: string,
    generation: number,
    deviceKeyId: string
  ): Promise<{ grant: StoredGrant; deviceKey: string }> => {
    const held = a.grants.find((g) => g.registration.header.grant.grantId === grantId);
    const grant = held ? generationOf(held, generation) : null;
    if (!held || !grant)
      throw new Refused('The message is from a grant this project did not issue, or a generation of it it no longer keeps.');
    if (grant.revoked) throw new Refused('The message is from a grant that was revoked.');
    if (!msg.signer || canonicalJson(msg.signer.registration) !== canonicalJson(grant.registration))
      throw new Refused('The message’s signer is not the grant as the owner registered it.');
    const proved = await verifyGrantDevice(a.owner.signing.publicKey, a.mailboxId, msg.signer.registration, msg.signer.claim);
    if (!proved) throw new Refused('The signer’s device claim does not verify.');
    if ((await signingKeyId(proved.deviceKey)) !== deviceKeyId) throw new Refused('The message was signed by another device.');
    if (grant.deviceKey && grant.deviceKey !== proved.deviceKey) throw new Refused('The grant is bound to another device.');
    let kept = grant;
    if (!grant.deviceKey) {
      live();
      // The device that claimed it, kept for good: on the grant, or on the replaced generation it keeps.
      const claimedBefore = msg.signer.claim.claim.challengeExpiresAt;
      const current = held.registration.header.grant.generation;
      const updated = await deps.keys.updateGrant(deps.copy, grantId, current, (g) => {
        const at = current === generation ? g : g.retired?.find((r) => r.registration.header.grant.generation === generation);
        if (!at || at.deviceKey) return;
        at.deviceKey = proved.deviceKey;
        at.claimedBefore = claimedBefore;
      });
      const now = generationOf(updated, generation);
      if (!now || now.deviceKey !== proved.deviceKey) throw new Refused('The grant is bound to another device.');
      // Revoked while its device was being kept: refused as any revoked grant's message is.
      if (now.revoked) throw new Refused('The message is from a grant that was revoked.');
      kept = now;
    }
    // Accepted by the relay while the grant still held: by the relay's clock, as early as the claim could have been.
    if (msg.receipt.acceptedAt >= effectiveExpiry(kept)) throw new Refused('The message came after its grant lapsed.');
    return { grant: kept, deviceKey: proved.deviceKey };
  };

  const sameReceipt = (a: Receipt, b: Receipt) =>
    a.kind === b.kind && a.messageId === b.messageId && a.digest === b.digest && a.seq === b.seq;

  /**
   * Keep the owner's signed record of a delivery, on the disk for good. One kept before (the app stopped before the
   * relay was told) must still bear the owner's signature: a record whose signature no longer holds is never let stand
   * for the delivery, and the message is left at the relay.
   */
  /** Keep a delivery's signed record, and give back the one kept (an earlier one of the same delivery stands). */
  const keepDelivery = async (a: EditorialAuthority, record: Delivery): Promise<Delivery> => {
    live();
    let kept = record;
    if ((await deps.staging.putDelivery(record)) === 'already') {
      const was = await deps.staging.delivery({ mailboxId: record.mailboxId, kind: record.relay.kind, messageId: record.relay.messageId });
      if (!was || !(await verifyDelivery(a.owner.signing.publicKey, was))) throw new Refused('The record of this delivery is damaged.');
      kept = was;
    }
    await deps.staging.settle();
    return kept;
  };

  /**
   * Whether a submission is still kept as its signed record says: the folder still this mailbox's, the record still
   * the one signed, and the staged files still those it signed for.
   */
  const stillKept = (mailboxId: string, r: Receipt, submissionId: string, record: Delivery) => async () => {
    if ((await authorityNow()).mailboxId !== mailboxId) return false;
    const now = await deps.staging.delivery({ mailboxId, kind: 'submission', messageId: r.messageId });
    if (!now?.staged || canonicalJson(now) !== canonicalJson(record)) return false;
    const files = await deps.staging.stagedFiles({ mailboxId, submissionId, payloadDigest: r.digest });
    return !!files && files.proposal === now.staged.proposal && canonicalJson(files.media) === canonicalJson(now.staged.media);
  };

  const takeSubmission = async (c: MailboxClient, r: Receipt) => {
    const msg = await c.fetchMessage(r.seq);
    if (!sameReceipt(msg.receipt, r) || msg.envelope.context.kind !== 'submission') throw new Refused('The relay sent another message.');
    const envelope = msg.envelope as SubmissionEnvelope;
    const { context } = envelope;
    if (context.submissionId !== r.messageId || (await submissionDigest(envelope)) !== r.digest)
      throw new Refused('The message is not the one its receipt names.');
    const a = await authorityNow();
    if (context.mailboxId !== a.mailboxId) throw new Refused('The message is for another mailbox.');
    const { grant, deviceKey } = await checkSigner(a, msg, context.grantId, context.generation, context.deviceKeyId);
    const brief = grant.briefs.find((b) => b.assignmentId === context.assignmentId);
    if (!brief) throw new Refused('The submission answers an assignment its grant was not given.');
    // Refused before a chunk is fetched: the grant never took attached pictures.
    if (envelope.attachments.length && !grant.registration.header.grant.allowAttachments) throw new Refused(NO_ATTACHMENTS);
    // Kept and signed for before, and only the relay not told (its answer lost): the owner's record says what was kept,
    // and the files are still exactly that. Nothing is fetched or made again.
    const before = await deps.staging.delivery({ mailboxId: a.mailboxId, kind: 'submission', messageId: r.messageId });
    if (before && before.relay.digest === r.digest && before.staged && (await verifyDelivery(a.owner.signing.publicKey, before))) {
      const kept = stillKept(a.mailboxId, r, context.submissionId, before);
      if (await kept()) {
        live();
        await deps.staging.settle();
        // Kept for good, as it was signed for: the project's to act on whatever becomes of telling the relay.
        deps.event?.({ kind: 'submission', submissionId: context.submissionId });
        try {
          // Asked again right before the relay is told: still this folder's to take, and still what was signed for.
          await acknowledge(c, r, kept);
          return;
        } catch (e) {
          // Not kept as it was any more: taken in again, as any delivery is.
          if (!(e instanceof NotKept)) throw e;
        }
      }
    }
    // Exactly the chunks its signed envelope describes, each fetched by its place: openSubmission checks every frame.
    const attachments: Uint8Array[][] = [];
    for (const d of envelope.attachments) {
      const got: Uint8Array[] = [];
      for (let index = 0; index < d.totalChunks; index++) {
        live();
        got.push(await c.chunk(r.seq, d.attachmentId, index));
      }
      attachments.push(got);
    }
    const opened = await openSubmission(
      { envelope, body: frames(msg.body), attachments },
      { mailboxId: a.mailboxId, grant: grant.registration.header.grant, deviceKey, ownerKeyId: a.owner.encryptionKeyId, brief },
      { recipient: { kind: 'owner', keyId: a.owner.encryptionKeyId }, keyPair: a.owner.encryption }
    );
    if (!opened.ok) throw new Refused(opened.problem);
    live();
    const staged = await deps.stage({
      context,
      payloadDigest: r.digest,
      brief,
      body: opened.value.body,
      attachments: opened.value.attachments.map((p) => ({
        attachmentId: p.attachmentId,
        chunks: (async function* () {
          yield p.bytes;
        })()
      }))
    });
    if (staged.status === 'paused') throw new Ended('This folder no longer takes contributions from the mailbox.');
    if (staged.status === 'refused') throw new Refused(staged.reason);
    if (staged.status === 'conflict') throw new Refused('This submission was staged already, with other content.');
    // Signed for as read back, and only when what was read back is what intake made of this delivery: a file changed
    // between the two is never signed for.
    const files = await deps.staging.stagedFiles(staged.receipt);
    if (!files) throw new Error('The staged submission could not be read back.');
    if (canonicalJson(files.kept) !== canonicalJson(staged.proposal)) throw new Refused('The staged submission changed as it was kept.');
    const record = await keepDelivery(
      a,
      await signDelivery(a.owner.signing, {
        mailboxId: a.mailboxId,
        relay: { kind: 'submission', messageId: r.messageId, digest: r.digest, seq: r.seq, acceptedAt: r.acceptedAt },
        submissionId: context.submissionId,
        envelope,
        signer: msg.signer,
        staged: { proposal: files.proposal, media: files.media },
        review: null,
        at: now()
      })
    );
    // Kept for good: whatever becomes of telling the relay, it is the project's to act on now.
    deps.event?.({ kind: 'submission', submissionId: context.submissionId });
    await acknowledge(c, r, stillKept(a.mailboxId, r, context.submissionId, record));
  };

  const takeDecision = async (c: MailboxClient, r: Receipt) => {
    const msg = await c.fetchMessage(r.seq);
    if (!sameReceipt(msg.receipt, r) || msg.envelope.context.kind !== 'decision') throw new Refused('The relay sent another message.');
    const envelope = msg.envelope as DecisionEnvelope;
    const { context } = envelope;
    if (context.decisionId !== r.messageId || (await decisionDigest(envelope)) !== r.digest)
      throw new Refused('The message is not the one its receipt names.');
    const a = await authorityNow();
    if (context.mailboxId !== a.mailboxId) throw new Refused('The message is for another mailbox.');
    const submissionId = context.subject.submissionId;
    if (context.signer.kind === 'owner') {
      // The owner's own reply, as the relay keeps it for the writer: once it is the owner's, it is known to be sent.
      if (!(await verifyDecisionEnvelope(envelope, a.owner.signing.publicKey))) throw new Refused('The owner’s decision does not verify.');
      const reply = await deps.staging.reply({ mailboxId: a.mailboxId, submissionId });
      live();
      if (
        reply?.envelope.context.decisionId === context.decisionId &&
        !(await deps.staging.sent({ mailboxId: a.mailboxId, decisionId: context.decisionId }))
      ) {
        await deps.staging.putSent({ mailboxId: a.mailboxId, decisionId: context.decisionId, seq: r.seq, digest: r.digest, at: now() });
        deps.event?.({ kind: 'sent', decisionId: context.decisionId });
      }
      await acknowledge(c, r);
      return;
    }
    const signer = context.signer;
    const { grant: editor, deviceKey } = await checkSigner(a, msg, signer.grantId, signer.generation, signer.deviceKeyId);
    if (editor.registration.header.grant.role !== 'editor') throw new Refused('Only an Editor decides another writer’s submission.');
    // The submission it decides, as its own delivery was verified and kept: until that is here, it waits.
    const subject = await deps.staging.delivery({ mailboxId: a.mailboxId, kind: 'submission', messageId: submissionId });
    if (!subject || !(await verifyDelivery(a.owner.signing.publicKey, subject))) return;
    const subjectEnvelope = subject.envelope as SubmissionEnvelope;
    const writer = a.grants.find(
      (g) =>
        g.registration.header.grant.grantId === subjectEnvelope.context.grantId &&
        g.registration.header.grant.generation === subjectEnvelope.context.generation
    );
    if (!writer) throw new Refused('The submission it decides is from a grant this project no longer holds.');
    const opened = await openDecision(
      { envelope, body: frames(msg.body) },
      {
        mailboxId: a.mailboxId,
        signerKey: deviceKey,
        subject: subjectEnvelope,
        ownerSigningKeyId: await signingKeyId(a.owner.signing.publicKey),
        ownerKeyId: a.owner.encryptionKeyId,
        subjectGrant: writer.registration.header.grant,
        signerGrant: editor.registration.header.grant
      },
      { recipient: { kind: 'owner', keyId: a.owner.encryptionKeyId }, keyPair: a.owner.encryption }
    );
    if (!opened.ok) throw new Refused(opened.problem);
    await keepDelivery(
      a,
      await signDelivery(a.owner.signing, {
        mailboxId: a.mailboxId,
        relay: { kind: 'decision', messageId: r.messageId, digest: r.digest, seq: r.seq, acceptedAt: r.acceptedAt },
        submissionId,
        envelope,
        signer: msg.signer,
        staged: null,
        review: opened.value.body,
        at: now()
      })
    );
    deps.event?.({ kind: 'review', submissionId, decisionId: context.decisionId });
    await acknowledge(c, r);
  };

  /**
   * Tell the relay it may let a message go. `kept`, when given, is asked in turn with the lease's other requests, right
   * before the relay is told: what it lets go must still be kept here (NotKept otherwise).
   */
  const acknowledge = (c: MailboxClient, r: Receipt, kept?: () => Promise<boolean>) => {
    live();
    return withLease(async (l) => {
      if (kept && !(await kept())) throw new NotKept('The staged submission is no longer as it was kept.');
      if (!held()) throw new LeaseLost();
      return c.ack(l, r);
    }).catch((e: unknown) => {
      // Acknowledged already (an answer lost on the way): done.
      if (e instanceof MailboxRequestError && e.code === 'not_pending') return;
      if (lost(e)) {
        dropLease();
        throw new LeaseLost();
      }
      throw e;
    });
  };

  /** Every pending message, in order, from the start. */
  const drain = async (c: MailboxClient) => {
    let after = 0;
    for (;;) {
      if (stopped || !held()) return;
      const page = await c.list(after);
      for (const r of page.items) {
        if (stopped || !held()) return;
        const key = `${r.kind}:${r.messageId}:${r.digest}`;
        if ((refused.get(key) ?? 0) > Date.now()) continue;
        try {
          await (r.kind === 'submission' ? takeSubmission(c, r) : takeDecision(c, r));
        } catch (e) {
          // The connection's trouble is never the message's, whatever it looked like.
          if (e instanceof MailboxRequestError && passing(e)) throw e;
          if (!(e instanceof Refused) && !aboutMessage(e)) throw e;
          const reason = (e as Error).message;
          refused.delete(key);
          if (refused.size >= MAX_REFUSED) refused.delete(refused.keys().next().value!);
          refused.set(key, Date.now() + REFUSED_RETRY_MS);
          log(`editorial sync: message ${r.seq} left at the relay: ${reason}`);
          deps.event?.({ kind: 'refused', seq: r.seq, reason });
        }
      }
      if (!page.items.length || page.next <= after) return;
      after = page.next;
    }
  };

  /** Send the owner's replies the relay does not have yet, as the very bytes kept. One that fails waits for the next pass. */
  const sendReplies = async (c: MailboxClient, mailboxId: string) => {
    const waiting = [];
    for (const reply of await deps.staging.replies()) {
      const decisionId = reply.envelope.context.decisionId;
      if (reply.mailboxId === mailboxId && !unsendable.has(decisionId) && !(await deps.staging.sent({ mailboxId, decisionId })))
        waiting.push(reply);
    }
    if (!waiting.length) return;
    // On the disk for good before the relay has it: a reply sent and then lost to a power cut would be sealed again,
    // as another decision.
    await deps.staging.settleReplies();
    for (const reply of waiting) {
      if (stopped) return;
      if (await deps.staging.sent({ mailboxId, decisionId: reply.envelope.context.decisionId })) continue;
      if (stopped) return;
      const decisionId = reply.envelope.context.decisionId;
      try {
        const receipt = await c.decide(reply.envelope, reply.body);
        if (receipt.messageId !== decisionId || receipt.digest !== (await decisionDigest(reply.envelope)))
          throw new MailboxRequestError('protocol', 200, 'The relay’s receipt is for another decision.');
        live();
        await deps.staging.putSent({ mailboxId, decisionId, seq: receipt.seq, digest: receipt.digest, at: now() });
        deps.event?.({ kind: 'sent', decisionId });
      } catch (e) {
        if (e instanceof Stopped) return;
        log(`editorial sync: a reply was not sent: ${(e as Error).message}`);
        if (!(e instanceof MailboxRequestError)) continue;
        // The connection's or the relay's passing trouble (too many for now, a challenge lapsed or crowded out): the rest
        // wait for the next pass, which intake never waits on.
        if (passing(e)) return;
        // Too large for what this hour has left: this one waits, a smaller one may go.
        if (e.code === 'quota_exceeded') continue;
        // One the relay will never take (its submission long gone) is not asked again in this opening.
        if (e.status >= 400 && e.status < 500) unsendable.add(decisionId);
      }
    }
  };

  /**
   * The owner's word on grants the relay has not had yet: registrations whose answer was lost, and revocations. Needs
   * only the owner's proof, never the lease, so another opening consuming the mailbox holds none of it up.
   */
  const reconcileGrants = async (c: MailboxClient, a: EditorialAuthority) => {
    for (const g of a.grants) {
      if (stopped) return;
      const { grantId, generation } = g.registration.header.grant;
      const key = `${grantId}/${generation}/${g.revoked ? 'revoke' : 'register'}`;
      if (unsayable.has(key)) continue;
      try {
        if (g.revoked && !g.revokeConfirmed) {
          live();
          await c.revoke({ grantId, generation }).catch((e: unknown) => {
            // A later generation is live at the relay: this one is out of use there already.
            if (e instanceof MailboxRequestError && e.code === 'generation') return;
            throw e;
          });
          live();
          await deps.keys.updateGrant(deps.copy, grantId, generation, (x) => void (x.revokeConfirmed = true));
        } else if (!g.revoked && g.unregistered) {
          live();
          await c.register({ registration: g.registration, sealed: g.unregistered });
          live();
          // Only the very registration sent: one issued again meanwhile stays waiting for its own.
          await deps.keys.updateGrant(deps.copy, grantId, generation, (x) => {
            if (canonicalJson(x.registration) === canonicalJson(g.registration)) delete x.unregistered;
          });
        }
      } catch (e) {
        if (e instanceof Stopped) return;
        log(`editorial sync: the relay was not told of grant ${grantId} yet: ${(e as Error).message}`);
        // Refused for good (an invitation that lapsed while it waited, a generation another replaced): not asked again
        // in this opening.
        // A quota full for now (pending submissions) is passing too.
        if (e instanceof MailboxRequestError && !passing(e) && e.code !== 'quota_exceeded' && e.status >= 400 && e.status < 500)
          unsayable.add(key);
      }
    }
  };

  const loop = async () => {
    let failures = 0;
    while (!stopped) {
      try {
        // Before anything is read: a wake while this pass reads is another pass.
        wanted = false;
        const a = await authorityNow();
        live();
        client ??= deps.client(a);
        if (!a.provisioned) {
          await client.create(toBase64Url(a.owner.encryption.publicKey));
          live();
          await deps.keys.markProvisioned(deps.copy);
        }
        await reconcileGrants(client, a);
        live();
        if (!held()) {
          dropLease();
          await takeLease(client);
        } else openWatch(client);
        await drain(client);
        await sendReplies(client, a.mailboxId);
        failures = 0;
        if (!wanted && !stopped) await sleep(RECONCILE_MS);
      } catch (e) {
        if (stopped || e instanceof Stopped) return;
        if (e instanceof Ended) {
          // The folder stopped consuming the mailbox: nothing more to do in this opening.
          log(`editorial sync: stopped: ${e.message}`);
          return;
        }
        if (lost(e) || e instanceof LeaseLost) dropLease();
        failures++;
        log(`editorial sync: ${(e as Error).message}`);
        await sleep(e instanceof MailboxRequestError && e.retryAfterMs ? e.retryAfterMs : backoff(failures));
      }
    }
  };

  /** Let the newest lease go, once nothing can renew it any more, within RELEASE_MS. */
  const release = async () => {
    dropLease();
    await leaseQueue;
    dropLease();
    const held = latest;
    latest = null;
    if (!held || !client) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      client.releaseLease(held).catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RELEASE_MS);
        timer.unref?.();
      })
    ]);
    if (timer) clearTimeout(timer);
  };

  // However the loop ends (stopped, or the folder no longer consuming the mailbox), nothing it started outlives it.
  // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise its callback returns
  const running = loop().finally(() => {
    stopped = true;
    poke?.();
    return release();
  });
  let stopping: Promise<void> | null = null;
  return {
    wake,
    get holding() {
      return held();
    },
    get period() {
      return held() ? holds : null;
    },
    stop() {
      stopping ??= (async () => {
        stopped = true;
        poke?.();
        dropLease();
        // Let go at once, so another opening can take it without waiting the minute out.
        await running.catch(() => undefined);
      })();
      return stopping;
    }
  };
}
