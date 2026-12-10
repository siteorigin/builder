/**
 * The drag that changes a numeric style field (#5204): pressed on the field, or on its row's name, and moved sideways
 * past a few pixels, the value follows the pointer, shown at most once a frame, until it is let go (saved) or Escape is
 * pressed (put back). A press let go where it began is a click: it focuses the field for typing. A field being typed
 * in is left to its text, and so is a value that is not one plain number (lib/scrub).
 */
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { onEditorEscape } from '../components/Tooltip';
import { SCRUB_PX, SCRUB_THRESHOLD, scrubFactor, scrubText, scrubValue, type ScrubSpec } from './scrub';

/** The class on the body while a drag is under way: the pointer shows it moves sideways wherever it is. */
export const SCRUBBING_CLASS = 'is-scrubbing';

type Begin = (e: ReactPointerEvent<HTMLElement>, from: HTMLElement) => void;
/** Each field that can be dragged, by the element holding it: its row's name starts the same drag. */
const hosts = new WeakMap<Element, Begin>();

export interface ScrubOptions {
  /** Where a drag starts, read as it is pressed (`text`: what the field shows); null when the field can't be dragged. */
  read: (text: string) => ScrubSpec | null;
  /** The value reached, as the field shows it: at most once a frame. */
  onMove: (text: string) => void;
  /** Let go at a value other than where it started (the text), or called off (null): put back what is saved. */
  onEnd: (text: string | null) => void;
  /** What the field holds: a value arriving from elsewhere (an undo) calls a press or a drag off. */
  source: string;
  /**
   * The field shows the drag through `source` itself (a transform axis): once it has been told a value, its owner calls
   * the drag off when a value arrives from elsewhere, and `source` changing calls off only a drag not yet shown.
   */
  showsDrag?: boolean;
}

interface Gesture {
  pointerId: number;
  input: HTMLInputElement;
  from: HTMLElement;
  spec: ScrubSpec;
  x: number;
  started: boolean;
  /** Whether the field has been told a value yet: until then, a value arriving from elsewhere calls the drag off. */
  shown: boolean;
  raw: number;
  last: number;
  frame: number;
  stop: () => void;
}

/** A field the pointer can press on to drag: one shown, not being typed in, and not refused text waiting for a fix. */
const pressable = (input: HTMLInputElement) =>
  !input.readOnly && !input.disabled && document.activeElement !== input && input.getAttribute('aria-invalid') !== 'true';

/**
 * A press on a row's name, outside its buttons: the drag of the field in that row that can be dragged, if there is one.
 * A click on it focuses that field.
 */
export function scrubFromName(e: ReactPointerEvent<HTMLElement>) {
  if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest('button, a, input, select, textarea')) return;
  const host = e.currentTarget.closest('[data-prop]')?.querySelector('[data-scrub]');
  const begin = host && hosts.get(host);
  begin?.(e, e.currentTarget);
}

