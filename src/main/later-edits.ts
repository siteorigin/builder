import { entryAuthorIds, entryByline, projectAuthors } from '@shared/authors';
import { createHash } from 'node:crypto';
import { publishedState, websiteRedirects } from '@engine/published-state';
import { eachStateDay, inGenerationDay } from '@shared/generation-day';
import { holderName } from '@shared/redirects';
import { holdingMode } from '@shared/site-visibility';
import { runsOnNode } from '@shared/deploy-target';
import type { UnexportedChanges, WebsiteChanges } from '@shared/api';
import type { AssetRecord, AuthorProfile, CollectionDoc, ComponentDefinition, EntryDoc, ProjectState } from '@shared/types';
import type { EndpointDigest } from './project/endpoints';

/**
 * What a website is built from, as visitors get it, in parts that can each be said to have changed: every published
 * page and entry, each collection's own settings, each component, the header, the footer, the site's settings, its
 * styles and each library file, and (for a website export, withEndpoints) each of the project's own API endpoint files.
 * Left out is what visitors never get (the private brief and to-do list, the manifest, a
 * source's settings, which reach the website only as the entries they sync, the drafts) and what the app keeps for
 * itself: the record an export writes once it is delivered, and the copies made of an image after it was added, which
 * follow its file and content.
 *
 * Each part is kept as a digest of its content with the name to call it by, so the print of a delivered website can be
 * kept beside the project (#2137) and compared with the project as it is now, weeks later, without a second copy of it.
 */
export type WebsitePrint = Record<string, PrintedPart>;

export interface PrintedPart {
  /** The digest of the part's content. */
  h: string;
  /** What the author calls it: a page's or entry's title, a component's or collection's name, an endpoint's route. */
  n?: string;
  /** The collection an entry is in. */
  c?: string;
  /** A font, which the website's styles offer whether or not anything uses it (shared/fonts). */
  f?: true;
  /** Said of the site's part: visitors got the holding page (Coming soon or Maintenance) in place of the pages and entries. */
  held?: true;
}

/** Digests of documents already worked out, by the document: an edit makes a new one, so unchanged parts are never read twice. */
const digests = new WeakMap<object, string>();

/** The digest of `value`: objects key by key, in order, with a key holding `undefined` the same as a missing one. */
function digest(value: unknown): string {
  const keyed = typeof value === 'object' && value !== null;
  if (keyed) {
    const known = digests.get(value);
    if (known) return known;
  }
  const h = createHash('sha256')
    .update(JSON.stringify(value) ?? 'undefined')
    .digest('base64')
    .slice(0, 22);
  if (keyed) digests.set(value, h);
  return h;
}

/** Digests of a document as projected for its part, by the document and the projection. */
const projections = new WeakMap<(doc: never) => unknown, WeakMap<object, string>>();

/** The digest of `doc` as `project` makes it, worked out once for each document. */
function digestOf<T extends object>(doc: T, project: (doc: T) => unknown): string {
  let known = projections.get(project as (doc: never) => unknown);
  if (!known) projections.set(project as (doc: never) => unknown, (known = new WeakMap()));
  const had = known.get(doc);
  if (had) return had;
  const h = digest(JSON.stringify(project(doc)));
  known.set(doc, h);
  return h;
}

/**
 * A component as its part: an authored component's code apart from its settings, so one read back from its files (its
 * code added last) reads as the one made in the editor (its code first).
 */
const componentPart = ({ source, ...own }: ComponentDefinition) => [own, source];

/**
 * A library file as its part: without the copies made of it after it was added, which follow its file and content, or
 * whether AI's alt text for it has been checked (#4263) or is still to be written (#4269) and the author's groups it is
 * in (#4223), which the website never shows.
 */
const assetPart = ({
  variants: _variants,
  copiesPending: _pending,
  altSuggestionUnchecked: _unchecked,
  altPending: _altPending,
  groups: _groups,
  ...own
}: AssetRecord) => (void [_variants, _pending, _unchecked, _altPending, _groups], own);

