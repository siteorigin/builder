/**
 * The owner's Review Inbox (#4345): what the mailbox sync kept of contributors' work (staging.ts), listed by thread and
 * round, each round compared with the project as it is now, and the owner's decision about it landed and sealed back
 * to its writer.
 *
 * Only what the owner's own records vouch for is shown or decided: a submission's delivery record signed by the owner's
 * key, its proposal and pictures exactly as that record hashed them (trustedProposal), and an Editor's word only from a
 * delivery the owner signed, by an Editor grant, about that very payload.
 *
 * A round's place in its thread and what was decided of it come from the records alone: an approval (the owner's, or
 * an unattended one), the reply sealed to the writer (which says what it decided), and an acceptance into the project as
 * a draft or of a published revision kept for approval. The writer's latest round is the one the owner decides; an
 * earlier one waiting is passed over, and one accepted as a draft waits only for its approval.
 *
 * What a decision lands goes through the paths the unattended approver uses (decideEntryProposal, applyPageProposal),
 * whose saves are guarded and safe to try again, with the owner's choices at the places both changed. A decision that
 * is the owner's last word (an approval, a rejection, changes asked for) is sealed to the writer's link and kept before
 * the sync sends it; an acceptance as a draft is not, since it is not the last word.
 */
import type { ProjectState } from '@shared/types';
import { canonicalJson } from '@shared/editorial/bytes';
import type { Brief, DocumentPageBrief, EntryBrief, EntryDraft, PageCopyBrief, SubmissionBody } from '@shared/editorial/briefs';
import { compareRevision, type DiffRow, type DiffSection, type PhotoInfo, type Revision } from '@shared/editorial/diff';
import {
  REVIEW_DECISION_SCHEMA,
  type OwnerAction,
  type PlaceChoice,
  type ReviewDecisionInput,
  type ReviewDecisionResult,
  type ReviewDetail,
  type ReviewInbox,
  type ReviewMedia,
  type ReviewPlace,
  type ReviewRecommendation,
  type ReviewRef,
  type ReviewRound,
  type ReviewThread,
  type RoundState
} from '@shared/editorial/review';
import { pageProposalPlaces, type PagePlace, type PageProposal } from '@engine/editorial-pages';
import {
  currentEntryDraft,
  entryDraftAt,
  entryPaths,
  entryPlaceToken,
  planEntryProposal,
  type EntryConflict
} from '@pipeline/editorial-entries';
import { compilePageProposal } from '@engine/editorial-pages';
import { keepReply } from './approval';
import { acceptedPageId, type NewPageOverrides, type PageApplyResult } from './apply-pages';
import { editorialEntryId, type EntryDecisionResult } from './entries';
import { effectiveExpiry, generationOf, type EditorialAuthority, type StoredGrant } from './keys';
import {
  ENTRY_DECISIONS,
  verifyDelivery,
  type Delivery,
  type EditorialStaging,
  type EntryDecision,
  type ReceiptRef,
  type StagedProposal
} from './staging';

/** What the inbox reads: the project's staged records, the owner's keys and grants, and the project as it is now. */
export interface ReviewSource {
  staging: EditorialStaging;
  authority: EditorialAuthority;
  state(): ProjectState;
}

/** What a decision lands with: the open project's guarded saves, and a nudge for the sync to send a reply. */
export interface DecisionHost {
  /** decideEntryProposal for the submission, in turn with every other decision in the project. */
  landEntry(
    ref: ReceiptRef,
    decision: EntryDecision,
    opts: { choices: readonly PlaceChoice[]; again: boolean; publish: boolean }
  ): Promise<EntryDecisionResult>;
  /** applyPageProposal for the submission. */
  landPage(
    ref: ReviewRef,
    overrides: NewPageOverrides,
    opts: { choices: readonly PlaceChoice[]; publish: boolean; draftOnly: boolean; made?: boolean }
  ): Promise<PageApplyResult>;
  /** Make the draft page `pageId` public as it stands, as one History step. */
  publishPage(pageId: string, title: string): Promise<{ ok: true } | { ok: false; reason: string; unsure?: boolean }>;
  /**
   * Run `fn` while no edit lands in the project and this app still holds it (ProjectSession.whileOwner), so what it reads
   * stays true until it ends. `refused`, with `fn` never run, says why the hold could not be taken (the project is not
   * this app's to change here now). `fn` is handed the project's revision as it holds it; whether the project is still
   * open here, for a record it keeps, so one whose turn comes once the project has started closing is not kept; and
   * `blocked`, why nothing may be decided now though the hold was taken (the AI is making changes, the project is
   * closing, a save is unfinished), so `fn` can tidy up after itself while the project is still this app's.
   */
  steady<T>(
    fn: (now: { revision: number; open: () => boolean; blocked: string | null }) => Promise<T>
  ): Promise<{ value: Awaited<T> } | { refused: string }>;
  /** A reply was kept to be sent: the sync sends it. */
  replied(): void;
  now?: () => number;
}

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;
const key = (v: unknown) => (v === undefined ? '-' : canonicalJson(v));
const same = (a: unknown, b: unknown) => key(a) === key(b);
const scopeOf = (g: StoredGrant) => g.registration.header.grant;

// ---------------------------------------------------------------------------
// Reading the records
// ---------------------------------------------------------------------------

/** One round as the records have it. */
interface Kept {
  ref: ReviewRef;
  delivery: Delivery;
  proposal: StagedProposal;
  writer: StoredGrant | null;
  /** The writer's link was issued again since: the generation that sent this can no longer read a reply. */
  replaced: boolean;
  thread: string;
  state: RoundState;
  recommendations: ReviewRecommendation[];
}

/** The owner's record of `kind` about the round, only when it is about the very payload its delivery names. */
async function decided(staging: EditorialStaging, k: Pick<Kept, 'ref' | 'delivery'>, kind: EntryDecision) {
  const r = await staging.decision(k.ref, kind);
  return r && r.payloadDigest === k.delivery.relay.digest ? r : null;
}

