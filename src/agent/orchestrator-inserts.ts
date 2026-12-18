/** What a run brings into the site from outside it: saved components, library fonts and images from the web. */
import type { LibraryFontRef } from '@catalogue/font-library';
import { contentModeOn } from '@pipeline/content-mode';
import { type SaveToLibraryResult, type SavedInsertPlace, TYPED_YES } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { withoutFragment } from './editor-nav';
import { checksReached } from './preview-check';
import { pagesTouched } from './report';
import type { RemoteImageRequest, ToolHost } from './tools';
import type { Inserted, RunAttempt } from './orchestrator-attempt';
import { measureLive } from './orchestrator-checks';
import { groupPossible } from './orchestrator-groups';
import { readRevision, refused, restoredNothingMore } from './orchestrator-project';
import { IMAGE_YES, type ImageImport, LIBRARY_YES, WRITE_NO, sentence } from './orchestrator-prompts';
import { askUser, confirmWrite } from './orchestrator-questions';

/**
 * Insert a saved component from the author's library (#1970) as one of this run's changes: the main process reads
 * and checks its package, asks the author about any code it brings, and lands it for the run, which its one History
 * step takes back. It brings components, site styles and images into the project, so it needs a run that may change
 * the whole site.
 */
async function landSaved(
  attempt: RunAttempt,
  saved: { id: string; digest: string },
  place: SavedInsertPlace,
  revision: number
): Promise<Inserted> {
  const { runId, signal, work, session, library } = attempt;

  if (work.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (attempt.restored) return refused(attempt, 'CONFLICT', restoredNothingMore(attempt.restored), false);
  if (attempt.authority.kind !== 'site') {
    const widen = attempt.current.tools.some((t) => t.name === 'request_wider_scope')
      ? 'request_wider_scope'
      : 'request_clarification (widenScope: true)';
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      `A saved component comes into the project with its design, the components it needs, its site styles and images, which this request may not change. Nothing was inserted. Ask the user with ${widen} before inserting it.`,
      true,
      'This would change more than the assistant set out to change, so nothing was changed.'
    );
  }
  // The page it goes on is measured as it is now, for the preview check, as a placement there is (an insert's own
  // operations name no page).
  const placing: EditOperation[] = [
    {
      type: 'node.insert',
      owner: place.owner,
      parentId: place.parentId,
      ...(place.slot !== undefined ? { slot: place.slot } : {}),
      componentId: 'layout.section'
    }
  ];
  await attempt.preview.beforeApply(
    placing,
    session.state,
    (pageId, viewport, scheme) => measureLive(attempt, pageId, viewport, undefined, scheme),
    (pageId, viewport, scheme) => attempt.inspections.fresh(pageId, viewport, scheme)
  );
  // Stopped either way while the preview measured (#6943): nothing is begun.
  if (work.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  const before = session.state;
  const at = session.revision;
  const r = await library!.insert(runId, saved.id, saved.digest, place, revision, signal);
  if (r.ok && session.revision !== at) {
    const reach = attempt.preview.landed([...(r.ops ?? []), ...placing], before, session.state);
    // The components it brings are new, so no earlier check of one vouched for a page: only its page changed.
    attempt.inspections.invalidate(
      reach.shared || reach.lists ? 'all' : checksReached(reach, session.state),
      pagesTouched(placing, session.state)
    );
  }
  return r;
}

export function insertSaved(
  attempt: RunAttempt,
  saved: { id: string; digest: string },
  place: SavedInsertPlace,
  revision: number,
  key: string
): Promise<Inserted> {
  const { insertsByCall } = attempt;

  const args = JSON.stringify([saved.id, saved.digest, place, revision]);
  const prior = insertsByCall.get(key);
  if (prior)
    return prior.args === args
      ? prior.result
      : Promise.resolve(refused(attempt, 'INVALID_ARGUMENT', 'That tool call ID was already used for a different request.', true));
  const result = landSaved(attempt, saved, place, revision);
  insertsByCall.set(key, { args, result });
  return result;
}

/**
 * Why this run can't add a family from the font library now, or null: font tokens are the whole site's, so it needs a
 * run that may change the whole site, still going, and never one in Content mode, where the site's design is
 * protected. Asked before Fontsource is (#5569), so a request that can't add a font fetches nothing for it.
 */
function fontRefusal(attempt: RunAttempt) {
  const { signal, session } = attempt;

  if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (attempt.restored) return refused(attempt, 'CONFLICT', restoredNothingMore(attempt.restored), false);
  if (contentModeOn(session.state))
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'Content mode is on: the site’s design is protected, so no font can be added. Nothing was added.',
      false,
      'The site’s design is protected in Content mode, so nothing was changed.'
    );
  if (attempt.authority.kind !== 'site') {
    const widen = attempt.current.tools.some((t) => t.name === 'request_wider_scope')
      ? 'request_wider_scope'
      : 'request_clarification (widenScope: true)';
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      `A font from the font library is added to the whole site's fonts, which this request may not change. Nothing was added. Ask the user with ${widen} before choosing it.`,
      true,
      'This would change more than the assistant set out to change, so nothing was changed.'
    );
  }
  return null;
}