/** Spread on the element holding the field: its input can be dragged, and so can its row's name (scrubFromName). */
export function useScrub(opts: ScrubOptions) {
  const latest = useRef(opts);
  latest.current = opts;
  const gesture = useRef<Gesture | null>(null);

  // Ended once, however it ends: let go, Escape, the pointer taken away, the window left, the field gone.
  const finish = (commit: boolean) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    g.stop();
    cancelAnimationFrame(g.frame);
    if (!g.started) return;
    latest.current.onEnd(commit && g.last !== g.spec.seed ? scrubText(g.spec, g.last) : null);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => () => finishRef.current(false), []);
  // A value from elsewhere arriving (another size or state chosen, an undo): a press or a drag started from the value
  // before is never saved over it.
  useEffect(() => {
    const g = gesture.current;
    if (g && (!g.shown || !latest.current.showsDrag)) finishRef.current(false);
  }, [opts.source]);

  const begin = (e: ReactPointerEvent<HTMLElement>, input: HTMLInputElement, from: HTMLElement) => {
    if (gesture.current || !pressable(input)) return;
    const spec = latest.current.read(input.value);
    if (!spec) return;
    // Neither focus nor a text selection: a press let go where it began focuses the field itself.
    e.preventDefault();
    const pointerId = e.pointerId;
    const g: Gesture = {
      pointerId,
      input,
      from,
      spec,
      x: e.clientX,
      started: false,
      shown: false,
      raw: spec.seed,
      last: spec.seed,
      frame: 0,
      stop: () => {}
    };
    // The pointer's movement since the last event, at the step the keys held give it. Back where it started, the value
    // is the one it started at, however the steps round.
    const follow = (ev: PointerEvent) => {
      const factor = scrubFactor(spec, ev);
      g.raw += ((ev.clientX - g.x) / SCRUB_PX) * spec.step * factor;
      g.x = ev.clientX;
      const n = Math.abs(g.raw - spec.seed) < 1e-9 ? spec.seed : scrubValue(spec, g.raw, factor, g.last);
      if (n === null || n === g.last) return;
      g.last = n;
      if (g.frame) return;
      g.frame = requestAnimationFrame(() => {
        g.frame = 0;
        if (gesture.current !== g) return;
        g.shown = true;
        latest.current.onMove(scrubText(spec, g.last));
      });
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!g.started) {
        const by = ev.clientX - g.x;
        if (Math.abs(by) < SCRUB_THRESHOLD) return;
        g.started = true;
        // Moved on from the threshold: a quick flick past it keeps the rest of its movement.
        g.x += Math.sign(by) * SCRUB_THRESHOLD;
        try {
          from.setPointerCapture(pointerId);
        } catch {
          // A pointer already gone: its release still ends the drag.
        }
        document.body.classList.add(SCRUBBING_CLASS);
      }
      ev.preventDefault();
      // Only sideways movement moves it: a key let go while the pointer only moves up or down never rounds it again.
      if (ev.clientX !== g.x) follow(ev);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const click = !g.started;
      // Movement told only with the release counts; a release where the pointer stopped keeps the value it shows, though
      // a key let go since would round it otherwise.
      if (!click && ev.clientX !== g.x) follow(ev);
      finishRef.current(true);
      if (click) {
        if (input.isConnected) {
          input.focus();
          input.select();
        }
        return;
      }
      // The click a drag ends in is not one: a name inside a <label> would focus its field.
      const swallow = (c: MouseEvent) => {
        c.preventDefault();
        c.stopPropagation();
      };
      window.addEventListener('click', swallow, true);
      setTimeout(() => window.removeEventListener('click', swallow, true));
    };
    const cancel = (ev: PointerEvent) => ev.pointerId === pointerId && finishRef.current(false);
    // Only this drag's pointer: another finger's capture ending is not this drag's.
    const lost = (ev: PointerEvent) => ev.pointerId === pointerId && finishRef.current(false);
    const away = () => finishRef.current(false);
    const unescape = onEditorEscape(() => {
      const took = g.started;
      finishRef.current(false);
      return took;
    });
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', away);
    from.addEventListener('lostpointercapture', lost);
    g.stop = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', away);
      from.removeEventListener('lostpointercapture', lost);
      unescape();
      if (g.started) {
        document.body.classList.remove(SCRUBBING_CLASS);
        try {
          if (from.hasPointerCapture(pointerId)) from.releasePointerCapture(pointerId);
        } catch {
          // Gone with the element.
        }
      }
    };
    gesture.current = g;
  };

  const beginRef = useRef(begin);
  beginRef.current = begin;
  const hostRef = useRef<HTMLElement | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    if (hostRef.current) hosts.delete(hostRef.current);
    hostRef.current = el;
    if (el)
      hosts.set(el, (e, from) => {
        const input = el.querySelector('input');
        if (input) beginRef.current(e, input, from);
      });
  }, []);
  return {
    'data-scrub': '',
    ref,
    // The field is the first input inside: never a search box or another field beside it. A `data-scrub-name` inside
    // (a field's name in its <label>) starts the same drag.
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || !e.isPrimary || e.ctrlKey || e.metaKey) return;
      const input = e.currentTarget.querySelector('input');
      if (!input) return;
      const target = e.target as Element;
      if (target === input) begin(e, input, input);
      else {
        const name = target.closest('[data-scrub-name]');
        if (name instanceof HTMLElement && e.currentTarget.contains(name)) begin(e, input, name);
      }
    }
  };
}
