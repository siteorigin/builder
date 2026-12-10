/**
 * What the root layout keeps with each entry of the tab's history (#5314): a message typed into a form and not sent
 * (runtime/drafts.js, DRAFTS_JS) and the page's searches, collection browsing and rows of category pills
 * (runtime/search-history.js, SEARCH_HISTORY_JS). The layout loads each keeper only while the site places something
 * that hands it anything, so a site with no form and no search loads neither on any page.
 *
 * Both files are written for every site all the same: a component imports search-history.js itself, and a file nothing
 * imports is left out of the build. Each answer reads what the site places (its pages, the shared header and footer,
 * each collection's layouts, and every design and code they place, at any depth), never a placement's values, so an
 * edit to a placement's text never walks the project again (src/generator/cache.ts). It counts every page and both
 * shared parts whether or not a visitor reaches them: a keeper too many costs a few kilobytes, one too few loses what a
 * visitor typed.
 */
import type { ComponentDefinition, NodeTree, ProjectState } from '@shared/types';
import { templateTrees } from '@engine/tree';
import { codeImports } from '@engine/code-imports';
import { derived } from './cache';
import { repeatFilters } from './style-rules';
import { usesBrowse } from './collection-browse';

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
 * Site search, its collection browsing, its category pills), or a design whose list has working category pills
 * (repeatFilters, whose generated row registers itself).
 */
export function remembersSearch(def: ComponentDefinition): boolean {
  if (def.kind === 'code') return typeof def.source === 'string' && NAMES_SEARCH_HISTORY.test(def.source);
  return repeatFilters(def).length > 0;
}

/**
 * Whether one of the site's pages, its shared header or footer, or a collection's layouts places a component `picks`
 * says yes to: directly, inside a design it places, or through code that places it (codeImports: an import of its file
 * or a declared dependency), at any depth.
 */
export function sitePlaces(state: ProjectState, picks: (def: ComponentDefinition) => boolean): boolean {
  const defs = Object.values(state.components ?? {}).filter((d): d is ComponentDefinition => !!d);
  // Nothing installed is one: nothing to look for.
  if (!defs.some(picks)) return false;
  const trees: Array<NodeTree | undefined> = [state.site.shell.header, state.site.shell.footer];
  for (const id of state.site.pageOrder) if (Object.hasOwn(state.pages, id)) trees.push(state.pages[id]);
  for (const { tree } of templateTrees(state)) trees.push(tree);
  const seen = new Set<string>();
  const next: string[] = [];
  const placed = (tree: NodeTree | undefined) => {
    if (!tree?.nodes || typeof tree.nodes !== 'object') return;
    for (const n of Object.values(tree.nodes))
      if (n?.kind === 'instance' && typeof n.definitionId === 'string' && !seen.has(n.definitionId)) next.push(n.definitionId);
  };
  trees.forEach(placed);
  while (next.length) {
    const id = next.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const def = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
    if (!def) continue;
    if (picks(def)) return true;
    if (def.kind === 'code') {
      for (const d of defs) if (!seen.has(d.id) && codeImports(state, def, d.id)) next.push(d.id);
    } else placed(def.tree);
  }
  return false;
}

function placesDraftForm(state: ProjectState): boolean {
  return sitePlaces(state, keepsDraft);
}

function placesSearch(state: ProjectState): boolean {
  // Collection browsing the generator writes itself (an index, a listing or an archive page that browses) registers
  // its form as code that names the keeper does.
  return sitePlaces(state, remembersSearch) || usesBrowse(state);
}

/** Whether the layout keeps a form's unsent message with the tab's history: the site places a form that asks for it. */
export function keepsDrafts(state: ProjectState): boolean {
  return derived(state, 'keepsDrafts', placesDraftForm);
}

/** Whether the layout keeps the page's searches with the tab's history: the site places something that registers one. */
export function keepsSearches(state: ProjectState): boolean {
  return derived(state, 'keepsSearches', placesSearch);
}
