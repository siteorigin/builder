/** Whether a measured preview load showed the page as it is now. Pure, so the checks are testable. */
import type { GraphNode, ProjectState } from '@shared/types';
import { isBinding, slotChildren } from '@shared/types';
import { SHELL_PARTS, partsShown, type ShellPart } from '@shared/page-shell';
import { collectionIndexAt, previewedEntry, publishedEntryAt } from '@shared/inspect-target';
import { hasArchiveLayout } from '@shared/archives';
import { normalizeRoute } from '@shared/routes';
import { entryNeighbours, materializeTemplate } from '@generator/entry-template';
import type { InspectionDesc, InspectionIssue, InspectionLayout, InspectionRef, InspectionRhythmNote } from '@shared/inspection';
import { inspectionRef } from '@shared/model';

interface Report {
  error?: unknown;
  path?: unknown;
  archive?: unknown;
  sections?: unknown;
  images?: { failed?: unknown; sources?: unknown };
}

/** The bridge lists at most this many image addresses; a longer page cannot be compared image by image. */
const MAX_SOURCES = 200;

/** The address each image on the measured load was given, or null when the load cannot be compared. */
function sourcesOf(r: Report | null): string[] | null {
  const list =
    r && !r.error && Array.isArray(r.images?.sources)
      ? (r.images.sources as unknown[]).filter((s): s is string => typeof s === 'string')
      : null;
  return list && list.length < MAX_SOURCES ? list : null;
}
const fileOf = (state: ProjectState, assetId: string) => {
  const asset = Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  return asset ? '/' + asset.file.replace(/^static\//, '') : null;
};

/**
 * What a check of `key` loads and measures: a page, by its ID, a published collection entry's page, by its address
 * (#2738), an entry's page in the preview, by the entry's ID, a draft's too (#6369), or a collection's index, by its
 * address (#2850). `route`: the address the preview serves it at; `ctx`: how
 * the generator marks the nodes of the tree it shows (`page:<id>`; `template:<collection id>` for an entry, whose page
 * is its collection's entry layout made into that entry's, as the generator writes it; `archive:<collection id>` for an
 * index, whose own layout is its tree, or none with the ready-made cards); `parts`: the shared header and footer it shows.
 */
export interface MeasuredTree {
  route: string;
  ctx: string;
  tree: { rootIds: string[]; nodes: Record<string, GraphNode> };
  parts: ShellPart[];
}

export function measuredTree(state: ProjectState | undefined, key: string): MeasuredTree | null {
  if (!state) return null;
  if (Object.hasOwn(state.pages, key)) {
    const page = state.pages[key];
    return { route: page.route, ctx: `page:${key}`, tree: page, parts: partsShown(page) };
  }
  const found = publishedEntryAt(state, key) ?? previewedEntry(state, key);
  if (!found) {
    const index = collectionIndexAt(state, key);
    if (!index) return null;
    const settings = index.collection.settings;
    const layout = hasArchiveLayout(settings) ? (settings.archiveTemplate as MeasuredTree['tree']) : { rootIds: [], nodes: {} };
    // A loop at the top of the layout renders its rows, with no element of its own to mark it: its rows say nothing of
    // whether the load is current, since an index can list no entries.
    const tree = { ...layout, rootIds: layout.rootIds.filter((id) => layout.nodes[id]?.kind !== 'repeat') };
    return { route: index.route, ctx: `archive:${index.collectionId}`, tree, parts: [...SHELL_PARTS] };
  }
  const { collection, entry, route } = found;
  const id = collection.settings.id;
  return {
    route,
    ctx: `template:${id}`,
    tree: materializeTemplate(state, collection, entry, entryNeighbours(state, id, entry.id)),
    parts: [...SHELL_PARTS]
  };
}

/**
 * Whether the measured load of a collection entry's page ended at another address (a redirect the preview still
 * served, to a sibling entry that renders the same entry layout's sections): it measured another page. Pages are
 * told apart by their own sections.
 */
export function elsewhere(state: ProjectState | undefined, pageId: string, report: unknown): boolean {
  const r = report as Report | null;
  if (!r || r.error || typeof r.path !== 'string' || !state || Object.hasOwn(state.pages, pageId)) return false;
  const shown = measuredTree(state, pageId);
  return !!shown && normalizeRoute(r.path).toLowerCase() !== shown.route.toLowerCase();
}

/**
 * The bridge recognizes an index by its generated heading. Check both directions. A collection index
 * can share an address with a draft page, and an empty draft and a ready-made index both lack sections.
 */
export function indexMismatch(state: ProjectState | undefined, key: string, report: unknown): boolean {
  const r = report as Report | null;
  if (!r || r.error || typeof r !== 'object') return false;
  const shown = measuredTree(state, key);
  return !!shown && shown.ctx.startsWith('archive:') !== (r.archive === true);
}

/** Top-level sections of the page that the measured load did not render. */
export function missingSections(state: ProjectState | undefined, pageId: string, report: unknown): string[] {
  const r = report as Report | null;
  const shown = measuredTree(state, pageId);
  if (!r || r.error || !Array.isArray(r.sections) || !shown) return [];
  const rendered = new Set(r.sections);
  // A repeat at the top of an entry's layout (its list's rows, a query's entries) has no element of its own to mark
  // it: what it repeats does, in each row it shows. (One with no rows is not in the entry's page at all.)
  const roots = shown.tree.rootIds.flatMap((id) => {
    const n = shown.tree.nodes[id];
    return n?.kind === 'repeat' && Array.isArray(n.children) ? n.children : [id];
  });
  return roots.filter((id) => !rendered.has(`${shown.ctx}|${id}`));
}

/** How many images the measured load could not load (see the bridge's image check). */
export function failedImages(report: unknown): number {
  const r = report as Report | null;
  return !r || r.error || typeof r.images?.failed !== 'number' ? 0 : r.images.failed;
}

/**
 * The image nodes a page renders for certain: those under its sections' plain elements, and those placed in a
 * slot that a component built in the editor really shows. (A code component, or a slot with no place in its
 * component, may not show what is put in it. On an entry's page or an index, a repeat may have no rows: a list of the
 * collection's other entries, on its only published one, or of an index with nothing published yet.)
 */
function renderedImageNodes(state: ProjectState, page: MeasuredTree['tree'], entry: boolean) {
  const out: Array<{ assetId: string }> = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    const node = Object.hasOwn(page.nodes, id) ? page.nodes[id] : undefined;
    if (!node || seen.has(id)) return;
    seen.add(id);
    if (node.kind === 'image') {
      if (!isBinding(node.image) && node.image.assetId) out.push({ assetId: node.image.assetId });
    } else if (node.kind === 'element' || (node.kind === 'repeat' && !entry)) node.children.forEach(visit);
    else if (node.kind === 'instance') {
      const def = state.components[node.definitionId];
      if (def?.kind !== 'managed' || !def.tree) return;
      const outlets = new Set(Object.values(def.tree.nodes).flatMap((n) => (n.kind === 'slot' ? [n.slot] : [])));
      for (const slot of Object.keys(node.slots ?? {})) if (outlets.has(slot)) slotChildren(node, slot).forEach(visit);
    }
  };
  page.rootIds.forEach(visit);
  return out;
}

