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
import type { AssetRecord, CollectionDoc, ProjectState, SiteDoc, SiteRedirect } from '@shared/types';
import { clone } from './install';
import { routeOwners } from '@shared/collections';
import { defaultLayout, installLayoutComponents } from './collection-layouts';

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
  /** The library's files the carried records name, under the project folder: the editor copies these, and only these. */
  files: string[];
}

/** Every file of the project a library record names: its own, its copies, and the picture an edit was made from. */
export function assetRecordFiles(a: AssetRecord): string[] {
  return [a.file, ...(a.variants ?? []).map((v) => v.file), ...(a.edit?.source?.file ? [a.edit.source.file] : [])].filter(
    (f): f is string => typeof f === 'string' && f.startsWith('static/assets/')
  );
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
  const files: string[] = [];
  for (const [id, a] of Object.entries(from.assets.assets)) {
    if (Object.hasOwn(to.assets.assets, id)) continue;
    to.assets.assets[id] = clone(a);
    files.push(...assetRecordFiles(a));
    assets++;
  }
  let entries = 0;
  const collections = Object.entries(from.collections ?? {});
  for (const [id, c] of collections) {
    const settings: CollectionDoc = clone(c.settings);
    settings.template = defaultLayout(to, settings);
    // A default layout names the theme's gallery or player without installing it.
    installLayoutComponents(to, settings.template);
    if (settings.archiveTemplate) delete settings.archiveTemplate;
    to.collections[id] = { settings, entries: clone(c.entries) };
    // A collection synced from an outside source keeps syncing: its source's settings come with it.
    const sid = settings.sourceId;
    if (typeof sid === 'string' && Object.hasOwn(from.sources ?? {}, sid)) (to.sources ??= {})[sid] = clone(from.sources![sid]);
    else if (sid !== undefined) delete settings.sourceId;
    entries += Object.keys(c.entries).length;
  }
  site.redirects = carriedRedirects(to, from);
  if (!(site.redirects as unknown[]).length) delete site.redirects;
  return { collections: collections.length, entries, assets, files: [...new Set(files)] };
}

/**
 * The old site's redirects that still lead somewhere in the new one. One to an old page follows that page's address to
 * the new site's page there, if it has one; one to an entry or a collection's archive keeps it when it came over. A
 * redirect from an address the new site now uses for a page of its own is dropped, since that page answers there.
 */
function carriedRedirects(to: ProjectState, from: ProjectState): SiteRedirect[] {
  const pageAt = new Map(Object.values(to.pages).map((p) => [p.route.toLowerCase(), p.id]));
  // Every address the new site answers itself: its pages, collections and entries.
  const held = to.site.redirects;
  to.site.redirects = [];
  const taken = new Set(routeOwners(to).map((o) => o.route.toLowerCase()));
  to.site.redirects = held;
  const entries = new Set(Object.values(to.collections ?? {}).flatMap((c) => Object.keys(c.entries)));
  const out: SiteRedirect[] = [];
  for (const r of from.site.redirects ?? []) {
    if (taken.has(r.from.toLowerCase())) continue;
    if (r.archiveOf !== undefined && !Object.hasOwn(to.collections ?? {}, r.archiveOf)) continue;
    if (r.pageId !== undefined) {
      const route = Object.hasOwn(from.pages, r.pageId) ? from.pages[r.pageId].route : undefined;
      const id = route ? pageAt.get(route.toLowerCase()) : undefined;
      if (id) out.push({ ...clone(r), pageId: id });
      continue;
    }
    if (r.entryId !== undefined && !entries.has(r.entryId)) continue;
    out.push(clone(r));
  }
  return out;
}
