/**
 * Placing a theme's content in a project (catalogue/content.ts): a page layout on a new page, a pattern where Insert
 * puts it, a site kit as a whole new site, a collection layout for a collection's entries, a style variation over the
 * site's tokens. Every node gets an ID of its own, every component the content places is installed from the theme that
 * ships it, and every placeholder (`@page:…`, `@media:…`, `@collection:…`, `{siteName}`, `{pageTitle}`) is resolved.
 * What is placed is the project's own from then on: nothing keeps it tied to the theme.
 */
import { opaqueDataAttributes } from '@shared/data-attributes';
import type {
  ComponentDefinition,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListItem,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  PropSchema,
  TokenValue
} from '@shared/types';
import { isBinding } from '@shared/types';
import { newId, stableHash } from '@shared/ids';
import { fillSiteName } from '@shared/site-name';
import { recordedVariation } from '@shared/style-variation';
import { withStartTree } from '@shared/start-styles';
import { findTheme, getTheme } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import {
  CONTENT_REF_RE,
  type PackInstanceNode,
  type PackNode,
  type PackTree,
  type PageLayout,
  type Pattern,
  type SiteKit,
  type StyleVariation
} from '@catalogue/content';
import { installComponent, makeInstance, clone } from './install';
import { normalizeProp } from './values';
import { fillBusinessDetails } from './business-details';
import { fail } from './tree';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** How placeholders are resolved where the content is placed. */
export interface PlaceContext {
  /** The document the content goes in: a page's business details are filled in where its sections show samples. */
  owner?: OwnerRef;
  siteName?: string;
  pageTitle?: string;
  /** Kit page key → page ID, while a kit is made. Without it `@page:<key>` finds the page at `/<key>/`. */
  pages?: ReadonlyMap<string, string>;
  /** Kit collection key → collection ID. */
  collections?: ReadonlyMap<string, string>;
  /**
   * Whether sample pictures are wanted (the default): `@media:<id>` then names the picture's asset once it is in the
   * project's library (the editor imports a theme's pictures before placing its content, a new site's along with it).
   * Without it, or before it is imported, no picture.
   */
  withMedia?: boolean;
}

/** The asset ID a theme's sample picture takes in a project: the same for every project, so a kit can name it before it is imported. */
export function sampleAssetId(packId: string, mediaId: string): string {
  const key = `${packId}\u0000${mediaId}`;
  return `a_${stableHash(key)}${stableHash(`${mediaId}\u0000${packId}`)}`;
}

/** The project page `@page:<key>` names outside a kit: Home for `home`, else the page at `/<key>/`. */
function pageByKey(state: ProjectState, key: string): string | undefined {
  if (key === 'home') return state.site.homePageId || undefined;
  return Object.values(state.pages).find((p) => p.route === `/${key}/` && !p.draft)?.id;
}

/** The labels a link field pairs with, cleared when the link can't be made: `actionLink` → `actionLabel`, `link` → `label` / `linkLabel`. */
const pairedLabels = (key: string): string[] =>
  key === 'link' ? ['label', 'linkLabel'] : key.endsWith('Link') ? [`${key.slice(0, -4)}Label`] : [];

/**
 * A copy of `value` with its placeholders resolved: text placeholders in every string, page links to the page (or no
 * link, clearing its label), sample pictures to their assets (or none), collections to the kit's.
 */
