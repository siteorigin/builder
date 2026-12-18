/**
 * What a frame does to a picture, for the image library's preview of how a photo will fit (#6782): the part of it the
 * frame keeps, and the sentence that says so. Pure, so the wording is checked without a renderer.
 */
import type { AssetRecord } from './types';

/** All the preview needs of a picture: its size, when the library knows it. */
type Sized = Pick<AssetRecord, 'width' | 'height'>;
import { FOCUS_CENTER, coverCrop, cropAxis, type FocalPoint } from './focus';

/** The picture's own shape (width over height), when the library knows its size. */
export const ratioOf = (a: Sized): number | null => (a.width && a.height && a.width > 0 && a.height > 0 ? a.width / a.height : null);

/**
 * What a frame of `frame` shape (width over height) does to the picture: the part it keeps, as fractions of the whole,
 * and which way it cuts (none when the shapes match). Null with no frame to measure, or for a picture whose size is
 * unknown.
 */
export function frameCrop(a: Sized, frame: number | null, focus: FocalPoint = FOCUS_CENTER) {
  const source = ratioOf(a);
  if (frame === null || source === null) return null;
  const axis = cropAxis(source, frame);
  return { axis, keep: axis ? coverCrop(source, frame, focus) : { x: 0, y: 0, w: 1, h: 1 } };
}

/** One sentence on what the frame keeps, as the preview shows it. */
export function fitNote(a: Sized, frame: number | null, framed: boolean, focus?: FocalPoint): string {
  if (!framed) return 'Shown whole across the post.';
  const crop = frameCrop(a, frame, focus);
  if (!crop) return 'Shown whole. How much the page crops it depends on the section’s design.';
  if (!crop.axis) return 'The frame shows all of it.';
  // Which edges go, as the focus places the window: one side only when the window reaches the other.
  const wide = crop.axis === 'x';
  const share = Math.round((wide ? crop.keep.w : crop.keep.h) * 100);
  const before = wide ? crop.keep.x : crop.keep.y;
  const after = 1 - before - (wide ? crop.keep.w : crop.keep.h);
  const [first, second] = wide ? ['left', 'right'] : ['top', 'bottom'];
  if (before < 0.005) return `The frame keeps the ${first} ${share}% of it and cuts off the shaded ${second}.`;
  if (after < 0.005) return `The frame keeps the ${second} ${share}% of it and cuts off the shaded ${first}.`;
  return wide
    ? `The frame keeps ${share}% of its width and cuts off the shaded sides.`
    : `The frame keeps ${share}% of its height and cuts off the shaded top and bottom.`;
}
