/**
 * Taking one contributor's submission into the project (#4329), once the mailbox's sync (#4341) has verified and opened
 * it: only in the working copy bound to its mailbox (keys.ts), so a copy of the folder never consumes what the original
 * should. Each attached picture is written to a private spool as its bytes arrive (userData/editorial-spool, 0700),
 * made safe in the media worker (picture.ts), and staged by its content; then the proposal, then the receipt that says
 * the delivery is consumed (staging.ts). Nothing goes into `siteorigin/`, `static/` or the library: an approved
 * proposal's pictures are promoted from here by whoever applies it (#4336, #4337).
 *
 * A delivery is acknowledged to the relay only once this says `stored` or `already`: should the app stop before that,
 * the relay delivers it again, and whatever was staged the first time is recognised and kept.
 */
import { createHash } from 'node:crypto';
import type { Brief, SubmissionBody } from '@shared/editorial/briefs';
import { canonicalJson } from '@shared/editorial/bytes';
import type { SubmissionContext } from '@shared/editorial/wire';
import { openSpool, SpoolSizeError } from '../sources/spool';
import { intakeOpen, type EditorialBinding, type EditorialKeyStore, type WorkingCopy } from './keys';
import type { SanitizeResult } from './picture';
import { createEditorialStaging, EditorialConflictError, type ReceiptRef, type StagedAttachment, type StagedProposal } from './staging';

/** The spool's folder in the app's data folder. */
export const EDITORIAL_SPOOL = 'editorial-spool';

/** One attached picture of an opened submission: its ID, and its bytes as they are decrypted. */
export interface IncomingAttachment {
  attachmentId: string;
  chunks: AsyncIterable<Uint8Array>;
}

/** An opened submission, verified against the owner's own records (openSubmission). */
export interface IncomingSubmission {
  /** What the writer's device signed. */
  context: SubmissionContext;
  /** The digest of its signed envelope (submissionDigest). */
  payloadDigest: string;
  /** The brief it answers, as the owner issued it. */
  brief: Brief;
  /** Its body, checked against that brief. */
  body: SubmissionBody;
  /** Its pictures, in the body's order. */
  attachments: IncomingAttachment[];
}

/**
 * What came of it. `stored` or `already` (staged before, whole): acknowledge it. `paused`: this folder takes nothing
 * from the mailbox (a copy, a moved project not yet rebound, or no mailbox). `refused`: the submission itself is not one
 * to stage, as `reason` says. `conflict`: the same submission was staged already, from another payload.
 */
export type IntakeResult =
  /** Staged: `proposal` is exactly what this delivery stages as, which the owner's record of it may sign for. */
  | { status: 'stored' | 'already'; receipt: ReceiptRef; proposal: StagedProposal }
  | { status: 'paused'; binding: EditorialBinding }
  | { status: 'refused'; reason: string }
  | { status: 'conflict' };

export interface IntakeDeps {
  keys: Pick<EditorialKeyStore, 'binding'>;
  /** The spool's root folder (userData/editorial-spool). */
  spoolRoot: string;
  /** Make one picture safe to stage, in the media worker (sanitizeContributorPictureInWorker). */
  sanitize: (data: Buffer, mediaType: string) => Promise<SanitizeResult>;
}

/**
 * Stage `incoming` in the project in `copy`. Rejects only when it could not be taken in for a reason of this machine's
 * (the disk, the project's folder) or a picture's bytes stopped coming: nothing to acknowledge then,
 * and the next delivery tries again.
 */
export async function stageSubmission(deps: IntakeDeps, copy: WorkingCopy, incoming: IncomingSubmission): Promise<IntakeResult> {
  const { context, body } = incoming;
  const receipt: ReceiptRef = { mailboxId: context.mailboxId, submissionId: context.submissionId, payloadDigest: incoming.payloadDigest };
  /** Null while this folder consumes the mailbox the submission came through; why not otherwise. */
  const paused = async (): Promise<IntakeResult | null> => {
    const binding = await deps.keys.binding(copy);
    return intakeOpen(binding) && binding.mailboxId === context.mailboxId ? null : { status: 'paused', binding };
  };
  const stop = await paused();
  if (stop) return stop;
  if (
    incoming.attachments.length !== body.attachments.length ||
    incoming.attachments.some((a, i) => a.attachmentId !== body.attachments[i].attachmentId)
  )
    return { status: 'refused', reason: 'The pictures are not the ones the submission names.' };
  const staging = createEditorialStaging(copy.dir);
  // Staged by an earlier delivery. What is on the disk is only the folder's word, which anything that can write the
  // folder could have changed while the delivery was still pending: it is recognised as this submission only when it is
  // exactly what this one stages as, its pictures made safe again and compared by their bytes.
  const already = await staging.received(receipt);

  const attachments: StagedAttachment[] = [];
  const spool = await openSpool(deps.spoolRoot);
  try {
    for (const [i, incomingPicture] of incoming.attachments.entries()) {
      const meta = body.attachments[i];
      // Written as it arrives, so no more than one picture's bytes are ever held here, and never more than it said. Only
      // a picture of another size than it said is the submission's fault: a full disk, or a download cut off, rejects,
      // so the delivery is tried again.
      const arrived = await spool.write(i, incomingPicture.chunks, meta.bytes).then(
        () => true,
        (e: unknown) => (e instanceof SpoolSizeError ? false : Promise.reject(e as Error))
      );
      if (!arrived) return { status: 'refused', reason: `${meta.name} did not arrive whole.` };
      const made = await deps.sanitize(await spool.read(i, meta.bytes), meta.mediaType);
      if (!made.ok) return { status: 'refused', reason: `${meta.name}: ${made.reason}` };
      if (made.picture.mediaType !== meta.mediaType)
        return { status: 'refused', reason: `${meta.name} is not the kind of picture it says.` };
      // Staged before: only compared, never written (received() checked the kept pictures' bytes), so a delivery that is
      // not this one leaves nothing behind. Otherwise kept, and a picture kept before whose bytes changed on the disk is
      // refused here (putMedia): never this submission's.
      const hash = already ? createHash('sha256').update(made.picture.data).digest('hex') : await staging.putMedia(made.picture.data);
      attachments.push({
        attachmentId: meta.attachmentId,
        name: meta.name,
        mediaType: meta.mediaType,
        hash,
        bytes: made.picture.data.length,
        width: made.picture.width,
        height: made.picture.height
      });
    }
  } finally {
    await spool.release();
  }

  // Asked again before anything says the submission is here: the binding may have moved while the pictures were made.
  const moved = await paused();
  if (moved) return moved;
  const proposal = { context, payloadDigest: incoming.payloadDigest, brief: incoming.brief, body, attachments };
  if (already) {
    const kept = await staging.proposal(receipt);
    if (!kept || canonicalJson(kept) !== canonicalJson(proposal)) return { status: 'conflict' };
    await staging.settle();
    return { status: 'already', receipt, proposal };
  }
  try {
    await staging.putProposal(proposal);
  } catch (e) {
    if (e instanceof EditorialConflictError) return { status: 'conflict' };
    throw e;
  }
  await staging.putReceipt(receipt);
  // Even a slot an earlier, broken-off try had written is on the disk for good before the relay is told.
  await staging.settle();
  return { status: 'stored', receipt, proposal };
}
