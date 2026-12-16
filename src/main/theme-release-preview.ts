/**
 * The site's own pages before and after a newer release of its theme (#6335), worked out without changing the project:
 * the update Project health offers applied to a copy of the project's documents in memory, as the update itself applies
 * it, and a page of each made by the site's own generator. What is written of them, and when it goes, is the
 * lifecycle's (ProjectLifecycle.prepareThemeReleasePages).
 */
import type { SavedVersionPageInfo } from '@shared/api';
import { validateOperation, type Op } from '@shared/ops';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { savedEntryOf, savedVersionFirstPage, savedVersionTargets } from '@shared/version-review';
import { effectiveMotion } from '@catalogue/motion';
import { instancesOf } from '@engine/tree';
import { themeCss } from '@generator/element-defaults';
import { websiteState } from '@generator/primitives';
import { heroCode } from '@generator/photo-tone';
import { generatePagePreview, generateSavedEntryPreview, type PagePreview } from '@generator/preview';
import { generateTokensCss, packFileCopies } from '@generator/tokens';
import { applyOperations } from '@pipeline/apply';
import { cachedCodeNames } from './code-names-cache';
import { packFileInfo } from './packs/files';

/** What a comparison prepares the site after: a newer release of its theme, or a switch to another theme (#6763). */
export type ThemeChangeOperation = Op<'theme.refresh'> | Op<'theme.apply'>;

/**
 * What to compare: the update (themeReleaseOperation) or the switch, the revision it was offered at, and the page asked
 * for.
 */
export interface ThemeReleaseAsk {
  operation: ThemeChangeOperation;
  revision: number;
  pageId: string | null;
}

/** A comparison asked for, kept only when it is of an update to a release of the site's theme, or a switch of theme. */
export function themeReleaseAsk(v: unknown): ThemeReleaseAsk | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { operation, revision, pageId } = v as Record<string, unknown>;
  if (!Number.isSafeInteger(revision) || !(pageId === null || (typeof pageId === 'string' && pageId.length <= 1000))) return null;
  const checked = validateOperation(operation);
  if (!checked.ok) return null;
  const op = checked.op;
  if (!(op.type === 'theme.apply' || (op.type === 'theme.refresh' && op.release))) return null;
  return { operation: op, revision: revision as number, pageId: pageId as string | null };
}

/** The site before and after the update, neither of them the project: `before` is never changed, and `after` is a copy. */
export interface ThemeReleaseSides {
  before: ProjectState;
  after: ProjectState;
}

/**
 * `state` before and after `operation`, with the code read as the project reads it when it takes the update
 * (ProjectSession.apply). Throws what the update would be refused with.
 */
export function themeReleaseSides(state: ProjectState, operation: ThemeChangeOperation): ThemeReleaseSides {
  return { before: state, after: applyOperations(state, [operation], { codeNames: cachedCodeNames }).state };
}

/** Everything the theme's release gives every page alike: its styles, its fonts' files and its motion. */
function siteWide(state: ProjectState): string {
  const site = websiteState(state);
  // A font can change its files and keep its name, so each is told by what it holds.
  const fonts = packFileCopies(site).map((c) => [c.path, packFileInfo(c.pack, c.file, c.digest)?.sha256 ?? null]);
  return JSON.stringify([generateTokensCss(site), themeCss(site), fonts, effectiveMotion(site) ?? null]);
}

/** A component without the release it came in, which a release stamps on all of its components, changed or not. */
const unstamped = (def: ComponentDefinition | undefined) => JSON.stringify(def && { ...def, version: null, provenance: null });

/**
 * The pages the update changes something of, and the entries with a page of their own, as a saved version's view lists
 * them: all of them when it changes the styling they share, else each that places a component it changes, in its own
 * content, the header or footer it shows or its collection's layout. A component placed inside another is never updated
 * (theme-updates.ts componentUpdates), so a placement is always one of these.
 */
export function themeReleasePages({ before, after }: ThemeReleaseSides): SavedVersionPageInfo[] {
  const targets = savedVersionTargets(after);
  if (siteWide(before) !== siteWide(after)) return targets;
  const placed = { page: new Set<string>(), shell: new Set<string>(), template: new Set<string>() };
  for (const [id, def] of Object.entries(after.components)) {
    const was = before.components[id];
    // A hero made unique stays as it is, but takes its tone from its photo only while its code is still the release's.
    const tone = !!was && heroCode(before, was) !== heroCode(after, def);
    if (!tone && (was === def || unstamped(was) === unstamped(def))) continue;
    for (const { owner } of instancesOf(after, id))
      if (owner.kind === 'page' || owner.kind === 'shell' || owner.kind === 'template') placed[owner.kind].add(owner.id);
  }
  return targets.filter((t) => {
    const entry = savedEntryOf(t.id);
    // Every entry shows the shared header and footer.
    if (entry) return placed.template.has(entry.collectionId) || placed.shell.size > 0;
    const page = after.pages[t.id];
    return placed.page.has(t.id) || (page.showHeader && placed.shell.has('header')) || (page.showFooter && placed.shell.has('footer'));
  });
}

/** The page to compare: the one asked for while the update reaches it, else Home, else the first it reaches. */
export function themeReleasePage(pages: readonly SavedVersionPageInfo[], asked: string | null): string | null {
  return asked !== null && pages.some((p) => p.id === asked) ? asked : savedVersionFirstPage(pages);
}

/** Every file a view of page (or entry) `target` of `state`'s site needs, as a saved version's view is made. */
export function themeReleasePageFiles(state: ProjectState, target: string): PagePreview {
  const site = websiteState(state);
  const entry = savedEntryOf(target);
  return entry
    ? generateSavedEntryPreview(site, entry.collectionId, entry.entryId)
    : generatePagePreview(site, target, 'That page isn’t in this project any more.');
}
