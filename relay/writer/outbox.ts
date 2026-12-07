import { z } from 'zod';
import { verifyGrantDevice } from '../../src/shared/editorial/bootstrap';
import {
  SUBMISSION_BODY_SCHEMA,
  submissionProblem,
  type Brief,
  type DocumentPageDraft,
  type EntryDraft,
  type PageCopyDraft,
  type SubmissionBody
} from '../../src/shared/editorial/briefs';
import { fromBase64Url, toBase64Url } from '../../src/shared/editorial/bytes';
import { decisionDigest, openDecision, recipientKeyId, sealSubmission, submissionDigest } from '../../src/shared/editorial/envelope';
import { importHpkePrivateKey } from '../../src/shared/editorial/hpke';
import { EDITORIAL_VERSION } from '../../src/shared/editorial/limits';
import {
  MAX_STATUS_ITEMS,
  MESSAGE_SCHEMA,
  PAGE_SCHEMA,
  RECEIPT_SCHEMA,
  STATUS_RESPONSE_SCHEMA,
  SUBMISSION_PACKAGE_FORMAT,
  UPLOAD_STATUS_SCHEMA,
  type Receipt,
  type SubmissionPackage
} from '../../src/shared/editorial/mailbox';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import type { DecisionEnvelope } from '../../src/shared/editorial/wire';
import { transient, type DeviceIdentity, type Failure, type MailboxClient } from './api';
import {
  all,
  get,
  keepSealed,
  update,
  type DraftRecord,
  type GrantRecord,
  type SealedRecord,
  type SubmissionRecord,
  type WriterDraft
} from './db';

/**
 * Sending a draft and following it afterwards. A draft revision is sealed once (sealSubmission makes a new submission
 * ID and new ciphertext every time it runs), and the sealed message is stored (`outbox` and `sealed`) before any of it
 * is sent: the writer's encrypted checkpoint. Sending it again, after a closed tab, a lost connection or an
 * upload that ran past its hour, resends exactly those bytes, and the mailbox answers with the receipt it gave, the
 * chunks it still lacks, or a fresh upload. Only a receipt says the submission is queued for the owner.
 *
 * After that the page asks the mailbox where each submission is (`submissions/status`: received once the owner's
 * Builder has collected it) and reads the decisions sealed to the writer's grant (`replies/*`), each opened and checked
 * against the submission it names, as this browser sealed it.
 */

/** Who the grant's device is, for the mailbox's proofs. */
export function deviceIdentity(grant: GrantRecord): DeviceIdentity {
  return { grantId: grant.grantId, generation: grant.generation, deviceKeyId: grant.claim.deviceKeyId, device: grant.device };
}

/**
 * The submission body a draft makes for its brief: the draft itself, for the brief's own target and against its base,
 * the photos in order, and the note if any.
 */
export function submissionBody(brief: Brief, record: DraftRecord): SubmissionBody {
  const note = record.note.trim();
  const base: Omit<SubmissionBody, 'target' | 'draft'> = {
    v: EDITORIAL_VERSION,
    assignmentId: brief.assignmentId,
    baseDigest: brief.baseDigest,
    ...(note ? { note: record.note } : {}),
    attachments: record.attachments.map(({ attachmentId, mediaType, name, bytes }) => ({ attachmentId, mediaType, name, bytes }))
  };
  // The draft store holds each assignment's draft as its brief's writer made it.
  switch (brief.target) {
    case 'entry':
      return { ...base, target: 'entry', draft: record.draft as EntryDraft };
    case 'document-page':
      return { ...base, target: 'document-page', draft: record.draft as DocumentPageDraft };
    case 'page-copy':
      return { ...base, target: 'page-copy', draft: record.draft as PageCopyDraft };
  }
}

/** What a submission is called in the list of what was sent: the title written, else what the brief calls it. */
export function submissionTitle(brief: Brief, draft: WriterDraft): string {
  switch (brief.target) {
    case 'entry':
      return (draft as EntryDraft).title;
    case 'document-page':
      return (draft as DocumentPageDraft).title.trim() || brief.snapshot.title.trim() || brief.title;
    case 'page-copy':
      return brief.pageTitle;
  }
}

/** One reason a draft cannot be sent yet: where in the draft (a path into the body, `draft` first) and why. */
export interface DraftIssue {
  path: readonly (string | number)[];
  message: string;
}

