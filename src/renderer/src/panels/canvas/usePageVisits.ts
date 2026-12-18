import { useRef } from 'react';
import { api, getState, setState } from '../../store';
import { askFrame, atFrame, samePath, sendsFrame } from '../../lib/frame-nav';
import { leaving } from '../../lib/scroll-memory';
import { notePointerInput } from '../../components/ui';
import { canHandoffPage } from '../../lib/frame-handoff';
import { isRemoteShell } from '../../lib/remote-session';
import { shownView, viewAt, viewKey } from '@shared/template-view';
import { documentOf } from '@shared/bridge';
import { arrivedPreviewAt } from '../../lib/preview-place';
import { perfMark } from '../../lib/perf';
import { caughtUp } from '../../lib/held-reload';
import { clearWantedVisit, visitWanted } from './navigation';
import { inlineEdit } from './inline-edit-state';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';
import type { PreviewAddress } from './usePreviewAddress';
import type { FrameRecovery } from './useFrameRecovery';
import type { StuckPage } from './useStuckPage';

/** The store's change for the canvas setting off to another page: where it was is forgotten if that answered an error. */
const leftError = () => (getState().canvasAt?.error ? { canvasAt: null } : {});

/** Follows where the frame goes, and sends it where the editor wants it. */
export function usePageVisits(canvas: {
  frame: FrameSession;
  problem: PageProblem;
  visitor: PreviewAddress;
  recovery: FrameRecovery;
  stuck: StuckPage;
}) {
  const {
    nav,
    frameRef,
    frameAt,
    canvasRef,
    scrollMemory,
    post,
    postNow,
    frameView,
    session,
    sessionNow,
    showsStudio,
    recoverySeq,
    shownNow,
    handoffExpiredRef,
    endedFrame,
    handoffFrame
  } = canvas.frame;
  const { markTimedOut, setFrameError, setRetrying } = canvas.problem;
  const { previewFrom } = canvas.visitor;
  const { recoverRoute, tryAgain } = canvas.recovery;
  const { urlNow } = canvas.stuck;

  /** The page and the address the frame was last sent back from while editing (see backToShownPage). */
  const sentBack = useRef<string | null>(null);

  /**
   * While a post is previewed, the address the frame is now on, for the toolbar and the Inspector to name (lib/posts
   * postShown): the post, or wherever a visitor's link went on to. Not while the editor's own request is on its way,
   * so the page being left is never named in the post's place.
   */
  function notePostPreviewAt(path: string) {
    const s = getState();
    if (s.postView === 'preview' && !nav.current.request && s.postPreviewAt !== path) setState({ postPreviewAt: path });
  }

  /**
   * The address the frame arrived at, as the toolbar and Pages name it while the site is previewed (#3102): one with no
   * page or entry of the editor's (a collection's index, a category's archive) is named for itself, since the page
   * under it is not what the frame shows; anywhere the editor has a view of is named by that view.
   */
  function noteSitePreviewAt(path: string) {
    const s = getState();
    const at = s.snapshot ? arrivedPreviewAt(s.snapshot.state, s, path) : null;
    if (s.sitePreviewAt !== at) setState({ sitePreviewAt: at });
  }

  function syncPage(path: string) {
    const st = getState().snapshot?.state;
    if (!st) return;
    noteSitePreviewAt(path);
    const s = getState();
    // While a collection's layout is open, another of its entries keeps it open on that entry; a page closes it.
    const to = viewAt(st, s.templateMode, path);
    // While a post is visited (visitAddress), an entry's page is that visit, not its collection's layout opened for
    // editing: the editor keeps the page it shows, and Back to writing returns the canvas there. An entry a visitor's
    // link went on to from an index visited (View index) is followed as any link is, so the editor names it (#3102).
    if (to && 'templateMode' in to && visitWanted !== null && (samePath(visitWanted, path) || s.postView === 'preview')) return;
    // Another entry of the same collection keeps what is selected in its layout; another collection's starts afresh.
    if (to && 'templateMode' in to)
      setState({
        templateMode: to.templateMode,
        definitionMode: null,
        ...(to.templateMode.collectionId === s.templateMode?.collectionId ? {} : { selection: null })
      });
    // A link followed in the preview: Pages shows the page it led to (pageReveal).
    else if (to && (to.pageId !== s.pageId || s.templateMode))
      setState({
        pageId: to.pageId,
        templateMode: null,
        selection: null,
        ...(s.snapshot ? { pageReveal: { opening: s.snapshot.workspaceKey, pageId: to.pageId } } : {})
      });
  }

  /** Where the keyboard is, for whether it comes back from the page (lib/clip-keys). */
  function keyboardAt(s: ReturnType<typeof getState>) {
    return { frameFocused: !!frameRef.current && document.activeElement === frameRef.current, mode: s.mode, inlineEdit: inlineEdit.active };
  }

  /** A click in the page is pointer input this window never sees: menus opened from it should not jump to
   *  an item, and a chip button that kept focus from an earlier keyboard visit should not keep its ring. */
  function pagePick() {
    notePointerInput();
    // Blur rather than move focus: the window's last input was a key, so a moved focus would draw a ring.
    // The editor's shortcuts (Delete, ⌘D) still act on the selection from the page body.
    const active = document.activeElement as HTMLElement | null;
    if (active?.closest('.ov-chip')) active.blur();
  }
  /**
   * The frame's page is about to load again for a change (lib/held-reload): it stays as it is while the editor is
   * taking the frame to a page (its own address has changed, or it has gone), so what is left at the address it had is
   * never shown (#6937). Otherwise it loads again, as the preview server asked.
   */
  async function reloadHeld(navigationId: string) {
    const held = session;
    await caughtUp();
    // Another page in the frame since: what it asks is answered for itself.
    const now = frameView.current.view?.navigationId;
    if (sessionNow.current !== held || !now || documentOf(now) !== documentOf(navigationId)) return;
    postNow.current('reloadAnswer', { keep: !!nav.current.request && !showsStudio() });
    tryAgain();
  }

  /**
   * Ask the frame for an address that is no page of the editor's (see visitAddress). One just made (`whenServed`: the
   * address visited has changed) is gone to once the preview serves it, the page there now staying until then.
   */
  function visit(path: string, fullReload = false, whenServed = false): boolean {
    // Already there, with nothing asked for since.
    if (!nav.current.request && samePath(path, frameAt.current)) return true;
    // As a page the editor opens: "opening" until the frame says it is there, and a problem reported was about the
    // address it is leaving. The request is the editor's latest, so a page asked for after it (Back to writing)
    // overtakes it, and its late report is never followed. An error page it leaves is no longer where it is, for Compare
    // sizes (#5380), which shows such a page whether the canvas is ready or not.
    setState({ frameReady: false, ...leftError() });
    markTimedOut(false);
    setFrameError(null);
    setRetrying(false);
    if (document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    // An address the author goes to starts at its top (#4511).
    leaving(scrollMemory.current, path);
    const navId = askFrame(nav.current, viewKey(getState()) ?? '', path);
    frameAt.current = null;
    // Named once the frame is there (noteSitePreviewAt), not the address it is leaving.
    if (getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    // A route added during a preview update can render before SvelteKit's browser loaders catch up. If its frame
    // never reports that it opened, load the now-published route again instead of leaving Preview on an error page.
    const revision = getState().snapshot?.revision;
    const recover = () => {
      if (revision !== undefined) recoverRoute(path, revision, session);
    };
    if (whenServed && revision !== undefined) {
      const asked = nav.current;
      const remote = isRemoteShell(getState());
      asked.request!.unsent = true;
      // An earlier page's recovery is over: this address is the one wanted now.
      recoverySeq.current++;
      void api.project
        .previewRouteReady(path, revision)
        .catch(() => false)
        .then((canServe) => {
          // Another page asked for meanwhile, or another frame since: a late answer sends neither frame there.
          if (nav.current !== asked || asked.request?.id !== navId || sessionNow.current !== session) return;
          if (sendsFrame(canServe, remote)) {
            asked.request.unsent = false;
            post('navigate', { path, navId, fullReload });
          }
          recover();
        });
    } else {
      post('navigate', { path, navId, fullReload });
      recover();
    }
    // A post previewed is on its way: what the frame showed before is not named in its place (see notePostPreviewAt).
    if (getState().postView === 'preview' && getState().postPreviewAt !== null) setState({ postPreviewAt: null });
    return true;
  }

  /**
   * While editing, the frame shows the editor's page: one it reached on its own at `path` (a visitor's link or Back
   * followed just as Preview ended) is sent back, unless the editor has a request of its own on the way (#868).
   */
  function backToShownPage(path: string) {
    const s = getState();
    if (s.mode !== 'edit' || nav.current.request || showsStudio() || !s.snapshot) return;
    const shown = shownView(s.snapshot.state, s.pageId, s.templateMode);
    if (!shown?.route || samePath(shown.route, path)) return;
    // Once for each page and address until Preview is entered again: a page that sends itself on to `path` each time
    // it loads stays where it went rather than going back and forth.
    const from = `${shown.key}\n${path}`;
    if (sentBack.current === from) return;
    sentBack.current = from;
    frameAt.current = path;
    openShownPage();
  }

  /** Ask the frame for the page the editor shows, unless it is there already or already asked for. */
  function openShownPage() {
    // The frame shows a component on its own in Component Studio: it opens the page again when that ends.
    if (showsStudio()) return;
    // The editor's page is what the frame shows from now on, not an address visited before.
    clearWantedVisit();
    if (getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    const s = getState();
    const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
    if (!shown?.route) return;
    const request = nav.current.request;
    if (request && nav.current.asked === shown.key && samePath(shown.route, request.path)) return;
    // The page already went there itself (a link clicked while previewing, or a handoff frame that opened straight on
    // this route): leave it where it is and lock the Edit-mode route.
    if (samePath(shown.route, frameAt.current)) return void atFrame(nav.current, shown.key, shown.route);
    // A page the editor opens while previewing (a new address, a page picked) is where the visitor starts again; Edit
    // no longer returns to a selection on another page.
    if (getState().mode === 'preview') {
      previewFrom.current = null;
      if (getState().previewReturn && getState().previewReturn?.pageId !== shown.key) setState({ previewReturn: null });
    }
    // Until the page confirms the navigation, it is "opening", not ready. Focus in the leaving page moves to the
    // canvas, which stays. An error page it leaves is no longer where it is, for Compare sizes (#5380).
    setState({ frameReady: false, ...leftError() });
    // Any problem reported was about the page that is leaving.
    markTimedOut(false);
    setFrameError(null);
    setRetrying(false);
    if (document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    leaving(scrollMemory.current, shown.route);
    const navId = askFrame(nav.current, shown.key, shown.route);
    recoverySeq.current++;
    frameAt.current = null;
    // A newly published entry can be on disk before Vite serves its route. This applies to ordinary pages as well
    // as template pages: navigating during that gap can leave the canvas on Vite's error page.
    // Ask the preview to compile the route first. The request remains authoritative while the old page reports
    // its final state during the wait. A guest in a live session has no preview of its own to ask (#1529).
    const asked = nav.current;
    const remote = isRemoteShell(s);
    asked.request!.unsent = true;
    perfMark('canvas.pageAsked', { navId, path: shown.route });
    void api.project
      .previewRouteReady(shown.route, s.snapshot!.revision)
      .catch(() => false)
      .then((canServe) => {
        // Another page asked for meanwhile, or another frame since: a late answer sends neither frame back here.
        if (nav.current !== asked || asked.request?.id !== navId) return;
        let openingSession = session;
        if (sendsFrame(canServe, remote)) {
          const now = getState();
          if (
            canHandoffPage({
              url: urlNow.current,
              shown: shownNow.current,
              opening: now.snapshot?.workspaceKey ?? null,
              previewing: now.mode === 'preview',
              studio: showsStudio() || !!now.definitionMode?.studio,
              expired: handoffExpiredRef.current,
              ended: endedFrame.current
            })
          ) {
            openingSession = handoffFrame(shown.route!);
          } else {
            asked.request.unsent = false;
            post('navigate', { path: shown.route, navId, fullReload: true });
          }
        }
        perfMark('canvas.pageNavigate', { navId, path: shown.route, canServe, sends: sendsFrame(canServe, remote) });
        recoverRoute(shown.route!, s.snapshot!.revision, openingSession);
      });
  }

  return {
    sentBack,
    notePostPreviewAt,
    noteSitePreviewAt,
    syncPage,
    keyboardAt,
    pagePick,
    reloadHeld,
    visit,
    backToShownPage,
    openShownPage
  };
}

export type PageVisits = ReturnType<typeof usePageVisits>;
