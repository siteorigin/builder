import { documentOf as documentOfNavigation } from '@shared/bridge';
import { samePath } from './frame-nav';

/**
 * Where the author last had the canvas's page scrolled while it worked (#4511). A page loaded again on the same
 * address (Try again, the recovery from a load that failed, the preview server started again, a reload) comes back
 * there rather than at its top. One place is kept, the page the frame shows: asking the frame for another page forgets
 * it, so a page the author opens starts at its top.
 *
 * A document is named by its frame's session and the id the bridge gives each document it runs in (its navigation
 * id's document, shared/bridge), so a report from a page loaded since, or one that has not said it is ready, is never
 * taken for the page that was working.
 */
export interface ScrollMemory {
  /** The last healthy place: the workspace and the address it was on, how far down the page was scrolled, and the
   *  page's width then (when its report said). */
  kept: { workspace: string; path: string; y: number; width?: number } | null;
  /** The document whose reports are kept: the last one that said it was ready. */
  current: string | null;
  /** The document asked to scroll back, until it says it is done (or RESTORE_HOLD_MS has passed): what it reports
   *  meanwhile is where it is on its way, not where the author left it. */
  restoring: { doc: string; until: number } | null;
  /** The document that arrived scrolled back, and the selection it arrived with (its key): that selection is not also
   *  scrolled to as it arrives. One made since is. */
  restored: { doc: string; selection: string | null } | null;
  /** The frame session the canvas loaded its page into again itself (the recovery from a load that failed). */
  reloading: string | null;
  /** The frame session of the last page that said it was ready, working or not: a page from another is a new frame. */
  session: string | null;
  /** The error page that last arrived, its address, and whether it was opened in place (whose every step in place
   *  says whether it shows the error page still): a page it moves on to in place is another page. */
  broken: { doc: string; path: string; inPlace: boolean } | null;
  /** A new frame's page on its way to the address a visitor's link opened (a post previewed): the page it moves on to
   *  in place is the one loaded again. */
  passing: string | null;
}

/** The longest the editor waits on a page's scroll back before it keeps what the page reports again. The page's own
 *  wait (RESTORE_MS in the bridge's scroll-to.js) is shorter. */
export const RESTORE_HOLD_MS = 4000;

export const newScrollMemory = (): ScrollMemory => ({
  kept: null,
  current: null,
  restoring: null,
  restored: null,
  reloading: null,
  session: null,
  broken: null,
  passing: null
});

/** The session of a document `documentOf` named. */
const sessionOf = (doc: string) => doc.slice(0, doc.lastIndexOf(':'));

/** The document a message came from, as `session:documentId`; null for a message with no navigation. */
export function documentOf(session: string, navigationId: unknown): string | null {
  if (typeof navigationId !== 'string' || !navigationId) return null;
  return `${session}:${documentOfNavigation(navigationId)}`;
}

/**
 * A page said it is ready (a new document, or the same one saying so again), as `navType` (the browser's navigation
 * type) says it came. Returns how far down to scroll it back, or null to leave it where it is. Only a new document on
 * the address the kept place is on, in the same workspace, that the canvas loaded again itself (a frame of a new
 * session, or the recovery's reload of this one) or that was reloaded, is scrolled back: not one a visitor's link
 * opened, nor one that came by Back or Forward (the browser and the site put those back themselves), nor one the author
 * asked for (`shown`, a Show on its way, goes to the selection). One on another address forgets the kept place.
 */
export function arrived(
  memory: ScrollMemory,
  at: { doc: string; workspace: string; path: string; navType: unknown; shown: boolean; selection: string | null; now: number }
): number | null {
  const again = memory.current === at.doc;
  memory.current = at.doc;
  if (again) return null;
  const session = sessionOf(at.doc);
  const reloaded = at.navType === 'reload' || memory.reloading === session || memory.session !== session;
  memory.session = session;
  memory.broken = null;
  memory.passing = null;
  memory.reloading = null;
  memory.restoring = null;
  memory.restored = null;
  const kept = memory.kept;
  if (!kept || kept.workspace !== at.workspace || !samePath(at.path, kept.path)) {
    memory.kept = null;
    return null;
  }
  if (!reloaded || at.navType === 'back_forward' || at.shown) return null;
  memory.restoring = { doc: at.doc, until: at.now + RESTORE_HOLD_MS };
  memory.restored = { doc: at.doc, selection: at.selection };
  return kept.y;
}

/** A page that is not working arrived (an error page): nothing it reports is kept, and the place stays. */
export function arrivedBroken(memory: ScrollMemory, doc: string | null, path: string, inPlace = false): void {
  if (doc) memory.session = sessionOf(doc);
  memory.broken = doc ? { doc, path, inPlace } : null;
  memory.passing = null;
  // The canvas's reload of the frame came to this: the next page in it is the canvas's again only if it reloads it again.
  memory.reloading = null;
  memory.current = null;
  memory.restoring = null;
  memory.restored = null;
}

