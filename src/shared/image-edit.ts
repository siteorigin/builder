/**
 * Cropping and turning a library image in Assets (#1932). The picture as it was added stays in the project as the
 * edit's source, and the file every use shows is made from it: turned clockwise by a quarter turn or more, then cut to
 * the crop. The crop is in whole pixels of the source as it is turned (what the author sees while cropping), so
 * changing the edit or going back to the source never works from a copy of a copy.
 */

import type { AssetEditSource, AssetRecord } from './types';

export type QuarterTurn = 0 | 90 | 180 | 270;

export interface Size {
  width: number;
  height: number;
}

/** A rectangle of the turned picture, in its pixels from its top left corner. */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How the picture shown is made from the source: turned clockwise by `rotate` degrees, then cut to `crop`. */
export interface ImageEdit {
  rotate: QuarterTurn;
  /** Left out: the whole turned picture. */
  crop?: CropRect;
}

/** The shapes a crop can be held to, as the editor offers them; `ratio` null is a free crop, 'source' the picture's own. */
export const CROP_SHAPES: ReadonlyArray<{ id: string; label: string; ratio: number | null | 'source' }> = [
  { id: 'free', label: 'Free', ratio: null },
  { id: 'original', label: 'Original', ratio: 'source' },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 }
];

/** The smallest side a crop may have, in the picture's pixels: smaller is no picture a page could use. */
export const MIN_CROP = 16;

/** The picture a library image's edits are made from: the source its edit kept, or before any edit its own file. */
export const editSourceOf = (a: Pick<AssetRecord, 'file' | 'mime' | 'bytes' | 'hash' | 'width' | 'height' | 'edit'>): AssetEditSource =>
  a.edit?.source
    ? { ...a.edit.source }
    : { file: a.file, mime: a.mime, bytes: a.bytes, hash: a.hash, width: a.width ?? 0, height: a.height ?? 0 };

export const isQuarterTurn = (n: unknown): n is QuarterTurn => n === 0 || n === 90 || n === 180 || n === 270;

/** A turn a quarter further clockwise (`dir` 1) or anticlockwise (-1). */
export const nextTurn = (rotate: QuarterTurn, dir: 1 | -1): QuarterTurn => ((rotate + dir * 90 + 360) % 360) as QuarterTurn;

/** The size of a picture once turned. */
export const turnedSize = (s: Size, rotate: QuarterTurn): Size =>
  rotate % 180 ? { width: s.height, height: s.width } : { width: s.width, height: s.height };

/** The whole of a picture of `size`, as a crop. */
export const wholeRect = (size: Size): CropRect => ({ x: 0, y: 0, width: size.width, height: size.height });

/**
 * The same part of the picture once it is turned a quarter further clockwise (`dir` 1) or anticlockwise (-1). `size`
 * is the picture's size before that turn.
 */
export function turnRect(r: CropRect, size: Size, dir: 1 | -1): CropRect {
  return dir === 1
    ? { x: size.height - r.y - r.height, y: r.x, width: r.height, height: r.width }
    : { x: r.y, y: size.width - r.x - r.width, width: r.height, height: r.width };
}

