import { DECISION_BODY_SCHEMA } from '../../src/shared/editorial/briefs';
import { digest64, fromBase64Url, toBase64Url } from '../../src/shared/editorial/bytes';
import { decisionDigest, sealDecision } from '../../src/shared/editorial/envelope';
import { importHpkePrivateKey } from '../../src/shared/editorial/hpke';
import { EDITORIAL_VERSION, type ReviewDecision } from '../../src/shared/editorial/limits';
import { CHUNK_RESPONSE_SCHEMA, MAX_PAGE_ITEMS, MESSAGE_SCHEMA, PAGE_SCHEMA, RECEIPT_SCHEMA } from '../../src/shared/editorial/mailbox';
import { transient, type Failure, type MailboxClient } from './api';
import {
  all,
  get,
  installDecision,
  keepReview,
  update,
  type GrantRecord,
  type ReviewDecisionRecord,
  type ReviewPhotoRecord,
  type ReviewRecord
} from './db';
import { deviceIdentity } from './outbox';
import { openForReview } from './review-open';

/**
 * An Editor's review queue. The mailbox lists, for an Editor's link, the submissions still waiting for the site owner
 * that were sealed to it (`review/*`). Each is fetched, checked and opened once (review-open.ts) and kept in this
 * browser with its photos, so it can be read and compared with later revisions after the owner's Builder has
 * collected it. The Editor decides on one revision at a time: the decision names that revision's exact envelope
 * digest, so a later edit by the writer is a new submission that the decision does not cover, and it is sealed to the
 * site owner and to the writer, whatever was decided.
 */

/**
 * Whether a link reviews: an Editor's that was given other writers' briefs to review. An Editor given none (Builder's
 * Contributors dialog issues those, #4344) writes its own assignments, as an Author does, and lands on them.
 */
export const reviews = (grant: GrantRecord): boolean =>
  grant.invitation.grant.scope.role === 'editor' && grant.invitation.reviewing.length > 0;

export const reviewKey = (grant: GrantRecord, submissionId: string): string => `${grant.key}/${submissionId}`;

/** Where a revision stands among its writer's: what tells its thread, and whether it is newer than another. */
export interface RevisionPlace {
  key: string;
  writer: { grantId: string; generation: number };
  assignmentId: string;
  envelope: { context: { baseDigest: string; createdAt: number } };
  receipt: { seq: number };
}

/** The revisions that answer one brief from one writer, its link's generation and the base it started from: one thread. */
export const threadKey = (r: Pick<RevisionPlace, 'writer' | 'assignmentId' | 'envelope'>): string =>
  `${r.writer.grantId}/${r.writer.generation}/${r.assignmentId}/${r.envelope.context.baseDigest}`;

/**
 * Revisions in the order the writer made them: by when the writer's device signed each, then by when the mailbox took
 * it. Two sent while offline may reach the mailbox in either order; the signed time is the writer's own, and the
 * writer's page signs each revision later than the one before it whatever its clock says (sealDraft).
 */
export const revisionOrder = (a: RevisionPlace, b: RevisionPlace): number =>
  a.envelope.context.createdAt - b.envelope.context.createdAt || a.receipt.seq - b.receipt.seq;

/** Whether a later revision of the same thread is held: the writer has moved on, and this one is not decided now. */
export const superseded = (review: RevisionPlace, held: readonly RevisionPlace[]): boolean =>
  held.some((r) => r.key !== review.key && threadKey(r) === threadKey(review) && revisionOrder(r, review) > 0);

/** Run `fn` holding a lock named `name` across this browser's tabs, or at once where the browser has no Web Locks. */
async function locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(name, fn) : fn();
}

/** What the last reading of a link's review queue found, for the queue to say. */
export interface QueueCheck {
  /** Whether the mailbox's whole list was read. */
  read: boolean;
  /** Submissions listed for this link that do not open here: not ones it may review, or damaged. */
  refused: number;
  /** Submissions opened but not kept, this browser's storage being full or failing. */
  unsaved: number;
  /** Submissions listed but not fetched whole this time: tried again next time while they are listed. */
  unfetched: number;
}

const checks = new Map<string, QueueCheck>();