/**
 * Add a family from the font library to the project as one of this run's changes, before a font token names it: one
 * the app ships (#2284), or one Fontsource lists (#5569), downloaded until the run is stopped. Its files and licence
 * land as the font picker adds them.
 */
export async function addLibraryFont(
  attempt: RunAttempt,
  ref: LibraryFontRef
): Promise<Awaited<ReturnType<NonNullable<ToolHost['addLibraryFont']>>>> {
  const { runId, signal, fontLibrary } = attempt;

  const refusal = fontRefusal(attempt);
  if (refusal) return refusal;
  const r = await fontLibrary!.add(runId, ref, signal);
  if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (!r.ok || !r.family || !r.stack) return refused(attempt, 'CONFLICT', r.message ?? 'The font could not be added.', false);
  return {
    ok: true,
    family: r.family,
    stack: r.stack,
    ops: r.ops ?? [],
    revision: readRevision(attempt),
    ...(r.note ? { note: r.note } : {})
  };
}

/** Fontsource's families (#5569), to find one the model names: asked of Fontsource once a session, until the run stops. */
export async function fontsourceFamilies(attempt: RunAttempt): ReturnType<NonNullable<ToolHost['fontsourceFamilies']>> {
  const { work, fontLibrary } = attempt;

  const refusal = fontRefusal(attempt);
  if (refusal) return refusal;
  const r = await fontLibrary!.fontsource(work);
  return work.aborted ? refused(attempt, 'CANCELLED', 'Canceled', false) : r;
}

/**
 * Import a picture from the web (#3272) as one of this run's changes. An address the author did not write is shown to
 * them before anything is asked of it, each one by itself: an address can carry the project's own words to whoever
 * answers it, a site the author trusts included. The library is the whole site's, so it needs a run that may change
 * the whole site.
 */