/**
 * A try to land the round that may have saved, unrecorded: an owner's (an intent with no decision of its kind), or an
 * unattended one begun and never finished, or one that stopped part way, before the owner decided anything of it.
 */
async function interruptedTry(staging: EditorialStaging, ref: ReviewRef): Promise<boolean> {
  for (const kind of ENTRY_DECISIONS) if ((await staging.intent(ref, kind)) && !(await staging.decision(ref, kind))) return true;
  if (!(await staging.autoStart(ref).catch(() => null))) return false;
  const outcome = await staging.outcome(ref).catch(() => null);
  if (outcome && outcome.result !== 'interrupted') return false;
  return !(await staging.decision(ref, 'accept-draft')) && !(await staging.decision(ref, 'approve'));
}

/**
 * Whether the round's writer can still be told of a decision: their link kept, at the generation that sent it (one
 * issued again since cannot read a reply), not revoked, and not ended.
 */
const tells = (k: Pick<Kept, 'writer' | 'replaced'>, now: number): boolean =>
  !!k.writer && !k.replaced && !k.writer.revoked && now < effectiveExpiry(k.writer);

/** Where a round stands by its own records, before its thread says whether a later one passed it over. */
async function stateOf(staging: EditorialStaging, k: Pick<Kept, 'ref' | 'delivery'>): Promise<RoundState> {
  const digest = k.delivery.relay.digest;
  const [approved, reply, outcome, dismissed] = await Promise.all([
    decided(staging, k, 'approve'),
    staging.reply(k.ref),
    staging.outcome(k.ref),
    staging.dismissed(k.ref)
  ]);
  if (approved || reply?.decision === 'accept' || (outcome?.result === 'accepted' && outcome.payloadDigest === digest)) return 'approved';
  if (reply?.decision === 'reject' || dismissed?.payloadDigest === digest) return 'rejected';
  if (reply?.decision === 'request-changes') return 'changes-requested';
  const accepted = await staging.accepted(k.ref);
  if ((await decided(staging, k, 'accept-draft')) || accepted?.payloadDigest === digest) return 'accepted-draft';
  return 'waiting';
}

/**
 * Every round the owner's records vouch for, grouped by thread (the writer's grant and the assignment), each thread's
 * rounds in the order the writer sealed them.
 */
async function gather(src: ReviewSource): Promise<Map<string, Kept[]>> {
  const a = src.authority;
  const ownerKey = a.owner.signing.publicKey;
  // The grant at the very generation that sealed a message, a generation a reissue replaced among them: a reply goes
  // only to the link that sent the work, never to one issued since, which may be in someone else's hands.
  const grantOf = (grantId: string, generation: number) => {
    const g = a.grants.find((x) => scopeOf(x).grantId === grantId);
    return g ? generationOf(g, generation) : null;
  };
  const replaced = (grantId: string, generation: number) => {
    const g = a.grants.find((x) => scopeOf(x).grantId === grantId);
    return !!g && scopeOf(g).generation !== generation;
  };
  const deliveries: Delivery[] = [];
  for (const d of await src.staging.deliveries().catch(() => []))
    if (d.mailboxId === a.mailboxId && (await verifyDelivery(ownerKey, d))) deliveries.push(d);

  const threads = new Map<string, Kept[]>();
  for (const d of deliveries) {
    if (d.relay.kind !== 'submission' || d.envelope.context.kind !== 'submission') continue;
    const ref = { mailboxId: d.mailboxId, submissionId: d.submissionId };
    const proposal = await src.staging.proposal(ref);
    if (!proposal || proposal.payloadDigest !== d.relay.digest) continue;
    const context = d.envelope.context;
    // One brief from one link, as the writer's page threads it (relay/writer/review.ts threadKey): a reissued link's
    // work, on a brief of its own, is never passed over by, or taken for, another's.
    const thread = `${context.grantId}/${context.generation}/${context.assignmentId}/${context.baseDigest}`;
    const recommendations: ReviewRecommendation[] = [];
    for (const r of deliveries) {
      const c = r.envelope.context;
      if (r.relay.kind !== 'decision' || c.kind !== 'decision' || !r.review || r.submissionId !== d.submissionId) continue;
      if (c.subject.envelopeDigest !== d.relay.digest || c.signer.kind !== 'grant') continue;
      const editor = grantOf(c.signer.grantId, c.signer.generation);
      if (!editor || scopeOf(editor).role !== 'editor') continue;
      recommendations.push({
        editor: editor.name ?? 'An Editor',
        decision: r.review.decision,
        feedback: r.review.feedback ?? null,
        at: c.createdAt
      });
    }
    recommendations.sort((x, y) => x.at - y.at);
    const kept: Kept = {
      ref,
      delivery: d,
      proposal,
      writer: grantOf(context.grantId, context.generation),
      replaced: replaced(context.grantId, context.generation),
      thread,
      state: await stateOf(src.staging, { ref, delivery: d }),
      recommendations
    };
    threads.set(thread, [...(threads.get(thread) ?? []), kept]);
  }
  for (const rounds of threads.values()) {
    rounds.sort((x, y) => x.proposal.context.createdAt - y.proposal.context.createdAt || x.delivery.relay.seq - y.delivery.relay.seq);
    // Passed over: a round still waiting once a later one came, unless a try to land it may have saved, which stays
    // the owner's to settle.
    for (const [i, r] of rounds.entries())
      if (r.state === 'waiting' && i < rounds.length - 1 && !(await interruptedTry(src.staging, r.ref))) r.state = 'superseded';
  }
  return threads;
}

/** Where a brief's work goes, as the inbox names it. */
function whereOf(state: ProjectState, brief: Brief): string {
  switch (brief.target) {
    case 'entry':
      return own(state.collections, brief.collection.id)?.settings.name ?? brief.collection.name;
    case 'document-page':
      return brief.pageId ? (own(state.pages, brief.pageId)?.title ?? brief.snapshot.title) : 'A new page';
    case 'page-copy':
      return own(state.pages, brief.pageId)?.title ?? brief.pageTitle;
  }
}

