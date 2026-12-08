/**
 * Contributors' submissions staged in the project (#4329), under `.siteorigin/editorial/`: never in `siteorigin/`,
 * `static/` or the library, where the website, an export or a Saved Version would publish them before anyone approved
 * them. They travel with the folder, so a moved project keeps what is waiting for review; the keys that let a folder
 * take more from the relay do not (keys.ts).
 *
 * The folder is often synced by a cloud drive, so nothing in it is ever changed once written, and nothing two computers
 * might both write is one shared file. Each record is a file of its own, in a slot named by a hash of what identifies
 * it, written once, whole, and never replaced:
 *
 *   media/<sha-256 of the bytes>/image                         a sanitized picture, by its content
 *   proposals/<hash of mailbox and submission>/proposal.json   the submission, the brief it answers, its pictures
 *   receipts/<hash of mailbox, submission and payload>/receipt.json
 *   intents/<hash of mailbox and submission>/intent.json       a decision about to land in the project (#4336)
 *   decisions/<hash of mailbox and submission>/decision.json   a decision landed, and what it did
 *   accepted/<hash of mailbox and submission>/accepted.json    a revision of a published entry accepted, kept here
 *   dismissed/<hash of mailbox and submission>/dismissed.json  rejected where the writer's link can no longer be told
 *   deliveries/<hash of mailbox and message>/delivery.json     what the relay delivered, signed by the owner (#4341)
 *   replies/<hash of mailbox and submission>/reply.json        the owner's sealed decision, kept before it is sent
 *   sent/<hash of mailbox and decision>/sent.json              the relay's receipt for a reply sent
 *   autostarts/<hash of mailbox and submission>/autostart.json an unattended approval about to change the project
 *   outcomes/<hash of mailbox and submission>/outcome.json     what came of an unattended approval
 *   deploys/<hash of mailbox and submission>/deploy.json       what came of deploying it unattended
 *
 * A slot is written by making its file in a new folder beside it and renaming that folder into place: the rename fails
 * when the slot is already there, so a slot only ever holds the one record first written to it. Records are canonical
 * JSON, so a retry writes the very bytes it wrote before and is recognised as the same. Pictures come first, then the
 * proposal, then the receipt, which names the proposal by its hash: a receipt is only ever trusted with the proposal and
 * every picture it names there and whole, so a submission is taken as staged (and its delivery acknowledged) only once
 * all of it is on disk. Only slots named exactly as written are read: a sync tool's conflicted copy, a temporary folder
 * a crash left, or anything else is never read as a record. Nothing is read or written through a link.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { canonicalJson, readCanonicalJson, transcript } from '@shared/editorial/bytes';
import { ATTACHMENT_META_SCHEMA, BRIEF_SCHEMA, DECISION_BODY_SCHEMA, SUBMISSION_BODY_SCHEMA } from '@shared/editorial/briefs';
import { ATTACHMENT_MEDIA_TYPES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, REVIEW_DECISIONS } from '@shared/editorial/limits';
import { PROJECT_KEY_SCHEMA } from '@shared/editorial/content';
import { BODY_FRAMES_SCHEMA, MESSAGE_KINDS, SIGNER_PROOF_SCHEMA } from '@shared/editorial/mailbox';
import { signBytes, verifySignature, type SigningKeyPair } from '@shared/editorial/signatures';
import {
  DECISION_ENVELOPE_SCHEMA,
  DIGEST_SCHEMA,
  ID_SCHEMA,
  SIGNATURE_SCHEMA,
  SUBMISSION_CONTEXT_SCHEMA,
  SUBMISSION_ENVELOPE_SCHEMA,
  TIME_SCHEMA
} from '@shared/editorial/wire';
import { canonicalDir } from '../../runtime/policy';
import { syncDir } from '../project/fsutil';
import { openRegularFile, readAtMost } from '../regular-file';

/** The project-relative folder the records are kept in. Inside `.siteorigin/`, which nothing published or exported holds. */
export const EDITORIAL_DIR = '.siteorigin/editorial';

/** The largest sanitized picture kept: cleaning only takes metadata out, but a PNG's chunks may be written again a little larger. */
const MAX_MEDIA_BYTES = 2 * MAX_ATTACHMENT_BYTES;
/** The largest proposal kept: a body and a brief of MAX_STRUCTURED_BYTES each, and what goes around them. */
const MAX_PROPOSAL_BYTES = 2 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 4096;

const HASH = /^[0-9a-f]{64}$/;
const HASH_SCHEMA = z.string().regex(HASH);
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

/** One attached picture as staged: what the body said of it, and the sanitized picture kept for it. */
const STAGED_ATTACHMENT_SCHEMA = z.strictObject({
  attachmentId: ID_SCHEMA,
  name: ATTACHMENT_META_SCHEMA.shape.name,
  mediaType: z.enum(ATTACHMENT_MEDIA_TYPES),
  /** SHA-256 (hex) of the sanitized bytes: the picture's slot under `media/`. */
  hash: HASH_SCHEMA,
  bytes: z.number().int().min(1).max(MAX_MEDIA_BYTES),
  width: z.number().int().min(1),
  height: z.number().int().min(1)
});
export type StagedAttachment = z.infer<typeof STAGED_ATTACHMENT_SCHEMA>;

