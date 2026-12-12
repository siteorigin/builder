import { CAPTURE_VIEWPORTS } from '@catalogue/content';
import type { KitCoverPage } from '@catalogue/kit-covers';

/** The full desktop render of the page on the card. Skip pages with barely anything below the fold. */
export function flickPicture(page: KitCoverPage) {
  const full = page.full?.desktop;
  if (!full || !('sha256' in full.source)) return null;
  // The card is a 16:10 desktop screen, even if its cover was captured at a different density.
  const { width, height } = CAPTURE_VIEWPORTS.desktop;
  const screens = (full.height * width) / (full.width * height);
  return screens > 1.06 ? { sha256: full.source.sha256, screens } : null;
}

/**
 * A phone-like browse through a page, in screen heights. Each stroke accelerates under the finger then coasts
 * to a stop. Vary the reach and the time spent reading a little, but keep the rhythm repeatable on every visit.
 */
const STROKES = [
  { reach: 1, rest: 340 },
  { reach: 0.91, rest: 460 },
  { reach: 1.05, rest: 280 },
  { reach: 0.96, rest: 390 }
];

export function flickScroll(screens: number) {
  const travel = screens - 1;
  // Distribute the distance across overlapping screens. Even a page just over a whole number of screens gets
  // a proper last stroke, with the footer exactly at the bottom of the frame.
  const strokes = Array.from({ length: Math.ceil(travel / 0.9) }, (_, i) => STROKES[i % STROKES.length]);
  const total = strokes.reduce((sum, s) => sum + s.reach, 0);
  const stops: { time: number; position: number; easing: string }[] = [];
  let time = 0;
  let reached = 0;
  for (const stroke of strokes) {
    stops.push({ time, position: reached / total, easing: 'cubic-bezier(0.22, 0, 0.13, 1)' });
    reached += stroke.reach;
    time += 460 + 500 * ((travel * stroke.reach) / total);
    stops.push({ time, position: reached / total, easing: 'linear' });
    time += reached === total ? 1200 : stroke.rest;
  }
  // A single sweep home, then time to read the top again before the next pass.
  stops.push({ time, position: 1, easing: 'cubic-bezier(0.46, 0, 0.22, 1)' });
  time += 720 + 340 * Math.sqrt(travel);
  stops.push({ time, position: 0, easing: 'linear' });
  const duration = time + 1400;
  stops.push({ time: duration, position: 0, easing: 'linear' });
  // Both transforms are relative to their own heights, so resizing the card keeps the same place in the page.
  const frames = (distance: number) =>
    stops.map(({ time, position, easing }) => ({ offset: time / duration, transform: `translateY(${position * distance}%)`, easing }));
  return { duration, page: frames((-100 * travel) / screens), thumb: frames(100 * travel) };
}