async function roundOf(staging: EditorialStaging, k: Kept, n: number): Promise<ReviewRound> {
  const [outcome, reply] = await Promise.all([staging.outcome(k.ref), staging.reply(k.ref)]);
  const sent = reply ? await staging.sent({ mailboxId: reply.mailboxId, decisionId: reply.envelope.context.decisionId }) : null;
  return {
    ref: k.ref,
    round: n,
    sentAt: k.proposal.context.createdAt,
    state: k.state,
    note: k.proposal.body.note?.trim() || null,
    photos: k.proposal.attachments.length,
    recommendations: k.recommendations,
    unattended: outcome ? { result: outcome.result, reasons: outcome.reasons } : null,
    replySent: reply ? !!sent : null
  };
}

function threadOf(state: ProjectState, rounds: readonly Kept[]): Omit<ReviewThread, 'rounds' | 'waiting'> {
  const last = rounds[rounds.length - 1];
  const brief = last.proposal.brief;
  return {
    key: last.thread,
    title: brief.title,
    target: brief.target,
    mode: brief.target === 'page-copy' ? 'assigned' : brief.mode,
    where: whereOf(state, brief),
    collectionId: brief.target === 'entry' ? brief.collection.id : null,
    writer: { name: last.writer?.name ?? 'A writer', role: last.writer ? scopeOf(last.writer).role : 'contributor' }
  };
}

/**
 * Whether the owner has something to decide in a thread: a round waiting (its latest, or an earlier one a try may have
 * landed, which is never passed over), or a round accepted as a draft.
 */
const waits = (rounds: readonly Kept[]) => rounds.some((r) => r.state === 'accepted-draft' || r.state === 'waiting');

/** The Review Inbox's list: every thread, the newest work first. */
export async function reviewInbox(src: ReviewSource): Promise<ReviewInbox> {
  const state = src.state();
  const threads: ReviewThread[] = [];
  for (const rounds of (await gather(src)).values()) {
    const listed: ReviewRound[] = [];
    for (const [i, k] of rounds.entries()) listed.push(await roundOf(src.staging, k, i + 1));
    threads.push({ ...threadOf(state, rounds), rounds: listed.reverse(), waiting: waits(rounds) });
  }
  threads.sort((x, y) => Number(y.waiting) - Number(x.waiting) || y.rounds[0].sentAt - x.rounds[0].sentAt);
  const waiting = { all: 0, entries: 0, pages: 0, byCollection: {} as Record<string, number> };
  for (const t of threads) {
    if (!t.waiting) continue;
    waiting.all++;
    if (t.collectionId) {
      waiting.entries++;
      waiting.byCollection[t.collectionId] = (waiting.byCollection[t.collectionId] ?? 0) + 1;
    } else waiting.pages++;
  }
  return { waiting, threads };
}

// ---------------------------------------------------------------------------
// One round compared with the project
// ---------------------------------------------------------------------------

/** A round's revision as the comparison reads it: its body, and its photos by their files' digests. */
const revisionOf = (p: StagedProposal): Revision => ({
  body: p.body,
  photos: p.attachments.map((a): PhotoInfo => ({ attachmentId: a.attachmentId, name: a.name, key: a.hash }))
});

/** The rows of `sections` comparing `place`. */
const rowsAt = (sections: readonly DiffSection[], place: string): DiffRow[] =>
  sections.flatMap((s) => s.rows.filter((r) => r.place === place));

/** The label of the first row comparing `place`, or `fallback`. */
const labelAt = (sections: readonly DiffSection[], place: string, fallback: string) => rowsAt(sections, place)[0]?.label ?? fallback;

/** A draft with `value` at the entry path `path`. */
function setEntryAt(draft: EntryDraft, path: string, value: unknown): void {
  const put = (record: Record<string, unknown>, name: string) => {
    if (value === undefined) delete record[name];
    else record[name] = value;
  };
  if (path.startsWith('terms.')) put(draft.terms as Record<string, unknown>, path.slice(6));
  else if (path.startsWith('values.')) put(draft.values, path.slice(7));
  else if (path === 'seo.title') draft.seo.title = value as string;
  else if (path === 'seo.description') draft.seo.description = value as string;
  else (draft as unknown as Record<string, unknown>)[path] = value;
}

/**
 * Whether approving the round puts its entry or page on the website now: a new one (or the draft an earlier acceptance
 * made of it), or a revision of a draft. Never a worksheet's, which changes words only.
 */
function publishesOf(state: ProjectState, brief: Brief, ref: ReviewRef): boolean {
  switch (brief.target) {
    case 'entry': {
      const entries = own(state.collections, brief.collection.id)?.entries;
      const entry = own(entries, brief.mode === 'create' ? editorialEntryId(ref) : brief.entryId!);
      // By the author's own draft flag (#5504): a scheduled entry is out of drafts already.
      return brief.mode === 'create' ? !entry || entry.draft !== false : !!entry && entry.draft !== false;
    }
    case 'document-page': {
      const page = own(state.pages, brief.mode === 'create' ? acceptedPageId(ref) : brief.pageId!);
      return brief.mode === 'create' ? !page || !!page.draft : !!page?.draft;
    }
    case 'page-copy':
      return false;
  }
}

/** What the inbox works out about one round: the comparison, the places the owner changed, and what may be decided. */
interface Judged {
  compare: ReviewDetail['compare'];
  sections: DiffSection[];
  places: ReviewPlace[];
  blocked: string | null;
  publishes: boolean;
  effect: string;
}

