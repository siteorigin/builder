import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import type { StyleValue } from '@shared/types';
import {
  CLIP_PRESETS,
  MAX_POLYGON_POINTS,
  MIN_POLYGON_POINTS,
  canonicalClipPath,
  clipPathCss,
  clipPathError,
  describeClipPath,
  parseClipPath,
  type ClipShape
} from '@shared/clip-path';
import { addPolygonPoint, clipHandles, moveClipHandle, nudgeClipHandle, removePolygonPoint } from '../lib/clip-handles';
import { DraftInput } from '../components/ui';
import { selectedRatio, useOverlay } from '../store';

/** The sample's shape when the canvas has no box to measure, and the widest and tallest it is drawn. */
const FALLBACK_RATIO = 4 / 3;
const clampRatio = (r: number) => Math.min(3, Math.max(1 / 3, r));

/** A shape drawn small: a tile clipped as the element would be, so the browser draws it exactly. */
export function ClipGlyph({ css }: { css: string | null }) {
  return (
    <span className={`clip-glyph${css === null || css === 'none' ? ' is-none' : ''}`} aria-hidden="true">
      {css !== null && css !== 'none' && <span style={{ clipPath: css }} />}
    </span>
  );
}

const shapeOf = (v: StyleValue | undefined): ClipShape | null => {
  if (v === undefined) return null;
  const shape = parseClipPath(v);
  return typeof shape === 'string' ? null : shape;
};

/**
 * The Clip shape style (#4523): a row naming the shape with a drawing of it, which opens to presets, a sample of the
 * element's box clipped to the shape with handles to drag (edges, a center and radii, or a polygon's points), and the
 * CSS itself. A drag shows on the canvas as it moves and saves once, as it is let go; Escape puts it back.
 */
