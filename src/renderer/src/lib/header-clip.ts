/** Keeping the canvas's outlines of the page's own elements, and the hovered element's name, off the site's header
 *  (#1315). Boxes in the overlay, in screen pixels from the page's top left; `headers` are the shared header's boxes
 *  where the page shows them now (one that stays in view has the page's elements scroll under it). */
import type { AddBox } from './add-place';

/** The headers' area as boxes that never overlap one another: one horizontal band between each pair of edges any of
 *  them has, cut at each run of headers across it. Two header boxes that overlap cover their shared part once. */
export function headerArea(headers: AddBox[]): AddBox[] {
  const hs = headers.filter((r) => r.width > 0 && r.height > 0);
  const ys = [...new Set(hs.flatMap((r) => [r.top, r.top + r.height]))].sort((a, b) => a - b);
  const out: AddBox[] = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    const top = ys[i];
    const bottom = ys[i + 1];
    const runs = hs
      .filter((r) => r.top <= top && r.top + r.height >= bottom)
      .map((r) => [r.left, r.left + r.width])
      .sort((a, b) => a[0] - b[0]);
    let run: number[] | null = null;
    for (const [l, r] of runs) {
      if (run && l <= run[1]) run[1] = Math.max(run[1], r);
      else {
        if (run) out.push({ left: run[0], top, width: run[1] - run[0], height: bottom - top });
        run = [l, r];
      }
    }
    if (run) out.push({ left: run[0], top, width: run[1] - run[0], height: bottom - top });
  }
  return out;
}

/**
 * A clip-path for a box of the overlay at `origin` that leaves out the headers' area, so nothing it draws (its outline,
 * an outer ring, its name above or below it) is drawn on the header, however far outside the box; undefined without a
 * header in view. In the box's own pixels.
 */
export function headerClip(headers: AddBox[], origin: { left: number; top: number } = { left: 0, top: 0 }): string | undefined {
  const area = headerArea(headers).map((r) => ({ ...r, left: r.left - origin.left, top: r.top - origin.top }));
  if (!area.length) return undefined;
  const n = (v: number) => String(Math.round(v * 100) / 100);
  // Past every hole, however far down a long page the box is: a hole outside the plane would be filled instead.
  const far =
    100000 +
    Math.ceil(
      Math.max(...area.flatMap((r) => [Math.abs(r.left), Math.abs(r.top), Math.abs(r.left + r.width), Math.abs(r.top + r.height)]))
    );
  // The whole plane, with each part of the headers cut out of it: the parts never overlap, so evenodd leaves each out.
  const holes = area.map((r) => `M${n(r.left)} ${n(r.top)}H${n(r.left + r.width)}V${n(r.top + r.height)}H${n(r.left)}Z`).join('');
  return `path(evenodd, "M${-far} ${-far}H${far}V${far}H${-far}Z${holes}")`;
}

/** Whether a site element (its measured description's context) is in the shared header, at any depth of placement. */
export const inHeader = (ctx: string | null | undefined) => typeof ctx === 'string' && ctx.split('|')[0] === 'shell:header';

const crosses = (left: number, width: number, top: number, bottom: number, headers: AddBox[]) =>
  headers.some((r) => r.left < left + width && r.left + r.width > left && r.top < bottom && r.top + r.height > top);

/** The top of the part of `b` that shows: below the page's top and below every header across it there. Each header
 *  is passed once, so one stacked right under another is passed too. */
export function shownTop(b: AddBox, headers: AddBox[]): number {
  let y = Math.max(b.top, 0);
  let ahead = headers.filter((r) => r.left < b.left + b.width && r.left + r.width > b.left);
  for (
    let over = ahead.filter((r) => r.top <= y && r.top + r.height > y);
    over.length;
    over = ahead.filter((r) => r.top <= y && r.top + r.height > y)
  ) {
    y = Math.max(...over.map((r) => r.top + r.height));
    ahead = ahead.filter((r) => !over.includes(r));
  }
  return y;
}

/** The hovered element's name: inside its box (`top` from the box's top: 1 when it hangs from the box's top edge), above it, below it, or not shown. */
export type TagPlace = { at: 'inside'; top: number } | { at: 'above' } | { at: 'below' } | null;

/** The name's height, and how far it keeps from an edge it sits inside. */
export const TAG_H = 20;
const TAG_INSET = 4;
/** The widest a name is taken to be when looking for a header in its way: the box's own width at the least. */
const TAG_W = 220;

/**
 * Where the hovered element's name goes. A tall container (`tall`) carries it inside its top left, kept in view below
 * the page's top and any header its top has scrolled under, and drops it once less than 30px of the box shows there. A
 * short element has it above, or below where there is no room above (at the page's top, or under a header), or inside
 * below the header where neither side is clear; with no room anywhere, or nothing of the box showing, it has none.
 * `right`: the name is anchored to the box's right edge (near the page's right edge).
 */
