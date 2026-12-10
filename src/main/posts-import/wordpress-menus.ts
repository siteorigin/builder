/**
 * A WordPress site's navigation menus (#3706), read from its `nav_menu` terms and `nav_menu_item` items, whatever the
 * site was read from: each menu's links in the order the site shows them, nested as it nests them, and where each goes
 * among what the import brings. The plan (plan.ts) turns them into links of the project's header or footer menu.
 */
import { htmlToPlain } from '@shared/html-reader';
import { clipLabel } from './menus';
import type { SourceMenu, SourceMenuItem, SourceMenuTarget } from './source';
import type { WordPressItem, WordPressSite } from './wordpress-site';

/** The meta of a menu item a menu is made from: what it points at, its address, the item it is under, how it opens. */
export const MENU_ITEM_META: ReadonlySet<string> = new Set([
  '_menu_item_type',
  '_menu_item_object',
  '_menu_item_object_id',
  '_menu_item_menu_item_parent',
  '_menu_item_url',
  '_menu_item_target'
]);

/** The longest label read: a menu's own field shortens it further, and the review shows what it keeps. */
const LABEL_CHARS = 200;
/** The most links read of one menu, and the most menus read: a menu longer than this is no site's navigation. */
const MAX_MENU_ITEMS = 500;
const MAX_MENUS = 50;
/** The longest ID a menu is chosen by: the review sends it back to commit. */
export const MENU_ID_CHARS = 200;

/** What the conversion knows of the site, for finding where each menu item goes. */
export interface MenuContext {
  /** The post or page this read brings for the site's item `id`. */
  imported(id: string): { kind: 'post' | 'page'; key: string } | undefined;
  /** The ID of the page that listed the site's latest posts (`page_for_posts`), which the collection's index is here. */
  postsPage?: string;
  /** The post or page this read brings at an old address of the site, as a path a static site writes (`/about/`). */
  atPath(path: string): { kind: 'post' | 'page'; key: string } | undefined;
  /** Why the site's item `item` (a post, page or other type's) is not brought by this read. */
  why(item: Pick<WordPressItem, 'type' | 'status' | 'password' | 'id'>): string;
  /** The site's own address (`https://example.com/blog`), whose path is its Home: empty when it names none. */
  home: string;
}

const plain = (html: string) =>
  clipLabel(
    htmlToPlain(html.slice(0, LABEL_CHARS * 20))
      .replace(/\s+/g, ' ')
      .trim(),
    LABEL_CHARS
  );

/** A path as a static site writes it: decoded, with a slash at each end. */
function sitePath(pathname: string): string {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    // As written.
  }
  if (!p.startsWith('/')) p = `/${p}`;
  return p.endsWith('/') ? p : `${p}/`;
}

/**
 * The menus of `site` whose items are `items` (its `nav_menu_item` items, in the site's order), with the number of those
 * items that are in no menu read. Read before the conversion lets go of the site's items: the titles a link with no
 * words of its own takes are looked up among them.
 */