/** A collection's settings as their part: without who new posts are credited to (#4327), which no page shows. */
const settingsPart = ({ defaultAuthorId: _defaultAuthorId, ...own }: CollectionDoc) => (void _defaultAuthorId, own);

/** What an entry's pages and its author's archive say of an author it credits besides the name, which its byline has. */
const creditPart = ({ name: _name, retired: _retired, imported: _imported, ...shown }: AuthorProfile) => (
  void [_name, _retired, _imported],
  shown
);

/** The authors of the directory `entry` credits, as its pages show them (creditPart). */
function creditParts(state: ProjectState, entry: EntryDoc): unknown[] {
  const authors = projectAuthors(state);
  return entryAuthorIds(entry).flatMap((id) => (Object.hasOwn(authors, id) ? [creditPart(authors[id])] : []));
}

/** Kept for each state on one day, while its scheduled entries stay as they are on the website (#5504): one whose time comes is in it. */
const prints = eachStateDay<WebsitePrint>();

/** The print of the website `state` would build now (see WebsitePrint). */
export function websitePrint(state: ProjectState): WebsitePrint {
  return prints(state, () => printOf(state));
}

/** Each state's print for the last day and moment asked (websitePrintFor), so asking again never puts out the one for now. */
const printsThen = new WeakMap<ProjectState, { day: string; at: number; print: WebsitePrint }>();

/** The print of the website `state` would build for `day` and the moment `at`: a preview's (#6977), as publishing it live builds it. */
export function websitePrintFor(state: ProjectState, day: string, at: number): WebsitePrint {
  let hit = printsThen.get(state);
  if (hit?.day !== day || hit.at !== at)
    printsThen.set(state, (hit = { day, at, print: inGenerationDay(day, () => websitePrint(state), at) }));
  return hit.print;
}

function printOf(state: ProjectState): WebsitePrint {
  const live = publishedState(state);
  const print: WebsitePrint = {};
  for (const id of Object.keys(live.pages)) {
    const page = live.pages[id];
    print[`page:${id}`] = { h: digest(page), n: page.title };
  }
  for (const [cid, collection] of Object.entries(live.collections ?? {})) {
    if (!collection || typeof collection !== 'object') continue;
    const { entries, settings } = collection;
    // Read as before without one, so a collection that never had a default prints as it always did.
    print[`collection:${cid}`] = {
      h: digest(settings?.defaultAuthorId === undefined ? settings : settingsPart(settings)),
      n: settings?.name || cid
    };
    for (const [eid, entry] of Object.entries(entries ?? {}))
      print[`entry:${eid}`] = {
        // An entry crediting an author of the directory reads their name and profile now (#4327, #4333): either changed,
        // its page or their archive reads otherwise.
        h: entryAuthorIds(entry).length
          ? digest(JSON.stringify([entry, entryByline(live, entry), creditParts(live, entry)]))
          : digest(entry),
        n: typeof entry?.title === 'string' ? entry.title : eid,
        c: cid
      };
  }
  for (const [id, component] of Object.entries(live.components))
    if (component && typeof component === 'object')
      print[`component:${id}`] = { h: digestOf(component, componentPart), n: component.name || id };
  // The old addresses as the site keeps them, which the website's redirects and archive pages are worked out from:
  // publishedState works them out only once the site has a draft, so a first draft made meanwhile would otherwise
  // change how the same ones read.
  // Nor the sample shop (#5045), which only the editor shows: changing it changes nothing of the website's.
  // A site made static again says so where it once said nothing, and builds the same: only Node.js is told apart.
  const { shell, redirects: _redirects, shopSamples: _samples, deployTarget: _target, ...site } = live.site;
  void _redirects;
  void _samples;
  void _target;
  print.header = { h: digest(shell.header) };
  print.footer = { h: digest(shell.footer) };
  const target = runsOnNode(live.site) ? { deployTarget: 'node' } : {};
  print.site = {
    h: digest(JSON.stringify({ ...site, ...target, redirects: state.site.redirects ?? [] })),
    ...(holdingMode(state.site) ? { held: true as const } : {})
  };
  print.styles = { h: digest(JSON.stringify({ tokens: live.tokens, themeLock: live.themeLock })) };
  const { assets, ...library } = live.assets;
  print.library = { h: digest(JSON.stringify(library)) };
  for (const [id, asset] of Object.entries(assets)) {
    if (!asset || typeof asset !== 'object') continue;
    print[`asset:${id}`] = { h: digestOf(asset, assetPart), n: asset.name, ...(asset.kind === 'font' ? { f: true as const } : {}) };
  }
  // In Coming soon or Maintenance the holding page answers every address, whatever has it in the project.
  for (const { from, by } of holdingMode(state.site) ? [] : websiteRedirects(state).overruled) {
    // Only what visitors get in place of the redirect: a file says so in Project health, and a draft gives them nothing.
    if (by.kind === 'file' || (by.kind === 'entry' && by.draft)) continue;
    const what =
      by.kind === 'page'
        ? by.page.id
        : by.kind === 'entry'
          ? by.entry.entry.id
          : [by.archive.collectionId, by.archive.term ?? null, by.archive.authorId ?? null, by.archive.page];
    print[`${TAKEN}${from}`] = { h: digest(JSON.stringify([by.kind, what])), n: holderName(state, by) };
  }
  return print;
}

