/**
 * The tables visitors see in full (#3443): every table a component's markup shows whole, which its table property says
 * by its `published` mark (TableProp.published), wherever the website renders it. This is the one answer to "which
 * table cells are page content", for checks, find and replace, sample review, search and the Markdown export alike.
 *
 * Each occurrence is one table, named by the table property that edits it, with its columns and rows by their IDs and
 * the value the website shows. A placement's own table is edited on that placement, also when a design hands it to
 * the component that draws it ({ "$prop": … }, as deep as the designs go) or a slot shows it inside another design;
 * a table a design fixes (its own node's value, or one its node takes from the drawing component's default) is
 * edited on that design's node. One table shown in several places is one occurrence with several render sites, each
 * an element: a layout's table is one site for every entry or archive page it shows on. A caller working page by page
 * reads that page's own tree with tableOccurrencesIn.
 *
 * Read from the website as it is published (publishedState), as the generator writes it: its pages, the versions of
 * the shared header and footer it shows, each published entry's page and each archive page (their collection's
 * layout, as that entry or page fills it), and in each the rows of its own lists of a collection's entries. Left out:
 * tables a component does not mark, branches a condition hides (a property's, or a row's in a list of entries), and
 * whatever is hidden at every size, by the page, a design, or a placement's styles for a code component's root (each
 * node by its own styles, as Project health judges them). A
 * table behind UI state a visitor can change (a tab not chosen at first, a closed disclosure) is seen, and counts.
 * What a marked component's own code does with its table (a filter, a toggle) is its own: it is shown in full, and so
 * is whatever a code component's slots are given, as walkRendered counts it.
 *
 * Not read, as no check reads them yet: a design's own lists of a collection's entries (walkRendered gives them no
 * rows), and the generated Shopify pages, whose templates are filled from the store as they open. A site in Coming
 * soon or Maintenance is read as its pages, as Project health reads it; its holding website is holdingState's.
 */
import type { ComponentDefinition, ElementRef, GraphNode, NodeTree, OwnerRef, ProjectState, RichSpan, TableColumn, TableRow, TableValue } from '@shared/types';
import { isBinding } from '@shared/types';
import { cellSpans } from '@shared/table-cells';
import { SHELL_PARTS } from '@shared/page-shell';
import { archivePages } from '@shared/archives';
import { shellVersions, websiteShellMarks } from '@engine/tree';
import { archiveLayout, codePartsHidden, entryArticle, hiddenInDesignEverywhere, hiddenInTree, treeParents, walkRendered, type Scope } from './checks';
import { prepareLoops, type LoopPlace } from './collection-loops';
import { isDraftEntry, siteEntries } from '@shared/collections';
import { publishedState } from './index';

/** Where a table renders: the component whose markup draws it, by its table property, and its node. */
export interface TableRenderSite {
  /**
   * The drawing component's node: in the owner's tree, or in a design entered through `instancePath` (the placements
   * from that tree down). The tree's node that shows it is `instancePath[0] ?? nodeId`.
   */
  at: ElementRef;
  /** The component that draws it, and its table property. */
  definitionId: string;
  prop: string;
}

/** One table a visitor sees, by the property that edits it. */
export interface TableOccurrence {
  /**
   * The table property that edits it: a placement's own, in the page, shared part or collection layout that shows it;
   * or, where a design fixes the table, a node of that design (owner kind `component`).
   */
  owner: OwnerRef;
  nodeId: string;
  prop: string;
  /** What the website shows: its columns, then its rows, each by its ID, a cell's spans keyed by its column's ID. */
  value: TableValue;
  /** Every place it renders, in the order the website shows them. */
  rendersAt: TableRenderSite[];
}

