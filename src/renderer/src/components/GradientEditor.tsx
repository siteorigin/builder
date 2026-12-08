import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref
} from 'react';
import { Link2, Trash2 } from 'lucide-react';
import { colorFromPicker, hsvToRgb, rgbToHsv, toHex6, type Hsva, type Rgba } from '@shared/color';
import {
  GRADIENT_KINDS,
  MIN_STOPS,
  RADIAL_SIZES,
  between,
  dialAngle,
  gradientCss,
  mixSpace,
  mixStops,
  parseGradient,
  round2,
  sortedStops,
  wrapAngle,
  type Gradient,
  type GradientKind,
  type GradientStop,
  type RadialSize
} from '@shared/gradient';
import { normalizeColorText } from '@shared/color-names';
import { isStrictColor } from '@shared/styles';
import { resolveCssColor } from '../lib/color';
import { Area, Presets, Track, type ColorPreset } from './ColorPick';
import { DraftInput, Segmented } from './ui';
import { Tooltip } from './Tooltip';

/** What the picker asks of the gradient editor as it closes: a change being made from the keyboard is saved. */
export interface GradientHandle {
  flush(): void;
}

/** The stop bar's handles sit this far in from each end, so a stop at 0% or 100% is all on the bar. */
const INSET = 7;
/** Where the turn starts when nothing is placed: mid grey, as the colour picker opens. */
const GREY: Hsva = { h: 0, s: 0, v: 0.5, a: 1 };
/** The centres a radial or conic gradient offers, across then down. */
const CENTRES = [
  ['Top left', 0, 0],
  ['Top', 50, 0],
  ['Top right', 100, 0],
  ['Left', 0, 50],
  ['Center', 50, 50],
  ['Right', 100, 50],
  ['Bottom left', 0, 100],
  ['Bottom', 50, 100],
  ['Bottom right', 100, 100]
] as const;

const clampPct = (n: number) => Math.min(100, Math.max(0, n));
const NUMBER_RE = /^\s*-?(\d+(\.\d+)?|\.\d+)\s*$/;

/** A colour as CSS: hex while opaque, rgb() with its opacity otherwise. */
function colorText(c: Rgba): string {
  if (c.a >= 1) return toHex6(c);
  return `rgb(${Math.round(c.r)} ${Math.round(c.g)} ${Math.round(c.b)} / ${Math.round(c.a * 1000) / 1000})`;
}

/** One stop of a gradient changed: a stop moved, or given another colour. */
const withStop = (g: Gradient, i: number, change: Partial<GradientStop>): Gradient => ({
  ...g,
  stops: g.stops.map((s, n) => (n === i ? { ...s, ...change } : s))
});

/**
 * Gradient mode of the colour picker (#4520): its kind and whether it repeats, a sample of it, its direction (linear and
 * conic) or shape, size and centre (radial; a conic gradient's centre too), and its stops on a bar. A press on the bar
 * adds a stop there, in the colour the gradient has there; a stop is dragged along the bar, nudged with the arrow keys,
 * and removed with Delete, down to two. The chosen stop's colour is edited with the picker's own controls, or follows a
 * site colour (its variable, so it changes when the site colour does), and its place is typed in percent.
 *
 * Nothing is saved while a stop, the angle or a colour is dragged: the sample and the swatch show each step, and letting
 * go saves once (one Undo step). Escape, the window losing focus or the value changing under the drag calls it off.
 * Steps taken from the keyboard are saved as the key is let go. A gradient the editor can't show exactly is left as
 * it is, for its CSS to be edited in the field below.
 */
