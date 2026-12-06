import type { ComponentDefinition, GraphNode, ImageValue, InstanceNode, LinkValue, NodeTree, PageDoc, ProjectState } from '@shared/types';
import { SCHEMA_VERSION, GENERATOR_VERSION } from '@shared/types';
import { installComponent, makeInstance } from '@engine/install';
import { newId } from '@shared/ids';
import { sha256Hex } from '@shared/sha256';
import { defaultTheme, findTheme, getTheme, themeLockEntry } from './index';
import { startersFor, type StarterId } from './starter-options';
import { applyVariation, notePlacements, sampleAssetId } from '@engine/theme-content';
import { buildKit, findKit, provisionalSamples } from '@engine/site-kits';
import { canonicalRich } from './dsl';
import { TEMPLATE_VERSION } from './fonts';
import { buildShowcase } from './showcase';

export { startersFor, starterTakesSamples, type StarterId, type StarterOption } from './starter-options';

/** A sample picture a new project is given: its asset ID in the project, its name and its description. */
export interface StarterAsset {
  id: string;
  name: string;
  alt: string;
}

/** A theme's sample pictures, as the assets a project gets for them. */
export function themeSamples(themeId: string): StarterAsset[] {
  const theme = findTheme(themeId);
  return (theme?.media ?? []).map((m) => ({ id: sampleAssetId(theme!.id, m.id), name: m.name, alt: m.alt }));
}

const pageLink = (pageId: string): LinkValue => ({ type: 'page', target: pageId });
const img = (assetId: string | null, alt: string): ImageValue => ({ assetId, alt });

function page(id: string, title: string, route: string, nodes: GraphNode[], seo: PageDoc['seo'] = {}): PageDoc {
  const map: Record<string, GraphNode> = {};
  for (const n of nodes) map[n.id] = n;
  const rootIds = nodes.filter((n) => !(n as { _child?: boolean })._child).map((n) => n.id);
  for (const n of nodes) delete (n as { _child?: boolean })._child;
  return { schemaVersion: SCHEMA_VERSION, id, title, route, seo, showHeader: true, showFooter: true, rootIds, nodes: map };
}

/** JSON with object keys in order and absent values left out, as a page is saved and read back. */
const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x)) ?? 'null';

/** What a page is as a whole: its title, address, settings and every section, by their own IDs (#3097). */
export const starterPageMark = (page: PageDoc): string => `sha256:${sha256Hex(canonicalJson(page))}`;

/**
 * Whether page `pageId` is one the project's starter made, still exactly as it made it (#3097): nothing on it written,
 * moved, added or taken away since. Home is never one: an import fills it in its own way (#2155).
 */
export function isUntouchedStarterPage(state: ProjectState, pageId: string): boolean {
  const marks = state.manifest.starterPages;
  if (!marks || typeof marks !== 'object' || !Object.hasOwn(marks, pageId) || pageId === state.site.homePageId) return false;
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  return !!page && marks[pageId] === starterPageMark(page);
}

/**
 * What the site is as a whole (#3842), in two parts: its content (details, shared header and footer, every page, its
 * styles and collections), then its component designs, the larger part, read only while the content still matches.
 * The library and the manifest are left out: sample pictures filled in and bookkeeping are not edits.
 */
const siteContentMark = (s: ProjectState): string => `sha256:${sha256Hex(canonicalJson({ site: s.site, pages: s.pages, tokens: s.tokens, collections: s.collections }))}`;
const siteDesignsMark = (s: ProjectState): string => `sha256:${sha256Hex(canonicalJson(s.components))}`;
export const starterSiteMark = (s: ProjectState): NonNullable<ProjectState['manifest']['starterSite']> => ({ content: siteContentMark(s), components: siteDesignsMark(s) });

/**
 * Whether the site is still exactly as its starter (blank included) made it (#3842): nothing written, styled, added or
 * taken away since, by the author or the AI. A project made any other way (a redesign carrying an older site over, a
 * folder opened as it is) has no mark, or one that no longer matches.
 */
export function isUntouchedStarterSite(state: ProjectState): boolean {
  const mark = state.manifest.starterSite;
  if (!mark || typeof mark !== 'object' || typeof mark.content !== 'string' || typeof mark.components !== 'string') return false;
  // A picture cropped or turned in Assets, or one the starter gave replaced with another file, keeps its ID, so the
  // pages showing it read the same: only its record says so. No starter makes a cropped one.
  const assets = state.assets?.assets ?? {};
  if (Object.values(assets).some((a) => !!a && typeof a === 'object' && !!a.edit)) return false;
  const pictures = mark.pictures && typeof mark.pictures === 'object' ? Object.entries(mark.pictures) : [];
  if (pictures.some(([id, hash]) => !Object.hasOwn(assets, id) || assets[id]?.hash !== hash)) return false;
  return mark.content === siteContentMark(state) && mark.components === siteDesignsMark(state);
}