export function ClipPathControl({
  label,
  value,
  under,
  underText,
  describedBy,
  onSet,
  onPreview
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  underText: string;
  describedBy?: string;
  /** May return the change's promise, settling to null when the project refused it. */
  onSet: (v: StyleValue | null) => unknown;
  /** Show a shape on the canvas before it is saved; null takes it off, the drag that showed it called off. */
  onPreview?: (v: StyleValue | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const pad = useRef<HTMLDivElement>(null);
  const measured = useOverlay(selectedRatio);
  const ratio = clampRatio(measured ?? FALLBACK_RATIO);

  // What was sent and has not come back as the saved value yet ('' for the rule removed).
  const savedKey = JSON.stringify(value ?? null);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => setPending(null), [savedKey]);

  // The shape being dragged or nudged, before it is saved.
  const [draft, setDraft] = useState<ClipShape | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const own = pending !== null ? pending || undefined : value;
  const ownShape = shapeOf(own);
  const shownShape = draft ?? ownShape ?? (own === undefined ? shapeOf(under) : null);
  const shownCss = shownShape ? clipPathCss(shownShape) : null;
  const set = own !== undefined;
  const unreadable = set && !ownShape;

  const commit = (next: string | null) => {
    // An unreadable value is compared as it is written, so choosing to remove it still saves.
    const current = own === undefined ? null : typeof own === 'string' ? (canonicalClipPath(own) ?? own) : undefined;
    if (next === current) return;
    setPending(next ?? '');
    void Promise.resolve(onSet(next)).then(
      (r) => r === null && setPending(null),
      () => setPending(null)
    );
  };

  // The drag under way: which pointer, which handle, the sample's box and the saved value as they were at its start.
  const gesture = useRef<{ pointer: number; handle: string; rect: DOMRect; from: ClipShape; savedKey: string; el: HTMLElement } | null>(
    null
  );
  const frame = useRef(0);
  const unlisten = useRef<(() => void) | null>(null);
  const latest = useRef({ savedKey, onPreview });
  latest.current = { savedKey, onPreview };

  /** Stop the drag without saving it: its listeners, its frame and what it showed on the canvas all go. */
  const cancel = () => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    cancelAnimationFrame(frame.current);
    unlisten.current?.();
    unlisten.current = null;
    if (g.el.hasPointerCapture(g.pointer)) g.el.releasePointerCapture(g.pointer);
    setDraft(null);
    latest.current.onPreview?.(null);
  };
  useEffect(() => cancel, []);
  // Another value saved under the drag (an undo, another window) calls it off.
  useEffect(() => {
    if (gesture.current && gesture.current.savedKey !== savedKey) cancel();
  }, [savedKey]);

  const at = (g: { rect: DOMRect }, e: { clientX: number; clientY: number }) => ({
    x: ((e.clientX - g.rect.left) / g.rect.width) * 100,
    y: ((e.clientY - g.rect.top) / g.rect.height) * 100
  });

  const onHandleDown = (handle: string) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || gesture.current || !shownShape || !pad.current) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.focus();
    el.setPointerCapture(e.pointerId);
    gesture.current = { pointer: e.pointerId, handle, rect: pad.current.getBoundingClientRect(), from: shownShape, savedKey, el };
    setActive(handle);
    // Keys typed into the preview never reach this window, and a window left mid-drag never sends the release.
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
    const p = at(g, e);
    const next = moveClipHandle(g.from, g.handle, p.x, p.y, ratio);
    g.from = next;
    setDraft(next);
    // One step shown on the canvas per frame, however fast the pointer moves.
    if (onPreview && !frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (gesture.current === g) onPreview(clipPathCss(g.from));
      });
  };
  const onHandleUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    const next = moveClipHandle(g.from, g.handle, at(g, e).x, at(g, e).y, ratio);
    // Cleared first, so the capture's release that follows finds no drag to cancel.
    gesture.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    unlisten.current?.();
    unlisten.current = null;
    setDraft(null);
    // The value changed under the drag: the drag no longer applies.
    if (g.savedKey !== latest.current.savedKey) {
      onPreview?.(null);
      return;
    }
    const css = clipPathCss(next);
    if (css === (typeof own === 'string' ? canonicalClipPath(own) : null)) onPreview?.(null);
    else commit(css);
  };
  const onHandleLost = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (gesture.current?.pointer === e.pointerId) cancel();
  };
  const onHandleKey = (handle: string) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!shownShape || gesture.current) return;
    const step = e.shiftKey ? 10 : 1;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (move) {
      e.preventDefault();
      commit(clipPathCss(nudgeClipHandle(shownShape, handle, move[0], move[1], ratio)));
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && shownShape.kind === 'polygon') {
      e.preventDefault();
      removePoint(Number(handle.slice(1)));
    }
  };

  const activeIndex = shownShape?.kind === 'polygon' && active && /^p\d+$/.test(active) ? Number(active.slice(1)) : null;
  const removePoint = (i: number) => {
    if (shownShape?.kind !== 'polygon' || shownShape.points.length <= MIN_POLYGON_POINTS) return;
    commit(clipPathCss(removePolygonPoint(shownShape, i)));
    const next = Math.min(i, shownShape.points.length - 2);
    setActive(`p${next}`);
    requestAnimationFrame(() => pad.current?.querySelector<HTMLElement>(`[data-handle="p${next}"]`)?.focus());
  };
  const addPoint = () => {
    if (shownShape?.kind !== 'polygon') return;
    const after = activeIndex ?? shownShape.points.length - 1;
    commit(clipPathCss(addPolygonPoint(shownShape, after)));
    setActive(`p${after + 1}`);
  };

  const ownCss = typeof own === 'string' ? canonicalClipPath(own) : null;
  // None turns off a shape showing through; with nothing beneath, it takes this one away.
  const chooseNone = () => commit(under !== undefined && shapeOf(under)?.kind !== 'none' ? 'none' : null);
  const noneChosen = set ? ownCss === 'none' : !shapeOf(under) || shapeOf(under)?.kind === 'none';

  const name = shownShape ? describeClipPath(clipPathCss(shownShape)) : unreadable ? 'Unreadable shape' : 'None';
  const handles = shownShape ? clipHandles(shownShape, ratio) : [];
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;
  const editorId = `${id}-editor`;

  return (
    <div className={`style-clip${set ? ' is-set' : ' is-inherited'}`}>
      <button
        type="button"
        className="style-clip-toggle"
        aria-expanded={open}
        aria-controls={editorId}
        aria-label={`${label}: ${name}${set ? '' : underText ? ` (${underText})` : ''}`}
        aria-describedby={describedBy}
        data-testid="style-clip-toggle"
        onClick={() => {
          if (open) cancel();
          setOpen(!open);
        }}
      >
        <ClipGlyph css={shownCss} />
        <span className="style-clip-name">{name}</span>
        <ChevronDown className="style-clip-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="style-clip-editor" id={editorId}>
          <div className="style-clip-presets" role="group" aria-label={`${label} presets`}>
            <button type="button" className="style-clip-preset" aria-pressed={noneChosen} onClick={chooseNone}>
              <ClipGlyph css={null} />
              <span>None</span>
            </button>
            {CLIP_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="style-clip-preset"
                aria-pressed={ownCss === p.value}
                onClick={() => commit(p.value)}
              >
                <ClipGlyph css={p.value} />
                <span>{p.label}</span>
              </button>
            ))}
          </div>
          {shownShape && shownShape.kind !== 'none' ? (
            <>
              <div
                ref={pad}
                className="style-clip-pad"
                style={{ '--clip-ratio': ratio } as CSSProperties}
                role="group"
                aria-label={`${label} handles`}
                aria-describedby={hintId}
              >
                <div className="style-clip-sample" style={{ clipPath: shownCss ?? undefined }} />
                {handles.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    data-handle={h.id}
                    className={`style-clip-handle${h.point ? ' is-point' : ''}${active === h.id ? ' is-active' : ''}`}
                    style={{ left: `${Math.min(100, Math.max(0, h.x))}%`, top: `${Math.min(100, Math.max(0, h.y))}%` }}
                    aria-label={`${h.name}, ${Math.round(h.x)}% across, ${Math.round(h.y)}% down`}
                    aria-describedby={hintId}
                    onFocus={() => setActive(h.id)}
                    onPointerDown={onHandleDown(h.id)}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={onHandleLost}
                    onLostPointerCapture={onHandleLost}
                    onKeyDown={onHandleKey(h.id)}
                  />
                ))}
              </div>
              <p className="style-clip-hint muted" id={hintId}>
                {shownShape.kind === 'polygon'
                  ? 'Drag a point, or move it with the arrow keys (Shift for bigger steps). Delete removes the chosen point.'
                  : 'Drag a handle, or move it with the arrow keys (Shift for bigger steps). Escape cancels a drag.'}
              </p>
              {shownShape.kind === 'polygon' && (
                <div className="style-clip-points">
                  <button type="button" className="btn sm" disabled={shownShape.points.length >= MAX_POLYGON_POINTS} onClick={addPoint}>
                    <Plus aria-hidden="true" />
                    Add point
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={shownShape.points.length <= MIN_POLYGON_POINTS}
                    onClick={() => removePoint(activeIndex ?? shownShape.points.length - 1)}
                  >
                    <Minus aria-hidden="true" />
                    {`Remove point ${(activeIndex ?? shownShape.points.length - 1) + 1}`}
                  </button>
                </div>
              )}
            </>
          ) : unreadable ? (
            <p className="style-clip-hint muted">The shape saved here can’t be drawn. Choose a preset, or correct its CSS below.</p>
          ) : null}
          <DraftInput
            className={`input sm style-input${set ? ' is-set' : ' is-inherited'}`}
            value={typeof own === 'string' ? own : ''}
            placeholder={shownCss ?? 'none'}
            ariaLabel={`${label} CSS value`}
            check={(t) => {
              const error = t.trim() ? clipPathError(t) : null;
              return error ? { message: error } : null;
            }}
            onProblem={(p) => setProblem(p?.message ?? null)}
            onCommit={(t) => {
              if (!t.trim()) return void commit(null);
              const css = canonicalClipPath(t);
              if (css === null) return false;
              commit(css);
            }}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
          />
          {problem && (
            <div className="field-error style-custom-error" id={problemId} role="alert">
              {problem} <span className="field-saved">Not saved.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
