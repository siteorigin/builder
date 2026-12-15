import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { refKey } from '@shared/types';
import { api, getState, setState, useStore } from '../../store';
import { useSlowWait } from '../PreviewStatus';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { outlinesFirstPage, showsKeptPage, startupProgress } from '../../lib/first-page';
import { releaseKeptPage, releaseStarterPicture, useKeptPicture, useStarterPicture } from '../../lib/kept-page';
import { placeOn } from '../../lib/page-place';
import { keptPageFits, keptPlaceFits, type KeptFrame } from '@shared/kept-page';
import { traceEditor } from '../../lib/trace';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { PageProblem } from './usePageProblem';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { CanvasBars } from './useCanvasFoot';
import type { FrameLayout } from './useFrameLayout';
import type { FrameResize } from './useFrameResize';

/** How long the outline of a project's first page takes to lift off the page once it has arrived (EditorSkeleton.css). */
const OUTLINE_FADE_MS = 150;
/** How long the page shown must stay as it is before it is pictured for the project's next opening (#1766). */
const KEPT_REPORT_MS = 1200;

/** What stands in for the project's first page until it arrives: its outline, or the picture kept of it. */
export function useFirstPage(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  problem: PageProblem;
  load: FrameLoading;
  pane: CanvasPane;
  bars: CanvasBars;
  layout: FrameLayout;
  resize: FrameResize;
}) {
  const {
    runtime,
    workspaceKey,
    frameReady,
    pageId,
    page,
    view,
    viewport,
    frameScheme,
    snapshot,
    reducedMotion,
    mode,
    templateMode,
    studioView,
    selection,
    state,
    url
  } = canvas.site;
  const { keptShownRef, endKeptHold, session, placeAsked, post } = canvas.frame;
  const { descFor } = canvas.measures;
  const { frameError, retrying } = canvas.problem;
  const { leavingFrame, initialSrc } = canvas.load;
  const { zoom, size, measureScrollView } = canvas.pane;
  const { footRoom } = canvas.bars;
  const { frameH, nudge, layoutBand } = canvas.layout;
  const { frameShown } = canvas.resize;

  // A project's first page keeps the outline the window showed from the click on its card (App, EditorSkeleton) until
  // it is ready to edit: the preview being started, then the page loading, read as one wait. Only a wait that has
  // something to say takes its card instead: the website tools being set up, a start running long, a stop, a page
  // that failed. Each opening has its first page once; later pages, restarts and retries show as they always have.
  // Not for a project followed from another computer, whose preview is the host's to start or pause.
  const slowWait = useSlowWait(runtime, workspaceKey);
  const [firstPageOf, setFirstPageOf] = useState<string | null>(null);
  // Marked by this opening's own frame: a new opening starts with the frame not ready and no page problem (App's
  // openSnapshot), so nothing the project open before reported can mark it.
  useEffect(() => {
    if (frameReady && runtime.state === 'ready' && workspaceKey) setFirstPageOf(workspaceKey);
  }, [frameReady, runtime.state, workspaceKey]);
  const firstOpening = !!workspaceKey && firstPageOf !== workspaceKey && !isRemoteOpening(workspaceKey);
  // The page as it last rendered, kept from the project's last opening, in the outline's place (#1766): the frame it
  // would be drawn in now, as the picture was taken (the page at its address, the frame's layout size, the screen's
  // pixels per CSS pixel at this zoom, and the scheme a page opened now is shown in).
  // The scheme a page opened now is shown in: this computer's, the frame given no other (an opening always starts so).
  const systemScheme: KeptFrame['scheme'] = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  // Never for a frame wider than the pasteboard shows (a set zoom), which would cut the picture short at its side.
  const keptFrameIn = (scheme: KeptFrame['scheme']): KeptFrame | null =>
    pageId && page && view?.route === page.route && viewport * zoom <= size.w - 56 + 0.5
      ? {
          pageId,
          route: page.route,
          width: viewport,
          height: Math.round(frameH),
          scale: zoom * window.devicePixelRatio,
          dpr: window.devicePixelRatio,
          scheme
        }
      : null;
  // As the frame shows the page now: in the scheme it is given, the author's Light or Dark included.
  const keptNow = keptFrameIn(frameScheme ?? systemScheme);
  const keptBitmap = useKeptPicture(snapshot?.dir, snapshot?.keptPage, firstOpening);
  // A new project has no page kept: its starter's page, as the starter made it, stands in the same way (#3832),
  // pictured by the main process at the frame it would be drawn in now, while the opening's snapshot says it still is.
  const starterAt = snapshot?.starterPage;
  const starterFrame = starterAt && keptNow && keptNow.pageId === starterAt.pageId && keptNow.route === starterAt.route ? keptNow : null;
  const starterPicture = useStarterPicture(
    workspaceKey,
    starterFrame,
    firstOpening && !snapshot?.keptPage && !!starterAt && !reducedMotion
  );
  const standing = snapshot?.keptPage ?? (starterAt ? starterPicture?.info : undefined);
  const standingBitmap = snapshot?.keptPage ? keptBitmap : starterAt ? (starterPicture?.bitmap ?? null) : null;
  const firstWait = {
    pending: firstOpening && !frameError && !retrying,
    runtime: runtime.state,
    slow: slowWait,
    frameShown,
    frameReady,
    onPage: mode === 'edit' && !templateMode && !studioView,
    // Only with its picture in hand and drawn as the canvas is now: otherwise (none taken yet, reduced motion, another
    // frame, a layer selected) the setup keeps its card.
    standIn:
      !!starterAt &&
      !snapshot?.keptPage &&
      !reducedMotion &&
      !!starterPicture &&
      !!keptNow &&
      keptPageFits(starterPicture.info, keptNow) &&
      keptPlaceFits(starterPicture.info, selection ? refKey(selection) : '')
  };
  const outlined = outlinesFirstPage(firstWait);
  // Pictured as this computer's setting shows the page: never in place of one shown with reduced motion (#3491).
  const keptShown = !reducedMotion && showsKeptPage(firstWait, standing, keptNow, !!standingBitmap, selection ? refKey(selection) : '');
  keptShownRef.current = keptShown;
  // The picture or leaving frame gone another way (Preview, a page problem, the canvas resized): a page waiting under
  // it is ready now.
  const holdingCover = keptShown || !!leavingFrame;
  useEffect(() => {
    if (!holdingCover) endKeptHold(true);
  }, [holdingCover]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => endKeptHold(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Once the first page has shown, the picture has done its part.
  useEffect(() => {
    if (workspaceKey && firstPageOf === workspaceKey) {
      releaseKeptPage();
      releaseStarterPicture();
    }
  }, [firstPageOf, workspaceKey]);
  useEffect(
    () => () => {
      releaseKeptPage();
      releaseStarterPicture();
    },
    []
  );
  // The outline as drawn: not while the picture stands in its place.
  const outlineDrawn = outlined && !keptShown;
  // How far the wait has got, over the outline or the picture standing in for the page (#4403): the start's steps as
  // its process reports them, then the page opening, its first screen under the picture included.
  const progress = startupProgress(firstWait, runtime.state === 'starting' ? runtime.steps : undefined, keptShown);
  // When this opening's wait began, so its progress shows once the wait, not the progress, has lasted long enough: a
  // card in between (the website tools' setup before the starter's page stands in) never starts it over.
  const waitBegan = useRef<{ key: string | undefined; at: number }>({ key: undefined, at: 0 });
  if (waitBegan.current.key !== workspaceKey) waitBegan.current = { key: workspaceKey, at: Date.now() };
  // The status bar says the preview is starting while the picture stands in, as its progress on the canvas does.
  useLayoutEffect(() => {
    if (getState().keptPageShown !== keptShown) setState({ keptPageShown: keptShown });
  }, [keptShown]);
  useEffect(() => () => setState({ keptPageShown: false }), []);
  // The opening's one loading sign: the status bar and the announcements leave the first page's wait to it.
  useLayoutEffect(() => {
    if (getState().openingPage !== outlined) setState({ openingPage: outlined });
  }, [outlined]);
  // What the first page waits on, for the app's trace (lib/trace.ts).
  useEffect(
    () =>
      traceEditor(
        'canvas',
        `outlined=${outlined} kept=${keptShown ? 'shown' : standing ? (standingBitmap ? 'unfit' : 'undecoded') : starterAt ? 'starter' : 'none'} pending=${!!workspaceKey && firstPageOf !== workspaceKey} runtime=${runtime.state} slow=${slowWait} frame=${frameShown ? 'given' : 'none'} ready=${frameReady} problem=${frameError ? JSON.stringify(frameError.slice(0, 120)) : 'none'} retrying=${retrying} mode=${mode}`
      ),
    [outlined, keptShown, workspaceKey, firstPageOf, runtime.state, slowWait, frameShown, frameReady, frameError, retrying, mode] // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => traceEditor('canvas', `frame address ${initialSrc ?? 'none'} (session ${session})`), [initialSrc, session]);
  // The page shown in Edit, settled, is pictured for the project's next opening (#1766): a moment after it has taken
  // the frame, after each change lands in it, after a switch to another page, and after the frame changes size, zoom
  // or scheme. Only this computer's own project, as the author edits it; never a guest's view or one opened read-only.
  // Pictured as the next opening shows it: in this computer's scheme, which an opening starts in whatever the author
  // previews now.
  const keptReported = keptFrameIn(systemScheme);
  const keptReport =
    frameReady &&
    keptReported &&
    mode === 'edit' &&
    !templateMode &&
    !studioView &&
    workspaceKey &&
    !isRemoteOpening(workspaceKey) &&
    !snapshot?.readOnly
      ? JSON.stringify(keptReported)
      : null;
  const keptRevision = snapshot?.revision;
  useEffect(() => {
    if (!keptReport || !workspaceKey) return;
    const t = setTimeout(
      () => void api.project.keepPage(workspaceKey, JSON.parse(keptReport) as KeptFrame).catch(() => undefined),
      KEPT_REPORT_MS
    );
    return () => clearTimeout(t);
  }, [keptReport, workspaceKey, keptRevision]);
  // With it, the element the next opening selects again on this page (lib/page-place), and whether it shows on the
  // first screen with the page at its top, as the page says: an opening that would scroll to it shows the outline.
  // Measured in the frame as it is pictured: only while the frame shows the page in the scheme it is pictured in, and
  // again whenever that frame, the element or the page changes.
  const pagePlaces = useStore((s) => s.pagePlaces);
  // Nor while it shows reduced motion, which can lay the page out otherwise than the picture (#3491).
  const keptPlace = keptReport && !frameScheme && !reducedMotion && state && pageId ? placeOn(state, pagePlaces, pageId) : null;
  const keptPlaceKey =
    keptReport && !frameScheme && !reducedMotion && pageId ? `${keptReport}\n${keptPlace ? refKey(keptPlace) : ''}` : null;
  useEffect(() => {
    if (!keptPlaceKey || !keptReport || !workspaceKey) return;
    const frame = JSON.parse(keptReport) as KeptFrame;
    const t = setTimeout(() => {
      const key = keptPlace ? refKey(keptPlace) : '';
      const desc = keptPlace ? descFor(keptPlace) : null;
      placeAsked.current = null;
      if (!keptPlace) return void api.project.keepPlace(workspaceKey, frame, { key: '', fits: true }).catch(() => undefined);
      if (!desc) return void api.project.keepPlace(workspaceKey, frame, { key, fits: false }).catch(() => undefined);
      placeAsked.current = { opening: workspaceKey, frame, key };
      post('placeAtTop', { key, desc });
    }, KEPT_REPORT_MS);
    return () => clearTimeout(t);
  }, [keptPlaceKey, workspaceKey, keptRevision]); // eslint-disable-line react-hooks/exhaustive-deps
  // A place asked for as reduced motion turns on may be measured in its layout: its answer is never kept (#3491).
  useEffect(() => {
    placeAsked.current = null;
  }, [reducedMotion]);
  useEffect(() => () => setState({ openingPage: false }), []);
  // The page arriving takes the outline's place by a short fade, the outline lifting off the page underneath; with
  // reduced motion, or when the wait ended any other way (a card, a problem), at once.
  const [fadingOutline, setFadingOutline] = useState(false);
  const wasOutlined = useRef(false);
  // The render the page arrives in keeps the outline mounted (the same one, its sign included), before the effect
  // below starts its fade: never a frame without it, nor a fresh copy of it.
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pageArriving = !outlineDrawn && wasOutlined.current && frameReady && !reduced;
  useEffect(() => {
    const was = wasOutlined.current;
    wasOutlined.current = outlineDrawn;
    if (outlineDrawn || !was || !frameReady || reduced) return setFadingOutline(false);
    setFadingOutline(true);
    const t = setTimeout(() => setFadingOutline(false), OUTLINE_FADE_MS);
    return () => clearTimeout(t);
  }, [outlineDrawn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Measured again when the frame's width, the pane's size or the frame's nudge change, and as the canvas scrolls (its
  // onScroll), so the chip meets them in the same paint.
  const wrapShown = !!(url && initialSrc) || keptShown || !!leavingFrame;
  useLayoutEffect(measureScrollView, [viewport, zoom, frameH, size.w, size.h, nudge.x, nudge.y, wrapShown, layoutBand, footRoom]); // eslint-disable-line react-hooks/exhaustive-deps

  return { slowWait, keptNow, standingBitmap, outlined, keptShown, outlineDrawn, progress, waitBegan, fadingOutline, pageArriving };
}

export type FirstPage = ReturnType<typeof useFirstPage>;
