import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ChevronDown, Pause, Play } from 'lucide-react';
import type { StyleValue } from '@shared/types';
import {
  EASING_PRESET_GROUPS,
  EASING_Y_LIMIT,
  SPRING_LIMITS,
  bezierCss,
  canonicalEasing,
  describeEasing,
  easingCss,
  easingCurve,
  easingError,
  easingSamples,
  easingNumber,
  easingRange,
  easingSpring,
  sampleSpring,
  springError,
  springText,
  type Bezier,
  type Spring
} from '@shared/easing';
import { Tooltip } from '../components/Tooltip';
import { DraftInput, openMenus, type DraftHandle } from '../components/ui';
import { useStore } from '../store';

/** How long a run takes where no duration is set: the transition's own default. */
const DEFAULT_DURATION = 200;
/** How long the preview rests at the end of each run before it starts again. */
const PREVIEW_REST = 700;

/** A curve's SVG path in a box `w` by `h`, progress upward, drawn in `range`. */
function curvePath(points: Bezier, w: number, h: number, range: { low: number; high: number }): string {
  const y = (v: number) => easingNumber(h - ((v - range.low) / (range.high - range.low)) * h);
  const x = (v: number) => easingNumber(v * w);
  const [x1, y1, x2, y2] = points;
  return `M ${x(0)} ${y(0)} C ${x(x1)} ${y(y1)}, ${x(x2)} ${y(y2)}, ${x(1)} ${y(1)}`;
}

/** The range a spring's samples are drawn in: 0 to 1, widened to take in its overshoot. */
const samplesRange = (samples: number[], margin: number) => ({
  low: Math.min(0, ...samples) - margin,
  high: Math.max(1, ...samples) + margin
});

/** A spring's SVG path through its samples, in a box `w` by `h`, progress upward, drawn in `range`. */
function samplesPath(samples: number[], w: number, h: number, range: { low: number; high: number }): string {
  return samples
    .map((v, i) => {
      const x = easingNumber((i / (samples.length - 1)) * w);
      const y = easingNumber(h - ((v - range.low) / (range.high - range.low)) * h);
      return `${i ? 'L' : 'M'} ${x} ${y}`;
    })
    .join(' ');
}

/** A curve drawn small: a preset's thumbnail, and the row's glyph. A spring's `samples` are drawn in place of `points`. */
export function EasingGlyph({ points, samples, size = 28 }: { points: Bezier | null; samples?: number[] | null; size?: number }) {
  const range = samples ? samplesRange(samples, 0.08) : points ? easingRange(points, 0.08) : { low: -0.08, high: 1.08 };
  return (
    <svg className="easing-glyph" width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      {samples ? <path d={samplesPath(samples, 28, 28, range)} /> : points && <path d={curvePath(points, 28, 28, range)} />}
    </svg>
  );
}