const PROPOSAL_SCHEMA = z
  .strictObject({
    /** What the writer's device signed: the mailbox, grant, submission, assignment and the base it started from. */
    context: SUBMISSION_CONTEXT_SCHEMA,
    /** The digest of the submission's signed envelope (submissionDigest): what a relay's replay check names it by. */
    payloadDigest: DIGEST_SCHEMA,
    /** The brief it answers, as issued: its target, and the base digest of the content it started from. */
    brief: BRIEF_SCHEMA,
    body: SUBMISSION_BODY_SCHEMA,
    /** The body's pictures, in its order, each as staged. */
    attachments: z.array(STAGED_ATTACHMENT_SCHEMA).max(MAX_ATTACHMENTS)
  })
  .refine(
    (p) =>
      p.context.assignmentId === p.brief.assignmentId &&
      p.body.assignmentId === p.brief.assignmentId &&
      p.context.baseDigest === p.brief.baseDigest &&
      p.body.baseDigest === p.brief.baseDigest &&
      p.body.target === p.brief.target,
    'The proposal does not answer its brief.'
  )
  .refine(
    (p) =>
      p.attachments.length === p.body.attachments.length &&
      p.attachments.every(
        (a, i) => a.attachmentId === p.body.attachments[i].attachmentId && a.mediaType === p.body.attachments[i].mediaType
      ),
    'The proposal’s pictures are not the ones its body names.'
  );
/** A staged submission: everything a review needs, and nothing that lets anyone act on the mailbox. */
export type StagedProposal = z.infer<typeof PROPOSAL_SCHEMA>;

const RECEIPT_SCHEMA = z.strictObject({
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  payloadDigest: DIGEST_SCHEMA,
  /** SHA-256 (hex) of the proposal's file, as written. */
  proposal: HASH_SCHEMA
});

/** What the host decided about a submission: land it as a draft, or approve it for the website. */
export const ENTRY_DECISIONS = ['accept-draft', 'approve'] as const;
export type EntryDecision = (typeof ENTRY_DECISIONS)[number];

const DECIDED = {
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  payloadDigest: DIGEST_SCHEMA,
  decision: z.enum(ENTRY_DECISIONS)
};
/** What a decision lands in: an entry of a collection, or a page (a prose page's or a worksheet's, #4345). */
const ENTRY_TARGET = { collectionId: PROJECT_KEY_SCHEMA, entryId: PROJECT_KEY_SCHEMA };
const PAGE_TARGET = { pageId: PROJECT_KEY_SCHEMA };
/**
 * A decision about to change the project, kept before it does: a later try that finds it, and no decision record, knows
 * an earlier one may have landed, and lands it again only when the host says so (main/editorial/entries.ts).
 */
const INTENT_MODE = { mode: z.enum(['create', 'update']), at: TIME_SCHEMA };
const INTENT_SCHEMA = z.union([
  z.strictObject({ ...DECIDED, ...ENTRY_TARGET, ...INTENT_MODE }),
  z.strictObject({ ...DECIDED, ...PAGE_TARGET, ...INTENT_MODE })
]);
export type DecisionIntent = z.infer<typeof INTENT_SCHEMA>;
/** A decision that landed (or found the project already held it): the submission is consumed. */
const OUTCOME = { outcome: z.enum(['created', 'updated', 'unchanged']), at: TIME_SCHEMA };
const DECISION_SCHEMA = z.union([
  z.strictObject({ ...DECIDED, ...ENTRY_TARGET, ...OUTCOME }),
  z.strictObject({ ...DECIDED, ...PAGE_TARGET, ...OUTCOME })
]);
export type DecisionRecord = z.infer<typeof DECISION_SCHEMA>;
/**
 * A revision of a published entry or page accepted as a draft: kept here, not in the entry or page, which stays on the
 * website as it is until the revision is approved. `baseDigest` is the brief's, which an approval checks again.
 */
const ACCEPTED_FIELDS = {
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  payloadDigest: DIGEST_SCHEMA,
  baseDigest: DIGEST_SCHEMA,
  at: TIME_SCHEMA
};
const ACCEPTED_SCHEMA = z.union([
  z.strictObject({ ...ACCEPTED_FIELDS, ...ENTRY_TARGET }),
  z.strictObject({ ...ACCEPTED_FIELDS, ...PAGE_TARGET })
]);
export type AcceptedRevision = z.infer<typeof ACCEPTED_SCHEMA>;
/**
 * A submission the owner rejected whose writer's link can no longer be told (#4345): revoked, or a generation the
 * project no longer keeps. What a reply would otherwise record, so it is decided, and off the Review Inbox's count.
 */
const DISMISSED_SCHEMA = z.strictObject({
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  payloadDigest: DIGEST_SCHEMA,
  at: TIME_SCHEMA
});
export type DismissedSubmission = z.infer<typeof DISMISSED_SCHEMA>;
const MAX_RECORD_BYTES = 4096;

/**
 * One message the relay delivered, as the owner's sync verified and kept it (#4341): the relay's receipt for it, its
 * signed envelope and its signer's proof, and for a submission the proposal and pictures it was staged as (their
 * SHA-256), for a decision what it decided. Signed with the owner's key, so a record copied in or edited with the
 * folder is never taken for one: what is approved unattended is only ever what this names, read back and checked.
 */
const DELIVERY_FIELDS = z.strictObject({
  mailboxId: ID_SCHEMA,
  relay: z.strictObject({
    kind: z.enum(MESSAGE_KINDS),
    messageId: ID_SCHEMA,
    digest: DIGEST_SCHEMA,
    seq: z.number().int().min(1),
    acceptedAt: TIME_SCHEMA
  }),
  /** The submission it is, or the one it decides. */
  submissionId: ID_SCHEMA,
  envelope: z.union([SUBMISSION_ENVELOPE_SCHEMA, DECISION_ENVELOPE_SCHEMA]),
  signer: SIGNER_PROOF_SCHEMA.nullable(),
  staged: z.strictObject({ proposal: HASH_SCHEMA, media: z.array(HASH_SCHEMA).max(MAX_ATTACHMENTS) }).nullable(),
  review: DECISION_BODY_SCHEMA.nullable(),
  at: TIME_SCHEMA
});
const DELIVERY_SCHEMA = DELIVERY_FIELDS.extend({ signature: SIGNATURE_SCHEMA }).refine((d) => {
  const e = d.envelope.context;
  return d.relay.kind === 'submission'
    ? e.kind === 'submission' && e.submissionId === d.submissionId && d.relay.messageId === d.submissionId && !!d.staged && !d.review
    : e.kind === 'decision' && e.subject.submissionId === d.submissionId && d.relay.messageId === e.decisionId && !d.staged && !!d.review;
}, 'The delivery is not the message it names.');
export type Delivery = z.infer<typeof DELIVERY_SCHEMA>;
export type UnsignedDelivery = z.infer<typeof DELIVERY_FIELDS>;
const MAX_DELIVERY_BYTES = 512 * 1024;
const deliveryTranscript = (d: UnsignedDelivery) => transcript('editorial-delivery', DELIVERY_FIELDS.parse(d));

