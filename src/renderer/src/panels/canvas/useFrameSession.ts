import { useRef, useState } from 'react';
import { getState, setState } from '../../store';
import { newSessionId, postToFrame, type FrameView } from '@shared/bridge';
import { newFrameNav, samePath } from '../../lib/frame-nav';
import { newScrollMemory } from '../../lib/scroll-memory';
import type { FrameLoad } from '../../lib/frame-handoff';
import type { KeptFrame } from '@shared/kept-page';
import { shownView } from '@shared/template-view';
import { visitWanted } from './navigation';
import { useDevicePixelRatio } from '../../lib/device-pixel-ratio';
import type { CanvasSite } from './useCanvasSite';

/** How long a page ready under the picture kept of it waits for its first screen to be drawn before it takes the picture's place anyway (#1766). */
const KEPT_HOLD_MS = 2000;

/** The page's frame: its elements, the session each load of it is given, and what its page last said of itself. */
export function useFrameSession(canvas: { site: CanvasSite }) {
  const { url, origin } = canvas.site;

  const scrollRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  /** The canvas itself: where focus goes when the chip control that had it goes away. */
  const canvasRef = useRef<HTMLElement>(null);
  // Edges land on device pixels (see snap in chromeBasis), on the screen the window is on now: CanvasChrome draws with the
  // canvas's last render, so a move to another screen renders it.
  const dpr = useDevicePixelRatio();
  const [session, setSession] = useState(() => newSessionId());
  const [ready, setReady] = useState(false);
  /** The frame document's port for styles shown before their save (lib/style-preview), from its last ready. */
  const stylePort = useRef<MessagePort | null>(null);
  /** Whether the picture kept of the first page stands in for it now (#1766), for the frame's messages to read. */
  const keptShownRef = useRef(false);
  /**
   * The frame whose page said it is ready under the kept picture, while the picture waits for its first screen to be
   * drawn (images, fonts), so nothing on it goes missing as the page takes over (#1766): the page is not taken as
   * ready until then, nor scrolled to the place it opens at.
   */
  const keptHold = useRef<{ session: string; path: string; navigationId: string | undefined; timer: ReturnType<typeof setTimeout> } | null>(
    null
  );
  const [keptHolding, setKeptHolding] = useState(false);
  /** The frame's session as the latest render has it, for timers and handlers set up by an earlier one. */
  const sessionNow = useRef(session);
  sessionNow.current = session;
  /**
   * The load whose page the canvas shows (lib/frame-handoff), kept on screen while a reload or a server's restart
   * replaces it (#4508), and the shown load that was asked to stay through its replacement.
   */
  const [shownState, setShownState] = useState<FrameLoad | null>(null);
  const shownNow = useRef<FrameLoad | null>(null);
  const keepFrom = useRef<string | null>(null);
  /** The page problem shown as the handoff began: one already there is no reason to let the kept page go. */
  const keptError = useRef<string | null>(null);
  /** The frame whose page's process was ended for not answering (#4510): what it shows is no page to keep. */
  const endedFrame = useRef<string | null>(null);
  /** The session of a kept page let go because its replacement never said it was ready (HANDOFF_MS). */
  const [handoffExpired, setHandoffExpired] = useState<string | null>(null);
  const handoffExpiredRef = useRef<string | null>(null);
  handoffExpiredRef.current = handoffExpired;
  /** Selection already scrolled on arrival while hidden under a leaving frame, so releasing the hold does not re-scroll. */
  const arrivalScrolled = useRef<{ session: string; key: string } | null>(null);
  /** The load kept on screen while another replaces it, for bridge handlers that run before React re-renders. */
  const leavingFrameRef = useRef(false);
  /** The route a page-switch handoff asked the next frame session to open directly. */
  const handoffRoute = useRef<{ session: string; route: string } | null>(null);
  /**
   * Load the page again in a frame of its own (a new session), the page shown staying on screen, out of reach, until
   * the new frame's page says it is ready (#4508). Focus in the page leaving goes back to the canvas.
   */
  const reloadFrame = () => {
    handoffRoute.current = null;
    keepFrom.current = shownNow.current?.session ?? null;
    keptError.current = getState().previewIssue;
    if (frameRef.current && document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    setSession(newSessionId());
  };
  /**
   * Open `route` in a fresh hidden frame while keeping the current page on screen until the new page's first screen
   * (fonts, visible images, and any arrival scroll) has painted, then swap in one render.
   */
  const handoffFrame = (route: string): string => {
    const next = newSessionId();
    post('handoff', { next });
    handoffRoute.current = { session: next, route };
    keepFrom.current = shownNow.current?.session ?? null;
    keptError.current = getState().previewIssue;
    if (frameRef.current && document.activeElement === frameRef.current) canvasRef.current?.focus({ preventScroll: true });
    setSession(next);
    return next;
  };
  /** The element the page was asked about for the next opening (`placeAtTop`), and the page and opening it is of. */
  const placeAsked = useRef<{ opening: string; frame: KeptFrame; key: string } | null>(null);
  /** Changes with each page shown, so a live-test confirmation never outlives the page it was opened on. */
  const [formsView, setFormsView] = useState(0);
  /** Counts the changes the page has finished showing, so measurements of it can follow. */
  const [applied, setApplied] = useState(0);
  /** The pages the editor asked the frame for, and which of its reports it follows (see lib/frame-nav). */
  const nav = useRef(newFrameNav());
  /** The route the page last said it is showing, or null while a navigation the editor asked for is on its way. */
  const frameAt = useRef<string | null>(null);
  const frameLoadFailed = useRef(false);
  const recoverySeq = useRef(0);
  /** Where the author last had the page scrolled while it worked, to take a page loaded again back there (#4511). */
  const scrollMemory = useRef(newScrollMemory());
  /** The frame session whose page has said it is ready at least once. */
  const readySession = useRef<string | null>(null);
  const measureWaiters = useRef(new Map<string, (rects: unknown) => void>());
  /** The project revision the page shows: as it loads, the one the editor has; then each one it says it has applied. */
  const shownRevision = useRef(0);
  /** The navigation and revision the frame of `session` last reported showing; reports about any other are stale. */
  const frameView = useRef<{ session: string; view: FrameView | null }>({ session: '', view: null });
  /**
   * Component Studio (see lib/studio): the component edited everywhere shown on its own, in an isolated preview the
   * editor prepares for what the studio shows and the project as it is now. Each one is a new preview, loaded in a
   * frame of its own (a new session), so nothing the last one reports is taken for it. `studioAt` is the preview the
   * frame was given, and on which server; `studioLoads` numbers the requests, so only the latest is shown, and releases
   * every other preview's files.
   */
  const studioAt = useRef<{ url: string; path: string; revision: number | undefined; definitionId: string } | null>(null);
  /** The frame shows (or is being given) a component preview, on the server running now. */
  const showsStudio = () => !!studioAt.current && studioAt.current.url === url;

  /** What the frame of the current session shows, as it last reported (null before it reported a page). */
  const viewNow = () => (frameView.current.session === session ? frameView.current.view : null);
  const post = (type: string, payload: unknown = {}) => postToFrame(frameRef.current, origin, session, type, payload, viewNow());
  /** The latest render's `post`, for what asks the page the frame shows now. */
  const postNow = useRef(post);
  postNow.current = post;

  /**
   * The page said it is ready under the picture kept of it (#1766): it takes the picture's place once its first screen
   * is drawn, as the bridge says (`firstScreen`), or after KEPT_HOLD_MS whatever it says.
   */
  function holdForFirstScreen(path: string) {
    endKeptHold(false);
    keptHold.current = {
      session,
      path,
      navigationId: frameView.current.view?.navigationId,
      timer: setTimeout(() => endKeptHold(true), KEPT_HOLD_MS)
    };
    setKeptHolding(true);
    // Asked once the page has been told everything the frame's arrival tells it (Edit, the selection, the revealed
    // item), so its first screen is the one it shows from here.
    queueMicrotask(() => post('firstScreen'));
  }
  /**
   * The wait under the kept picture is over; with `ready`, the page that said it was ready takes the picture's place
   * now, if it is still the one the frame shows and the editor wants there (the author may have opened another page,
   * or the frame another load, meanwhile): any other is left to its own arrival.
   */
  function endKeptHold(ready: boolean) {
    const held = keptHold.current;
    if (!held) return;
    keptHold.current = null;
    clearTimeout(held.timer);
    setKeptHolding(false);
    if (!ready) return;
    const s = getState();
    const intended = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
    const same =
      held.session === sessionNow.current &&
      frameView.current.session === held.session &&
      frameView.current.view?.navigationId === held.navigationId;
    // Never while Component Studio prepares a preview of its own. A page with a problem reported after it said it was
    // ready is ready as it would be without the picture, under its problem's card, so its recovery has a page to show.
    const accepted = (!!intended?.route && samePath(intended.route, held.path)) || (!!visitWanted && samePath(visitWanted, held.path));
    const wanted = !frameLoadFailed.current && !s.definitionMode?.studio && frameAt.current === held.path && accepted;
    if (same && wanted) setState({ frameReady: true });
  }
  /** Whether the page is ready as the latest render has it, for steps taken after a wait. */
  const readyNow = useRef(ready);
  readyNow.current = ready;

  return {
    scrollRef,
    frameRef,
    wrapRef,
    canvasRef,
    dpr,
    session,
    setSession,
    ready,
    setReady,
    stylePort,
    keptShownRef,
    keptHolding,
    sessionNow,
    shownState,
    setShownState,
    shownNow,
    keepFrom,
    keptError,
    endedFrame,
    handoffExpired,
    setHandoffExpired,
    handoffExpiredRef,
    arrivalScrolled,
    leavingFrameRef,
    handoffRoute,
    reloadFrame,
    handoffFrame,
    placeAsked,
    formsView,
    setFormsView,
    applied,
    setApplied,
    nav,
    frameAt,
    frameLoadFailed,
    recoverySeq,
    scrollMemory,
    readySession,
    measureWaiters,
    shownRevision,
    frameView,
    studioAt,
    showsStudio,
    viewNow,
    post,
    postNow,
    holdForFirstScreen,
    endKeptHold,
    readyNow
  };
}

export type FrameSession = ReturnType<typeof useFrameSession>;