async function judgeEntry(state: ProjectState, k: Kept, accepted: boolean): Promise<Judged> {
  const brief = k.proposal.brief as EntryBrief;
  const body = k.proposal.body as Extract<SubmissionBody, { target: 'entry' }>;
  const revision = revisionOf(k.proposal);
  const input = {
    brief,
    draft: body.draft,
    decision: 'approve' as const,
    newEntryId: editorialEntryId(k.ref),
    pictures: k.proposal.attachments,
    accepted
  };
  const plan = await planEntryProposal(state, input);
  const collection = own(state.collections, brief.collection.id)?.settings.name ?? brief.collection.name;
  if (brief.mode === 'create') {
    const made = own(own(state.collections, brief.collection.id)?.entries, editorialEntryId(k.ref));
    return {
      compare: 'start',
      sections: compareRevision(brief, null, revision),
      places: [],
      blocked: plan.status === 'refused' ? plan.reason : null,
      publishes: publishesOf(state, brief, k.ref),
      effect: made
        ? `Approving publishes the draft in ${collection} as it is now, with any changes you made to it.`
        : `Approving adds it to ${collection} and publishes it. Accepting it as a draft adds it unpublished, for you to finish.`
    };
  }
  const side = currentEntryDraft(state, brief);
  if (!side)
    return {
      compare: 'start',
      sections: compareRevision(brief, null, revision),
      places: [],
      blocked: plan.status === 'refused' ? plan.reason : 'The entry is no longer in the project.',
      publishes: false,
      effect: 'The entry it changes is no longer in the project.'
    };
  const entry = own(state.collections, brief.collection.id)!.entries[brief.entryId!];
  const draftNow = entry.draft !== false;
  // What approving leaves, the writer's change shown at every place they made one.
  const proposedAt = (p: string) =>
    p.startsWith('terms.') && entryDraftAt(body.draft, p) === undefined ? entryDraftAt(brief.snapshot, p) : entryDraftAt(body.draft, p);
  const merged = structuredClone(side.draft);
  for (const p of entryPaths(brief)) if (!same(proposedAt(p), entryDraftAt(brief.snapshot, p))) setEntryAt(merged, p, proposedAt(p));
  const current: Revision = { body: { ...body, draft: side.draft }, photos: [] };
  // Accepted into the entry before: approving writes none of the proposal again, so the entry is shown as it is.
  const asIs = accepted && (plan.status === 'unchanged' || (plan.status === 'apply' && !plan.content));
  const sections = compareRevision(brief, current, asIs ? current : { ...revision, body: { ...body, draft: merged } });
  const yours = compareRevision(brief, null, current);
  const theirs = compareRevision(brief, null, revision);
  const now = compareRevision(brief, current, current);
  const conflicts: EntryConflict[] = asIs ? [] : plan.status === 'conflict' ? plan.conflicts : plan.status === 'apply' ? plan.drift : [];
  const places = conflicts.map((c): ReviewPlace => ({
    place: c.path,
    label: labelAt(sections, c.path, c.path),
    state: c.conflict ? 'conflict' : 'kept',
    current: entryPlaceToken(side, c.path),
    yours: rowsAt(yours, c.path),
    theirs: rowsAt(theirs, c.path),
    asIs: rowsAt(now, c.path),
    ...(c.unavailable ? { unavailable: c.unavailable } : {})
  }));
  let blocked = plan.status === 'refused' ? plan.reason : null;
  // A conflict is the owner's to settle; anything else that would stop it landing, whichever way they settle it, is said now.
  if (plan.status === 'conflict') {
    const settled = await planEntryProposal(state, {
      ...input,
      choices: places.filter((p) => p.state === 'conflict').map((p) => ({ place: p.place, take: 'writer' as const, current: p.current }))
    });
    if (settled.status === 'refused') blocked = settled.reason;
  }
  return {
    compare: 'current',
    sections,
    places,
    blocked,
    publishes: publishesOf(state, brief, k.ref),
    effect: accepted
      ? draftNow
        ? 'Approving publishes the draft entry as it is now, with any changes you made to it.'
        : 'Approving keeps the published entry as it is now.'
      : draftNow
        ? 'Approving applies the changes and publishes the entry. Accepting it as a draft applies them to the draft.'
        : 'Approving changes the published entry. Accepting it as a draft keeps the changes here until you approve them, and the published entry stays as it is.'
  };
}

/** The body of a page round with each place's value as `pick` chooses it. */
function pageBody(proposal: StagedProposal, places: readonly PagePlace[], pick: (p: PagePlace) => unknown): SubmissionBody {
  const brief = proposal.brief as DocumentPageBrief | PageCopyBrief;
  const at = new Map(places.map((p) => [p.place, pick(p)]));
  if (brief.target === 'page-copy')
    return {
      ...(proposal.body as Extract<SubmissionBody, { target: 'page-copy' }>),
      draft: { changes: places.filter((p) => at.get(p.place) !== undefined).map((p) => ({ fieldId: p.place, value: at.get(p.place) })) }
    };
  return {
    ...(proposal.body as Extract<SubmissionBody, { target: 'document-page' }>),
    draft: {
      title: at.get('title') as string,
      routeHint: at.get('route') as string,
      seo: { title: at.get('seo.title') as string, description: at.get('seo.description') as string },
      regions: brief.snapshot.regions.flatMap((r) => {
        const blocks = at.get(`region:${r.regionId}`);
        return blocks === undefined ? [] : [{ regionId: r.regionId, blocks: blocks as never }];
      })
    }
  };
}

