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
 * A decision that changes the project lands as one change of the host's (one step of History), through the grant
 * only this service gives (engine/editorial-sync.ts), with the pictures it places promoted into the library first:
 * only those, each once, whatever attachments came with it.
 *
 * It is made safe to try again after a stop at any point. A new entry's ID is made from the submission, so a second
 * try finds the first one's entry; a revision is read against the entry as it is, so a second try finds it already
 * there and changes nothing; a picture is the library's own once its bytes are, never a second record. Before a
 * decision changes the project, its intent is recorded, and once it has, the decision: a try that finds the intent but
 * no decision, and the project not holding the change (it never landed, or was taken back since), lands it again only
 * when the host says so (`again`), so nothing is ever applied twice on its own.
 */
import { createHash } from 'node:crypto';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { canonicalJson } from '@shared/editorial/bytes';
import { checkBriefDigest, submissionProblem, type EntryBrief } from '@shared/editorial/briefs';
import type { AttachmentDescriptor } from '@shared/editorial/wire';
import type { EditorialSyncGrant } from '@engine/editorial-sync';
import { planEntryProposal, type EntryConflict, type EntryTarget } from '@pipeline/editorial-entries';
import type { DecisionRecord, EditorialStaging, EntryDecision, ReceiptRef, SubmissionRef } from './staging';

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
    opts: { label: string; source: 'user'; editorialSync: EditorialSyncGrant }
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

/** Each submission's decisions, one at a time: two never race to land it. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, f: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(f);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/**
 * Land the host's `decision` about the staged entry proposal `ref`. `again`: the host says to land a decision an
 * earlier try may have landed and lost (one `interrupted` names).
 */
export function decideEntryProposal(
  deps: DecisionDeps,
  ref: ReceiptRef,
  decision: EntryDecision,
  opts: { again?: boolean } = {}
): Promise<EntryDecisionResult> {
  return serial(`${ref.mailboxId}\n${ref.submissionId}`, () => decide(deps, ref, decision, opts.again === true));
}

async function decide(deps: DecisionDeps, ref: ReceiptRef, decision: EntryDecision, again: boolean): Promise<EntryDecisionResult> {
  const { session, staging } = deps;
  const now = deps.now ?? Date.now;
  const prior = await staging.decision(ref);
  if (prior) return { status: 'decided', record: prior };
  if (!(await staging.received(ref))) return { status: 'refused', reason: 'That submission is not staged whole.' };
  const proposal = await staging.proposal(ref);
  if (!proposal || proposal.payloadDigest !== ref.payloadDigest)
    return { status: 'refused', reason: 'That submission is not staged whole.' };
  if (proposal.brief.target !== 'entry' || proposal.body.target !== 'entry')
    return { status: 'refused', reason: 'That submission is not a collection entry.' };
  const brief = proposal.brief as EntryBrief;
  const body = proposal.body;
  // The owner's own brief, as issued, and a draft that keeps to it: checked when it was staged, and again here.
  if (!(await checkBriefDigest(brief))) return { status: 'refused', reason: 'The brief this submission answers is damaged.' };
  const manifest = body.attachments.map((a) => ({ attachmentId: a.attachmentId, plainBytes: a.bytes }) as AttachmentDescriptor);
  const problem = submissionProblem(brief, body, manifest);
  if (problem) return { status: 'refused', reason: problem };
  const record = (target: EntryTarget, outcome: DecisionRecord['outcome'], decided: EntryDecision) =>
    staging.putDecision({
      mailboxId: ref.mailboxId,
      submissionId: ref.submissionId,
      payloadDigest: ref.payloadDigest,
      decision: decided,
      collectionId: target.collectionId,
      entryId: target.entryId,
      outcome,
      at: now()
    });

  let intended = false;
  for (let i = 0; i < TRIES; i++) {
    const revision = session.revision;
    const plan = await planEntryProposal(session.state, {
      brief,
      draft: body.draft,
      decision,
      newEntryId: editorialEntryId(ref),
      pictures: proposal.attachments
    });
    if (plan.status === 'refused' || plan.status === 'conflict') return plan;
    const intent = await staging.intent(ref);
    if (plan.status === 'unchanged') {
      // The project holds the decision already: an earlier try's, whose record was lost, says what was decided.
      const kept = await record(plan.target, 'unchanged', intent?.decision ?? decision);
      return kept.outcome === 'unchanged' ? { status: 'unchanged', target: plan.target } : { status: 'decided', record: kept };
    }
    const { target } = plan;
    // A published entry stays on the website as it is: the revision is accepted, and kept here until it is approved.
    if (decision === 'accept-draft' && plan.published === true) {
      await staging.putAccepted({
        mailboxId: ref.mailboxId,
        submissionId: ref.submissionId,
        payloadDigest: ref.payloadDigest,
        collectionId: target.collectionId,
        entryId: target.entryId,
        baseDigest: brief.baseDigest,
        at: now()
      });
      return { status: 'staged', target };
    }
    if (intent && !intended && !again) return { status: 'interrupted', target };
    if (!intended) {
      await staging.putIntent({
        mailboxId: ref.mailboxId,
        submissionId: ref.submissionId,
        payloadDigest: ref.payloadDigest,
        decision,
        collectionId: target.collectionId,
        entryId: target.entryId,
        mode: target.mode,
        at: now()
      });
      intended = true;
    }
    const landed = await session.withImport(async (): Promise<ApplyResult | EntryDecisionResult> => {
      // Only the pictures the change places, each once: an attachment it no longer uses stays staged.
      const known = Object.values(session.state.assets.assets);
      const added: AssetRecord[] = [];
      const promoted = new Map<string, string>();
      for (const id of plan.attachments) {
        let made: { record: AssetRecord; existing: boolean };
        try {
          const picture = await staging.media(ref, id);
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
      const operations: EditOperation[] = [
        ...added.map((asset) => ({ type: 'asset.add', asset }) as EditOperation),
        plan.operation(promoted)
      ];
      const title =
        brief.mode === 'create' ? body.draft.title.trim() : session.state.collections[target.collectionId].entries[target.entryId].title;
      return session.apply(
        { operations, expectedRevision: revision },
        {
          label: decision === 'approve' ? `Approve “${title}”` : `Accept “${title}” as a draft`,
          source: 'user',
          editorialSync: { target, assets: added.map((a) => a.id) }
        }
      );
    });
    if ('status' in landed) return landed;
    if (landed.ok) {
      await record(target, target.mode === 'create' ? 'created' : 'updated', decision);
      return { status: target.mode === 'create' ? 'created' : 'updated', target, revision: landed.revision, drift: plan.drift };
    }
    // The project moved on while the pictures were promoted: planned again against it.
    if (landed.error?.code === 'STALE_REVISION') continue;
    return { status: 'refused', reason: landed.error?.message ?? 'The proposal could not be saved.' };
  }
  return { status: 'busy' };
}
