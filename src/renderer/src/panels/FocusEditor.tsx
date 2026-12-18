import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { WideMonitor } from '../components/WideMonitor';
import { Crosshair, Monitor, Smartphone, Tablet } from 'lucide-react';
import type { ElementRef, ResponsiveScope, ResponsiveStyles, StyleScope, StyleValue } from '@shared/types';
import { isContainerScope } from '@shared/types';
import { CONTAINER_SCOPE_LABEL } from '@shared/styles';
import {
  FOCUS_CENTER,
  FocusCommits,
  coverCrop,
  cropAxis,
  describeFocus,
  fitCrops,
  focusFromPoint,
  formatFocus,
  parseFocus,
  sameFocus,
  type FocalPoint
} from '@shared/focus';
import { DraftInput, type DraftHandle } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { useStore } from '../store';
import { usePanelHidden } from '../lib/hideable';

type Size = Exclude<ResponsiveScope, 'base'>;
const SIZE_NAME: Record<Size, string> = { phone: 'phone', tablet: 'tablet', desktop: 'desktop', wide: 'wide screen' };
const SIZE_ICON: Record<Size, typeof Monitor> = { phone: Smartphone, tablet: Tablet, desktop: Monitor, wide: WideMonitor };

/** The picture a focal point is chosen on, and the rules under the element's own styles. */
export interface FocusImage {
  /** Where the preview serves the picture, or null when it cannot be shown. */
  src: string | null;
  /** Its size from the image library, when known. */
  width?: number;
  height?: number;
  /** The style rules under this element's own, in tiers, strongest first (see `cascadedStyle`). */
  below: Array<Array<ResponsiveStyles | undefined>>;
  /** The element's complete styles, when the ones being edited list only its changes (Edit everywhere). */
  own?: ResponsiveStyles;
  /** Said after the caption: why the canvas may show a different crop (a placement with its own). */
  note?: string;
  /** Why there is no picture to show, when there is none. */
  missing?: string;
  /**
   * The picture is a code component's part, whose code gives its box a shape of its own (a release section's
   * aspect ratio): with no ratio set in these rules, the box the canvas draws for it is its shape.
   */
  codeBox?: boolean;
  /**
   * Where the canvas measures that box, when the selection is not the picture: a code placement's part styled from the
   * placement's own Style (its Part menu), where the box the canvas outlines is the whole placement's.
   */
  box?: ElementRef & { partId: string };
}

/** How long after the author changes the crop it may start and still bring the editor into view. */
const REVEAL_WAIT_MS = 1000;

const positive = (n: number | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** "30", "30%", "30.", ".5" or "12.5 %" as a percentage between 0 and 100; null for anything else. */
function readPercent(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d*)?|\.\d+)\s*%?\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= 100 ? n : null;
}

/**
 * The percentage an arrow key steps a field to (#2267): one point, or ten with Shift, from what the field shows (typed
 * or saved), else from the point the picture shows, kept between 0 and 100 and rounded as the point is stored.
 */
export function stepPercent(text: string, shown: number, delta: number): number {
  const from = readPercent(text) ?? shown;
  return Math.round(Math.min(100, Math.max(0, from + delta)) * 10) / 10;
}

/**
 * Choose which part of a cropped picture stays in view: drag on the picture, type how far across and down, or go
 * back to the center. The picture shows the crop the chosen screen size gives (the previewed size under All
 * sizes), so what is cut off can be seen before it is chosen.
 */
