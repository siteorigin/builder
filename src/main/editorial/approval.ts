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
 * Before it changes the project, it is recorded as started; once it has, its outcome. One found started with no
 * outcome (the app stopped part way) is left for the owner as interrupted, and never tried again unattended. Once it is
 * accepted, the writer is sent the owner's acceptance (sealed and kept first, staging.ts), and when the owner also
 * turned on Auto-deploy for the grant and the bound host, the site is deployed (deploy.ts), or the approval recorded as
 * Accepted for next site publish.
 */
import { toBase64Url } from '@shared/editorial/bytes';
import { sealDecision } from '@shared/editorial/envelope';
import type { DecisionBody } from '@shared/editorial/briefs';
import type { EntryDecisionResult } from './entries';
import type { PageApplyResult } from './apply-pages';
import { effectiveExpiry, type EditorialAuthority, type EditorialKeyStore, type StoredGrant, type WorkingCopy } from './keys';
import { verifyDelivery, type Delivery, type EditorialStaging, type Reply, type StagedProposal, type SubmissionRef } from './staging';

/** How long before a grant lapses an approval resting on it is no longer started or saved. */
const EXPIRY_MARGIN_MS = 60_000;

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
  revoke(grantId: string): void {
    this.revoked.add(grantId);
    this.changes++;
  }
  changed(): void {
    this.changes++;
  }
  /**
   * Whether an approval begun at `epoch`, resting on `grantIds`, may still be saved: nothing changed, none revoked, and
   * the monotonic clock (which a clock set back never stretches) short of `deadline` (performance.now()).
   */
  holds(grantIds: readonly string[], epoch: number, deadline: number): boolean {
    return this.changes === epoch && grantIds.every((id) => !this.revoked.has(id)) && performance.now() < deadline;
  }
}

/** Whose trust an approval rests on: the writer's own grant, or the Editor's whose acceptance it carries out. */
export type Trusted = { grant: StoredGrant; decisionId: string | null };

const scopeOf = (g: StoredGrant) => g.registration.header.grant;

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
export type DeployResult = { result: 'deployed'; deployId: string } | { result: 'next-publish' | 'unknown'; reason: string };

export interface ApprovalDeps {
  copy: WorkingCopy;
  keys: EditorialKeyStore;
  staging: EditorialStaging;
  fence: TrustFence;
  /** Approve an entry proposal unattended (decideEntryProposal with `unattended`), saved only while `still()`. */
  approveEntry(
    ref: SubmissionRef & { payloadDigest: string },
    proposal: StagedProposal,
    still: () => boolean
  ): Promise<EntryDecisionResult>;
  /** Accept a page proposal unattended (applyPageProposal with `unattended`), saved only while `still()`. */
  approvePage(ref: SubmissionRef, proposal: StagedProposal, still: () => boolean): Promise<PageApplyResult>;
  /** Before the approval: whether the site at `bindingId` is exactly the project now (deployBaseline). */
  baseline(bindingId: string): Promise<{ baseline: string; authored: string } | { reason: string }>;
  /** Once it landed at `revision`: deploy it, held to the baseline (HostingPublishing.publishEditorial). */
  deploy(bindingId: string, baseline: { baseline: string; authored: string }, revision: number): Promise<DeployResult>;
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

/**
 * Approve the submission `submissionId` unattended, when the owner's trust covers it and it lands cleanly. Resolves
 * once it is recorded either way; never rejects for anything about the submission itself.
 */
export async function considerUnattended(deps: ApprovalDeps, mailboxId: string, submissionId: string): Promise<void> {
  const now = deps.now ?? Date.now;
  const { staging } = deps;
  const ref = { mailboxId, submissionId };
  if (await staging.outcome(ref)) return;
  const a = await deps.keys.authority(deps.copy);
  if (!a || a.mailboxId !== mailboxId) return;
  const trusted = await staging.trustedProposal(ref, a.owner.signing.publicKey);
  if (!trusted) return;
  const { proposal, delivery } = trusted;
  // Decided by the owner already: nothing for this to do.
  if ((await staging.decision(ref, 'approve')) || (await staging.decision(ref, 'accept-draft')) || (await staging.reply(ref))) return;
  const outcome = (result: 'accepted' | 'review' | 'interrupted', reasons: string[]) =>
    staging.putOutcome({ mailboxId, submissionId, payloadDigest: delivery.relay.digest, result, reasons, at: now() });
  const started = await staging.autoStart(ref);
  if (started) {
    await outcome('interrupted', ['An unattended approval of this submission stopped part way. Check it before deciding.']);
    return;
  }
  const grantOf = (grantId: string, generation: number) =>
    a.grants.find((g) => scopeOf(g).grantId === grantId && scopeOf(g).generation === generation) ?? null;
  const writer = grantOf(proposal.context.grantId, proposal.context.generation);
  if (!writer) return;
  const reviews: Array<{ editor: StoredGrant; decisionId: string; body: DecisionBody }> = [];
  for (const d of await staging.deliveries()) {
    if (d.mailboxId !== mailboxId || d.relay.kind !== 'decision' || d.submissionId !== submissionId || !d.review) continue;
    const signer = d.envelope.context.kind === 'decision' ? d.envelope.context.signer : null;
    if (signer?.kind !== 'grant' || !(await verifyDelivery(a.owner.signing.publicKey, d))) continue;
    const editor = grantOf(signer.grantId, signer.generation);
    if (editor) reviews.push({ editor, decisionId: d.relay.messageId, body: d.review });
  }
  const at = now();
  const trust = unattendedTrust(writer, proposal.context.assignmentId, reviews, at);
  if (!trust) return;

  const resting = [...new Set([scopeOf(writer).grantId, scopeOf(trust.grant).grantId])];
  const epoch = deps.fence.epoch;
  // By the monotonic clock: the earlier of the two grants' ends, less the margin.
  const ends = Math.min(effectiveExpiry(writer), effectiveExpiry(trust.grant)) - EXPIRY_MARGIN_MS;
  const deadline = performance.now() + (ends - at);
  const still = () => deps.fence.holds(resting, epoch, deadline);
  // Where it may be deployed, judged on the project before it changes.
  const bindingId = trust.grant.policy.autoDeploy?.bindingId ?? null;
  const baseline = bindingId ? await deps.baseline(bindingId) : null;
  if (!still()) return;

  await staging.putAutoStart({
    mailboxId,
    submissionId,
    payloadDigest: delivery.relay.digest,
    grantId: scopeOf(trust.grant).grantId,
    generation: scopeOf(trust.grant).generation,
    decisionId: trust.decisionId,
    at
  });
  const receipt = { ...ref, payloadDigest: delivery.relay.digest };
  let landed: EntryDecisionResult | PageApplyResult;
  try {
    landed =
      proposal.brief.target === 'entry' ? await deps.approveEntry(receipt, proposal, still) : await deps.approvePage(ref, proposal, still);
  } catch (e) {
    await outcome('interrupted', [`The approval stopped: ${(e as Error).message}`]);
    return;
  }
  const problem = notAccepted(landed);
  if (problem) {
    await outcome('review', [problem]);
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
        : await deps.deploy(bindingId, baseline, revision).catch((e: unknown) => ({
            result: 'unknown' as const,
            reason: (e as Error).message
          }));
  await staging.putDeploy({
    mailboxId,
    submissionId,
    result: deployed.result,
    reason: deployed.result === 'deployed' ? null : deployed.reason.slice(0, 500),
    deployId: deployed.result === 'deployed' ? deployed.deployId : null,
    at: now()
  });
}
