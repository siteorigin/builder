/**
 * Approving a contributor's submission without the owner (#4341), when the owner turned on Auto-accept for the grant
 * the approval rests on: an Author's own submission for an assignment it was given, an Editor's own, or one an Editor
 * the assignment names accepted. A Contributor's own is never approved unattended; one an Editor accepts may be.
 *
 * What lands is the proposal exactly as its owner-signed delivery record names it (staging.trustedProposal), only on
 * the base its brief showed (every field or part the brief offered, not only those the writer changed), and only
 * when the project's checks would warn of nothing new: anything else is left in the Review Inbox, with why. The trust
 * it rests on is asked again as the save's journal is about to take its place (TrustFence): a grant revoked, or the
 * owner's trust changed, meanwhile stops it whole.
 *
 * Only while this opening holds the mailbox's lease: a folder that is not consuming the mailbox approves nothing.
 *
 * Before it changes the project, it is marked started, by the one try that wins the mark; once it has, its outcome.
 * One found started with no outcome (the app stopped part way) is left for the owner as interrupted and never tried
 * again unattended, unless its save is known to have landed (an entry's save records its decision as it lands). Once it
 * is accepted, the writer is sent the owner's acceptance (sealed and kept first, staging.ts), and when the owner also
 * turned on Auto-deploy for the grant and the bound host, the site is deployed (deploy.ts), or the approval recorded as
 * Accepted for next site publish. What a stop cut short after the acceptance (the reply, the deploy's record) is
 * finished the next time it is looked at; a deploy itself is never tried again.
 */
import { toBase64Url } from '@shared/editorial/bytes';
import { sealDecision } from '@shared/editorial/envelope';
import type { DecisionBody } from '@shared/editorial/briefs';
import type { DeployBaseline } from './deploy';
import type { ProjectState } from '@shared/types';
import { editorialEntryId, type EntryDecisionResult } from './entries';
import { acceptedPageId, type PageApplyResult } from './apply-pages';
import { effectiveExpiry, type EditorialAuthority, type EditorialKeyStore, type StoredGrant, type WorkingCopy } from './keys';
import {
  verifyDelivery,
  type AutoOutcome,
  type Delivery,
  type EditorialStaging,
  type Reply,
  type StagedProposal,
  type SubmissionRef
} from './staging';

/** How long before a grant lapses an approval resting on it is no longer started or saved. */
const EXPIRY_MARGIN_MS = 60_000;

/** A grant as the fence knows it: its ID at one generation, so a reissue is never caught by a revocation of the one before. */
export const fenceKey = (grantId: string, generation: number) => `${grantId}/${generation}`;

/**
 * The owner's word on trust, as it stands in this process: a revocation or a change of policy is made here first, at
 * once, before it is written anywhere, and an unattended save asks it as its journal is about to take its place.
 */
export class TrustFence {
  private changes = 0;
  private readonly revoked = new Set<string>();
  /** How many times the owner's trust changed: an approval begun under one count is stopped by any other. */
  get epoch(): number {
    return this.changes;
  }
  revoke(grantId: string, generation: number): void {
    this.revoked.add(fenceKey(grantId, generation));
    this.changes++;
  }
  changed(): void {
    this.changes++;
  }
  /**
   * Whether an approval begun at `epoch`, resting on the grants `keys` (fenceKey), may still be saved: nothing changed,
   * none revoked, and the monotonic clock (which a clock set back never stretches) short of `deadline` (performance.now()).
   */
  holds(keys: readonly string[], epoch: number, deadline: number): boolean {
    return this.changes === epoch && keys.every((k) => !this.revoked.has(k)) && performance.now() < deadline;
  }
}

/** Whose trust an approval rests on: the writer's own grant, or the Editor's whose acceptance it carries out. */
export type Trusted = { grant: StoredGrant; decisionId: string | null };

const scopeOf = (g: StoredGrant) => g.registration.header.grant;
const keyOf = (g: StoredGrant) => fenceKey(scopeOf(g).grantId, scopeOf(g).generation);

/**
 * The grant an unattended approval of a submission rests on, or null when none of the owner's trust covers it (it
 * waits for the owner). `writer`: the grant it was made under. `reviews`: Editors' decisions about it, each with the
 * Editor's grant, as their verified delivery records have them.
 */