/**
 * Library images the page renders for certain that the measured load did not show: the preview served the page
 * before it caught up with an image change. Images inside components are left out: a design option can hide them.
 */
export function missingImages(state: ProjectState | undefined, pageId: string, report: unknown): string[] {
  const r = report as Report | null;
  const sources = sourcesOf(r);
  const shown = measuredTree(state, pageId);
  if (!sources || !state || !shown) return [];
  const out: string[] = [];
  for (const { assetId } of renderedImageNodes(state, shown.tree, !shown.ctx.startsWith('page:'))) {
    const path = fileOf(state, assetId);
    if (path && !sources.includes(path) && !out.includes(path)) out.push(path);
  }
  return out;
}

/**
 * Library images anywhere in the project: chosen for an image ({ assetId }, or an entry's featured image), or named
 * in any text, property or code (a code component can show a library file by its address). Collections count: a page
 * can show an entry's pictures through a list or a binding, and an entry's page shows them all.
 */
function usedImageFiles(state: ProjectState): Set<string> {
  const used = new Set<string>();
  const text: string[] = [];
  const walk = (v: unknown, depth = 0): void => {
    if (typeof v === 'string') return void text.push(v);
    if (!v || typeof v !== 'object' || depth > 60) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    const o = v as Record<string, unknown>;
    if (typeof o.assetId === 'string') {
      const path = fileOf(state, o.assetId);
      if (path) used.add(path);
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(state.pages);
  walk(state.site);
  walk(state.components);
  walk(state.collections);
  // An entry's featured image is held by its bare asset ID.
  for (const c of Object.values(state.collections ?? {}))
    for (const e of Object.values(c?.entries ?? {})) {
      const path = typeof e?.featuredImage === 'string' ? fileOf(state, e.featuredImage) : null;
      if (path) used.add(path);
    }
  const all = text.join('\n');
  for (const a of Object.values(state.assets.assets)) {
    const path = '/' + a.file.replace(/^static\//, '');
    if (all.includes(path.slice(1))) used.add(path);
  }
  return used;
}

/**
 * Whether code written for this project renders on the page (in its sections or the shared header and footer).
 * Theme code components show library images only through their properties, which are read above.
 */
function showsCode(state: ProjectState, shown: MeasuredTree): boolean {
  const trees = [shown.tree, ...shown.parts.map((part) => state.site.shell[part])];
  return trees.some((t) =>
    Object.values(t.nodes).some((n) => {
      const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
      return def?.kind === 'code' && def.owner === 'project';
    })
  );
}

/**
 * Library images the measured load showed that nothing in the project uses any more: the preview served the
 * page before it caught up with an image change. Files outside the library (the site's own static files) are
 * left alone, and so is a page showing a project's own code component, which can build an image address in ways
 * this cannot follow.
 */
export function staleImages(state: ProjectState | undefined, pageId: string, report: unknown): string[] {
  const r = report as Report | null;
  const sources = sourcesOf(r);
  const shown = measuredTree(state, pageId);
  if (!sources || !state || !shown || showsCode(state, shown)) return [];
  const library = new Set(Object.values(state.assets.assets).map((a) => '/' + a.file.replace(/^static\//, '')));
  const used = usedImageFiles(state);
  const out: string[] = [];
  for (const s of sources) if (library.has(s) && !used.has(s) && !out.includes(s)) out.push(s);
  return out;
}

/**
 * Name every finding, and every note on the page's rhythm, by the element to change (`ref`, see inspectionRef) in
 * place of the preview's raw address (`desc`), which the assistant cannot act on. One whose address names nothing in
 * the project keeps no reference rather than a made-up one.
 */
export function attributeFindings(state: ProjectState | undefined, report: unknown): void {
  const r = report as { issues?: unknown; rhythm?: unknown; targets?: unknown } | null;
  if (!r || typeof r !== 'object') return;
  const resolve = (holder: { desc?: InspectionDesc; ref?: InspectionRef }) => {
    if (!holder.desc) return;
    const ref = state ? inspectionRef(state, holder.desc) : null;
    delete holder.desc;
    delete holder.ref;
    if (ref) holder.ref = ref;
  };
  for (const list of [r.issues, r.rhythm]) {
    if (!Array.isArray(list)) continue;
    for (const item of list as Array<InspectionIssue | InspectionRhythmNote>) {
      if (!item || typeof item !== 'object') continue;
      resolve(item);
      if (item.with && typeof item.with === 'object') resolve(item.with);
    }
  }
  // What sizes and spaces each element asked for names its neighbours and the elements around it the same way.
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  for (const t of list(r.targets) as Array<{ elements?: unknown } | null>)
    for (const e of list(t?.elements) as Array<{ layout?: InspectionLayout } | null>) {
      const l = e?.layout;
      if (!l || typeof l !== 'object') continue;
      const beside = [l.above, l.below, l.left, l.right];
      for (const at of [...beside, ...beside.flatMap((b) => list(b?.from)), ...list(l.within)])
        if (at && typeof at === 'object') resolve(at);
    }
}
