import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Crop, FileSearch, RectangleHorizontal, RectangleVertical, RotateCcw, RotateCw, Undo2 } from 'lucide-react';
import type { AssetRecord } from '@shared/types';
import { CROP_SHAPES, cropHandles, dragRect, editSourceOf, nextTurn, roundRect, sameEdit, settleEdit, shapeCrop, turnRect, turnedSize, wholeRect, type CropHandle, type CropRect, type ImageEdit, type QuarterTurn } from '@shared/image-edit';
import { assetUrl } from '../lib/model';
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

/** The edit an image has now, without its source: what the dialog starts from and compares against. */
export const currentEdit = (a: AssetRecord): ImageEdit | null => (a.edit ? { rotate: a.edit.rotate, ...(a.edit.crop ? { crop: { ...a.edit.crop } } : {}) } : null);

/**
 * Crop and turn a library image (#1932): its source (the picture it was added as) is shown turned as the edit says,
 * with the crop drawn over it to drag, by its box, edges and corners, or move with the arrow keys. A shape holds the
 * crop to it. Apply sends the edit, made of the source again whatever was shown before; Restore original shows the
 * picture as it was added. Nothing changes until one of them is chosen.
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
  const source = editSourceOf(asset);
  // Asked for again, past any cache, once a missing original has been put back.
  const [tries, setTries] = useState(0);
  const file = assetUrl(devUrl, source.file);
  const src = file && tries ? `${file}?v=${tries}` : file;
  const [locating, setLocating] = useState(false);
  const was = currentEdit(asset);
  const [rotate, setRotate] = useState<QuarterTurn>(was?.rotate ?? 0);
  const [crop, setCrop] = useState<CropRect>(was?.crop ?? wholeRect(turnedSize(source, was?.rotate ?? 0)));
  const [shape, setShape] = useState('free');
  const [portrait, setPortrait] = useState(false);
  // Whether the picture at `src` has loaded: a new address (the preview restarted, the original put back) loads again.
  const [load, setLoad] = useState<{ src: string | null; state: 'loading' | 'ok' | 'failed' }>({ src: null, state: 'loading' });
  const shown = load.src === src ? load.state : 'loading';
  const turned = turnedSize(source, rotate);
  const preset = CROP_SHAPES.find((s) => s.id === shape) ?? CROP_SHAPES[0];
  const ratioOf = (id: string, tall: boolean, size = turned): number | null => {
    const p = CROP_SHAPES.find((s) => s.id === id)?.ratio ?? null;
    if (p === 'source') return size.width / size.height;
    return p === null ? null : tall && p !== 1 ? 1 / p : p;
  };
  const ratio = ratioOf(shape, portrait);

  // The picture is drawn as large as the dialog allows, never wider than it nor taller than STAGE_MAX_HEIGHT.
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
  const scale = room > 0 ? Math.min(room / turned.width, STAGE_MAX_HEIGHT / turned.height) : 0;
  const stage = { width: turned.width * scale, height: turned.height * scale };
  // The picture's own box before it is turned: turned a quarter, its width becomes the stage's height.
  const quarter = rotate % 180 !== 0;
  const pic = quarter ? { width: stage.height, height: stage.width } : stage;

  // A drag keeps where it started, and the picture's size, scale and shape as they were then; Escape puts the crop back
  // there. One pointer at a time. A turn, a shape, Reset or Apply ends it first, so it never mixes two pictures' pixels.
  const gesture = useRef<{ pointer: number; handle: CropHandle; start: CropRect; x: number; y: number; el: Element; scale: number; bounds: { width: number; height: number }; ratio: number | null } | null>(null);
  const escape = useRef<((e: KeyboardEvent) => void) | null>(null);
  const stopEscape = () => {
    if (escape.current) window.removeEventListener('keydown', escape.current, true);
    escape.current = null;
  };
  useEffect(() => stopEscape, []);
  // The crop's box goes while the picture loads again (a new address): a drag on it ends with it.
  useEffect(() => {
    if (shown !== 'ok') finish();
  }, [shown]);
  const finish = () => {
    const g = gesture.current;
    // Cleared first, so the capture's release that follows finds no drag.
    gesture.current = null;
    stopEscape();
    if (g?.el.hasPointerCapture(g.pointer)) g.el.releasePointerCapture(g.pointer);
  };
  const begin = (handle: CropHandle) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || gesture.current || busy || !scale) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const start = crop;
    gesture.current = { pointer: e.pointerId, handle, start, x: e.clientX, y: e.clientY, el, scale, bounds: turned, ratio };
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
    if (gesture.current?.pointer === e.pointerId) finish();
  };
  /** Arrow keys move the box, or the edge or corner focused, a pixel of the dialog at a time (ten with Shift). */
  const nudge = (handle: CropHandle) => (e: React.KeyboardEvent) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir || busy || !scale || gesture.current) return;
    e.preventDefault();
    // A handle's keys are its own: the box it sits in would move as well.
    e.stopPropagation();
    const step = Math.max(1, Math.round((e.shiftKey ? 10 : 1) / scale));
    setCrop((c) => dragRect(c, handle, dir[0] * step, dir[1] * step, turned, ratio));
  };

  const turn = (dir: 1 | -1) => {
    finish();
    setCrop((c) => turnRect(c, turned, dir));
    setRotate((r) => nextTurn(r, dir));
    // A held shape turns with the picture: a wide crop turned is a tall one.
    if (typeof preset.ratio === 'number' && preset.ratio !== 1) setPortrait((p) => !p);
  };
  const chooseShape = (id: string, tall = portrait) => {
    finish();
    setShape(id);
    setPortrait(tall);
    const r = ratioOf(id, tall);
    if (r) setCrop((c) => shapeCrop(c, r, turned));
  };
  const reset = () => {
    finish();
    setRotate(0);
    setCrop(wholeRect(source));
    setShape('free');
    setPortrait(false);
  };

  const draft = settleEdit({ rotate, crop: roundRect(crop, turned) }, source);
  const made = draft?.crop ?? turned;
  const changed = !sameEdit(draft, was) || (rebuild && !!draft);
  const handles = cropHandles(ratio);
  const box = { left: crop.x * scale, top: crop.y * scale, width: crop.width * scale, height: crop.height * scale };

  return (
    <Modal
      wide
      title={`Crop and rotate ${asset.name.trim() || 'image'}`}
      icon={<Crop aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      dismissOnBackdrop={false}
      describedBy={hintId}
      footer={
        <>
          {was && (
            <Tooltip state="Shows the picture as it was added, everywhere it is used" side="top">
              <button className="btn" disabled={busy} onClick={() => (finish(), onApply(null))}>
                <Undo2 /> Restore original
              </button>
            </Tooltip>
          )}
          <span className="spacer" />
          <button className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !changed || shown !== 'ok'} onClick={() => (finish(), onApply(draft))}>
            {busy && <Spinner decorative />} Apply
          </button>
        </>
      }
    >
      <div className="crop-dialog">
        <div className="crop-dialog-tools" role="group" aria-label="Turn and shape">
          <Tooltip state="A quarter turn anticlockwise">
            <button className="btn btn-sm" disabled={busy} onClick={() => turn(-1)}>
              <RotateCcw /> Rotate left
            </button>
          </Tooltip>
          <Tooltip state="A quarter turn clockwise">
            <button className="btn btn-sm" disabled={busy} onClick={() => turn(1)}>
              <RotateCw /> Rotate right
            </button>
          </Tooltip>
          <span className="crop-dialog-sep" aria-hidden="true" />
          <Segmented
            label="Crop shape"
            value={shape}
            onChange={(id) => chooseShape(id)}
            options={CROP_SHAPES.map((s) => ({ value: s.id, label: s.label, disabled: busy, title: s.ratio === null ? 'Any shape' : s.ratio === 'source' ? 'The picture’s own shape' : s.ratio === 1 ? 'Square' : `${s.label}, ${portrait ? 'tall' : 'wide'}` }))}
          />
          {typeof preset.ratio === 'number' && preset.ratio !== 1 && (
            <Segmented
              label="Shape’s direction"
              value={portrait ? 'tall' : 'wide'}
              onChange={(v) => chooseShape(shape, v === 'tall')}
              options={[
                { value: 'wide', icon: <RectangleHorizontal />, label: 'Wide', disabled: busy, title: `${preset.label}, wider than tall` },
                { value: 'tall', icon: <RectangleVertical />, label: 'Tall', disabled: busy, title: `${preset.label}, taller than wide` }
              ]}
            />
          )}
          <span className="grow" />
          <Tooltip state="Starts again from the whole picture, unturned">
            <button className="btn btn-sm btn-ghost" disabled={busy || (rotate === 0 && shape === 'free' && !settleEdit({ rotate: 0, crop: roundRect(crop, turned) }, source))} onClick={reset}>
              Reset
            </button>
          </Tooltip>
        </div>
        <div ref={frame} className="crop-dialog-frame">
          {!src ? (
            <p className="crop-dialog-off">The picture appears once the site preview is running.</p>
          ) : shown === 'failed' ? (
            <div className="crop-dialog-off">
              <p>The original picture couldn’t be shown. It may be missing from the project folder.</p>
              {onLocate && (
                <button
                  className="btn btn-sm"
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
            </div>
          ) : null}
          {src && shown !== 'failed' && (
            <div className="crop-dialog-stage" style={{ width: stage.width, height: stage.height }} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onLostPointerCapture={onPointerEnd}>
              {/* The picture and the shade over what the crop leaves out are clipped to the picture; the crop's handles
                  are not, so one on the picture's edge keeps its whole target. */}
              <div className="crop-dialog-picture">
                <img
                  src={src}
                  alt=""
                  draggable={false}
                  onLoad={() => setLoad({ src, state: 'ok' })}
                  onError={() => setLoad({ src, state: 'failed' })}
                  style={{ width: pic.width, height: pic.height, left: (stage.width - pic.width) / 2, top: (stage.height - pic.height) / 2, transform: `rotate(${rotate}deg)` }}
                />
                {shown === 'ok' && scale > 0 && <span className="crop-dialog-shade" style={box} />}
              </div>
              {shown === 'ok' && scale > 0 && (
                <div className="crop-dialog-crop" style={box} tabIndex={0} role="group" aria-label={`Crop, ${made.width} by ${made.height} pixels`} aria-describedby={hintId} onPointerDown={begin('move')} onKeyDown={nudge('move')}>
                  <span className="crop-dialog-thirds" aria-hidden="true" />
                  {handles.map((h) => (
                    <button key={h} type="button" className={`crop-dialog-handle h-${h}`} aria-label={HANDLE_NAMES[h as Exclude<CropHandle, 'move'>]} disabled={busy} onPointerDown={begin(h)} onKeyDown={nudge(h)} />
                  ))}
                </div>
              )}
            </div>
          )}
          {src && shown === 'loading' && (
            <span className="crop-dialog-loading">
              <Spinner decorative /> Loading the original…
            </span>
          )}
        </div>
        <p className="crop-dialog-size" aria-live="polite">
          {made.width} × {made.height} px{draft ? ` from the ${source.width} × ${source.height} original` : ' · the original as it was added'}
        </p>
        <p className="crop-dialog-hint" id={hintId}>
          Drag the box or its edges, or use the arrow keys (Shift for bigger steps). The original is kept, so you can change the crop or restore it at any time; every place the image is used shows the result.
        </p>
      </div>
    </Modal>
  );
}
