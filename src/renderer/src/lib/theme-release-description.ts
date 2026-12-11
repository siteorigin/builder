/**
 * What moving a project onto a newer release of its theme changes (#5353), as Project health says it beside the offer
 * before it is taken: the site-wide styling that moves with it, one sentence each, and how many of the theme's
 * components update with it. Main works out what changes with the offer itself (themeUpdates), so this only words it.
 *
 * Wording follows docs/ui-copy.md: how things relate is said in words, never with a character standing between them.
 * No React and no store, so a test drives it.
 */
import type { ThemeReleaseUpdate } from '@engine/theme-updates';
import { listOf } from './list-of';

/** At most this many site styles are named; the rest are counted. */
const STYLES_NAMED = 4;

const quoted = (s: string) => `“${s}”`;

/** The site-wide styling the release changes, as sentences, or that it leaves it as it is. */
export function releaseStylingLines(release: Pick<ThemeReleaseUpdate, 'styling'>): string[] {
  const { stylesheet, tokens, fonts, motion } = release.styling;
  const lines: string[] = [];
  if (stylesheet) lines.push('Changes the theme’s base stylesheet.');
  if (tokens.length) {
    const named = tokens.slice(0, STYLES_NAMED).map(quoted);
    const more = tokens.length - named.length;
    const list = more ? `${named.join(', ')} and ${more} more` : listOf(named);
    lines.push(`Changes the theme’s ${tokens.length === 1 ? 'default' : 'defaults'} for ${list}.`);
  }
  if (fonts.added.length) lines.push(`Adds the ${listOf(fonts.added)} ${fonts.added.length === 1 ? 'font' : 'fonts'}.`);
  if (fonts.removed.length) lines.push(`No longer includes the ${listOf(fonts.removed)} ${fonts.removed.length === 1 ? 'font' : 'fonts'}.`);
  if (motion) lines.push('Changes the theme’s default motion.');
  if (!lines.length) lines.push('Leaves the site’s styles as they are.');
  return lines;
}

/** How many of the theme's components update with the release, and how many stay on their version. */
export function releaseComponentsLine(release: Pick<ThemeReleaseUpdate, 'available' | 'kept'>): string {
  const n = release.available.length;
  const held = release.kept.length;
  const moving =
    n === 0
      ? 'No theme component updates with it'
      : `${n === 1 ? 'One theme component updates' : `${n} theme components update`} with it, keeping your content and settings`;
  return held ? `${moving}, and ${held === 1 ? 'one stays' : `${held} stay`} on ${held === 1 ? 'its' : 'their'} version.` : `${moving}.`;
}
