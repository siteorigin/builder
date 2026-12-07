import type { ProjectState, ResponsiveScope, StyleValue } from '@shared/types';
import { CONTAINER_SCOPES } from '@shared/types';
import { cascadeStyles, pairSidesOverridden } from '@shared/styles';
import type { CollapseRelation, FrameCollapse, FrameSpacing } from './payload';
import { customSets, type SpacingBox, type SpacingSide, type SpacingTarget } from './spacing-drag';
import { targetLayers } from './layout-drag';

/**
 * The padding or margin row the Style panel has under the pointer or keyboard focus (#4512), so the canvas can mark the
 * sides it sets on the selected box with their sizes. Only the inspector's rows for the selected element's own styles
 * say so: a part's or a design's padding is not the selected box's.
 */
let entries: Array<{ prop: string; by: 'pointer' | 'focus' }> = [];
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((f) => f());
};

/**
 * Say a spacing row is under the pointer or holds keyboard focus; the returned function takes it back. The latest row
 * the pointer is on wins, and then the latest with focus, so leaving one row for another never clears the other's.
 */
export function showSpacingHint(prop: string, by: 'pointer' | 'focus' = 'pointer'): () => void {
  const entry = { prop, by };
  entries = [...entries, entry];
  changed();
  return () => {
    if (!entries.includes(entry)) return;
    entries = entries.filter((e) => e !== entry);
    changed();
  };
}

/** The row the canvas marks now, or null. */
export const spacingHint = (): string | null =>
  (entries.findLast((e) => e.by === 'pointer') ?? entries.findLast((e) => e.by === 'focus'))?.prop ?? null;
export function subscribeSpacingHint(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}
export const spacingHintVersion = () => version;

type Logical = 'blockStart' | 'blockEnd' | 'inlineStart' | 'inlineEnd';
const PROP: Record<SpacingBox, Record<Logical, string>> = {
  padding: {
    blockStart: 'paddingBlockStart',
    blockEnd: 'paddingBlockEnd',
    inlineStart: 'paddingInlineStart',
    inlineEnd: 'paddingInlineEnd'
  },
  margin: {
    blockStart: 'marginBlockStart',
    blockEnd: 'marginBlockEnd',
    inlineStart: 'marginInlineStart',
    inlineEnd: 'marginInlineEnd'
  }
};
/** The Style panel's spacing rows, each with the sides it sets and the pair a side falls back to. */
const ROWS: Record<string, { box: SpacingBox; sides: Logical[]; pair: string | null }> = {
  paddingBlock: { box: 'padding', sides: ['blockStart', 'blockEnd'], pair: 'paddingBlock' },
  paddingInline: { box: 'padding', sides: ['inlineStart', 'inlineEnd'], pair: 'paddingInline' },
  paddingBlockStart: { box: 'padding', sides: ['blockStart'], pair: 'paddingBlock' },
  paddingBlockEnd: { box: 'padding', sides: ['blockEnd'], pair: 'paddingBlock' },
  paddingInlineStart: { box: 'padding', sides: ['inlineStart'], pair: 'paddingInline' },
  paddingInlineEnd: { box: 'padding', sides: ['inlineEnd'], pair: 'paddingInline' },
  marginBlockStart: { box: 'margin', sides: ['blockStart'], pair: null },
  marginBlockEnd: { box: 'margin', sides: ['blockEnd'], pair: null },
  // Placement (margin-inline: auto) sets both inline margins, and beats a side's own value where it is written later.
  marginInlineStart: { box: 'margin', sides: ['inlineStart'], pair: 'marginInline' },
  marginInlineEnd: { box: 'margin', sides: ['inlineEnd'], pair: 'marginInline' }
};

/** Whether a Style panel row sets padding or margin, and so marks its sides on the canvas. */
export const isSpacingRow = (prop: string) => Object.hasOwn(ROWS, prop);

export interface HintSide {
  box: SpacingBox;
  side: SpacingSide;
  /** The styles whose value the side shows: its own, then its pair's. */
  properties: string[];
  /** The CSS names Custom CSS could set it with: the shorthand, its axis and its own logical name. */
  css: string[];
}

