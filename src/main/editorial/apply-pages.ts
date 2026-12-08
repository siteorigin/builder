/**
 * Accepting a contributor's page (#4337): a staged prose page or page-copy worksheet (staging.ts), once the owner has
 * approved it, made into the project's own edits (engine/editorial-pages.ts) and saved as one History step.
 *
 * Only now do the pictures the writer attached leave `.siteorigin/editorial/` for the library, and only those the
 * accepted proposal places. The proposal is checked against the page twice: before anything is written, so a page that
 * moved on since the brief costs the library nothing, and again on the project as it is once the pictures are in, which
 * is the one saved. A worksheet's edits are a Copy Editor's: the save is refused unless the project they leave passes
 * copyEditorBatchProblem against the project as the new pictures (and nothing else) left it, so no layout, style, link
 * or form destination changes through one.
 */
import { createHash } from 'node:crypto';
import type { DocumentPageDraft, PageCopyDraft } from '@shared/editorial/briefs';
import { canonicalJson } from '@shared/editorial/bytes';
import type { ApplyResult, EditBatch, EditOperation, ToolError } from '@shared/ops';
import { sameValue } from '@shared/same';
import type { AssetRecord, ProjectState } from '@shared/types';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import {
  compilePageProposal,
  pageBriefHolds,
  pageProposalAttachments,
  type NewPageChoice,
  type PageConflict,
  type PageProposal,
  type PageProposalResult
} from '@engine/editorial-pages';
import { applyOperations } from '@pipeline/apply';
import { introducedProblems } from '@pipeline/validate';
import type { PlaceChoice } from '@shared/editorial/review';
import { SAVED_NOTHING } from './entries';
import { createEditorialStaging, type StagedProposal, type SubmissionRef } from './staging';

/** What accepting a proposal needs of the open project. */
export interface PageApplyHost {
  /** The project's folder, as opened. */
  dir: string;
  /** The project as it is now, and its revision. */
  state(): ProjectState;
  revision(): number;
  /** Whether the project is still the one open: false once it began closing or another took its place. */
  open(): boolean;
  /** Put one sanitized picture in the library's files (importPackageImage), the same picture already there being that record. */
  importPicture(
    image: { name: string; mime: string; ext: string; bytes: Buffer },
    known: AssetRecord[]
  ): Promise<{ record: AssetRecord; existing: boolean }>;
  /** Save a batch as one History step, as the editor's own edits are (ProjectSession.apply). */
  apply(batch: EditBatch, opts: { label: string; guard: (next: ProjectState | null) => ToolError | null }): Promise<ApplyResult>;
}

/** What the owner decides when accepting a new page: its title and address, where it overrules the writer's. */
export type NewPageOverrides = Omit<NewPageChoice, 'pageId'>;

/**
 * What came of it. `applied`: saved, at `revision` (`already` when an earlier acceptance made the page). `conflict`:
 * the page moved on since the brief, at each of `conflicts`, and nothing was written. `refused`: the proposal cannot be
 * applied as it is, as `reason` says, and nothing changed (unless `unsure`: the save itself failed, and may have been
 * written all the same).
 */
export type PageApplyResult =
  /** `unchanged`: the page held every change already, so nothing was saved. */
  | { status: 'applied'; pageId: string; revision: number; already?: true; unchanged?: true }
  | { status: 'conflict'; reason: string; conflicts: PageConflict[] }
  | { status: 'refused'; reason: string; unsure?: true };

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** The ID a new page accepted from a submission gets: the same however often it is accepted, so a retry finds it. */
export function acceptedPageId(ref: SubmissionRef): string {
  return `pg_${createHash('sha256')
    .update(canonicalJson(['editorial-page', ref.mailboxId, ref.submissionId]))
    .digest('hex')
    .slice(0, 24)}`;
}

/** How often a save is tried again when another edit was saved first. */
const STALE_RETRIES = 2;

/**
 * Accept the staged page proposal `ref` into the project `host` has open. Rejects only for a reason of this machine's
 * (the disk, the project's folder); every answer about the proposal itself is a result.
 */