/**
 * Why a draft cannot be sent as it stands, or nothing: the protocol's own schema and the brief's rules
 * (submissionProblem), exactly what sealing and every reader check, never a copy of them.
 */
export function draftIssues(brief: Brief, body: SubmissionBody): DraftIssue[] {
  const parsed = SUBMISSION_BODY_SCHEMA.safeParse(body);
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      path: issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
      message: issue.message
    }));
  const manifest = body.attachments.map((a) => ({ attachmentId: a.attachmentId, plainBytes: a.bytes }));
  const problem = submissionProblem(brief, parsed.data, manifest as never);
  return problem ? [{ path: [], message: problem }] : [];
}

/** Run `fn` holding a lock named `name` across this browser's tabs, or at once where the browser has no Web Locks. */
async function locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(name, fn) : fn();
}

/**
 * Seal a draft revision for the owner and its assignment's reviewers and store it, once: the same revision asked again
 * (a second click, another tab) gets the submission already sealed for it.
 */
export async function sealDraft(grant: GrantRecord, brief: Brief, draft: DraftRecord): Promise<SubmissionRecord> {
  return locked(`siteorigin-writer:seal:${draft.key}`, async () => {
    const sealedBefore = (await all('outbox', { name: 'grantKey', value: grant.key })).find(
      (s) => s.assignmentId === draft.assignmentId && s.revision === draft.revision
    );
    if (sealedBefore) return sealedBefore;
    const attachments = [];
    for (const a of draft.attachments) {
      const photo = await get('photos', a.attachmentId);
      if (!photo) throw new Error(`The photo “${a.name}” is no longer in this browser. Remove it and attach it again.`);
      attachments.push({ attachmentId: a.attachmentId, bytes: new Uint8Array(await photo.blob.arrayBuffer()) });
    }
    const sealed = await sealSubmission({
      invitation: grant.invitation,
      assignmentId: draft.assignmentId,
      device: grant.device,
      body: submissionBody(brief, draft),
      attachments
    });
    const submissionId = sealed.envelope.context.submissionId;
    const record: SubmissionRecord = {
      submissionId,
      grantKey: grant.key,
      assignmentId: draft.assignmentId,
      envelope: sealed.envelope,
      title: submissionTitle(brief, draft.draft),
      draft: draft.draft,
      note: draft.note,
      revision: draft.revision,
      sealedAt: sealed.envelope.context.createdAt,
      state: 'sealed'
    };
    if (!(await keepSealed(record, { submissionId, grantKey: grant.key, body: sealed.body, attachments: sealed.attachments })))
      throw new Error(REMOVED);
    return record;
  });
}

const REMOVED = 'This link was removed from this browser.';

/** What the writer is told when a send stops, and whether it is tried again by itself. */
function stopped(failure: Failure): { problem: string; refused: boolean } {
  switch (failure.error) {
    case 'offline':
      return { problem: 'Waiting to send: the mailbox could not be reached. It is sent when you are back online.', refused: false };
    case 'upload_busy':
    case 'challenges_full':
    case 'rate_limited':
      return {
        problem:
          failure.limit === 'grant' || failure.limit === 'mailbox'
            ? 'Waiting to send: this site’s mailbox is taking no more submissions this hour. It is sent later by itself.'
            : 'Waiting to send: the mailbox is busy. It is tried again shortly.',
        refused: false
      };
    case 'quota_exceeded':
      return {
        problem: 'Waiting to send: the site owner’s mailbox is full until they collect what is waiting in it. It is tried again later.',
        refused: false
      };
    case 'storage_unavailable':
    case 'mailbox_unavailable':
      return { problem: 'Waiting to send: the mailbox is unavailable at the moment. It is tried again later.', refused: false };
    case 'attachments_unsupported':
      return {
        problem: 'This site’s mailbox cannot take photos at the moment. Remove the photos and send it again, or try later.',
        refused: true
      };
    case 'grant_unavailable':
    case 'generation':
      return { problem: 'This link no longer works: it has ended or the site owner has withdrawn it.', refused: true };
    case 'unauthenticated':
      // A proof that came too late (a tab asleep between asking for its challenge and using it) is asked for again.
      return { problem: 'Waiting to send: the mailbox did not take this browser’s proof. It is tried again later.', refused: false };
    default:
      return transient(failure)
        ? { problem: 'Waiting to send: the mailbox had a problem. It is tried again later.', refused: false }
        : { problem: 'The mailbox refused this submission. Download an encrypted copy and send it to the site owner.', refused: true };
  }
}

