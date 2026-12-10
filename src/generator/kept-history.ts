/**
 * What the root layout keeps with each entry of the tab's history (#5314): a message typed into a form and not sent
 * (runtime/drafts.js, DRAFTS_JS) and the page's searches, collection browsing and rows of category pills
 * (runtime/search-history.js, SEARCH_HISTORY_JS). The layout loads each keeper only while the site places something
 * that hands it anything, so a site with no form and no search loads neither on any page.
 *
 * Both files are written for every site all the same: a component imports search-history.js itself, and a file nothing
 * imports is left out of the build. Each answer reads what the routes the state generates render (its pages, the
 * shared header and footer, each collection's entry layout while it has an entry's page and its archive layout while
 * an archive page shows it, and every design and code they place, at any depth), never a placement's values, so an
 * edit to a placement's text never walks the project again (src/generator/cache.ts). It counts every node of a tree,
 * in every state a visitor can open and in every language of the shared parts: a keeper too many costs a few
 * kilobytes, one too few loses what a visitor typed.
 */
import type { ComponentDefinition, NodeTree, ProjectState } from '@shared/types';
import { siteEntries } from '@shared/collections';
import { archivePages, hasArchiveLayout } from '@shared/archives';
import { codeImports } from '@engine/code-imports';
import { TEMPLATE_KINDS, hasStorefront, storefrontTemplate } from '@engine/storefront-templates';
import { derived } from './cache';
import { repeatFilters } from './style-rules';
import { BROWSE_COMPONENT_FILE, browsingCollections, treeBrowses } from './collection-browse';

/** The form the draft keeper looks after: one that says so on its <form> (DRAFTS_JS). */
const KEEPS_DRAFT = /\bdata-keep-draft\b/;
/** A module path that names the search keeper, with or without its extension, however the path leads to it. */
const NAMES_SEARCH_HISTORY = /['"`][^'"`\n]*search-history(?:\.js)?['"`]/;

/** Whether a component is a form whose unsent message the draft keeper keeps: code that marks its form for it. */
export function keepsDraft(def: ComponentDefinition): boolean {
  return def.kind === 'code' && typeof def.source === 'string' && KEEPS_DRAFT.test(def.source);
}

/**
 * Whether a component hands Back and Forward a search to bring back: code that names the search keeper (the theme's
 * Site search, Product search and Page list) or places the generated collection browsing (a design's file converted to
 * code keeps its listing), or a design whose list has working category pills (repeatFilters, whose row registers
 * itself).
 */
export function remembersSearch(def: ComponentDefinition): boolean {
  if (def.kind === 'code')
    return typeof def.source === 'string' && (NAMES_SEARCH_HISTORY.test(def.source) || def.source.includes(BROWSE_COMPONENT_FILE));
  return repeatFilters(def).length > 0;
}

/** A tree the website renders, with whose it is, as treeBrowses reads a layout's `$current` collection. */
type Rendered = { owner: { kind: string; id: string }; tree: NodeTree | undefined };

/**
 * The trees the state's routes render: the shared header and footer (every language's version is in its one tree),
 * every page, each collection's entry layout while one of its entries has a page, and its archive layout while an
 * archive page shows it. A storefront's templates are components the website renders too (see sitePlaces).
 */
function renderedTrees(state: ProjectState): Rendered[] {
  const out: Rendered[] = [
    { owner: { kind: 'shell', id: 'header' }, tree: state.site.shell.header },
    { owner: { kind: 'shell', id: 'footer' }, tree: state.site.shell.footer }
  ];
  for (const id of state.site.pageOrder)
    if (Object.hasOwn(state.pages, id)) out.push({ owner: { kind: 'page', id }, tree: state.pages[id] });
  const withEntries = new Set(siteEntries(state).map((e) => e.collection.settings.id));
  const withArchives = new Set(archivePages(state).map((p) => p.collectionId));
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const settings = state.collections[id]?.settings;
    if (!settings) continue;
    if (withEntries.has(id)) out.push({ owner: { kind: 'template', id }, tree: settings.template });
    if (withArchives.has(id) && hasArchiveLayout(settings)) out.push({ owner: { kind: 'archive', id }, tree: settings.archiveTemplate });
  }
  return out;
}

/**
 * Whether a tree the website renders places a component `picks` says yes to (directly, inside a design it places, or
 * through code that places it: an import of its file or a declared dependency, codeImports), at any depth; or, with
 * `holds`, whether one of those trees, or a design they place, is one `holds` says yes to.
 */
export function sitePlaces(
  state: ProjectState,
  picks: (def: ComponentDefinition) => boolean,
  holds?: (owner: Rendered['owner'], tree: NodeTree) => boolean
): boolean {
  const defs = Object.values(state.components ?? {}).filter((d): d is ComponentDefinition => !!d);
  // Nothing installed is one, and no tree can be: nothing to look for.
  if (!holds && !defs.some(picks)) return false;
  const seen = new Set<string>();
  const next: string[] = [];
  const visit = (owner: Rendered['owner'], tree: NodeTree | undefined): boolean => {
    if (!tree?.nodes || typeof tree.nodes !== 'object') return false;
    if (holds?.(owner, tree)) return true;
    for (const n of Object.values(tree.nodes))
      if (n?.kind === 'instance' && typeof n.definitionId === 'string' && !seen.has(n.definitionId)) next.push(n.definitionId);
    return false;
  };
  if (renderedTrees(state).some(({ owner, tree }) => visit(owner, tree))) return true;
  // A storefront's product and collection pages render its templates (engine/storefront-templates.ts): a component of
  // the project's, or the default design.
  if (hasStorefront(state.site))
    for (const kind of TEMPLATE_KINDS) {
      const def = storefrontTemplate(state, kind);
      if (Object.hasOwn(state.components, def.id)) next.push(def.id);
      else if (picks(def) || (def.kind !== 'code' && visit({ kind: 'component', id: def.id }, def.tree))) return true;
    }
  while (next.length) {
    const id = next.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const def = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
    if (!def) continue;
    if (picks(def)) return true;
    if (def.kind === 'code') {
      for (const d of defs) if (!seen.has(d.id) && codeImports(state, def, d.id)) next.push(d.id);
    } else if (visit({ kind: 'component', id }, def.tree)) return true;
  }
  return false;
}

function placesDraftForm(state: ProjectState): boolean {
  return sitePlaces(state, keepsDraft);
}

function placesSearch(state: ProjectState): boolean {
  // A collection's index whose visitors browse it, and a listing that browses, register their form as code that
  // names the keeper does (see generator/collection-browse.ts).
  return browsingCollections(state).length > 0 || sitePlaces(state, remembersSearch, (owner, tree) => treeBrowses(state, owner, tree));
}

/** Whether the layout keeps a form's unsent message with the tab's history: the site places a form that asks for it. */
export function keepsDrafts(state: ProjectState): boolean {
  return derived(state, 'keepsDrafts', placesDraftForm);
}

/** Whether the layout keeps the page's searches with the tab's history: the site places something that registers one. */
export function keepsSearches(state: ProjectState): boolean {
  return derived(state, 'keepsSearches', placesSearch);
}
