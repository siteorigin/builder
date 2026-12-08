import { useSyncExternalStore } from 'react';
import { refKey, type OwnerRef } from '@shared/types';
import { getState, useStore, type State } from '../store';
import { setMode } from './actions';

/**
 * The Inspector's Start, Midpoint and End for a container that rises with the scroll (#5056): the canvas shows Preview,
 * with the container still selected, and scrolls the page to that point of its rise (bridge/scroll-motion-preview.js),
 * then says what the page's own CSS shows there. One jump at a time: a newer one replaces it, and another selection,
 * mode, page or revision lets go of it, so a page's late answer never speaks for what is shown now. Nothing of it is
 * saved, and nothing reaches the site: it is a scroll of the preview.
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
export type ScrollMotionJumpStatus = 'pending' | 'reached' | 'clamped' | 'focus' | 'reduced' | 'unavailable';
const ANSWERS: readonly ScrollMotionJumpStatus[] = ['reached', 'clamped', 'focus', 'reduced', 'unavailable'];

export interface ScrollMotionJump {
  id: string;
  point: ScrollMotionPoint;
  /** The selection it is about (refKey), on this page at this revision: anything else lets go of it. */
  key: string;
  pageId: string | null;
  revision: number;
  status: ScrollMotionJumpStatus;
  /** How far the rise has gone where the page landed, from 0 (its whole distance below its place) to 1 (in it). */
  risen?: number;
}

let current: ScrollMotionJump | null = null;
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
});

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
 * Shows `point` of the rise of `nodeId`, the selected container of page `owner`, in Preview: the canvas enters Preview
 * if it isn't there, with the container still selected so the Inspector (and the button pressed in it) stays.
 */
export function previewScrollMotion(owner: OwnerRef, nodeId: string, point: ScrollMotionPoint) {
  const sel = getState().selection;
  const ours = (r: typeof sel) =>
    !!r && r.owner.kind === owner.kind && r.owner.id === owner.id && r.nodeId === nodeId && !r.instancePath.length && r.slot === undefined;
  if (!ours(sel)) return;
  if (getState().mode !== 'preview') setMode('preview', { keepSelection: true });
  const s = getState();
  if (s.mode !== 'preview' || !s.selection || !ours(s.selection)) return;
  const id = `rise-${++seq}`;
  set({ id, point, key: refKey(s.selection), pageId: s.pageId, revision: s.snapshot?.revision ?? 0, status: 'pending' });
  window.dispatchEvent(new CustomEvent<ScrollMotionPreviewDetail>(SCROLL_MOTION_PREVIEW_EVENT, { detail: { id, point } }));
}

/** The page's answer to jump `id`: taken only while that jump is the one on its way. */
export function settleScrollMotionJump(payload: Record<string, unknown>) {
  const jump = current;
  if (!jump || jump.status !== 'pending' || payload.id !== jump.id || payload.point !== jump.point) return;
  const status = ANSWERS.find((a) => a === payload.status);
  if (!status) return;
  const risen = typeof payload.risen === 'number' && Number.isFinite(payload.risen) ? Math.min(1, Math.max(0, payload.risen)) : undefined;
  set({ ...jump, status, ...(risen !== undefined ? { risen } : {}) });
}
