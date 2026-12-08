/**
 * The host's decision about a contributor's entry proposal (#4336), landed in the project. The proposal is the one
 * staged under `.siteorigin/editorial/` (staging.ts) with every picture it came with; its brief says which entry it
 * writes (pipeline/editorial-entries.ts says how).
 *
 *                     new entry                 a draft entry            a published entry
 *   Accept as draft   made, as a draft          changed, still a draft   left as it is: the revision is kept here,
 *                                                                        accepted, until it is approved
 *   Approve           made, and published       changed, and published   changed, and still published
 *
 * Approving a proposal accepted as a draft into the project publishes its entry as it is, with whatever the host did to
 * it since: the proposal is not written over it again, unless the acceptance was taken back (the entry is again as the
 * brief showed it), when the approval lands the proposal itself. An approval is the last decision about a submission.
 *
 * A decision that changes the project lands as one change of the host's (one step of History), through the grant
 * only this service gives (engine/editorial-sync.ts), with the pictures it places promoted into the library first:
 * only those, each once, whatever attachments came with it.
 *
 * It is made safe to try again after a stop at any point. A new entry's ID is made from the submission, so a second
 * try finds the first one's entry; a revision is read against the entry as it is, so a second try finds it already
 * there and changes nothing; a picture is the library's own once its bytes are, never a second record. Before a
 * decision changes the project, its intent is recorded, and once it has, the decision: a try that finds the intent but
 * no decision (of either kind), and the project not holding the change (it never landed, or was taken back since),
 * lands it again only when the host says so (`again`), so nothing is ever applied twice on its own. An intent is taken
 * back only when every save of its decision was refused outright, which saves nothing. Nothing is recorded once the
 * project has closed, but what a save that landed did.
 */
import { createHash } from 'node:crypto';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { canonicalJson } from '@shared/editorial/bytes';
import { checkBriefDigest, submissionProblem, type EntryBrief } from '@shared/editorial/briefs';
import type { PlaceChoice } from '@shared/editorial/review';
import type { AttachmentDescriptor } from '@shared/editorial/wire';
import type { EditorialSyncGrant } from '@engine/editorial-sync';
import { planEntryProposal, type EntryConflict, type EntryTarget } from '@pipeline/editorial-entries';
import {
  ENTRY_DECISIONS,
  type DecisionIntent,
  type DecisionRecord,
  type EditorialStaging,
  type EntryDecision,
  type ReceiptRef,
  type StagedProposal,
  type SubmissionRef
} from './staging';

/** What a decision came to. */
export type EntryDecisionResult =
  /** Landed: the entry made or changed, at the project's `revision`. */
  | { status: 'created' | 'updated'; target: EntryTarget; revision: number; drift: EntryConflict[] }
  /** The entry already holds the proposal: nothing changed, and the decision is recorded. */
  | { status: 'unchanged'; target: EntryTarget }
  /** A published entry's revision accepted as a draft: kept in `.siteorigin/editorial/`, the entry left as it is. */
  | { status: 'staged'; target: EntryTarget }
  /** Decided before: the record of that decision. */
  | { status: 'decided'; record: DecisionRecord }
  /** An earlier try of this decision stopped before it was recorded, and the project does not hold it: say `again` to land it. */
  | { status: 'interrupted'; target: EntryTarget }
  /** The host and the writer both changed the same places since the brief: each place, as it was, is and is proposed. */
  | { status: 'conflict'; conflicts: EntryConflict[] }
  | { status: 'refused'; reason: string }
  /** The project kept changing while the decision was being made: try again. */
  | { status: 'busy' };

/** The project a decision lands in, as its open session is. */
export interface DecisionSession {
  readonly state: ProjectState;
  readonly revision: number;
  apply(
    batch: { operations: EditOperation[]; expectedRevision?: number },
    opts: { label: string; source: 'user'; editorialSync: EditorialSyncGrant; stillWanted: () => boolean }
  ): Promise<ApplyResult>;
  /** Run `fn` while the session holds off sweeping files no record names (pictures written before their records). */
  withImport<T>(fn: () => Promise<T>): Promise<T>;
}