export function resolveRefs(state: ProjectState, pack: ThemePack, value: unknown, ctx: PlaceContext): unknown {
  const text = (s: string) => {
    let out = s;
    if (ctx.siteName !== undefined) out = fillSiteName(out, ctx.siteName);
    if (ctx.pageTitle !== undefined) out = out.split('{pageTitle}').join(ctx.pageTitle);
    return out;
  };
  const ref = (s: string): { kind: string; key: string } | null => {
    const m = CONTENT_REF_RE.exec(s);
    return m ? { kind: m[1], key: m[2] } : null;
  };
  // The loader refuses content naming a picture its pack lacks; one built without (a test's) shows none.
  const mediaAsset = (id: string): string | null => {
    if (!pack.media?.some((m) => m.id === id)) return null;
    const asset = sampleAssetId(pack.id, id);
    return ctx.withMedia !== false && own(state.assets.assets, asset) ? asset : null;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const r = ref(v);
      if (r?.kind === 'collection') return ctx.collections?.get(r.key) ?? (own(state.collections ?? {}, r.key) ? r.key : '');
      if (r?.kind === 'page') return ctx.pages?.get(r.key) ?? pageByKey(state, r.key) ?? '';
      // A picture as its bare asset ID (image properties take one): none is no picture.
      if (r?.kind === 'media') return mediaAsset(r.key);
      return text(v);
    }
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    // A sample picture: its asset when pictures are wanted, with the theme's description unless the content gives one.
    if (typeof o.assetId === 'string' && ref(o.assetId)?.kind === 'media') {
      const id = ref(o.assetId)!.key;
      const media = pack.media?.find((m) => m.id === id);
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o)) if (k !== '__proto__') out[k] = k === 'assetId' ? mediaAsset(id) : walk(x);
      if ((typeof out.alt !== 'string' || !out.alt) && media) out.alt = media.alt;
      return out as unknown as ImageValue;
    }
    const out: Record<string, unknown> = {};
    const cleared: string[] = [];
    for (const [k, x] of Object.entries(o)) {
      // Pack data is JSON: an own "__proto__" key would set the copy's prototype rather than a value.
      if (k === '__proto__') continue;
      // A node's own data attributes are literal text for a script, never a placeholder (#5390).
      if (opaqueDataAttributes(o, k)) {
        out[k] = structuredClone(x);
        continue;
      }
      const link = x as Partial<LinkValue> | null;
      if (link && typeof link === 'object' && !Array.isArray(link) && typeof link.target === 'string' && ref(link.target)) {
        const r = ref(link.target)!;
        const target =
          r.kind === 'page'
            ? (ctx.pages?.get(r.key) ?? pageByKey(state, r.key))
            : r.kind === 'collection'
              ? (ctx.collections?.get(r.key) ?? (own(state.collections ?? {}, r.key) ? r.key : undefined))
              : undefined;
        if (target) out[k] = { ...(walk(link) as object), target };
        else {
          out[k] = { type: 'none', target: '' };
          cleared.push(...pairedLabels(k));
        }
        continue;
      }
      out[k] = walk(x);
    }
    for (const k of cleared) if (typeof out[k] === 'string') out[k] = '';
    return out;
  };
  return walk(value);
}

/** Every node a tree reaches from its top level, each once, failing on a missing or repeated one. */
function reachable(tree: PackTree, where: string): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  const visit = (id: string) => {
    if (seen.has(id)) fail(`${where}: node "${id}" is placed twice.`);
    const n = own(tree.nodes, id) ?? fail(`${where}: node "${id}" is missing.`);
    seen.add(id);
    order.push(id);
    for (const ids of packChildLists(n)) ids.forEach(visit);
  };
  tree.rootIds.forEach(visit);
  return order;
}

/** A theme content node's lists of children: an element's, a repeat's, a slot's fallback, a placement's slots. */
export function packChildLists(n: PackNode): string[][] {
  if (n.kind === 'element' || n.kind === 'repeat') return [n.children ?? []];
  if (n.kind === 'slot') return Array.isArray(n.children) ? [n.children] : [];
  if ('componentId' in n) return Object.values(n.slots ?? {}).filter(Array.isArray);
  return [];
}

/** Give a list's authored items IDs, so the value normalizer reads them as items. */
function withItemIds(schema: PropSchema, v: unknown): unknown {
  if (schema.type !== 'list' || !Array.isArray(v)) return v;
  return (v as Array<Record<string, unknown>>).map((it, i) =>
    it && typeof it === 'object' && typeof it.id !== 'string' ? { id: `item-${i + 1}`, ...it } : it
  );
}

/** Told of every placement's own values as placed, while a kit's sample copy is read (site-kits.ts kitStarterCopy). */
let noting: ((componentId: string, props: Record<string, unknown>) => void) | null = null;
export function notePlacements<T>(note: (componentId: string, props: Record<string, unknown>) => void, run: () => T): T {
  noting = note;
  try {
    return run();
  } finally {
    noting = null;
  }
}