/** What the last reading of this link's queue found, in this page, or undefined before the first. */
export const queueCheck = (grant: GrantRecord): QueueCheck | undefined => checks.get(grant.key);

/**
 * Where each revision this page verified but has not stored stands, by review key: noted the moment it is verified and
 * let go once it is stored, so a newer one keeps its older ones undecided at once, and for as long as the page is open
 * if it cannot be stored, even after the mailbox lists it no more.
 */
const notStored = new Map<string, RevisionPlace & { grantKey: string }>();
const notStoredOf = (grant: GrantRecord): RevisionPlace[] => [...notStored.values()].filter((r) => r.grantKey === grant.key);

/** Let go of what this page remembers of a link's queue, once the link is removed from this browser. */
export function forgetQueue(grantKey: string): void {
  for (const [key, place] of notStored) if (place.grantKey === grantKey) notStored.delete(key);
  for (const refusal of refusedHere) if (refusal.startsWith(`${grantKey}/`)) refusedHere.delete(refusal);
  checks.delete(grantKey);
}

/**
 * Submissions refused for what they are, by link, message and digest: not fetched again while the page is open. One
 * refused for what the mailbox answered once (another message, damaged frames) is fetched again next time.
 */
const refusedHere = new Set<string>();

/**
 * Read the review queue as the mailbox lists it now, and open and keep each submission this browser does not hold
 * yet. The whole list is read each time (it is at most the mailbox's waiting submissions), so one that could not be
 * read is tried again next time rather than passed over, and one that could not be kept does not hold up the rest.
 * Returns how many were newly kept.
 */
export async function refreshReviews(client: MailboxClient, grant: GrantRecord): Promise<number> {
  if (!reviews(grant)) return 0;
  const identity = deviceIdentity(grant);
  const held = new Set((await all('reviews', { name: 'grantKey', value: grant.key })).map((r) => r.submissionId));
  let reader: Awaited<ReturnType<typeof importHpkePrivateKey>> | null = null;
  const check: QueueCheck = { read: false, refused: 0, unsaved: 0, unfetched: 0 };
  let kept = 0;
  let after = 0;
  try {
    for (;;) {
      const page = await client.asDevice(identity, 'review/list', { after, limit: MAX_PAGE_ITEMS }, PAGE_SCHEMA);
      if (!page.ok) return kept;
      for (const receipt of page.body.items) {
        // A page that does not move on is the mailbox misbehaving: stop, and ask again next time.
        if (receipt.seq <= after) return kept;
        after = receipt.seq;
        if (receipt.kind !== 'submission' || held.has(receipt.messageId)) continue;
        const refusal = `${grant.key}/${receipt.messageId}/${receipt.digest}`;
        if (refusedHere.has(refusal)) {
          check.refused++;
          continue;
        }
        const fetched = await client.asDevice(identity, 'review/fetch', { seq: receipt.seq }, MESSAGE_SCHEMA);
        // Collected by the owner meanwhile, or out of reach: tried again next time if it is still listed.
        if (!fetched.ok) {
          check.unfetched++;
          continue;
        }
        reader ??= await importHpkePrivateKey(fromBase64Url(grant.invitation.grantKey)!);
        const opened = await openForReview({
          invitation: grant.invitation,
          listed: receipt,
          message: fetched.body,
          reader,
          chunk: async (attachmentId, index) => {
            const read = await client.asDevice(identity, 'review/chunk', { seq: receipt.seq, attachmentId, index }, CHUNK_RESPONSE_SCHEMA);
            return read.ok ? fromBase64Url(read.body.frame) : null;
          }
        });
        if (!opened.ok) {
          if (opened.reason === 'refused') {
            console.warn('A submission listed for review does not open here:', opened.problem);
            if (opened.lasting) refusedHere.add(refusal);
            check.refused++;
          } else check.unfetched++;
          continue;
        }
        const { value } = opened;
        const key = reviewKey(grant, value.envelope.context.submissionId);
        const { context } = value.envelope;
        notStored.set(key, {
          key,
          grantKey: grant.key,
          writer: { grantId: value.writer.scope.grantId, generation: value.writer.scope.generation },
          assignmentId: context.assignmentId,
          envelope: { context: { baseDigest: context.baseDigest, createdAt: context.createdAt } },
          receipt: { seq: receipt.seq }
        });
        const photos = await Promise.all(
          value.attachments.map(async (a, i) => ({
            attachmentId: a.attachmentId,
            name: a.name,
            mediaType: a.mediaType,
            bytes: value.body.attachments[i].bytes,
            key: `photo:${await digest64(a.bytes)}`
          }))
        );
        const record: ReviewRecord = {
          key,
          grantKey: grant.key,
          submissionId: value.envelope.context.submissionId,
          assignmentId: value.envelope.context.assignmentId,
          receipt,
          envelope: value.envelope,
          digest: value.digest,
          body: value.body,
          writer: {
            grantId: value.writer.scope.grantId,
            generation: value.writer.scope.generation,
            keyId: value.writer.scope.keyId,
            encryptionKey: value.writer.encryptionKey,
            role: value.writer.scope.role
          },
          photos,
          openedAt: Date.now()
        };
        const files: ReviewPhotoRecord[] = value.attachments.map((a) => ({
          key: `${key}/${a.attachmentId}`,
          grantKey: grant.key,
          blob: new Blob([a.bytes], { type: a.mediaType })
        }));
        let stored: boolean;
        try {
          stored = await keepReview(record, files);
        } catch (error) {
          // Storage full or failing: this one is tried again next time, and the rest still are now.
          console.error('Could not keep a submission for review', error);
          check.unsaved++;
          continue;
        }
        notStored.delete(key);
        // The grant removed from this browser meanwhile keeps nothing more.
        if (!stored) return kept;
        held.add(record.submissionId);
        kept++;
      }
      if (page.body.items.length < MAX_PAGE_ITEMS) break;
    }
    check.read = true;
    return kept;
  } finally {
    checks.set(grant.key, check);
  }
}

