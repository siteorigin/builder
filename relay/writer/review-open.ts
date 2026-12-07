import { verifyGrantDevice } from '../../src/shared/editorial/bootstrap';
import type { Brief, InvitationPayload } from '../../src/shared/editorial/briefs';
import { fromBase64Url, type Bytes } from '../../src/shared/editorial/bytes';
import {
  openSubmission,
  recipientKeyId,
  recipientsProblem,
  submissionDigest,
  verifySubmissionEnvelope,
  type OpenedSubmission
} from '../../src/shared/editorial/envelope';
import { checkStreamFrames } from '../../src/shared/editorial/frames';
import type { HpkeKeyPair } from '../../src/shared/editorial/hpke';
import { MAX_ATTACHMENT_PIXELS } from '../../src/shared/editorial/limits';
import type { MailboxMessage, Receipt } from '../../src/shared/editorial/mailbox';
import type { GrantScope, SubmissionEnvelope } from '../../src/shared/editorial/wire';
import { pictureHeader } from './picture-header';

/**
 * Opening one submission an Editor's link was named to review, as the review queue fetched it, trusting nothing the
 * relay says about it: the writer's grant and device come from the owner's signed registration and the link's own
 * claim, the brief from the Editor's sealed invitation, and the submission must be sealed to this very Editor grant
 * for an assignment the writer's grant names it a reviewer of. Its photos are fetched only once all of that checks
 * out, and the draft is opened and checked against its brief (envelope.ts, openSubmission).
 */

/** The writer a submission came from, as the owner registered its grant and its link bound its device. */
export interface ReviewWriter {
  scope: GrantScope;
  encryptionKey: string;
  deviceKey: string;
}

export interface OpenedReview extends OpenedSubmission {
  envelope: SubmissionEnvelope;
  brief: Brief;
  writer: ReviewWriter;
}

/**
 * Why one stopped: `unavailable` when the mailbox would not give all of it (the owner's Builder collected it while it
 * was being read, or the connection dropped), so it may be tried again; `refused` when what the mailbox gave is not one
 * this Editor may open. A refusal is `lasting` when it follows from the listed submission itself (its signed envelope,
 * or its decrypted photos), so fetching it again cannot change it; any other may be a bad answer, and is tried again.
 */
export type ReviewOpening =
  | { ok: true; value: OpenedReview }
  | { ok: false; reason: 'unavailable'; problem: string }
  | { ok: false; reason: 'refused'; problem: string; lasting: boolean };

const refused = (problem: string, lasting = false): ReviewOpening => ({ ok: false, reason: 'refused', problem, lasting });

export interface ReviewInput {
  /** The Editor's own invitation, as its link opened it. */
  invitation: InvitationPayload;
  /** The receipt the queue listed. */
  listed: Receipt;
  /** The message the mailbox gave for it. */
  message: MailboxMessage;
  /** One chunk of one of the submission's photos, or null when the mailbox would not give it. */
  chunk: (attachmentId: string, index: number) => Promise<Bytes | null>;
  /** The Editor grant's X25519 key pair. */
  reader: HpkeKeyPair;
}

export async function openForReview(input: ReviewInput): Promise<ReviewOpening> {
  const { invitation, listed, message } = input;
  const mailboxId = invitation.mailboxId;
  const editor = invitation.grant.scope;
  if (editor.role !== 'editor') return refused('This link is not an Editor’s.', true);
  const got = message.receipt;
  // Exactly the submission listed: a reader never takes one message's place for another's.
  if (
    listed.kind !== 'submission' ||
    got.kind !== 'submission' ||
    got.seq !== listed.seq ||
    got.messageId !== listed.messageId ||
    got.digest !== listed.digest
  )
    return refused('The mailbox answered with another message.');
  if (message.envelope.context.kind !== 'submission') return refused('The message is not a submission.');
  const envelope = message.envelope as SubmissionEnvelope;
  const context = envelope.context;
  // The very envelope listed: what follows from it alone holds however often it is fetched.
  const exact = (await submissionDigest(envelope)) === listed.digest;
  if (context.mailboxId !== mailboxId || context.submissionId !== got.messageId)
    return refused('The submission is for another mailbox.', exact);

  const proof = message.signer;
  const writer = proof && (await verifyGrantDevice(invitation.owner.signingKey, mailboxId, proof.registration, proof.claim));
  if (!writer) return refused('The writer’s link is not one the site owner registered.');
  if (writer.scope.grantId !== context.grantId || writer.scope.generation !== context.generation)
    return refused('The submission was not made under the writer’s link as the site owner registered it.');

  // In scope only for a brief the owner sealed into this Editor's own invitation, as it was issued.
  const brief = invitation.reviewing.find((b) => b.assignmentId === context.assignmentId && b.baseDigest === context.baseDigest);
  if (!brief) return refused('The submission answers an assignment this link does not review.', exact);
  const assignment = writer.scope.assignments.find((a) => a.assignmentId === context.assignmentId);
  const named = assignment?.reviewers.some(
    (r) => r.grantId === editor.grantId && r.generation === editor.generation && r.keyId === editor.keyId
  );
  if (!assignment || !named) return refused('The site owner did not name this link to review the writer’s assignment.', exact);
  const sealedHere = envelope.wraps.some(
    (w) =>
      w.recipient.kind === 'grant' &&
      w.recipient.grantId === editor.grantId &&
      w.recipient.generation === editor.generation &&
      w.recipient.keyId === editor.keyId
  );
  if (!sealedHere) return refused('The submission is not sealed to this link.', exact);
  const ownerKeyId = await recipientKeyId(invitation.owner.encryptionKey);
  const recipients = recipientsProblem(envelope, ownerKeyId, assignment);
  if (recipients) return refused(recipients, exact);

  // The writer's device signed exactly what was listed, before anything more is fetched for it.
  const verified = await verifySubmissionEnvelope(envelope, writer.deviceKey);
  if (!verified || (await submissionDigest(verified)) !== got.digest)
    return refused('The submission is not one the writer’s device signed.');

  const body: Bytes[] = [];
  for (const frame of message.body) {
    const bytes = fromBase64Url(frame);
    if (!bytes) return refused('The submission is damaged.');
    body.push(bytes);
  }
  if (!(await checkStreamFrames(verified.body, body))) return refused('The submission is damaged.');
  const attachments: Bytes[][] = [];
  for (const a of verified.attachments) {
    const frames: Bytes[] = [];
    for (let index = 0; index < a.totalChunks; index++) {
      const frame = await input.chunk(a.attachmentId, index);
      if (!frame) return { ok: false, reason: 'unavailable', problem: 'A photo could not be fetched from the mailbox.' };
      frames.push(frame);
    }
    attachments.push(frames);
  }
  const opened = await openSubmission(
    { envelope: verified, body, attachments },
    {
      mailboxId,
      grant: writer.scope,
      deviceKey: writer.deviceKey,
      ownerKeyId,
      brief
    },
    { recipient: { kind: 'grant', grantId: editor.grantId, generation: editor.generation, keyId: editor.keyId }, keyPair: input.reader }
  );
  if (!opened.ok) return refused(opened.problem);
  // Its photos are shown here: each must be a picture this browser can decode without running out of memory, as the
  // writer's page checked before attaching it.
  for (const a of opened.value.attachments) {
    const header = pictureHeader(a.bytes, a.mediaType);
    if (!header || header === 'animated' || header.width * header.height * header.frames > MAX_ATTACHMENT_PIXELS)
      return refused(`${a.name} is not a picture this page can show.`, true);
  }
  return { ok: true, value: { ...opened.value, brief, writer } };
}
