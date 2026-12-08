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
import { selectedRatio, stylePartKey, useOverlay, useStore } from '../store';

/** The sample's shape when the canvas has no box to measure, and the widest and tallest it is drawn. */
const FALLBACK_RATIO = 4 / 3;
const clampRatio = (r: number) => Math.min(10, Math.max(1 / 10, r));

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
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
  /** Show a shape on the canvas before it is saved; null takes it off, the drag that showed it called off. */
  onPreview?: (v: StyleValue | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const pad = useRef<HTMLDivElement>(null);
  // The box the shape is drawn on: a code placement's part chosen in Style, Part, as measured on its own; else the
  // selection's first box.
  const marked = useStore((s) => s.stylePart);
  const markedKey = marked ? stylePartKey(marked.selection, marked.part) : null;
  const measured = useOverlay((o) => {
    if (!markedKey) return selectedRatio(o);
    const b = o.stylePart?.key === markedKey ? o.stylePart.boxes[0] : undefined;
    return b && b.width > 0 && b.height > 0 ? b.width / b.height : null;
  });
  const ratio = clampRatio(measured ?? FALLBACK_RATIO);
  const revision = useStore((s) => s.snapshot?.revision ?? 0);

  // What was sent and has not come back as the saved value yet, oldest first ('' for the rule removed): the next change
  // is made to the newest, so two made before the first save lands both hold.
  const savedKey = JSON.stringify(value ?? null);
  const sent = useRef<Array<{ text: string; landed?: boolean }>>([]);
  /** Whether a save of this control's is still on its way, rather than saved and waiting only to be shown. */
  const sending = () => sent.current.some((e) => !e.landed);
  const savedText = value === undefined ? '' : typeof value === 'string' ? value : null;
  const [pending, setPending] = useState<string | null>(null);

  // The shape being dragged, before it is saved.
  const [draft, setDraft] = useState<ClipShape | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const own = pending !== null ? pending || undefined : value;
  const ownShape = shapeOf(own);
  const shownShape = draft ?? ownShape ?? (own === undefined ? shapeOf(under) : null);
  const shownCss = shownShape ? clipPathCss(shownShape) : null;
  const set = own !== undefined;
  const unreadable = set && !ownShape;

  /**
   * Retire what was sent up to the last send of `text`, now saved. Whether one was: a value saved elsewhere retires
   * everything, as nothing sent here is still on its way to it.
   */
  const retire = (text: string | null): boolean => {
    let at = -1;
    for (let i = sent.current.length - 1; i >= 0 && at < 0; i--) if (sent.current[i].text === text) at = i;
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1)?.text ?? null);
    return at >= 0;
  };
  /**
   * Save a shape (null takes the rule away), made only to the project as it was at `expectedRevision` when given.
   * `onRefused` runs when the project refuses it.
   */
  const commit = (next: string | null, expectedRevision?: number, onRefused?: () => void) => {
    // An unreadable value is compared as it is written, so choosing to remove it still saves.
    const current = own === undefined ? null : typeof own === 'string' ? (canonicalClipPath(own) ?? own) : undefined;
    if (next === current) return;
    const entry: { text: string; landed?: boolean } = { text: next ?? '' };
    sent.current.push(entry);
    setPending(entry.text);
    const refused = () => {
      const at = sent.current.indexOf(entry);
      if (at >= 0) {
        sent.current.splice(at, 1);
        setPending(sent.current.at(-1)?.text ?? null);
      }
      onRefused?.();
    };
    void Promise.resolve(onSet(next, expectedRevision)).then((r) => {
      if (r === null) return refused();
      entry.landed = true;
      // Saved, though the value shown may not change (sent back to what it already was): retired here then.
      if (sent.current.includes(entry) && latest.current.savedText === entry.text) retire(entry.text);
    }, refused);
  };

  // The drag under way: which pointer and handle, the sample's box, where the pointer took the handle, and the saved
  // value and revision at its start.
  const gesture = useRef<{
    pointer: number;
    handle: string;
    rect: DOMRect;
    offset: { x: number; y: number };
    from: ClipShape;
    savedKey: string;
    /** The project the drag's save applies to. */
    revision: number;
    moved: boolean;
    /** Whether it showed a step on the canvas, which calling it off takes away. */
    shown: boolean;
    el: HTMLElement;
  } | null>(null);
  const frame = useRef(0);
  const unlisten = useRef<(() => void) | null>(null);
  const latest = useRef({ savedKey, savedText, onPreview });
  latest.current = { savedKey, savedText, onPreview };

  /** End the drag's listeners and frame; what it showed is the caller's to keep or take away. */
  const finish = () => {
    gesture.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    unlisten.current?.();
    unlisten.current = null;
    setDraft(null);
  };
  /** Stop the drag without saving it: its listeners, its frame and any step it showed on the canvas all go. */
  const cancel = () => {
    const g = gesture.current;
    if (!g) return;
    finish();
    if (g.el.hasPointerCapture(g.pointer)) g.el.releasePointerCapture(g.pointer);
    if (g.shown) latest.current.onPreview?.(null);
  };
  useEffect(() => cancel, []);
  // A save coming back retires what was sent up to it. A drag begins only with nothing of this control's on its way, so
  // any value saved under one (an undo, another window) is someone else's, and calls the drag off.
  useEffect(() => {
    retire(savedText);
    if (gesture.current && gesture.current.savedKey !== savedKey) cancel();
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const at = (g: { rect: DOMRect; offset: { x: number; y: number } }, e: { clientX: number; clientY: number }) => ({
    x: ((e.clientX - g.rect.left) / g.rect.width) * 100 + g.offset.x,
    y: ((e.clientY - g.rect.top) / g.rect.height) * 100 + g.offset.y
  });

  const onHandleDown = (handle: string) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || gesture.current || !shownShape || !pad.current) return;
    e.preventDefault();
    const el = e.currentTarget;
    // Focus first: leaving the CSS field saves what was typed there. Then not while a save of this control's is on its
    // way (that one, a nudge, a preset): the drag starts from the project as saved, so its own save can be refused if
    // another change lands first.
    el.focus();
    if (sending()) return;
    el.setPointerCapture(e.pointerId);
    const rect = pad.current.getBoundingClientRect();
    // Where the handle really is, which may be past the sample's edge where it is drawn: the drag moves it from there,
    // so taking hold of it never makes it jump.
    const h = clipHandles(shownShape, ratio).find((c) => c.id === handle);
    const pointer = { x: ((e.clientX - rect.left) / rect.width) * 100, y: ((e.clientY - rect.top) / rect.height) * 100 };
    gesture.current = {
      pointer: e.pointerId,
      handle,
      rect,
      offset: h ? { x: h.x - pointer.x, y: h.y - pointer.y } : { x: 0, y: 0 },
      from: shownShape,
      savedKey,
      revision,
      moved: false,
      shown: false,
      el
    };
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
    g.from = moveClipHandle(g.from, g.handle, p.x, p.y, ratio);
    g.moved = true;
    setDraft(g.from);
    // One step shown on the canvas per frame, however fast the pointer moves.
    if (onPreview && !frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (gesture.current !== g) return;
        g.shown = true;
        onPreview(clipPathCss(g.from));
      });
  };
  const onHandleUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    // Cleared first, so the capture's release that follows finds no drag to cancel.
    finish();
    // A handle pressed and let go without moving changes nothing (a fitted circle stays fitted).
    if (!g.moved) return;
    const next = moveClipHandle(g.from, g.handle, at(g, e).x, at(g, e).y, ratio);
    const css = clipPathCss(next);
    // The value changed under the drag, or it ends where it began: nothing to save, and nothing left showing.
    if (g.savedKey !== latest.current.savedKey || css === (typeof own === 'string' ? canonicalClipPath(own) : null)) {
      if (g.shown) onPreview?.(null);
      return;
    }
    // Made only to the project as it was when the drag began (another window's change meanwhile refuses it). A refused
    // save takes the step the drag showed off the canvas, unless a newer drag or save of this control's shows its own.
    commit(css, g.revision, () => {
      if (g.shown && !gesture.current && !sending()) latest.current.onPreview?.(null);
    });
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

  // The chosen point, while the polygon still has it.
  const chosen = shownShape?.kind === 'polygon' && active && /^p\d+$/.test(active) ? Number(active.slice(1)) : null;
  const activeIndex = chosen !== null && shownShape?.kind === 'polygon' && chosen < shownShape.points.length ? chosen : null;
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
          if (open) {
            cancel();
            setProblem(null);
          }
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