export function FocusEditor({
  label,
  identity,
  value,
  under,
  scope,
  size,
  previewed,
  unreached,
  uncertain,
  custom,
  bordered = false,
  ratio,
  fit,
  revealKey,
  image,
  backdrop = false,
  onSet,
  onPreview
}: {
  label: string;
  /**
   * What the focus belongs to, where its label can change while it stays the same one (a background layer renumbered
   * as the stack is reordered): a change queued for it still lands. The label otherwise.
   */
  identity?: string;
  /** The value set at the size being edited. */
  value: StyleValue | undefined;
  /** The value that shows through when none is set here. */
  under: StyleValue | undefined;
  /** The size, or the container width range, being edited. */
  scope: StyleScope;
  /** The size whose crop is shown: in a container width, the previewed one. */
  size: Size;
  /** Whether the canvas is showing that size. */
  previewed: boolean;
  /** Under All sizes: every size keeps its own focus, so the all-sizes one shows nowhere. */
  unreached?: boolean;
  /** A height may crop the picture, but how can't be worked out here. */
  uncertain?: boolean;
  /** Custom CSS on these rules sets the crop too, so the site may not match the picture here. */
  custom?: boolean;
  /** A border set on these rules takes room from the picture, so the box the canvas draws isn't its shape. */
  bordered?: boolean;
  /** The box's width over height at that size, or null when the picture keeps its own shape. */
  ratio: number | null;
  /** The image fit at that size. */
  fit: StyleValue | undefined;
  /**
   * What the author changes about the crop, where `ratio` or `fit` can also change without them (a box the canvas
   * measures after the picture is selected, #6468): only a crop that starts just after this changes brings the
   * editor into view. Without it, a change to `ratio` or `fit` does.
   */
  revealKey?: string;
  image?: FocusImage;
  /**
   * The picture is a background filling its box (Background image), not an image element: the box's shape is the
   * element's own as the canvas shows it, so the advice speaks of the box, never of an aspect ratio or Image fit.
   */
  backdrop?: boolean;
  /**
   * May return the change's promise: settling to the result (with the revision the change made), or to null
   * when the project refused it.
   */
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
  /**
   * The point as it is dragged, or stepped with an arrow key ahead of its save, as `onSet` would be given it ("30% 60%"),
   * so the canvas can show it now; null when the drag ends with nothing saved (Escape, the pointer lost, let go where
   * the point already was). A step that is saved is given to `onSet` first, and null follows once that save is
   * answered, so what the canvas shows is left to the save.
   */
  onPreview?: (v: string | null) => void;
}) {
  const revision = useStore((s) => s.snapshot?.revision ?? 0);
  const captionId = useId();
  const hintId = useId();
  const errorId = useId();
  const fieldId = useId();
  const pad = useRef<HTMLDivElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const lastSend = useRef<Promise<{ text: string; made?: number }> | null>(null);
  const src = image?.src ?? null;
  // The picture's own size: from the library when it is recorded, else measured once it loads.
  const [measured, setMeasured] = useState<{ src: string; w: number; h: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const libraryRatio = positive(image?.width) && positive(image?.height) ? image.width / image.height : null;
  const sourceRatio = libraryRatio ?? (measured && measured.src === src ? measured.w / measured.h : null);

  // A drag keeps its point to itself until the pointer is released; then a committed value shows (and is what
  // a typed coordinate builds on) until the snapshot reaches the revision the change made, or it is refused.
  // Other changes landing meanwhile don't end it.
  const gesture = useRef<{ pointer: number; key: string; revision: number; flushing: boolean } | null>(null);
  const [draft, setDraft] = useState<FocalPoint | null>(null);
  const [pending, setPending] = useState<{ text: string; until?: number } | null>(null);
  // Coordinates that could not be used, by axis: what was typed, kept in its field and said under the fields until
  // that field is typed in again or Escaped, or a whole point (Center, a pick) lands.
  const [bad, setBad] = useState<{ x?: string; y?: string }>({});
  // Set while Enter is committing a coordinate, so only Enter (never a click elsewhere) brings focus back to it.
  const entered = useRef<'x' | 'y' | null>(null);
  // Each field's handle, so an arrow key puts its step in the field and saves it as typing it would.
  const handles: Record<'x' | 'y', RefObject<DraftHandle | null>> = {
    x: useRef<DraftHandle | null>(null),
    y: useRef<DraftHandle | null>(null)
  };
  // Escape cancels a drag: the pad never has focus, so it listens on the window for the drag's lifetime.
  const escape = useRef<((e: KeyboardEvent) => void) | null>(null);
  const stopEscape = () => {
    if (escape.current) window.removeEventListener('keydown', escape.current, true);
    escape.current = null;
  };
  const end = () => {
    gesture.current = null;
    setDraft(null);
    stopEscape();
  };
  // What the canvas is shown ahead of a save (onPreview): the step's text, null when none, and a count of what it was
  // told, so a save answered late never takes a newer step off.
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  const stepShown = useRef<string | null>(null);
  const stepTurn = useRef(0);
  const preview = (text: string | null) => {
    if (!previewRef.current || text === stepShown.current) return;
    stepShown.current = text;
    stepTurn.current++;
    previewRef.current(text);
  };
  /** The step shown is the one `sent` saves: once it is answered the canvas is told the drag is over (left to the save). */
  const previewSaved = (sent: Promise<unknown>) => {
    if (stepShown.current === null) return;
    stepShown.current = null;
    const turn = ++stepTurn.current;
    void sent.then(() => {
      if (stepTurn.current === turn) previewRef.current?.(null);
    });
  };
  // Every commit, counted, so an arrow key can tell whether its step was sent.
  const sends = useRef(0);
  const stored = parseFocus(value) ?? parseFocus(under) ?? FOCUS_CENTER;
  // Changes go out one at a time, each built on what the project holds when its turn comes.
  const storedRef = useRef(stored);
  storedRef.current = stored;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const newCommits = (t: string) =>
    new FocusCommits(() => (targetRef.current === t ? { point: storedRef.current, revision: revisionRef.current } : null));
  const commits = useRef<FocusCommits | null>(null);
  const target = `${scope}|${src ?? ''}|${identity ?? label}`;
  const targetRef = useRef(target);
  targetRef.current = target;
  commits.current ??= newCommits(target);
  // Another size, picture or element ends a drag in progress without committing it, and starts afresh.
  useEffect(() => {
    end();
    preview(null);
    setPending(null);
    setBad({});
    commits.current = newCommits(target);
  }, [target]);
  useEffect(
    () => () => {
      stopEscape();
      // Gone mid-drag: the canvas shows what is saved.
      if (gesture.current) preview(null);
    },
    []
  );
  useEffect(() => {
    if (pending?.until !== undefined && revision >= pending.until) setPending(null);
  }, [pending, revision]);

  const committed = pending && (pending.until === undefined || revision < pending.until) ? parseFocus(pending.text) : null;
  const latest = committed ?? stored;
  const point = draft ?? latest;
  // Only a picture that is really showing can be cropped here.
  const showing = !!image && !!src && failed !== src && !image.missing;
  const cropped = showing && !unreached && fitCrops(fit) && ratio !== null && sourceRatio !== null ? cropAxis(sourceRatio, ratio) : null;
  const crop = cropped && sourceRatio !== null && ratio !== null ? coverCrop(sourceRatio, ratio, point) : null;
  // Choosing a ratio, fit or size that starts a crop grows the editor from a small reference into the full picture:
  // bring it into view if it grew past the panel's edge. Not when another element is selected, its picture loads or
  // its box is measured. The crop can start a frame or two after the change (once the canvas measures the box a new
  // height gives it), so a change waits a moment for one before it is let go; or a moment before it, when the canvas
  // shows a height ahead of its save. Another picture, or the panel shown again with what changed while it was hidden,
  // reveals nothing.
  const root = useRef<HTMLDivElement>(null);
  const hidden = usePanelHidden();
  const cropKey = revealKey ?? `${ratio}|${String(fit)}`;
  const seen = useRef({ target, cropKey, cropping: !!crop, hidden, until: 0, started: 0 });
  useEffect(() => {
    const was = seen.current;
    const now = Date.now();
    const fresh = was.target !== target || hidden || was.hidden;
    const changed = !fresh && was.cropKey !== cropKey;
    const until = fresh ? 0 : changed ? now + REVEAL_WAIT_MS : was.until;
    const started = fresh || !crop ? 0 : was.cropping ? was.started : now;
    const reveal = !!crop && (was.cropping ? changed && now - started < REVEAL_WAIT_MS : until > now);
    if (reveal) root.current?.scrollIntoView({ block: 'nearest' });
    seen.current = { target, cropKey, cropping: !!crop, hidden, until: crop ? 0 : until, started: reveal ? 0 : started };
  });

  const pointAt = (e: React.PointerEvent): FocalPoint => {
    const r = pad.current!.getBoundingClientRect();
    const fx = r.width > 0 ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0.5;
    const fy = r.height > 0 ? Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) : 0.5;
    return focusFromPoint(fx, fy);
  };
  /**
   * Commit a value built from the point it goes on top of (see FocusCommits for `guard`). While it is on its way
   * it shows here; a refusal puts the saved value back.
   */
  const commit = (make: (base: FocalPoint) => string, guard?: 'base' | number, axis?: 'x' | 'y') => {
    // Saving one coordinate repairs only its own refused entry; a whole point (Center, a pick) replaces both.
    setBad((b) => (axis ? { ...b, [axis]: undefined } : {}));
    const mine: { text: string; until?: number } = { text: make(latest) };
    setPending(mine);
    const sent = commits.current!.send(
      make,
      (text, expectedRevision) => {
        const saving = onSet(text, expectedRevision);
        // A change that waited its turn goes out during a newer drag: the canvas keeps showing the point being dragged.
        if (gesture.current && stepShown.current !== null) previewRef.current?.(stepShown.current);
        return saving;
      },
      guard
    );
    sends.current++;
    lastSend.current = sent;
    previewSaved(sent);
    void sent.then(({ text, made }) => {
      if (lastSend.current === sent) lastSend.current = null;
      setPending((p) => (p !== mine ? p : made === undefined ? null : { text, until: made }));
    });
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!crop || e.button !== 0 || gesture.current) return;
    e.preventDefault();
    // A coordinate still being typed is saved now, through its own commit, so it can't land on top of this pick later.
    // The pick then builds on that save, or on one already on its way.
    entered.current = null;
    // A refused entry stays until the pick lands (its commit clears it); a drag cancelled with Escape leaves it as it was.
    if (document.activeElement instanceof HTMLElement && fields.current?.contains(document.activeElement)) document.activeElement.blur();
    const flushed = lastSend.current;
    // Keys typed into the preview never reach this window: take focus out of it, so Escape can cancel the drag.
    if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
    const el = e.currentTarget;
    const id = e.pointerId;
    el.setPointerCapture(id);
    const started = { pointer: id, key: target, revision, flushing: !!flushed };
    gesture.current = started;
    void flushed?.then(({ made }) => {
      started.flushing = false;
      if (made !== undefined) started.revision = made;
    });
    const at = pointAt(e);
    setDraft(at);
    preview(formatFocus(at));
    stopEscape();
    escape.current = (k) => {
      if (k.key !== 'Escape') return;
      k.preventDefault();
      k.stopPropagation();
      // Cleared first, so the capture's release finds no drag, and the pointer's release commits nothing.
      end();
      preview(null);
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    };
    window.addEventListener('keydown', escape.current, true);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.pointer !== e.pointerId) return;
    const at = pointAt(e);
    setDraft(at);
    preview(formatFocus(at));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    const next = pointAt(e);
    // Cleared first, so the capture's release that follows finds no drag to cancel.
    end();
    // The element, size or project changed under the drag (an Undo, say): the drag no longer applies.
    if (g.key !== target || (!g.flushing && revision > g.revision)) return preview(null);
    // Nothing to do when the point is already the one held here, judged against any change still landing.
    const held = committed ?? (typeof value === 'string' ? parseFocus(value) : null);
    if (!g.flushing && held && sameFocus(held, next)) return preview(null);
    // Shown where it was let go, so the step the canvas has is the one saved.
    preview(formatFocus(next));
    commit(() => formatFocus(next), g.flushing ? 'base' : g.revision);
  };
  const cancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.pointer !== e.pointerId) return;
    end();
    preview(null);
  };

  const setAxis = (axis: 'x' | 'y') => (text: string) => {
    if (!text.trim()) return undefined;
    const n = readPercent(text);
    if (n === null) {
      setBad((b) => ({ ...b, [axis]: text.trim() }));
      // Left with Enter: back into the field to correct it. Left any other way, the field keeps showing what was
      // typed beside its message (see fieldText) until it is corrected, Escaped or replaced by a pick.
      if (entered.current === axis)
        setTimeout(() => {
          const active = document.activeElement;
          if (!active || active === document.body) document.getElementById(`${fieldId}-${axis}`)?.focus();
        });
      entered.current = null;
      return false;
    }
    // Built on the value before it once that has answered, and applied only if the project still holds that
    // value, so Across then Down typed quickly keeps both and never keeps a refused one.
    commit((base) => formatFocus({ ...base, [axis]: n }), 'base', axis);
  };
  const isCenter = sameFocus(latest, FOCUS_CENTER);
  const setHere = value !== undefined;
  // The fields read the point the picture shows: the one being dragged, then one on its way, then the saved one.
  const live = draft ?? committed;
  const fieldText = (axis: 'x' | 'y') => {
    // A refused entry stays in its field, beside its message (a drag shows its live point over it); the unit is drawn
    // after it, so a typed % is dropped.
    const refused = bad[axis];
    if (refused !== undefined && !draft) return refused.replace(/\s*%$/, '');
    const saved = setHere ? parseFocus(value) : null;
    return live ? String(live[axis]) : saved ? String(saved[axis]) : '';
  };
  const fieldClass = `input sm style-input${setHere || live ? ' is-set' : ' is-inherited'}`;
  const sizeName = SIZE_NAME[size];
  // A container width applies in a container that wide at every size, so its crop is the previewed size's there.
  const range = isContainerScope(scope) ? scope : undefined;
  const rangeName = range ? CONTAINER_SCOPE_LABEL[range] : undefined;
  const where = rangeName
    ? `In a ${rangeName.toLowerCase()}`
    : scope === 'base' && previewed
      ? `In the ${sizeName} preview`
      : `On ${sizeName}`;
  const ratioPct = crop ? Math.round((cropped === 'y' ? crop.h : crop.w) * 100) : 0;

  let caption: string;
  if (!image) caption = '';
  else if (image.missing) caption = image.missing;
  else if (!src) caption = 'The picture shows here once the preview is running.';
  else if (failed === src) caption = 'The picture couldn’t load, so its crop can’t be shown here.';
  else if (sourceRatio === null) caption = '';
  else if (unreached) caption = `Phone, tablet and desktop each keep their own ${label.toLowerCase()}, so this one shows at no size.`;
  else if (backdrop && fit === 'contain') caption = `${where}, the whole picture shows, so nothing is cropped.`;
  else if (fit === 'none')
    caption = `${where}, the picture keeps its own size, so what the box cuts off depends on how large the box is. Across and Down move it.`;
  else if (!fitCrops(fit))
    caption = `${where}, ${fit === 'fill' ? 'Stretch' : fit === 'contain' ? 'Contain' : 'Scale down'} shows the whole picture. ${ratio === null ? 'Choose Cover and an aspect ratio' : sourceRatio !== null && cropAxis(sourceRatio, ratio) === null ? 'Choose Cover and a different aspect ratio' : 'Set Image fit to Cover'} to crop it.`;
  // A background's box is measured on the canvas, so its crop shows only where the preview shows it. Why there is no
  // box to crop to: the preview hasn't drawn it yet, shows another picture there, or shows another size.
  else if (backdrop && ratio === null)
    caption = previewed
      ? 'The crop shows here once the preview has drawn this box.'
      : scope === 'base'
        ? `The ${sizeName} preview has its own background image, so this crop isn’t drawn here.`
        : `The crop shows here while the preview is at ${sizeName} size.`;
  else if (backdrop && !cropped) caption = `${where}, the box has the picture’s shape, so the whole picture shows.`;
  // The code shapes the box, and only the canvas shows that shape.
  else if (image.codeBox && ratio === null)
    caption = bordered
      ? `${where}, the border takes room from the picture, so its crop can’t be shown here. Choose an aspect ratio to see and control it.`
      : previewed
        ? 'The crop shows here once the preview has drawn this picture.'
        : `The crop shows here while the preview is at ${sizeName} size.`;
  else if (!cropped && uncertain)
    caption = `${where}, its height is set, so the site may crop it. Choose an aspect ratio to see and control the crop.`;
  else if (!cropped && ratio !== null)
    caption = `${where}, the aspect ratio matches the picture, so the whole picture shows. Choose a different one to crop it.`;
  else if (!cropped) caption = `${where}, the whole picture shows. Choose an aspect ratio to crop it.`;
  // Which way the crop can move, so it is clear which of Across and Down changes it here.
  else
    caption = `${where}, ${ratioPct}% of the picture’s ${cropped === 'y' ? 'height shows, so Down moves the crop' : 'width shows, so Across moves the crop'}.`;
  // Under All sizes, a previewed size that keeps its own focus is why another size's crop is shown.
  if (caption && scope === 'base' && !previewed && !unreached && !image?.missing) caption += ' The size in the preview keeps its own.';
  if (caption && custom) caption += ' Custom CSS also sets the crop, so the site may differ.';
  if (caption && image?.note) caption += ` ${image.note}`;

  const SizeIcon = SIZE_ICON[size];
  const captionLine = caption && (
    <p className="focus-caption" id={captionId}>
      {crop && <SizeIcon aria-hidden="true" />}
      <span>{caption}</span>
    </p>
  );
  // Where a pick lands, said where it is made; while dragging, how to finish or abandon it.
  const scopeName = rangeName ?? (scope === 'base' ? 'All sizes' : `${sizeName} only`);
  const setWord = scope === 'base' || range ? 'for' : 'on';
  const hint = crop && (
    <p className="focus-hint" id={hintId}>
      {draft ? (
        <>
          Release to set {setWord} <strong>{scopeName}</strong>. Esc cancels.
        </>
      ) : (
        <>
          Click or drag to set the focus {setWord} <strong>{scopeName}</strong>.
        </>
      )}
    </p>
  );
  const described = (axis: 'x' | 'y') =>
    [caption ? captionId : '', hintId, bad[axis] !== undefined ? `${errorId}-${axis}` : ''].filter(Boolean).join(' ');
  // Set at this size (or being placed): a solid point. Shown through from elsewhere, or the default: a hollow one.
  const markSet = setHere || !!live;
  const stage = showing && (
    // The picture and the marks on it are placed by its own left and top, whichever way the editor reads (#4564).
    <div className="focus-stage" dir="ltr">
      <div
        ref={pad}
        className={`focus-pad${crop ? ' is-cropped' : ''}${draft ? ' is-dragging' : ''}`}
        style={sourceRatio ? { aspectRatio: String(sourceRatio) } : undefined}
        role="img"
        aria-label={[caption, `${label}: ${describeFocus(point)}.`].filter(Boolean).join(' ')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        {/* The picture and its crop are clipped to its shape; the point is not, so it stays whole at an edge. */}
        <div className="focus-clip">
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth > 0 && el.naturalHeight > 0) setMeasured({ src, w: el.naturalWidth, h: el.naturalHeight });
            }}
            onError={() => setFailed(src)}
          />
          {/* What stays in view, in full colour over the dimmed picture. */}
          {crop && (
            <div
              className="focus-window"
              style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}
            >
              <img
                src={src}
                alt=""
                draggable={false}
                style={{
                  left: `${(-crop.x / crop.w) * 100}%`,
                  top: `${(-crop.y / crop.h) * 100}%`,
                  width: `${100 / crop.w}%`,
                  height: `${100 / crop.h}%`
                }}
              />
            </div>
          )}
        </div>
        {crop && <div className={`focus-mark${markSet ? ' is-set' : ''}`} style={{ left: `${point.x}%`, top: `${point.y}%` }} />}
      </div>
    </div>
  );
  const field = (axis: 'x' | 'y', name: string, aria: string) => (
    <label
      className="focus-field"
      onKeyDownCapture={(e) => {
        // Escape puts the saved value back, so the message about what was typed goes with it.
        if (e.key === 'Escape' && bad[axis] !== undefined) setBad((b) => ({ ...b, [axis]: undefined }));
        entered.current = e.key === 'Enter' ? axis : null;
        // Up and Down step the percentage, as the crop's and a colour's arrow keys do: Shift for ten.
        const input = e.target;
        if (
          (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.nativeEvent.isComposing &&
          input instanceof HTMLInputElement &&
          !input.readOnly
        ) {
          e.preventDefault();
          const from = readPercent(input.value) ?? point[axis];
          const next = stepPercent(input.value, point[axis], (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
          // At 0 or 100 there is nowhere to go: nothing is set here (an inherited point stays inherited), and what was
          // typed is saved, as ever, when the field is left.
          if (next === from) return;
          // Shown on the canvas now, while a save before it may still be on its way; taken off if it is not sent.
          preview(formatFocus({ ...point, [axis]: next }));
          const was = sends.current;
          handles[axis].current?.commit(String(next), { inPlace: true });
          if (sends.current === was) preview(null);
        }
      }}
    >
      <span>{name}</span>
      <span className="focus-number">
        <DraftInput
          id={`${fieldId}-${axis}`}
          handle={handles[axis]}
          className={fieldClass}
          value={fieldText(axis)}
          placeholder={String(stored[axis])}
          ariaLabel={`${label} ${aria}`}
          aria-describedby={described(axis)}
          aria-invalid={bad[axis] !== undefined ? true : undefined}
          // Typing again in the field that was refused takes its message away.
          onLive={bad[axis] !== undefined ? () => setBad((b) => ({ ...b, [axis]: undefined })) : undefined}
          onCommit={setAxis(axis)}
        />
        <span className="focus-unit" aria-hidden="true">
          %
        </span>
      </span>
    </label>
  );
  return (
    <div ref={root} className={`focus-editor${crop ? ' is-cropping' : ' is-idle'}`}>
      {crop ? (
        <>
          {captionLine}
          {stage}
          {hint}
        </>
      ) : (
        // With nothing to choose, the picture is a small reference beside the reason.
        <div className={`focus-idle${stage ? ' has-picture' : ''}`}>
          {stage}
          {captionLine}
        </div>
      )}
      {/* With no picture and no point set here, there is nothing to place yet: the caption says so, and the fields wait
          for a picture (a keyword can still be chosen in the row's menu). */}
      {(!!src || value !== undefined) && (
        <div ref={fields} className="focus-fields" role="group" aria-label={`${label} as percentages`}>
          {!crop && (
            <span className="focus-saved" id={hintId}>
              {unreached ? (
                <>
                  A size uses this point once its own <strong>{label.toLowerCase()}</strong> is reset.
                </>
              ) : (
                <>
                  If cropped, this point stays in view {setWord} <strong>{scopeName}</strong>.
                </>
              )}
            </span>
          )}
          {field('x', 'Across', 'across, percent from the left')}
          {field('y', 'Down', 'down, percent from the top')}
          <Tooltip
            label="Center"
            state={`Puts the center of the picture in the middle${scope === 'base' ? '' : rangeName ? ` for ${rangeName}` : ` on ${sizeName}`}`}
          >
            <button
              type="button"
              className="btn btn-sm focus-center"
              aria-label="Center"
              disabled={isCenter}
              onClick={() => commit(() => formatFocus(FOCUS_CENTER))}
            >
              <Crosshair aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      )}
      {(['x', 'y'] as const).map((axis) => {
        const text = bad[axis];
        if (text === undefined) return null;
        // A number the parser can read but that lies outside 0-100, or something that isn't a number at all.
        const number = /^-?(\d+\.?\d*|\.\d+)\s*%?$/.test(text);
        const both = bad.x !== undefined && bad.y !== undefined;
        return (
          <p key={axis} className="field-error focus-error" id={`${errorId}-${axis}`} role="alert">
            {both ? `${axis === 'x' ? 'Across' : 'Down'}: ` : ''}
            {number ? `“${text}” is outside the picture.` : `“${text}” isn’t a number.`} Enter a percentage from 0 to 100.
          </p>
        );
      })}
    </div>
  );
}