export function unattendedTrust(
  writer: StoredGrant,
  assignmentId: string,
  reviews: ReadonlyArray<{ editor: StoredGrant; decisionId: string; body: DecisionBody }>,
  now: number
): Trusted | null {
  const usable = (g: StoredGrant) => !g.revoked && g.policy.autoAccept && effectiveExpiry(g) - EXPIRY_MARGIN_MS > now;
  if (writer.revoked || effectiveExpiry(writer) - EXPIRY_MARGIN_MS <= now) return null;
  const assignment = scopeOf(writer).assignments.find((a) => a.assignmentId === assignmentId);
  if (!assignment) return null;
  // An Author's or an Editor's own, for an assignment it holds.
  if (scopeOf(writer).role !== 'contributor' && usable(writer)) return { grant: writer, decisionId: null };
  // An acceptance by an Editor the owner named for the assignment, at its generation, the last word of those it made.
  for (const r of [...reviews].reverse()) {
    const e = scopeOf(r.editor);
    const named = assignment.reviewers.some((x) => x.kind === 'grant' && x.grantId === e.grantId && x.generation === e.generation);
    if (!named || e.role !== 'editor') continue;
    if (r.body.decision !== 'accept') return null;
    return usable(r.editor) ? { grant: r.editor, decisionId: r.decisionId } : null;
  }
  return null;
}

/** What came of deploying, as the host publish said. */
export type DeployResult =
  { result: 'deployed'; deployId: string; reason?: string } | { result: 'next-publish' | 'unknown' | 'unchanged'; reason: string };

export interface ApprovalDeps {
  copy: WorkingCopy;
  keys: EditorialKeyStore;
  staging: EditorialStaging;
  fence: TrustFence;
  /**
   * The unbroken hold of the mailbox's lease this opening is in (MailboxSync.period), or null when it holds none:
   * nothing is approved unless it does, and nothing begun under one hold is saved or deployed under another.
   */
  holding(): number | null;
  /** Approve an entry proposal unattended (decideEntryProposal with `unattended`), saved only while `still()`. */
  approveEntry(
    ref: SubmissionRef & { payloadDigest: string },
    proposal: StagedProposal,
    still: () => boolean
  ): Promise<EntryDecisionResult>;
  /** Accept a page proposal unattended (applyPageProposal with `unattended`), saved only while `still()`. */
  approvePage(ref: SubmissionRef, proposal: StagedProposal, still: () => boolean): Promise<PageApplyResult>;
  /** The project as it is: what a new entry or page another round made is looked for in. */
  state(): ProjectState;
  /**
   * Before the approval: whether the site at `bindingId` is exactly the project now (deployBaseline), with the revision
   * that was judged at.
   */
  baseline(bindingId: string): Promise<(DeployBaseline & { revision: number }) | { reason: string }>;
  /**
   * Once it landed at `revision`: deploy it, held to the baseline (HostingPublishing.publishEditorial), only while
   * `still()`.
   */
  deploy(bindingId: string, baseline: DeployBaseline & { revision: number }, revision: number, still: () => boolean): Promise<DeployResult>;
  /** A reply was kept to be sent: the sync sends it. */
  replied(): void;
  now?: () => number;
}

/** Seal and keep the owner's decision about a submission, to be sent to its writer (and kept before it is). */
export async function keepReply(
  staging: EditorialStaging,
  a: EditorialAuthority,
  subject: Delivery,
  writer: StoredGrant,
  body: DecisionBody,
  now: number
): Promise<Reply> {
  const sealed = await sealDecision({
    mailboxId: a.mailboxId,
    signer: { kind: 'owner', key: a.owner.signing },
    subject: { submissionId: subject.submissionId, envelopeDigest: subject.relay.digest },
    ownerKey: toBase64Url(a.owner.encryption.publicKey),
    writer: { grantId: scopeOf(writer).grantId, generation: scopeOf(writer).generation, encryptionKey: writer.registration.encryptionKey },
    body,
    now
  });
  return staging.putReply({
    mailboxId: a.mailboxId,
    submissionId: subject.submissionId,
    decision: body.decision,
    envelope: sealed.envelope,
    body: sealed.body.map((f) => toBase64Url(f)),
    at: now
  });
}