/** Sign a delivery's record with the owner's key, as the sync keeps it. */
export async function signDelivery(owner: SigningKeyPair, d: UnsignedDelivery): Promise<Delivery> {
  return DELIVERY_SCHEMA.parse({ ...d, signature: await signBytes(owner.privateKey, deliveryTranscript(d)) });
}

/** Whether a delivery's record is one the owner's key `ownerKey` signed. Never rejects. */
export async function verifyDelivery(ownerKey: string, d: Delivery): Promise<boolean> {
  try {
    const { signature, ...fields } = d;
    return await verifySignature(ownerKey, deliveryTranscript(fields), signature);
  } catch {
    return false;
  }
}

/**
 * The owner's decision about a submission, sealed and kept before it is sent: sent again as these very bytes until the
 * relay has it, since sealing it again would be another decision.
 */
const REPLY_SCHEMA = z
  .strictObject({
    mailboxId: ID_SCHEMA,
    submissionId: ID_SCHEMA,
    /** What it decides, as the owner sealed it: kept beside it, so the Review Inbox (#4345) reads it without opening it. */
    decision: z.enum(REVIEW_DECISIONS),
    envelope: DECISION_ENVELOPE_SCHEMA,
    body: BODY_FRAMES_SCHEMA,
    at: TIME_SCHEMA
  })
  .refine(
    (r) =>
      r.envelope.context.mailboxId === r.mailboxId &&
      r.envelope.context.subject.submissionId === r.submissionId &&
      r.envelope.context.signer.kind === 'owner',
    'The reply is not the owner’s decision about its submission.'
  );
export type Reply = z.infer<typeof REPLY_SCHEMA>;
const MAX_REPLY_BYTES = 1024 * 1024;
/** The relay's receipt for a reply: it has it, and the writer may read it. */
const SENT_SCHEMA = z.strictObject({
  mailboxId: ID_SCHEMA,
  decisionId: ID_SCHEMA,
  seq: z.number().int().min(1),
  digest: DIGEST_SCHEMA,
  at: TIME_SCHEMA
});
export type SentReply = z.infer<typeof SENT_SCHEMA>;

/**
 * An unattended approval about to change the project, kept before it does (#4341): one found with no outcome after a
 * restart may have landed, so it is left for the owner, never tried again unattended.
 */
const AUTOSTART_SCHEMA = z.strictObject({
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  payloadDigest: DIGEST_SCHEMA,
  /** The grant whose trust it rests on, at its generation: the writer's, or the Editor's that accepted it. */
  grantId: ID_SCHEMA,
  generation: z.number().int().min(1),
  /** The Editor's decision it carries out, when it is one. */
  decisionId: ID_SCHEMA.nullable(),
  /** Whether the owner had Auto-deploy on for it as it started: a stop before its deploy was recorded is told so. */
  deploy: z.boolean(),
  at: TIME_SCHEMA
});
export type AutoStart = z.infer<typeof AUTOSTART_SCHEMA>;
const REASON_SCHEMA = z.string().min(1).max(500);
/** What came of an unattended approval: `accepted`, left for the owner's `review` (and why), or `interrupted`. */
const OUTCOME_SCHEMA = z.strictObject({
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  payloadDigest: DIGEST_SCHEMA,
  result: z.enum(['accepted', 'review', 'interrupted']),
  reasons: z.array(REASON_SCHEMA).max(20),
  at: TIME_SCHEMA
});
export type AutoOutcome = z.infer<typeof OUTCOME_SCHEMA>;
/**
 * What came of deploying an unattended approval: `deployed` (to `deployId`), `next-publish` (Accepted for next site
 * publish, and why), or `unknown` when the host may have it and was never seen to.
 */
const DEPLOY_SCHEMA = z.strictObject({
  mailboxId: ID_SCHEMA,
  submissionId: ID_SCHEMA,
  /** `unchanged`: the approval changed nothing the website shows (a draft), so nothing was sent. */
  result: z.enum(['deployed', 'next-publish', 'unknown', 'unchanged']),
  reason: REASON_SCHEMA.nullable(),
  deployId: z.string().min(1).max(200).nullable(),
  at: TIME_SCHEMA
});
export type DeployOutcome = z.infer<typeof DEPLOY_SCHEMA>;

/** A message by the mailbox it came through, its kind and ID. */
export interface MessageRef {
  mailboxId: string;
  kind: (typeof MESSAGE_KINDS)[number];
  messageId: string;
}

/** A submission, by the mailbox it came through and its ID. */
export interface SubmissionRef {
  mailboxId: string;
  submissionId: string;
}
/** One delivery of a submission: the replay check's triple. */
export interface ReceiptRef extends SubmissionRef {
  payloadDigest: string;
}

/** A staged proposal as listed: `received` once its receipt is there for it (its pictures are checked when read). */
export interface ProposalListing {
  proposal: StagedProposal;
  received: boolean;
}

/** Why a record could not be staged or read, in the author's words. */
export class EditorialStagingError extends Error {}
/** The submission was staged already from another payload: the same ID, other content. */
export class EditorialConflictError extends EditorialStagingError {}

const proposalSlot = (r: SubmissionRef) => sha(canonicalJson(['proposal', r.mailboxId, r.submissionId]));
const receiptSlot = (r: ReceiptRef) => sha(canonicalJson(['receipt', r.mailboxId, r.submissionId, r.payloadDigest]));
const refOk = (r: ReceiptRef | SubmissionRef) =>
  ID_SCHEMA.safeParse(r.mailboxId).success &&
  ID_SCHEMA.safeParse(r.submissionId).success &&
  (!('payloadDigest' in r) || DIGEST_SCHEMA.safeParse(r.payloadDigest).success);

