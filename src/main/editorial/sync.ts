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
 * A message that is not one to keep (a grant revoked, a device not the one bound, a frame that does not verify) is
 * left at the relay, which lets it go when it lapses, and the sync goes on with the next.
 */
import { fromBase64Url, toBase64Url } from '@shared/editorial/bytes';
import { verifyGrantDevice } from '@shared/editorial/bootstrap';
import { decisionDigest, openDecision, openSubmission, submissionDigest, verifyDecisionEnvelope } from '@shared/editorial/envelope';
import type { Lease, MailboxMessage, Receipt } from '@shared/editorial/mailbox';
import { signingKeyId } from '@shared/editorial/signatures';
import { canonicalJson } from '@shared/editorial/bytes';
import { newId } from '@shared/editorial/bytes';
import type { DecisionEnvelope, SubmissionEnvelope } from '@shared/editorial/wire';
import type { IncomingSubmission, IntakeResult } from './intake';
import { effectiveExpiry, type EditorialAuthority, type EditorialKeyStore, type StoredGrant, type WorkingCopy } from './keys';
import { MailboxRequestError, type MailboxClient } from './mailbox-client';
import { signDelivery, verifyDelivery, type EditorialStaging } from './staging';

/** How often the lease is renewed: well inside its minute (CONSUMER_LEASE_MS), so a slow request never loses it. */
export const RENEW_MS = 20_000;
/** How often the inbox is listed again with no nudge: a nudge lost on the way costs no more than this. */
export const RECONCILE_MS = 5 * 60_000;
/** The longest wait between tries after a failure. */
const MAX_BACKOFF_MS = 5 * 60_000;
/** How many refused messages are remembered, so one is not fetched again each pass. */
const MAX_REFUSED = 1000;

/** Something the sync kept, for whoever acts on it: approving it unattended, or showing it for review. */
export type SyncEvent =
  | { kind: 'submission'; submissionId: string }
  | { kind: 'review'; submissionId: string; decisionId: string }
  | { kind: 'refused'; seq: number; reason: string };

export interface MailboxSyncDeps {
  copy: WorkingCopy;
  keys: EditorialKeyStore;
  staging: EditorialStaging;
  /** Stage one opened submission (stageSubmission, with the app's spool and the media worker). */
  stage(incoming: IncomingSubmission): Promise<IntakeResult>;
  /** The relay client for the mailbox (createMailboxClient). */
  client(authority: EditorialAuthority): MailboxClient;
  /** Told of each message kept, and each refused. */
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
  /** Whether it holds the lease now. */
  readonly holding: boolean;
}

const defaultBackoff = (attempt: number) => {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 12));
  return base / 2 + Math.random() * (base / 2);
};

