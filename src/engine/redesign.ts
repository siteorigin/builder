/**
 * A redesign: a new project from another theme's site kit, carrying over what the site is rather than how it looks.
 * Themes of one family switch in place (theme.apply); any other theme is a different design whose components need not
 * share a single contract with the old one, so the new site starts from the new theme's kit and takes from the old:
 *
 * - the site's details: its name, description, languages, address, identity and business details, search, privacy and
 *   publishing settings, redirects, head code and site-wide text;
 * - every collection and its entries (blog posts, projects, team members), with layouts made fresh for the new theme;
 * - every file in the library (the editor copies the files): pictures, documents, fonts, video and audio.
 *
 * The old project's pages stay in the old project, untouched: their sections are the old theme's components.
 */
import type { CollectionDoc, ProjectState, SiteDoc } from '@shared/types';
import { clone } from './install';
import { defaultLayout } from './collection-layouts';

/** The site settings that say what the site is, not how it looks (SiteDoc): copied to the redesigned site. */
const CARRIED_SITE_FIELDS = [
  'name',
  'language',
  'direction',
  'description',
  'baseUrl',
  'favicon',
  'socialImage',
  'twitterSite',
  'languageSwitcher',
  'redirects',
  'deployTarget',
  'notFoundSearch',
  'visitorText',
  'siteText',
  'llmsTxt',
  'llmsFull',
  'markdownMirrors',
  'llmsSummary',
  'webmcp',
  'search',
  'noindex',
  'crawlerPolicy',
  'identity',
  'headCode',
  'integrations',
  'privacyConsent',
  'verification'
] as const satisfies ReadonlyArray<keyof SiteDoc>;

/** What a redesign carried over, for the editor to say. */
export interface RedesignCarried {
  collections: number;
  entries: number;
  assets: number;
}

/**
 * Carry `from`'s site details, collections and library into `to`, a project just made from a site kit of another
 * theme. A collection of the kit with the same ID gives way to the old site's own. Collection layouts are the new
 * theme's defaults, since the old ones place the old theme's components.
 */
export function carryOver(to: ProjectState, from: ProjectState): RedesignCarried {
  const site = to.site as unknown as Record<string, unknown>;
  const old = from.site as unknown as Record<string, unknown>;
  for (const key of CARRIED_SITE_FIELDS) {
    if (Object.hasOwn(old, key) && old[key] !== undefined) site[key] = clone(old[key]);
  }
  // The library first: entries and site settings name its files.
  let assets = 0;
  for (const [id, a] of Object.entries(from.assets.assets)) {
    if (Object.hasOwn(to.assets.assets, id)) continue;
    to.assets.assets[id] = clone(a);
    assets++;
  }
  let entries = 0;
  const collections = Object.entries(from.collections ?? {});
  for (const [id, c] of collections) {
    const settings: CollectionDoc = clone(c.settings);
    settings.template = defaultLayout(to, settings);
    if (settings.archiveTemplate) delete settings.archiveTemplate;
    to.collections[id] = { settings, entries: clone(c.entries) };
    entries += Object.keys(c.entries).length;
  }
  return { collections: collections.length, entries, assets };
}
