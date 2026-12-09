/**
 * A new site from one of a theme's site kits (catalogue/content.ts): its pages, shared header and footer, collections
 * with their sample entries, and look. Pages are made first, empty, so every link between them resolves; then each is
 * filled from its layout or its own sections, the header and footer from the kit's, and the collections through the
 * same operations an author would use, so the new site is valid exactly as an edited one is.
 */
import type { AssetRecord, InstanceNode, ListItem, NodeTree, PageDoc, ProjectState } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import { newId } from '@shared/ids';
import { fillSiteName } from '@shared/site-name';
import { withStartTree } from '@shared/start-styles';
import type { ThemePack } from '@catalogue/pack';
import type { SiteKit } from '@catalogue/content';
import { applyOperation } from './apply';
import {
  applyVariation,
  findPageLayout,
  kitMedia,
  placeTree,
  placeTreeIds,
  resolveRefs,
  sampleAssetId,
  type PlaceContext
} from '@engine/theme-content';

export { kitMedia };
import { normalizeProp } from '@engine/values';
import { fail } from '@engine/tree';
import { danglingAuthorReferences, danglingAuthorsMessage } from '@shared/authors';
import { OPERATION_SCHEMAS, type EditOperation } from '@shared/ops';
import { readShopSamples, type ShopSampleImage, type ShopSamples } from '@shared/shop-samples';

/** A kit's collection or entry as the operation that makes it, read through that operation's schema. */
function kitOp<T extends 'collection.create' | 'entry.create'>(type: T, value: Record<string, unknown>, where: string): EditOperation {
  const r = OPERATION_SCHEMAS[type].safeParse(value);
  if (!r.success) fail(`${where}: ${r.error.issues[0]?.path.join('.') || 'its fields'}: ${r.error.issues[0]?.message ?? 'not valid'}`);
  return r.data as EditOperation;
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

export function findKit(pack: ThemePack, kitId: string): SiteKit {
  return pack.siteKits?.find((k) => k.id === kitId) ?? fail(`${pack.name} has no site kit "${kitId}".`);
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
    const record: AssetRecord = {
      id: assetId,
      name: m.name,
      file: `static/assets/${assetId}.webp`,
      mime: 'image/webp',
      bytes: 0,
      width: m.width,
      height: m.height,
      hash: '',
      kind: 'image',
      createdAt: new Date().toISOString(),
      altSuggestion: m.alt,
      description: `Sample picture from the ${pack.name} theme. Replace it with your own.`
    };
    state.assets.assets[assetId] = record;
  }
}

/** A menu's rows for the kit's pages and collections, in order, as a header or footer list of links takes them. */
function menuRows(kit: SiteKit, pages: ReadonlyMap<string, string>, state: ProjectState): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const p of kit.pages)
    if (p.inMenu !== false) rows.push({ id: `i${rows.length + 1}`, label: p.title, link: { type: 'page', target: pages.get(p.key)! } });
  for (const c of kit.collections ?? [])
    if (c.inMenu && own(state.collections ?? {}, c.key))
      rows.push({ id: `i${rows.length + 1}`, label: state.collections[c.key].settings.name, link: { type: 'collection', target: c.key } });
  return rows;
}

/** A header or footer from the kit, its menu filled with the kit's pages unless the kit gives it links of its own. */
function placeShell(state: ProjectState, pack: ThemePack, kit: SiteKit, part: 'header' | 'footer', ctx: PlaceContext): NodeTree {
  const authored = kit[part];
  const { tree, ids } = placeTreeIds(
    state,
    pack,
    authored,
    { ...ctx, owner: { kind: 'shell', id: part } },
    `Site kit ${kit.name}: its ${part}`
  );
  for (const [from, id] of ids) {
    const n = tree.nodes[id];
    if (n.kind !== 'instance') continue;
    const inst = n as InstanceNode;
    const def = state.components[inst.definitionId];
    const schema = own(def.properties, 'links');
    if (schema?.type !== 'list') continue;
    // Each placement on its own: one the kit gave links keeps them.
    const a = authored.nodes[from];
    if ('componentId' in a && Object.hasOwn(a.props ?? {}, 'links')) continue;
    const rows = menuRows(kit, ctx.pages!, state);
    const most = Math.min(schema.max ?? Infinity, schema.maxTopLevel ?? Infinity);
    inst.props.links = (normalizeProp(schema, rows.slice(0, most), state, `${def.name} → ${schema.label}`) as ListItem[]).map((it) => ({
      ...it,
      id: newId('i')
    }));
  }
  return withStartTree(tree);
}

/**
 * A kit's sample shop (#5045) once its pictures are the project's: a picture the new site has none of (sample pictures
 * turned off) is left out, so its products and collections show without one.
 */