/**
 * Records the library pictures a new project was given (#3842), once their files are in it: their records are made
 * with the site, and filled in as the sample photos are imported.
 */
export function markStarterPictures(state: ProjectState): void {
  const mark = state.manifest.starterSite;
  if (!mark) return;
  const pictures = Object.fromEntries(Object.values(state.assets.assets).flatMap((a) => (a && typeof a.hash === 'string' && a.hash ? [[a.id, a.hash] as const] : [])));
  if (Object.keys(pictures).length) mark.pictures = pictures;
  else delete mark.pictures;
}

/** Records the starter's pages other than Home as it made them, so an import knows one nobody has touched since. */
function markStarterPages(s: ProjectState): void {
  const marks = Object.fromEntries(s.site.pageOrder.filter((id) => id !== s.site.homePageId && Object.hasOwn(s.pages, id)).map((id) => [id, starterPageMark(s.pages[id])]));
  if (Object.keys(marks).length) s.manifest.starterPages = marks;
}

function emptyState(name: string, themeId?: string): ProjectState {
  // The theme the site records is the one it is made with, even when the one asked for is not installed here.
  const theme = themeId === undefined ? defaultTheme() : getTheme(themeId);
  return {
    manifest: {
      schemaVersion: SCHEMA_VERSION,
      projectId: newId('p', 12),
      name,
      createdAt: new Date().toISOString(),
      template: { id: 'sveltekit-brochure', version: TEMPLATE_VERSION },
      generator: GENERATOR_VERSION,
      app: '0.1.0'
    },
    site: {
      schemaVersion: SCHEMA_VERSION,
      name,
      language: 'en',
      description: '',
      homePageId: '',
      pageOrder: [],
      themeId: theme.id,
      shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } }
    },
    pages: {},
    components: {},
    tokens: { schemaVersion: SCHEMA_VERSION, overrides: {}, custom: [] },
    assets: { schemaVersion: SCHEMA_VERSION, assets: {} },
    themeLock: { schemaVersion: SCHEMA_VERSION, theme: themeLockEntry(theme), components: {} },
    collections: {}
  };
}

function inst(state: ProjectState, componentId: string, props: Record<string, unknown> = {}, variant?: string): InstanceNode {
  const defId = installComponent(state, componentId);
  const def = state.components[defId];
  const stored = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, Object.hasOwn(def.properties, k) ? canonicalRich(def.properties[k], v) : v]));
  return makeInstance(def, stored, variant);
}

/** What a site kit writes on its pages and in its shared header and footer (see kitStarterCopy). */
export interface StarterCopy {
  /** Each placement's own values, as the kit gives them (a section's defaults are its design's, not the kit's). */
  placed: Array<{ componentId: string; props: Record<string, unknown> }>;
  /** The site's description and its pages' search descriptions. */
  descriptions: string[];
}

/**
 * A site kit's sample copy, written for a site called `siteName`: what Project health names while a published page
 * still shows it (engine/sample-content.ts). Made by making the kit, so the copy is never written twice.
 */
export function kitStarterCopy(themeId: string, kitId: string, siteName: string): StarterCopy {
  const placed: StarterCopy['placed'] = [];
  const s = notePlacements(
    (componentId, props) => void placed.push({ componentId, props }),
    () => createStarterState(kitId, siteName, false, themeId)
  );
  return { placed, descriptions: [s.site.description, ...Object.values(s.pages).map((p) => p.seo.description ?? '')].filter((d) => !!d) };
}

function tree(node: InstanceNode): NodeTree {
  return { rootIds: [node.id], nodes: { [node.id]: node } };
}

/**
 * Why a new project cannot start from `starter` on this theme (the default theme without one), or null when it can.
 * Each starter is made once, as New project would make it: a kit whose content the theme's components do not take is
 * refused with the reason.
 */