async function judgePage(state: ProjectState, k: Kept, accepted: boolean): Promise<Judged> {
  const brief = k.proposal.brief as DocumentPageBrief | PageCopyBrief;
  const proposal = { brief, draft: k.proposal.body.draft } as PageProposal;
  const revision = revisionOf(k.proposal);
  // Every attached picture stands in for the library picture it would be: what the proposal holds is checked whole.
  const standIns = new Map(k.proposal.attachments.map((a) => [a.attachmentId, `as_attachment_${a.attachmentId}`]));
  if (brief.target === 'document-page' && brief.mode === 'create') {
    const pageId = acceptedPageId(k.ref);
    const made = own(state.pages, pageId);
    const tried = made ? null : await compilePageProposal(state, proposal, standIns, { pageId });
    return {
      compare: 'start',
      sections: compareRevision(brief, null, revision),
      places: [],
      blocked: tried && !tried.ok ? tried.problem : null,
      publishes: publishesOf(state, brief, k.ref),
      effect: made
        ? 'Approving publishes the draft page as it is now, with any changes you made to it.'
        : 'Approving adds the page and publishes it. Accepting it as a draft adds it unpublished, for you to finish.'
    };
  }
  const page = own(state.pages, brief.pageId!);
  const places = pageProposalPlaces(state, proposal);
  if (!page || !places)
    return {
      compare: 'start',
      sections: compareRevision(brief, null, revision),
      places: [],
      blocked: 'The page is no longer in the project.',
      publishes: false,
      effect: 'The page it changes is no longer in the project.'
    };
  const current: Revision = { body: pageBody(k.proposal, places, (p) => (p.gone ? undefined : p.current)), photos: [] };
  const draftNow = !!page.draft;
  const prose = brief.target === 'document-page';
  // Accepted into the draft page before: approving publishes the page as it is, writing none of the proposal again, so
  // there is nothing to choose, and the page is shown as it will go.
  if (accepted)
    return {
      compare: 'current',
      sections: compareRevision(brief, current, current),
      places: [],
      blocked: null,
      publishes: publishesOf(state, brief, k.ref),
      effect:
        prose && draftNow
          ? 'Approving publishes the draft page as it is now, with any changes you made to it.'
          : 'The changes are in the page already. Approving tells the writer.'
    };
  const merged = { ...revision, body: pageBody(k.proposal, places, (p) => (p.writer && !p.gone ? p.proposed : p.current)) };
  const sections = compareRevision(brief, current, merged);
  const yours = compareRevision(brief, null, current);
  const theirs = compareRevision(brief, null, revision);
  const now = compareRevision(brief, current, current);
  const listed = places
    .filter((p) => p.owner)
    .map((p): ReviewPlace => ({
      place: p.place,
      label: labelAt(sections, p.place, p.label),
      state: p.gone ? (p.writer ? 'gone' : 'kept') : p.writer && !same(p.current, p.proposed) ? 'conflict' : 'kept',
      current: p.token,
      yours: rowsAt(yours, p.place),
      theirs: rowsAt(theirs, p.place),
      asIs: rowsAt(now, p.place),
      ...(p.gone ? { unavailable: `It is ${p.gone}.` } : {})
    }));
  // Settled the writer's way where both changed a place, and the owner's where the place is gone: anything else that
  // would stop it is said now.
  const tried = await compilePageProposal(
    state,
    proposal,
    standIns,
    undefined,
    listed
      .filter((p) => p.state !== 'kept')
      .map((p) => ({ place: p.place, take: p.state === 'gone' ? ('mine' as const) : ('writer' as const), current: p.current }))
  );
  return {
    compare: 'current',
    sections,
    places: listed,
    blocked: tried.ok || tried.conflicts?.length ? null : tried.problem,
    publishes: publishesOf(state, brief, k.ref),
    effect: !prose
      ? draftNow
        ? 'Approving changes the draft page’s words. The page stays a draft.'
        : 'Approving changes the page’s words. Accepting it as a draft keeps the changes here until you approve them.'
      : draftNow
        ? 'Approving applies the changes and publishes the page. Accepting it as a draft applies them to the draft page.'
        : 'Approving changes the published page. Accepting it as a draft keeps the changes here until you approve them.'
  };
}

/**
 * A round of a new entry or page another round of whose assignment is in the project already (accepted as a draft, or
 * approved, by the owner or unattended, or put there by a try that stopped part way), whatever generation of the link
 * sent it: what stops it making a second.
 */
function madeBefore(state: ProjectState, all: readonly Kept[], k: Kept): string | null {
  const brief = k.proposal.brief;
  if (brief.target === 'page-copy' || brief.mode !== 'create') return null;
  const madeOf = (r: Kept) =>
    brief.target === 'entry'
      ? own(own(state.collections, brief.collection.id)?.entries, editorialEntryId(r.ref))
      : own(state.pages, acceptedPageId(r.ref));
  // Accepted as a draft, and the draft still there: approving it publishes that, and makes nothing new.
  if (k.state === 'accepted-draft' && madeOf(k)) return null;
  const of = (r: Kept) => r.proposal.context;
  for (const r of all) {
    // Never the round itself: its own target, made by a try whose record was lost, is its to settle.
    if (r.ref.mailboxId !== k.ref.mailboxId || r.ref.submissionId === k.ref.submissionId) continue;
    if (of(r).grantId !== of(k).grantId || of(r).assignmentId !== of(k).assignmentId) continue;
    const made = madeOf(r);
    if (!made) continue;
    const as = `${made.draft ? 'the draft ' : ''}“${made.title}”`;
    return r.state === 'approved'
      ? `An earlier version of this is in the project already, as ${as}. Reject this one, or ask the writer for changes.`
      : `An earlier version of this is in the project already, as ${as}. Approve that version, or reject this one.`;
  }
  return null;
}

/** What the owner may decide of a round as it stands. Changes are asked for only of a writer who can be told. */
function actionsOf(state: RoundState, blocked: string | null, told: boolean): OwnerAction[] {
  const landing = (actions: OwnerAction[]) => (blocked ? actions.filter((a) => a !== 'accept-draft' && a !== 'approve') : actions);
  if (state === 'waiting')
    return landing(told ? ['accept-draft', 'approve', 'reject', 'request-changes'] : ['accept-draft', 'approve', 'reject']);
  if (state === 'accepted-draft') return landing(['approve', 'reject']);
  return [];
}