/** A duration style as milliseconds, or the default where none is readable. */
function durationOf(v: StyleValue | undefined): number {
  const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DURATION;
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A dot run along a track with the curve, at the transition's own duration, resting at the end before it runs again.
 * It plays until paused, and starts paused for anyone who asks for reduced motion. The animation goes when it unmounts.
 */
function EasingPreview({ css, duration, label }: { css: string; duration: number; label: string }) {
  const runner = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(() => !reducedMotion());
  const run = useRef<Animation | null>(null);

  useEffect(() => {
    const el = runner.current;
    // A browser without the Web Animations API (a test's) shows the dot at rest.
    if (!el || typeof el.animate !== 'function') return;
    const total = duration + PREVIEW_REST;
    const animation = el.animate(
      [
        { transform: 'translateX(0%)', offset: 0, easing: css },
        { transform: 'translateX(100%)', offset: duration / total },
        { transform: 'translateX(100%)', offset: 1 }
      ],
      { duration: total, iterations: Infinity }
    );
    run.current = animation;
    return () => {
      animation.cancel();
      if (run.current === animation) run.current = null;
    };
  }, [css, duration]);
  useEffect(() => {
    if (playing) run.current?.play();
    else run.current?.pause();
  }, [playing, css, duration]);

  return (
    <div className="easing-preview">
      <button
        type="button"
        className="icon-btn sm"
        aria-pressed={playing}
        aria-label={playing ? `Pause the ${label} preview` : `Play the ${label} preview`}
        data-testid="easing-play"
        onClick={() => setPlaying(!playing)}
      >
        {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      </button>
      <span className="easing-track" aria-hidden="true">
        <span ref={runner} className="easing-runner" data-playing={playing ? 'true' : 'false'}>
          <span className="easing-dot" />
        </span>
      </span>
      <span className="easing-duration muted">{`${duration} ms`}</span>
    </div>
  );
}

type Handle = 'p1' | 'p2';

/** How far each spring slider moves an arrow key's step (Page keys move it further, as a range does). */
const SPRING_STEP = { zeta: 0.01, omega: 0.1 } as const;
/** The keys that move a range: letting one go ends a change made from the keyboard. */
const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

/**
 * A spring's Damping and Frequency: moving either redraws the graph and the preview at once, and the spring is saved
 * once let go (a pointer released anywhere, a moving key let go, or focus leaving). A spring that would not settle is
 * drawn but not saved, its problem said, until either is moved to one that does. Escape, a cancelled pointer or leaving
 * the window mid-drag calls the change off, and the slider stays still until it is taken hold of again.
 */
function SpringFields({
  label,
  spring,
  drafting,
  resetKey,
  cancelHandle,
  problem,
  problemId,
  onDraft,
  onRelease,
  onCancel
}: {
  label: string;
  spring: Spring;
  /** Changes when the value shown changes from elsewhere: a change under way is called off with the draft it made. */
  resetKey: string;
  /** Set to this slider pair's cancel, for an Escape the popover takes while a slider is held. */
  cancelHandle: React.MutableRefObject<(() => void) | null>;
  /** Whether a change to the spring is shown and not yet saved. */
  drafting: boolean;
  problem: string | null;
  problemId: string;
  /** False when the change cannot start yet (a save still on its way). */
  onDraft: (next: Spring) => boolean;
  onRelease: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const release = useRef(onRelease);
  release.current = onRelease;
  const cancelled = useRef(onCancel);
  cancelled.current = onCancel;
  // The pointer holding a slider: its release, wherever it lands, ends the drag.
  const held = useRef<(() => void) | null>(null);
  // A change called off: further moves of the same drag or key are ignored until a new one starts.
  const off = useRef(false);
  useEffect(() => () => held.current?.(), []);
  const cancel = () => {
    held.current?.();
    off.current = true;
    cancelled.current();
  };
  cancelHandle.current = cancel;
  useEffect(() => () => void (cancelHandle.current = null), [cancelHandle]);
  // A value saved from elsewhere mid-change: the rest of that drag or held key moves nothing, so it never saves over it.
  const firstKey = useRef(resetKey);
  useEffect(() => {
    if (firstKey.current === resetKey) return;
    firstKey.current = resetKey;
    off.current = true;
  }, [resetKey]);
  const hold = (down: React.PointerEvent) => {
    held.current?.();
    off.current = false;
    const up = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (e.type === 'pointercancel') return cancel();
      go();
      if (!off.current) release.current();
    };
    const lost = () => cancel();
    const go = () => {
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', lost);
      held.current = null;
    };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', lost);
    held.current = go;
  };
  const field = (key: 'zeta' | 'omega', name: string) => {
    const { min, max } = SPRING_LIMITS[key];
    const value = spring[key];
    return (
      <div className="easing-spring-field">
        <label className="style-piece-name" htmlFor={`${id}-${key}`}>
          {name}
        </label>
        <input
          id={`${id}-${key}`}
          type="range"
          className="style-transition-range"
          min={min}
          max={max}
          step={SPRING_STEP[key]}
          value={Math.min(max, Math.max(min, value))}
          aria-label={`${label} spring ${name.toLowerCase()}`}
          aria-valuetext={String(value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          data-testid={`easing-spring-${key}`}
          onChange={(e) => {
            if (off.current) return;
            if (!onDraft({ ...spring, [key]: easingNumber(Number(e.target.value)) })) off.current = true;
          }}
          onPointerDown={hold}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              // Escape calls the change off, and goes no further (not closing the popover around it).
              if (!held.current && !drafting) return;
              e.preventDefault();
              e.stopPropagation();
              return cancel();
            }
            if (RANGE_KEYS.has(e.key) && !e.repeat && !held.current) off.current = false;
          }}
          // Only a moving key let go ends a change from the keyboard: a modifier let go first does not.
          onKeyUp={(e) => held.current || !RANGE_KEYS.has(e.key) || off.current || release.current()}
          onBlur={() => held.current || release.current()}
        />
        <span className="easing-spring-value muted" aria-hidden="true">
          {value}
        </span>
      </div>
    );
  };
  return (
    <div className="easing-spring" role="group" aria-label={`${label} spring`}>
      {field('zeta', 'Damping')}
      {field('omega', 'Frequency')}
    </div>
  );
}

/**
 * The Easing style (#4524): a row naming the easing with a drawing of its curve, which opens a popover of preset curves
 * by family beside a graph of the curve with its two control points to drag (or move with the arrow keys), a dot run
 * with the curve to show its motion, and the CSS itself. A drag saves once, as it is let go; Escape calls it off.
 */
export function EasingControl({
  label,
  value,
  under,
  underText,
  duration,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  underText: string;
  /** The transition's duration in effect here, which the preview runs at. */
  duration: StyleValue | undefined;
  describedBy?: string;
  /** May return the change's promise, settling to null when the project refused it. */
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  // Saves on their way: while any is, the newest is shown, and a drag waits. Once the last is answered, the newest is
  // still shown until the snapshot that holds it comes (or at once, when one came in after it was sent, or it was
  // refused); from then on the project's own value shows, whatever it now is.
  const savedKey = JSON.stringify(value ?? null);
  const revision = useStore((st) => st.snapshot?.revision ?? 0);
  const latestRevision = useRef(revision);
  latestRevision.current = revision;
  const inFlight = useRef(0);
  const [pending, setPending] = useState<string | null>(null);
  const sending = () => inFlight.current > 0;
  useEffect(() => {
    if (!inFlight.current) setPending(null);
  }, [revision, savedKey]);
  const own = pending !== null ? pending || undefined : value;
  const set = own !== undefined;
  const ownCss = set ? canonicalEasing(own) : null;
  const shown = set ? own : under;
  const points = easingCurve(shown) ?? (set || under === undefined ? null : easingCurve('ease'));
  const name = !set && under === undefined ? 'Default' : shown === undefined ? '' : describeEasing(shown);

  // Whether the newest save on its way is CSS typed in the field (a typed save may yet be kept apart as a conflict).
  const typedLast = useRef(false);
  const commit = (next: string | null, expectedRevision?: number, typed = false) => {
    // A row the Inspector has stood aside from (another person editing the element) saves nothing.
    if (toggle.current?.closest('[inert]')) return;
    // A value stored outside the grammar (a hand-edited time past 1) is compared as written, so saving its repair saves.
    // The value shown is the newest this control knows of, so one the same is not saved again (which would move the
    // project's revision for nothing). A choice matching typed CSS still on its way is saved all the same: that typed save
    // may not land as sent.
    const current = own === undefined ? null : typeof own === 'string' ? (easingError(own) ? own : canonicalEasing(own)) : undefined;
    if (next === current && !(typedLast.current && sending())) return;
    typedLast.current = typed;
    inFlight.current++;
    setPending(next ?? '');
    const sentAt = latestRevision.current;
    const settle = (saved: boolean) => {
      inFlight.current--;
      if (!inFlight.current && (!saved || latestRevision.current !== sentAt)) setPending(null);
    };
    void Promise.resolve(onSet(next, expectedRevision)).then(
      (r) => settle(r !== null && r !== false),
      () => settle(false)
    );
  };

  return (
    <div className={`style-easing${set ? ' is-set' : ' is-inherited'}`}>
      <button
        ref={toggle}
        type="button"
        className="style-easing-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-pop` : undefined}
        aria-label={`${label}: ${name}${set ? '' : underText ? ` (${underText})` : ''}`}
        aria-describedby={describedBy}
        data-testid="style-easing-toggle"
        onClick={() => setOpen(!open)}
      >
        <EasingGlyph points={points ?? easingCurve('ease')} samples={easingSamples(shown)} size={16} />
        <span className="style-easing-name">{name || (set ? String(own) : '')}</span>
        <ChevronDown className="style-easing-chevron" aria-hidden="true" />
      </button>
      {open && (
        <EasingPopover
          id={`${id}-pop`}
          label={label}
          own={own}
          ownCss={ownCss}
          under={under}
          duration={durationOf(duration)}
          anchor={toggle}
          savedKey={savedKey}
          sending={sending}
          commit={commit}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) toggle.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function EasingPopover({
  id,
  label,
  own,
  ownCss,
  under,
  duration,
  anchor,
  savedKey,
  sending,
  commit: save,
  onClose
}: {
  id: string;
  label: string;
  own: StyleValue | undefined;
  ownCss: string | null;
  under: StyleValue | undefined;
  duration: number;
  anchor: React.RefObject<HTMLButtonElement | null>;
  savedKey: string;
  /** Whether a save of this control's is still on its way: a drag starts only from the project as saved. */
  sending: () => boolean;
  commit: (next: string | null, expectedRevision?: number, typed?: boolean) => void;
  onClose: (refocus: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pad = useRef<HTMLDivElement>(null);
  const field = useRef<DraftHandle | null>(null);
  // A spring being tuned, not yet saved: drawn and previewed as it is, saved once its slider is let go.
  const [springDraft, setSpringDraft] = useState<Spring | null>(null);
  const springDraftRef = useRef(springDraft);
  springDraftRef.current = springDraft;
  // A curve chosen here (a preset, a nudge, a drag) is newer than any CSS typed and not yet saved: that text is settled
  // first, so a save of it waiting behind another is never sent after this choice and kept as a conflict with it.
  const commit = (next: string | null, expectedRevision?: number) => {
    field.current?.discard();
    springDraftRef.current = null;
    setSpringDraft(null);
    save(next, expectedRevision);
  };
  const close = useRef(onClose);
  close.current = onClose;
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const revision = useStore((s) => s.snapshot?.revision ?? 0);

  const set = own !== undefined;
  const saved = easingCurve(set ? own : under) ?? (set ? null : easingCurve('ease'));
  const [draft, setDraft] = useState<Bezier | null>(null);
  const points = draft ?? saved;
  const savedSpring = easingSpring(set ? own : under);
  const tuning = springDraft ?? savedSpring;
  const springProblem = springDraft ? springError(springDraft) : null;
  // A value saved or shown through anew (an undo, another window, a preset) calls off a spring being tuned.
  const underKey = JSON.stringify(under ?? null);
  const springCancel = useRef<(() => void) | null>(null);
  useEffect(() => setSpringDraft(null), [savedKey, underKey]);
  // A spring is drawn through its samples, with no control points to drag.
  const spring = draft ? null : springDraft ? sampleSpring(springDraft) : easingSamples(set ? own : under);
  // The revision a spring being tuned started from: its save is made only to the project as it was then.
  const springBase = useRef<number | undefined>(undefined);
  /** A spring moved: the change starts only from the project as saved, never while a save of this control's is on its way. */
  const draftSpring = (next: Spring) => {
    if (!springDraftRef.current) {
      if (sending()) return false;
      springBase.current = revision;
    }
    springDraftRef.current = next;
    setSpringDraft(next);
    return true;
  };
  /** A spring let go is saved when it settles and differs from the one saved; one that would not settle waits. */
  const releaseSpring = () => {
    const next = springDraftRef.current;
    if (!next || springError(next)) return;
    springDraftRef.current = null;
    setSpringDraft(null);
    if (savedSpring && springText(next) === springText(savedSpring)) return;
    commit(springText(next), springBase.current);
  };
  const cancelSpring = () => {
    springDraftRef.current = null;
    setSpringDraft(null);
  };
  // The range the graph is drawn in, held still while a point is dragged so the point stays under the pointer.
  const [held, setHeld] = useState<{ low: number; high: number } | null>(null);
  const [active, setActive] = useState<Handle | null>(null);
  const range = held ?? (spring ? samplesRange(spring, 0.15) : easingRange(points ?? [0.25, 0.1, 0.25, 1], 0.15));
  const titleId = `${id}-title`;
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;

  // Global shortcuts stand aside while it is open, as for a menu.
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);

  // Under the row, flipped above when the window has no room below, kept 8px inside it.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const from = anchor.current;
      if (!el) return;
      // Gone, or stood aside from (another person editing the element makes the Inspector inert): it closes with it.
      if (!from?.isConnected || from.closest('[inert]')) return close.current(false);
      const a = from.getBoundingClientRect();
      const h = el.offsetHeight;
      const w = el.offsetWidth;
      const below = a.bottom + 6;
      const top = below + h <= innerHeight - 8 ? below : Math.max(8, a.top - 6 - h);
      const left = Math.max(8, Math.min(a.right - w, innerWidth - 8 - w));
      setAt((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  });

  // The drag under way: which pointer and point, the graph's box and range, and the saved value and revision at its start.
  const gesture = useRef<{
    pointer: number;
    handle: Handle;
    rect: DOMRect;
    range: { low: number; high: number };
    /** From the pointer to the handle's center where it took hold. */
    offset: { x: number; y: number };
    from: Bezier;
    savedKey: string;
    revision: number;
    moved: boolean;
    el: HTMLElement;
  } | null>(null);
  const unlisten = useRef<(() => void) | null>(null);
  const latestKey = useRef(savedKey);
  latestKey.current = savedKey;

  const finish = () => {
    gesture.current = null;
    unlisten.current?.();
    unlisten.current = null;
    setDraft(null);
    setHeld(null);
    setActive(null);
  };
  /** Stop the drag without saving it. */
  const cancel = () => {
    const g = gesture.current;
    if (!g) return;
    finish();
    if (g.el.hasPointerCapture(g.pointer)) g.el.releasePointerCapture(g.pointer);
  };
  useEffect(() => cancel, []);
  // A value saved under a drag (an undo, another window) calls it off.
  useEffect(() => {
    if (gesture.current && gesture.current.savedKey !== savedKey) cancel();
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The CSS field being typed in commits, as leaving any field does; text it refuses is not saved, and goes with the popover. */
  const commitField = () => {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement && box.current?.contains(el)) flushSync(() => el.blur());
  };
  /** Leaving it (a press outside, or in the page preview) commits what was typed and closes it. */
  const leave = () => {
    commitField();
    close.current(false);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  // Leaving it closes it, as Escape does when no drag is under way.
  useEffect(() => {
    const leave = () => leaveRef.current();
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor.current?.contains(t)) return;
      leave();
    };
    const escape = (e: KeyboardEvent) => {
      // A held key repeating after it called a drag off never closes the popover too.
      if (e.key !== 'Escape' || e.repeat || gesture.current) return;
      // A spring being tuned goes back to the one saved first.
      if (springDraftRef.current) {
        e.preventDefault();
        if (springCancel.current) return springCancel.current();
        springDraftRef.current = null;
        return setSpringDraft(null);
      }
      // A field refusing what was typed takes its own Escape, putting the saved text back; with focus gone from it, the
      // first Escape goes back to it.
      if (e.target instanceof HTMLInputElement && e.target.getAttribute('aria-invalid') === 'true') return;
      e.preventDefault();
      const refused = box.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (refused) return void refused.focus({ preventScroll: true });
      close.current(true);
    };
    const frame = () =>
      setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) leave();
      }, 0);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', frame);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focus moves in once it is placed: to the preset chosen, else the first.
  const placed = !!at;
  useEffect(() => {
    if (!placed) return;
    const el = box.current;
    (el?.querySelector<HTMLElement>('.easing-preset[aria-pressed="true"]') ?? el?.querySelector<HTMLElement>('.easing-preset'))?.focus({
      preventScroll: true
    });
  }, [placed]);

  /**
   * Where a pointer is on the graph, as a control point in hundredths: its time kept inside 0 to 1, its progress inside
   * the range drawn. The pointer is taken where it took hold of the handle, so taking hold never makes it jump.
   */
  const pointAt = (
    g: { rect: DOMRect; range: { low: number; high: number }; offset: { x: number; y: number } },
    e: { clientX: number; clientY: number }
  ) => {
    const x = Math.round(((e.clientX + g.offset.x - g.rect.left) / g.rect.width) * 100) / 100;
    const span = g.range.high - g.range.low;
    const y = Math.round((g.range.high - ((e.clientY + g.offset.y - g.rect.top) / g.rect.height) * span) * 100) / 100;
    const low = Math.max(-EASING_Y_LIMIT, Math.ceil(g.range.low * 100 - 1e-9) / 100);
    const high = Math.min(EASING_Y_LIMIT, Math.floor(g.range.high * 100 + 1e-9) / 100);
    return { x: easingNumber(Math.min(1, Math.max(0, x))), y: easingNumber(Math.min(high, Math.max(low, y))) };
  };
  const moved = (from: Bezier, handle: Handle, p: { x: number; y: number }): Bezier =>
    handle === 'p1' ? [p.x, p.y, from[2], from[3]] : [from[0], from[1], p.x, p.y];

  const onHandleDown = (handle: Handle) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || gesture.current || !points || !pad.current) return;
    e.preventDefault();
    const el = e.currentTarget;
    // Focus first: leaving the CSS field saves what was typed there. Then not while a save is on its way, so the drag's
    // own save is made to the project as saved and can be refused if another change lands first.
    el.focus();
    if (sending()) return;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    gesture.current = {
      pointer: e.pointerId,
      handle,
      // The graph inside its border, where the handles are placed.
      rect: new DOMRect(
        pad.current.getBoundingClientRect().left + pad.current.clientLeft,
        pad.current.getBoundingClientRect().top + pad.current.clientTop,
        pad.current.clientWidth,
        pad.current.clientHeight
      ),
      range,
      offset: { x: r.left + r.width / 2 - e.clientX, y: r.top + r.height / 2 - e.clientY },
      from: points,
      savedKey,
      revision,
      moved: false,
      el
    };
    setHeld(range);
    setActive(handle);
    // Keys typed into the page preview never reach this window, and a window left mid-drag never sends the release.
    if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
    const key = (k: KeyboardEvent) => {
      if (k.key !== 'Escape') return;
      k.preventDefault();
      k.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    unlisten.current = () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
    };
  };
  const onHandleMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    g.from = moved(g.from, g.handle, pointAt(g, e));
    g.moved = true;
    setDraft(g.from);
  };
  const onHandleUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    // Cleared first, so the capture's release that follows finds no drag to cancel.
    finish();
    if (!g.moved || g.savedKey !== latestKey.current) return;
    // Made only to the project as it was when the drag began.
    commit(bezierCss(moved(g.from, g.handle, pointAt(g, e))), g.revision);
  };
  const onHandleLost = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (gesture.current?.pointer === e.pointerId) cancel();
  };
  const onHandleKey = (handle: Handle) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!points || gesture.current) return;
    const step = e.shiftKey ? 0.1 : 0.01;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (!move) return;
    e.preventDefault();
    const [x, y] = handle === 'p1' ? [points[0], points[1]] : [points[2], points[3]];
    const nx = easingNumber(Math.min(1, Math.max(0, x + move[0])));
    const ny = easingNumber(Math.min(EASING_Y_LIMIT, Math.max(-EASING_Y_LIMIT, y + move[1])));
    // At an edge already: nothing to move.
    if (nx === easingNumber(x) && ny === easingNumber(y)) return;
    commit(bezierCss(moved(points, handle, { x: nx, y: ny })));
  };

  const W = 100;
  const H = 100;
  const sx = (v: number) => v * W;
  const sy = (v: number) => H - ((v - range.low) / (range.high - range.low)) * H;
  const css = springDraft ? springText(springDraft) : spring ? String(set ? own : under) : points ? bezierCss(points) : null;
  const previewCss = draft
    ? bezierCss(draft)
    : spring && springDraft
      ? `linear(${spring.join(', ')})`
      : (easingCss(set ? own : under) ?? 'ease');
  const springProblemId = `${id}-spring-problem`;
  const pct = (v: number, axis: 'x' | 'y') => `${axis === 'x' ? sx(v) : sy(v)}%`;

  return createPortal(
    <div
      ref={box}
      id={id}
      className="style-easing-pop"
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="style-easing-pop"
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
      onKeyDown={(e) => {
        if (e.key !== 'Tab') return;
        // Tabbing past either end leaves the popover for its row, so the place in the panel is kept.
        const stops = [...(box.current?.querySelectorAll<HTMLElement>('input, button') ?? [])].filter(
          (n) => n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled
        );
        const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
        if (edge && document.activeElement !== edge) return;
        e.preventDefault();
        commitField();
        close.current(true);
      }}
    >
      <div className="style-easing-pop-head" id={titleId}>
        {label}
      </div>
      <div className="style-easing-body">
        <div className="easing-presets" role="group" aria-label={`${label} presets`}>
          {EASING_PRESET_GROUPS.map((group) => (
            <div key={group.id} className="easing-family" role="group" aria-label={group.label}>
              <span className="easing-family-name">{group.label}</span>
              <div className="easing-family-presets">
                {group.id === 'default' && (
                  <Tooltip label={under === undefined ? 'Default (ease)' : 'Default (what shows through)'}>
                    <button type="button" className="easing-preset" aria-pressed={!set} aria-label="Default" onClick={() => commit(null)}>
                      <EasingGlyph points={easingCurve(under) ?? easingCurve('ease')} samples={easingSamples(under)} />
                    </button>
                  </Tooltip>
                )}
                {group.presets.map((p) => (
                  <Tooltip key={p.value} label={p.label}>
                    <button
                      type="button"
                      className="easing-preset"
                      aria-pressed={ownCss === p.value}
                      aria-label={p.label}
                      onClick={() => commit(p.value)}
                    >
                      <EasingGlyph points={easingCurve(p.value)} samples={easingSamples(p.value)} />
                    </button>
                  </Tooltip>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="easing-editor">
          <div ref={pad} className="easing-graph" role="group" aria-label={`${label} curve`} aria-describedby={hintId}>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
              <line className="easing-rule" x1={0} x2={W} y1={sy(0)} y2={sy(0)} />
              <line className="easing-rule" x1={0} x2={W} y1={sy(1)} y2={sy(1)} />
              <line className="easing-diagonal" x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} />
              {spring && <path className="easing-curve" d={samplesPath(spring, W, H, range)} />}
              {points && !spring && (
                <>
                  <line className="easing-arm" x1={sx(0)} y1={sy(0)} x2={sx(points[0])} y2={sy(points[1])} />
                  <line className="easing-arm" x1={sx(1)} y1={sy(1)} x2={sx(points[2])} y2={sy(points[3])} />
                  <path className="easing-curve" d={curvePath(points, W, H, range)} />
                </>
              )}
            </svg>
            {points &&
              !spring &&
              (['p1', 'p2'] as const).map((h) => {
                const [x, y] = h === 'p1' ? [points[0], points[1]] : [points[2], points[3]];
                return (
                  <button
                    key={h}
                    type="button"
                    data-handle={h}
                    className={`easing-handle${active === h ? ' is-active' : ''}`}
                    style={{ left: pct(x, 'x'), top: pct(y, 'y') }}
                    aria-label={`${h === 'p1' ? 'First' : 'Second'} control point, time ${easingNumber(x)}, progress ${easingNumber(y)}`}
                    aria-describedby={hintId}
                    onPointerDown={onHandleDown(h)}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={onHandleLost}
                    onLostPointerCapture={onHandleLost}
                    onKeyDown={onHandleKey(h)}
                  />
                );
              })}
            <span className="easing-axis is-time" aria-hidden="true">
              Time
            </span>
            <span className="easing-axis is-progress" aria-hidden="true">
              Progress
            </span>
          </div>
          <p className="easing-hint muted" id={hintId}>
            {set && !points
              ? 'The easing saved here can’t be drawn. Choose a preset, or correct its CSS below.'
              : spring
                ? 'Tune the spring with Damping and Frequency, or choose a curve preset to drag control points.'
                : 'Drag a point, or move it with the arrow keys (Shift for bigger steps). Escape cancels a drag.'}
          </p>
          {tuning && !draft && (
            <SpringFields
              label={label}
              spring={tuning}
              drafting={!!springDraft}
              resetKey={`${savedKey} ${underKey}`}
              cancelHandle={springCancel}
              problem={springProblem}
              problemId={springProblemId}
              onDraft={draftSpring}
              onRelease={releaseSpring}
              onCancel={cancelSpring}
            />
          )}
          {/* Always there, so the problem is announced as it is filled in. */}
          <div className={springProblem ? 'field-error style-custom-error' : 'sr-only'} id={springProblemId} role="status">
            {springProblem && (
              <>
                {springProblem} <span className="field-saved">Not saved.</span>
              </>
            )}
          </div>
          <EasingPreview css={previewCss} duration={duration} label={label} />
        </div>
      </div>
      <DraftInput
        className={`input sm style-input${set ? ' is-set' : ' is-inherited'}`}
        value={typeof own === 'string' ? own : ''}
        placeholder={css ?? 'ease'}
        ariaLabel={`${label} CSS value`}
        check={(t) => {
          const error = t.trim() ? easingError(canonicalEasing(t) ?? t) : null;
          return error ? { message: error } : null;
        }}
        onProblem={(p) => setProblem(p?.message ?? null)}
        handle={field}
        onCommit={(t) => {
          // CSS typed and accepted is the newest choice: a spring being tuned gives way to it.
          springDraftRef.current = null;
          setSpringDraft(null);
          if (!t.trim()) return void save(null, undefined, true);
          const next = canonicalEasing(t);
          if (next === null) return false;
          save(next, undefined, true);
        }}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? problemId : undefined}
      />
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </div>,
    document.body
  );
}
