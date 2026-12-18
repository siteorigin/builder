import type {
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  LinkNode,
  LinkValue,
  NodeTree,
  PageDoc,
  ProjectState,
  TextNode
} from '@shared/types';
import { SCHEMA_VERSION, GENERATOR_VERSION } from '@shared/types';
import { installComponent, makeInstance } from '@engine/install';
import { newId } from '@shared/ids';
import { starterContacts } from '@shared/sample-contact';
import { fillSiteName } from '@shared/site-name';
import { sha256Hex } from '@shared/sha256';
import { defaultTheme, findTheme, getTheme, NO_THEME, themeLockEntry, siteTheme } from './index';
import { startersFor, type StarterId } from './starter-options';
import { canonicalJson, starterSiteMark } from './starter-mark';
import { starterPartMarks } from '@shared/starter-parts';
import { starterEntryMarks } from '@shared/starter-entries';
import { applyVariation, notePlacements, sampleAssetId } from '@engine/theme-content';
import { buildKit, findKit, provisionalSamples } from '@pipeline/site-kits';
import { canonicalRich } from './dsl';
import { TEMPLATE_VERSION } from './fonts';
import { buildShowcase } from './showcase';

export { startersFor, starterTakesSamples, type StarterId, type StarterOption } from './starter-options';
export { isUntouchedStarterSite, markStarterPictures } from './starter-mark';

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

function page(id: string, title: string, route: string, nodes: GraphNode[], seo: PageDoc['seo'] = {}): PageDoc {
  const map: Record<string, GraphNode> = {};
  for (const n of nodes) map[n.id] = n;
  const rootIds = nodes.filter((n) => !(n as { _child?: boolean })._child).map((n) => n.id);
  for (const n of nodes) delete (n as { _child?: boolean })._child;
  return { schemaVersion: SCHEMA_VERSION, id, title, route, seo, showHeader: true, showFooter: true, rootIds, nodes: map };
}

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
  const marks = Object.fromEntries(
    s.site.pageOrder.filter((id) => id !== s.site.homePageId && Object.hasOwn(s.pages, id)).map((id) => [id, starterPageMark(s.pages[id])])
  );
  if (Object.keys(marks).length) s.manifest.starterPages = marks;
}

function emptyState(name: string, themeId?: string): ProjectState {
  // The theme the site records is the one it is made with, even when the one asked for is not installed here.
  const theme = themeId === undefined ? defaultTheme() : getTheme(themeId);
  // No theme is installed at all (#5060): a site is never made with the empty stand-in, nor records it in its lock.
  if (theme === NO_THEME) throw new Error('No theme is installed, and a site is made with one.');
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
  const stored = Object.fromEntries(
    Object.entries(props).map(([k, v]) => [k, Object.hasOwn(def.properties, k) ? canonicalRich(def.properties[k], v) : v])
  );
  return makeInstance(def, stored, variant);
}

/** What a site kit writes on its pages and in its shared header and footer (see kitStarterCopy). */
export interface StarterCopy {
  /** Each placement's own values, as the kit gives them (a section's defaults are its design's, not the kit's). */
  placed: Array<{ componentId: string; props: Record<string, unknown> }>;
  /** Each text and button element it writes itself, on its pages, in its header and footer, and in the layouts it gives its collections. */
  elements: Array<TextNode | LinkNode>;
  /** The site's description and its pages' search descriptions. */
  descriptions: string[];
  /** The site's description alone, which the footer's tagline may say and follow. */
  siteDescription: string;
}

/**
 * A site kit's sample copy, written for a site called `siteName`: what Project health names while a published page
 * still shows it (pipeline/sample-content.ts). Made by making the kit, so the copy is never written twice.
 */