export async function applyPageProposal(
  host: PageApplyHost,
  ref: SubmissionRef,
  overrides: NewPageOverrides = {},
  opts: {
    /**
     * An unattended approval (#4341), of exactly this proposal (read back from its owner-signed delivery record,
     * trustedProposal): saved only onto the page exactly as its brief showed it (pageBriefHolds), with its pictures only
     * as that proposal hashed them and nothing the project's checks would newly warn of. A new page made already, by
     * whatever, is never taken for this proposal's.
     */
    unattended?: StagedProposal;
    /** The owner's choices at places both changed since the brief (#4345, compilePageProposal). */
    choices?: readonly PlaceChoice[];
    /** Make a revised prose page that is a draft public with it, in the same History step (an owner's Approve & publish). */
    publish?: boolean;
    /**
     * Only into a page that is a draft when it is saved (an owner's Accept as draft): one published meanwhile is left as
     * it is, its revision for the owner to look at again.
     */
    draftOnly?: boolean;
    /** Only a new page made already (an owner's plain approval of one shown as public): one gone is not made again. */
    made?: boolean;
  } = {}
): Promise<PageApplyResult> {
  const staging = createEditorialStaging(host.dir);
  const unattended = opts.unattended ?? null;
  const choices = unattended ? [] : (opts.choices ?? []);
  const staged = unattended ?? (await staging.proposal(ref));
  if (!staged) return { status: 'refused', reason: 'That submission is not staged in this project.' };
  const receipt = { ...ref, payloadDigest: staged.payloadDigest };
  if (!(await staging.received(receipt))) return { status: 'refused', reason: 'That submission is not staged whole yet.' };
  const { brief, body } = staged;
  if (brief.target === 'entry' || body.target === 'entry' || brief.target !== body.target)
    return { status: 'refused', reason: 'That submission is not a page’s.' };
  const proposal = { brief, draft: body.draft as DocumentPageDraft | PageCopyDraft } as PageProposal;
  const pageId = brief.target === 'document-page' ? (brief.pageId ?? acceptedPageId(ref)) : brief.pageId;
  const create = brief.target === 'document-page' && brief.mode === 'create' ? { ...overrides, pageId } : undefined;
  if (!host.open()) return { status: 'refused', reason: 'The project was closed.' };
  const gone: PageApplyResult = { status: 'refused', reason: 'The page is no longer in the project. Look at it again.' };
  if (create && opts.made && !Object.hasOwn(host.state().pages, pageId)) return gone;
  if (create && Object.hasOwn(host.state().pages, pageId))
    return unattended
      ? { status: 'refused', reason: 'A page from this submission is in the project already.' }
      : { status: 'applied', pageId, revision: host.revision(), already: true };

  const attachments = pageProposalAttachments(proposal);
  const answer = (r: Extract<PageProposalResult, { ok: false }>): PageApplyResult =>
    r.conflicts?.length ? { status: 'conflict', reason: r.problem, conflicts: r.conflicts } : { status: 'refused', reason: r.problem };
  // Checked against the page before any picture is written, as the save will check it: each attached picture stands
  // in for the library record it will be, so a proposal the page moved on from, or one the save would refuse, costs
  // the library nothing. Each stand-in is named for its attachment, which no library record is.
  const stand = attachments.map((id): AssetRecord => ({
    ...STAND_IN,
    id: `as_attachment_${id}`,
    file: `static/assets/${id}.png`,
    hash: id
  }));
  const first = host.state();
  const tried = await compilePageProposal(first, proposal, new Map(attachments.map((id, i) => [id, stand[i].id])), create, choices);
  if (!tried.ok) return answer(tried);
  const standOps = stand.map((asset) => ({ type: 'asset.add', asset }) as EditOperation);
  let dry: string | null;
  try {
    dry = saveProblem(first, applyOperations(first, [...standOps, ...tried.operations]).state, standOps, tried, !!create);
  } catch (e) {
    dry = (e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '');
  }
  if (dry) return { status: 'refused', reason: dry };

  // The pictures the proposal places, from the staged copies, each into the library's files: only those of the places
  // that land, never one of a place the owner kept as theirs.
  const known = Object.values(host.state().assets.assets);
  const promoted = new Map<string, string>();
  const added: AssetRecord[] = [];
  const reused = new Map<string, string>();
  for (const attachmentId of tried.attachments) {
    if (!host.open()) return { status: 'refused', reason: 'The project was closed.' };
    const media = await staging.media(receipt, attachmentId);
    if (unattended && media.hash !== unattended.attachments.find((a) => a.attachmentId === attachmentId)?.hash)
      return { status: 'refused', reason: 'A staged picture has changed since it was received.' };
    const ext = EXT[media.mediaType];
    const name =
      media.name
        .replace(/\.[^.]*$/, '')
        .replace(/[-_]+/g, ' ')
        .trim() || 'Image';
    const { record, existing } = await host.importPicture({ name, mime: media.mediaType, ext, bytes: media.data }, known);
    if (!existing) {
      added.push(record);
      known.push(record);
      // The library's already, not one this proposal brought (the same picture attached twice).
    } else if (!added.some((a) => a.id === record.id)) reused.set(record.id, record.hash);
    promoted.set(attachmentId, record.id);
  }
  const assetOps = added.map((asset) => ({ type: 'asset.add', asset }) as EditOperation);

  for (let attempt = 0; ; attempt++) {
    if (!host.open()) return { status: 'refused', reason: 'The project was closed.' };
    // The project and its revision read together: an edit saved while the proposal is checked makes the save stale,
    // and it is checked again, rather than saved over.
    const before = host.state();
    const revision = host.revision();
    // A library picture the attachment turned out to be must still be that picture.
    if ([...reused].some(([id, hash]) => before.assets.assets[id]?.hash !== hash))
      return { status: 'refused', reason: 'A picture the proposal places changed in the library while it was being accepted.' };
    if (unattended && !(await pageBriefHolds(before, proposal.brief)))
      return { status: 'refused', reason: 'The page changed since the brief was issued.' };
    const compiled = await compilePageProposal(before, proposal, promoted, create, choices);
    if (!compiled.ok) return answer(compiled);
    if (create && opts.made && !own(before.pages, pageId)) return gone;
    if (opts.draftOnly && !create && !own(before.pages, compiled.pageId)?.draft)
      return {
        status: 'refused',
        reason: 'The page was published while it was being accepted, so it was left as it is. Look at it again.'
      };
    // A draft prose page the owner approves goes public with the writer's words: a page's status is the owner's to
    // set, so it is a trusted edit, never a Copy Editor's.
    const publishing = !!opts.publish && !create && brief.target === 'document-page' && !!own(before.pages, compiled.pageId)?.draft;
    const trusted = publishing
      ? [...compiled.trusted, { type: 'page.update', pageId: compiled.pageId, draft: false } as EditOperation]
      : compiled.trusted;
    const landing = { ...compiled, trusted, operations: [...trusted, ...(compiled.copy ?? [])] };
    // The page holds every change already (an earlier save of it whose record was lost): nothing to save.
    if (!landing.operations.length && !assetOps.length) return { status: 'applied', pageId: landing.pageId, revision, unchanged: true };
    const operations = [...assetOps, ...landing.operations];
    if (unattended) {
      const brought = introducedProblems(before, applyOperations(before, operations).state)[0];
      if (brought) return { status: 'refused', reason: `Accepting it would bring in a problem: ${brought.message}` };
    }
    const guard = commitGuard(host, before, assetOps, landing, !!create);
    const r = await host.apply({ operations, expectedRevision: revision }, { label: `Accept “${brief.title.slice(0, 60)}”`, guard });
    if (r.ok) return { status: 'applied', pageId: compiled.pageId, revision: r.revision };
    if (r.error?.code === 'STALE_REVISION' && attempt < STALE_RETRIES) continue;
    // A save that failed may have been written all the same (the project's journal may yet finish it).
    const reason = r.error?.message ?? 'The proposal could not be saved.';
    return SAVED_NOTHING.has(r.error?.code ?? '') ? { status: 'refused', reason } : { status: 'refused', reason, unsure: true };
  }
}

