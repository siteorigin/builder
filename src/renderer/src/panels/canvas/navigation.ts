/** Where the preview is asked to go from outside the canvas: a visitor's Back and Forward, an address that is no page of the editor's, and the way back to the page shown. */
import { activeWorkspace, canvasCovered } from '../../lib/workspace';
import { getState } from '../../store';
import { siteAddresses } from '../../lib/preview-history';
import { settlePageClick } from '../../lib/page-clicks';
import { samePath } from '../../lib/frame-nav';

/**
 * Open a page chosen in Pages a moment ago that is still waiting to (see settlePageClick): true when that takes the
 * canvas somewhere else, so a pick made meanwhile was on what is leaving and selects nothing. The page already shown,
 * opened again, leaves the pick to land as it would have.
 */
export function leavingForPage(): boolean {
  const before = getState();
  if (!settlePageClick()) return false;
  const now = getState();
  return now.pageId !== before.pageId || now.definitionMode !== before.definitionMode || now.templateMode !== before.templateMode;
}

/** The site's page addresses as they are now (see siteAddresses). */
export const siteNow = () => siteAddresses(Object.values(getState().snapshot?.state.pages ?? {}).map((pg) => pg.route));

/** Back and Forward through a visitor's journey in Preview, for the keyboard (see App and Editor). */
let visitorStep: ((dir: 'back' | 'forward') => boolean) | null = null;
/** Step back or forward in Preview; false when there is no such step, or while a workspace covers the canvas (#700). */
export function stepVisitor(dir: 'back' | 'forward'): boolean {
  if (canvasCovered(activeWorkspace(getState()))) return false;
  return visitorStep?.(dir) ?? false;
}

/** Set while the canvas is shown: opens an address that is no page of the editor's (a post), or the page shown again. */
let frameVisit: ((path: string | null, fullReload?: boolean) => boolean) | null = null;
/** The address visitAddress asked for, until showEditedPage: a new frame (the preview restarted) opens it again. */
export let visitWanted: string | null = null;
export let visitWantedReload = false;
/** Its address has changed since: a frame goes there once the preview serves it. */
export let visitWantedMoved = false;
/**
 * Show `path` in the preview, as the editor asks for a page: the editor's page stays the one it shows, and asking for
 * that page again (showEditedPage) overtakes this request even before the frame gets there. False while the preview
 * is not ready to be asked.
 */
export function visitAddress(path: string, fullReload = false): boolean {
  // Wanted either way: a preview still starting opens it once its frame is ready.
  visitWanted = path;
  visitWantedReload = fullReload;
  visitWantedMoved = false;
  return frameVisit?.(path, fullReload) ?? false;
}
/** Back to the page the editor shows, from an address visitAddress opened. */
export function showEditedPage(): void {
  visitWanted = null;
  frameVisit?.(null);
}

/** The canvas shown sets how the keyboard steps through a visitor's journey, and takes it away when it goes. */
export function setVisitorStep(step: typeof visitorStep): void {
  visitorStep = step;
}
/** The canvas shown sets how it is asked for an address (see visitAddress), and takes it away when it goes. */
export function setFrameVisit(to: typeof frameVisit): void {
  frameVisit = to;
}
/** What visitAddress opened at `from` is at `path` now: its address changed, and a new frame opens it there. */
export function moveWantedVisit(from: string, path: string): void {
  if (visitWanted === null || !samePath(visitWanted, from)) return;
  visitWanted = path;
  visitWantedReload = visitWantedMoved = true;
}
/** The address visitAddress asked for is no longer wanted. */
export function clearWantedVisit(): void {
  visitWanted = null;
}
