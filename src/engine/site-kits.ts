/**
 * A new site from one of a theme's site kits (catalogue/content.ts): its pages, shared header and footer, collections
 * with their sample entries, and look. Pages are made first, empty, so every link between them resolves; then each is
 * filled from its layout or its own sections, the header and footer from the kit's, and the collections through the
 * same operations an author would use, so the new site is valid exactly as an edited one is.
 */
import type { AssetRecord, InstanceNode, ListItem, NodeTree, PageDoc, ProjectState } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import { newId } from '@shared/ids';
import type { ThemePack } from '@catalogue/pack';
import type { SiteKit } from '@catalogue/content';
import { applyOperation } from './apply';
import { applyVariation, contentMedia, findPageLayout, placeTree, resolveRefs, sampleAssetId, type PlaceContext } from './theme-content';
import { normalizeProp } from './values';
import { fail } from './tree';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

export function findKit(pack: ThemePack, kitId: string): SiteKit {
  return pack.siteKits?.find((k) => k.id === kitId) ?? fail(`${pack.name} has no site kit "${kitId}".`);
}

/** Every sample picture a kit shows (by ID in the theme): its pages, the layouts they use, its header, footer and collections. */
export function kitMedia(pack: ThemePack, kit: SiteKit): string[] {
  const layouts = kit.pages.flatMap((p) => (p.layout ? [pack.pageLayouts?.find((l) => l.id === p.layout)] : []));
  const collectionLayouts = (kit.collections ?? []).flatMap((c) => [c.entryLayout, c.archiveLayout].map((id) => pack.collectionLayouts?.find((l) => l.id === id)));
  return contentMedia([kit.header, kit.footer, kit.pages, kit.collections, layouts, collectionLayouts]);
}

/**
 * Library records for a theme's sample pictures, under the IDs its content names them by, for a site made with them:
 * the editor imports the files and replaces each record with the one its import makes.
 */
export function provisionalSamples(state: ProjectState, pack: ThemePack, mediaIds: readonly string[]): void {
  for (const id of mediaIds) {
    const m = pack.media?.find((x) => x.id === id);
    if (!m) continue;
    const assetId = sampleAssetId(pack.id, id);
    if (own(state.assets.assets, assetId)) continue;
    const record: AssetRecord = { id: assetId, name: m.name, file: `static/assets/${assetId}.webp`, mime: 'image/webp', bytes: 0, width: m.width, height: m.height, hash: '', kind: 'image', altSuggestion: m.alt, description: `Sample picture from the ${pack.name} theme. Replace it with your own.` };
    state.assets.assets[assetId] = record;
  }
}

/** A menu's rows for the kit's pages and collections, in order, as a header or footer list of links takes them. */
function menuRows(kit: SiteKit, pages: ReadonlyMap<string, string>, state: ProjectState): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const p of kit.pages) if (p.inMenu !== false) rows.push({ id: `i${rows.length + 1}`, label: p.title, link: { type: 'page', target: pages.get(p.key)! } });
  for (const c of kit.collections ?? []) if (c.inMenu && own(state.collections ?? {}, c.key)) rows.push({ id: `i${rows.length + 1}`, label: state.collections[c.key].settings.name, link: { type: 'collection', target: c.key } });
  return rows;
}

/** A header or footer from the kit, its menu filled with the kit's pages unless the kit gives it links of its own. */
function placeShell(state: ProjectState, pack: ThemePack, kit: SiteKit, part: 'header' | 'footer', ctx: PlaceContext): NodeTree {
  const authored = kit[part];
  const tree = placeTree(state, pack, authored, { ...ctx, owner: { kind: 'shell', id: part } }, `Site kit ${kit.name}: its ${part}`);
  for (const n of Object.values(tree.nodes)) {
    if (n.kind !== 'instance') continue;
    const inst = n as InstanceNode;
    const def = state.components[inst.definitionId];
    const schema = own(def.properties, 'links');
    if (schema?.type !== 'list') continue;
    const authoredLinks = Object.values(authored.nodes).some((a) => a.kind === 'instance' && 'componentId' in a && a.componentId === def.componentId && Object.hasOwn(a.props ?? {}, 'links'));
    if (authoredLinks) continue;
    const rows = menuRows(kit, ctx.pages!, state);
    const most = Math.min(schema.max ?? Infinity, schema.maxTopLevel ?? Infinity);
    inst.props.links = (normalizeProp(schema, rows.slice(0, most), state, `${def.name} → ${schema.label}`) as ListItem[]).map((it) => ({ ...it, id: newId('i') }));
  }
  return tree;
}