const refusal = (message: string): ToolError => ({ code: 'CANCELLED', message, recoverable: false });

/** A library picture standing in, in the check made before any picture is written, for one the proposal will bring. */
const STAND_IN: AssetRecord = {
  id: 'as_pending',
  name: 'Picture',
  file: 'static/assets/pending.png',
  mime: 'image/png',
  bytes: 1,
  hash: '',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  width: 1,
  height: 1
};

/**
 * Why saving `next` is refused, or null: it changed nothing but the proposal's page and the pictures it brought, and a
 * worksheet's edits are a Copy Editor's against the project as everything else in the batch (the pictures) left it.
 */
function saveProblem(
  before: ProjectState,
  next: ProjectState,
  assetOps: EditOperation[],
  compiled: Extract<PageProposalResult, { ok: true }>,
  created: boolean,
  baseline?: () => ProjectState
): string | null {
  const elsewhere = changedElsewhere(before, next, compiled.pageId, created);
  if (elsewhere) return elsewhere;
  if (!compiled.copy) return null;
  const base = baseline ? baseline() : applyOperations(before, [...assetOps, ...compiled.trusted]).state;
  return copyEditorBatchProblem(base, next, compiled.copy)?.message ?? null;
}

/**
 * The check the save makes on the project it is about to write: still the project open, and changed nowhere but the
 * proposal's page and the pictures it brought. A worksheet's edits are held to copyEditorBatchProblem against the
 * project as everything else in the batch (the pictures) left it, so the library may differ only by those pictures and
 * the page only where a Copy Editor may change it.
 */
