import { useSyncExternalStore } from 'react';
import { refKey, type OwnerRef } from '@shared/types';
import { getState, setState, useStore, type State } from '../store';
import { setMode } from './actions';

/**
 * The Inspector's Start, Midpoint and End for a container that moves with the scroll (#5056): the canvas shows Preview,
 * with the container still selected, and scrolls the page to that point of its motion (bridge/scroll-motion-preview.js),
 * then says what the page's own CSS shows there. One jump at a time: a newer one replaces it, and another selection,
 * mode, page or revision lets go of it, as does the visitor moving on in Preview (a link, a #section, Back, the page
 * loaded again), so a page's late answer never speaks for what is shown now. Nothing of it is saved, and nothing
 * reaches the site: it is a scroll of the preview.
 */
export type ScrollMotionPoint = 'start' | 'midpoint' | 'end';
export const SCROLL_MOTION_POINTS: readonly ScrollMotionPoint[] = ['start', 'midpoint', 'end'];

/** The jump, heard by the canvas, which asks the page once it shows Preview. */
export const SCROLL_MOTION_PREVIEW_EVENT = 'canvas-scroll-motion-preview';
export interface ScrollMotionPreviewDetail {
  id: string;
  point: ScrollMotionPoint;
}

/** What the page found: see startScrollMotionPreview. `pending` until it answers. */
export type ScrollMotionJumpStatus = 'pending' | 'reached' | 'clamped' | 'moved' | 'focus' | 'reduced' | 'unavailable';
const ANSWERS: readonly ScrollMotionJumpStatus[] = ['reached', 'clamped', 'moved', 'focus', 'reduced', 'unavailable'];

export interface ScrollMotionJump {
  id: string;
  point: ScrollMotionPoint;
  /** The selection it is about (refKey), on this page at this revision: anything else lets go of it. */
  key: string;
  pageId: string | null;
  revision: number;
  status: ScrollMotionJumpStatus;
  /** How far the motion has gone where the page landed, from 0 (where it starts, away from its place) to 1 (in it). */
  progress?: number;
  /** The container is laid out right to left, so a slide comes from the other side. */
  rtl?: boolean;
}

let current: ScrollMotionJump | null = null;
/**
 * The selection a jump carried from Edit into Preview (refKey), while it is still the one selected there: Preview
 * otherwise selects nothing, so once the visitor moves on it goes, as Edit's selection does (setMode). One picked in
 * Layers while previewing is the author's own, and stays.
 */
let carried: string | null = null;
let seq = 0;
const listeners = new Set<() => void>();
function set(next: ScrollMotionJump | null) {
  current = next;
  for (const fn of listeners) fn();
}

/** Whether `s` still shows what `jump` is about. */
const shows = (s: State, jump: ScrollMotionJump) =>
  s.mode === 'preview' &&
  !!s.selection &&
  refKey(s.selection) === jump.key &&
  s.pageId === jump.pageId &&
  (s.snapshot?.revision ?? 0) === jump.revision;

// Each change the store takes is looked at, so a change away and back again (another selection, then this one) still
// lets go of a jump asked before it.
useStore.subscribe((s) => {
  if (current && !shows(s, current)) set(null);
  if (carried && (s.mode !== 'preview' || !s.selection || refKey(s.selection) !== carried)) carried = null;
});

/**
 * The visitor moved on in Preview (another entry of the page's history, or the page loaded again): what the last jump
 * said is about a place the page has left, and the selection a jump carried into Preview goes with it.
 */
export function visitorMovedOn() {
  set(null);
  const s = getState();
  const was = carried;
  carried = null;
  if (was && s.mode === 'preview' && s.selection && refKey(s.selection) === was) setState({ selection: null });
}

/** The jump on its way or answered, while what it is about is still shown. */
export function currentScrollMotionJump(): ScrollMotionJump | null {
  return current;
}

export function useScrollMotionJump(): ScrollMotionJump | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => current
  );
}

/**
 * Shows `point` of the scroll motion of `nodeId`, the selected container of page `owner`, in Preview: the canvas enters Preview
 * if it isn't there, with the container still selected so the Inspector (and the button pressed in it) stays.
 */
export function previewScrollMotion(owner: OwnerRef, nodeId: string, point: ScrollMotionPoint) {
  const sel = getState().selection;
  const ours = (r: typeof sel) =>
    !!r && r.owner.kind === owner.kind && r.owner.id === owner.id && r.nodeId === nodeId && !r.instancePath.length && r.slot === undefined;
  if (!ours(sel)) return;
  const entering = getState().mode !== 'preview';
  if (entering) setMode('preview', { keepSelection: true });
  const s = getState();
  if (s.mode !== 'preview' || !s.selection || !ours(s.selection)) return;
  if (entering) carried = refKey(s.selection);
  const id = `rise-${++seq}`;
  set({ id, point, key: refKey(s.selection), pageId: s.pageId, revision: s.snapshot?.revision ?? 0, status: 'pending' });
  window.dispatchEvent(new CustomEvent<ScrollMotionPreviewDetail>(SCROLL_MOTION_PREVIEW_EVENT, { detail: { id, point } }));
}

/**
 * A page reported ready in the frame (a replacement, or the same page loaded again): what an answered jump said was
 * about the page before. A jump still on its way, asked for the page now arriving, goes on.
 */
export function frameReady() {
  if (current && current.status !== 'pending') set(null);
}

/** The page's answer to jump `id`: taken only while that jump is the one on its way. */
export function settleScrollMotionJump(payload: Record<string, unknown>) {
  const jump = current;
  if (!jump || jump.status !== 'pending' || payload.id !== jump.id || payload.point !== jump.point) return;
  const status = ANSWERS.find((a) => a === payload.status);
  if (!status) return;
  const progress =
    typeof payload.progress === 'number' && Number.isFinite(payload.progress) ? Math.min(1, Math.max(0, payload.progress)) : undefined;
  set({ ...jump, status, ...(progress !== undefined ? { progress } : {}), ...(payload.rtl === true ? { rtl: true } : {}) });
}