async function landImage(attempt: RunAttempt, image: RemoteImageRequest): Promise<ImageImport> {
  const { run, runId, signal, imageLibrary, allowedAddresses, refusedHosts } = attempt;

  if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (attempt.restored) return refused(attempt, 'CONFLICT', restoredNothingMore(attempt.restored), false);
  if (attempt.authority.kind !== 'site') {
    const widen = attempt.current.tools.some((t) => t.name === 'request_wider_scope')
      ? 'request_wider_scope'
      : 'request_clarification (widenScope: true)';
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      `An image from the web is added to the whole site's library, which this request may not change. Nothing was imported. Ask the user with ${widen} before importing it.`,
      true,
      'This would change more than the assistant set out to change, so nothing was changed.'
    );
  }
  const failed = (why: string, author?: string) =>
    refused(attempt, 'VALIDATION_FAILED', `The image was not imported: ${why.replace(/\.$/, '')}.`, true, author);
  const problem = imageLibrary!.problem(image.url);
  if (problem) return failed(problem, `The image was not imported: ${problem}.`);
  const url = withoutFragment(image.url);
  const host = new URL(url).host;
  if (!allowedAddresses.has(url)) {
    const declined = () =>
      failed(
        `the author did not allow images from ${host}. Go on without them, and do not ask for another`,
        'You did not allow this image to be downloaded.'
      );
    if (refusedHosts.has(host)) return declined();
    const answer = await askUser(
      attempt,
      `Download an image from ${host} into Assets?`,
      [IMAGE_YES, WRITE_NO],
      false,
      undefined,
      run.status === 'awaiting-input' ? 'running' : run.status,
      undefined,
      { detail: url }
    );
    if (attempt.work.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
    if (answer !== IMAGE_YES && !TYPED_YES.test(answer)) {
      refusedHosts.add(host);
      return declined();
    }
    allowedAddresses.add(url);
  }
  const r = await imageLibrary!.add(runId, { ...image, url }, signal);
  // One that landed as the run was stopped is told as it is, for the run to record it before it is rolled back.
  if (r.ok) return { ...r, revision: readRevision(attempt) };
  return signal.aborted
    ? refused(attempt, 'CANCELLED', 'Canceled', false)
    : failed(r.message, `The image was not imported: ${r.message.replace(/\.$/, '')}.`);
}

export function importImage(attempt: RunAttempt, image: RemoteImageRequest, key: string): Promise<ImageImport> {
  const { session, imagesByCall } = attempt;

  const args = JSON.stringify(image);
  const prior = imagesByCall.get(key);
  // The change was recorded the first time: again, it is an image the library has.
  if (prior)
    return prior.args === args
      ? prior.result.then((r) =>
          !r.ok
            ? r
            : !Object.hasOwn(session.state.assets.assets, r.asset.id)
              ? refused(attempt, 'CONFLICT', 'That image was imported, and is no longer in the library.', true)
              : { ...r, existing: true, ops: [], revision: readRevision(attempt) }
        )
      : Promise.resolve(refused(attempt, 'INVALID_ARGUMENT', 'That tool call ID was already used for a different request.', true));
  const result = landImage(attempt, image);
  imagesByCall.set(key, { args, result });
  return result;
}

/** What the request may do with the library besides reading it: save to it, or insert from it, as its message asked. */
export function libraryWrites(attempt: RunAttempt): Pick<ToolHost, 'saveToLibrary' | 'insertSaved'> {
  const { signal, session, library } = attempt;
  return {
    ...(groupPossible(attempt, 'save_to_library')
      ? {
          saveToLibrary: async (definitionId: string): Promise<SaveToLibraryResult> => {
            if (signal.aborted) return { ok: false, message: 'Canceled' };
            const name =
              (Object.hasOwn(session.state.components, definitionId) ? session.state.components[definitionId]?.name : undefined) ??
              definitionId;
            const refused = await confirmWrite(
              attempt,
              'save_to_library',
              `Save the component “${name}” to your personal library, for your other projects? If you saved it before, this replaces that copy.`,
              LIBRARY_YES,
              `saving "${name}" to the library`
            );
            if (refused) return { ok: false, message: sentence(refused) };
            if (signal.aborted) return { ok: false, message: 'Canceled' };
            const saved = await library!.save(definitionId, () => !signal.aborted);
            // In the library, the component outlives any rollback of the run: the request is not handed on (#3866).
            if (saved.ok) attempt.keptOutside = true;
            return saved;
          }
        }
      : {}),
    ...(groupPossible(attempt, 'use_library')
      ? { insertSaved: (saved, place, revision, key) => insertSaved(attempt, saved, place, revision, key) }
      : {})
  };
}
