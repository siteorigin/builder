/**
 * The focal point of a cropped image: which part of the picture stays in view when `object-fit: cover` cuts it
 * to a box of another shape. It is stored as an `objectPosition` style value, either one of the keywords the
 * style list offers or "X% Y%" across and down the picture, and reaches the exported site as `object-position`.
 */

import { responsiveScopesAt, type ScreenSize } from './responsive-scopes';
import type { ResponsiveStyles, StyleValue } from './types';

export interface FocalPoint {
  /** Percent across the picture, 0 at the left edge. */
  x: number;
  /** Percent down the picture, 0 at the top edge. */
  y: number;
}

export const FOCUS_CENTER: FocalPoint = { x: 50, y: 50 };

const KEYWORDS: Record<string, FocalPoint> = {
  center: { x: 50, y: 50 },
  top: { x: 50, y: 0 },
  bottom: { x: 50, y: 100 },
  left: { x: 0, y: 50 },
  right: { x: 100, y: 50 }
};

/** Two percentages, whole or with one decimal place, apart by CSS whitespace (not a no-break space), and nothing else. */
const POINT_RE = /^(\d{1,3}(?:\.\d)?)%[ \t\n\r\f]+(\d{1,3}(?:\.\d)?)%$/;

const clampPct = (n: number) => Math.min(100, Math.max(0, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

/** The point a stored value names, or null when it is not one this control writes or reads. */
export function parseFocus(value: unknown): FocalPoint | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  // Own keys only: "constructor" is not a keyword.
  if (Object.hasOwn(KEYWORDS, s)) return { ...KEYWORDS[s] };
  const m = POINT_RE.exec(s);
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  return x <= 100 && y <= 100 ? { x, y } : null;
}

/** Whether a literal is a focus value: a keyword or "X% Y%" with both between 0 and 100. */
export function isFocusValue(value: string): boolean {
  return parseFocus(value) !== null;
}

/** The value to store for a point, clamped to the picture and rounded to a tenth of a percent. */
export function formatFocus(p: FocalPoint): string {
  return `${round1(clampPct(p.x))}% ${round1(clampPct(p.y))}%`;
}

/** A point clamped to the picture and rounded the way it will be stored. */
export function normalizeFocus(p: FocalPoint): FocalPoint {
  return { x: round1(clampPct(p.x)), y: round1(clampPct(p.y)) };
}

/** Whether two points are the same once stored. */
export function sameFocus(a: FocalPoint, b: FocalPoint): boolean {
  return formatFocus(a) === formatFocus(b);
}

/** "16/9", "4 / 5" or "1.5" as width over height; null for auto or anything unreadable. */
export function parseRatio(value: unknown): number | null {
  if (typeof value === 'number') return value > 0 && Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?\s*$/.exec(value);
  if (!m) return null;
  const r = Number(m[1]) / (m[2] === undefined ? 1 : Number(m[2]));
  return r > 0 && Number.isFinite(r) ? r : null;
}

/** A rectangle as fractions (0 to 1) of the picture's width and height. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The part of a picture that `object-fit: cover` shows in a box, as fractions of the picture, for a given focus.
 * Ratios are width over height. CSS places the scaled picture so the point X% across it lines up with the point
 * X% across the box, so the hidden overflow on each axis is split X% before and the rest after.
 */
export function coverCrop(sourceRatio: number, boxRatio: number, focus: FocalPoint): CropRect {
  const p = normalizeFocus(focus);
  if (!(sourceRatio > 0) || !(boxRatio > 0)) return { x: 0, y: 0, w: 1, h: 1 };
  if (boxRatio >= sourceRatio) {
    // The box is wider than the picture: it fills the width and loses some of its height.
    const h = sourceRatio / boxRatio;
    return { x: 0, y: (1 - h) * (p.y / 100), w: 1, h };
  }
  const w = boxRatio / sourceRatio;
  return { x: (1 - w) * (p.x / 100), y: 0, w, h: 1 };
}

/**
 * Whether an image fit cuts the picture to its box the way `coverCrop` draws it. Contain, Stretch and Scale down show
 * the whole picture, and what Original size cuts off depends on the box's size in pixels, which no ratio says.
 */
export const fitCrops = (fit: unknown): boolean => fit !== 'contain' && fit !== 'fill' && fit !== 'none' && fit !== 'scale-down';

/** Which way a crop cuts the picture: across (sides lost), down (top and bottom lost), or not at all. */
export function cropAxis(sourceRatio: number, boxRatio: number): 'x' | 'y' | null {
  if (!(sourceRatio > 0) || !(boxRatio > 0)) return null;
  // Within half a percent the crop loses under a pixel or two of an ordinary photo: treat it as uncropped.
  if (Math.abs(boxRatio / sourceRatio - 1) < 0.005) return null;
  return boxRatio > sourceRatio ? 'y' : 'x';
}

/**
 * The focus for a point picked on the picture (fractions across and down), rounded as it is stored. The point
 * then sits the same share of the way across and down the crop, so it stays in view (to within that rounding),
 * and a point in the middle stays in the middle.
 */
export function focusFromPoint(px: number, py: number): FocalPoint {
  return normalizeFocus({ x: px * 100, y: py * 100 });
}

/** How a point reads aloud: "30% from the left, 20% from the top". */
export function describeFocus(p: FocalPoint): string {
  const n = normalizeFocus(p);
  if (n.x === 50 && n.y === 50) return 'Center';
  return `${n.x}% from the left, ${n.y}% from the top`;
}

/**
 * A style value as the exported site applies it at one screen size, from layers of rules grouped in tiers,
 * strongest tier first: a placement's own styles, then the selected variants (in axis order), then the design.
 * A stronger tier wins outright, since its selectors are more specific or load later. Within a tier the rules
 * share specificity, so a rule for the size beats one for all sizes, and a later layer beats an earlier one.
 */
export function cascadedStyle(
  tiers: Array<Array<ResponsiveStyles | undefined>>,
  size: ScreenSize,
  prop: string,
  /** Values the export writes; anything else is skipped there, so it is skipped here too. */
  valid: (v: StyleValue) => boolean = () => true
): StyleValue | undefined {
  for (const tier of tiers) {
    // The sizes whose rules reach this one, the wider first (Wide's own over Desktop's), then All sizes.
    for (const scope of responsiveScopesAt(size).reverse()) {
      for (let i = tier.length - 1; i >= 0; i--) {
        const v = tier[i]?.[scope]?.[prop];
        if (v !== undefined && valid(v)) return v;
      }
    }
  }
  return undefined;
}

/** What the project holds for a focal point now, as far as the editor has heard, and the revision that is at. */
export interface FocusState {
  point: FocalPoint;
  revision: number;
}

/**
 * Sends one editor's focal point changes one after another. Each is built when its turn comes, on what the project
 * then holds: the change before it once that has answered (accepted, even before its snapshot arrives), else the
 * project's own value. So typing Across and then Down never writes a value the project refused or never had.
 * `guard: 'base'` applies a change only at the revision it was built on (a typed coordinate, which keeps the other
 * one); a number applies it only at that revision (a drag, at the one it started on); none applies it as it is.
 */
export class FocusCommits {
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;
  private accepted: { text: string; until: number } | null = null;
  /** The change queued behind the one on its way, not yet built: a newer change of the same kind joins it (see send). */
  private next: {
    make: (base: FocalPoint) => string;
    apply: (text: string, expectedRevision?: number) => unknown;
    guard?: 'base' | number;
    run: Promise<{ text: string; made?: number }>;
  } | null = null;

  constructor(private readonly read: () => FocusState | null) {}

  /** The point a new change builds on and the revision that is at; null once the editor has moved on (send nothing). */
  base(): FocusState | null {
    const now = this.read();
    const a = this.accepted;
    if (now && a && now.revision < a.until) return { point: parseFocus(a.text) ?? now.point, revision: a.until };
    return now;
  }

  /**
   * Queue a change: `make` builds the value from the point it builds on; `apply` sends it and resolves to the
   * project's answer (an object with the `revision` the change made, or null when refused). Resolves to what was
   * sent and the revision it made (undefined when refused). Sent at once when nothing is on its way, so the save
   * keeps the context it was made in (a typed edit's check against an AI run).
   *
   * At most one change waits behind the one on its way: a newer one with the same guard joins it, built on what it
   * builds (Across then Down, held arrows), and both resolve to that one save (#4596). So a burst of steps saves its
   * first and the point it ends on, never each step in turn.
   */
  send(
    make: (base: FocalPoint) => string,
    apply: (text: string, expectedRevision?: number) => unknown,
    guard?: 'base' | number
  ): Promise<{ text: string; made?: number }> {
    const queued = this.next;
    if (queued && queued.guard === guard) {
      const first = queued.make;
      queued.make = (base) => {
        const was = first(base);
        return make(parseFocus(was) ?? base);
      };
      queued.apply = apply;
      return queued.run;
    }
    const entry: NonNullable<FocusCommits['next']> = { make, apply, guard, run: undefined as never };
    const go = async () => {
      if (this.next === entry) this.next = null;
      const b = this.base();
      if (!b) return { text: '', made: undefined };
      const text = entry.make(b.point);
      const result = await Promise.resolve(entry.apply(text, guard === 'base' ? b.revision : guard)).catch(() => null);
      const made =
        result && typeof result === 'object' && typeof (result as { revision?: unknown }).revision === 'number'
          ? (result as { revision: number }).revision
          : undefined;
      if (made !== undefined) this.accepted = { text, until: made };
      return { text, made };
    };
    const run = this.waiting === 0 ? go() : this.queue.then(go);
    entry.run = run;
    if (this.waiting > 0) this.next = entry;
    this.waiting++;
    this.queue = run.then(() => void this.waiting--);
    return run;
  }
}