/** Why a landed result is not an acceptance, or null when it is one. */
function notAccepted(r: EntryDecisionResult | PageApplyResult): string | null {
  switch (r.status) {
    case 'created':
    case 'updated':
    case 'unchanged':
      return null;
    case 'applied':
      return r.already ? 'A page from this submission is in the project already.' : null;
    case 'conflict':
      return 'reason' in r ? r.reason : 'The proposal conflicts with changes made since the brief.';
    case 'refused':
      return r.reason;
    case 'interrupted':
      return 'An earlier try of this approval stopped part way.';
    case 'busy':
      return 'The project kept changing while it was being approved.';
    case 'staged':
    case 'decided':
      return 'The submission was decided already.';
  }
}

/** The other rounds of the assignment `delivery` answers, from any generation of the same link. */
async function otherRounds(staging: EditorialStaging, delivery: Delivery): Promise<SubmissionRef[]> {
  const c = delivery.envelope.context;
  if (c.kind !== 'submission') return [];
  const refs: SubmissionRef[] = [];
  for (const d of await staging.deliveries().catch(() => [])) {
    const o = d.envelope.context;
    if (d.relay.kind !== 'submission' || o.kind !== 'submission' || d.mailboxId !== delivery.mailboxId) continue;
    if (d.submissionId === delivery.submissionId || o.grantId !== c.grantId || o.assignmentId !== c.assignmentId) continue;
    refs.push({ mailboxId: d.mailboxId, submissionId: d.submissionId });
  }
  return refs;
}

/**
 * Whether one of `others` was taken into the project or may have been, whatever is in the project now: it was accepted
 * or approved (by the owner, as a draft or for good, or unattended), or a try to land it began and never finished,
 * while the owner has not answered it.
 */
async function anotherRoundTaken(staging: EditorialStaging, others: readonly SubmissionRef[]): Promise<boolean> {
  for (const ref of others) {
    if ((await staging.decision(ref, 'approve')) || (await staging.decision(ref, 'accept-draft'))) return true;
    const outcome = await staging.outcome(ref).catch(() => null);
    if (outcome?.result === 'accepted') return true;
    // Begun and never finished (by the owner, or unattended and not left to the owner before it saved): it may have
    // landed, until the owner answers it, its entry or page not in the project.
    const begun =
      !!(await staging.intent(ref, 'approve')) ||
      !!(await staging.intent(ref, 'accept-draft')) ||
      (!!(await staging.autoStart(ref).catch(() => null)) && outcome?.result !== 'review');
    if (begun && !(await staging.reply(ref)) && !(await staging.dismissed(ref))) return true;
  }
  return false;
}

/**
 * Whether a later version of the brief `delivery` answers came (from the same link, generation, assignment and base,
 * as the Review Inbox threads them): the Inbox passes this one over, so nothing approves it unattended.
 */
async function laterRound(staging: EditorialStaging, delivery: Delivery): Promise<boolean> {
  const c = delivery.envelope.context;
  if (c.kind !== 'submission') return false;
  for (const d of await staging.deliveries().catch(() => [])) {
    const o = d.envelope.context;
    if (d.relay.kind !== 'submission' || o.kind !== 'submission' || d.mailboxId !== delivery.mailboxId) continue;
    if (d.submissionId === delivery.submissionId || o.grantId !== c.grantId || o.generation !== c.generation) continue;
    if (o.assignmentId !== c.assignmentId || o.baseDigest !== c.baseDigest) continue;
    if (o.createdAt > c.createdAt || (o.createdAt === c.createdAt && d.relay.seq > delivery.relay.seq)) return true;
  }
  return false;
}

/**
 * Approve the submission `submissionId` unattended, when the owner's trust covers it and it lands cleanly. Resolves
 * once it is recorded either way; never rejects for anything about the submission itself.
 */