/** One placement as the project stores it: the component installed from `pack`, its authored values over its defaults. */
function placeInstance(
  state: ProjectState,
  pack: ThemePack,
  n: PackInstanceNode,
  id: string,
  ctx: PlaceContext,
  where: string
): InstanceNode {
  if (!pack.components.some((c) => c.componentId === n.componentId)) fail(`${where}: ${pack.name} has no component "${n.componentId}".`);
  const def: ComponentDefinition = state.components[installComponent(state, n.componentId, pack.id)];
  if (def.category === 'shell' && ctx.owner?.kind !== 'shell')
    fail(`${where}: the shared header and footer go only in a site kit's header and footer.`);
  const variants: Record<string, string> = {};
  for (const [axis, option] of Object.entries(n.variants ?? {})) {
    const a = own(def.variantAxes ?? {}, axis);
    if (!a || typeof option !== 'string' || !own(a.options, option))
      fail(`${where}: ${def.name} has no option "${String(option)}" on "${axis}".`);
    variants[axis] = option as string;
  }
  const inst = makeInstance(def, {}, variants);
  inst.id = id;
  const given = resolveRefs(state, pack, n.props ?? {}, ctx) as Record<string, unknown>;
  const itemIds = new Map<string, string>();
  for (const [k, v] of Object.entries(given)) {
    const schema = own(def.properties, k) ?? fail(`${where}: ${def.name} has no property "${k}".`);
    // A collection layout reads the entry (`{ $entry: field }`): the binding is kept as it is.
    if (isBinding(v)) {
      inst.props[k] = clone(v);
      continue;
    }
    inst.props[k] = normalizeProp(schema, withItemIds(schema, v), state, `${def.name} → ${schema.label}`);
    if (schema.type === 'list' && Array.isArray(inst.props[k]))
      inst.props[k] = (inst.props[k] as ListItem[]).map((it) => {
        const id = newId('i');
        itemIds.set(it.id, id);
        return { ...it, id };
      });
  }
  // A link the content names but this project lacks is no link, and the words that went with it, the component's
  // own default included, go with it.
  for (const [k, v] of Object.entries(n.props ?? {})) {
    const target = v && typeof v === 'object' && !Array.isArray(v) ? (v as { target?: unknown }).target : undefined;
    const now = given[k] as Partial<LinkValue> | undefined;
    if (typeof target === 'string' && CONTENT_REF_RE.test(target) && now?.type === 'none')
      for (const label of pairedLabels(k)) if (own(def.properties, label) && !own(given, label)) inst.props[label] = '';
  }
  for (const key of ['name', 'anchor', 'overrides', 'itemOverrides', 'appear', 'listSources', 'when', 'unless'] as const) {
    const v = (n as unknown as Record<string, unknown>)[key];
    if (v !== undefined) (inst as unknown as Record<string, unknown>)[key] = clone(v);
  }
  // Styles for one item follow it to its new ID.
  if (inst.itemOverrides)
    for (const part of Object.values(inst.itemOverrides))
      part.items = Object.fromEntries(
        Object.entries(part.items ?? {}).flatMap(([id, s]) => (itemIds.has(id) ? [[itemIds.get(id)!, s]] : []))
      );
  noting?.(def.componentId, Object.fromEntries(Object.keys(given).map((k) => [k, clone(inst.props[k])])));
  if (ctx.owner && ctx.owner.kind !== 'component') fillBusinessDetails(state, ctx.owner, inst, given);
  return inst;
}

/**
 * A copy of theme content as project nodes: every node with a new ID, the components it places installed from
 * `pack`, its placeholders resolved. The returned tree is not attached anywhere yet.
 */
export function placeTree(state: ProjectState, pack: ThemePack, tree: PackTree, ctx: PlaceContext, where: string): NodeTree {
  return placeTreeIds(state, pack, tree, ctx, where).tree;
}