/**
 * Store what was learnt of a submission, never over what another tab learnt since: a receipt, a later state and a
 * later decision are kept. A submission this browser no longer holds (its grant was removed meanwhile) stays gone.
 */
async function save(record: SubmissionRecord): Promise<SubmissionRecord> {
  const stored = await update('outbox', record.submissionId, (current) => {
    if (!current) return undefined;
    const merged = { ...current, ...record };
    if (current.receipt && !record.receipt) merged.receipt = current.receipt;
    if (current.decision && (!record.decision || current.decision.seq > record.decision.seq)) merged.decision = current.decision;
    if (rank(current.state) > rank(record.state)) {
      merged.state = current.state;
      merged.receivedAt = current.receivedAt;
    }
    return merged;
  });
  return stored ?? record;
}

const RANK = { sealed: 0, uploading: 1, queued: 2, received: 3, gone: 3 } as const;
const rank = (state: SubmissionRecord['state']) => RANK[state];

/** Whether this browser still holds a submission: not when its link was removed from the browser meanwhile. */
const held = async (submissionId: string) => (await get('outbox', submissionId)) !== undefined;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const RESPONSE = z.union([RECEIPT_SCHEMA, UPLOAD_STATUS_SCHEMA]);
/** How many times a send starts over (its upload gone, its commit incomplete) before it waits for the next wake-up. */
const MAX_ROUNDS = 4;
/** How many times one chunk or commit is tried while the mailbox says its upload is busy. */
const MAX_BUSY = 5;

export interface SendProgress {
  sent: number;
  total: number;
}

/**
 * Send a sealed submission, or resume it, until the mailbox gives its receipt; or stop, saying why. A transient stop is
 * tried again on the page's next wake-up; a refusal is not. A submission removed from this browser (with its link) is
 * not sent, and one removed while it is being sent stops at the next part.
 */
export async function send(
  client: MailboxClient,
  grant: GrantRecord,
  submission: SubmissionRecord,
  onProgress: (progress: SendProgress) => void = () => {}
): Promise<SubmissionRecord> {
  return locked(`siteorigin-writer:send:${submission.submissionId}`, async () => {
    const stored = await get('outbox', submission.submissionId);
    const sealed = await get('sealed', submission.submissionId);
    if (!stored || !sealed) return { ...submission, problem: REMOVED, refused: true };
    if (stored.receipt || stored.refused) return stored;
    let record: SubmissionRecord = stored;
    const identity = deviceIdentity(grant);
    const total = sealed.attachments.reduce((n, frames) => n + frames.length, 0);
    // Asked just before each request goes: a submission removed from this browser (with its link) sends nothing more.
    const still = () => held(record.submissionId);
    const stop = async (failure: Failure) =>
      (await still()) ? save({ ...record, ...stopped(failure) }) : { ...record, problem: REMOVED, refused: true };
    const queued = async (receipt: Receipt) => {
      if (receipt.messageId !== record.submissionId || receipt.digest !== (await submissionDigest(record.envelope)))
        return save({ ...record, problem: 'The mailbox answered for another submission.', refused: true });
      return save({ ...record, state: 'queued', receipt, problem: undefined, refused: undefined, uploadId: undefined });
    };

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const opened = await client.asDevice(
        identity,
        'submissions',
        { envelope: record.envelope, body: sealed.body.map((f) => toBase64Url(f)) },
        RESPONSE,
        still
      );
      if (!opened.ok) return stop(opened);
      if ('seq' in opened.body) return queued(opened.body);
      let status = opened.body;
      record = await save({ ...record, state: 'uploading', uploadId: status.uploadId });
      const missing = status.missing.reduce((n, m) => n + m.indices.length, 0);
      onProgress({ sent: total - missing, total });
      let restart = false;

      chunks: for (const { attachmentId, indices } of opened.body.missing) {
        const at = record.envelope.attachments.findIndex((a) => a.attachmentId === attachmentId);
        if (at < 0) return save({ ...record, problem: 'The mailbox asked for a photo this submission does not carry.', refused: true });
        for (const index of indices) {
          const frame = sealed.attachments[at]?.[index];
          if (!frame)
            return save({ ...record, problem: 'The mailbox asked for part of a photo this submission does not have.', refused: true });
          const data = { submissionId: record.submissionId, uploadId: status.uploadId, attachmentId, index, frame: toBase64Url(frame) };
          for (let busy = 0; ; busy++) {
            const put = await client.asDevice(identity, 'submissions/chunk', data, UPLOAD_STATUS_SCHEMA, still);
            if (put.ok) {
              status = put.body;
              onProgress({ sent: total - status.missing.reduce((n, m) => n + m.indices.length, 0), total });
              break;
            }
            // The upload ran past its hour or was let go: start over with the same envelope.
            if (put.error === 'not_found') {
              restart = true;
              break chunks;
            }
            if (put.error !== 'upload_busy' || busy >= MAX_BUSY) return stop(put);
            await pause((put.retryAfter ?? 1) * 1000);
          }
        }
      }
      if (restart) continue;

      for (let busy = 0; ; busy++) {
        const commit = await client.asDevice(
          identity,
          'submissions/commit',
          { submissionId: record.submissionId, uploadId: status.uploadId },
          RECEIPT_SCHEMA,
          still
        );
        if (commit.ok) return queued(commit.body);
        // Chunks still missing (one the mailbox found bad on reading it back), or the upload gone: ask again.
        if (commit.error === 'upload_incomplete' || commit.error === 'not_found') break;
        if (commit.error !== 'upload_busy' || busy >= MAX_BUSY) return stop(commit);
        await pause((commit.retryAfter ?? 1) * 1000);
      }
    }
    return save({ ...record, problem: 'Waiting to send: the upload did not finish. It is tried again shortly.' });
  });
}