function kitShopSamples(samples: ShopSamples): ShopSamples {
  const shown = (img: ShopSampleImage) => !('assetId' in img) || (typeof img.assetId === 'string' && !!img.assetId);
  return {
    ...(samples.collections && {
      collections: samples.collections.map(({ image, ...c }) => (image && shown(image) ? { ...c, image } : c))
    }),
    ...(samples.products && { products: samples.products.map((p) => (p.images ? { ...p, images: p.images.filter(shown) } : p)) })
  };
}

/**
 * Make `kit` in `s`, a new project's empty state on the kit's theme: pages, header and footer, collections and entries,
 * and the kit's style variation (or `variation`, chosen instead). With sample pictures, their library records are made
 * for the editor to fill in (provisionalSamples).
 */
export function buildKit(
  s: ProjectState,
  pack: ThemePack,
  kit: SiteKit,
  opts: { siteName: string; withSampleImages: boolean; variation?: string | null }
): void {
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
      seo: p.description ? { description: fillSiteName(p.description, opts.siteName) } : {},
      showHeader: p.showHeader ?? true,
      showFooter: p.showFooter ?? true,
      rootIds: [],
      nodes: {}
    };
    s.pages[id] = doc;
    if (p.route === '/') s.site.homePageId = id;
  }
  s.site.pageOrder = kit.pages.map((p) => pages.get(p.key)!);
  if (kit.siteDescription) s.site.description = fillSiteName(kit.siteDescription, opts.siteName);
  const variation = opts.variation === null ? undefined : (opts.variation ?? kit.variation);
  if (variation) applyVariation(s, pack, variation);
  const collections = new Map<string, string>();
  const base: PlaceContext = { siteName: opts.siteName, pages, collections, withMedia: opts.withSampleImages };
  // Collections before the pages: a page may list a collection's entries or link to its index.
  for (const c of kit.collections ?? []) {
    const settings = resolveRefs(s, pack, c.settings, base) as Record<string, unknown>;
    // The kit's settings are data: read as the operation reads them, its fields only, its type and target the app's.
    applyOperation(
      s,
      kitOp(
        'collection.create',
        { ...settings, type: 'collection.create', collectionId: c.key, addToNavigation: false },
        `Site kit ${kit.name}: the collection "${c.key}"`
      )
    );
    collections.set(c.key, c.key);
    const col = s.collections[c.key];
    for (const [field, layoutId] of [
      ['template', c.entryLayout],
      ['archiveTemplate', c.archiveLayout]
    ] as const) {
      if (!layoutId) continue;
      const layout = pack.collectionLayouts?.find((l) => l.id === layoutId) ?? fail(`${pack.name} has no collection layout "${layoutId}".`);
      (col.settings as unknown as Record<string, NodeTree>)[field] = withStartTree(
        placeTree(s, pack, layout.tree, base, `Collection layout ${layout.name}`)
      );
    }
    for (const e of c.entries) {
      const entry = resolveRefs(s, pack, e, base) as Record<string, unknown>;
      if (entry.featuredImage === '' || entry.featuredImage === null) delete entry.featuredImage;
      const { imported: _imported, redirectFrom: _from, ...fields } = entry;
      void _imported;
      void _from;
      applyOperation(
        s,
        kitOp('entry.create', { ...fields, type: 'entry.create', collectionId: c.key }, `Site kit ${kit.name}: an entry of "${c.key}"`)
      );
    }
  }
  for (const p of kit.pages) {
    const page = s.pages[pages.get(p.key)!];
    const ctx: PlaceContext = { ...base, owner: { kind: 'page', id: page.id }, pageTitle: page.title };
    const layout = p.layout ? findPageLayout(pack, p.layout) : undefined;
    // A new project starts with no changes: its starter's elements start with the styles they arrive with (#4172).
    const tree = withStartTree(placeTree(s, pack, layout ? layout.tree : p.tree!, ctx, `Site kit ${kit.name}: the page "${p.key}"`));
    page.rootIds = tree.rootIds;
    page.nodes = tree.nodes;
    if (layout?.showHeader === false && p.showHeader === undefined) page.showHeader = false;
    if (layout?.showFooter === false && p.showFooter === undefined) page.showFooter = false;
  }
  s.site.shell.header = placeShell(s, pack, kit, 'header', base);
  s.site.shell.footer = placeShell(s, pack, kit, 'footer', base);
  // Its words take the site's name, unless that would make two of its products or options alike: then they keep the kit's own.
  if (kit.shopSamples) {
    const named = kitShopSamples(resolveRefs(s, pack, kit.shopSamples, base) as ShopSamples);
    s.site.shopSamples = readShopSamples(named).ok
      ? named
      : kitShopSamples(resolveRefs(s, pack, kit.shopSamples, { ...base, siteName: undefined }) as ShopSamples);
  }
  // Its posts and collections credit only authors the new site has (#4327), which a kit's operations, applied one at a
  // time, never check as a batch does.
  const unnamed = danglingAuthorReferences(s);
  if (unnamed.length) fail(`Site kit ${kit.name}: ${danglingAuthorsMessage(s, unnamed)}`);
}