export interface DecisionDeps {
  session: DecisionSession;
  /** The project's staged proposals (createEditorialStaging on its folder). */
  staging: EditorialStaging;
  /**
   * Bring a picture into the library (importImageBytes, under the session's write fence): its record, whether the
   * library had it already (the same bytes, its file given back when it had gone), as every other import does.
   */
  importImage(fileName: string, bytes: Buffer, known: AssetRecord[]): Promise<{ record: AssetRecord; existing: boolean }>;
  /** Whether the project the decision began in is still the one open, and wanted: nothing is written once it is not. */
  current(): boolean;
  now?: () => number;
}

/** How many times a decision is planned again when the project changed under it. */
const TRIES = 3;

/** The ID a submission's new entry takes: the same every time it is decided, and like no other's. */
export function editorialEntryId(ref: SubmissionRef): string {
  return `en_${createHash('sha256')
    .update(canonicalJson(['editorial-entry', ref.mailboxId, ref.submissionId]))
    .digest('hex')
    .slice(0, 32)}`;
}

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
/** An attachment's file name for the library: its own name, with the extension of what it is. */
const fileNameOf = (name: string, mediaType: string) => `${name.replace(/\.[^.]*$/, '').trim() || 'Contributor photo'}${EXT[mediaType]}`;

/**
 * A project's decisions, one at a time: two never race to land one submission, or to promote the same picture for two
 * (each would write its own file, one of them left over).
 */