/** The physical sides a spacing row sets, on a box written left to right or (`rtl`) right to left. */
export function hintSides(prop: string, rtl: boolean): HintSide[] {
  const row = Object.hasOwn(ROWS, prop) ? ROWS[prop] : null;
  if (!row) return [];
  const physical: Record<Logical, SpacingSide> = {
    blockStart: 'top',
    blockEnd: 'bottom',
    inlineStart: rtl ? 'right' : 'left',
    inlineEnd: rtl ? 'left' : 'right'
  };
  const kebab = (l: Logical) => l.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  return row.sides.map((l) => ({
    box: row.box,
    side: physical[l],
    properties: [PROP[row.box][l], ...(row.pair ? [row.pair] : [])],
    css: [row.box, `${row.box}-${l.startsWith('block') ? 'block' : 'inline'}`, `${row.box}-${kebab(l)}`]
  }));
}

export type Rect = { left: number; top: number; width: number; height: number };

/**
 * One side's band on screen: its padding inside the border, or its margin outside the border box (a negative margin
 * drawn over the box, where it pulls its neighbour in). `box` is the selected border box in overlay pixels; the
 * page's sizes are in its own pixels, at zoom `z`.
 */
export function hintBand(box: Rect, spacing: Pick<FrameSpacing, 'padding' | 'border' | 'margin'>, z: number, s: HintSide): Rect {
  const { padding: pd, border: bd, margin: mg } = spacing;
  if (s.box === 'margin') {
    const m = mg[s.side] * z;
    const out = Math.max(0, m);
    const back = Math.min(0, m);
    if (s.side === 'top') return { left: box.left, width: box.width, top: box.top - out, height: Math.abs(m) };
    if (s.side === 'bottom') return { left: box.left, width: box.width, top: box.top + box.height + back, height: Math.abs(m) };
    if (s.side === 'left') return { top: box.top, height: box.height, left: box.left - out, width: Math.abs(m) };
    return { top: box.top, height: box.height, left: box.left + box.width + back, width: Math.abs(m) };
  }
  const innerW = Math.max(0, box.width - (bd.left + bd.right) * z);
  const innerH = Math.max(0, box.height - (bd.top + bd.bottom) * z);
  const p = pd[s.side] * z;
  if (s.side === 'top') return { left: box.left + bd.left * z, top: box.top + bd.top * z, width: innerW, height: p };
  if (s.side === 'bottom') return { left: box.left + bd.left * z, top: box.top + box.height - bd.bottom * z - p, width: innerW, height: p };
  if (s.side === 'left') return { left: box.left + bd.left * z, top: box.top + bd.top * z, width: p, height: innerH };
  return { left: box.left + box.width - bd.right * z - p, top: box.top + bd.top * z, width: p, height: innerH };
}

/**
 * The larger margin a side collapses into (#4513), when it is a vertical margin that does: then the page shows none of
 * it, and the canvas marks its edge rather than drawing a band as deep as it.
 */
export function hintCollapse(spacing: Pick<FrameSpacing, 'collapse'>, s: Pick<HintSide, 'box' | 'side'>): FrameCollapse | null {
  if (s.box !== 'margin' || (s.side !== 'top' && s.side !== 'bottom')) return null;
  return spacing.collapse?.[s.side] ?? null;
}

/** Where a collapsed margin is marked: along the selected border box's edge on its side, with no depth. */
export function collapseEdge(box: Rect, side: 'top' | 'bottom'): Rect {
  return { left: box.left, width: box.width, top: side === 'top' ? box.top : box.top + box.height, height: 0 };
}

/** The box whose margin wins, as the tag names it: by its name where the editor knows it, else by where it stands. */
const NAMED: Record<Exclude<CollapseRelation, 'self'>, (name: string) => string> = {
  parent: (n) => `its parent ${n}`,
  ancestor: (n) => `${n} around it`,
  child: (n) => `${n} inside it`,
  descendant: (n) => `${n} inside it`,
  previous: (n) => `${n} above`,
  above: (n) => `${n} above`,
  next: (n) => `${n} below`,
  below: (n) => `${n} below`
};
const PLAIN: Record<Exclude<CollapseRelation, 'self' | 'child'>, string> = {
  parent: 'its parent',
  ancestor: 'an element around it',
  descendant: 'an element inside it',
  previous: 'the element above',
  above: 'an element above',
  next: 'the element below',
  below: 'an element below'
};