/** placeTree, with the new ID each of the content's nodes was given. */
export function placeTreeIds(
  state: ProjectState,
  pack: ThemePack,
  tree: PackTree,
  ctx: PlaceContext,
  where: string
): { tree: NodeTree; ids: Map<string, string> } {
  const order = reachable(tree, where);
  const ids = new Map(order.map((id) => [id, newId('n')]));
  const remap = (list: string[] | undefined) => (list ?? []).map((id) => ids.get(id)!);
  const nodes: Record<string, GraphNode> = {};
  for (const old of order) {
    const n = tree.nodes[old];
    const id = ids.get(old)!;
    if ('componentId' in n && n.kind === 'instance') {
      const inst = placeInstance(state, pack, n, id, ctx, where);
      if (n.slots) inst.slots = Object.fromEntries(Object.entries(n.slots).map(([slot, list]) => [slot, remap(list)]));
      nodes[id] = inst;
      continue;
    }
    const copy = resolveRefs(state, pack, n, ctx) as GraphNode & { children?: string[] };
    copy.id = id;
    if (Array.isArray(copy.children)) copy.children = remap(copy.children);
    nodes[id] = copy;
  }
  return { tree: { rootIds: remap(tree.rootIds), nodes }, ids };
}

/** The installed theme a piece of content comes from: the site's theme unless another is named. */
export function contentPack(state: ProjectState, packId?: string): ThemePack {
  if (!packId || packId === state.site.themeId) return getTheme(state.site.themeId);
  return findTheme(packId) ?? fail(`The theme "${packId}" is not installed.`);
}

export function findPageLayout(pack: ThemePack, id: string): PageLayout {
  return pack.pageLayouts?.find((l) => l.id === id) ?? fail(`${pack.name} has no page layout "${id}".`);
}

export function findPattern(pack: ThemePack, id: string): Pattern {
  return pack.patterns?.find((p) => p.id === id) ?? fail(`${pack.name} has no pattern "${id}".`);
}

export function findVariation(pack: ThemePack, id: string): StyleVariation {
  return pack.styleVariations?.find((v) => v.id === id) ?? fail(`${pack.name} has no style variation "${id}".`);
}

/** Fill a new page from one of a theme's page layouts. */
export function addPageLayout(
  state: ProjectState,
  page: PageDoc,
  pack: ThemePack,
  layoutId: string,
  ctx: Omit<PlaceContext, 'owner' | 'pageTitle'> = {}
): void {
  const layout = findPageLayout(pack, layoutId);
  const tree = placeTree(
    state,
    pack,
    layout.tree,
    { ...ctx, owner: { kind: 'page', id: page.id }, pageTitle: page.title, siteName: ctx.siteName ?? state.site.name },
    `Page layout ${layout.name}`
  );
  page.rootIds.push(...tree.rootIds);
  // A page made from a layout starts as a starter's page does: its elements' styles are no changes yet (#4172).
  Object.assign(page.nodes, withStartTree(tree).nodes);
  if (layout.showHeader === false) page.showHeader = false;
  if (layout.showFooter === false) page.showFooter = false;
}

/** The components (by ID in their theme) a page layout places at its top level, for a picker's summary. */
export function layoutSections(pack: ThemePack, layout: { tree: PackTree }): string[] {
  return layout.tree.rootIds.flatMap((id) => {
    const n = own(layout.tree.nodes, id);
    if (!n) return [];
    if ('componentId' in n) return [pack.components.find((c) => c.componentId === n.componentId)?.name ?? n.componentId];
    return [n.name ?? 'Section'];
  });
}

/** Whether the node tree holds a placement (theme content with components, not just elements and text). */
export function placesComponents(tree: PackTree | NodeTree): boolean {
  return Object.values(tree.nodes).some((n) => n.kind === 'instance');
}

/** The sample pictures (by ID in the theme) a piece of theme content shows, so the editor can import them before placing it. */
export function contentMedia(value: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      const m = CONTENT_REF_RE.exec(v);
      if (m?.[1] === 'media') out.add(m[2]);
      return;
    }
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!opaqueDataAttributes(v, k)) walk(x);
  };
  walk(value);
  return [...out];
}