type RecordKind = 'intents' | 'decisions' | 'accepted' | 'dismissed';
/**
 * A decision record's slot: an intent and a decision of each kind (a submission accepted as a draft is approved after),
 * and one accepted revision.
 */
const recordSlot = (kind: RecordKind, r: SubmissionRef, decision?: EntryDecision) =>
  sha(
    canonicalJson(
      kind === 'accepted' || kind === 'dismissed'
        ? [kind, r.mailboxId, r.submissionId]
        : [kind === 'intents' ? 'intent' : 'decision', r.mailboxId, r.submissionId, decision]
    )
  );

const KINDS = {
  media: 'image',
  proposals: 'proposal.json',
  receipts: 'receipt.json',
  intents: 'intent.json',
  decisions: 'decision.json',
  accepted: 'accepted.json',
  dismissed: 'dismissed.json',
  deliveries: 'delivery.json',
  replies: 'reply.json',
  sent: 'sent.json',
  autostarts: 'autostart.json',
  outcomes: 'outcome.json',
  deploys: 'deploy.json'
} as const;
type Kind = keyof typeof KINDS;
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** Each project's writes, one at a time, however many stagings are open on it: two deliveries never race for a slot. */
const queues = new Map<string, Promise<unknown>>();

export interface EditorialStaging {
  /** Keep a sanitized picture by its content; its SHA-256 (hex). The same bytes kept again are the same record. */
  putMedia(data: Buffer): Promise<string>;
  /**
   * Keep a submission's proposal, once every picture it names is kept: `stored`, or `already` when this very proposal
   * was. Rejects with EditorialConflictError when the submission was kept from another payload.
   */
  putProposal(proposal: StagedProposal): Promise<'stored' | 'already'>;
  /** Record a delivery consumed, once its proposal (from that very payload) and every picture it names are kept. */
  putReceipt(ref: ReceiptRef): Promise<void>;
  /** Whether a delivery is consumed: its receipt, its proposal and every picture there and whole. Never rejects. */
  received(ref: ReceiptRef): Promise<boolean>;
  /**
   * A consumed delivery's proposal file and pictures, by their SHA-256 (hex): what its delivery record signs, with the
   * proposal as read from those very bytes (`kept`). Never rejects.
   */
  stagedFiles(ref: ReceiptRef): Promise<{ proposal: string; media: string[]; kept: StagedProposal } | null>;
  /**
   * Once the writes under way here are done, make what is staged survive a power cut: every folder's entries are
   * synced, whichever write made them and whether or not it finished. A delivery is acknowledged only after this.
   * Rejects when a folder a receipt needs is not there.
   */
  settle(): Promise<void>;
  /** The same for the owner's replies kept to be sent: on the disk for good before any is sent. */
  settleReplies(): Promise<void>;
  /** A staged proposal, or null when there is none (or none that can be read). */
  proposal(ref: SubmissionRef): Promise<StagedProposal | null>;
  /** Every staged proposal that can be read, oldest first. Writes nothing: a project with none has no folder for them. */
  list(): Promise<ProposalListing[]>;
  /**
   * An attached picture of a received submission, read whole and checked to be the sanitized picture staged for it:
   * what an accepted proposal promotes into the library (#4336, #4337). Rejects when it is not received, or the picture
   * is missing or changed.
   */
  media(ref: ReceiptRef, attachmentId: string): Promise<StagedAttachment & { data: Buffer }>;
  /**
   * Keep a decision's intent, a decision record or an accepted revision for its submission, once (an intent and a
   * decision once for each kind of decision): the record kept, which is an earlier one when there was one, and for an
   * intent whether it is this one. Nothing is kept, and null comes back, when `wanted` says no once the write's turn
   * comes (the project closed while it waited).
   */
  putIntent(record: DecisionIntent, wanted?: () => boolean): Promise<{ intent: DecisionIntent; stored: boolean } | null>;
  putDecision(record: DecisionRecord, wanted?: () => boolean): Promise<DecisionRecord | null>;
  putAccepted(record: AcceptedRevision, wanted?: () => boolean): Promise<AcceptedRevision | null>;
  /** Keep the owner's rejection of a submission whose writer can no longer be told, once. */
  putDismissed(record: DismissedSubmission): Promise<DismissedSubmission | null>;
  /**
   * Take back `intent`, kept by putIntent, once the decision is known not to have landed (every try of it refused before
   * anything was saved), so a later one is not told it may have. Nothing when its slot holds another.
   */
  withdrawIntent(intent: DecisionIntent): Promise<void>;
  /** The record kept for a submission (and kind of decision), or null when there is none (or none that can be read). */
  intent(ref: SubmissionRef, decision: EntryDecision): Promise<DecisionIntent | null>;
  decision(ref: SubmissionRef, decision: EntryDecision): Promise<DecisionRecord | null>;
  accepted(ref: SubmissionRef): Promise<AcceptedRevision | null>;
  dismissed(ref: SubmissionRef): Promise<DismissedSubmission | null>;
  /**
   * Keep a delivery's record (#4341): `stored`, or `already` when one for the same message was kept from the same
   * delivery (signed again, so not the same bytes). Rejects with EditorialConflictError for another delivery of it.
   */
  putDelivery(record: Delivery): Promise<'stored' | 'already'>;
  /** A delivery's record, as kept (unverified: verifyDelivery says whether to trust it), or null. */
  delivery(ref: MessageRef): Promise<Delivery | null>;
  /** Every delivery's record that can be read, in the relay's order. */
  deliveries(): Promise<Delivery[]>;
  /**
   * A submission's proposal exactly as its delivery's record names it: the record signed by `ownerKey`, the proposal's
   * file and every picture's bytes the ones it hashed. Null otherwise. What an unattended approval applies.
   */
  trustedProposal(ref: SubmissionRef, ownerKey: string): Promise<{ proposal: StagedProposal; delivery: Delivery } | null>;
  /** Keep the owner's sealed decision about a submission, once: the one kept, an earlier one when there was one. */
  putReply(reply: Reply): Promise<Reply>;
  reply(ref: SubmissionRef): Promise<Reply | null>;
  replies(): Promise<Reply[]>;
  putSent(record: SentReply): Promise<SentReply>;
  sent(ref: { mailboxId: string; decisionId: string }): Promise<SentReply | null>;
  /**
   * Mark an unattended approval started, once, durably: true for the call that marked it, false when it was marked
   * already (by an earlier try, or another meanwhile). Rejects when the slot holds something unreadable.
   */
  claimAutoStart(record: AutoStart): Promise<boolean>;
  autoStart(ref: SubmissionRef): Promise<AutoStart | null>;
  putOutcome(record: AutoOutcome): Promise<AutoOutcome>;
  outcome(ref: SubmissionRef): Promise<AutoOutcome | null>;
  putDeploy(record: DeployOutcome): Promise<DeployOutcome>;
  deploy(ref: SubmissionRef): Promise<DeployOutcome | null>;
}