export function wordpressMenus(
  site: WordPressSite,
  items: readonly WordPressItem[],
  ctx: MenuContext
): { menus: SourceMenu[]; left: number } {
  // Each menu by its slug, in the order the site defines them; a menu its items name that the site doesn't define, after.
  const bySlug = new Map<string, { id: string; name: string; locations: string[]; items: WordPressItem[] }>();
  for (const t of site.terms) {
    if (t.taxonomy !== 'nav_menu' || !t.slug || bySlug.has(t.slug)) continue;
    const locations = site.menus?.find((m) => m.term.id === t.id)?.locations ?? [];
    bySlug.set(t.slug, { id: t.id || t.slug, name: t.name, locations: [...locations], items: [] });
  }
  let left = 0;
  // Each item once, by its ID, which the links under it name it by: a second with the same ID (a damaged export) is left.
  const seen = new Set<string>();
  for (const item of items) {
    const membership = item.terms.find((t) => t.taxonomy === 'nav_menu' && t.slug);
    const again = !!item.id && seen.has(item.id);
    seen.add(item.id);
    // Only a published item shows in its menu: WordPress keeps the Customizer's unsaved ones as drafts.
    if (!membership || item.status !== 'publish' || again) {
      left++;
      continue;
    }
    let menu = bySlug.get(membership.slug);
    if (!menu) bySlug.set(membership.slug, (menu = { id: membership.slug, name: membership.name, locations: [], items: [] }));
    menu.items.push(item);
  }
  // A menu is chosen by its ID: one too long to send back is left, its items with it.
  const menus = [...bySlug.values()].filter((m) => m.items.length && (m.id.length <= MENU_ID_CHARS || ((left += m.items.length), false)));
  for (const m of menus.slice(MAX_MENUS)) left += m.items.length;
  const kept = menus.slice(0, MAX_MENUS);

  // The site's items the menus link to, for their titles and why one isn't imported: one pass over the site.
  const wanted = new Set<string>();
  for (const m of kept) for (const it of m.items) if (meta(it, '_menu_item_type') === 'post_type') wanted.add(objectId(it));
  const targets = new Map<string, WordPressItem>();
  if (wanted.size) for (const it of site.items) if (wanted.has(it.id) && !targets.has(it.id)) targets.set(it.id, it);

  let origin = '';
  let homePath = '/';
  try {
    const home = new URL(ctx.home);
    if (/^https?:$/.test(home.protocol)) {
      origin = home.origin;
      homePath = sitePath(home.pathname);
    }
  } catch {
    // An export that names no address of its own: a link to it is one to somewhere else.
  }

  const out: SourceMenu[] = [];
  for (const m of kept) {
    const ordered = inMenuOrder(m.items);
    const links = ordered.slice(0, MAX_MENU_ITEMS);
    left += ordered.length - links.length;
    const read: SourceMenuItem[] = links.map(({ item, parent }) => {
      const { target, fallback } = targetOf(item, site, targets, ctx, origin, homePath);
      const label = plain(item.title) || fallback || 'Untitled';
      return {
        id: item.id,
        ...(parent ? { parent } : {}),
        label,
        ...(meta(item, '_menu_item_target') === '_blank' ? { newTab: true as const } : {}),
        target
      };
    });
    out.push({ id: m.id, name: plain(m.name) || 'Untitled menu', locations: m.locations, items: read });
  }
  return { menus: out, left };
}

const meta = (item: WordPressItem, key: string) => (item.meta.get(key) ?? '').trim();
const objectId = (item: WordPressItem) => meta(item, '_menu_item_object_id').replace(/^\+?0*(?=\d)/, '');

/**
 * A menu's items in the order WordPress shows them: each under the item its meta says (one of the same menu, never in
 * a loop), siblings by their menu order, then as the site lists them; each item after the one it is under.
 */
function inMenuOrder(items: WordPressItem[]): Array<{ item: WordPressItem; parent?: string }> {
  const byId = new Map(items.filter((it) => it.id).map((it) => [it.id, it]));
  const parentOf = new Map<WordPressItem, string>();
  for (const it of items) {
    const p = meta(it, '_menu_item_menu_item_parent').replace(/^\+?0*(?=\d)/, '');
    if (!p || p === '0' || p === it.id || !byId.has(p)) continue;
    parentOf.set(it, p);
  }
  // An item whose chain of parents comes back to itself is at the top level: the loop is broken there.
  for (const it of items) {
    const seen = new Set<WordPressItem>([it]);
    for (let at = parentOf.get(it); at !== undefined;) {
      const up = byId.get(at)!;
      if (seen.has(up)) {
        parentOf.delete(it);
        break;
      }
      seen.add(up);
      at = parentOf.get(up);
    }
  }
  const rank = new Map(items.map((it, i) => [it, i]));
  const order = (it: WordPressItem) => (Number.isFinite(it.menuOrder) ? it.menuOrder : 0);
  const sorted = [...items].sort((a, b) => order(a) - order(b) || rank.get(a)! - rank.get(b)!);
  const children = new Map<string, WordPressItem[]>();
  const top: WordPressItem[] = [];
  for (const it of sorted) {
    const p = parentOf.get(it);
    if (p === undefined) top.push(it);
    else children.set(p, [...(children.get(p) ?? []), it]);
  }
  const out: Array<{ item: WordPressItem; parent?: string }> = [];
  // Each item once: two items sharing an ID (a damaged export) can't make a loop the check above didn't see.
  const visited = new Set<WordPressItem>();
  const visit = (it: WordPressItem, parent?: string) => {
    if (visited.has(it)) return;
    visited.add(it);
    out.push(parent ? { item: it, parent } : { item: it });
    for (const c of children.get(it.id) ?? []) visit(c, it.id);
  };
  for (const it of top) visit(it);
  return out;
}