export function GradientEditor({
  handle,
  value,
  label,
  paint,
  presets,
  problemOf,
  commit,
  live,
  onStart
}: {
  handle: Ref<GradientHandle>;
  /** The gradient as saved (or last picked), as written: site colours as their variables. */
  value: string;
  label: string;
  /** CSS with each site colour it names written out, for painting it in the editor; undefined for one it can't paint. */
  paint: (css: string) => string | undefined;
  presets?: ColorPreset[];
  /** Why the whole value can't be saved, or null when it can. */
  problemOf: (css: string) => { message: string } | null;
  /** Save a gradient: one save, one Undo step. */
  commit: (css: string) => void;
  /** Each step of a drag, as it is shown, and null when the drag is called off. */
  live: (css: string | null) => void;
  /** Make a gradient from the colour there is, for a value that is not one (an Undo back to a colour). */
  onStart: () => void;
}) {
  const read = useMemo(() => parseGradient(value), [value]);
  const [draft, setDraft] = useState<Gradient | null>(null);
  const g = draft ?? read;
  const [sel, setSel] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const bar = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const draftRef = useRef<Gradient | null>(null);
  const frame = useRef(0);
  /** The change being made, from a drag or held keys: its kind, the value it began from, and how to let go of it. */
  const gesture = useRef<{ kind: 'pointer' | 'key'; base: string; end: () => void } | null>(null);
  /** A drag's pointer listeners, released when it ends or the editor goes. */
  const untrack = useRef<(() => void) | null>(null);
  /**
   * A drag called off (Escape, the window left, the value changed) while the pointer is still down: the colour controls
   * keep following it until it is let go, and nothing they send counts until the next press.
   */
  const dead = useRef(false);
  const latest = useRef({ value, commit, live, problemOf, sel });
  latest.current = { value, commit, live, problemOf, sel };
  const stops = g?.stops ?? [];
  const chosen = Math.min(sel, Math.max(0, stops.length - 1));

  const paintOf = (css: string) => paint(css) ?? css;

  /** Let go of the change: its listeners, its pointer and its frame. What it shows is the caller's to keep or drop. */
  const stop = () => {
    const was = gesture.current;
    gesture.current = null;
    was?.end();
    untrack.current?.();
    untrack.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  };
  /** Call the change off: nothing is saved, and the sample and swatch show the saved gradient again. */
  const cancel = () => {
    const had = !!gesture.current || !!draftRef.current;
    if (gesture.current?.kind === 'pointer') dead.current = true;
    stop();
    draftRef.current = null;
    setDraft(null);
    if (had) latest.current.live(null);
  };
  /** Save a gradient now, unless the field would refuse it; the chosen stop stays chosen wherever it sorts to. */
  const save = (next: Gradient) => {
    stop();
    draftRef.current = null;
    setDraft(null);
    latest.current.live(null);
    const css = gradientCss(next);
    const refused = latest.current.problemOf(css);
    setProblem(refused ? refused.message : null);
    if (refused) return;
    const at = sortedStops(next.stops).indexOf(next.stops[latest.current.sel]);
    if (at >= 0) {
      setSel(at);
      latest.current.sel = at;
    }
    // A stop dragged past another sorts to a new place: focus follows it there, so the keys move the same stop.
    if (at >= 0 && bar.current?.contains(document.activeElement)) focusStop();
    if (css !== latest.current.value) latest.current.commit(css);
  };
  /** The drag or held key is let go: what it shows is saved, once. */
  const finish = () => {
    const d = draftRef.current;
    if (!d) return void stop();
    save(d);
  };
  /** Begin a change: from here, Escape or the window losing focus calls a drag off, and the value changing calls either off. */
  const begin = (kind: 'pointer' | 'key') => {
    if (gesture.current) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || gesture.current?.kind !== 'pointer') return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    // A window left mid-drag never sends the release (a click in the page preview).
    const blur = () => gesture.current?.kind === 'pointer' && cancel();
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    gesture.current = {
      kind,
      base: latest.current.value,
      end: () => {
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('blur', blur);
      }
    };
  };
  /**
   * Show a step of a change at once, and on the swatch at most once a frame; the first step begins it. False for a step
   * that doesn't count (a drag called off still moving).
   */
  const edit = (next: Gradient, kind: 'pointer' | 'key'): boolean => {
    if (kind === 'pointer' && dead.current) return false;
    begin(kind);
    // A drag taken up while a key is held is a drag from here: it ends as the pointer is let go, not the key.
    if (kind === 'pointer') gesture.current!.kind = 'pointer';
    draftRef.current = next;
    setDraft(next);
    setProblem(null);
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (gesture.current && draftRef.current) latest.current.live(gradientCss(draftRef.current));
      });
    return true;
  };
  /** Follow a pointer from a press until it is let go (saved) or lost (called off). */
  const track = (el: HTMLElement, pointer: number, move: (e: PointerEvent) => void) => {
    untrack.current?.();
    el.setPointerCapture(pointer);
    const onMove = (e: PointerEvent) => e.pointerId === pointer && move(e);
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      finish();
    };
    const onLost = (e: PointerEvent) => {
      if (e.pointerId !== pointer || !untrack.current) return;
      cancel();
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onLost);
    el.addEventListener('lostpointercapture', onLost);
    untrack.current = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onLost);
      el.removeEventListener('lostpointercapture', onLost);
      if (el.hasPointerCapture(pointer)) el.releasePointerCapture(pointer);
    };
  };

  // The value changing under a change being made (an Undo, the AI, another window) calls it off: it began from what is no longer there.
  useEffect(() => {
    if (gesture.current && gesture.current.base !== value) cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  useEffect(() => cancel, []); // eslint-disable-line react-hooks/exhaustive-deps
  useImperativeHandle(handle, () => ({
    // Closing the picker saves a change made from the keyboard, as leaving any field does; a drag is called off.
    flush: () => (gesture.current?.kind === 'key' ? finish() : cancel())
  }));

  /** Where along the stop bar a pointer is, in whole percent. */
  const barAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return clampPct(Math.round(((clientX - r.left - INSET) / Math.max(1, r.width - INSET * 2)) * 100));
  };
  /**
   * The colour the gradient paints at a place: its neighbours mixed as a browser mixes them (in the gradient's space,
   * each weighed by its opacity, so white fading to transparent stays white), or the nearest one's colour as written.
   */
  const colorAt = (gr: Gradient, at: number) => {
    const { before, after, t } = between(gr.stops, at);
    const a = resolveCssColor(paintOf(before.color));
    const b = resolveCssColor(paintOf(after.color));
    if (t <= 0 || !a || !b) return t < 0.5 || !b ? before.color : after.color;
    if (t >= 1) return after.color;
    return colorText(
      mixStops(
        a,
        b,
        t,
        mixSpace(
          gr,
          gr.stops.map((s) => paintOf(s.color))
        )
      )
    );
  };
  /** Focus the chosen stop once the bar has drawn: whichever it is then, after a sort or a stop taken away. */
  const focusStop = () =>
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>('.gradient-stop.chosen')?.focus({ preventScroll: true }));

  if (!g)
    return (
      <div className="gradient-editor">
        {/* A gradient written with what the editor doesn't show (several layers, places in pixels, colour hints) is left as it is. */}
        {value.trim() && /gradient\(/i.test(value) ? (
          <>
            <div className="gradient-sample" style={{ background: `${paintOf(value)}, var(--checker) 0 0 / 8px 8px` }} aria-hidden="true" />
            <p className="color-pop-note">
              <span>
                The gradient editor can’t show this gradient: it has several layers, places in pixels or other units, color hints, or stops
                past its ends. Edit its CSS below.
              </span>
            </p>
          </>
        ) : (
          <>
            <p className="color-pop-note">
              <span>This is a single color, not a gradient.</span>
            </p>
            <div className="color-pop-actions">
              <button type="button" className="btn btn-sm" data-autofocus onClick={onStart}>
                Make a gradient
              </button>
            </div>
          </>
        )}
      </div>
    );

  const css = gradientCss(g);
  const stop0 = stops[chosen];
  const linked = presets?.find((p) => p.ref && p.ref === stop0?.color.trim());
  const angle = g.kind === 'conic' ? g.from : g.angle;
  const withAngle = (deg: number): Gradient => (g.kind === 'conic' ? { ...g, from: deg } : { ...g, angle: deg, corner: null });
  const barPaint = `linear-gradient(to right, ${sortedStops(stops)
    .map((s) => `${paintOf(s.color)} ${round2(s.at)}%`)
    .join(', ')})`;

  const onBarDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || gesture.current || (e.target as HTMLElement).closest('[data-stop]')) return;
    e.preventDefault();
    const at = barAt(e.clientX);
    const added: Gradient = { ...g, stops: [...g.stops, { color: colorAt(g, at), at }] };
    const i = added.stops.length - 1;
    setSel(i);
    latest.current.sel = i;
    // Added and placed in one go: where it is let go is saved, as one step.
    edit(added, 'pointer');
    track(e.currentTarget, e.pointerId, (ev) => edit(withStop(added, i, { at: barAt(ev.clientX) }), 'pointer'));
    focusStop();
  };
  const onStopDown = (i: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.focus({ preventScroll: true });
    setSel(i);
    latest.current.sel = i;
    if (gesture.current) return;
    const from = g;
    const start = from.stops[i].at;
    const x = e.clientX;
    const r = bar.current!.getBoundingClientRect();
    // Begun at the press, so a change landing while the stop is held still calls the drag off.
    begin('pointer');
    track(e.currentTarget, e.pointerId, (ev) => {
      const at = clampPct(Math.round(start + ((ev.clientX - x) / Math.max(1, r.width - INSET * 2)) * 100));
      if (at !== from.stops[i].at || draftRef.current) edit(withStop(from, i, { at }), 'pointer');
    });
  };
  const removeStop = (i: number) => {
    if (stops.length <= MIN_STOPS) return;
    const next = Math.min(i, stops.length - 2);
    latest.current.sel = next;
    setSel(next);
    save({ ...g, stops: g.stops.filter((_, n) => n !== i) });
    focusStop();
  };
  const onStopKey = (i: number) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeStop(i);
      return;
    }
    const at = stepOf(e, stops[i].at, 100, 1, 10);
    if (at === null) return;
    e.preventDefault();
    edit(withStop(g, i, { at }), 'key');
  };
  const keyUp = () => gesture.current?.kind === 'key' && finish();

  return (
    // A new press starts afresh after a drag called off.
    <div className="gradient-editor" ref={box} onPointerDownCapture={() => (dead.current = false)}>
      <div className="gradient-row">
        <Segmented<GradientKind>
          label={`${label} gradient type`}
          value={g.kind}
          options={GRADIENT_KINDS.map((k) => ({ value: k.value, label: k.label }))}
          onChange={(kind) => save({ ...g, kind })}
        />
        <label className="gradient-check">
          <input type="checkbox" checked={g.repeating} onChange={(e) => save({ ...g, repeating: e.target.checked })} />
          Repeating
        </label>
      </div>
      <div className="gradient-sample" style={{ background: `${paintOf(css)}, var(--checker) 0 0 / 8px 8px` }} aria-hidden="true" />
      {g.kind === 'radial' ? (
        <div className="gradient-geometry">
          <Centre g={g} label={label} onChoose={(at) => save({ ...g, at })} />
          <div className="gradient-selects">
            <label className="gradient-field">
              <span className="color-pop-label">Shape</span>
              <select
                className="select sm"
                value={g.shape}
                onChange={(e) => save({ ...g, shape: e.target.value === 'circle' ? 'circle' : 'ellipse' })}
              >
                <option value="ellipse">Ellipse</option>
                <option value="circle">Circle</option>
              </select>
            </label>
            <label className="gradient-field">
              <span className="color-pop-label">Size</span>
              <select
                className="select sm"
                value={g.size}
                onChange={(e) =>
                  save({ ...g, size: (RADIAL_SIZES.find((s) => s.value === e.target.value)?.value ?? g.size) as RadialSize })
                }
              >
                {RADIAL_SIZES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      ) : (
        <div className="gradient-geometry">
          {g.kind === 'conic' && <Centre g={g} label={label} onChoose={(at) => save({ ...g, at })} />}
          <Dial
            angle={angle}
            label={g.kind === 'conic' ? 'Start angle' : 'Angle'}
            corner={g.kind === 'linear' ? g.corner : null}
            onDrag={(deg, kind) => edit(withAngle(deg), kind)}
            onPress={(el, pointer, at) => {
              edit(withAngle(at), 'pointer');
              track(el, pointer, (ev) => {
                const r = el.getBoundingClientRect();
                const deg = dialAngle(ev.clientX - (r.left + r.width / 2), ev.clientY - (r.top + r.height / 2));
                edit(withAngle(ev.shiftKey ? wrapAngle(Math.round(deg / 15) * 15) : Math.round(deg)), 'pointer');
              });
            }}
            onKeyUp={keyUp}
            onType={(deg) => save(withAngle(deg))}
          />
        </div>
      )}
      <div className="gradient-stops-head">
        <span className="color-pop-label">Stops</span>
        <span className="gradient-hint">Click the bar to add one</span>
      </div>
      <div
        ref={bar}
        className="gradient-bar"
        dir="ltr"
        style={{ '--bar': barPaint } as React.CSSProperties}
        onPointerDown={onBarDown}
        role="group"
        aria-label={`${label} gradient stops`}
      >
        {stops.map((s, i) => (
          <div
            key={i}
            data-stop={i}
            className={`gradient-stop${i === chosen ? ' chosen' : ''}`}
            role="slider"
            tabIndex={0}
            // The picker opens with focus on the chosen stop, ahead of the colour area below it.
            data-autofocus={i === chosen ? true : undefined}
            aria-label={`Stop ${i + 1} of ${stops.length}, ${s.color}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={round2(s.at)}
            aria-valuetext={`${round2(s.at)}%`}
            style={
              { left: `calc(${INSET}px + (100% - ${INSET * 2}px) * ${s.at / 100})`, '--stop': paintOf(s.color) } as React.CSSProperties
            }
            onPointerDown={onStopDown(i)}
            onFocus={() => {
              setSel(i);
              latest.current.sel = i;
            }}
            onKeyDown={onStopKey(i)}
            onKeyUp={keyUp}
            onBlur={keyUp}
          />
        ))}
      </div>
      {stop0 && (
        <>
          <div className="gradient-stop-row">
            <span className="color-pop-label">Stop {chosen + 1}</span>
            <span className="color-pop-alpha gradient-place">
              <DraftInput
                className="input sm color-pop-alpha-input"
                value={String(round2(stop0.at))}
                ariaLabel={`Stop ${chosen + 1} place, 0 to 100%`}
                check={(t) =>
                  NUMBER_RE.test(t.replace('%', '')) && Number(t.replace('%', '')) >= 0 && Number(t.replace('%', '')) <= 100
                    ? null
                    : { message: 'A stop’s place is a number from 0 to 100.' }
                }
                onProblem={(p) => setProblem(p?.message ?? null)}
                onCommit={(t) => save(withStop(g, chosen, { at: Number(t.replace('%', '').trim()) }))}
              />
              <span className="color-pop-unit" aria-hidden="true">
                %
              </span>
            </span>
            <Tooltip label={stops.length > MIN_STOPS ? 'Remove this stop' : 'A gradient keeps at least two stops'}>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove this stop"
                disabled={stops.length <= MIN_STOPS}
                onClick={() => removeStop(chosen)}
              >
                <Trash2 aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
          <StopColor
            key={chosen}
            color={stop0.color}
            paint={paintOf}
            onEdit={(color, kind) => edit(withStop(g, chosen, { color }), kind)}
            onEnd={finish}
            onKeyEnd={keyUp}
            onCancel={cancel}
          />
          <DraftInput
            className="input sm mono color-pop-hex"
            value={stop0.color}
            ariaLabel={`Stop ${chosen + 1} color`}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
            check={(t) => {
              const color = normalizeColorText(t.trim());
              const next = gradientCss(withStop(g, chosen, { color }));
              // One colour a browser paints: `90deg, red` would read as a direction and a stop, and `rgb(junk)` drops the gradient.
              return isStrictColor(color) && parseGradient(next)?.stops.length === stops.length
                ? latest.current.problemOf(next)
                : { message: 'A stop’s color is one color, such as #1c2742, rgb(28 39 66 / 0.5) or a site color.' };
            }}
            onProblem={(p) => setProblem(p?.message ?? null)}
            onCommit={(t) => save(withStop(g, chosen, { color: normalizeColorText(t.trim()) }))}
          />
          {linked && (
            <p className="color-pop-note">
              <Link2 aria-hidden="true" />
              <span>
                Same as <strong>{linked.label}</strong>, and changes when it does.
              </span>
            </p>
          )}
          {problem && (
            <div className="field-error color-pop-error" id={problemId} role="alert">
              {problem} Not saved.
            </div>
          )}
          {!!presets?.length && (
            <Presets
              presets={presets}
              heading="Use a site color for this stop"
              onChoose={(v, p) => save(withStop(g, chosen, { color: p.ref ?? v }))}
            />
          )}
        </>
      )}
    </div>
  );
}

/** An arrow-key step for a value: `small`, or `big` with Shift or Page Up/Down; Home and End jump to the ends. Null for other keys. */
function stepOf(e: ReactKeyboardEvent, v: number, max: number, small: number, big: number): number | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const by = e.shiftKey ? big : small;
  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return Math.min(max, Math.round(v) + by);
    case 'ArrowLeft':
    case 'ArrowDown':
      return Math.max(0, Math.round(v) - by);
    case 'PageUp':
      return Math.min(max, Math.round(v) + big);
    case 'PageDown':
      return Math.max(0, Math.round(v) - big);
    case 'Home':
      return 0;
    case 'End':
      return max;
  }
  return null;
}

/** A direction or start angle: a dial to drag or step with the arrow keys (Shift by 15°), and the degrees typed. */
function Dial({
  angle,
  label,
  corner,
  onDrag,
  onPress,
  onKeyUp,
  onType
}: {
  angle: number;
  label: string;
  /** A linear gradient toward a corner, which runs at an angle that depends on the box's shape. */
  corner: string | null;
  onDrag: (deg: number, kind: 'key') => void;
  onPress: (el: HTMLElement, pointer: number, deg: number) => void;
  onKeyUp: () => void;
  onType: (deg: number) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const shown = round2(angle);
  return (
    <div className="gradient-angle">
      <span className="color-pop-label">{label}</span>
      <div className="gradient-angle-row">
        <div
          className="gradient-dial"
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={359}
          aria-valuenow={Math.round(angle) % 360}
          aria-valuetext={corner ? `${corner.replace(/^to /, 'Toward the ')} corner` : `${shown} degrees`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            const el = e.currentTarget;
            el.focus({ preventScroll: true });
            const r = el.getBoundingClientRect();
            const deg = dialAngle(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
            onPress(el, e.pointerId, e.shiftKey ? wrapAngle(Math.round(deg / 15) * 15) : Math.round(deg));
          }}
          onKeyDown={(e) => {
            const big = e.shiftKey || e.key === 'PageUp' || e.key === 'PageDown';
            const by = big ? 15 : 1;
            const step: Record<string, number> = { ArrowRight: by, ArrowUp: by, PageUp: by, ArrowLeft: -by, ArrowDown: -by, PageDown: -by };
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            let next: number | null = null;
            if (e.key in step) next = wrapAngle(Math.round(angle) + step[e.key]);
            else if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = 359;
            if (next === null) return;
            e.preventDefault();
            onDrag(next, 'key');
          }}
          onKeyUp={onKeyUp}
          onBlur={onKeyUp}
        >
          <span className="gradient-dial-hand" style={{ rotate: `${angle}deg` }} aria-hidden="true" />
        </div>
        <span className="color-pop-alpha gradient-degrees">
          <DraftInput
            className="input sm color-pop-alpha-input"
            value={String(shown)}
            ariaLabel={`${label} in degrees`}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
            check={(t) => (NUMBER_RE.test(t.replace('°', '')) ? null : { message: 'An angle is a number of degrees, such as 90.' })}
            onProblem={(p) => setProblem(p?.message ?? null)}
            onCommit={(t) => onType(wrapAngle(Number(t.replace('°', '').trim())))}
          />
          <span className="color-pop-unit" aria-hidden="true">
            °
          </span>
        </span>
      </div>
      {problem && (
        <div className="field-error color-pop-error" id={problemId} role="alert">
          {problem} Not saved.
        </div>
      )}
    </div>
  );
}

/** Where a radial or conic gradient is centred: nine points to choose from, one tab stop, the arrow keys move between them. */
function Centre({ g, label, onChoose }: { g: Gradient; label: string; onChoose: (at: { x: number; y: number }) => void }) {
  const on = CENTRES.findIndex(([, x, y]) => round2(g.at.x) === x && round2(g.at.y) === y);
  const grid = useRef<HTMLDivElement>(null);
  const choose = (i: number) => {
    onChoose({ x: CENTRES[i][1], y: CENTRES[i][2] });
    requestAnimationFrame(() => grid.current?.querySelectorAll<HTMLElement>('button')[i]?.focus());
  };
  return (
    <div className="gradient-center-wrap">
      <span className="color-pop-label">Center</span>
      <div
        ref={grid}
        className="gradient-center"
        dir="ltr"
        role="radiogroup"
        aria-label={`${label} gradient center${on < 0 ? `, ${round2(g.at.x)}% across and ${round2(g.at.y)}% down` : ''}`}
        onKeyDown={(e) => {
          const from = on < 0 ? 4 : on;
          const to = { ArrowLeft: from - 1, ArrowRight: from + 1, ArrowUp: from - 3, ArrowDown: from + 3 }[e.key];
          if (to === undefined) return;
          e.preventDefault();
          if (to < 0 || to > 8 || (Math.abs(to - from) === 1 && Math.floor(to / 3) !== Math.floor(from / 3))) return;
          choose(to);
        }}
      >
        {CENTRES.map(([name], i) => (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={i === on}
            aria-label={name}
            tabIndex={i === (on < 0 ? 4 : on) ? 0 : -1}
            className="gradient-center-point"
            onClick={() => i !== on && choose(i)}
          />
        ))}
        {/* A centre between the nine points (typed in CSS) is marked where it is, so none of them claims it. */}
        {on < 0 && (
          <span
            className="gradient-center-custom"
            style={{ left: `${4 + 8 + (40 * clampPct(g.at.x)) / 100}px`, top: `${4 + 8 + (40 * clampPct(g.at.y)) / 100}px` }}
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}

/** The chosen stop's colour, with the picker's own area, hue and opacity: each step shown at once, saved as it is let go. */
function StopColor({
  color,
  paint,
  onEdit,
  onEnd,
  onKeyEnd,
  onCancel
}: {
  color: string;
  paint: (css: string) => string;
  /** False when the step doesn't count (a drag called off): the controls then stay where they are. */
  onEdit: (color: string, kind: 'pointer' | 'key') => boolean;
  /** A drag let go: saved. */
  onEnd: () => void;
  /** A held key let go, or focus leaving: saved, and only a change made from the keys. */
  onKeyEnd: () => void;
  /** A drag the browser took back: called off. */
  onCancel: () => void;
}) {
  const painted = resolveCssColor(paint(color));
  const [hsv, setHsv] = useState<Hsva>(() => (painted ? rgbToHsv(painted) : GREY));
  /** The colour this last sent, so its own steps coming back never move the controls. */
  const sent = useRef(color);
  /** Put the controls on a colour, keeping the hue a grey or black has no say in. */
  const follow = (to: string) => {
    sent.current = to;
    const c = resolveCssColor(paint(to));
    if (!c) return;
    const next = rgbToHsv(c);
    setHsv((cur) => ({ ...next, h: next.s === 0 || next.v === 0 ? cur.h : next.h, s: next.v === 0 ? cur.s : next.s }));
  };
  // The stop's colour changing from elsewhere (a site colour chosen, an Undo, a drag called off and the saved colour
  // shown again): the controls follow.
  useEffect(() => {
    if (color !== sent.current) follow(color);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color]);
  const change = (next: Hsva, how?: 'key' | 'press') => {
    // Unchanged, the colour keeps its text (a site colour stays one); changed, it is written in the form it was in where
    // the picker can write that form (hex, rgb(), hsl()), and as hex or rgb() otherwise.
    const same = !!painted && toHex6(hsvToRgb(next)) === toHex6(painted) && Math.abs(painted.a - next.a) < 0.0005;
    const base = painted && /^(#|rgba?\(|hsla?\()/i.test(color.trim()) ? color : colorText(painted ?? hsvToRgb(GREY));
    const out = same ? color : colorFromPicker(base, toHex6(hsvToRgb(next)), painted, next.a);
    if (!onEdit(out, how === 'press' ? 'pointer' : 'key')) return;
    setHsv(next);
    sent.current = out;
  };
  const hueCss = toHex6(hsvToRgb({ h: hsv.h, s: 1, v: 1, a: 1 }));
  const solid = toHex6(hsvToRgb({ ...hsv, a: 1 }));
  return (
    <div className="gradient-stop-color">
      <Area hsv={hsv} hueCss={hueCss} placed={!!painted} onChange={change} onEnd={onEnd} onKeyEnd={onKeyEnd} onCancel={onCancel} />
      <Track
        kind="hue"
        value={hsv.h}
        max={360}
        label="Hue"
        text={`Hue ${Math.round(hsv.h)} degrees`}
        placed={!!painted}
        onChange={(h, how) => change({ ...hsv, h }, how)}
        onEnd={onEnd}
        onKeyEnd={onKeyEnd}
        onCancel={onCancel}
      />
      <Track
        kind="alpha"
        value={hsv.a * 100}
        max={100}
        label="Opacity"
        text={`Opacity ${Math.round(hsv.a * 1000) / 10}%`}
        placed={!!painted}
        style={{ '--solid': solid } as React.CSSProperties}
        onChange={(a, how) => change({ ...hsv, a: a / 100 }, how)}
        onEnd={onEnd}
        onKeyEnd={onKeyEnd}
        onCancel={onCancel}
      />
    </div>
  );
}