/** Ask the mailbox where this grant's queued submissions are now: still queued, received by Builder, or expired. */
export async function refreshDelivery(client: MailboxClient, grant: GrantRecord): Promise<SubmissionRecord[]> {
  const waiting = (await all('outbox', { name: 'grantKey', value: grant.key })).filter((s) => s.receipt && s.state === 'queued');
  const changed: SubmissionRecord[] = [];
  for (let i = 0; i < waiting.length; i += MAX_STATUS_ITEMS) {
    const batch = waiting.slice(i, i + MAX_STATUS_ITEMS);
    const answer = await client.asDevice(
      deviceIdentity(grant),
      'submissions/status',
      { submissionIds: batch.map((s) => s.submissionId) },
      STATUS_RESPONSE_SCHEMA
    );
    if (!answer.ok) break;
    for (const item of answer.body.items) {
      const record = batch.find((s) => s.submissionId === item.submissionId);
      // Only what the mailbox says of this very submission, as this browser sealed it.
      if (!record || item.state === 'queued' || item.state === 'unknown' || item.receipt.digest !== record.receipt!.digest) continue;
      changed.push(
        await save(item.state === 'received' ? { ...record, state: 'received', receivedAt: item.receivedAt } : { ...record, state: 'gone' })
      );
    }
  }
  return changed;
}

const repliesKey = (grant: GrantRecord) => `${grant.key}/replies`;
const REPLY_PAGE = 50;

/**
 * Read the decisions sealed to this grant since last time, open each one, and keep its verdict with the submission it
 * is about. A decision is trusted only if it opens with the grant's key, is signed by the owner or by an Editor the
 * owner registered and named for the assignment, and is about exactly the submission this browser sealed.
 */