/**
 * An old address something on the website has in place of its redirect (#6014), named by what has it: kept in a print
 * so the first publish after an address is taken over can say so, even when only the day changed (an index listing past
 * entries, #4227). One given back is no change of its own: the edit that did it says so.
 */
const TAKEN = 'taken:';

/** A print without what only follows from the rest of it and the day: what tells whether two prints are of the same project. */
export const websiteParts = (print: WebsitePrint): WebsitePrint =>
  Object.fromEntries(Object.entries(print).flatMap(([key, { held: _held, ...part }]) => (key.startsWith(TAKEN) ? [] : [[key, part]])));

const ENDPOINT = 'endpoint:';

/**
 * The parts of a print that are the project's own API endpoint files (#3052), each keyed by its file and named by its
 * route: made from `digests`, or kept from a print that has them.
 */
export function endpointParts(from: readonly EndpointDigest[] | WebsitePrint): WebsitePrint {
  if (Array.isArray(from)) return Object.fromEntries(from.map((e) => [`${ENDPOINT}${e.file}`, { h: e.hash, n: e.route }]));
  return Object.fromEntries(Object.entries(from).filter(([key]) => key.startsWith(ENDPOINT)));
}

/**
 * The print of a website export (#3052): the website `state` would build, with the project's own endpoint files
 * (endpointParts), which the files of the project hold rather than its documents.
 */
export function withEndpoints(print: WebsitePrint, endpoints: WebsitePrint): WebsitePrint {
  return { ...print, ...endpoints };
}

/**
 * The parts whose content differs between the website printed `then` and the one printed `now`, by key. An image or a
 * document added to the library reaches the website only once something links to or shows it, which is an edit of its
 * own; one removed is taken off what showed it. So only files both prints hold are compared, apart from fonts.
 */
export function changedParts(then: WebsitePrint, now: WebsitePrint): string[] {
  const changed: string[] = [];
  const asset = (a: PrintedPart | undefined, b: PrintedPart | undefined) => (a && b ? a.h !== b.h : !!(a?.f || b?.f));
  for (const key of new Set([...Object.keys(then), ...Object.keys(now)])) {
    const a = Object.hasOwn(then, key) ? then[key] : undefined;
    const b = Object.hasOwn(now, key) ? now[key] : undefined;
    if (key.startsWith(TAKEN) && !b) continue;
    if (key.startsWith('asset:') ? asset(a, b) : a?.h !== b?.h) changed.push(key);
  }
  return changed;
}