export function starterProblem(starter: StarterId, themeId?: string): string | null {
  const theme = themeId === undefined ? defaultTheme() : findTheme(themeId);
  if (!theme) return `The theme "${themeId}" is not installed. Choose another theme.`;
  const option = startersFor(theme.id).find((s) => s.id === starter);
  if (!option) return `The ${theme.name} theme has no starting point "${starter}". Choose another.`;
  try {
    createStarterState(starter, 'Check', false, theme.id);
  } catch (e) {
    return `The ${theme.name} theme cannot make the ${option.name}: ${(e as Error).message} Choose another theme or starting point.`;
  }
  return null;
}

/** The theme's shared header or footer component, when it has one (`shell.header`, `shell.footer`). */
const shellComponent = (state: ProjectState, part: 'header' | 'footer') => getTheme(state.site.themeId).components.find((c) => c.category === 'shell' && c.componentId === `shell.${part}`);

/**
 * A new project's state from a starter, on `themeId` (the default theme when it is not given or not installed): one of
 * the theme's site kits, an empty site, or the showcase. `variation` chooses one of the theme's style variations over
 * the kit's own (null: none).
 */
export function createStarterState(starter: StarterId, siteName: string, withSampleImages: boolean, themeId?: string, variation?: string | null): ProjectState {
  const s = emptyState(siteName, themeId);
  const pack = getTheme(s.site.themeId);
  const home = newId('pg');

  if (starter === 'blank') {
    // Nothing the author did not write is published: the page starts with no sections (the canvas offers to add the
    // first one, in the editor only), and the footer has no tagline or contact links to fill in.
    s.pages[home] = page(home, 'Home', '/', []);
    s.site.homePageId = home;
    s.site.pageOrder = [home];
    if (shellComponent(s, 'header')) s.site.shell.header = tree(inst(s, 'shell.header', { siteName, links: [{ id: 'i1', label: 'Home', link: pageLink(home) }] }));
    if (shellComponent(s, 'footer')) s.site.shell.footer = tree(inst(s, 'shell.footer', { siteName, tagline: '', links: [{ id: 'i1', label: 'Home', link: pageLink(home) }], contact: [], copyright: `© {year} ${siteName}.` }));
    if (variation) applyVariation(s, pack, variation);
    s.manifest.starterSite = starterSiteMark(s);
    return s;
  }

  if (starter === 'showcase') {
    s.site.description = `${siteName} shows every component of the ${pack.name} theme with its defaults, a page for each kind.`;
    const samples = themeSamples(pack.id);
    if (withSampleImages) provisionalSamples(s, pack, (pack.media ?? []).map((m) => m.id));
    const site = buildShowcase(s, home, withSampleImages && samples.length ? samples : null);
    s.pages[home] = page(home, 'Home', '/', site.homeNodes);
    for (const p of site.pages) s.pages[p.id] = p;
    s.site.homePageId = home;
    s.site.pageOrder = [home, ...site.pages.map((p) => p.id)];
    const header = shellComponent(s, 'header') && s.components[installComponent(s, 'shell.header')];
    const footer = shellComponent(s, 'footer') && s.components[installComponent(s, 'shell.footer')];
    // Every page is reached from the shared menus: a theme whose menu cannot hold them all cannot make the showcase.
    const links = (def: ComponentDefinition) => {
      const schema = Object.hasOwn(def.properties, 'links') ? def.properties.links : undefined;
      if (schema?.type !== 'list') throw new Error(`its ${def.name} has no menu of links.`);
      // Each link is at the top level, so a top-level limit lower than the whole menu's is the one that counts.
      const most = Math.min(schema.max ?? Infinity, schema.maxTopLevel ?? Infinity);
      if (site.nav.length > most) throw new Error(`its ${def.name} menu holds ${most} links, and the showcase has ${site.nav.length} pages.`);
      return site.nav.map((n, i) => ({ id: `i${i + 1}`, label: n.label, link: pageLink(n.pageId) }));
    };
    if (header) s.site.shell.header = tree(inst(s, 'shell.header', { siteName, links: links(header) }));
    if (footer) s.site.shell.footer = tree(inst(s, 'shell.footer', { siteName, links: links(footer), copyright: `© {year} ${siteName}.` }));
    markStarterPages(s);
    s.manifest.starterSite = starterSiteMark(s);
    return s;
  }

  const kit = findKit(pack, starter);
  // The name its sample text was written with, so the text is still known as the kit's once the site is renamed.
  s.manifest.starterSiteName = siteName;
  s.manifest.starterKit = { theme: pack.id, kit: kit.id };
  buildKit(s, pack, kit, { siteName, withSampleImages, variation });
  markStarterPages(s);
  s.manifest.starterSite = starterSiteMark(s);
  return s;
}