/** Whether a component's markup shows this property's table in full (TableProp.published). */
export const publishesTable = (def: ComponentDefinition, prop: string): boolean => {
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  return schema?.type === 'table' && schema.published === true;
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether a design's tree shows its own table property `prop` in full: it hands the whole table ({ "$prop": prop }) to
 * a component that publishes it, directly or through another design. A code copy of the design (Convert to code) draws
 * the same table, so its property is marked as the design's placements had it shown: read from the copy's own tree,
 * which holds the properties the conversion adds. Static, like any code component's mark: a branch the design never
 * shows still marks the table it would show.
 */
export function designPublishesTable(state: ProjectState, def: ComponentDefinition, prop: string, seen = new Set<string>()): boolean {
  const key = JSON.stringify([def.id, prop]);
  if (!def.tree || seen.has(key)) return false;
  seen.add(key);
  for (const n of Object.values(def.tree.nodes)) {
    const placed = n?.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (n?.kind !== 'instance' || !placed) continue;
    for (const [k, v] of Object.entries(n.props ?? {})) {
      if (!isBinding(v) || !('$prop' in v) || v.$prop !== prop || v.field !== undefined) continue;
      if (placed.kind === 'code' ? publishesTable(placed, k) : designPublishesTable(state, placed, k, seen)) return true;
    }
  }
  return false;
}

/**
 * A table value as visitors read it: each column with an ID once (its name, '' for none, and its alignment), each row
 * with an ID once, and each of its cells under a column, as spans. Nothing is renamed or given an ID: a damaged
 * entry is left out. Null when no column is left, which shows no table.
 */
export function shownTable(v: unknown): TableValue | null {
  if (!isRecord(v)) return null;
  const columns: TableColumn[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(v.columns) ? v.columns : []) {
    if (!isRecord(c) || typeof c.id !== 'string' || seen.has(c.id)) continue;
    seen.add(c.id);
    columns.push({ id: c.id, label: typeof c.label === 'string' ? c.label : '', ...(c.align === 'center' || c.align === 'end' ? { align: c.align } : {}) });
  }
  if (!columns.length) return null;
  const rows: TableRow[] = [];
  const rowIds = new Set<string>();
  for (const r of Array.isArray(v.rows) ? v.rows : []) {
    if (!isRecord(r) || typeof r.id !== 'string' || rowIds.has(r.id)) continue;
    rowIds.add(r.id);
    const cells: Record<string, RichSpan[]> = {};
    const stored = isRecord(r.cells) ? r.cells : {};
    for (const c of columns) cells[c.id] = cellSpans(Object.hasOwn(stored, c.id) ? stored[c.id] : []);
    rows.push({ id: r.id, cells });
  }
  return { columns, rows };
}

/**
 * The table property that edits what a component node shows as `key`: the node's own (a placement in the walked tree,
 * or a design's node), or, while its value is handed down from the design around it ({ "$prop": … }), the property of
 * the placement of that design that holds it, and so on up. Undefined for a value no table property holds: an item's
 * or an object's field, or UI state.
 */
function editAddress(state: ProjectState, owner: OwnerRef, tree: NodeTree, n: GraphNode & { kind: 'instance' }, key: string, scope: Scope, inDef: boolean): Pick<TableOccurrence, 'owner' | 'nodeId' | 'prop'> | undefined {
  if (!inDef) return { owner, nodeId: n.id, prop: key };
  // Each placement entered from the tree down, with the design it places: the node is in the last one's design.
  const chain: Array<{ inst: GraphNode & { kind: 'instance' }; def: ComponentDefinition }> = [];
  let within = tree;
  for (const id of scope.instances ?? []) {
    const inst = Object.hasOwn(within.nodes, id) ? within.nodes[id] : undefined;
    const def = inst?.kind === 'instance' && Object.hasOwn(state.components, inst.definitionId) ? state.components[inst.definitionId] : undefined;
    if (inst?.kind !== 'instance' || !def?.tree) return undefined;
    chain.push({ inst, def });
    within = def.tree;
  }
  if (!chain.length || within.nodes[n.id] !== n) return undefined;
  let at: Pick<TableOccurrence, 'owner' | 'nodeId' | 'prop'> = { owner: { kind: 'component', id: chain[chain.length - 1].def.id }, nodeId: n.id, prop: key };
  let v = Object.hasOwn(n.props, key) ? n.props[key] : undefined;
  for (let i = chain.length - 1; isBinding(v); i--) {
    // A whole property of the design around it, which the placement of that design gives (or takes the default of).
    if (i < 0 || !('$prop' in v) || v.field !== undefined) return undefined;
    const { inst } = chain[i];
    at = { owner: i === 0 ? owner : { kind: 'component', id: chain[i - 1].def.id }, nodeId: inst.id, prop: v.$prop };
    v = Object.hasOwn(inst.props, v.$prop) ? inst.props[v.$prop] : undefined;
  }
  return at;
}

/**
 * Whether a walk leaves a node out, with everything inside it (slots included), because a code component's
 * placement hides its root at every size.
 */
export function codeRootHidden(state: ProjectState, n: GraphNode): boolean {
  const placed = n.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return n.kind === 'instance' && placed?.kind === 'code' && codePartsHidden(placed, n, ['root']);
}

/** One render of a marked table in one tree: the drawing component's node within it, by the placements entered. */
export const tableSiteKey = (n: GraphNode, scope: Scope, inDef: boolean, prop: string) => JSON.stringify([inDef ? (scope.instances ?? []) : [], n.id, prop]);

/** A marked table a walk of one tree reaches (shownTablesInEveryState). */
export interface ReachedTable {
  /** The tree's node that shows it (walkRendered's reportId). */
  layer: string;
  key: string;
  def: ComponentDefinition;
  prop: string;
  value: unknown;
  n: GraphNode & { kind: 'instance' };
  scope: Scope;
  inDef: boolean;
}

/** Whether any code component of the project shows a table in full. */
const anyPublishedTable = (state: ProjectState) => Object.values(state.components).some((d) => d?.kind === 'code' && Object.keys(d.properties ?? {}).some((k) => publishesTable(d, k)));

/**
 * Each marked table one tree shows in any UI state a visitor can reach, once per render site, in the tree's order:
 * for an export that walks what the page ships (`kept`), the tables only a change of state shows (a code table behind
 * a closed disclosure that is not kept in the page), which the projection counts as seen. `prune` is the export's own.
 */
export function shownTablesInEveryState(state: ProjectState, tree: NodeTree, prune: (n: GraphNode, scope: Scope, reportId: string, def: ComponentDefinition | undefined) => boolean): ReachedTable[] {
  if (!anyPublishedTable(state)) return [];
  const out: ReachedTable[] = [];
  const seen = new Set<string>();
  walkRendered(state, tree, {
    everyState: true,
    prune: (n, scope, reportId, def) => prune(n, scope, reportId, def) || codeRootHidden(state, n),
    code: (def, props, reportId, _placement, n, scope, inDef) => {
      for (const prop of Object.keys(def.properties)) {
        if (!publishesTable(def, prop)) continue;
        const key = tableSiteKey(n, scope, inDef, prop);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ layer: reportId, key, def, prop, value: props[prop], n, scope, inDef });
      }
    }
  });
  return out;
}

