/**
 * Which pages show the shared header and the shared footer. Each page chooses the two on its own: a landing page
 * can keep the footer's contact details without the header's menu.
 */
import type { Collection, PageDoc, ProjectState } from './types';
import { collectionLanguage, pageLanguage, siteLanguage } from './languages';
import { hasArchivePages, hasDetailPages, isDraftEntry } from './collections';
import { shellLanguages, shellMarkFor, shellMarkOf } from './shell-languages';

export type ShellPart = 'header' | 'footer';

/** The shared parts in the order a page renders them. */
export const SHELL_PARTS: readonly ShellPart[] = ['header', 'footer'];

export const isShellPart = (id: unknown): id is ShellPart => id === 'header' || id === 'footer';

/** Whether a page shows a shared part. */
export function showsPart(page: Pick<PageDoc, 'showHeader' | 'showFooter'> | null | undefined, part: ShellPart): boolean {
  if (!page) return false;
  return part === 'header' ? page.showHeader !== false : page.showFooter !== false;
}

/** The shared parts a page shows, in render order. */
export const partsShown = (page: PageDoc | null | undefined): ShellPart[] => SHELL_PARTS.filter((part) => showsPart(page, part));

/**
 * The site's pages, in site order, that show a shared part; with `nodeId`, those that show that node of it: the pages
 * in the language whose own version holds it, or in every language without one (shared/shell-languages.ts).
 */
export function pagesShowing(state: ProjectState, part: ShellPart, nodeId?: string): PageDoc[] {
  const pages = state.site.pageOrder
    .filter((id) => Object.hasOwn(state.pages, id))
    .map((id) => state.pages[id])
    .filter((p) => showsPart(p, part));
  if (nodeId === undefined) return pages;
  const tree = state.site.shell[part];
  const mark = shellMarkOf(tree, nodeId);
  if (mark === undefined) return pages;
  const marks = shellLanguages(tree);
  return pages.filter((p) => shellMarkFor(marks, pageLanguage(state.site, p), siteLanguage(state.site)) === mark);
}

/**
 * The collections whose pages show a shared header or footer, which every collection page does: each with whether it
 * has an index and how many entries have a page. With `nodeId`, only those in the language whose own version holds it,
 * or in every language without one (shared/shell-languages.ts). A data-only collection has no page and is left out.
 */
export function shellCollections(
  state: ProjectState,
  part: string,
  nodeId?: string
): Array<{ id: string; name: string; index: boolean; entries: number }> {
  if (!isShellPart(part)) return [];
  const tree = state.site.shell[part];
  const mark = nodeId === undefined ? undefined : shellMarkOf(tree, nodeId);
  const marks = mark === undefined ? [] : shellLanguages(tree);
  const out: Array<{ id: string; name: string; index: boolean; entries: number }> = [];
  for (const [id, c] of Object.entries(state.collections)) {
    if (!hasDetailPages(c.settings)) continue;
    if (mark !== undefined && shellMarkFor(marks, collectionLanguage(state, c.settings), siteLanguage(state.site)) !== mark) continue;
    // A draft entry has no page on the website, so it isn't counted; a collection with no index and no entry has no page.
    const entries = Object.values(c.entries).filter((e) => !isDraftEntry(e)).length;
    const index = hasArchivePages(c.settings);
    if (!index && entries === 0) continue;
    out.push({ id, name: c.settings.name || 'Collection', index, entries });
  }
  return out;
}

/** Whether a collection's pages, which all show both parts, show this node of one: a language's own version may stand in for it. */
export function collectionShowsNode(state: ProjectState, settings: Collection['settings'], part: ShellPart, nodeId: string): boolean {
  const tree = state.site.shell[part];
  const mark = shellMarkOf(tree, nodeId);
  return mark === undefined || shellMarkFor(shellLanguages(tree), collectionLanguage(state, settings), siteLanguage(state.site)) === mark;
}

/**
 * The page to show a shared part on: `preferred` (the page on screen) when it shows the part, else the first page
 * in site order that does. With `nodeId`, a page that shows that node of it (pagesShowing). Undefined when no page
 * shows it, or `part` is not a shared part.
 */
export function pageShowing(state: ProjectState, part: string, preferred?: string | null, nodeId?: string): string | undefined {
  if (!isShellPart(part)) return undefined;
  const pages = pagesShowing(state, part, nodeId);
  if (preferred && pages.some((p) => p.id === preferred)) return preferred;
  return pages[0]?.id;
}

/**
 * Where a shared part shows, for Find and Replace: "8 pages", "1 page and the Journal pages", "the Journal and Events
 * pages" when only collections' pages show it (#6351).
 */
export function shellReachWords(pages: number, collections: readonly string[] = []): string {
  const named = collections.length < 2 ? (collections[0] ?? '') : `${collections.slice(0, -1).join(', ')} and ${collections.at(-1)}`;
  const counted = `${pages} page${pages === 1 ? '' : 's'}`;
  if (!collections.length) return counted;
  return pages ? `${counted} and the ${named} pages` : `the ${named} pages`;
}

/** "the shared header" or "the shared footer", for messages. */
export const partName = (part: string): string =>
  part === 'footer' ? 'the shared footer' : part === 'header' ? 'the shared header' : 'the shared header and footer';
