import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getState, setOverlay } from '../../store';
import { descOf } from '@shared/model';
import { titleOnlyPage } from '../../lib/page-start';
import { useTransitionAnnouncement } from '../../lib/announce';
import { editReach } from '../../lib/edit-reach';
import { samePath } from '../../lib/frame-nav';
import { showsPart } from '@shared/page-shell';
import { shownView } from '@shared/template-view';
import { layoutScope, layoutTitle } from './TemplateStrip';
import { PAGE_FLOOR, PASTEBOARD_PAD, FRAME_LABEL } from './useCanvasFoot';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';
import type { OpenEdits } from './useOpenEdits';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { CanvasBars } from './useCanvasFoot';

/** The least of the strip the selection's toolbar keeps when it gives way to the size styled alone, in screen pixels,
 *  until the toolbar has said what its own compact form takes (chipLeast). Narrower, the toolbar keeps the strip and
 *  the label goes. */
const SCOPE_LEAST_CHIP = 160;

/** How the frame and the strip above it are laid out, and the card an empty page shows. */
export function useFrameLayout(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  problem: PageProblem;
  edits: OpenEdits;
  load: FrameLoading;
  pane: CanvasPane;
  bars: CanvasBars;
}) {
  const { templateMode, mode, state, url, frameReady, runtime, studioView, view, definitionMode, page, snapshot, pageId, viewport } =
    canvas.site;
  const { session, wrapRef, post, formsView, applied, nav } = canvas.frame;
  const { retrying, frameError, setRetrying, setFrameError, markTimedOut } = canvas.problem;
  const { editing, openEdit } = canvas.edits;
  const { studioDefName } = canvas.load;
  const { size, zoom } = canvas.pane;
  const { foot, footRoom } = canvas.bars;

  const [chipW, setChipW] = useState(0);
  /** The least the selection's toolbar takes in its most compact form, as it last said (chipLeast). */
  const [chipLeastW, setChipLeastW] = useState(SCOPE_LEAST_CHIP);
  // A collection's layout being edited has its band (TemplateStrip) over the pasteboard, which starts below it.
  const layoutBand = !!templateMode && mode === 'edit';
  // The frame's whole footprint (the pasteboard's padding above and below and the label's room) fits at Fit, so the
  // pasteboard needs no scrollbar of its own until the page is held at its floor.
  const frameH = Math.max(foot.top ? PAGE_FLOOR : 300, (size.h - (footRoom ? 1 : 2) * PASTEBOARD_PAD - FRAME_LABEL) / zoom);
  // Said once on opening a collection's layout and once on leaving it, as editing a component everywhere is; stepping
  // through its entries says nothing.
  const layoutKey =
    layoutBand && state && templateMode && Object.hasOwn(state.collections, templateMode.collectionId)
      ? `${layoutTitle(state, templateMode)}\n${layoutScope(state, templateMode)}`
      : null;
  const layoutSaid = useTransitionAnnouncement(layoutKey, (prev, next) =>
    next ? `Editing the ${next.split('\n')[0]}. ${next.split('\n')[1]}.` : prev ? `Finished editing the ${prev.split('\n')[0]}` : null
  );

  // Typing in shared text says where it shows, in the edit's toolbar and once aloud: focus is in the page by then.
  // Memoised: it walks the project's archives, and the canvas draws on every scroll.
  const editScope = useMemo(() => (editing && openEdit && state ? editReach(state, openEdit) : null), [editing, openEdit, state]);

  // While editing, a page that never says it has opened (no reply, no error) is reported as a problem after a while,
  // so the canvas offers Try again instead of saying "Opening…" for ever with the page closed to picks. A restart
  // (Try again) gets the same deadline, and its expiry hands Try again back, in Preview too. So does a page the editor
  // asked for there, which keeps the page before it out of reach (#6937); a visitor's own navigation is never timed.
  useEffect(() => {
    // Component Studio's preview is the editor's own to open, in Preview as in Edit: nothing there is a visitor's step.
    if (
      !url ||
      frameReady ||
      runtime.state !== 'ready' ||
      (mode !== 'edit' && !retrying && !studioView && !nav.current.request) ||
      !(retrying || !frameError)
    )
      return;
    let t: ReturnType<typeof setTimeout>;
    const wait = () => {
      const id = nav.current.request?.id;
      t = setTimeout(() => {
        const now = nav.current.request?.id;
        // In Preview the wait is for the page asked for: one asked for since has its own.
        if (mode !== 'edit' && now !== undefined && now !== id) wait();
        else tookTooLong();
      }, 20000);
    };
    const tookTooLong = () => {
      if (getState().frameReady) return;
      setRetrying(false);
      const s = getState();
      const shown = s.snapshot ? shownView(s.snapshot.state, s.pageId, s.templateMode) : null;
      const name = s.definitionMode?.studio ? studioDefName() : undefined;
      // An address visited (a post previewed) is not the page under it, which is not named for it.
      const asked = nav.current.request?.path;
      const visiting = !!asked && !samePath(asked, shown?.route ?? null);
      setFrameError(
        `${name ?? (visiting ? 'The page' : shown?.template ? `The ${shown.title}` : shown ? `The ${shown.title} page` : 'The page')} took too long to open.`
      );
      markTimedOut(true);
    };
    wait();
    return () => clearTimeout(t);
  }, [url, session, view?.key, frameReady, frameError, retrying, mode, !!studioView, runtime.state]); // eslint-disable-line react-hooks/exhaustive-deps

  // The page frame is centred, which can put its origin on half a device pixel; it is nudged onto a whole one, so the
  // page and the 1px keylines drawn over it are crisp (the overlay edges are snapped relative to this origin).
  const [nudge, setNudge] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const d = window.devicePixelRatio || 1;
    const frac = (v: number) => ((((v * d) % 1) + 1) % 1) / d;
    const x = frac(r.left + nudge.x);
    const y = frac(r.top + nudge.y);
    if (Math.abs(x - nudge.x) > 0.01 || Math.abs(y - nudge.y) > 0.01) setNudge({ x, y });
  });

  /** The width label's forms, measured off screen: the width; the width with its screen size and zoom (while the frame
   *  is resized); what the toolbar does not say (a custom width's screen size); and the size styled alone. */
  const labelMeasure = useRef<HTMLSpanElement>(null);
  const [labelW, setLabelW] = useState({ short: 60, full: 200, note: 120, scope: 140 });
  /** What the strip shows on its left (a page opening, a section moving), and how wide it is. */
  const stripLeft = useRef<HTMLDivElement>(null);
  const [stripLeftW, setStripLeftW] = useState(0);
  const measureLabels = () => {
    const [short, full, note, scope] = [...(labelMeasure.current?.children ?? [])].map((el) => (el as HTMLElement).offsetWidth);
    if (short && full && (short !== labelW.short || full !== labelW.full || note !== labelW.note || scope !== labelW.scope))
      setLabelW({ short, full, note: note ?? 0, scope: scope ?? 0 });
    const left = stripLeft.current?.offsetWidth ?? 0;
    if (left !== stripLeftW) setStripLeftW(left);
  };
  useLayoutEffect(measureLabels);

  /** A page with nothing on it (only the shared header and footer, if it shows them): the canvas offers the first
   *  step between them, where the page's sections will go. The page keeps that much room in its empty <main> while
   *  editing, and reports where it is with its other outlines, so the card follows a scroll. */
  const emptyPage = mode === 'edit' && !definitionMode && !templateMode && !!page && page.rootIds.length === 0;
  /** A page with only its title (see titleOnlyPage): the strip offers the same first steps as an empty page. A project
   *  open read-only takes none of them. */
  const titleOnly =
    mode === 'edit' && !definitionMode && !templateMode && !!page && !!state && !snapshot?.readOnly && titleOnlyPage(state, page);
  // Where the page keeps its room (the overlay's `empty`) is cleared only when the page changes or stops being empty, so
  // the card does not blink while the frame is resized.
  useEffect(() => setOverlay({ empty: null }), [session, pageId, emptyPage]);
  /** The card's height as last drawn (its actions wrap in a narrow page); until then, its height on one row. */
  const emptyCardRef = useRef<HTMLDivElement>(null);
  const [emptyCardH, setEmptyCardH] = useState(186);
  // Also after each commit of CanvasChrome, which draws the card: a report of the page's room can show it without the
  // canvas rendering.
  const measureEmptyCard = () => {
    const h = emptyCardRef.current?.offsetHeight;
    if (h && h !== emptyCardH) setEmptyCardH(h);
  };
  useLayoutEffect(measureEmptyCard);
  // While the strip stands in for the card it can't be measured, so a frame of another width is tried afresh.
  useEffect(() => {
    if (!emptyCardRef.current) setEmptyCardH(186);
  }, [viewport * zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  // The card and the same space above and below it, in page pixels.
  const emptyRoom = Math.ceil((emptyCardH + 48) / zoom);
  useEffect(() => {
    if (!frameReady) return;
    const st = getState().snapshot?.state;
    if (!emptyPage || !page || !st) return post('emptySpace', { space: null });
    const header = showsPart(page, 'header')
      ? st.site.shell.header.rootIds.flatMap(
          (id) => descOf(st, { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: id }) ?? []
        )
      : [];
    post('emptySpace', { space: { key: page.id, height: emptyRoom, header } });
    // Said again to every page the frame loads or arrives at (formsView counts those), and after every change it shows.
  }, [emptyPage, emptyRoom, frameReady, pageId, formsView, snapshot?.revision, applied]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    chipW,
    setChipW,
    chipLeastW,
    setChipLeastW,
    layoutBand,
    frameH,
    layoutSaid,
    editScope,
    nudge,
    labelMeasure,
    labelW,
    stripLeft,
    stripLeftW,
    measureLabels,
    emptyPage,
    titleOnly,
    emptyCardRef,
    emptyCardH,
    measureEmptyCard,
    emptyRoom
  };
}

export type FrameLayout = ReturnType<typeof useFrameLayout>;
