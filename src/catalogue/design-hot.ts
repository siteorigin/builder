/**
 * How hot a theme is (#5675): the score the gallery's default order, Hot, ranks the catalogue's themes by after its
 * featured designs (design-priority.ts). It is the theme's rating (CatalogueTheme.rating, editorial priority from 0 to
 * 10, #5566) with a lift for a theme that launched recently (CatalogueTheme.firstPublishedAt): HOT_LIFT rating points on
 * the day it launches, fading smoothly to nothing over HOT_DAYS, after which the theme sits where its rating puts it. So
 * a new theme rated a little below the established ones leads them for its first weeks, and a weak one never outranks a
 * strong one for long just for being new.
 *
 * A launch date ahead of the clock counts as launching now, so the lift never grows past HOT_LIFT. A theme with no launch
 * date takes no lift. The score is never shown, like the rating it comes from.
 *
 * A pure function of the rating, the launch date and the clock, with no React, store or Node, so studio-themes' web
 * gallery (which imports studio/src/catalogue) ranks its themes by the same rule.
 */

/** The lift, in rating points, of a theme on the day it launches. */
export const HOT_LIFT = 1.5;

/** How many days the lift takes to fade to nothing. */
export const HOT_DAYS = 28;

const DAY = 24 * 60 * 60 * 1000;

/**
 * The lift a theme that launched at `launchedAt` (milliseconds) has at `now`: HOT_LIFT at launch (or a launch ahead of
 * `now`), easing to 0 at HOT_DAYS and staying there; 0 without a launch date.
 */
export function hotLift(launchedAt: number | undefined, now: number): number {
  if (launchedAt === undefined || !Number.isFinite(launchedAt) || !Number.isFinite(now)) return 0;
  const age = Math.max(0, now - launchedAt) / (HOT_DAYS * DAY);
  if (age >= 1) return 0;
  return HOT_LIFT * (1 - age) * (1 - age);
}

/** How hot a theme rated `rating` that launched at `launchedAt` (milliseconds) is at `now` (above). */
export function hotScore(rating: number, launchedAt: number | undefined, now: number): number {
  return rating + hotLift(launchedAt, now);
}