export function tagPlace(b: AddBox, tall: boolean, headers: AddBox[], right = false): TagPlace {
  const shown = shownTop(b, headers);
  const bottom = b.top + b.height;
  const w = Math.max(b.width, TAG_W);
  const left = right ? b.left + b.width - w : b.left;
  // With the box's top in view the name hangs from it, on its 1px-inset keyline; kept in view under a header or the
  // page's top, it stands a little clear of that edge.
  const top = shown > b.top ? shown - b.top + TAG_INSET : 1;
  const inside = (): TagPlace => (bottom - shown >= TAG_H + TAG_INSET * 2 ? { at: 'inside', top } : null);
  if (tall) return bottom > shown + 30 ? { at: 'inside', top } : null;
  // Wholly under the header, or out of the page (a box with no height, below the page's top and clear of the header, keeps its name).
  if (bottom <= 0 || bottom < shown || (bottom === shown && b.height > 0)) return null;
  if (b.top >= 24 && !crosses(left, w, b.top - 19, b.top + 1, headers)) return { at: 'above' };
  if (!crosses(left, w, bottom - 1, bottom + 19, headers)) return { at: 'below' };
  return inside();
}

/** A side of an element its name can stand outside on: `right`, anchored to the element's right edge. */
export type TagSide = { at: 'above' | 'below'; right: boolean };

/** The widest a name standing outside its element is drawn on that side: what the page's view leaves it there. */
export const outsideRoom = (b: AddBox, right: boolean, frameWidth: number) =>
  Math.max(48, (right ? Math.min(b.left + b.width, frameWidth) : frameWidth - Math.max(b.left, 0)) - 2);

/**
 * Where a name that stands outside its element goes when `placed` would cover some of what is around it (`nearby`, the
 * page's text and pictures, #4940): the other end of the same edge, then either end of the other edge, whichever first
 * covers nothing, keeps on the page, keeps off the headers and is not under a control (`controls`, the Add buttons,
 * which are drawn over it). With none clear it stays where it was. `width`: the name's own width, cut on each side to
 * the room there; `frame`: the page's view.
 */
export function tagBeside(
  b: AddBox,
  width: number,
  placed: TagSide,
  frame: { width: number; height: number },
  headers: AddBox[],
  nearby: AddBox[],
  controls: AddBox[] = []
): TagSide {
  /** The name's box on that side, as the canvas draws it: 1px in from the element's edge, 2px over its outline. */
  const box = ({ at, right }: TagSide): AddBox => {
    const w = Math.min(width, outsideRoom(b, right, frame.width));
    return {
      left: right ? Math.min(b.left + b.width, frame.width) - 1 - w : Math.max(b.left + 1, 1),
      top: at === 'above' ? b.top + 2 - TAG_H : b.top + b.height - 2,
      width: w,
      height: TAG_H
    };
  };
  // More than a pixel into it: boxes that only touch cover nothing.
  const covers = (t: AddBox, what: AddBox[]) => crosses(t.left + 1, t.width - 2, t.top + 1, t.top + t.height - 1, what);
  if (!covers(box(placed), nearby)) return placed;
  const other = placed.at === 'above' ? 'below' : 'above';
  const sides: TagSide[] = [
    { at: placed.at, right: !placed.right },
    { at: other, right: placed.right },
    { at: other, right: !placed.right }
  ];
  const found = sides.find((side) => {
    const t = box(side);
    if (side.at === 'above' && b.top < 24) return false;
    if (t.left < 0 || t.left + t.width > frame.width || t.top < 0 || t.top + t.height > frame.height) return false;
    return !crosses(t.left, t.width, t.top, t.top + t.height, headers) && !covers(t, nearby) && !covers(t, controls);
  });
  return found ?? placed;
}

/**
 * Where the name a tall container carries inside it goes when its usual corner (`top` from the box's top, at its left,
 * or its right with `right`) would cover the container's own words or pictures (`within`): that edge's other corner,
 * then either corner of the foot of the part that shows, whichever first covers nothing, keeps clear of the headers and
 * of a control drawn over it. With none clear, null: the outline stands without its name. `width`: the name's own
 * width, cut to the room inside the box; `frame`: the page's view.
 */
export function tagInside(
  b: AddBox,
  width: number,
  place: { top: number; right: boolean },
  frame: { width: number; height: number },
  headers: AddBox[],
  within: AddBox[],
  controls: AddBox[] = []
): { top: number; right: boolean } | null {
  const span = Math.min(b.left + b.width, frame.width) - Math.max(b.left, 0) - 2;
  const w = Math.min(width, span);
  const box = (top: number, right: boolean): AddBox => ({
    left: right ? Math.min(b.left + b.width, frame.width) - 1 - w : Math.max(b.left + 1, 1),
    top: b.top + top,
    width: w,
    height: TAG_H
  });
  const covers = (t: AddBox, what: AddBox[]) => crosses(t.left + 1, t.width - 2, t.top + 1, t.top + t.height - 1, what);
  // The foot of the part that shows, the name standing a little clear of it; only when it is below the top's corners.
  const foot = Math.min(b.top + b.height, frame.height) - b.top - TAG_H - TAG_INSET;
  const spots = [
    { top: place.top, right: place.right },
    { top: place.top, right: !place.right },
    ...(foot > place.top + TAG_H
      ? [
          { top: foot, right: place.right },
          { top: foot, right: !place.right }
        ]
      : [])
  ];
  return (
    spots.find((s, i) => {
      const t = box(s.top, s.right);
      if (t.left < 0 || t.left + t.width > frame.width) return false;
      // The usual corner already keeps off the headers (tagPlace); the others are checked here.
      if (i > 0 && crosses(t.left, t.width, t.top, t.top + t.height, headers)) return false;
      return !covers(t, within) && !covers(t, controls);
    }) ?? null
  );
}
