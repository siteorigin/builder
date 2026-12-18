import { useLayoutEffect, useRef, useState } from 'react';
import { canvasFoot } from '../../lib/canvas-foot';
import { getState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { AiAtWork } from './useAiAtWork';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';
import type { CanvasPane } from './useCanvasSize';

/** The least height the page keeps, in its own pixels, while the foot stands below it. */
export const PAGE_FLOOR = 160;
/** How far above the canvas's foot the page ends, in screen pixels. */
const FOOT_CLEAR = 8;
/** The pasteboard's padding round the page (Canvas.css, .canvas-scroll), in screen pixels. */
export const PASTEBOARD_PAD = 28;
/** The frame's top margin, which holds the strip above the page (its label, the selection's chip), in screen pixels. */
export const FRAME_LABEL = 14;

/** The column of bars at the canvas's foot: how high it stands, and where focus goes as one of them leaves. */
export function useCanvasFoot(canvas: { site: CanvasSite; ai: AiAtWork; frame: FrameSession; problem: PageProblem; pane: CanvasPane }) {
  const { runtime, mode } = canvas.site;
  const { runStatus, askedInView, keeping } = canvas.ai;
  const { canvasRef } = canvas.frame;
  const { frameError } = canvas.problem;
  const { zoom } = canvas.pane;

  const issueShown = !!frameError && runtime.state === 'ready';
  const runRef = useRef<HTMLDivElement>(null);
  const issueRef = useRef<HTMLDivElement>(null);
  const exitRef = useRef<HTMLButtonElement>(null);
  // The canvas's foot (Canvas.css): the Previewing bar, the AI's notice, a page problem and Form practice, stacked
  // bottom-up in one column, each at its own height, so a bar that wraps lifts the ones above it. Measured in one place:
  // how far above the canvas floor its top stands (0 while nothing is in it), where Form practice starts, and the
  // canvas's height, which the page, the panel's height, the state card and the window's notices all keep clear of.
  const footRef = useRef<HTMLDivElement>(null);
  const [foot, setFoot] = useState({ top: 0, practice: 0, canvas: 0 });
  useLayoutEffect(() => {
    const el = footRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const measure = () => {
      const floor = canvas.getBoundingClientRect().bottom;
      const panel = el.querySelector<HTMLElement>(':scope > .form-practice');
      const top = el.offsetHeight ? Math.ceil(floor - el.getBoundingClientRect().top) : 0;
      const practice = panel ? Math.floor(floor - panel.getBoundingClientRect().bottom) : 0;
      const height = canvas.clientHeight;
      setFoot((was) => (was.top === top && was.practice === practice && was.canvas === height ? was : { top, practice, canvas: height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);
  // The window's notices stand above the foot too (lib/canvas-foot.ts).
  useLayoutEffect(() => canvasFoot(footRef.current), []);
  // Stop leaves the notice once the AI is stopping (Stop and keep once it is keeping its changes, #6943), and the notice leaves when the run ends: focus that was on it moves
  // to a control that stays. Read while rendering, because the button has gone by the time an effect runs.
  const focusInRun = useRef(false);
  focusInRun.current = !!runRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (focusInRun.current && !runRef.current?.contains(document.activeElement))
      (getState().mode === 'preview' ? exitRef.current : canvasRef.current)?.focus({ preventScroll: true });
  }, [runStatus, askedInView, keeping]);
  // When the bar closes with focus in it, focus moves to a control that stays. Read while rendering, because the
  // bar has already left the page by the time an effect runs.
  const focusInIssue = useRef(false);
  focusInIssue.current = !!issueRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (!issueShown && focusInIssue.current)
      (getState().mode === 'preview' ? exitRef.current : canvasRef.current)?.focus({ preventScroll: true });
  }, [issueShown]);
  // Back to editing takes the whole Previewing bar away with it, the focused button included: focus that was left in it
  // moves to the canvas, where the restored selection's keys work. Focus moved somewhere else on purpose stays there.
  const pillRef = useRef<HTMLDivElement>(null);
  const focusInPill = useRef(false);
  focusInPill.current = !!pillRef.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (mode === 'edit' && focusInPill.current && (!active || active === document.body)) canvasRef.current?.focus({ preventScroll: true });
  }, [mode]);
  // The panel and the page share the canvas above the bars below it: past this the panel scrolls, so the page keeps its
  // floor (PAGE_FLOOR at this zoom) with the pasteboard's padding and the frame's label above it and FOOT_CLEAR below.
  const practiceMax = Math.max(120, foot.canvas - foot.practice - (PASTEBOARD_PAD + FRAME_LABEL + FOOT_CLEAR) - PAGE_FLOOR * zoom);
  // While the foot holds anything, the pasteboard's scroll area ends FOOT_CLEAR above it, without its bottom padding, in
  // Edit and in Preview: no bar ever stands on the page's own foot (a footer's links, a form's Send button), and a page
  // held at its floor, or one scrolled at a fixed zoom, is clipped above the bars rather than passing under them.
  const footRoom = foot.top ? foot.top + FOOT_CLEAR : 0;

  return { issueShown, runRef, issueRef, exitRef, footRef, foot, pillRef, practiceMax, footRoom };
}

export type CanvasBars = ReturnType<typeof useCanvasFoot>;
