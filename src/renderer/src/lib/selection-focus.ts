/**
 * Where the keyboard reaches the canvas selection's actions (#4151): the selection's toolbar (the chip over the page),
 * one Tab from the Edit canvas, and the hand-off of focus to a selection a command made from elsewhere.
 */
import type { ElementRef } from '@shared/types';
import { refKey } from '@shared/types';
import { getState } from '../store';
import { openDialogs, openMenus } from '../components/ui';
import { canFocus } from './pane-cycle';
import { focusInspector } from './inspector-focus';

/** What the Edit canvas carries while its keys move the selection and Tab reaches the selection's toolbar. */
export const CANVAS_KEYS = '.editor .canvas[data-keys="selection"]';

/** The selection toolbar's one Tab stop under `root`: the chip's for the selection `key` names, when given. */
export function selectionToolbarStop(root: ParentNode, key?: string): HTMLElement | null {
  for (const chip of root.querySelectorAll<HTMLElement>('.ov-chip[data-selection]')) {
    if (key !== undefined && chip.dataset.selection !== key) continue;
    const stop = chip.querySelector<HTMLElement>('button[tabindex="0"]');
    if (canFocus(stop)) return stop;
  }
  return null;
}

let pending: (() => void) | null = null;

/**
 * Give the keyboard to `ref`, which a command has just selected with focus elsewhere (the command menu's inserts and
 * its sections on the site), so it can be acted on straight away. On the Edit canvas that is the canvas at once (Delete,
 * Copy and the canvas's arrows take the selection from there), then the selection's toolbar once it shows for `ref`;
 * with no canvas for it (Preview, or a view over the page), the Inspector. Given up once the selection changes, a
 * dialog or menu opens or the author moves focus on from where it was left (by this, or by the dialog that closed), and
 * after `ms` focus stays where it is. Returns the cancel; a later hand-off cancels this one.
 */
export function focusSelection(ref: ElementRef, ms = 3000): () => void {
  pending?.();
  const key = refKey(ref);
  const until = performance.now() + ms;
  // Where focus was left: put on the canvas here, or where it first lands outside a dialog once the hand-off has begun
  // (the closing dialog putting it back where it was opened). Moved anywhere else after that, it is the author's.
  let held: Element | null = null;
  const landed = (e: FocusEvent) => {
    const t = e.target;
    if (!(t instanceof Element) || openDialogs.some((d) => d.contains(t)) || t.closest('.toast-dismiss')) return;
    held ??= t;
    document.removeEventListener('focusin', landed, true);
  };
  document.addEventListener('focusin', landed, true);
  const moved = () => {
    const a = document.activeElement;
    if (!held || !a || a === document.body) return false;
    // What has gone from the page (the opener, say) no longer counts: where focus is now does.
    if (!held.isConnected) held = a;
    return a !== held;
  };
  const still = () => {
    const s = getState();
    return !!s.selection && refKey(s.selection) === key && !s.modal && !openDialogs.length && !openMenus.count && !moved();
  };
  let frame = 0;
  let put = false;
  let inspector: (() => void) | null = null;
  let over = 0;
  const cancel = () => {
    cancelAnimationFrame(frame);
    clearTimeout(over);
    document.removeEventListener('focusin', landed, true);
    inspector?.();
    if (pending === cancel) pending = null;
  };
  const step = () => {
    if (!still()) return cancel();
    const canvas = document.querySelector<HTMLElement>(CANVAS_KEYS);
    const stop = canvas && selectionToolbarStop(canvas, key);
    if (stop) return void (cancel(), stop.focus({ preventScroll: true }));
    if (canvas && !put && canFocus(canvas)) {
      held = canvas;
      put = true;
      canvas.focus({ preventScroll: true });
    }
    // Nothing on the canvas takes it: the Inspector does.
    if (!put && (getState().mode !== 'edit' || performance.now() >= until)) {
      inspector = focusInspector(1000, still);
      // Done with once the Inspector's own wait is over, whatever came of it.
      over = window.setTimeout(cancel, 1500);
      return;
    }
    if (performance.now() < until) frame = requestAnimationFrame(step);
    else cancel();
  };
  frame = requestAnimationFrame(step);
  pending = cancel;
  return cancel;
}

/** Whether a hand-off to the selection (focusSelection) has a canvas to start from: the Edit canvas, its keys on. */
export const canvasTakesSelection = () => !!document.querySelector(CANVAS_KEYS);