export async function considerUnattended(deps: ApprovalDeps, mailboxId: string, submissionId: string): Promise<void> {
  const now = deps.now ?? Date.now;
  // Taken before anything is read: trust changed while it is read stops the approval, never lends it the new count.
  const epoch = deps.fence.epoch;
  const period = deps.holding();
  const { staging } = deps;
  const ref = { mailboxId, submissionId };
  if (period === null) return;
  const a = await deps.keys.authority(deps.copy);
  if (!a || a.mailboxId !== mailboxId) return;
  const trusted = await staging.trustedProposal(ref, a.owner.signing.publicKey);
  if (!trusted) return;
  const { proposal, delivery } = trusted;
  const grantOf = (grantId: string, generation: number) =>
    a.grants.find((g) => scopeOf(g).grantId === grantId && scopeOf(g).generation === generation) ?? null;
  const writer = grantOf(proposal.context.grantId, proposal.context.generation);
  const outcome = (result: AutoOutcome['result'], reasons: string[]) =>
    staging.putOutcome({ mailboxId, submissionId, payloadDigest: delivery.relay.digest, result, reasons, at: now() });

  /** Whether an entry's save landed: it records its decision, for this very payload, as it lands. */
  const entryLanded = async () =>
    proposal.brief.target === 'entry' && (await staging.decision(ref, 'approve'))?.payloadDigest === delivery.relay.digest;

  /**
   * What an acceptance cut short by a stop left undone: the writer's reply, and the record of the deploy it never had.
   * Only for an acceptance of this very payload that an unattended start of it marked.
   */
  const finish = async (
    done: AutoOutcome,
    unsent: { result: 'unknown' | 'next-publish'; reason: string } = {
      result: 'unknown',
      reason: 'The app stopped before the deploy was recorded, so whether the site was deployed is not known.'
    }
  ) => {
    if (done.result !== 'accepted' || done.payloadDigest !== delivery.relay.digest) return;
    const started = await staging.autoStart(ref).catch(() => null);
    if (!started || started.payloadDigest !== delivery.relay.digest) return;
    if (writer && !(await staging.reply(ref))) {
      await keepReply(staging, a, delivery, writer, { v: 1, decision: 'accept' }, now());
      deps.replied();
    }
    // Whether the deploy went before a stop is not known here (unless the caller knows it never began): said so, and
    // never tried again.
    if (started.deploy && !(await staging.deploy(ref)))
      await staging.putDeploy({ mailboxId, submissionId, ...unsent, deployId: null, at: now() });
  };

  const done = await staging.outcome(ref);
  if (done) return finish(done);
  if (await staging.autoStart(ref).catch(() => true)) {
    // Started before and never finished: landed, or left to the owner.
    const landed = await entryLanded();
    return finish(
      await outcome(
        landed ? 'accepted' : 'interrupted',
        landed ? [] : ['An unattended approval of this submission stopped part way. Check it before deciding.']
      )
    );
  }
  // Decided by the owner already (a revision accepted and kept for approval among them), or begun by the owner and
  // never finished, which is theirs to settle: nothing for this to do.
  if (
    (await staging.decision(ref, 'approve')) ||
    (await staging.decision(ref, 'accept-draft')) ||
    (await staging.intent(ref, 'approve')) ||
    (await staging.intent(ref, 'accept-draft')) ||
    (await staging.accepted(ref)) ||
    (await staging.reply(ref)) ||
    (await staging.dismissed(ref))
  )
    return;
  if (!writer) return;
  // Passed over for a later version: an Editor's acceptance that came after it never lands the earlier one.
  if (await laterRound(staging, delivery)) return;
  // A new entry or page another round of the same assignment was taken into the project as already: a second would be
  // made beside it, so the owner decides.
  const brief = proposal.brief;
  const creates = brief.target !== 'page-copy' && brief.mode === 'create';
  const others = creates ? await otherRounds(staging, delivery) : [];
  /** Whether another round's new entry or page is in the project as it is now. */
  const otherMade = () => {
    const state = deps.state();
    return others.some((r) =>
      brief.target === 'entry'
        ? Object.hasOwn(state.collections, brief.collection.id) &&
          Object.hasOwn(state.collections[brief.collection.id].entries, editorialEntryId(r))
        : Object.hasOwn(state.pages, acceptedPageId(r))
    );
  };
  if (creates && (otherMade() || (await anotherRoundTaken(staging, others)))) return;
  const reviews: Array<{ editor: StoredGrant; decisionId: string; body: DecisionBody }> = [];
  for (const d of await staging.deliveries()) {
    if (d.mailboxId !== mailboxId || d.relay.kind !== 'decision' || d.submissionId !== submissionId || !d.review) continue;
    const context = d.envelope.context;
    // About this very payload: a decision about another submission that shared its ID is not about this one.
    if (context.kind !== 'decision' || context.subject.envelopeDigest !== delivery.relay.digest) continue;
    if (context.signer.kind !== 'grant' || !(await verifyDelivery(a.owner.signing.publicKey, d))) continue;
    const editor = grantOf(context.signer.grantId, context.signer.generation);
    if (editor) reviews.push({ editor, decisionId: d.relay.messageId, body: d.review });
  }
  const at = now();
  const trust = unattendedTrust(writer, proposal.context.assignmentId, reviews, at);
  if (!trust) return;

  const resting = [...new Set([keyOf(writer), keyOf(trust.grant)])];
  // By the monotonic clock: the earlier of the two grants' ends, less the margin.
  const ends = Math.min(effectiveExpiry(writer), effectiveExpiry(trust.grant)) - EXPIRY_MARGIN_MS;
  const deadline = performance.now() + (ends - at);
  // Saved only while no other round's entry or page came back meanwhile (an undo restoring one deleted).
  const still = () => deps.holding() === period && deps.fence.holds(resting, epoch, deadline) && !otherMade();
  if (!still()) return;
  // Where it may be deployed, judged on the project before it changes.
  const bindingId = trust.grant.policy.autoDeploy?.bindingId ?? null;
  // One that cannot be judged is no baseline: the approval still goes ahead, and waits for the next publish.
  const baseline = bindingId
    ? await deps.baseline(bindingId).catch((e: unknown) => ({ reason: `The site could not be checked: ${(e as Error).message}` }))
    : null;
  if (!still()) return;

  let claimed: boolean;
  try {
    claimed = await staging.claimAutoStart({
      mailboxId,
      submissionId,
      payloadDigest: delivery.relay.digest,
      grantId: scopeOf(trust.grant).grantId,
      generation: scopeOf(trust.grant).generation,
      decisionId: trust.decisionId,
      deploy: !!bindingId,
      at
    });
  } catch (e) {
    await outcome('interrupted', [`The approval could not be marked as started: ${(e as Error).message}`]);
    return;
  }
  // Another try marked it first: that one decides.
  if (!claimed) return;
  // A later version taken in while this one was being started: left to the owner, nothing of it saved.
  if (await laterRound(staging, delivery)) {
    await outcome('review', ['A later version came while it was being accepted.']);
    return;
  }
  const receipt = { ...ref, payloadDigest: delivery.relay.digest };
  let landed: EntryDecisionResult | PageApplyResult;
  try {
    landed =
      proposal.brief.target === 'entry' ? await deps.approveEntry(receipt, proposal, still) : await deps.approvePage(ref, proposal, still);
  } catch (e) {
    // An entry that landed before what failed is accepted, and finished as any stop's is; its deploy, never begun, waits
    // for the next publish.
    if (await entryLanded().catch(() => false)) {
      const unsent = {
        result: 'next-publish',
        reason: 'The approval’s save did not finish cleanly, so the site was not deployed.'
      } as const;
      // Recorded first, so a recovery after a later failure never takes it for not known; finished all the same when it
      // cannot be (and finish tries again).
      if (bindingId) await staging.putDeploy({ mailboxId, submissionId, ...unsent, deployId: null, at: now() }).catch(() => undefined);
      return finish(await outcome('accepted', []), unsent);
    }
    await outcome('interrupted', [`The approval stopped: ${(e as Error).message}`]);
    return;
  }
  const problem = notAccepted(landed);
  if (problem) {
    // A page save that may have written before it stopped is never taken for one that saved nothing.
    const unsure = landed.status === 'refused' && 'unsure' in landed && landed.unsure === true;
    await outcome(
      unsure ? 'interrupted' : 'review',
      unsure ? [`${problem} It may have been saved in part. Check it before deciding.`] : [problem]
    );
    return;
  }
  await outcome('accepted', []);
  await keepReply(staging, a, delivery, writer, { v: 1, decision: 'accept' }, now());
  deps.replied();
  if (!bindingId || !baseline) return;
  const revision = 'revision' in landed ? landed.revision : null;
  const deployed: DeployResult =
    'reason' in baseline
      ? { result: 'next-publish', reason: baseline.reason }
      : revision === null
        ? { result: 'next-publish', reason: 'The project already held this submission.' }
        : !still()
          ? { result: 'next-publish', reason: 'The owner’s trust changed before the site was deployed.' }
          : await deps.deploy(bindingId, baseline, revision, still).catch((e: unknown) => ({
              result: 'unknown' as const,
              reason: (e as Error).message
            }));
  await staging.putDeploy({
    mailboxId,
    submissionId,
    result: deployed.result,
    reason: deployed.reason?.slice(0, 500) ?? null,
    deployId: deployed.result === 'deployed' ? deployed.deployId : null,
    at: now()
  });
}