const addressKey = (a: Pick<TableOccurrence, 'owner' | 'nodeId' | 'prop'>) => JSON.stringify([a.owner.kind, a.owner.id, a.nodeId, a.prop]);
const siteKey = (s: TableRenderSite) => JSON.stringify([s.at.owner.kind, s.at.owner.id, s.at.instancePath, s.at.nodeId, s.definitionId, s.prop]);

/**
 * Adds one tree's tables to `into` (by addressKey), in the order the tree shows them. `place` is the entry whose page
 * or the archive page whose listed entries the tree is, for its lists of entries (prepareLoops) and its feeds.
 */
function collect(state: ProjectState, owner: OwnerRef, stored: NodeTree, place: LoopPlace, into: Map<string, TableOccurrence>): { loops: number } {
  // A copy keeping every node ID, its lists of entries' rows worked out, when it has any.
  const { tree, loops } = prepareLoops(state, stored, { state, ...place });
  const parents = treeParents(tree);
  walkRendered(state, tree, {
    everyState: true,
    loops,
    ...(place.entry ? { entry: place.entry } : {}),
    ...(place.archive ? { archive: { collectionId: place.archive.collectionId } } : {}),
    prune: (n, scope, reportId, def) => {
      // Hidden at every size: by the page (around the placement it is part of), by a design, or, for a code
      // component's placement, by its styles for its root (and so is what its slots show).
      if (hiddenInTree(tree, reportId, parents)) return true;
      if (def?.tree && def.tree.nodes[n.id] === n && hiddenInDesignEverywhere(def, n.id, scope)) return true;
      return codeRootHidden(state, n);
    },
    code: (def, props, _reportId, _placement, n, scope, inDef) => {
      for (const key of Object.keys(def.properties)) {
        if (!publishesTable(def, key)) continue;
        const value = shownTable(props[key]);
        const address = value && editAddress(state, owner, tree, n, key, scope, inDef);
        if (!value || !address) continue;
        const site: TableRenderSite = { at: { owner, instancePath: inDef ? [...(scope.instances ?? [])] : [], nodeId: n.id }, definitionId: def.id, prop: key };
        const k = addressKey(address);
        const had = into.get(k);
        if (!had) into.set(k, { ...address, value, rendersAt: [site] });
        else if (!had.rendersAt.some((s) => siteKey(s) === siteKey(site))) had.rendersAt.push(site);
      }
    }
  });
  return { loops: loops.size };
}