/**
 * Make `kit` in `s`, a new project's empty state on the kit's theme: pages, header and footer, collections and entries,
 * and the kit's style variation (or `variation`, chosen instead). With sample pictures, their library records are made
 * for the editor to fill in (provisionalSamples).
 */
export function buildKit(s: ProjectState, pack: ThemePack, kit: SiteKit, opts: { siteName: string; withSampleImages: boolean; variation?: string | null }): void {
  if (opts.withSampleImages) provisionalSamples(s, pack, kitMedia(pack, kit));
  const pages = new Map<string, string>();
  for (const p of kit.pages) {
    const id = newId('pg');
    pages.set(p.key, id);
    const doc: PageDoc = {
      schemaVersion: SCHEMA_VERSION,
      id,
      title: p.title,
      route: p.route,
      seo: p.description ? { description: p.description.split('{siteName}').join(opts.siteName) } : {},
      showHeader: p.showHeader ?? true,
      showFooter: p.showFooter ?? true,
      rootIds: [],
      nodes: {}
    };
    s.pages[id] = doc;
    if (p.route === '/') s.site.homePageId = id;
  }
  s.site.pageOrder = kit.pages.map((p) => pages.get(p.key)!);
  if (kit.siteDescription) s.site.description = kit.siteDescription.split('{siteName}').join(opts.siteName);
  const variation = opts.variation === null ? undefined : (opts.variation ?? kit.variation);
  if (variation) applyVariation(s, pack, variation);
  const collections = new Map<string, string>();
  const base: PlaceContext = { siteName: opts.siteName, pages, collections, withMedia: opts.withSampleImages };
  // Collections before the pages: a page may list a collection's entries or link to its index.
  for (const c of kit.collections ?? []) {
    const settings = resolveRefs(s, pack, c.settings, base) as Record<string, unknown>;
    applyOperation(s, { type: 'collection.create', collectionId: c.key, ...settings } as never);
    collections.set(c.key, c.key);
    const col = s.collections[c.key];
    for (const [field, layoutId] of [['template', c.entryLayout], ['archiveTemplate', c.archiveLayout]] as const) {
      if (!layoutId) continue;
      const layout = pack.collectionLayouts?.find((l) => l.id === layoutId) ?? fail(`${pack.name} has no collection layout "${layoutId}".`);
      (col.settings as unknown as Record<string, NodeTree>)[field] = placeTree(s, pack, layout.tree, base, `Collection layout ${layout.name}`);
    }
    for (const e of c.entries) {
      const entry = resolveRefs(s, pack, e, base) as Record<string, unknown>;
      if (entry.featuredImage === '' || entry.featuredImage === null) delete entry.featuredImage;
      applyOperation(s, { type: 'entry.create', collectionId: c.key, ...entry } as never);
    }
  }
  for (const p of kit.pages) {
    const page = s.pages[pages.get(p.key)!];
    const ctx: PlaceContext = { ...base, owner: { kind: 'page', id: page.id }, pageTitle: page.title };
    const layout = p.layout ? findPageLayout(pack, p.layout) : undefined;
    const tree = placeTree(s, pack, layout ? layout.tree : p.tree!, ctx, `Site kit ${kit.name}: the page "${p.key}"`);
    page.rootIds = tree.rootIds;
    page.nodes = tree.nodes;
    if (layout?.showHeader === false && p.showHeader === undefined) page.showHeader = false;
    if (layout?.showFooter === false && p.showFooter === undefined) page.showFooter = false;
  }
  s.site.shell.header = placeShell(s, pack, kit, 'header', base);
  s.site.shell.footer = placeShell(s, pack, kit, 'footer', base);
}
