/**
 * A redesign: a new project from another theme's site kit, carrying over what the site is rather than how it looks.
 * Themes of one family switch in place (theme.apply); any other theme is a different design whose components need not
 * share a single contract with the old one, so the new site starts from the new theme's kit and takes from the old:
 *
 * - the site's details: its name, description, languages, address, identity and business details, search, privacy and
 *   publishing settings, redirects, head code and site-wide text;
 * - every collection and its entries (blog posts, projects, team members), with layouts made fresh for the new theme, and
 *   their links to the old site's pages pointed at the new site's pages at the same addresses (#5933);
 * - every file in the library (the editor copies the files): pictures, documents, fonts, video and audio.
 *
 * The old project's pages stay in the old project, untouched: their sections are the old theme's components.
 */
import type { AssetRecord, CollectionDoc, FormerPage, LinkValue, ProjectState, SiteDoc, SiteRedirect } from '@shared/types';
import { clone } from './install';
import { routeOwners } from '@shared/collections';
import { handedStarterEntries } from '@shared/starter-entries';
import { formerPage } from '@shared/former-pages';
import { formerPageLinkUses } from './page-links';
import { redirectDocument, withoutAddress } from '@shared/redirects';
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
export function carryOver(
  to: ProjectState,
  from: ProjectState,
  /** The sections a page has for a link to go to: the generator's pageIds, which the engine can't name. */
  sectionsOf: (state: ProjectState, pageId: string) => ReadonlySet<string>
): RedesignCarried {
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
  const pageAt = pagesByAddress(to);
  carryPageLinks(to, from, pageAt, sectionsOf);
  // The old kit's entries are still its sample content here (#6443); the new kit's that a carried collection replaced are gone.
  const samples = { ...handedStarterEntries(to, to), ...handedStarterEntries(from, to) };
  if (Object.keys(samples).length) to.manifest.starterEntries = samples;
  else delete to.manifest.starterEntries;
  site.redirects = carriedRedirects(to, from, pageAt);
  if (!(site.redirects as unknown[]).length) delete site.redirects;
  return { collections: collections.length, entries, assets, files: [...new Set(files)] };
}

/** The new site's pages by address, which is how one of the old site's pages finds its match there. */
const pagesByAddress = (to: ProjectState) => new Map(Object.values(to.pages).map((p) => [p.route.toLowerCase(), p.id]));

/**
 * Point the carried links to the old site's pages at the new site's page at the same address: Home goes to Home. A link
 * whose page has no match, or whose section the page there has not got (which stops the website export), keeps the ID it
 * has, and the manifest keeps what that page was, so Project health can say where the link went and offer another page.
 * One carried through an earlier redesign is matched by the address it had.
 */
function carryPageLinks(
  to: ProjectState,
  from: ProjectState,
  pageAt: ReadonlyMap<string, string>,
  sectionsOf: (state: ProjectState, pageId: string) => ReadonlySet<string>
): void {
  const old = new Map<string, FormerPage>(Object.values(from.pages).map((p) => [p.id, { title: p.title, route: p.route }]));
  for (const id of Object.keys(from.manifest.formerPages ?? {})) {
    const page = formerPage(from, id);
    if (page) old.set(id, page);
  }
  const unmatched: Record<string, FormerPage> = {};
  const moved: Array<{ link: LinkValue; was: string }> = [];
  for (const { link } of formerPageLinkUses(to, new Set(old.keys()))) {
    const was = link.target;
    const page = old.get(was)!;
    const match = pageAt.get(page.route.toLowerCase());
    if (match) link.target = match;
    else unmatched[was] = page;
    if (match && link.anchor) moved.push({ link, was });
  }
  // Sections are read once every link has moved, since what a page shows can hang on where an entry's link goes.
  const sections = new Map([...new Set(moved.map((m) => m.link.target))].map((id) => [id, sectionsOf(to, id)]));
  for (const { link, was } of moved) {
    if (sections.get(link.target)!.has(link.anchor!)) continue;
    link.target = was;
    unmatched[was] = old.get(was)!;
  }
  if (Object.keys(unmatched).length) to.manifest.formerPages = unmatched;
}

/**
 * The old site's redirects that still lead somewhere in the new one. One to an old page follows that page's address to
 * the new site's page there, if it has one; one to an entry, a document or a collection's archive keeps it when it came over. A
 * redirect from an address the new site now uses for a page of its own is dropped, since that page answers there.
 */
function carriedRedirects(to: ProjectState, from: ProjectState, pageAt: ReadonlyMap<string, string>): SiteRedirect[] {
  // Every address the new site answers itself: its pages, collections and entries.
  const held = to.site.redirects;
  to.site.redirects = [];
  const taken = new Set(routeOwners(to).map((o) => o.route.toLowerCase()));
  to.site.redirects = held;
  const entries = new Set(Object.values(to.collections ?? {}).flatMap((c) => Object.keys(c.entries)));
  const out: SiteRedirect[] = [];
  for (const r of from.site.redirects ?? []) {
    // An imported old site's is set aside instead (withoutAddress), for its page in the new site, if it has one.
    const [left] = taken.has(r.from.toLowerCase()) ? withoutAddress(r) : [r];
    if (!left) continue;
    if (r.archiveOf !== undefined && !Object.hasOwn(to.collections ?? {}, r.archiveOf)) continue;
    if (r.pageId !== undefined) {
      const route = Object.hasOwn(from.pages, r.pageId) ? from.pages[r.pageId].route : undefined;
      const id = route ? pageAt.get(route.toLowerCase()) : undefined;
      if (id) out.push({ ...clone(left), pageId: id } as SiteRedirect);
      continue;
    }
    if (r.entryId !== undefined && !entries.has(r.entryId)) continue;
    if (r.assetId !== undefined && !redirectDocument(to, r.assetId)) continue;
    out.push(clone(left));
  }
  return out;
}