/** The round `ref` and its thread, as the records vouch for them, or null. */
async function find(src: ReviewSource, ref: ReviewRef): Promise<{ k: Kept; rounds: Kept[]; all: Kept[]; n: number } | null> {
  const threads = [...(await gather(src)).values()];
  for (const rounds of threads) {
    const n = rounds.findIndex((r) => r.ref.mailboxId === ref.mailboxId && r.ref.submissionId === ref.submissionId);
    if (n >= 0) return { k: rounds[n], rounds, all: threads.flat(), n: n + 1 };
  }
  return null;
}

/** Whether the round was accepted into the project as a draft before (the entry or page holds it now). */
const acceptedInto = async (staging: EditorialStaging, k: Kept): Promise<boolean> => !!(await decided(staging, k, 'accept-draft'));

/** One round compared with the project, with what the owner may decide of it. */
export async function reviewDetail(src: ReviewSource & Pick<DecisionHost, 'now'>, ref: ReviewRef): Promise<ReviewDetail> {
  const found = await find(src, ref);
  if (!found) throw new Error('That submission is not in this project’s inbox.');
  const { k, rounds, all, n } = found;
  // The proposal and every picture exactly as the owner's record of its delivery hashed them.
  const trusted = await src.staging.trustedProposal(ref, src.authority.owner.signing.publicKey);
  if (!trusted || trusted.proposal.payloadDigest !== k.delivery.relay.digest)
    throw new Error('That submission is not kept whole in this project.');
  const state = src.state();
  const kept = { ...k, proposal: trusted.proposal };
  const accepted = await acceptedInto(src.staging, kept);
  const judged = kept.proposal.brief.target === 'entry' ? await judgeEntry(state, kept, accepted) : await judgePage(state, kept, accepted);
  const blocked = judged.blocked ?? madeBefore(state, all, kept);
  const told = tells(kept, (src.now ?? Date.now)());
  return {
    ref,
    thread: threadOf(state, rounds),
    round: await roundOf(src.staging, kept, n),
    compare: judged.compare,
    sections: judged.sections,
    places: judged.places,
    photos: kept.proposal.attachments.map((a) => ({
      attachmentId: a.attachmentId,
      name: a.name,
      mediaType: a.mediaType,
      width: a.width,
      height: a.height
    })),
    actions: actionsOf(kept.state, blocked, told),
    publishes: judged.publishes,
    blocked,
    tells: told,
    interrupted: kept.state === 'waiting' || kept.state === 'accepted-draft' ? await interruptedTry(src.staging, ref) : false,
    effect: judged.effect
  };
}

/** An attached photo of a round, as staged (sanitized), for the inbox's preview. */
export async function reviewMedia(src: ReviewSource, ref: ReviewRef, attachmentId: string): Promise<ReviewMedia> {
  const trusted = await src.staging.trustedProposal(ref, src.authority.owner.signing.publicKey);
  if (!trusted || !trusted.proposal.attachments.some((a) => a.attachmentId === attachmentId))
    throw new Error('That photo is not kept in this project.');
  const media = await src.staging.media({ ...ref, payloadDigest: trusted.proposal.payloadDigest }, attachmentId);
  return { mediaType: media.mediaType, bytes: new Uint8Array(media.data) };
}

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

const done = (message: string): ReviewDecisionResult => ({ status: 'done', message });
const refused = (message: string): ReviewDecisionResult => ({ status: 'refused', message });

function entryAnswer(r: EntryDecisionResult, decision: EntryDecision): ReviewDecisionResult | null {
  switch (r.status) {
    case 'created':
    case 'updated':
    case 'unchanged':
    case 'staged':
      return null;
    case 'decided':
      return r.record.decision === decision ? null : refused('It was decided already.');
    case 'conflict':
      return { status: 'conflict', message: 'The entry changed where the writer’s work does. Look at it again, and choose at each place.' };
    case 'interrupted':
      return {
        status: 'interrupted',
        message: 'An earlier try of this stopped part way and may have landed. Check the entry, then decide again to land it anyway.'
      };
    case 'refused':
      return refused(r.reason);
    case 'busy':
      return refused('The project kept changing while it was being decided. Try again.');
  }
}

function pageAnswer(r: PageApplyResult): ReviewDecisionResult | null {
  if (r.status === 'applied') return null;
  if (r.status === 'conflict')
    return { status: 'conflict', message: 'The page changed where the writer’s work does. Look at it again, and choose at each place.' };
  return refused(r.reason);
}

const INTERRUPTED: ReviewDecisionResult = {
  status: 'interrupted',
  message: 'An earlier try of this stopped part way and may have landed. Check the page, then decide again to land it anyway.'
};