/**
 * The tables one tree shows (see the module comment): a page, a version of a shared part, an entry's page
 * (entryArticle, with `place.entry`) or an archive layout (with `place.archive`, the page's listed entries).
 */
export function tableOccurrencesIn(state: ProjectState, owner: OwnerRef, tree: NodeTree, place: LoopPlace = {}): TableOccurrence[] {
  const out = new Map<string, TableOccurrence>();
  collect(state, owner, tree, place, out);
  return [...out.values()];
}

/**
 * Every table the published website shows (see the module comment): its pages in order, then the shared header and
 * footer, then each published entry's page, then each archive page. `state` is the project as it is edited; drafts
 * are left out, as the website leaves them out.
 */
export function tableOccurrences(state: ProjectState): TableOccurrence[] {
  const live = publishedState(state);
  const out = new Map<string, TableOccurrence>();
  const pages = live.site.pageOrder.filter((id) => Object.hasOwn(live.pages, id)).map((id) => live.pages[id]);
  const entries = siteEntries(live).filter((e) => !isDraftEntry(e.entry));
  const archives = archivePages(live);
  for (const page of pages) collect(live, { kind: 'page', id: page.id }, page, {}, out);
  // Each version of the header and footer some page shows, or an entry's or an archive's page does.
  const elsewhere = entries.length > 0 || archives.length > 0;
  for (const part of SHELL_PARTS) {
    const shown = websiteShellMarks(live, part, pages, elsewhere);
    for (const version of shellVersions(live, part, pages)) if (shown.has(version.mark)) collect(live, { kind: 'shell', id: part }, version.tree, {}, out);
  }
  for (const { collection, entry } of entries) {
    const collectionId = collection.settings.id;
    // With the entry's text, which a design placed there may be handed and shows its table by.
    collect(live, { kind: 'template', id: collectionId }, entryArticle(live, collection, entry, { body: true }), { entry: { collectionId, entryId: entry.id } }, out);
  }
  // A layout with no list of the page's entries shows the same on every archive page: it is read once.
  const same = new Set<string>();
  for (const page of archives) {
    const layout = archiveLayout(live, page.collectionId);
    if (!layout || same.has(page.collectionId)) continue;
    if (!collect(live, { kind: 'archive', id: page.collectionId }, layout, { archive: { collectionId: page.collectionId, entryIds: page.entryIds } }, out).loops) same.add(page.collectionId);
  }
  return [...out.values()];
}