function commitGuard(
  host: PageApplyHost,
  before: ProjectState,
  assetOps: EditOperation[],
  compiled: Extract<PageProposalResult, { ok: true }>,
  created: boolean
): (next: ProjectState | null) => ToolError | null {
  let baseline: ProjectState | undefined;
  let checked: { next: ProjectState; problem: ToolError | null } | undefined;
  return (next) => {
    if (!host.open()) return { code: 'CANCELLED', message: 'The project was closed.', recoverable: true };
    if (!next) return null;
    if (checked?.next === next) return checked.problem;
    const problem = saveProblem(
      before,
      next,
      assetOps,
      compiled,
      created,
      () => (baseline ??= applyOperations(before, [...assetOps, ...compiled.trusted]).state)
    );
    checked = { next, problem: problem ? refusal(problem) : null };
    return checked.problem;
  };
}

/** Whether `now` holds every record of `was` as it was, and perhaps more: what installing a design adds. */
const addsOnly = (was: Record<string, unknown> | undefined, now: Record<string, unknown> | undefined): boolean =>
  Object.entries(was ?? {}).every(([id, record]) => !!now && Object.hasOwn(now, id) && sameValue(record, now[id]));

/** `o` without `key`, to compare the rest. */
const without = (o: unknown, key: string): unknown => {
  if (!o || typeof o !== 'object') return o;
  const { [key]: _gone, ...rest } = o as Record<string, unknown>;
  return rest;
};

/**
 * Why `next` changed more than accepting a page may, or null: every page but `pageId`, and everything but the pages,
 * the library, the designs and the site's page order exactly as `before` had them; the library and the designs (with
 * their theme lock) only added to, as the pictures it brings and the sections a new page is made of; another language's
 * version of a page only marked for review; and the page order, for a new page, only `pageId` put in it.
 */
export function changedElsewhere(before: ProjectState, next: ProjectState, pageId: string, created = false): string | null {
  const outside = 'Accepting a contributor’s page changes only that page and the pictures it brings.';
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    const was = (before as unknown as Record<string, unknown>)[key];
    const now = (next as unknown as Record<string, unknown>)[key];
    if (was === now) continue;
    switch (key) {
      case 'pages':
        for (const id of new Set([...Object.keys(before.pages), ...Object.keys(next.pages)]))
          if (
            id !== pageId &&
            before.pages[id] !== next.pages[id] &&
            // Another language's version of the page marked for review is the engine's doing, from the page's own edit.
            !sameValue(without(before.pages[id], 'translationReview'), without(next.pages[id], 'translationReview'))
          )
            return outside;
        continue;
      case 'assets':
        if (
          !sameValue(without(before.assets, 'assets'), without(next.assets, 'assets')) ||
          !addsOnly(before.assets.assets, next.assets.assets)
        )
          return outside;
        continue;
      case 'components':
        if (!addsOnly(before.components, next.components)) return outside;
        continue;
      case 'themeLock': {
        const lock = (v: unknown) => (v as { components?: Record<string, unknown> } | undefined)?.components;
        if (!sameValue(without(was, 'components'), without(now, 'components')) || !addsOnly(lock(was), lock(now))) return outside;
        continue;
      }
      case 'site': {
        const order = (v: ProjectState) => (v.site.pageOrder ?? []).filter((id) => !created || id !== pageId);
        if (!sameValue(without(before.site, 'pageOrder'), without(next.site, 'pageOrder')) || !sameValue(order(before), order(next)))
          return outside;
        continue;
      }
      default:
        if (!sameValue(was, now)) return outside;
    }
  }
  return null;
}