/** Land a round's acceptance or approval in the project: null once it has, or what stopped it. */
async function land(
  src: ReviewSource & DecisionHost,
  k: Kept,
  action: 'accept-draft' | 'approve',
  opts: { choices: readonly PlaceChoice[]; again: boolean; publish: boolean }
): Promise<ReviewDecisionResult | { message: string }> {
  const { staging } = src;
  const now = src.now ?? Date.now;
  const brief = k.proposal.brief;
  const receipt = { ...k.ref, payloadDigest: k.delivery.relay.digest };
  if (brief.target === 'entry') {
    const r = await src.landEntry(receipt, action, opts);
    const stopped = entryAnswer(r, action);
    if (stopped) return stopped;
    if (action === 'approve') return { message: 'Approved.' };
    return { message: r.status === 'staged' ? 'Kept for approval. The published entry stays as it is.' : 'Accepted as a draft.' };
  }
  const create = brief.target === 'document-page' && brief.mode === 'create';
  // The page the brief names, or the one made of this very submission: never one a record names on its own say.
  const pageId = create ? acceptedPageId(k.ref) : brief.pageId!;
  const mode = create ? ('create' as const) : ('update' as const);
  const record = (outcome: 'created' | 'updated' | 'unchanged', wanted?: () => boolean) =>
    staging.putDecision({ ...receipt, decision: action, pageId, outcome, at: now() }, wanted);

  // Kept before anything changes the page, as an entry's decision keeps its own (entries.ts): a try that finds one with
  // no decision may have saved, unrecorded, and lands again only when the owner says so. Taken back when the try is
  // known to have saved nothing.
  let mine: Awaited<ReturnType<EditorialStaging['putIntent']>> = null;
  const begin = async (): Promise<ReviewDecisionResult | null> => {
    if (!opts.again && (await interruptedTry(staging, k.ref))) return INTERRUPTED;
    const kept = await staging.putIntent({ ...receipt, decision: action, pageId, mode, at: now() });
    if (!kept) return refused('The project was closed.');
    if (!kept.stored && !opts.again) return INTERRUPTED;
    if (kept.stored) mine = kept;
    return null;
  };
  /** What stopped a landing: its intent taken back when nothing was saved. */
  const stop = async (r: ReviewDecisionResult, unsure = false): Promise<ReviewDecisionResult> => {
    if (mine && !unsure) await staging.withdrawIntent(mine.intent);
    return r;
  };
  /**
   * Landed, as the owner said to after an earlier try stopped part way: that try's intent of the other kind is settled.
   * False, with nothing recorded, when `wanted` no longer holds as the record's turn comes.
   */
  const landed = async (outcome: 'created' | 'updated' | 'unchanged', wanted?: () => boolean): Promise<boolean> => {
    if (!(await record(outcome, wanted))) return false;
    if (!opts.again) return true;
    for (const kind of ENTRY_DECISIONS) {
      if (kind === action) continue;
      const other = await staging.intent(k.ref, kind);
      if (other && !(await staging.decision(k.ref, kind))) await staging.withdrawIntent(other);
    }
    return true;
  };

  const state = src.state();
  /**
   * A decision whose landing saved nothing: recorded while no edit lands, only if `changed` finds the project still as
   * the decision was made against it, and only while the project is open here, as an entry's no-op decision is
   * (entries.ts). So a page deleted, made a draft again or changed meanwhile is never reported decided. Whenever nothing
   * is recorded, this try's intent is taken back inside the hold, while the project is still this app's; it stays only
   * when the hold could not be taken at all, and the next try then asks first.
   */
  const recordHeld = async (
    changed: (revision: number) => ReviewDecisionResult | null,
    message: string
  ): Promise<ReviewDecisionResult | { message: string }> => {
    const held = await src.steady(async ({ revision, open, blocked }): Promise<ReviewDecisionResult | { message: string }> => {
      const stale = blocked ? refused(blocked) : changed(revision);
      if (stale) return stop(stale);
      if (await landed('unchanged', open)) return { message };
      return stop(refused('The project is no longer open, so nothing was recorded.'));
    });
    return 'value' in held ? held.value : refused(held.refused);
  };
  /** A plain approval that saves nothing: the page checked as the owner was shown it. */
  const approveAsIs = () =>
    recordHeld(() => {
      const page = own(src.state().pages, pageId);
      if (!page) return refused('The page is no longer in the project.');
      if (brief.target === 'document-page' && page.draft)
        return { status: 'conflict', message: 'The page is a draft again, so approving it would publish it. Look at it again.' };
      return null;
    }, 'Approved.');

  // Accepted into the project as a draft before: approving publishes what is there now, with the owner's edits, and
  // writes none of the proposal again. A new page whose draft was deleted since is made again.
  const accepted = await acceptedInto(staging, k);
  const made = accepted ? own(src.state().pages, pageId) : undefined;
  if (action === 'approve' && accepted && (made || !create)) {
    if (!made) return refused('The page it was accepted into is no longer in the project.');
    const publishing = brief.target === 'document-page' && !!made.draft && opts.publish;
    if (publishing) {
      const began = await begin();
      if (began) return began;
      const r = await src.publishPage(pageId, made.title);
      if (!r.ok) return stop(refused(r.reason), r.unsure === true);
    }
    if (publishing) {
      await landed('updated');
      return { message: 'Approved.' };
    }
    return approveAsIs();
  }
  if (create) {
    // A plain approval, of a page the owner was shown is public already, never makes it again, public, once it is gone.
    if (action === 'approve' && !opts.publish && !own(state.pages, pageId))
      return { status: 'conflict', message: 'The page is no longer in the project. Look at it again.' };
    const began = await begin();
    if (began) return began;
    const r = await src.landPage(k.ref, action === 'approve' && opts.publish ? { publish: true } : {}, {
      choices: [],
      publish: false,
      draftOnly: false,
      // Plain, of a page shown as public: one gone since, even while this lands, is not made again.
      made: action === 'approve' && !opts.publish
    });
    const stopped = pageAnswer(r);
    if (stopped || r.status !== 'applied')
      return stop(stopped ?? refused('It could not be accepted.'), r.status === 'refused' && !!r.unsure);
    // A page made already by an earlier try whose record was lost: approving it publishes it as it is, and a plain
    // approval of it saves nothing, so it is checked and recorded as one of a page accepted before is. This try saved
    // nothing, so its intent is taken back when that is refused.
    if (action === 'approve' && r.already && !opts.publish) {
      return approveAsIs();
    }
    const page = own(src.state().pages, r.pageId);
    if (action === 'approve' && r.already && page?.draft && opts.publish) {
      const published = await src.publishPage(r.pageId, page.title);
      if (!published.ok) return stop(refused(published.reason), published.unsure === true);
    }
    await landed(r.already ? 'unchanged' : 'created');
    return { message: action === 'approve' ? 'Approved.' : 'Added as a draft page.' };
  }
  const page = own(state.pages, pageId);
  if (!page) return refused('The page is no longer in the project.');
  // A published page stays as it is: the revision is kept here, accepted, until it is approved.
  if (action === 'accept-draft' && !page.draft) {
    const kept = await staging.putAccepted({ ...receipt, pageId, baseDigest: brief.baseDigest, at: now() });
    return kept ? { message: 'Kept for approval. The published page stays as it is.' } : refused('The project was closed.');
  }
  const began = await begin();
  if (began) return began;
  const r = await src.landPage(
    k.ref,
    {},
    {
      choices: opts.choices,
      publish: action === 'approve' && brief.target === 'document-page' && opts.publish,
      draftOnly: action === 'accept-draft'
    }
  );
  const stopped = pageAnswer(r);
  if (stopped || r.status !== 'applied') return stop(stopped ?? refused('It could not be accepted.'), r.status === 'refused' && !!r.unsure);
  const message = action === 'approve' ? 'Approved.' : 'The draft page has the changes.';
  // The page held every change already, so nothing was saved: recorded only if nothing changed since it was checked.
  if (r.unchanged)
    return recordHeld(
      (revision) =>
        revision === r.revision && own(src.state().pages, r.pageId)
          ? null
          : { status: 'conflict', message: 'The project changed while this was being decided. Look at it again.' },
      message
    );
  await landed('updated');
  return { message };
}

