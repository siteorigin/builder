/**
 * The starting points New project offers for a theme, without making any: what the editor's first screen reads, so
 * it loads none of the engine that builds a site (starters.ts does).
 */
import { defaultTheme, findTheme } from './index';
import { kitMedia } from '@engine/theme-content';
import type { SiteType } from './content';

/** What a new project starts from: one of its theme's site kits by ID, an empty site (`blank`), or the dev-only showcase. */
export type StarterId = string;

/** A starting point New project offers for a theme. */
export interface StarterOption {
  id: StarterId;
  name: string;
  description: string;
  /** Only in development runs, tests and e2e scripts: a packaged build neither offers nor makes it. */
  devOnly?: boolean;
  /** A site kit of the theme (as opposed to the empty site or the showcase). */
  kit?: true;
  /** The kinds of site a kit is for, from the shared list (SITE_TYPES), and its own words to search it by. */
  siteTypes?: SiteType[];
  tags?: string[];
  /** Its thumbnail in the theme's release, and the titles of its pages, for the picker. */
  preview?: string;
  pages?: string[];
  /** Whether it has sample pictures to offer. */
  samples?: boolean;
}

const BLANK: StarterOption = {
  id: 'blank',
  name: 'Blank site',
  description: 'A single empty Home page with the shared header and footer, ready for its first section.'
};
// A site for trying every component the theme ships: development runs, unit tests and e2e scripts use it, and a packaged build neither offers nor makes it.
const SHOWCASE: StarterOption = {
  id: 'showcase',
  name: 'Component showcase',
  description: 'Every component the theme ships, with its defaults: a page for each kind, linked from the shared header and footer.',
  devOnly: true
};

/** The starting points a theme offers: its site kits (its default first), an empty site, then the showcase. */
export function startersFor(themeId?: string): StarterOption[] {
  const theme = themeId === undefined ? defaultTheme() : findTheme(themeId);
  const kits = [...(theme?.siteKits ?? [])];
  const first = theme?.defaults?.siteKit;
  kits.sort((a, b) => Number(b.id === first) - Number(a.id === first));
  return [
    ...kits.map((k): StarterOption => ({
      id: k.id,
      name: k.name,
      description: k.description,
      kit: true,
      siteTypes: [...(k.siteTypes ?? [])],
      tags: [...(k.tags ?? [])],
      preview: k.preview,
      pages: k.pages.map((p) => p.title),
      samples: kitMedia(theme!, k).length > 0
    })),
    BLANK,
    { ...SHOWCASE, samples: !!theme?.media?.length }
  ];
}

/** Whether a starter fills its images with the theme's sample pictures, when the author asks for them. */
export const starterTakesSamples = (starter: StarterId, themeId?: string): boolean =>
  !!startersFor(themeId).find((s) => s.id === starter)?.samples;