/** Where a menu item goes, and the words a link with none of its own takes (its target's title or name). */
function targetOf(
  item: WordPressItem,
  site: WordPressSite,
  targets: ReadonlyMap<string, WordPressItem>,
  ctx: MenuContext,
  origin: string,
  homePath: string
): { target: SourceMenuTarget; fallback?: string } {
  const type = meta(item, '_menu_item_type');
  const object = meta(item, '_menu_item_object');
  if (type === 'post_type') {
    const id = objectId(item);
    const found = targets.get(id);
    const fallback = found ? plain(found.title) : undefined;
    if (!found) return { target: { kind: 'lost', why: 'what it links to is not in the export' } };
    if (found.type === 'attachment')
      return { target: { kind: 'lost', why: 'it links to a media file, which the import doesn’t bring as a page' }, fallback };
    const kind = found.type === 'page' ? 'page' : 'post';
    // The page that listed the latest posts is the collection's index here (#4102).
    if (kind === 'page' && ctx.postsPage && id === ctx.postsPage) return { target: { kind: 'index', postType: 'post' }, fallback };
    const brought = ctx.imported(id);
    if (brought) return { target: { kind: brought.kind, postId: id, key: brought.key }, fallback };
    return { target: { kind, postId: id, why: ctx.why(found) }, fallback };
  }
  if (type === 'taxonomy') {
    const taxonomy = object === 'category' ? 'categories' : object === 'post_tag' ? 'tags' : null;
    const term = site.terms.find((t) => t.taxonomy === object && t.id === objectId(item));
    const fallback = term ? plain(term.name) : undefined;
    if (!taxonomy) return { target: { kind: 'lost', why: 'it links to the archive of a grouping the import doesn’t bring' }, fallback };
    if (!term) return { target: { kind: 'lost', why: `its ${taxonomy === 'categories' ? 'category' : 'tag'} is not in the export` } };
    let slug = term.slug;
    try {
      slug = decodeURIComponent(term.slug);
    } catch {
      // As written.
    }
    return { target: { kind: 'term', taxonomy, label: plain(term.name), slug }, fallback };
  }
  if (type === 'post_type_archive') return { target: { kind: 'index', postType: object } };
  // A custom link, by its address.
  const raw = meta(item, '_menu_item_url');
  if (!raw || raw === '#') return { target: { kind: 'none' } };
  if (/^(mailto|tel):/i.test(raw) || raw.startsWith('#')) return { target: { kind: 'url', url: raw }, fallback: raw };
  let url: URL;
  try {
    url = new URL(raw, origin ? `${origin}${homePath}` : undefined);
  } catch {
    return { target: { kind: 'lost', why: `its address (${raw.slice(0, 80)}) is not one a link can keep` } };
  }
  if (!/^https?:$/.test(url.protocol))
    return { target: { kind: 'lost', why: `its address (${raw.slice(0, 80)}) is not one a link can keep` } };
  // The page that listed the latest posts, by its ID, is the collection's index here (#4102).
  if (
    ctx.postsPage &&
    origin &&
    url.origin === origin &&
    sitePath(url.pathname) === homePath &&
    url.searchParams.get('page_id')?.trim() === ctx.postsPage
  )
    return { target: { kind: 'index', postType: 'post' }, fallback: url.href };
  // The old site's own pages are the imported ones: its address is the project's Home.
  if (origin && url.origin === origin && !url.search) {
    const path = sitePath(url.pathname);
    if (path === homePath && !url.hash) return { target: { kind: 'home' }, fallback: 'Home' };
    const at = url.hash ? undefined : ctx.atPath(path.toLowerCase());
    if (at) return { target: { kind: at.kind, postId: '', key: at.key }, fallback: url.href };
  }
  return { target: { kind: 'url', url: url.href }, fallback: url.href };
}