/** What a collapsed margin's tag says: which margin it collapses with, and how large that one is. */
export function collapseText(c: FrameCollapse, name: string | null): string {
  const margin = `${Math.round(c.px)}px ${c.side} margin`;
  if (c.relation === 'self') return `Collapses with its own ${margin}`;
  const who = name
    ? NAMED[c.relation](name)
    : c.relation === 'child'
      ? c.side === 'top'
        ? 'its first child'
        : 'its last child'
      : PLAIN[c.relation];
  return `Collapses with the ${margin} of ${who}`;
}

/** What the canvas shows of the page, from the overlay's origin. */
export type Clip = { left: number; top: number; right: number; bottom: number };

/** A band cut to what the canvas shows of the page. A side with no size is kept as the edge it sits on. Null when none
 *  of it is on screen. */
export function clipBand(r: Rect, clip: Clip): Rect | null {
  const left = Math.max(clip.left, r.left);
  const top = Math.max(clip.top, r.top);
  const right = Math.min(clip.right, r.left + r.width);
  const bottom = Math.min(clip.bottom, r.top + r.height);
  if (right < left || bottom < top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

/** Space kept between a size's tag and the page's edge. */
const TAG_INSET = 4;

/**
 * Where a band's size tag goes, as its top-left corner: centred on what is visible of the band, and kept wholly on
 * what the canvas shows, so it stays readable when the side runs off screen. `tag` is the tag's size.
 */
export function tagAt(shown: Rect, clip: Clip, tag: { width: number; height: number }) {
  const fit = (centre: number, size: number, lo: number, hi: number) =>
    Math.max(lo + TAG_INSET, Math.min(centre - size / 2, hi - size - TAG_INSET));
  return {
    left: fit(shown.left + shown.width / 2, tag.width, clip.left, clip.right),
    top: fit(shown.top + shown.height / 2, tag.height, clip.top, clip.bottom)
  };
}

/**
 * A side's size as its tag says it: the size the page computed, after the site style it is set to when it is linked to
 * one (`stored`, as the size the canvas shows has it). A size is never named after a style it only happens to match.
 */
export function hintText(stored: unknown, px: number, names: Array<{ token: string; label: string }>): string {
  const token =
    typeof stored === 'object' && stored !== null && typeof (stored as { token?: unknown }).token === 'string'
      ? (stored as { token: string }).token
      : null;
  const named = token ? names.find((n) => n.token === token) : undefined;
  const size = `${Math.round(px)}px`;
  return named ? `${named.label} (${size})` : size;
}

/**
 * The style a side shows at a size, as the stylesheet cascades the selection's rules (its design's, the placement's, a
 * card's own): its own value or its pair's, whichever wins there. Undefined when neither sets it, or when Custom CSS or
 * a container width's rule could set it instead, which the canvas cannot tell: then no style is named.
 */
export function shownSide(
  state: ProjectState,
  target: SpacingTarget,
  shown: Exclude<ResponsiveScope, 'base'>,
  s: Pick<HintSide, 'properties' | 'css'>
): StyleValue | undefined {
  const layers = targetLayers(state, target);
  // Extra CSS is written as rules of its own, which this cascade does not rank: any that sets the side leaves it unnamed.
  if (layers.some((l) => Object.values(l.styles ?? {}).some((r) => customSets(r?.customCss, s.css)))) return undefined;
  const ranged = layers.some((l) =>
    CONTAINER_SCOPES.some((c) => {
      const r = l.styles?.[c];
      return !!r && s.properties.some((p) => r[p] !== undefined);
    })
  );
  if (ranged) return undefined;
  const at = cascadeStyles(layers)[shown] ?? {};
  const [own, pair] = s.properties;
  if (pair === undefined || at[pair] === undefined) return at[own];
  if (at[own] === undefined) return at[pair];
  return pairSidesOverridden(layers, pair)[shown]?.includes(own) ? at[own] : at[pair];
}