export function kitStarterCopy(themeId: string, kitId: string, siteName: string): StarterCopy {
  const placed: StarterCopy['placed'] = [];
  const s = notePlacements(
    (componentId, props) => void placed.push({ componentId, props }),
    () => createStarterState(kitId, siteName, false, themeId)
  );
  // A collection's layout is the kit's where the kit gives one: the one a collection starts with otherwise is the app's.
  const layouts = (findKit(siteTheme(s), kitId).collections ?? []).flatMap((c) => {
    const made = s.collections[c.key]?.settings;
    const given = c.settings.archiveTemplate;
    return [c.entryLayout ? made?.template : undefined, c.archiveLayout || typeof given === 'object' ? made?.archiveTemplate : undefined];
  });
  const trees = [...Object.values(s.pages), s.site.shell.header, s.site.shell.footer, ...layouts];
  return {
    placed,
    elements: trees.flatMap((t) =>
      Object.values(t?.nodes ?? {}).filter((n): n is TextNode | LinkNode => n.kind === 'text' || n.kind === 'link')
    ),
    descriptions: [s.site.description, ...Object.values(s.pages).map((p) => p.seo.description ?? '')].filter((d) => !!d),
    siteDescription: s.site.description
  };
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
const shellComponent = (state: ProjectState, part: 'header' | 'footer') =>
  siteTheme(state).components.find((c) => c.category === 'shell' && c.componentId === `shell.${part}`);

/**
 * A new project's state from a starter, on `themeId` (the default theme when it is not given or not installed): one of
 * the theme's site kits, an empty site, or the showcase. `variation` chooses one of the theme's style variations over
 * the kit's own (null: none).
 */
export function createStarterState(
  starter: StarterId,
  siteName: string,
  withSampleImages: boolean,
  themeId?: string,
  variation?: string | null
): ProjectState {
  const s = emptyState(siteName, themeId);
  const pack = siteTheme(s);
  const home = newId('pg');

  if (starter === 'blank') {
    // Nothing the author did not write is published: the page starts with no sections (the canvas offers to add the
    // first one, in the editor only), and the footer has no tagline or contact links to fill in. Neither menu links to
    // Home: on a site of one page that is a menu to the page it is on (#6866). Home's link joins with the first new
    // page's (engine/home-link.ts).
    s.pages[home] = page(home, 'Home', '/', []);
    s.site.homePageId = home;
    s.site.pageOrder = [home];
    const links = (part: 'header' | 'footer') => {
      const schema = shellComponent(s, part)?.properties.links;
      // A theme whose menu must hold a link gets the only one there is.
      return schema?.type === 'list' && (schema.required || (schema.min ?? 0) > 0)
        ? [{ id: 'i1', label: 'Home', link: pageLink(home) }]
        : [];
    };
    if (shellComponent(s, 'header')) s.site.shell.header = tree(inst(s, 'shell.header', { siteName, links: links('header') }));
    if (shellComponent(s, 'footer'))
      s.site.shell.footer = tree(
        inst(s, 'shell.footer', {
          siteName,
          tagline: '',
          links: links('footer'),
          contact: [],
          copyright: fillSiteName('© {year} {siteName}.', siteName)
        })
      );
    if (variation) applyVariation(s, pack, variation);
    s.manifest.starterSite = starterSiteMark(s);
    return s;
  }

  if (starter === 'showcase') {
    s.site.description = `${siteName} shows every component of the ${pack.name} theme with its defaults, a page for each kind.`;
    const samples = themeSamples(pack.id);
    if (withSampleImages)
      provisionalSamples(
        s,
        pack,
        (pack.media ?? []).map((m) => m.id)
      );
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
      if (site.nav.length > most)
        throw new Error(`its ${def.name} menu holds ${most} links, and the showcase has ${site.nav.length} pages.`);
      return site.nav.map((n, i) => ({ id: `i${i + 1}`, label: n.label, link: pageLink(n.pageId) }));
    };
    if (header) s.site.shell.header = tree(inst(s, 'shell.header', { siteName, links: links(header) }));
    if (footer)
      s.site.shell.footer = tree(
        inst(s, 'shell.footer', { siteName, links: links(footer), copyright: fillSiteName('© {year} {siteName}.', siteName) })
      );
    markStarterPages(s);
    s.manifest.starterSite = starterSiteMark(s);
    return s;
  }

  const kit = findKit(pack, starter);
  // The name its sample text was written with, so the text is still known as the kit's once the site is renamed.
  s.manifest.starterSiteName = siteName;
  s.manifest.starterKit = { theme: pack.id, kit: kit.id };
  buildKit(s, pack, kit, { siteName, withSampleImages, variation });
  // The kit's own email and phone links, which the export reviews until they lead somewhere (#6416): only those the
  // theme writes out itself, never one made from the site's name.
  // Most kits have only the catalogue’s samples. Only a destination of the kit’s own needs a
  // search through the whole theme, including the source of every component.
  let themeText: string | undefined;
  const contacts = starterContacts(s, (d) => {
    const text = (themeText ??= JSON.stringify(pack).toLowerCase());
    return [d, encodeURIComponent(d)].some((written) => text.includes(written.toLowerCase()));
  });
  if (contacts.length) s.manifest.starterKit.contacts = contacts;
  markStarterPages(s);
  // Each part as the kit made it, so Personalize with AI knows which still hold only the kit's words (#5507).
  s.manifest.starterParts = starterPartMarks(s);
  // And each entry, so Project health knows which the website would publish as the kit wrote them (#6443).
  const entries = starterEntryMarks(s);
  if (Object.keys(entries).length) s.manifest.starterEntries = entries;
  s.manifest.starterSite = starterSiteMark(s);
  return s;
}

/**
 * The site's tokens as the starter makes them with no style variation chosen: the theme's own values, and the kit's own
 * variation when it has one. Get started measures the brand color step against these, so a variation chosen in New
 * project counts as the author's change of colour.
 */
export function starterBaseTokens(state: ProjectState, starter: StarterId): ProjectState['tokens'] {
  const pack = siteTheme(state);
  const base = { ...state, tokens: { ...state.tokens, overrides: { ...state.tokens.overrides } } };
  const own = starter === 'blank' || starter === 'showcase' ? undefined : findKit(pack, starter).variation;
  applyVariation(base, pack, own ?? null);
  return base.tokens;
}