/** Thrown to give up on one message: it is left at the relay. */
class Refused extends Error {}
/** Thrown when the lease was lost: everything stops until it is taken again. */
class LeaseLost extends Error {}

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
  let stopped = false;
  let lease: Lease | null = null;
  let client: MailboxClient | null = null;
  let socket: { close(): void } | null = null;
  let renewer: ReturnType<typeof setInterval> | null = null;
  /** Wakes the loop's wait. */
  let poke: (() => void) | null = null;
  let wanted = true;
  const refused = new Map<string, string>();
  /** Lease operations, one at a time: a renewal never races an acknowledgement with the token it replaces. */
  let leaseQueue: Promise<unknown> = Promise.resolve();
  const withLease = <T>(f: (l: Lease) => Promise<T>): Promise<T> => {
    const run = leaseQueue.then(() => {
      if (!lease || !client) throw new LeaseLost();
      return f(lease);
    });
    leaseQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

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

  const dropLease = () => {
    lease = null;
    socket?.close();
    socket = null;
    if (renewer) clearInterval(renewer);
    renewer = null;
  };

  const lost = (e: unknown) => e instanceof MailboxRequestError && (e.code === 'stale_lease' || e.code === 'lease_held');

  /** Take the lease, renew it while it is held, and hold the wakeup socket for it. */
  const takeLease = async (c: MailboxClient) => {
    const taken = await c.acquireLease(newId());
    lease = taken.lease;
    renewer = setInterval(() => {
      void withLease(async (l) => {
        try {
          lease = (await c.renewLease(l)).lease;
        } catch (e) {
          // Lost, or not known to be held: nothing more is acknowledged with it until it is taken again.
          log(`editorial sync: lease renewal failed: ${(e as Error).message}`);
          dropLease();
          wake();
        }
      }).catch(() => undefined);
    }, RENEW_MS);
    renewer.unref?.();
    const held = lease;
    socket = c.watch(held, {
      wake: () => wake(),
      closed: (code, reason) => {
        if (stopped || lease?.holderId !== held.holderId) return;
        log(`editorial sync: wakeup socket closed (${code} ${reason})`);
        socket = null;
        // Opened again on the next pass, after a wait so a socket refused at once is not opened in a loop.
        wake();
      }
    });
  };

  /** Fresh from the key store each time: a grant revoked or reissued meanwhile is seen at once. */
  const authorityNow = async (): Promise<EditorialAuthority> => {
    const a = await deps.keys.authority(deps.copy);
    if (!a) throw new Refused('This folder no longer takes contributions from the mailbox.');
    return a;
  };

  /** The grant a message's signer names, checked against the owner's records and the signer's own proof. */
  const checkSigner = async (
    a: EditorialAuthority,
    msg: MailboxMessage,
    grantId: string,
    generation: number,
    deviceKeyId: string
  ): Promise<{ grant: StoredGrant; deviceKey: string }> => {
    const grant = a.grants.find((g) => g.registration.header.grant.grantId === grantId);
    if (!grant || grant.registration.header.grant.generation !== generation)
      throw new Refused('The message is from a grant this project did not issue, or a generation of it since replaced.');
    if (grant.revoked) throw new Refused('The message is from a grant that was revoked.');
    if (!msg.signer || canonicalJson(msg.signer.registration) !== canonicalJson(grant.registration))
      throw new Refused('The message’s signer is not the grant as the owner registered it.');
    const proved = await verifyGrantDevice(a.owner.signing.publicKey, a.mailboxId, msg.signer.registration, msg.signer.claim);
    if (!proved) throw new Refused('The signer’s device claim does not verify.');
    if ((await signingKeyId(proved.deviceKey)) !== deviceKeyId) throw new Refused('The message was signed by another device.');
    if (grant.deviceKey && grant.deviceKey !== proved.deviceKey) throw new Refused('The grant is bound to another device.');
    let kept = grant;
    if (!grant.deviceKey)
      kept = await deps.keys.updateGrant(deps.copy, grantId, generation, (g) => {
        g.deviceKey = proved.deviceKey;
        g.claimedBefore = msg.signer!.claim.claim.challengeExpiresAt;
      });
    // Accepted by the relay while the grant still held: by the relay's clock, as early as the claim could have been.
    if (msg.receipt.acceptedAt >= effectiveExpiry(kept)) throw new Refused('The message came after its grant lapsed.');
    return { grant: kept, deviceKey: proved.deviceKey };
  };

  const sameReceipt = (a: Receipt, b: Receipt) =>
    a.kind === b.kind && a.messageId === b.messageId && a.digest === b.digest && a.seq === b.seq;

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
    // Exactly the chunks its signed envelope describes, each fetched by its place: openSubmission checks every frame.
    const attachments: Uint8Array[][] = [];
    for (const d of envelope.attachments) {
      const got: Uint8Array[] = [];
      for (let index = 0; index < d.totalChunks; index++) got.push(await c.chunk(r.seq, d.attachmentId, index));
      attachments.push(got);
    }
    const opened = await openSubmission(
      { envelope, body: frames(msg.body), attachments },
      { mailboxId: a.mailboxId, grant: grant.registration.header.grant, deviceKey, ownerKeyId: a.owner.encryptionKeyId, brief },
      { recipient: { kind: 'owner', keyId: a.owner.encryptionKeyId }, keyPair: a.owner.encryption }
    );
    if (!opened.ok) throw new Refused(opened.problem);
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
    if (staged.status === 'paused') {
      wanted = false;
      throw new Refused('This folder no longer takes contributions from the mailbox.');
    }
    if (staged.status === 'refused') throw new Refused(staged.reason);
    if (staged.status === 'conflict') throw new Refused('This submission was staged already, with other content.');
    const files = await deps.staging.stagedFiles(staged.receipt);
    if (!files) throw new Error('The staged submission could not be read back.');
    await deps.staging.putDelivery(
      await signDelivery(a.owner.signing, {
        mailboxId: a.mailboxId,
        relay: { kind: 'submission', messageId: r.messageId, digest: r.digest, seq: r.seq, acceptedAt: r.acceptedAt },
        submissionId: context.submissionId,
        envelope,
        signer: msg.signer,
        staged: files,
        review: null,
        at: now()
      })
    );
    await deps.staging.settle();
    await acknowledge(c, r);
    deps.event?.({ kind: 'submission', submissionId: context.submissionId });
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
      if (reply?.envelope.context.decisionId === context.decisionId)
        await deps.staging.putSent({ mailboxId: a.mailboxId, decisionId: context.decisionId, seq: r.seq, digest: r.digest, at: now() });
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
    await deps.staging.putDelivery(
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
    await deps.staging.settle();
    await acknowledge(c, r);
    deps.event?.({ kind: 'review', submissionId, decisionId: context.decisionId });
  };

  const acknowledge = (c: MailboxClient, r: Receipt) =>
    withLease((l) => c.ack(l, r)).catch((e: unknown) => {
      if (lost(e)) {
        dropLease();
        throw new LeaseLost();
      }
      throw e;
    });

  /** Every pending message, in order, from the start. */
  const drain = async (c: MailboxClient) => {
    let after = 0;
    for (;;) {
      if (stopped || !lease) return;
      const page = await c.list(after);
      for (const r of page.items) {
        if (stopped || !lease) return;
        const key = `${r.kind}:${r.messageId}:${r.digest}`;
        if (refused.has(key)) continue;
        try {
          await (r.kind === 'submission' ? takeSubmission(c, r) : takeDecision(c, r));
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
          if (refused.size >= MAX_REFUSED) refused.delete(refused.keys().next().value!);
          refused.set(key, e.message);
          log(`editorial sync: message ${r.seq} left at the relay: ${e.message}`);
          deps.event?.({ kind: 'refused', seq: r.seq, reason: e.message });
          if (!wanted) return;
        }
      }
      if (!page.items.length || page.next <= after) return;
      after = page.next;
    }
  };

  /** Send the owner's replies the relay does not have yet, as the very bytes kept. */
  const sendReplies = async (c: MailboxClient, mailboxId: string) => {
    for (const reply of await deps.staging.replies()) {
      if (stopped) return;
      const decisionId = reply.envelope.context.decisionId;
      if (reply.mailboxId !== mailboxId || (await deps.staging.sent({ mailboxId, decisionId }))) continue;
      try {
        const receipt = await c.decide(reply.envelope, reply.body);
        await deps.staging.putSent({ mailboxId, decisionId, seq: receipt.seq, digest: receipt.digest, at: now() });
      } catch (e) {
        // One the relay will never take (its submission long gone) is left as it is; anything else is tried again later.
        if (e instanceof MailboxRequestError && e.status >= 400 && e.status < 500 && e.code !== 'rate_limited') {
          log(`editorial sync: a reply was refused: ${e.code}`);
          continue;
        }
        throw e;
      }
    }
  };

  const loop = async () => {
    let failures = 0;
    while (!stopped) {
      try {
        const a = await authorityNow();
        client ??= deps.client(a);
        if (!a.provisioned) {
          await client.create(toBase64Url(a.owner.encryption.publicKey));
          await deps.keys.markProvisioned(deps.copy);
        }
        if (!lease) await takeLease(client);
        else if (!socket) {
          const held = lease;
          socket = client.watch(held, {
            wake: () => wake(),
            closed: () => {
              if (!stopped && lease?.holderId === held.holderId) socket = null;
            }
          });
        }
        wanted = false;
        await sendReplies(client, a.mailboxId);
        await drain(client);
        failures = 0;
        if (!wanted && !stopped) await sleep(RECONCILE_MS);
      } catch (e) {
        if (stopped) return;
        if (e instanceof Refused) {
          // The folder stopped consuming the mailbox: nothing more to do in this opening.
          log(`editorial sync: stopped: ${e.message}`);
          return;
        }
        if (lost(e)) dropLease();
        failures++;
        log(`editorial sync: ${(e as Error).message}`);
        await sleep(e instanceof MailboxRequestError && e.retryAfterMs ? e.retryAfterMs : backoff(failures));
      }
    }
  };

  const running = loop();
  return {
    wake,
    get holding() {
      return !!lease;
    },
    async stop() {
      if (stopped) return running;
      stopped = true;
      poke?.();
      const held = lease;
      const c = client;
      dropLease();
      await running.catch(() => undefined);
      // Let go at once, so another opening can take it without waiting the minute out.
      if (held && c) {
        lease = held;
        await withLease((l) => c.releaseLease(l)).catch(() => undefined);
        lease = null;
      }
    }
  };
}