/**
 * A digest of a delivered website's print, for telling whether an earlier export still has the website as it is now
 * (#6865) without keeping its whole print: the same for two prints changedParts finds no change between. Library files
 * count by content once the website uses them (a font always), as there; what a later export takes over, and the
 * project's own endpoint files (read only while a website export is kept), are left to the latest website export's
 * own comparison (unexportedChanges).
 */
export function websiteSum(print: WebsitePrint): string {
  const hash = createHash('sha256');
  for (const key of Object.keys(print).sort()) {
    const part = print[key];
    if (key.startsWith(TAKEN) || key.startsWith(ENDPOINT) || (key.startsWith('asset:') && !part.f)) continue;
    hash.update(`${key}\n${part.h}\n`);
  }
  return hash.digest('base64').slice(0, 22);
}

/**
 * What the website the project would build now has that the one printed `then` does not, said in parts the author
 * knows: the pages and entries by title (those gone from the website said to be), and the rest by what it is. Null when
 * nothing a visitor gets has changed, as after an edit is undone.
 */
export function unexportedChanges(then: WebsitePrint, now: WebsitePrint): WebsiteChanges | null {
  const keys = changedParts(then, now);
  if (!keys.length) return null;
  const pages: UnexportedChanges['pages'] = [];
  const entries: UnexportedChanges['entries'] = [];
  const shared: UnexportedChanges['shared'] = [];
  let media = false;
  // Endpoints are said by route, so a route whose file changed language reads as one endpoint changed (#3052).
  const routes = (print: WebsitePrint) =>
    new Set(Object.entries(print).flatMap(([key, part]) => (key.startsWith(ENDPOINT) ? [part.n ?? key.slice(ENDPOINT.length)] : [])));
  const endpoints = new Set<string>();
  for (const key of keys) {
    const part = (Object.hasOwn(now, key) ? now[key] : undefined) ?? then[key];
    const removed = !Object.hasOwn(now, key);
    const added = !Object.hasOwn(then, key);
    const id = key.slice(key.indexOf(':') + 1);
    const change = { ...(removed ? { removed: true as const } : added ? { added: true as const } : {}) };
    if (key.startsWith('page:')) pages.push({ id, title: part.n ?? id, ...change });
    else if (key.startsWith('entry:')) entries.push({ id, title: part.n ?? id, collectionId: part.c ?? '', ...change });
    else if (key.startsWith('component:')) shared.push({ kind: 'component', id, name: part.n ?? id });
    else if (key.startsWith('collection:')) shared.push({ kind: 'collection', id, name: part.n ?? id });
    else if (key.startsWith(ENDPOINT)) endpoints.add(part.n ?? id);
    else if (key.startsWith(TAKEN)) shared.push({ kind: 'address', route: id, name: part.n ?? id });
    else if (key.startsWith('asset:') || key === 'library') media = true;
    else if (key === 'header' || key === 'footer' || key === 'site' || key === 'styles') shared.push({ kind: key });
  }
  if (media) shared.push({ kind: 'media' });
  if (endpoints.size) {
    const had = routes(then);
    const has = routes(now);
    for (const route of [...endpoints].sort())
      shared.push({
        kind: 'endpoint',
        route,
        ...(!has.has(route) ? { removed: true as const } : !had.has(route) ? { added: true as const } : {})
      });
  }
  return { pages, entries, shared, ...(then.site?.held ? { wasHeld: true as const } : {}) };
}

/**
 * Whether the open project (`now`) has website content the export of `snapshot` left out: a change committed after the
 * snapshot was taken, by the author or a collaborator, to anything a visitor of the website gets (#1892). A draft edited
 * meanwhile, the export's own bookkeeping and the copies made of an image are not. Files changed with no document
 * changing (a picture replaced in the folder outside the app) are not seen here.
 */
export function laterWebsiteEdits(snapshot: ProjectState, now: ProjectState): boolean {
  if (snapshot === now) return false;
  return changedParts(websitePrint(snapshot), websitePrint(now)).length > 0;
}