/** Why a decision cannot be made on a review now, in the Editor's words, or null when it can. */
export function decisionProblem(grant: GrantRecord, review: ReviewRecord, held: readonly ReviewRecord[], now = Date.now()): string | null {
  if (review.decision) return 'This revision is decided.';
  if (grant.claim.expiresAt <= now) return 'This link has ended: nothing more can be sent with it.';
  if (superseded(review, held)) return SUPERSEDED;
  // A newer revision this page verified but has not stored: the writer has moved on all the same.
  if (superseded(review, notStoredOf(grant)))
    return 'The writer sent a newer revision since, which this browser read but has not kept, so this one is not decided here.';
  return null;
}

const SUPERSEDED = 'The writer sent a newer revision since. Review that one instead.';
const DECIDED_ELSEWHERE = 'This revision was decided in another tab meanwhile: that decision stands.';

/**
 * Decide on one revision: seal the decision about exactly its envelope, for the site owner and the writer, store it
 * (only if no decision about it is stored yet, from this tab or another, and it is still the writer's latest), and
 * send it. Request changes needs feedback for the writer to act on. What is stored now, or why nothing could be.
 */
export async function decide(
  client: MailboxClient,
  grant: GrantRecord,
  review: ReviewRecord,
  decision: ReviewDecision,
  feedback: string
): Promise<ReviewRecord | string> {
  const words = feedback.trim();
  if (decision === 'request-changes' && !words) return 'Say what the writer should change.';
  const body = DECISION_BODY_SCHEMA.safeParse({ v: EDITORIAL_VERSION, decision, ...(words ? { feedback } : {}) });
  if (!body.success) return 'The feedback is too long.';
  const stored = await locked(`siteorigin-writer:decide:${review.key}`, async (): Promise<ReviewRecord | string> => {
    const held = await all('reviews', { name: 'grantKey', value: grant.key });
    const current = held.find((r) => r.key === review.key);
    if (!current) return REMOVED;
    if (current.decision) return DECIDED_ELSEWHERE;
    const problem = decisionProblem(grant, current, held);
    if (problem) return problem;
    const sealed = await sealDecision({
      mailboxId: grant.mailboxId,
      signer: { kind: 'grant', grantId: grant.grantId, generation: grant.generation, device: grant.device },
      subject: { submissionId: current.submissionId, envelopeDigest: current.digest },
      ownerKey: grant.invitation.owner.encryptionKey,
      writer: { grantId: current.writer.grantId, generation: current.writer.generation, encryptionKey: current.writer.encryptionKey },
      body: body.data
    });
    const record: ReviewDecisionRecord = {
      decisionId: sealed.envelope.context.decisionId,
      decision,
      feedback: words ? feedback : '',
      decidedAt: sealed.envelope.context.createdAt,
      envelope: sealed.envelope,
      body: sealed.body
    };
    const outcome = await installDecision(grant.key, review.key, record, (r, all) => !superseded(r, [...all, ...notStoredOf(grant)]));
    if (!outcome.review) return REMOVED;
    if (!outcome.installed) return outcome.review.decision ? DECIDED_ELSEWHERE : SUPERSEDED;
    return outcome.review;
  });
  return typeof stored === 'string' ? stored : sendDecision(client, grant, stored);
}