export async function refreshDecisions(client: MailboxClient, grant: GrantRecord): Promise<SubmissionRecord[]> {
  const identity = deviceIdentity(grant);
  const { invitation } = grant;
  const scope = invitation.grant.scope;
  const changed: SubmissionRecord[] = [];
  let after = Number((await get('meta', repliesKey(grant)))?.value ?? 0);
  let reader: Awaited<ReturnType<typeof importHpkePrivateKey>> | null = null;
  // Read as far as `seq`, never back: another tab may have read further meanwhile.
  const readTo = (seq: number) =>
    update('meta', repliesKey(grant), (current) => ({ key: repliesKey(grant), value: Math.max(Number(current?.value ?? 0), seq) }));
  for (;;) {
    const page = await client.asDevice(identity, 'replies/list', { after, limit: REPLY_PAGE }, PAGE_SCHEMA);
    if (!page.ok) break;
    for (const receipt of page.body.items) {
      // A page that does not move on is the mailbox misbehaving: stop, and ask again next time.
      if (receipt.seq <= after) return changed;
      if (receipt.kind === 'decision') {
        const fetched = await client.asDevice(identity, 'replies/fetch', { seq: receipt.seq }, MESSAGE_SCHEMA);
        // Tried again from here next time, unless it is gone for good.
        if (!fetched.ok && fetched.error !== 'not_found') return changed;
        if (fetched.ok) {
          // The reply fetched must be exactly the one listed (its receipt, and the decision the receipt digests), or the
          // cursor would pass a reply never read.
          const got = fetched.body.receipt;
          const envelope = fetched.body.envelope;
          if (
            got.seq !== receipt.seq ||
            got.messageId !== receipt.messageId ||
            got.digest !== receipt.digest ||
            !('subject' in envelope.context) ||
            envelope.context.decisionId !== receipt.messageId ||
            (await decisionDigest(envelope as DecisionEnvelope)) !== receipt.digest
          )
            return changed;
          reader ??= await importHpkePrivateKey(fromBase64Url(invitation.grantKey)!);
          const opened = await openReply(grant, fetched.body, receipt.seq, reader, scope.keyId);
          if (opened) changed.push(opened);
        }
      }
      after = receipt.seq;
      await readTo(after);
    }
    if (page.body.items.length < REPLY_PAGE) break;
  }
  return changed;
}

async function openReply(
  grant: GrantRecord,
  message: z.infer<typeof MESSAGE_SCHEMA>,
  seq: number,
  reader: Awaited<ReturnType<typeof importHpkePrivateKey>>,
  keyId: string
): Promise<SubmissionRecord | null> {
  const { invitation } = grant;
  const envelope = message.envelope;
  if (!('subject' in envelope.context)) return null;
  const subject = await get('outbox', envelope.context.subject.submissionId);
  // Of several decisions about one submission, the one the mailbox took last stands, whatever its sender's clock says.
  if (!subject || subject.grantKey !== grant.key || (subject.decision && subject.decision.seq >= seq)) return null;
  const signer = envelope.context.signer;
  let signerKey = invitation.owner.signingKey;
  let signerGrant;
  if (signer.kind === 'grant') {
    const proof = message.signer;
    const editor = proof && (await verifyGrantDevice(invitation.owner.signingKey, grant.mailboxId, proof.registration, proof.claim));
    if (!editor || editor.scope.grantId !== signer.grantId || editor.scope.generation !== signer.generation) return null;
    signerKey = editor.deviceKey;
    signerGrant = editor.scope;
  }
  const opened = await openDecision(
    { envelope, body: message.body.map((f) => fromBase64Url(f)!) },
    {
      mailboxId: grant.mailboxId,
      signerKey,
      subject: subject.envelope,
      ownerSigningKeyId: await signingKeyId(invitation.owner.signingKey),
      ownerKeyId: await recipientKeyId(invitation.owner.encryptionKey),
      subjectGrant: invitation.grant.scope,
      ...(signerGrant ? { signerGrant } : {})
    },
    { recipient: { kind: 'grant', grantId: grant.grantId, generation: grant.generation, keyId }, keyPair: reader }
  );
  if (!opened.ok) return null;
  return save({
    ...subject,
    decision: {
      decision: opened.value.body.decision,
      feedback: opened.value.body.feedback ?? '',
      decidedAt: opened.value.envelope.context.createdAt,
      seq,
      by: signer.kind === 'owner' ? 'owner' : 'editor'
    }
  });
}

/**
 * The writer's encrypted copy of a submission: what the owner's Builder can check and open as if it came from the
 * mailbox. It carries no key and nothing in the clear.
 */
export function submissionPackage(grant: GrantRecord, record: SubmissionRecord, sealed: SealedRecord): SubmissionPackage {
  return {
    format: SUBMISSION_PACKAGE_FORMAT,
    v: EDITORIAL_VERSION,
    mailboxId: grant.mailboxId,
    envelope: record.envelope,
    body: sealed.body.map((f) => toBase64Url(f)),
    attachments: sealed.attachments.map((frames) => frames.map((f) => toBase64Url(f))),
    signer: { registration: grant.registration, claim: grant.signedClaim }
  };
}
