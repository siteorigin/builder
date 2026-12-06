/**
 * Which pages show the shared header and the shared footer. Each page chooses the two on its own: a landing page
 * can keep the footer's contact details without the header's menu.
 */
import type { PageDoc, ProjectState } from './types';
import { pageLanguage, siteLanguage } from './languages';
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

/** "the shared header" or "the shared footer", for messages. */
export const partName = (part: string): string =>
  part === 'footer' ? 'the shared footer' : part === 'header' ? 'the shared header' : 'the shared header and footer';
