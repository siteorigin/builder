import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Crop, FileSearch, ImageOff, RectangleHorizontal, RectangleVertical, RotateCcw, RotateCw, Undo2 } from 'lucide-react';
import type { AssetRecord } from '@shared/types';
import {
  CROP_SHAPES,
  MIN_CROP,
  cropHandles,
  dragRect,
  editSourceOf,
  fitRatio,
  nextTurn,
  roundRect,
  sameEdit,
  settleEdit,
  shapeCrop,
  turnRect,
  turnedSize,
  wholeRect,
  type CropHandle,
  type CropRect,
  type ImageEdit,
  type QuarterTurn,
  type Size
} from '@shared/image-edit';
import { assetUrl } from '@shared/model';
import { Modal, Segmented, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import './CropRotateDialog.css';

const HANDLE_NAMES: Record<Exclude<CropHandle, 'move'>, string> = {
  n: 'Top edge',
  s: 'Bottom edge',
  e: 'Right edge',
  w: 'Left edge',
  nw: 'Top left corner',
  ne: 'Top right corner',
  sw: 'Bottom left corner',
  se: 'Bottom right corner'
};

/** How tall the picture is drawn at most, in the dialog's pixels. */
const STAGE_MAX_HEIGHT = 440;
/** How far a small picture is enlarged at most: past this its pixels are blocks, not a picture. */
const MAX_ZOOM = 8;
/** From this enlargement on, the picture is drawn in its own pixels rather than smoothed, so a trim lands where it shows. */
const CRISP_ZOOM = 2;
/** The room around the picture, so the frame's corners and its focus ring never meet the stage's edge. */
const STAGE_PAD = 20;
/** The least height of the panel shown in the picture's place (loading, missing, no preview), in px. */
const OFF_MIN = 160;
/** About the widest the size shown while dragging gets ("1536 × 1024"), in px. */
const CHIP_WIDTH = 84;
/** Below this, in the dialog's pixels, an edge's handle would crowd its corners, so only the corners are offered. */
const EDGE_ROOM = 64;
/** Below this the corners' targets would overlap each other and the frame, so they sit outside it. */
const TIGHT = 48;

/** The edit an image has now, without its source: what the dialog starts from and compares against. */
export const currentEdit = (a: AssetRecord): ImageEdit | null =>
  a.edit ? { rotate: a.edit.rotate, ...(a.edit.crop ? { crop: { ...a.edit.crop } } : {}) } : null;

/** A quarter turn said the way the buttons say it: 270° is a quarter turn left. */
const turnWords = (rotate: QuarterTurn) =>
  rotate === 90 ? 'rotated 90° right' : rotate === 180 ? 'rotated 180°' : rotate === 270 ? 'rotated 90° left' : '';

/** A shape written the way it is held: 4:3 tall is 3:4. */
const shapeLabel = (label: string, tall: boolean) => (tall && label.includes(':') ? label.split(':').reverse().join(':') : label);

/** The ratio a shape held as `held` gives a picture of `size`. */
function ratioFor(held: { id: string; tall: boolean }, size: Size): number | null {
  const r = CROP_SHAPES.find((s) => s.id === held.id)?.ratio ?? null;
  if (r === 'source') return size.width / size.height;
  return r === null ? null : held.tall && r !== 1 ? 1 / r : r;
}

/** Whether a crop is its shape at the largest the picture allows (to the pixel): a shape picked, not a framing. */
function isLargest(crop: CropRect, ratio: number | null, size: Size): boolean {
  if (!ratio) return false;
  const most = fitRatio(wholeRect(size), ratio);
  return Math.abs(crop.width - most.width) <= 1 && Math.abs(crop.height - most.height) <= 1;
}

/** The shape a saved crop already has (to the pixel), so reopening it holds that shape again; otherwise Free. */
function shapeOf(crop: CropRect | undefined, size: Size): { id: string; tall: boolean } {
  if (!crop) return { id: 'free', tall: false };
  for (const s of CROP_SHAPES) {
    if (typeof s.ratio !== 'number') continue;
    for (const tall of s.ratio === 1 ? [false] : [false, true]) {
      const r = tall ? 1 / s.ratio : s.ratio;
      if (Math.abs(crop.width - crop.height * r) <= 0.5 * (1 + r)) return { id: s.id, tall };
    }
  }
  const own = size.width / size.height;
  if (Math.abs(crop.width - crop.height * own) <= 0.5 * (1 + own)) return { id: 'original', tall: false };
  return { id: 'free', tall: false };
}

/**
 * Crop and rotate a library image (#1932): its source (the picture it was added as) is shown rotated as the edit says,
 * with the crop drawn over it to drag, by its frame, edges and corners, nudge with the arrow keys, or set to the pixel
 * in the fields under it. A shape holds the crop to it. Apply sends the edit, made of the source again whatever was
 * shown before; Restore original shows the picture as it was added. Nothing changes until one of them is chosen.
 */
export function CropRotateDialog({
  asset,
  devUrl,
  busy,
  onApply,
  rebuild = false,
  onLocate,
  onClose
}: {
  asset: AssetRecord;
  devUrl: string | null;
  busy: boolean;
  onApply: (edit: ImageEdit | null) => void;
  /** The image's own file has gone: Apply makes it again, even with the crop it has. */
  rebuild?: boolean;
  /** Put back an edited image's original that has left the project folder: true once it is back. */
  onLocate?: () => Promise<boolean>;
  onClose: () => void;
}) {
  const hintId = useId();
  const offId = useId();
  const source = editSourceOf(asset);
  // Asked for again, past any cache, once a missing original has been put back.
  const [tries, setTries] = useState(0);
  const file = assetUrl(devUrl, source.file);
  const src = file && tries ? `${file}?v=${tries}` : file;
  const [locating, setLocating] = useState(false);
  const was = currentEdit(asset);
  const [rotate, setRotate] = useState<QuarterTurn>(was?.rotate ?? 0);
  const [crop, setCrop] = useState<CropRect>(was?.crop ?? wholeRect(turnedSize(source, was?.rotate ?? 0)));
  const [held] = useState(() => shapeOf(was?.crop, turnedSize(source, was?.rotate ?? 0)));
  const [shape, setShape] = useState(held.id);
  // The direction the shapes are held and listed in (true: taller than wide), once one is picked or a saved crop has
  // it; null follows the picture as it is rotated.
  const [tall, setTall] = useState<boolean | null>(() => {
    const size = turnedSize(source, was?.rotate ?? 0);
    const directed = held.id !== 'free' && held.id !== 'original' && held.id !== '1:1';
    return directed && held.tall !== size.height > size.width ? held.tall : null;
  });
  // The crop as the author last framed it by hand (null: the whole picture). A shape is fitted inside it, so trying
  // shapes never brings back what was cut away.
  const framed = useRef<CropRect | null>(
    was?.crop && !isLargest(was.crop, ratioFor(held, turnedSize(source, was.rotate)), turnedSize(source, was.rotate)) ? was.crop : null
  );
  /**
   * The framing after the crop changed from `from` to `to`, given the framing `base` from before: a resize is the
   * author's framing; a move carries the framing with it, still around the crop. Pure, so a state updater can call it.
   */
  const reframed = (base: CropRect | null, from: CropRect, to: CropRect, moved: boolean, bounds: Size): CropRect | null => {
    if (!moved) return to;
    if (!base) return null;
    const f = dragRect(base, 'move', to.x - from.x, to.y - from.y, bounds, null);
    const x = Math.min(Math.max(f.x, to.x + to.width - f.width), to.x);
    const y = Math.min(Math.max(f.y, to.y + to.height - f.height), to.y);
    return { ...f, x: Math.min(Math.max(0, x), bounds.width - f.width), y: Math.min(Math.max(0, y), bounds.height - f.height) };
  };
  // The part being dragged, while a drag lasts: the guides and the size show only then.
  const [active, setActive] = useState<CropHandle | null>(null);
  // The handle with the focus: it stays while focused, so a nudge past the size it would go at doesn't take it away.
  const [grip, setGrip] = useState<CropHandle | null>(null);
  // Whether the picture at `src` has loaded: a new address (the preview restarted, the original put back) loads again.
  const [load, setLoad] = useState<{ src: string | null; state: 'loading' | 'ok' | 'failed' }>({ src: null, state: 'loading' });
  const shown = load.src === src ? load.state : 'loading';
  const turned = turnedSize(source, rotate);
  const preset = CROP_SHAPES.find((s) => s.id === shape) ?? CROP_SHAPES[0];
  const directional = typeof preset.ratio === 'number' && preset.ratio !== 1;
  const ratioOf = (id: string, tall: boolean, size = turned): number | null => {
    const p = CROP_SHAPES.find((s) => s.id === id)?.ratio ?? null;
    if (p === 'source') return size.width / size.height;
    return p === null ? null : tall && p !== 1 ? 1 / p : p;
  };
  // The direction a shape has, held or chosen now: the one picked, else the picture's own (a tall photo crops tall).
  const way = tall ?? turned.height > turned.width;
  const ratio = ratioOf(shape, way);

  // The picture is drawn as large as the dialog allows, never wider than it nor taller than STAGE_MAX_HEIGHT, and a
  // small one no more than MAX_ZOOM times its size.
  const frame = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    // The width inside the frame's padding: the stage is drawn there.
    const inner = () => {
      const css = getComputedStyle(el);
      return Math.max(0, el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight));
    };
    setRoom(inner());
    const watch = new ResizeObserver(() => setRoom(inner()));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const scale = room > 0 ? Math.min(room / turned.width, STAGE_MAX_HEIGHT / turned.height, MAX_ZOOM) : 0;
  const stage = { width: turned.width * scale, height: turned.height * scale };
  // The picture's own box before it is rotated: rotated a quarter, its width becomes the stage's height.
  const quarter = rotate % 180 !== 0;
  const pic = quarter ? { width: stage.height, height: stage.width } : stage;
  const ready = shown === 'ok' && scale > 0;
  // Nothing on the picture can be changed while it is being applied, or while there is no picture to change.
  const locked = busy || !ready;

  // A drag keeps where it started, and the picture's size, scale and shape as they were then; Escape puts the crop back
  // there. One pointer at a time. A rotation, a shape, Start over or Apply ends it first, so it never mixes two
  // pictures' pixels.
  const gesture = useRef<{
    pointer: number;
    handle: CropHandle;
    start: CropRect;
    x: number;
    y: number;
    el: Element;
    scale: number;
    bounds: { width: number; height: number };
    ratio: number | null;
  } | null>(null);
  const escape = useRef<((e: KeyboardEvent) => void) | null>(null);
  const stopEscape = () => {
    if (escape.current) window.removeEventListener('keydown', escape.current, true);
    escape.current = null;
  };
  useEffect(() => stopEscape, []);
  // The crop's frame goes while the picture loads again (a new address): a drag on it ends with it.
  useEffect(() => {
    if (shown !== 'ok') finish();
  }, [shown]);
  const finish = () => {
    const g = gesture.current;
    // Cleared first, so the capture's release that follows finds no drag.
    gesture.current = null;
    stopEscape();
    setActive(null);
    if (g?.el.hasPointerCapture(g.pointer)) g.el.releasePointerCapture(g.pointer);
  };
  const begin = (handle: CropHandle) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || gesture.current || locked || (handle === 'move' && fills)) return;
    e.preventDefault();
    const el = e.currentTarget;
    // What is dragged takes the focus (drawn only for the keyboard), so the arrow keys carry on from the drag.
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    const start = crop;
    gesture.current = { pointer: e.pointerId, handle, start, x: e.clientX, y: e.clientY, el, scale, bounds: turned, ratio };
    setActive(handle);
    stopEscape();
    escape.current = (k) => {
      if (k.key !== 'Escape') return;
      // The drag ends where it began; the dialog stays open.
      k.preventDefault();
      k.stopPropagation();
      setCrop(start);
      finish();
    };
    window.addEventListener('keydown', escape.current, true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    setCrop(dragRect(g.start, g.handle, (e.clientX - g.x) / g.scale, (e.clientY - g.y) / g.scale, g.bounds, g.ratio));
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    const base = framed.current;
    setCrop((c) => ((framed.current = reframed(base, g.start, c, g.handle === 'move', g.bounds)), c));
    finish();
  };
  /** Arrow keys move the frame, or the edge or corner focused, one of the picture's pixels at a time (more with Shift). */
  const nudge = (handle: CropHandle) => (e: React.KeyboardEvent) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir || locked || gesture.current) return;
    e.preventDefault();
    // A handle's keys are its own: the frame it sits in would move as well.
    e.stopPropagation();
    // Shift is ten of the picture's pixels, or ten of the dialog's on a picture drawn smaller than its size.
    const step = e.shiftKey ? Math.max(10, Math.round(10 / scale)) : 1;
    const base = framed.current;
    setCrop((c) => {
      const next = dragRect(c, handle, dir[0] * step, dir[1] * step, turned, ratio);
      framed.current = reframed(base, c, next, handle === 'move', turned);
      return next;
    });
  };
  /** The fields under the picture: a size keeps the crop's top left corner (moving it in if it would run off), a position moves it. */
  const setField = (field: 'width' | 'height' | 'x' | 'y', value: number) => {
    finish();
    const base = framed.current;
    setCrop((c) => {
      const at = roundRect(c, turned);
      let next: CropRect;
      if (field === 'x' || field === 'y') {
        next = field === 'x' ? dragRect(at, 'move', value - at.x, 0, turned, ratio) : dragRect(at, 'move', 0, value - at.y, turned, ratio);
        framed.current = reframed(base, at, next, true, turned);
        return next;
      } else {
        // The size asked for, with the other side following a held shape; no bigger than the picture allows and no
        // smaller than the least crop. Then the crop moves in only as far as it has to.
        const wide = field === 'width';
        const want = Math.max(1, value);
        let width = wide ? want : ratio ? want * ratio : at.width;
        let height = wide ? (ratio ? want / ratio : at.height) : want;
        if (ratio) {
          // At least the least crop, at most the largest the shape allows: on a picture under the least crop, the largest.
          const most = fitRatio(wholeRect(turned), ratio);
          const k = Math.min(Math.max(1, MIN_CROP / width, MIN_CROP / height), most.width / width);
          width *= k;
          height *= k;
        } else {
          width = Math.min(Math.max(MIN_CROP, width), turned.width);
          height = Math.min(Math.max(MIN_CROP, height), turned.height);
        }
        next = {
          x: Math.max(0, Math.min(at.x, turned.width - width)),
          y: Math.max(0, Math.min(at.y, turned.height - height)),
          width,
          height
        };
      }
      framed.current = next;
      return next;
    });
  };

  const turn = (dir: 1 | -1) => {
    finish();
    setCrop((c) => turnRect(c, turned, dir));
    if (framed.current) framed.current = turnRect(framed.current, turned, dir);
    setRotate((r) => nextTurn(r, dir));
    // A held shape rotates with the picture: a wide crop rotated is a tall one. A direction that follows the picture
    // does that by itself, except on a square one, which has no direction to follow.
    // There, wide is what following it gives, so turned back it follows again.
    const square = turned.width === turned.height;
    if (directional && (tall !== null || square)) setTall(square && way ? null : !way);
  };
  const chooseShape = (id: string, tallNow = way) => {
    finish();
    setShape(id);
    const r = ratioOf(id, tallNow);
    if (!r) return;
    setCrop((c) => {
      const f = framed.current;
      if (!f) return shapeCrop(c, r, turned);
      const fit = fitRatio(f, r);
      const most = fitRatio(wholeRect(turned), r);
      const k = Math.min(Math.max(1, MIN_CROP / fit.width, MIN_CROP / fit.height), most.width / fit.width);
      const width = fit.width * k;
      const height = fit.height * k;
      const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
      let x = c.x + c.width / 2 - width / 2;
      let y = c.y + c.height / 2 - height / 2;
      if (width <= f.width) x = clamp(x, f.x, f.x + f.width - width);
      if (height <= f.height) y = clamp(y, f.y, f.y + f.height - height);
      return { x: clamp(x, 0, turned.width - width), y: clamp(y, 0, turned.height - height), width, height };
    });
  };
  /** Wide or Tall: a held shape takes it at once; otherwise the crop stays, and the shapes are listed that way. */
  const chooseWay = (next: boolean) => {
    // Home or End on the option already chosen is no pick: a direction following the picture goes on following it.
    if (next === way) return;
    setTall(next);
    if (directional) chooseShape(shape, next);
  };
  const reset = () => {
    finish();
    framed.current = null;
    setRotate(0);
    setCrop(wholeRect(source));
    setShape('free');
    setTall(null);
  };

  const shownRect = roundRect(crop, turned);
  const draft = settleEdit({ rotate, crop: shownRect }, source);
  const made = draft?.crop ?? turned;
  const changed = !sameEdit(draft, was) || (rebuild && !!draft);
  const canApply = !busy && changed && shown === 'ok';
  const box = { left: shownRect.x * scale, top: shownRect.y * scale, width: shownRect.width * scale, height: shownRect.height * scale };
  // An edge's own target needs room beside the corners' and, across the frame, room from the opposite edge's.
  const handles = cropHandles(ratio).filter(
    (h) =>
      h === active ||
      h === grip ||
      (h === 'n' || h === 's'
        ? box.width >= EDGE_ROOM && box.height >= TIGHT
        : h === 'e' || h === 'w'
          ? box.height >= EDGE_ROOM && box.width >= TIGHT
          : true)
  );
  const edges = handles.some((h) => h.length === 1);
  const tight = box.width < TIGHT || box.height < TIGHT;
  // The size while dragging: inside the frame when it fits there, else below it or above it, and never off the stage.
  const padY = STAGE_PAD + Math.max(0, OFF_MIN - stage.height) / 2;
  const centre = box.left + box.width / 2;
  const chip = {
    place:
      box.height >= 64 && box.width >= CHIP_WIDTH + 24
        ? ''
        : stage.height - box.top - box.height + padY >= 40
          ? ' below'
          : box.top + padY >= 40
            ? ' above'
            : '',
    shift: Math.min(Math.max(centre, CHIP_WIDTH / 2 - STAGE_PAD), stage.width - CHIP_WIDTH / 2 + STAGE_PAD) - centre
  };
  // With the crop over the whole picture there is nowhere to move it.
  const fills = shownRect.width === turned.width && shownRect.height === turned.height;
  // The hint's wording is settled between drags, so it never reflows under the pointer.
  const hintFills = useRef(fills);
  if (!active) hintFills.current = fills;
  const whole = rotate === 0 && shape === 'free' && tall === null && !settleEdit({ rotate: 0, crop: shownRect }, source);

  // What the crop makes, said once it settles rather than at every step of a drag or a held key.
  const [said, setSaid] = useState('');
  const settled = `${made.width} by ${made.height} pixels${draft?.crop ? `, ${shownRect.x} from the left and ${shownRect.y} from the top` : ''}${rotate ? `, ${turnWords(rotate).replace('°', ' degrees')}` : ''}`;
  const last = useRef(settled);
  useEffect(() => {
    if (active || !ready || settled === last.current) return;
    const t = setTimeout(() => {
      last.current = settled;
      setSaid(`Crop ${settled}`);
    }, 500);
    return () => clearTimeout(t);
  }, [settled, active, ready]);
  // Which of the footer's actions is being carried out, so its own button shows it.
  const [pending, setPending] = useState<'apply' | 'restore' | null>(null);

  // When the control with the focus goes (Locate, once the picture is back; Locate disabled while its chooser is open),
  // the focus goes to what is there now: the first tool, or Locate again. A control the author chose keeps it.
  const body = useRef<HTMLDivElement>(null);
  const firstTool = useRef<HTMLButtonElement>(null);
  const locate = useRef<HTMLButtonElement>(null);
  const lost = () => !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
  useEffect(() => {
    if (ready && lost()) firstTool.current?.focus();
  }, [ready]);
  useEffect(() => {
    if (!locating && shown === 'failed' && lost()) locate.current?.focus();
  }, [locating, shown]);

  const status = !draft
    ? 'The whole picture, as it was added'
    : [
        !changed && was ? 'As it is now' : null,
        ratio
          ? shape === 'original'
            ? 'Original shape'
            : shapeLabel(preset.label, way)
          : draft.crop
            ? `${(made.width / made.height).toFixed(2).replace(/\.?0+$/, '')}:1`
            : null,
        rotate ? turnWords(rotate) : null,
        `from the ${source.width} × ${source.height} original`
      ]
        .filter((t): t is string => !!t)
        .map((t, i) => (i && /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t))
        .join(', ')
        .replace(/^./, (c) => c.toUpperCase());
  const name = asset.name.trim();

  return (
    <Modal
      wide
      title={name ? `Crop and rotate “${name}”` : 'Crop and rotate image'}
      icon={<Crop aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      dismissOnBackdrop={false}
      describedBy={ready ? hintId : offId}
      footer={
        <>
          {was && (
            <Tooltip
              state={
                busy
                  ? undefined
                  : shown === 'failed'
                    ? 'Locate the original first'
                    : 'Shows the picture as it was added, everywhere it is used'
              }
              side="top"
            >
              <button
                className="btn"
                disabled={busy || shown === 'failed'}
                onClick={() => (finish(), setPending('restore'), onApply(null))}
              >
                {busy && pending === 'restore' ? <Spinner decorative /> : <Undo2 />} Restore original
              </button>
            </Tooltip>
          )}
          <span className="spacer" />
          <button className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <Tooltip state={canApply ? 'Changes the picture everywhere it is used' : undefined} side="top">
            <button className="btn btn-primary" disabled={!canApply} onClick={() => (finish(), setPending('apply'), onApply(draft))}>
              {busy && pending !== 'restore' && <Spinner decorative />} Apply
            </button>
          </Tooltip>
        </>
      }
    >
      <div ref={body} className="crop-dialog">
        <div className="crop-dialog-tools" role="group" aria-label="Rotate and shape">
          <Tooltip label="Rotate left" state="A quarter turn anticlockwise">
            <button ref={firstTool} className="icon-btn" aria-label="Rotate left" disabled={locked} onClick={() => turn(-1)}>
              <RotateCcw />
            </button>
          </Tooltip>
          <Tooltip label="Rotate right" state="A quarter turn clockwise">
            <button className="icon-btn" aria-label="Rotate right" disabled={locked} onClick={() => turn(1)}>
              <RotateCw />
            </button>
          </Tooltip>
          <span className="crop-dialog-sep" aria-hidden="true" />
          <div className="crop-dialog-shapes">
            <Segmented
              label="Crop shape"
              value={shape}
              onChange={(id) => chooseShape(id)}
              options={CROP_SHAPES.map((s) => ({
                value: s.id,
                label: typeof s.ratio === 'number' && s.ratio !== 1 ? shapeLabel(s.label, way) : s.label,
                disabled: locked,
                title: locked
                  ? undefined
                  : s.ratio === null
                    ? 'Any shape'
                    : s.ratio === 'source'
                      ? 'The picture’s own shape'
                      : s.ratio === 1
                        ? 'Square'
                        : `${shapeLabel(s.label, way)}, ${way ? 'taller than wide' : 'wider than tall'}`
              }))}
            />
            <Segmented
              label="Shape’s direction"
              value={way ? 'tall' : 'wide'}
              onChange={(v) => chooseWay(v === 'tall')}
              options={[
                {
                  value: 'wide',
                  icon: <RectangleHorizontal />,
                  label: 'Wide',
                  disabled: locked,
                  title: locked ? undefined : `${directional ? preset.label : 'Shapes'}, wider than tall`
                },
                {
                  value: 'tall',
                  icon: <RectangleVertical />,
                  label: 'Tall',
                  disabled: locked,
                  title: locked ? undefined : `${directional ? shapeLabel(preset.label, true) : 'Shapes'}, taller than wide`
                }
              ]}
            />
          </div>
          <span className="grow" />
          <Tooltip state="The whole picture again: not rotated, not cropped, any shape">
            <button className="btn btn-sm btn-ghost" disabled={locked || whole} onClick={reset}>
              Start over
            </button>
          </Tooltip>
        </div>
        <div
          ref={frame}
          className="crop-dialog-frame"
          style={stage.height ? { minHeight: Math.max(stage.height, OFF_MIN) + STAGE_PAD * 2 } : undefined}
        >
          {!ready && (
            <div className="crop-dialog-off" id={offId}>
              {!src ? (
                <>
                  <Spinner decorative />
                  <p>Waiting for the site preview to start. The picture appears here as soon as it’s running.</p>
                </>
              ) : shown === 'failed' ? (
                <>
                  <ImageOff aria-hidden="true" />
                  <p>The original picture couldn’t be shown. It may be missing from the project folder.</p>
                  {onLocate && (
                    <button
                      ref={locate}
                      className="btn btn-sm"
                      autoFocus
                      disabled={busy || locating}
                      onClick={() => {
                        // One at a time; once it is back, the picture is asked for again, past any cache.
                        setLocating(true);
                        void onLocate()
                          .then((back) => back && setTries((n) => n + 1))
                          .finally(() => setLocating(false));
                      }}
                    >
                      {locating ? <Spinner decorative /> : <FileSearch />} Locate the original…
                    </button>
                  )}
                </>
              ) : (
                <p className="crop-dialog-loading">
                  <Spinner decorative /> Loading the original…
                </p>
              )}
            </div>
          )}
          {src && shown !== 'failed' && (
            <div
              className={`crop-dialog-stage${ready ? '' : ' is-loading'}`}
              // The picture and its crop handles are placed by its own left and top, whichever way the editor reads (#4564).
              dir="ltr"
              style={{ width: stage.width, height: stage.height }}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
              onPointerCancel={onPointerEnd}
              onLostPointerCapture={onPointerEnd}
            >
              {/* The picture and the shade over what the crop leaves out are clipped to the picture; the crop's handles
                  are not, so one on the picture's edge keeps its whole target. */}
              <div className="crop-dialog-picture">
                <img
                  src={src}
                  alt=""
                  draggable={false}
                  onLoad={() => setLoad({ src, state: 'ok' })}
                  onError={() => setLoad({ src, state: 'failed' })}
                  style={{
                    width: pic.width,
                    height: pic.height,
                    left: (stage.width - pic.width) / 2,
                    top: (stage.height - pic.height) / 2,
                    transform: `rotate(${rotate}deg)`,
                    imageRendering: scale >= CRISP_ZOOM ? 'pixelated' : undefined
                  }}
                />
                {ready && <span className="crop-dialog-shade" style={box} />}
              </div>
              {ready && (
                <div
                  className={`crop-dialog-crop${tight ? ' tight' : ''}${fills ? ' fills' : ''}`}
                  style={box}
                  tabIndex={busy ? -1 : 0}
                  role="group"
                  aria-label="Crop frame"
                  aria-describedby={hintId}
                  aria-disabled={busy || undefined}
                  data-active={active ? '' : undefined}
                  onPointerDown={begin('move')}
                  onKeyDown={nudge('move')}
                >
                  <span className="crop-dialog-thirds" aria-hidden="true" />
                  {!busy && handles.map((h) => <span key={`m-${h}`} className={`crop-dialog-mark m-${h}`} aria-hidden="true" />)}
                  {!busy &&
                    handles.map((h) => (
                      <button
                        key={h}
                        type="button"
                        className={`crop-dialog-handle h-${h}`}
                        aria-label={HANDLE_NAMES[h as Exclude<CropHandle, 'move'>]}
                        data-active={active === h ? '' : undefined}
                        onPointerDown={begin(h)}
                        onKeyDown={nudge(h)}
                        onFocus={() => setGrip(h)}
                        onBlur={() => setGrip((g) => (g === h ? null : g))}
                      />
                    ))}
                  {active && (
                    <span className={`crop-dialog-chip${chip.place}`} style={{ left: `calc(50% + ${chip.shift}px)` }} aria-hidden="true">
                      {made.width} × {made.height}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="crop-dialog-bar">
          <div className="crop-dialog-fields" role="group" aria-label="Crop in pixels">
            <CropField mark="W" name="Width in pixels" value={shownRect.width} disabled={locked} onCommit={(n) => setField('width', n)} />
            <span className="crop-dialog-times" aria-hidden="true">
              ×
            </span>
            <CropField
              mark="H"
              name="Height in pixels"
              value={shownRect.height}
              disabled={locked}
              onCommit={(n) => setField('height', n)}
            />
            <span className="crop-dialog-sep" aria-hidden="true" />
            <CropField
              mark="X"
              name="Left, in pixels from the picture’s left edge"
              value={shownRect.x}
              disabled={locked}
              onCommit={(n) => setField('x', n)}
            />
            <CropField
              mark="Y"
              name="Top, in pixels from the picture’s top edge"
              value={shownRect.y}
              disabled={locked}
              onCommit={(n) => setField('y', n)}
            />
          </div>
          <p className="crop-dialog-status">{status}</p>
        </div>
        <p className="crop-dialog-hint" id={hintId} hidden={!ready}>
          {hintFills.current
            ? `Drag ${edges ? 'a corner or edge' : 'a corner'} in to crop.`
            : `Drag the frame to move it, or ${edges ? 'a corner or edge' : 'a corner'} to resize.`}{' '}
          Arrow keys nudge it a pixel at a time (Shift for more). Apply changes the picture everywhere it’s used; the original is always
          kept.
        </p>
        <span className="sr-only" aria-live="polite">
          {busy
            ? pending === 'restore'
              ? 'Restoring the original'
              : 'Applying the crop'
            : !src
              ? 'Waiting for the site preview to start'
              : shown === 'failed'
                ? 'The original picture couldn’t be shown'
                : said}
        </span>
      </div>
    </Modal>
  );
}

/** One of the crop's numbers, typed: kept as typed until Enter or leaving the field; the arrow keys step it at once. */
function CropField({
  mark,
  name,
  value,
  disabled,
  onCommit
}: {
  mark: string;
  name: string;
  value: number;
  disabled: boolean;
  onCommit: (n: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const commit = () => {
    if (typed === null) return;
    const n = Math.round(Number(typed));
    setTyped(null);
    if (typed.trim() !== '' && Number.isFinite(n)) onCommit(n);
  };
  return (
    <label className="crop-dialog-field">
      <span className="crop-dialog-mark-key" aria-hidden="true">
        {mark}
      </span>
      <Tooltip label={name}>
        <input
          className="crop-dialog-input"
          type="number"
          inputMode="numeric"
          aria-label={name}
          min={0}
          step={1}
          disabled={disabled}
          value={typed ?? String(value)}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape' && typed !== null) {
              // Escape takes the typing back; a second one closes the dialog.
              e.preventDefault();
              e.stopPropagation();
              setTyped(null);
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const from = typed !== null && Number.isFinite(Number(typed)) && typed.trim() !== '' ? Math.round(Number(typed)) : value;
              setTyped(null);
              onCommit(from + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
            }
          }}
        />
      </Tooltip>
    </label>
  );
}