/**
 * The sample pictures (by ID in their theme) that a batch's page layouts (page.create's `layoutId`) and patterns
 * (pattern.insert) show and the project's library doesn't have yet (#4055), by theme. The editor adds them in the same
 * change as the content that shows them. One the batch adds itself (asset.add) is not wanted again. An operation naming
 * a theme, layout or pattern the project can't find adds none: applying it refuses the batch.
 */
export function samplesWanted(state: ProjectState, operations: readonly unknown[]): Array<{ pack: ThemePack; media: string[] }> {
  const wanted = new Map<string, { pack: ThemePack; media: Set<string> }>();
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const ops = operations.map((o) => (o && typeof o === 'object' ? o : {}) as Record<string, unknown>);
  const adding = new Set(ops.flatMap((op) => (op.type === 'asset.add' ? (text((op.asset as { id?: unknown } | null)?.id) ?? []) : [])));
  for (const op of ops) {
    const layoutId = op.type === 'page.create' ? text(op.layoutId) : undefined;
    const patternId = op.type === 'pattern.insert' ? text(op.patternId) : undefined;
    if (!layoutId && !patternId) continue;
    let pack: ThemePack;
    try {
      pack = contentPack(state, text(layoutId ? op.layoutTheme : op.packId));
    } catch {
      continue;
    }
    const content = layoutId ? pack.pageLayouts?.find((l) => l.id === layoutId) : pack.patterns?.find((p) => p.id === patternId);
    for (const id of content ? contentMedia(content.tree) : []) {
      const asset = sampleAssetId(pack.id, id);
      if (!pack.media?.some((m) => m.id === id) || own(state.assets.assets, asset) || adding.has(asset)) continue;
      const entry = wanted.get(pack.id) ?? { pack, media: new Set<string>() };
      entry.media.add(id);
      wanted.set(pack.id, entry);
    }
  }
  return [...wanted.values()].map(({ pack, media }) => ({ pack, media: [...media] }));
}

/** Every sample picture a kit shows (by ID in the theme): its pages, the layouts they use, its header, footer and collections. */
export function kitMedia(pack: ThemePack, kit: SiteKit): string[] {
  const layouts = kit.pages.flatMap((p) => (p.layout ? [pack.pageLayouts?.find((l) => l.id === p.layout)] : []));
  const collectionLayouts = (kit.collections ?? []).flatMap((c) =>
    [c.entryLayout, c.archiveLayout].map((id) => pack.collectionLayouts?.find((l) => l.id === id))
  );
  return contentMedia([kit.header, kit.footer, kit.pages, kit.collections, layouts, collectionLayouts, kit.shopSamples]);
}

/**
 * Apply a style variation: its token values become the site's, over the theme's, and the site's styles record it as
 * the look they start from (`TokensDoc.variation`). `null` takes the site back to the theme's own look: every token a
 * variation sets goes back to the theme's value, and the record goes. Overrides of tokens no variation sets are kept.
 */
export function applyVariation(state: ProjectState, pack: ThemePack, variationId: string | null): void {
  const v = variationId === null ? null : findVariation(pack, variationId);
  // A variation is a whole look, not a change to the last one: every token any of the theme's variations sets goes back
  // to the theme's own value first, so one variation after another never leaves the first one's colours behind. The
  // recorded one's tokens too, for a variation a newer release of the theme no longer has.
  const before = recordedVariation(state.tokens)?.tokens ?? {};
  for (const other of pack.styleVariations ?? []) for (const id of Object.keys(other.tokens)) delete state.tokens.overrides[id];
  for (const id of Object.keys(before)) delete state.tokens.overrides[id];
  delete state.tokens.variation;
  if (!v) return;
  const tokens: Record<string, TokenValue> = {};
  for (const [id, value] of Object.entries(v.tokens)) {
    if (!pack.tokens.some((t) => t.id === id)) continue;
    state.tokens.overrides[id] = clone(value);
    tokens[id] = clone(value);
  }
  state.tokens.variation = { id: v.id, name: v.name, tokens };
}