const sameRect = (a: CropRect, b: CropRect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * A crop held inside the picture and to whole pixels, each side at least one pixel and at most the picture's. Its size
 * is rounded first, then its place, so moving a crop never changes its size.
 */
export function roundRect(r: CropRect, bounds: Size): CropRect {
  const axis = (at: number, length: number, limit: number) => {
    const size = Math.min(Math.max(1, Math.round(length)), Math.max(1, limit));
    return [Math.min(Math.max(0, Math.round(at)), Math.max(0, limit - size)), size] as const;
  };
  const [x, width] = axis(r.x, r.width, bounds.width);
  const [y, height] = axis(r.y, r.height, bounds.height);
  return { x, y, width, height };
}

/** An edit as it arrives from outside (IPC): one of whole numbers and a quarter turn, null for none, undefined when it is no edit at all. */
export function parseImageEdit(v: unknown): ImageEdit | null | undefined {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return undefined;
  const { rotate, crop } = v as { rotate?: unknown; crop?: unknown };
  if (!isQuarterTurn(rotate)) return undefined;
  if (crop === undefined) return { rotate };
  if (!crop || typeof crop !== 'object') return undefined;
  const { x, y, width, height } = crop as Record<string, unknown>;
  const whole = [x, y, width, height].every((n) => Number.isSafeInteger(n) && (n as number) >= 0);
  return whole ? { rotate, crop: { x: x as number, y: y as number, width: width as number, height: height as number } } : undefined;
}

/** Why `edit` can't be made of a source picture of `source` size, or null when it can. */
export function editProblem(edit: ImageEdit, source: Size): string | null {
  if (!isQuarterTurn(edit.rotate)) return 'An image can only be turned by a quarter turn at a time.';
  if (!edit.crop) return null;
  const c = edit.crop;
  const turned = turnedSize(source, edit.rotate);
  if (![c.x, c.y, c.width, c.height].every(Number.isInteger)) return 'A crop is made of whole pixels.';
  if (c.x < 0 || c.y < 0 || c.width < 1 || c.height < 1 || c.x + c.width > turned.width || c.y + c.height > turned.height)
    return 'The crop goes outside the picture.';
  return null;
}

/** An edit as it is stored: a crop of the whole picture is no crop. Null when the edit leaves the source as it is. */
export function settleEdit(edit: ImageEdit, source: Size): ImageEdit | null {
  const whole = edit.crop && sameRect(edit.crop, wholeRect(turnedSize(source, edit.rotate)));
  const crop = edit.crop && !whole ? { x: edit.crop.x, y: edit.crop.y, width: edit.crop.width, height: edit.crop.height } : undefined;
  if (!edit.rotate && !crop) return null;
  return { rotate: edit.rotate, ...(crop ? { crop } : {}) };
}

/**
 * An edit made on a source of size `from`, as it applies to a new source of size `to` (#4640): a turn alone applies to
 * any picture, and a crop to one of the same shape, scaled to its size so it cuts the same part of the picture. Null
 * when the crop no longer fits: the new picture is another shape, or the crop would come out smaller than MIN_CROP.
 * The result is settled (settleEdit), so a crop that now covers the whole picture is no crop.
 */
export function fitEdit(edit: ImageEdit, from: Size, to: Size): { edit: ImageEdit | null } | null {
  if (!isQuarterTurn(edit.rotate) || !(to.width > 0 && to.height > 0)) return null;
  if (!edit.crop) return { edit: settleEdit(edit, to) };
  if (!(from.width > 0 && from.height > 0)) return null;
  const was = turnedSize(from, edit.rotate);
  const now = turnedSize(to, edit.rotate);
  const kx = now.width / was.width;
  const ky = now.height / was.height;
  // The same shape: one side, scaled as the other is, lands within a pixel of it (either way round, as an export rounds
  // its shorter side). Another shape is no fit.
  if (Math.abs(was.height * kx - now.height) > 1 && Math.abs(was.width * ky - now.width) > 1) return null;
  const c = edit.crop;
  // Its edges are scaled, then rounded, so the crop never takes in a pixel past where it ended.
  const [x0, x1] = [Math.round(c.x * kx), Math.round((c.x + c.width) * kx)];
  const [y0, y1] = [Math.round(c.y * ky), Math.round((c.y + c.height) * ky)];
  const crop = roundRect({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, now);
  if (crop.width < Math.min(MIN_CROP, c.width) || crop.height < Math.min(MIN_CROP, c.height)) return null;
  const fitted = { rotate: edit.rotate, crop };
  return editProblem(fitted, to) ? null : { edit: settleEdit(fitted, to) };
}

/** Whether two edits make the same picture (null and undefined being none). */
export function sameEdit(a: ImageEdit | null | undefined, b: ImageEdit | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.rotate !== b.rotate) return false;
  return a.crop && b.crop ? sameRect(a.crop, b.crop) : !a.crop && !b.crop;
}

/**
 * The largest crop of `ratio` (width over height) inside `within`, centred on it. Used when a shape is chosen: the
 * part of the picture already chosen stays in the middle.
 */
export function fitRatio(within: CropRect, ratio: number): CropRect {
  const width = Math.min(within.width, within.height * ratio);
  const height = width / ratio;
  return { x: within.x + (within.width - width) / 2, y: within.y + (within.height - height) / 2, width, height };
}

/**
 * The crop when a shape is chosen: the largest of that shape the picture holds, centred where the crop was as far as
 * the picture allows, so the part already chosen stays in view and the author drags it smaller from there.
 */
export function shapeCrop(crop: CropRect, ratio: number, bounds: Size): CropRect {
  const largest = fitRatio(wholeRect(bounds), ratio);
  const x = Math.min(Math.max(0, crop.x + crop.width / 2 - largest.width / 2), bounds.width - largest.width);
  const y = Math.min(Math.max(0, crop.y + crop.height / 2 - largest.height / 2), bounds.height - largest.height);
  return { x, y, width: largest.width, height: largest.height };
}

/** The parts of a crop that can be dragged: the whole of it, an edge, or a corner (by compass point). */
export type CropHandle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** The handles that can be dragged: with a shape held, only the corners resize, so the shape is always kept. */
export const cropHandles = (ratio: number | null): CropHandle[] =>
  ratio ? ['nw', 'ne', 'sw', 'se'] : ['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se'];

/**
 * The crop after `handle` of `start` is dragged by `dx`, `dy` (in the picture's pixels), held inside `bounds` and no
 * smaller than `min` on a side (or the picture, when it is smaller). Moving keeps the size; an edge or corner keeps the
 * opposite one where it is. With `ratio`, a corner keeps that shape, following whichever way the pointer went further.
 */
export function dragRect(
  start: CropRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  bounds: Size,
  ratio: number | null,
  min = MIN_CROP
): CropRect {
  if (handle === 'move') {
    const x = Math.min(Math.max(0, start.x + dx), bounds.width - start.width);
    const y = Math.min(Math.max(0, start.y + dy), bounds.height - start.height);
    return { ...start, x, y };
  }
  const east = handle.includes('e');
  const west = handle.includes('w');
  const south = handle.includes('s');
  const north = handle.includes('n');
  const minW = Math.min(min, bounds.width);
  const minH = Math.min(min, bounds.height);
  // The edges that stay where they are, and how far the moving ones may go.
  const left = start.x;
  const right = start.x + start.width;
  const top = start.y;
  const bottom = start.y + start.height;
  let width = east ? start.width + dx : west ? start.width - dx : start.width;
  let height = south ? start.height + dy : north ? start.height - dy : start.height;
  const maxW = east ? bounds.width - left : west ? right : start.width;
  const maxH = south ? bounds.height - top : north ? bottom : start.height;
  if (ratio && (east || west) && (north || south)) {
    // The shape is kept: the side the pointer moved further (in the shape's terms) leads, in or out, and both are held
    // inside the picture.
    if (Math.abs(height - start.height) * ratio > Math.abs(width - start.width)) width = height * ratio;
    width = Math.min(width, maxW, maxH * ratio);
    width = Math.max(width, minW, minH * ratio);
    // A picture too small for the smallest crop of this shape keeps what fits.
    width = Math.min(width, maxW, maxH * ratio);
    height = width / ratio;
  } else {
    width = Math.min(Math.max(width, minW), maxW);
    height = Math.min(Math.max(height, minH), maxH);
  }
  return { x: west ? right - width : left, y: north ? bottom - height : top, width, height };
}

/**
 * A point of a picture, as fractions (0 to 1) across and down it, once the picture is turned clockwise by `rotate`.
 */
function turnPoint(u: number, v: number, rotate: QuarterTurn): [number, number] {
  switch (rotate) {
    case 90:
      return [1 - v, u];
    case 180:
      return [1 - u, 1 - v];
    case 270:
      return [v, 1 - u];
    default:
      return [u, v];
  }
}

/**
 * Where a point of the picture one edit shows (fractions across and down it) sits in the picture another edit shows,
 * both made from a source of `source` size (null being the source as it is). The point is followed through the
 * source, so the same part of the picture stays under it; one the new crop leaves out lands beyond 0 or 1.
 */
export function editedPoint(
  px: number,
  py: number,
  from: ImageEdit | null | undefined,
  to: ImageEdit | null | undefined,
  source: Size
): [number, number] {
  const frame = (e: ImageEdit | null | undefined) => {
    const rotate = e?.rotate ?? 0;
    const turned = turnedSize(source, rotate);
    return { rotate, turned, crop: e?.crop ?? wholeRect(turned) };
  };
  const a = frame(from);
  const b = frame(to);
  // Into the source, as fractions of it: across the old crop of the old turned picture, then turned back.
  const [su, sv] = turnPoint(
    (a.crop.x + px * a.crop.width) / a.turned.width,
    (a.crop.y + py * a.crop.height) / a.turned.height,
    ((360 - a.rotate) % 360) as QuarterTurn
  );
  // Then turned as the new edit turns it, and across its crop.
  const [tu, tv] = turnPoint(su, sv, b.rotate);
  return [(tu * b.turned.width - b.crop.x) / b.crop.width, (tv * b.turned.height - b.crop.y) / b.crop.height];
}
