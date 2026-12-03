import type { ComponentDefinition, GraphNode, ImageValue, InstanceNode, LinkValue, NodeTree, PageDoc, ProjectState } from '@shared/types';
import { SCHEMA_VERSION, GENERATOR_VERSION } from '@shared/types';
import { installComponent, makeInstance } from '@engine/install';
import { newId } from '@shared/ids';
import { sha256Hex } from '@shared/sha256';
import { defaultTheme, findTheme, getTheme, themeLockEntry } from './index';
import { applyVariation, notePlacements, sampleAssetId } from '@engine/theme-content';
import { buildKit, findKit, kitMedia, provisionalSamples } from '@engine/site-kits';
import { canonicalRich } from './dsl';
import { TEMPLATE_VERSION } from './fonts';
import { buildShowcase } from './showcase';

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
  /** Its thumbnail in the theme's release, and the titles of its pages, for the picker. */
  preview?: string;
  pages?: string[];
  /** Whether it has sample pictures to offer. */
  samples?: boolean;
}

const BLANK: StarterOption = { id: 'blank', name: 'Blank site', description: 'A single empty Home page with the shared header and footer, ready for its first section.' };
// A site for trying every component the theme ships: development runs, unit tests and e2e scripts use it, and a packaged build neither offers nor makes it.
const SHOWCASE: StarterOption = { id: 'showcase', name: 'Component showcase', description: 'Every component the theme ships, with its defaults: a page for each kind, linked from the shared header and footer.', devOnly: true };

/** The starting points a theme offers: its site kits (its default first), an empty site, then the showcase. */
export function startersFor(themeId?: string): StarterOption[] {
  const theme = themeId === undefined ? defaultTheme() : findTheme(themeId);
  const kits = [...(theme?.siteKits ?? [])];
  const first = theme?.defaults?.siteKit;
  kits.sort((a, b) => Number(b.id === first) - Number(a.id === first));
  return [
    ...kits.map((k): StarterOption => ({ id: k.id, name: k.name, description: k.description, kit: true, preview: k.preview, pages: k.pages.map((p) => p.title), samples: kitMedia(theme!, k).length > 0 })),
    BLANK,
    { ...SHOWCASE, samples: !!theme?.media?.length }
  ];
}

/** Whether a starter fills its images with the theme's sample pictures, when the author asks for them. */
export const starterTakesSamples = (starter: StarterId, themeId?: string): boolean => !!startersFor(themeId).find((s) => s.id === starter)?.samples;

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
    return s;
  }

  const kit = findKit(pack, starter);
  // The name its sample text was written with, so the text is still known as the kit's once the site is renamed.
  s.manifest.starterSiteName = siteName;
  s.manifest.starterKit = { theme: pack.id, kit: kit.id };
  buildKit(s, pack, kit, { siteName, withSampleImages, variation });
  markStarterPages(s);
  return s;
}