/**
 * Seal the writer's answer to each approval the owner landed whose answer was never kept: an approval is recorded
 * before its answer is sealed, so a stop between the two leaves the writer waiting. One an unattended approval began
 * and has not finished, or finished by accepting, is its own to answer (considerUnattended), never here; one it left to
 * the owner, who approved it, is the owner's. True when one was kept.
 */
export async function finishReplies(src: ReviewSource & Pick<DecisionHost, 'now'>): Promise<boolean> {
  const now = src.now ?? Date.now;
  let kept = false;
  for (const rounds of (await gather(src)).values())
    for (const k of rounds) {
      if (!k.writer || !tells(k, now()) || !(await decided(src.staging, k, 'approve')) || (await src.staging.reply(k.ref))) continue;
      if (await src.staging.autoStart(k.ref).catch(() => true)) {
        const outcome = await src.staging.outcome(k.ref).catch(() => null);
        if (!outcome || outcome.result === 'accepted') continue;
      }
      await keepReply(src.staging, src.authority, k.delivery, k.writer, { v: 1, decision: 'accept' }, now());
      kept = true;
    }
  return kept;
}

/**
 * Land the owner's decision about a round (ReviewDecisionInput): checked against where it stands now, so a round
 * decided already, passed over by a later one, or blocked is refused, an approval that would now publish otherwise than
 * the owner was shown is sent back to be looked at again, and a conflict comes back to be looked at again.
 */
export async function decideReview(src: ReviewSource & DecisionHost, raw: ReviewDecisionInput): Promise<ReviewDecisionResult> {
  const input = REVIEW_DECISION_SCHEMA.parse(raw);
  const now = src.now ?? Date.now;
  const found = await find(src, input.ref);
  if (!found) return refused('That submission is not in this project’s inbox.');
  const { k, all } = found;
  const trusted = await src.staging.trustedProposal(input.ref, src.authority.owner.signing.publicKey);
  if (!trusted || trusted.proposal.payloadDigest !== k.delivery.relay.digest)
    return refused('That submission is not kept whole in this project.');
  const kept = { ...k, proposal: trusted.proposal };
  const state = src.state();
  const blocked = madeBefore(state, all, kept);
  const writer = kept.writer && tells(kept, now()) ? kept.writer : null;
  const allowed = actionsOf(kept.state, blocked, !!writer);
  if (!allowed.includes(input.action)) {
    if (blocked && (input.action === 'approve' || input.action === 'accept-draft')) return refused(blocked);
    if (kept.state === 'superseded') return refused('A later version of this came in. Decide that one.');
    if (input.action === 'request-changes' && (kept.state === 'waiting' || kept.state === 'accepted-draft'))
      return refused('The writer’s link has ended, so they can’t be asked for changes. Reject it, or accept it.');
    return refused('It was decided already.');
  }
  if (input.action === 'approve' && input.publishes !== publishesOf(state, kept.proposal.brief, kept.ref))
    return {
      status: 'conflict',
      message: publishesOf(state, kept.proposal.brief, kept.ref)
        ? 'It is a draft now, so approving it would publish it. Look at it again.'
        : 'It is published now, so approving it would not publish anything. Look at it again.'
    };
  const tell = async (decision: 'accept' | 'reject' | 'request-changes', feedback?: string) => {
    if (!writer) return false;
    await keepReply(src.staging, src.authority, trusted.delivery, writer, { v: 1, decision, ...(feedback ? { feedback } : {}) }, now());
    src.replied();
    return true;
  };
  const feedback = input.feedback?.trim() || undefined;
  switch (input.action) {
    case 'reject':
    case 'request-changes': {
      // An earlier try to accept it may have put it in the project: never answered otherwise unasked.
      if (!input.again && (await interruptedTry(src.staging, kept.ref)))
        return {
          status: 'interrupted',
          message: `An earlier try to accept this stopped part way, and it may be in the project already. Check the project, then decide again to ${input.action === 'reject' ? 'reject it' : 'send it back'} anyway.`
        };
      if (await tell(input.action, feedback))
        return done(input.action === 'reject' ? 'Rejected. The writer will be told.' : 'Sent back to the writer with your notes.');
      // Only a rejection gets here: a writer whose link can no longer be told is not told, and it is decided all the same.
      const dismissed = await src.staging.putDismissed({ ...kept.ref, payloadDigest: kept.delivery.relay.digest, at: now() });
      return dismissed ? done('Rejected. The writer’s link has ended, so they aren’t told.') : refused('The project was closed.');
    }
    case 'accept-draft':
    case 'approve': {
      const landed = await land(src, kept, input.action, {
        choices: input.choices,
        again: input.again === true,
        publish: input.publishes === true
      });
      if ('status' in landed) return landed;
      if (input.action === 'accept-draft') return done(landed.message);
      return done((await tell('accept')) ? `${landed.message} The writer will be told.` : landed.message);
    }
  }
}