/**
 * A new frame's page `doc` arrived on its way to the address a visitor's link opened (a post previewed, opened again
 * after Try again): nothing it reports is kept, and the place stays for the page it moves on to.
 */
export function arrivedPassing(memory: ScrollMemory, doc: string): void {
  memory.passing = doc;
  memory.broken = null;
  memory.current = null;
  memory.restoring = null;
  memory.restored = null;
}

/**
 * The document `doc` moved on in place to `path`. Returns how far down to scroll it back, or null to leave it.
 *
 * One that was passing on its way to a visitor's address is that page loaded again: it goes back to the place kept
 * there, as `arrived` gives a page back its place. One that arrived as an error page and moved on to another address
 * (a link out of it) shows a page that works: what it reports is kept from now. A jump within the error page (to a
 * #section) is still the error page.
 */
export function navigatedIn(
  memory: ScrollMemory,
  doc: string | null,
  at: { workspace: string; path: string; selection: string | null; now: number; error?: boolean }
): number | null {
  if (!doc) return null;
  // The site's error page, opened in place (another one too): no place the author had, as one loaded in full is not.
  if (at.error && (memory.passing === doc || memory.current === doc || memory.broken?.doc === doc)) {
    arrivedBroken(memory, doc, at.path, true);
    return null;
  }
  if (memory.passing === doc) {
    memory.passing = null;
    memory.current = doc;
    memory.session = sessionOf(doc);
    memory.reloading = null;
    const kept = memory.kept;
    if (!kept || kept.workspace !== at.workspace || !samePath(at.path, kept.path)) {
      memory.kept = null;
      return null;
    }
    memory.restoring = { doc, until: at.now + RESTORE_HOLD_MS };
    memory.restored = { doc, selection: at.selection };
    return kept.y;
  }
  // A step from an error page opened in place that shows no error page shows a page that works, wherever it is; from
  // one loaded in full, only a step to another address does (a #section of it is the error page still).
  const broken = memory.broken;
  if (memory.current !== null || broken?.doc !== doc || (!broken.inPlace && samePath(at.path, broken.path))) return null;
  memory.current = doc;
  memory.broken = null;
  return null;
}

/** The canvas loads its frame of `session` again itself: the page that arrives is the same one, loaded again. */
export function reloadingFrame(memory: ScrollMemory, session: string): void {
  memory.reloading = session;
}

/** Whether a scroll back asked of `doc` is still on its way. */
export const restoring = (memory: ScrollMemory, doc: string | null, now: number) =>
  !!doc && memory.restoring?.doc === doc && now < memory.restoring.until;

/**
 * The page `doc` reports it is scrolled `y` down `path`: kept, when it is the document that last said it was ready,
 * working (the caller says), and not on its way back to where it was.
 */
export function noteScroll(
  memory: ScrollMemory,
  at: { doc: string | null; workspace: string; path: string; y: unknown; width?: unknown; now: number }
): void {
  if (!at.doc || at.doc !== memory.current || restoring(memory, at.doc, at.now)) return;
  if (typeof at.y !== 'number' || !Number.isFinite(at.y) || at.y < 0) return;
  memory.kept = { workspace: at.workspace, path: at.path, y: at.y, ...(typeof at.width === 'number' ? { width: at.width } : {}) };
}

/**
 * The page `doc`, showing a placement's note, reports it is `width` wide: at another width than the place was kept at,
 * the place is forgotten (where the page was at the last width is no place at this one).
 */
export function brokenAtWidth(memory: ScrollMemory, doc: string | null, width: unknown): void {
  const kept = memory.kept;
  if (!doc || doc !== memory.current || !kept || kept.width === undefined || typeof width !== 'number') return;
  if (width !== kept.width) memory.kept = null;
}

/** The page `doc` finished scrolling back (it got there, the author took over, or its wait ran out). */
export function restoreEnded(memory: ScrollMemory, doc: string | null): void {
  if (doc && memory.restoring?.doc === doc) memory.restoring = null;
}

/** The editor asks the frame for `path`: the place kept on any other address is forgotten. */
export function leaving(memory: ScrollMemory, path: string): void {
  if (memory.kept && !samePath(path, memory.kept.path)) memory.kept = null;
}

/**
 * Whether the selection `selection` (its key) arrived with `doc`, scrolled back: its arrival scrolls nowhere else. Once
 * another is selected, that is over: selecting this one again later scrolls to it as usual.
 */
export function arrivedRestored(memory: ScrollMemory, doc: string | null, selection: string | null): boolean {
  const restored = memory.restored;
  if (!restored) return false;
  if (restored.selection !== selection) {
    memory.restored = null;
    return false;
  }
  return !!doc && restored.doc === doc;
}