const REMOVED = 'This link was removed from this browser.';

/** What the Editor is told when a decision does not go, and whether it is tried again by itself. */
function stopped(failure: Failure): { problem: string; refused: boolean } {
  switch (failure.error) {
    case 'offline':
      return { problem: 'Waiting to send: the mailbox could not be reached. It is sent when you are back online.', refused: false };
    case 'rate_limited':
    case 'challenges_full':
      return { problem: 'Waiting to send: the mailbox is busy. It is tried again shortly.', refused: false };
    case 'quota_exceeded':
      return { problem: 'Waiting to send: the site owner’s mailbox is full. It is tried again later.', refused: false };
    case 'grant_unavailable':
    case 'generation':
      return { problem: 'This link no longer works: it has ended or the site owner has withdrawn it.', refused: true };
    case 'unauthenticated':
      return { problem: 'Waiting to send: the mailbox did not take this browser’s proof. It is tried again later.', refused: false };
    default:
      return transient(failure)
        ? { problem: 'Waiting to send: the mailbox had a problem. It is tried again later.', refused: false }
        : { problem: 'The mailbox refused this decision.', refused: true };
  }
}

/** Store what was learnt of a decision being sent, never over a receipt another tab stored since. */
async function saveDecision(key: string, change: Partial<ReviewDecisionRecord>): Promise<ReviewRecord | undefined> {
  return update('reviews', key, (current) => {
    if (!current?.decision || current.decision.receipt) return undefined;
    return { ...current, decision: { ...current.decision, ...change } };
  });
}

/**
 * Send a stored decision, or send it again: the same sealed bytes each time, so the mailbox answers a retry with the
 * receipt it gave. Only a receipt for exactly this decision says it reached the owner and the writer.
 */
export async function sendDecision(client: MailboxClient, grant: GrantRecord, review: ReviewRecord): Promise<ReviewRecord> {
  const decision = review.decision;
  if (!decision || decision.receipt || decision.refused) return review;
  return locked(`siteorigin-writer:send-decision:${review.key}`, async () => {
    const stored = await get('reviews', review.key);
    if (!stored?.decision || stored.decision.receipt || stored.decision.refused) return stored ?? review;
    const sent = stored.decision;
    const answer = await client.asDevice(
      deviceIdentity(grant),
      'decisions',
      { envelope: sent.envelope, body: sent.body.map((f) => toBase64Url(f)) },
      RECEIPT_SCHEMA,
      async () => (await get('reviews', review.key)) !== undefined
    );
    if (!answer.ok) return (await saveDecision(review.key, stopped(answer))) ?? stored;
    const receipt = answer.body;
    if (receipt.kind !== 'decision' || receipt.messageId !== sent.decisionId || receipt.digest !== (await decisionDigest(sent.envelope)))
      return (await saveDecision(review.key, { problem: 'The mailbox answered for another message.', refused: true })) ?? stored;
    return (await saveDecision(review.key, { receipt, problem: undefined, refused: undefined })) ?? stored;
  });
}

/** Send every decision of this link that has not reached the mailbox yet. */
export async function sendWaitingDecisions(client: MailboxClient, grant: GrantRecord): Promise<void> {
  if (!reviews(grant) || grant.claim.expiresAt <= Date.now()) return;
  const waiting = (await all('reviews', { name: 'grantKey', value: grant.key })).filter(
    (r) => r.decision && !r.decision.receipt && !r.decision.refused
  );
  for (const r of waiting) await sendDecision(client, grant, r);
}
