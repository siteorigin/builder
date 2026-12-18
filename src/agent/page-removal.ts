/** Both the compact delete tool and a general operation batch reach this check.
 * Review the actual destinations before changing anything, outside the model's control. */
import { pageLinkUses } from '@engine/page-links';
import { applyOperations } from '@pipeline/apply';
import { redirectsToPage } from '@shared/redirects';
import type { EditOperation } from '@shared/ops';
import type { PageDoc } from '@shared/types';
import { VERSION_NAME_MAX, versionNameKey } from '@shared/version-review';
import type { RunAttempt } from './orchestrator-attempt';
import { refused } from './orchestrator-project';
import { askUser } from './orchestrator-questions';

const compact = (text: string, limit: number) =>
  text
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, '');
const label = (p: PageDoc) => `“${compact(p.title, 100)}” (${p.route})`;

export async function approvePageRemoval(attempt: RunAttempt, operations: EditOperation[], revision: number) {
  const removals = operations.filter((o) => o.type === 'page.remove');
  if (!removals.length) return null;
  const { session, signal, run, savedVersions, retainedPages } = attempt;
  const state = session.state;
  const stale = () =>
    refused(attempt, 'STALE_REVISION', 'The site changed. Review the pages and their links again. Nothing was deleted.', true);
  if (revision !== session.revision) return stale();
  if (attempt.delegation || !session.saveVersionForRun)
    return refused(attempt, 'SCOPE_MISMATCH', 'Deleting a page needs the project owner and access to saved versions.', false);
  if (attempt.removalTarget && removals.some((o) => o.pageId !== attempt.removalTarget))
    return refused(attempt, 'SCOPE_MISMATCH', 'Choose only the page the author named for removal. Nothing was deleted.', true);
  if (removals.some((o) => retainedPages.has(o.pageId)))
    return refused(attempt, 'SCOPE_MISMATCH', 'The author kept a page in this batch. Do not request its removal again.', false);

  const lines: string[] = [];
  const ids = new Set(removals.map((o) => o.pageId));
  for (const o of removals) {
    if (!Object.hasOwn(state.pages, o.pageId))
      return refused(attempt, 'INVALID_ARGUMENT', 'Read the project and choose an existing page.', true);
    const page = state.pages[o.pageId];
    const home = page.id === state.site.homePageId;
    if (home && !o.replacementPageId && !o.newHome)
      return refused(
        attempt,
        'INVALID_ARGUMENT',
        'Ask which page should become Home. Send replacementPageId or newHome for an empty Home.',
        true
      );
    const replacement = o.replacementPageId && Object.hasOwn(state.pages, o.replacementPageId) ? state.pages[o.replacementPageId] : null;
    if (o.replacementPageId && (!replacement || ids.has(o.replacementPageId)))
      return refused(attempt, 'INVALID_ARGUMENT', 'Choose a replacement page that will remain on the site.', true);
    const uses = pageLinkUses(state, page.id);
    const redirects = redirectsToPage(state, page.id);
    lines.push(`Delete ${label(page)}.`);
    if (o.newHome) lines.push('A new blank page becomes Home.');
    if (replacement) lines.push(home ? `${label(replacement)} becomes Home.` : `Remaining links go to ${label(replacement)}.`);
    if (uses.length)
      lines.push('Links and cards to review in ' + [...new Set(uses.map((u) => u.where.replace(/\s+/gu, ' ')))].join(', ') + '.');
    if (o.sectionsToTop) lines.push('Section links go to the top of the replacement.');
    for (const pair of o.sectionReplacements ?? []) lines.push(`Links to #${pair.from} go to ${pair.to ? '#' + pair.to : 'the top'}.`);
    if (redirects.length)
      lines.push(
        (o.retireOldAddresses ? 'Retire old addresses ' : 'Redirect old addresses ') + redirects.map((r) => r.from).join(', ') + '.'
      );
    if (!home) lines.push(o.keepAddress ? `Keep a redirect at ${page.route}.` : `The address ${page.route} will go away.`);
  }
  // Let the same engine catch unresolved links, locks and invalid combinations on a copy before prompting.
  try {
    const { state: after } = applyOperations(state, operations);
    if (removals.some((o) => Object.hasOwn(after.pages, o.pageId)))
      return refused(attempt, 'INVALID_ARGUMENT', 'A removed page must not be recreated in the same batch.', true);
    if (ids.has(state.site.homePageId)) {
      const destination = removals.find((o) => o.pageId === state.site.homePageId)?.replacementPageId;
      if (destination && destination !== after.site.homePageId)
        return refused(attempt, 'INVALID_ARGUMENT', 'The chosen replacement must remain Home. Move other pages separately.', true);
    }
  } catch (error) {
    return refused(attempt, 'VALIDATION_FAILED', error instanceof Error ? error.message : 'This batch could not be applied.', true);
  }
  lines.push('Menu items and page cards for removed pages may disappear. Check any links written directly in code.');
  const others = operations.length - removals.length;
  if (others) lines.push(`The same batch includes ${others === 1 ? 'one other change' : others + ' other changes'}.`);

  // A successful immediate version holds the settled state at the start of the run.
  // Never substitute a queued save of the finished result, or a version missing a file.
  const existing = [...savedVersions.values()].find((v) => v.ok && v.id && !v.missing?.length);
  if (!existing && revision !== attempt.startRevision)
    return refused(
      attempt,
      'CONFLICT',
      'Ask the author to start a separate cleanup request. A complete version must be saved before edits begin. Nothing was deleted.',
      false
    );
  const name =
    removals.length === 1
      ? compact(`Before deleting ${state.pages[removals[0].pageId].title}`, VERSION_NAME_MAX)
      : `Before deleting ${removals.length} pages`;
  const what = removals.length === 1 ? label(state.pages[removals[0].pageId]) : `these ${removals.length} pages`;
  lines.push(
    existing
      ? `You can restore “${existing.name ?? 'the saved version'}” in History.`
      : `Studio will first save “${name}” in History. If that fails, the pages stay.`
  );
  const pages = removals.length === 1 ? 'the page' : 'the pages';
  const allow = existing ? `Delete ${pages}` : 'Save a version and delete';
  const answer = await askUser(
    attempt,
    `Delete ${what}?`,
    [`Keep ${pages}`, allow],
    false,
    undefined,
    run.status === 'awaiting-input' ? 'running' : run.status,
    undefined,
    { detail: lines.join('\n') }
  );
  if (attempt.work.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (answer !== allow) {
    for (const id of ids) retainedPages.add(id);
    attempt.declinedWrite = true;
    return refused(attempt, 'SCOPE_MISMATCH', 'The author did not confirm page removal. Leave those pages in place.', false);
  }
  if (revision !== session.revision) return stale();
  if (!existing) {
    const saved = await session.saveVersionForRun(attempt.runId, name, () => signal.aborted);
    if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
    if (!saved.ok || !saved.id || saved.missing?.length)
      return refused(
        attempt,
        'CONFLICT',
        `No complete version was saved. ${saved.message ?? 'Check for missing media.'} Nothing was deleted.`,
        false
      );
    savedVersions.set(versionNameKey(name), saved);
  }
  if (revision !== session.revision) return stale();
  return null;
}