/** The staged records of the project in `dir` (its folder, as opened). */
export function createEditorialStaging(dir: string): EditorialStaging {
  const root = join(dir, EDITORIAL_DIR);
  const folderOf = (kind: Kind) => join(root, kind);
  const fileOf = (kind: Kind, slot: string) => join(folderOf(kind), slot, KINDS[kind]);

  /**
   * The folders from the project's down to `kind`'s, each a folder of its own and never a link: made when `make` and
   * missing. False when one is missing and not made. Rejects when one is a link or anything but a folder.
   */
  const folders = async (kind: Kind, make: boolean): Promise<boolean> => {
    for (const at of [join(dir, '.siteorigin'), root, folderOf(kind)]) {
      let st = await fs.lstat(at).catch((e: unknown) => (missing(e) ? null : Promise.reject(e as Error)));
      if (!st && !make) return false;
      if (!st) {
        const made = await fs.mkdir(at).then(
          () => true,
          (e: unknown) => ((e as NodeJS.ErrnoException).code === 'EEXIST' ? false : Promise.reject(e as Error))
        );
        // Recorded in its parent before anything is kept in it, or a power cut could lose the folder and all it holds.
        if (made) await syncDir(dirname(at));
        st = await fs.lstat(at);
      }
      if (st.isSymbolicLink() || !st.isDirectory())
        throw new EditorialStagingError(`${EDITORIAL_DIR} is not a folder of the project’s own.`);
    }
    return true;
  };

  /** The bytes of a slot's file, or null when there is none. Only a regular file, in a slot that is a folder, never a link. */
  const readSlot = async (kind: Kind, slot: string, max: number): Promise<Buffer | null> => {
    if (!(await folders(kind, false))) return null;
    const st = await fs.lstat(join(folderOf(kind), slot)).catch((e: unknown) => (missing(e) ? null : Promise.reject(e as Error)));
    if (!st) return null;
    if (st.isSymbolicLink() || !st.isDirectory()) throw new EditorialStagingError('A staged record is not a folder of the project’s own.');
    let opened: Awaited<ReturnType<typeof openRegularFile>>;
    try {
      opened = await openRegularFile(fileOf(kind, slot));
    } catch (e) {
      if (missing(e)) return null;
      throw new EditorialStagingError('A staged record could not be read.', { cause: e });
    }
    try {
      if (opened.stat.size > max) throw new EditorialStagingError('A staged record is larger than any the app writes.');
      const bytes = await readAtMost(opened.handle, opened.stat.size, max);
      if (!bytes) throw new EditorialStagingError('A staged record is larger than any the app writes.');
      return bytes;
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  };

  /**
   * Write `data` as the slot's file, unless the slot is there already: `stored`, or the bytes it holds. The file is
   * made, synced and closed in a new folder of its own beside the slot, which is then renamed into place: no slot is
   * ever seen half written, and one that is there is never replaced.
   */
  const claim = async (kind: Kind, slot: string, data: Buffer, max: number): Promise<'stored' | Buffer> => {
    const existing = await readSlot(kind, slot, max);
    if (existing) return existing;
    await folders(kind, true);
    const parent = folderOf(kind);
    const stage = join(parent, `.${slot}.${randomBytes(6).toString('hex')}.tmp`);
    await fs.mkdir(stage);
    try {
      const handle = await fs.open(join(stage, KINDS[kind]), 'wx', 0o644);
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncDir(stage);
      try {
        await fs.rename(stage, join(parent, slot));
      } catch (e) {
        // Taken meanwhile: what it holds decides. A slot that is not there failed for some other reason.
        const now = await readSlot(kind, slot, max).catch(() => null);
        if (now) return now;
        throw e;
      }
      await syncDir(parent);
      return 'stored';
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const parseProposal = (bytes: Buffer): StagedProposal | null => {
    const parsed = PROPOSAL_SCHEMA.safeParse(readCanonicalJson(bytes, MAX_PROPOSAL_BYTES));
    return parsed.success ? parsed.data : null;
  };
  /** The proposal in a slot, checked to be the one the slot is for: null when there is none, or it is not one. */
  const readProposal = async (ref: SubmissionRef): Promise<{ proposal: StagedProposal; bytes: Buffer } | null> => {
    const bytes = await readSlot('proposals', proposalSlot(ref), MAX_PROPOSAL_BYTES);
    const proposal = bytes && parseProposal(bytes);
    if (!proposal || proposal.context.mailboxId !== ref.mailboxId || proposal.context.submissionId !== ref.submissionId) return null;
    return { proposal, bytes: bytes! };
  };
  /** The picture kept under `hash`, read whole: null unless it is exactly `bytes` long and those bytes hash to it. */
  const readMedia = async (hash: string, bytes: number): Promise<Buffer | null> => {
    if (!HASH.test(hash)) return null;
    const data = await readSlot('media', hash, MAX_MEDIA_BYTES).catch(() => null);
    return data && data.length === bytes && sha(data) === hash ? data : null;
  };
  /** The proposal a receipt is for, when the receipt, the proposal it names and every picture of it are there and whole. */
  const receivedProposal = async (ref: ReceiptRef): Promise<{ proposal: StagedProposal; hash: string } | null> => {
    if (!refOk(ref)) return null;
    const bytes = await readSlot('receipts', receiptSlot(ref), MAX_RECEIPT_BYTES).catch(() => null);
    const receipt = bytes && RECEIPT_SCHEMA.safeParse(readCanonicalJson(bytes, MAX_RECEIPT_BYTES));
    if (!receipt?.success) return null;
    const r = receipt.data;
    if (r.mailboxId !== ref.mailboxId || r.submissionId !== ref.submissionId || r.payloadDigest !== ref.payloadDigest) return null;
    const kept = await readProposal(ref).catch(() => null);
    if (!kept || sha(kept.bytes) !== r.proposal || kept.proposal.payloadDigest !== ref.payloadDigest) return null;
    for (const a of kept.proposal.attachments) if (!(await readMedia(a.hash, a.bytes))) return null;
    return { proposal: kept.proposal, hash: r.proposal };
  };

  type Decided = SubmissionRef & { decision?: EntryDecision };
  /** Whether a record read from a slot is the one the slot is for. */
  const isFor = (r: Decided, ref: SubmissionRef, decision?: EntryDecision) =>
    r.mailboxId === ref.mailboxId && r.submissionId === ref.submissionId && r.decision === decision;
  /** A decision's record for `ref`, checked to be the one its slot is for: null when there is none, or it is not one. */
  const readRecord = async <T extends Decided>(
    kind: RecordKind,
    schema: z.ZodType<T>,
    ref: SubmissionRef,
    decision?: EntryDecision
  ): Promise<T | null> => {
    if (!refOk(ref)) return null;
    const bytes = await readSlot(kind, recordSlot(kind, ref, decision), MAX_RECORD_BYTES).catch(() => null);
    const parsed = bytes && schema.safeParse(readCanonicalJson(bytes, MAX_RECORD_BYTES));
    return parsed?.success && isFor(parsed.data, ref, decision) ? parsed.data : null;
  };
  /** Keep a decision's record once, durably: the one kept (an earlier one when its slot was taken), and whether it is this one. */
  const putRecord = <T extends Decided>(
    kind: RecordKind,
    schema: z.ZodType<T>,
    record: T,
    wanted: () => boolean = () => true
  ): Promise<{ record: T; stored: boolean } | null> =>
    serial(async () => {
      if (!wanted()) return null;
      const checked = schema.safeParse(record);
      if (!checked.success) throw new EditorialStagingError('That is not a decision the app can record.');
      const data = Buffer.from(canonicalJson(checked.data), 'utf8');
      const kept = await claim(kind, recordSlot(kind, checked.data, checked.data.decision), data, MAX_RECORD_BYTES);
      if (kept === 'stored') return { record: checked.data, stored: true };
      const earlier = schema.safeParse(readCanonicalJson(kept, MAX_RECORD_BYTES));
      if (!earlier.success || !isFor(earlier.data, checked.data, checked.data.decision))
        throw new EditorialStagingError('The record of a decision about this submission is damaged.');
      return { record: earlier.data, stored: false };
    });

  /** A ledger record's slot: its kind and what identifies it. */
  const ledgerSlot = (kind: Kind, key: readonly string[]) => sha(canonicalJson([kind, ...key]));
  /** Keep a ledger record once, durably: `stored`, or the record its slot held already. */
  const keep = <T>(
    kind: Kind,
    key: readonly string[],
    schema: z.ZodType<T>,
    record: T,
    max: number
  ): Promise<{ stored: true } | { kept: T }> =>
    serial(async () => {
      const checked = schema.safeParse(record);
      if (!checked.success) throw new EditorialStagingError('That is not a record the app can keep.');
      const data = Buffer.from(canonicalJson(checked.data), 'utf8');
      if (data.length > max) throw new EditorialStagingError('That record is too large to keep.');
      const kept = await claim(kind, ledgerSlot(kind, key), data, max);
      if (kept === 'stored') return { stored: true as const };
      const earlier = schema.safeParse(readCanonicalJson(kept, max));
      if (!earlier.success) throw new EditorialStagingError('A record kept for this submission is damaged.');
      return { kept: earlier.data };
    });
  const keepOnce = async <T>(kind: Kind, key: readonly string[], schema: z.ZodType<T>, record: T, max: number): Promise<T> => {
    const r = await keep(kind, key, schema, record, max);
    return 'stored' in r ? schema.parse(record) : r.kept;
  };
  /** A ledger record, checked to be the one its slot is for: null when there is none, or it is not one. */
  const look = async <T>(
    kind: Kind,
    key: readonly string[],
    schema: z.ZodType<T>,
    max: number,
    keyOf: (r: T) => string[]
  ): Promise<T | null> => {
    // The slot is a hash of the key, so any key names a slot of the kind's own, and only a record naming it is read.
    const bytes = await readSlot(kind, ledgerSlot(kind, key), max).catch(() => null);
    const parsed = bytes && schema.safeParse(readCanonicalJson(bytes, max));
    return parsed?.success && canonicalJson(keyOf(parsed.data)) === canonicalJson(key) ? parsed.data : null;
  };
  /** Every record of a kind that can be read, each in the slot made for it. */
  const every = async <T>(kind: Kind, schema: z.ZodType<T>, max: number, keyOf: (r: T) => string[]): Promise<T[]> => {
    if (!(await folders(kind, false))) return [];
    const found: T[] = [];
    for (const slot of (await fs.readdir(folderOf(kind))).filter((n) => HASH.test(n)).sort()) {
      const bytes = await readSlot(kind, slot, max).catch(() => null);
      const parsed = bytes && schema.safeParse(readCanonicalJson(bytes, max));
      if (parsed?.success && ledgerSlot(kind, keyOf(parsed.data)) === slot) found.push(parsed.data);
    }
    return found;
  };
  const deliveryKey = (d: Pick<Delivery, 'mailboxId' | 'relay'>) => [d.mailboxId, d.relay.kind, d.relay.messageId];
  const bySubmission = (r: SubmissionRef) => [r.mailboxId, r.submissionId];

  // By the folder's real path, so a project opened through a link shares the queue of the one opened where it is.
  const queueKey = join(canonicalDir(dir), EDITORIAL_DIR);
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const run = (queues.get(queueKey) ?? Promise.resolve()).then(f);
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    queues.set(queueKey, tail);
    void tail.then(() => {
      if (queues.get(queueKey) === tail) queues.delete(queueKey);
    });
    return run;
  };

  return {
    putMedia(data) {
      return serial(async () => {
        if (!data.length || data.length > MAX_MEDIA_BYTES) throw new EditorialStagingError('That picture is too large to stage.');
        const hash = sha(data);
        const kept = await claim('media', hash, data, MAX_MEDIA_BYTES);
        if (kept !== 'stored' && !kept.equals(data))
          throw new EditorialStagingError(
            'A staged picture has changed since it was kept. Remove it from .siteorigin/editorial to stage it again.'
          );
        return hash;
      });
    },
    putProposal(proposal) {
      return serial(async () => {
        const checked = PROPOSAL_SCHEMA.safeParse(proposal);
        if (!checked.success) throw new EditorialStagingError('That is not a proposal the app can stage.');
        const p = checked.data;
        for (const a of p.attachments)
          if (!(await readMedia(a.hash, a.bytes))) throw new EditorialStagingError('A picture the proposal names is not staged.');
        const data = Buffer.from(canonicalJson(p), 'utf8');
        if (data.length > MAX_PROPOSAL_BYTES) throw new EditorialStagingError('That proposal is too large to stage.');
        const kept = await claim('proposals', proposalSlot(p.context), data, MAX_PROPOSAL_BYTES);
        if (kept === 'stored') return 'stored';
        if (kept.equals(data)) return 'already';
        const other = parseProposal(kept);
        if (other && other.payloadDigest !== p.payloadDigest)
          throw new EditorialConflictError('This submission was staged already, with other content.');
        throw new EditorialStagingError('The staged proposal for this submission is damaged.');
      });
    },
    putReceipt(ref) {
      return serial(async () => {
        if (!refOk(ref)) throw new EditorialStagingError('That is not a delivery the app can record.');
        const kept = await readProposal(ref);
        if (!kept || kept.proposal.payloadDigest !== ref.payloadDigest)
          throw new EditorialStagingError('The submission’s proposal is not staged.');
        for (const a of kept.proposal.attachments)
          if (!(await readMedia(a.hash, a.bytes))) throw new EditorialStagingError('A picture the proposal names is not staged.');
        const receipt = {
          mailboxId: ref.mailboxId,
          submissionId: ref.submissionId,
          payloadDigest: ref.payloadDigest,
          proposal: sha(kept.bytes)
        };
        const data = Buffer.from(canonicalJson(receipt), 'utf8');
        const now = await claim('receipts', receiptSlot(ref), data, MAX_RECEIPT_BYTES);
        if (now !== 'stored' && !now.equals(data)) throw new EditorialStagingError('The receipt for this submission is damaged.');
      });
    },
    async received(ref) {
      return !!(await receivedProposal(ref).catch(() => null));
    },
    settle() {
      return serial(async () => {
        for (const at of [dir, join(dir, '.siteorigin'), root, folderOf('proposals'), folderOf('receipts')]) await syncDir(at);
        // A submission without pictures leaves no folder for them; one taken before any delivery was kept, none for those.
        for (const kind of ['media', 'deliveries'] as const)
          await syncDir(folderOf(kind)).catch((e: unknown) => (missing(e) ? undefined : Promise.reject(e as Error)));
      });
    },
    settleReplies() {
      return serial(async () => {
        for (const at of [dir, join(dir, '.siteorigin'), root, folderOf('replies')]) await syncDir(at);
      });
    },
    async proposal(ref) {
      if (!refOk({ mailboxId: ref.mailboxId, submissionId: ref.submissionId })) return null;
      return (await readProposal(ref))?.proposal ?? null;
    },
    async list() {
      if (!(await folders('proposals', false))) return [];
      const listed: ProposalListing[] = [];
      for (const slot of (await fs.readdir(folderOf('proposals'))).filter((n) => HASH.test(n)).sort()) {
        const bytes = await readSlot('proposals', slot, MAX_PROPOSAL_BYTES).catch(() => null);
        const proposal = bytes && parseProposal(bytes);
        // Only a proposal in the slot made for it: one copied into another slot is not read.
        if (!proposal || proposalSlot(proposal.context) !== slot) continue;
        const ref = { ...proposal.context, payloadDigest: proposal.payloadDigest };
        const receipt = await readSlot('receipts', receiptSlot(ref), MAX_RECEIPT_BYTES).catch(() => null);
        const r = receipt && RECEIPT_SCHEMA.safeParse(readCanonicalJson(receipt, MAX_RECEIPT_BYTES));
        const received =
          !!r?.success &&
          r.data.mailboxId === ref.mailboxId &&
          r.data.submissionId === ref.submissionId &&
          r.data.payloadDigest === ref.payloadDigest &&
          r.data.proposal === sha(bytes!);
        listed.push({ proposal, received });
      }
      return listed.sort((a, b) => a.proposal.context.createdAt - b.proposal.context.createdAt);
    },
    putIntent: (record, wanted) =>
      putRecord('intents', INTENT_SCHEMA, record, wanted).then((r) => r && { intent: r.record, stored: r.stored }),
    putDecision: (record, wanted) => putRecord('decisions', DECISION_SCHEMA, record, wanted).then((r) => r && r.record),
    putAccepted: (record, wanted) => putRecord('accepted', ACCEPTED_SCHEMA, record, wanted).then((r) => r && r.record),
    putDismissed: (record) => putRecord('dismissed', DISMISSED_SCHEMA, record).then((r) => r && r.record),
    withdrawIntent: (intent) =>
      serial(async () => {
        if (!refOk(intent) || !(await folders('intents', false))) return;
        const slot = recordSlot('intents', intent, intent.decision);
        // Only this very intent: one another try kept in its place may stand for a change that landed.
        const bytes = await readSlot('intents', slot, MAX_RECORD_BYTES).catch(() => null);
        if (!bytes || !bytes.equals(Buffer.from(canonicalJson(intent), 'utf8'))) return;
        await fs.rm(join(folderOf('intents'), slot), { recursive: true, force: true });
        await syncDir(folderOf('intents'));
      }),
    intent: (ref, decision) => readRecord('intents', INTENT_SCHEMA, ref, decision),
    decision: (ref, decision) => readRecord('decisions', DECISION_SCHEMA, ref, decision),
    accepted: (ref) => readRecord('accepted', ACCEPTED_SCHEMA, ref),
    dismissed: (ref) => readRecord('dismissed', DISMISSED_SCHEMA, ref),
    async putDelivery(record) {
      const checked = DELIVERY_SCHEMA.safeParse(record);
      if (!checked.success) throw new EditorialStagingError('That is not a delivery the app can keep.');
      const key = [checked.data.mailboxId, checked.data.relay.kind, checked.data.relay.messageId];
      const r = await keep('deliveries', key, DELIVERY_SCHEMA, checked.data, MAX_DELIVERY_BYTES);
      if ('stored' in r) return 'stored';
      // The same delivery kept before, signed then: the same in everything but when and the signature's randomness.
      const same = (d: Delivery) => canonicalJson({ ...d, at: 0, signature: '' });
      if (same(r.kept) === same(checked.data)) return 'already';
      throw new EditorialConflictError('This message was kept already, from another delivery.');
    },
    delivery: (ref) => look('deliveries', [ref.mailboxId, ref.kind, ref.messageId], DELIVERY_SCHEMA, MAX_DELIVERY_BYTES, deliveryKey),
    async deliveries() {
      const all = await every('deliveries', DELIVERY_SCHEMA, MAX_DELIVERY_BYTES, deliveryKey);
      return all.sort((a, b) => a.relay.seq - b.relay.seq);
    },
    async trustedProposal(ref, ownerKey) {
      const delivery = await look(
        'deliveries',
        [ref.mailboxId, 'submission', ref.submissionId],
        DELIVERY_SCHEMA,
        MAX_DELIVERY_BYTES,
        deliveryKey
      );
      if (!delivery?.staged || !(await verifyDelivery(ownerKey, delivery))) return null;
      const kept = await readProposal(ref).catch(() => null);
      if (!kept || sha(kept.bytes) !== delivery.staged.proposal || kept.proposal.payloadDigest !== delivery.relay.digest) return null;
      const media = kept.proposal.attachments.map((a) => a.hash);
      if (canonicalJson(media) !== canonicalJson(delivery.staged.media)) return null;
      for (const a of kept.proposal.attachments) if (!(await readMedia(a.hash, a.bytes))) return null;
      return { proposal: kept.proposal, delivery };
    },
    putReply: (reply) => keepOnce('replies', bySubmission(reply), REPLY_SCHEMA, reply, MAX_REPLY_BYTES),
    reply: (ref) => look('replies', bySubmission(ref), REPLY_SCHEMA, MAX_REPLY_BYTES, bySubmission),
    replies: () => every('replies', REPLY_SCHEMA, MAX_REPLY_BYTES, bySubmission),
    putSent: (record) => keepOnce('sent', [record.mailboxId, record.decisionId], SENT_SCHEMA, record, MAX_RECORD_BYTES),
    sent: (ref) => look('sent', [ref.mailboxId, ref.decisionId], SENT_SCHEMA, MAX_RECORD_BYTES, (r) => [r.mailboxId, r.decisionId]),
    claimAutoStart: async (record) =>
      'stored' in (await keep('autostarts', bySubmission(record), AUTOSTART_SCHEMA, record, MAX_RECORD_BYTES)),
    autoStart: (ref) => look('autostarts', bySubmission(ref), AUTOSTART_SCHEMA, MAX_RECORD_BYTES, bySubmission),
    putOutcome: (record) => keepOnce('outcomes', bySubmission(record), OUTCOME_SCHEMA, record, MAX_RECORD_BYTES),
    outcome: (ref) => look('outcomes', bySubmission(ref), OUTCOME_SCHEMA, MAX_RECORD_BYTES, bySubmission),
    putDeploy: (record) => keepOnce('deploys', bySubmission(record), DEPLOY_SCHEMA, record, MAX_RECORD_BYTES),
    deploy: (ref) => look('deploys', bySubmission(ref), DEPLOY_SCHEMA, MAX_RECORD_BYTES, bySubmission),
    async stagedFiles(ref) {
      const got = await receivedProposal(ref).catch(() => null);
      return got && { proposal: got.hash, media: got.proposal.attachments.map((a) => a.hash), kept: got.proposal };
    },
    async media(ref, attachmentId) {
      const proposal = (await receivedProposal(ref))?.proposal;
      if (!proposal) throw new EditorialStagingError('That submission is not staged whole.');
      const a = proposal.attachments.find((x) => x.attachmentId === attachmentId);
      if (!a) throw new EditorialStagingError('That submission has no such picture.');
      const data = await readMedia(a.hash, a.bytes);
      if (!data) throw new EditorialStagingError('A staged picture is missing or has changed.');
      return { ...a, data };
    }
  };
}