const queues = new WeakMap<DecisionSession, Promise<unknown>>();
function serial<T>(session: DecisionSession, f: () => Promise<T>): Promise<T> {
  const run = (queues.get(session) ?? Promise.resolve()).then(f);
  queues.set(
    session,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

const CLOSED: EntryDecisionResult = { status: 'refused', reason: 'The project is no longer open.' };

/**
 * The refusals of a save that saved nothing (ProjectSession.apply): any other, such as a file changed on disk part way
 * through a save its journal may yet finish, may have.
 */
export const SAVED_NOTHING = new Set(['STALE_REVISION', 'SCOPE_MISMATCH', 'VALIDATION_FAILED', 'INVALID_ARGUMENT', 'CANCELLED']);

export interface DecideOptions {
  /** The host says to land a decision an earlier try may have landed and lost (one `interrupted` names). */
  again?: boolean;
  /**
   * An unattended approval (#4341), of exactly this proposal (read back from its owner-signed delivery record,
   * trustedProposal): it lands only on the base its brief showed (EntryProposalInput.strict), its pictures only as that
   * proposal hashed them, and never over an acceptance or an earlier try.
   */
  unattended?: StagedProposal;
  /** The owner's choices at places both changed since the brief (EntryProposalInput.choices). */
  choices?: readonly PlaceChoice[];
  /** Whether the owner's approval puts a draft entry on the website, as they were shown (EntryProposalInput.publish). */
  publish?: boolean;
}

/** Land the host's `decision` about the staged entry proposal `ref`. */
export function decideEntryProposal(
  deps: DecisionDeps,
  ref: ReceiptRef,
  decision: EntryDecision,
  opts: DecideOptions = {}
): Promise<EntryDecisionResult> {
  return serial(deps.session, () =>
    decide(deps, ref, decision, opts.again === true, opts.unattended ?? null, opts.choices ?? [], opts.publish)
  );
}

async function decide(
  deps: DecisionDeps,
  ref: ReceiptRef,
  decision: EntryDecision,
  again: boolean,
  unattended: StagedProposal | null,
  choices: readonly PlaceChoice[],
  publish?: boolean
): Promise<EntryDecisionResult> {
  const { session, staging } = deps;
  const now = deps.now ?? Date.now;
  // An approval is the last word; an acceptance as a draft stands until it is approved.
  const approved = await staging.decision(ref, 'approve');
  if (approved) return { status: 'decided', record: approved };
  const accepted = await staging.decision(ref, 'accept-draft');
  if (accepted && decision === 'accept-draft') return { status: 'decided', record: accepted };
  if (!(await staging.received(ref))) return { status: 'refused', reason: 'That submission is not staged whole.' };
  if (unattended && (again || decision !== 'approve'))
    return { status: 'refused', reason: 'Only an approval is made unattended, and never landed again.' };
  const proposal = unattended ?? (await staging.proposal(ref));
  if (!proposal || proposal.payloadDigest !== ref.payloadDigest)
    return { status: 'refused', reason: 'That submission is not staged whole.' };
  if (proposal.brief.target !== 'entry' || proposal.body.target !== 'entry')
    return { status: 'refused', reason: 'That submission is not a collection entry.' };
  const brief = proposal.brief as EntryBrief;
  const body = proposal.body;
  const pictures = proposal.attachments;
  // The owner's own brief, as issued, and a draft that keeps to it: checked when it was staged, and again here.
  if (!(await checkBriefDigest(brief))) return { status: 'refused', reason: 'The brief this submission answers is damaged.' };
  const manifest = body.attachments.map((a) => ({ attachmentId: a.attachmentId, plainBytes: a.bytes }) as AttachmentDescriptor);
  const problem = submissionProblem(brief, body, manifest);
  if (problem) return { status: 'refused', reason: problem };
  /** The decision recorded; after a no-op only while the project is open (null when not), after a save always. */
  const record = (target: EntryTarget, outcome: DecisionRecord['outcome'], wanted?: () => boolean) =>
    staging.putDecision(
      {
        mailboxId: ref.mailboxId,
        submissionId: ref.submissionId,
        payloadDigest: ref.payloadDigest,
        decision,
        collectionId: target.collectionId,
        entryId: target.entryId,
        outcome,
        at: now()
      },
      wanted
    );

  // The intent this call kept, taken back when every save of it was refused outright: one that throws, or is refused
  // in any other way, may have saved (or may yet, when the project's journal finishes it), and keeps it.
  let own: DecisionIntent | null = null;
  /** How far the unrecorded tries were checked: none yet, this kind's, or both (before writing the proposal). */
  let checked: 'none' | 'own' | 'both' = 'none';
  /**
   * An intent with no decision of its kind: a try that may have saved, unrecorded. Of this decision's kind, or of either
   * when this one writes the proposal (an approval that only publishes what was accepted writes none of it again).
   */
  const pending = async (content: boolean) => {
    for (const k of content ? ENTRY_DECISIONS : [decision])
      if ((await staging.intent(ref, k)) && !(await staging.decision(ref, k))) return true;
    return false;
  };
  let unsure = false;
  const result = await land();
  if (own && !unsure && result.status !== 'created' && result.status !== 'updated' && result.status !== 'unchanged')
    await staging.withdrawIntent(own);
  return result;

  async function land(): Promise<EntryDecisionResult> {
    for (let i = 0; i < TRIES; i++) {
      if (!deps.current()) return CLOSED;
      const revision = session.revision;
      const state = session.state;
      const plan = await planEntryProposal(state, {
        brief,
        draft: body.draft,
        decision,
        newEntryId: editorialEntryId(ref),
        pictures,
        accepted: !!accepted,
        ...(unattended ? { strict: true } : { choices, ...(publish !== undefined ? { publish } : {}) })
      });
      if (plan.status === 'refused' || plan.status === 'conflict') return plan;
      if (!deps.current()) return CLOSED;
      if (plan.status === 'unchanged') {
        // The project holds what this decision asks for already (an earlier try's change, whose record was lost, or the
        // host's own): recorded as this decision, which changed nothing.
        const kept = await record(plan.target, 'unchanged', deps.current);
        if (!kept) return CLOSED;
        return kept.outcome === 'unchanged' ? { status: 'unchanged', target: plan.target } : { status: 'decided', record: kept };
      }
      const { target } = plan;
      // A published entry stays on the website as it is: the revision is accepted, and kept here until it is approved.
      if (decision === 'accept-draft' && plan.published === true) {
        const kept = await staging.putAccepted(
          {
            mailboxId: ref.mailboxId,
            submissionId: ref.submissionId,
            payloadDigest: ref.payloadDigest,
            collectionId: target.collectionId,
            entryId: target.entryId,
            baseDigest: brief.baseDigest,
            at: now()
          },
          deps.current
        );
        return kept ? { status: 'staged', target } : CLOSED;
      }
      // A try that may have saved this submission's change, of either kind, unrecorded: never landed again unasked.
      if (checked === 'none' || (plan.content && checked === 'own')) {
        if (!again && (await pending(plan.content))) return { status: 'interrupted', target };
        checked = plan.content ? 'both' : 'own';
      }
      if (!own) {
        const kept = await staging.putIntent(
          {
            mailboxId: ref.mailboxId,
            submissionId: ref.submissionId,
            payloadDigest: ref.payloadDigest,
            decision,
            collectionId: target.collectionId,
            entryId: target.entryId,
            mode: target.mode,
            at: now()
          },
          deps.current
        );
        if (!kept) return CLOSED;
        // Only an intent of this call's is ever taken back; one another try kept meanwhile may stand for a save.
        if (kept.stored) own = kept.intent;
        else if (!again) return { status: 'interrupted', target };
      }
      // Named as the entry is now: it may go while its pictures are promoted, and the save then says so.
      const title =
        target.mode === 'create' ? body.draft.title.trim() : state.collections[target.collectionId].entries[target.entryId].title;
      const landed = await session.withImport(async (): Promise<ApplyResult | EntryDecisionResult> => {
        // Only the pictures the change places, each once: an attachment it no longer uses stays staged.
        const known = Object.values(session.state.assets.assets);
        const added: AssetRecord[] = [];
        const promoted = new Map<string, string>();
        for (const id of plan.attachments) {
          if (!deps.current()) return CLOSED;
          let made: { record: AssetRecord; existing: boolean };
          try {
            const picture = await staging.media(ref, id);
            // Unattended, only the very picture the signed record names.
            if (unattended && picture.hash !== pictures.find((p) => p.attachmentId === id)?.hash)
              return { status: 'refused', reason: 'A staged picture has changed since it was received.' };
            made = await deps.importImage(fileNameOf(picture.name, picture.mediaType), picture.data, known);
          } catch (e) {
            return { status: 'refused', reason: (e as Error).message };
          }
          if (!made.existing && !added.some((a) => a.id === made.record.id)) {
            added.push(made.record);
            known.push(made.record);
          }
          promoted.set(id, made.record.id);
        }
        if (!deps.current()) return CLOSED;
        const operations: EditOperation[] = [
          ...added.map((asset) => ({ type: 'asset.add', asset }) as EditOperation),
          plan.operation(promoted)
        ];
        return session.apply(
          { operations, expectedRevision: revision },
          {
            label: decision === 'approve' ? `Approve “${title}”` : `Accept “${title}” as a draft`,
            source: 'user',
            editorialSync: { target, assets: added.map((a) => a.id) },
            // Nothing lands once the project stops wanting it while the change waits its turn.
            stillWanted: deps.current
          }
        );
      });
      if ('status' in landed) return landed;
      if (landed.ok) {
        await record(target, target.mode === 'create' ? 'created' : 'updated');
        return { status: target.mode === 'create' ? 'created' : 'updated', target, revision: landed.revision, drift: plan.drift };
      }
      if (!SAVED_NOTHING.has(landed.error?.code ?? '')) unsure = true;
      // The project moved on while the pictures were promoted: planned again against it.
      if (landed.error?.code === 'STALE_REVISION') continue;
      return { status: 'refused', reason: landed.error?.message ?? 'The proposal could not be saved.' };
    }
    return { status: 'busy' };
  }
}
