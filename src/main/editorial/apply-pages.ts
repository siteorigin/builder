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
  pageProposalAttachments,
  type NewPageChoice,
  type PageConflict,
  type PageProposal,
  type PageProposalResult
} from '@engine/editorial-pages';
import { applyOperations } from '@pipeline/apply';
import { createEditorialStaging, type SubmissionRef } from './staging';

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
 * applied as it is, as `reason` says, and nothing changed.
 */
export type PageApplyResult =
  | { status: 'applied'; pageId: string; revision: number; already?: true }
  | { status: 'conflict'; reason: string; conflicts: PageConflict[] }
  | { status: 'refused'; reason: string };

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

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
  overrides: NewPageOverrides = {}
): Promise<PageApplyResult> {
  const staging = createEditorialStaging(host.dir);
  const staged = await staging.proposal(ref);
  if (!staged) return { status: 'refused', reason: 'That submission is not staged in this project.' };
  const receipt = { ...ref, payloadDigest: staged.payloadDigest };
  if (!(await staging.received(receipt))) return { status: 'refused', reason: 'That submission is not staged whole yet.' };
  const { brief, body } = staged;
  if (brief.target === 'entry' || body.target === 'entry' || brief.target !== body.target)
    return { status: 'refused', reason: 'That submission is not a page’s.' };
  const proposal = { brief, draft: body.draft as DocumentPageDraft | PageCopyDraft } as PageProposal;
  const pageId = brief.target === 'document-page' ? (brief.pageId ?? acceptedPageId(ref)) : brief.pageId;
  const create = brief.target === 'document-page' && brief.mode === 'create' ? { ...overrides, pageId } : undefined;
  if (create && Object.hasOwn(host.state().pages, pageId)) return { status: 'applied', pageId, revision: host.revision(), already: true };

  const attachments = pageProposalAttachments(proposal);
  const answer = (r: Extract<PageProposalResult, { ok: false }>): PageApplyResult =>
    r.conflicts?.length ? { status: 'conflict', reason: r.problem, conflicts: r.conflicts } : { status: 'refused', reason: r.problem };
  // Checked against the page before any picture is written: each attached picture stands in for the one it will be.
  const tried = await compilePageProposal(host.state(), proposal, new Map(attachments.map((id) => [id, `attachment:${id}`])), create);
  if (!tried.ok) return answer(tried);

  // The pictures the proposal places, from the staged copies, each into the library's files.
  const known = Object.values(host.state().assets.assets);
  const promoted = new Map<string, string>();
  const added: AssetRecord[] = [];
  for (const attachmentId of attachments) {
    if (!host.open()) return { status: 'refused', reason: 'The project was closed.' };
    const media = await staging.media(receipt, attachmentId);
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
    }
    promoted.set(attachmentId, record.id);
  }
  const assetOps = added.map((asset) => ({ type: 'asset.add', asset }) as EditOperation);

  for (let attempt = 0; ; attempt++) {
    if (!host.open()) return { status: 'refused', reason: 'The project was closed.' };
    const before = host.state();
    const compiled = await compilePageProposal(before, proposal, promoted, create);
    if (!compiled.ok) return answer(compiled);
    const operations = [...assetOps, ...compiled.operations];
    const guard = commitGuard(host, before, assetOps, compiled);
    const r = await host.apply({ operations, expectedRevision: host.revision() }, { label: `Accept “${brief.title.slice(0, 60)}”`, guard });
    if (r.ok) return { status: 'applied', pageId: compiled.pageId, revision: r.revision };
    if (r.error?.code === 'STALE_REVISION' && attempt < STALE_RETRIES) continue;
    return { status: 'refused', reason: r.error?.message ?? 'The proposal could not be saved.' };
  }
}

const refusal = (message: string): ToolError => ({ code: 'CANCELLED', message, recoverable: false });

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
  compiled: Extract<PageProposalResult, { ok: true }>
): (next: ProjectState | null) => ToolError | null {
  let baseline: ProjectState | undefined;
  let checked: { next: ProjectState; problem: ToolError | null } | undefined;
  return (next) => {
    if (!host.open()) return { code: 'CANCELLED', message: 'The project was closed.', recoverable: true };
    if (!next) return null;
    if (checked?.next === next) return checked.problem;
    baseline ??= applyOperations(before, [...assetOps, ...compiled.trusted]).state;
    let problem: ToolError | null = null;
    const elsewhere = changedElsewhere(before, next, compiled.pageId);
    if (elsewhere) problem = refusal(elsewhere);
    else if (compiled.copy) {
      const copy = copyEditorBatchProblem(baseline, next, compiled.copy);
      if (copy) problem = refusal(copy.message);
    }
    checked = { next, problem };
    return problem;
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
 * their theme lock) only added to, as the pictures it brings and the sections a new page is made of; and the page order
 * only `pageId` put in it.
 */
export function changedElsewhere(before: ProjectState, next: ProjectState, pageId: string): string | null {
  const outside = 'Accepting a contributor’s page changes only that page and the pictures it brings.';
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    const was = (before as unknown as Record<string, unknown>)[key];
    const now = (next as unknown as Record<string, unknown>)[key];
    if (was === now) continue;
    switch (key) {
      case 'pages':
        for (const id of new Set([...Object.keys(before.pages), ...Object.keys(next.pages)]))
          if (id !== pageId && before.pages[id] !== next.pages[id] && !sameValue(before.pages[id], next.pages[id])) return outside;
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
        const order = (v: ProjectState) => (v.site.pageOrder ?? []).filter((id) => id !== pageId);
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
