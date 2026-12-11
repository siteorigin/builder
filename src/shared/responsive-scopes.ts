/**
 * The screen sizes styles are written for, and how their width ranges sit against each other: the one definition the
 * generator's media blocks, the cascade the editor reads back from them (folding, visibility, provenance), style copy
 * and paste and the canvas preview all follow. It imports nothing, so every module can read it.
 *
 * Each size is a breakpoint: its rules apply from `minWidth` up to, but not including, `maxWidth` (every wider screen
 * when there is none). The canvas classes a width by the widest breakpoint it reaches (`scopeForWidth`), so a size's
 * band ends where the next one starts even when its rules reach further: a size that overlaps a wider one, as Desktop's
 * open-ended rules overlap Wide (#5384), applies across both bands, and the wider one's own rules, written after it,
 * win there. So a Wide desktop screen takes what Desktop sets unless Wide sets its own.
 */
export const SCREEN_BREAKPOINTS = [
  { scope: 'phone', label: 'Phone', minWidth: 0, maxWidth: 768 },
  { scope: 'tablet', label: 'Tablet', minWidth: 768, maxWidth: 1024 },
  { scope: 'desktop', label: 'Desktop', minWidth: 1024, maxWidth: null },
  { scope: 'wide', label: 'Wide', minWidth: 1440, maxWidth: null }
] as const satisfies readonly { scope: string; label: string; minWidth: number; maxWidth: number | null }[];

type Breakpoint = (typeof SCREEN_BREAKPOINTS)[number];
/** One screen size: a breakpoint's own scope. */
export type ScreenSize = Breakpoint['scope'];
/** Where a responsive style applies: every size (`base`), or one screen size and whatever its rules reach. */
export type ResponsiveScope = 'base' | ScreenSize;

/** The screen sizes, narrowest first: the order their media blocks are written in, so a wider one wins an overlap. */
export const SCREEN_SIZES = SCREEN_BREAKPOINTS.map((b) => b.scope) as readonly ScreenSize[] as readonly [ScreenSize, ...ScreenSize[]];
/**
 * Every responsive scope, All sizes first and then the screen sizes in the order they are written. Never empty, so a
 * schema can list them as an enum.
 */
export const RESPONSIVE_SCOPES: readonly ['base', ...ScreenSize[]] = ['base', ...SCREEN_SIZES];

/** Each responsive scope as the editor names it. */
export const SCOPE_LABELS: Readonly<Record<ResponsiveScope, string>> = {
  base: 'All sizes',
  ...(Object.fromEntries(SCREEN_BREAKPOINTS.map((b) => [b.scope, b.label])) as Record<ScreenSize, string>)
};

const breakpoint = (size: ScreenSize): Breakpoint => SCREEN_BREAKPOINTS.find((b) => b.scope === size)!;

/**
 * A width range as a media query. An upper bound stops .02px short of the next range's start, so a fractional width
 * between the two never falls in both.
 */
const mediaQuery = (minWidth: number, maxWidth: number | null): string =>
  [minWidth > 0 ? `(min-width: ${minWidth}px)` : null, maxWidth !== null ? `(max-width: ${maxWidth - 0.02}px)` : null]
    .filter(Boolean)
    .join(' and ');

/** The media query each screen size's rules are written in. */
export const MEDIA_QUERIES: Readonly<Record<ScreenSize, string>> = Object.fromEntries(
  SCREEN_BREAKPOINTS.map((b) => [b.scope, mediaQuery(b.minWidth, b.maxWidth)])
) as Record<ScreenSize, string>;

/**
 * The media query of each screen size's own band: from its breakpoint up to where the next one starts, so the bands
 * never overlap. For CSS worked out per size (a size the cascade leaves hidden, a container rule shown at some sizes),
 * where a size's open-ended query would also reach the wider sizes its value doesn't hold for.
 */
export const BAND_QUERIES: Readonly<Record<ScreenSize, string>> = Object.fromEntries(
  SCREEN_BREAKPOINTS.map((b, i) => [b.scope, mediaQuery(b.minWidth, SCREEN_BREAKPOINTS[i + 1]?.minWidth ?? null)])
) as Record<ScreenSize, string>;

/** The screen size a canvas `width` wide shows: the widest breakpoint it reaches (Desktop for any width not a number). */
export function scopeForWidth(width: number): ScreenSize {
  if (Number.isNaN(width)) return 'desktop';
  for (let i = SCREEN_BREAKPOINTS.length - 1; i > 0; i--) if (!(width < SCREEN_BREAKPOINTS[i].minWidth)) return SCREEN_BREAKPOINTS[i].scope;
  return SCREEN_BREAKPOINTS[0].scope;
}

/** Whether a rule written for `scope` applies on a screen of size `size`: All sizes always, a size across its reach. */
export function scopeAppliesAt(scope: ResponsiveScope, size: ScreenSize): boolean {
  if (scope === 'base') return true;
  const own = breakpoint(scope);
  const at = breakpoint(size).minWidth;
  return at >= own.minWidth && (own.maxWidth === null || at < own.maxWidth);
}

/** The responsive scopes whose rules apply at one screen size, in the order the stylesheet writes them. */
export function responsiveScopesAt(size: ScreenSize): ResponsiveScope[] {
  return RESPONSIVE_SCOPES.filter((scope) => scopeAppliesAt(scope, size));
}

const TABLET_MIN = breakpoint('tablet').minWidth;
/**
 * Where a value for All sizes that would break a phone's narrower layout applies instead (see `wideOnlyStyle`): every
 * screen from tablet up, in a block of its own written after the rules for All sizes and before each size's own.
 */
export const TABLET_AND_UP: { readonly minWidth: number; readonly mediaQuery: string; readonly sizes: readonly ScreenSize[] } = {
  minWidth: TABLET_MIN,
  mediaQuery: mediaQuery(TABLET_MIN, null),
  sizes: SCREEN_BREAKPOINTS.filter((b) => b.minWidth >= TABLET_MIN).map((b) => b.scope)
};

/** A block of resting screen-size rules in one stylesheet: All sizes, tablet and up, or one size's own. */
export type ScreenBucket = ResponsiveScope | 'tabletAndUp';

/** Whether the rules in `bucket` apply on a screen of size `size`. */
export function screenBucketAppliesAt(bucket: ScreenBucket, size: ScreenSize): boolean {
  return bucket === 'tabletAndUp' ? TABLET_AND_UP.sizes.includes(size) : scopeAppliesAt(bucket, size);
}

/**
 * Where each block of one layer's resting rules sits in its stylesheet, the earliest first: All sizes, then tablet and
 * up, then each screen size's own, narrowest first, then the container width ranges. Between two rules as strong, the
 * later block wins where both apply.
 */
export const BUCKET_ORDER: Readonly<Record<ScreenBucket | 'container', number>> = Object.fromEntries(
  (['base', 'tabletAndUp', ...SCREEN_SIZES, 'container'] as const).map((bucket, i) => [bucket, i])
) as Record<ScreenBucket | 'container', number>;
