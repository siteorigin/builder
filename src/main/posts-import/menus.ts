/**
 * A WordPress site's navigation menus as an import brings them (#3706): each menu's links pointed at what the import
 * makes of the posts, pages and categories they went to (plan.ts plans them), then checked against the project as the
 * import leaves it, so the review shows which links come and which are left out, and where each menu can go. Choosing
 * a menu for the header or footer replaces that menu's links in the same change as the rest of the import.
 */
import type { EditOperation } from '@shared/ops';
import { isBinding, type LinkValue, type ProjectState } from '@shared/types';
import { findEntry, isDraftEntry } from '@shared/collections';
import { collectionIndexRoutes, linkRoutes, linkShown } from '@shared/archives';
import { linkFromTarget, type RichPages } from '@shared/richtext';
import { isDraftPage } from '@engine/published-state';
import { menuGroups, shellMenus } from '@engine/tree';
import { lockedAt } from '@engine/locks';
import { normalizeProp } from '@engine/values';
import { followsPageOrder } from '@engine/header-order';
import { contentModeRefusal } from '@pipeline/content-mode';
import { applyOperations } from '@pipeline/apply';
import type { PostImportMenu, PostImportMenuPart } from '@shared/api';
import { collectionLanguage, languageKey, pageLanguage, siteLanguage } from '@shared/languages';
import { englishLanguageName, shellLanguageMark, shellLanguages, shownShellRoots } from '@shared/shell-languages';
import { newId } from '@shared/ids';
import { importedPageId, type SourceGrouping, type SourceMenu, type SourcePage } from './source';
import { storeMenuWhy } from './store-pages';

/** A link of an imported menu (#3706): where it goes in the project, or why it is left out. */
export interface PlannedMenuItem {
  id: string;
  /** The item it is under in the WordPress menu. */
  parent?: string;
  label: string;
  newTab?: true;
  link?: LinkValue;
  why?: string;
  /**
   * It went to a page of the old site's WooCommerce shop (#6177): what that page was, and its address there. Unless the
   * page is published in the project once the import is done (one already here, say), the link is left out, or kept
   * going to that address when the author chooses so.
   */
  store?: NonNullable<SourcePage['store']>;
  /** It went to an item of this post type, which the source has none of (#6203). */
  absentType?: string;
  /** The language the old site had the post or page it goes to in (#6312), when its translation plugin says. */
  language?: string;
}

export interface PlannedMenu {
  id: string;
  name: string;
  locations: string[];
  /** The part of the site its locations say it fills, when they say one clearly (see suggestedParts). */
  suggested?: MenuPart;
  items: PlannedMenuItem[];
}

export type MenuPart = 'header' | 'footer';

/** What the plan knows when it plans a menu's links: where the import's posts, pages and terms go. */
export interface MenuLinks {
  collectionId: string;
  /** The entry each of the import's posts becomes, by its key. */
  entryIds: ReadonlyMap<string, string>;
  /** The page each of the import's pages becomes (Home, or a starter page it takes the place of, included), by its key. */
  pageIds: ReadonlyMap<string, string>;
  /**
   * The grouping and term a category, tag or term of one of a WordPress site's own taxonomies (#6153) of that name and
   * slug is in the collection after the import, if it is one there: by its slug where another term shares its name (#6282).
   */
  termId(taxonomy: SourceGrouping, label: string, slug?: string, namesake?: boolean): { taxonomy: string; id: string } | undefined;
  /** Whether a term of that name (and slug, where another shares its name: #6282) is one its grouping had no room for (#6153). */
  noRoom?(taxonomy: SourceGrouping, label: string, slug?: string): boolean;
  /** The post types the import brings as posts. */
  postTypes: ReadonlySet<string>;
  /** The old site's key, which the project knows its earlier imports by. */
  siteKey?: string;
  /** The project's pages, an earlier import's by the ID it gave them too (readerPages). */
  pages: RichPages;
  /** The entry an earlier import of the site made of its post `postId`, if the project has it. */
  earlierEntry(postId: string): string | undefined;
  /**
   * The link to an archive here that an address of the old site's becomes, if it is one: an author's (#4339), or a term's
   * in the folder the author of the site confirmed (#6198).
   */
  archiveLink?(url: string): LinkValue | null;
  /** What the import's page `key` was of the old site's WooCommerce shop (#6177), if it was one, and its address there. */
  store?(key: string): SourcePage['store'] | undefined;
  /** The language the old site had the post or page `key` in (#6312), when its translation plugin says. */
  languageOf?(key: string): string | undefined;
}

/** A theme location's name as compared: lowercase, its separators alike. */
const locationKey = (l: string) =>
  l
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
const HEADER_LOCATION = /^(?:(?:primary|main|header|top)(?:-?(?:menu|nav|navigation|1))?|menu-1)$/;
const FOOTER_LOCATION = /^footer(?:-?(?:menu|nav|navigation|links|1))?$/;

/**
 * The part each menu's locations say it fills: the header for the theme's primary, main or header location, the footer
 * for its footer location. A menu in both, or a part two menus claim, is the author's to choose: neither is suggested.
 */
export function suggestedParts(menus: ReadonlyArray<Pick<SourceMenu, 'id' | 'locations'>>): Map<string, MenuPart> {
  const claims = menus.map((m) => {
    const keys = m.locations.map(locationKey);
    return {
      id: m.id,
      parts: [
        ...(keys.some((k) => HEADER_LOCATION.test(k)) ? ['header' as const] : []),
        ...(keys.some((k) => FOOTER_LOCATION.test(k)) ? ['footer' as const] : [])
      ]
    };
  });
  // A menu in both parts claims both, so another menu claiming one of them isn't suggested for it either.
  const claimed = (part: MenuPart) => claims.filter((c) => c.parts.includes(part)).length;
  const out = new Map<string, MenuPart>();
  for (const { id, parts } of claims) if (parts.length === 1 && claimed(parts[0]) === 1) out.set(id, parts[0]);
  return out;
}

/** The import's menus with each link pointed at what it goes to in the project, or why it can't be. */
export function planMenus(menus: readonly SourceMenu[], at: MenuLinks): PlannedMenu[] {
  const suggested = suggestedParts(menus);
  return menus.map((m) => ({
    id: m.id,
    name: m.name,
    locations: [...m.locations],
    ...(suggested.has(m.id) ? { suggested: suggested.get(m.id)! } : {}),
    items: m.items.map((it) => {
      const found = menuLink(it.target, at, !!it.newTab);
      const language =
        (it.target.kind === 'post' || it.target.kind === 'page') && it.target.key ? at.languageOf?.(it.target.key) : undefined;
      return {
        id: it.id,
        ...(it.parent ? { parent: it.parent } : {}),
        label: it.label,
        ...(it.newTab ? { newTab: true as const } : {}),
        ...(language ? { language } : {}),
        ...found
      };
    })
  }));
}

function menuLink(
  target: SourceMenu['items'][number]['target'],
  at: MenuLinks,
  newTab: boolean
): ({ link: LinkValue } | { why: string }) & Pick<PlannedMenuItem, 'store' | 'absentType'> {
  const tab = newTab ? { newTab: true } : {};
  switch (target.kind) {
    case 'post': {
      const entry = target.key ? at.entryIds.get(target.key) : target.postId ? at.earlierEntry(target.postId) : undefined;
      return entry ? { link: { type: 'entry', target: entry, ...tab } } : { why: target.why ?? 'its post is not imported' };
    }
    case 'page': {
      // A page of the old site's shop (#6177), whose link menuOffers leaves out, or keeps going to the shop, unless
      // the page is published here.
      const store = target.key ? at.store?.(target.key) : undefined;
      const shop = store ? { store } : {};
      const imported = target.key ? at.pageIds.get(target.key) : undefined;
      // A page an earlier import of the site brought, wherever it is now.
      // A custom link to its address names it by its key alone.
      const postId = target.postId || /^wp:([1-9]\d*)$/.exec(target.key ?? '')?.[1];
      const earlier = !imported && at.siteKey && postId ? at.pages[importedPageId(at.siteKey, postId)]?.id : undefined;
      const page = imported ?? earlier;
      return page ? { link: { type: 'page', target: page, ...tab }, ...shop } : { why: target.why ?? 'its page is not imported', ...shop };
    }
    case 'term': {
      const term = at.termId(target.taxonomy, target.label, target.slug, target.namesake);
      const what = target.taxonomy === 'categories' ? 'category' : target.taxonomy === 'tags' ? 'tag' : 'term';
      return term
        ? { link: { type: 'collection', target: at.collectionId, term, ...tab } }
        : at.noRoom?.(target.taxonomy, target.label, target.slug)
          ? { why: `its ${what} (${target.label}) is one its grouping has no room for` }
          : { why: `its ${what} (${target.label}) comes with no imported post` };
    }
    // The old posts page's place is the collection's index whatever is imported, as its old address goes there (#6127).
    case 'index':
      return target.postsPage || at.postTypes.has(target.postType)
        ? { link: { type: 'collection', target: at.collectionId, ...tab } }
        : { why: `it lists the site’s “${target.postType}” items, which this import doesn’t bring` };
    case 'home':
      return { link: { type: 'page', target: '', ...tab } };
    case 'none':
      return { link: { type: 'none', target: '' } };
    case 'url': {
      // An author's old archive goes to their archive here (#4339), and a term's to its own (#6198).
      const archive = at.archiveLink?.(target.url);
      if (archive) return { link: { ...archive, ...tab } };
      const link = linkFromTarget(target.url, at.pages, newTab);
      return link ? { link } : { why: `its address (${target.url.slice(0, 80)}) is not one a link can keep` };
    }
    case 'lost':
      return { why: target.why, ...(target.absentType ? { absentType: target.absentType } : {}) };
  }
}

/**
 * A menu as the review offers it (#3706), with the rows each part of the site would take: `menus` checked against
 * `state`, the project as the import leaves it. A link to a page or post that arrives as a draft, a term's archive the
 * website won't have, or anything else not there is left out and its reason given; the links under it move up to the
 * nearest link above that stays. The header takes one level of links under its top-level ones (deeper ones join
 * their top-level link's), the footer's links are one list.
 */
export interface MenuOffer {
  preview: PostImportMenu;
  /** The rows each part takes: the shared header's or footer's, and each language's own (#6312). */
  rows: MenuRowSet;
  /** The rows each part takes with the links to the old site's shop kept going there (#6177), when it has any. */
  storeRows?: MenuRowSet;
}

/** A menu's links as a part of the site takes them, and the placement whose links they replace. */
export interface MenuRows {
  nodeId: string;
  links: Array<Record<string, unknown>>;
  /** The language's own version of the part is made first (#6312): `nodeId` is in the copy, whose top-level nodes these name. */
  localize?: { language: string; newNodeIds: string[] };
}
type PartRows = Partial<Record<MenuPart, MenuRows>>;
/** The rows each part takes for every language without its own, and by language, for that language's pages alone (#6312). */
export interface MenuRowSet extends PartRows {
  languages?: Record<string, PartRows>;
}

/** Where a menu can go: the shared part, or one language's own version of it, in the project with that version made. */
interface MenuPlace {
  state: ProjectState;
  language?: string;
  localize?: MenuRows['localize'];
  refused?: string;
}

/**
 * The languages that can show a header or footer of their own (#6312): each a page or collection of `state` is in, but
 * the site's, which shows the shared ones unless a part already has a version marked with it (the site's language was
 * changed since). A language under two codes ("iw" and "he") is one.
 */
function menuLanguages(state: ProjectState): string[] {
  const own = languageKey(siteLanguage(state.site));
  const out = new Map<string, string>();
  const marked = (['header', 'footer'] as const).some((part) => shellLanguages(state.site.shell[part]).some((m) => languageKey(m) === own));
  const add = (code: string) => {
    const key = languageKey(code);
    if ((key !== own || marked) && !out.has(key)) out.set(key, code);
  };
  for (const id of new Set([...state.site.pageOrder, ...Object.keys(state.pages)]))
    if (Object.hasOwn(state.pages, id)) add(pageLanguage(state.site, state.pages[id]));
  for (const c of Object.values(state.collections ?? {})) if (c?.settings) add(collectionLanguage(state, c.settings));
  return [...out.values()];
}

/** The version of `part` pages in `language` show alone: the one they have, else one made now as the import would make it. */
function languagePlace(state: ProjectState, part: MenuPart, language: string): MenuPlace {
  const tree = state.site.shell[part];
  if (shellLanguages(tree).some((mark) => languageKey(mark) === languageKey(language))) return { state, language };
  const roots = shownShellRoots(tree, language, siteLanguage(state.site));
  const localize = { language: shellLanguageMark(language), newNodeIds: roots.map(() => newId('n')) };
  const op: EditOperation = { type: 'shell.localize', part, ...localize };
  const refused = contentModeRefusal(state, [op]);
  if (refused) return { state, language, refused: refused.message };
  try {
    return { state: applyOperations(state, [op]).state, language, localize };
  } catch (e) {
    return { state, language, refused: (e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '') };
  }
}

/**
 * The language each menu is in (#6312), by its ID, as a key languages compare by: the one most of the posts and pages it
 * links to are in, whether the import brings them or not, as the old site's translation plugin has them, else as the
 * project does. None for a tie.
 */
function detectedLanguages(state: ProjectState, menus: readonly PlannedMenu[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of menus) {
    const counts = new Map<string, number>();
    for (const it of m.items) {
      const page = it.link?.type === 'page' && Object.hasOwn(state.pages, it.link.target) ? state.pages[it.link.target] : undefined;
      const code = it.language ?? (page && pageLanguage(state.site, page));
      if (code) counts.set(languageKey(code), (counts.get(languageKey(code)) ?? 0) + 1);
    }
    const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
    if (first && first[1] !== second?.[1]) out.set(m.id, first[0]);
  }
  return out;
}

/**
 * The one of `languages` to offer each menu for first (#6312), by the menu's ID: none for a menu in the site's own
 * language, nor for the only one in another form of it, which is the site's under another code: Polylang's English is
 * "en-US" on a site in "en". A site whose own language has a version of its own has a place for it like any other.
 */
function menuLanguageHints(state: ProjectState, languages: readonly string[], menus: readonly PlannedMenu[]): Map<string, string> {
  const detected = detectedLanguages(state, menus);
  const site = languageKey(siteLanguage(state.site));
  const base = (key: string) => key.split('-')[0];
  const ownVersion = languages.some((l) => languageKey(l) === site);
  const forms = new Set([...detected.values()].filter((key) => base(key) === base(site)));
  const out = new Map<string, string>();
  for (const [id, key] of detected) {
    if (base(key) === base(site) && forms.size === 1 && !ownVersion) continue;
    const language = languages.find((l) => languageKey(l) === key);
    if (language) out.set(id, language);
  }
  return out;
}

export function menuOffers(state: ProjectState, menus: readonly PlannedMenu[]): MenuOffer[] {
  if (!menus.length) return [];
  const languages = menuLanguages(state);
  const hints = menuLanguageHints(state, languages, menus);
  const places = (['header', 'footer'] as const).flatMap((part) => [
    { part, place: { state } as MenuPlace },
    ...languages.map((language) => ({ part, place: languagePlace(state, part, language) }))
  ]);
  const shown = linkShown(state);
  const indexes = collectionIndexRoutes(state);
  const why = (link: LinkValue): string | null => {
    if (link.type === 'page') {
      const page = Object.hasOwn(state.pages, link.target) ? state.pages[link.target] : undefined;
      if (!page) return 'its page is not in the project';
      return isDraftPage(state, page) ? 'its page arrives as a draft' : null;
    }
    if (link.type === 'entry') {
      const found = findEntry(state, link.target);
      if (!found) return 'its post is not imported';
      if (isDraftEntry(found.entry)) return 'its post arrives as a draft';
      return shown(link) ? null : 'its post has no page of its own on the website';
    }
    if (link.type === 'collection') {
      if (!Object.hasOwn(indexes, link.target)) return 'the posts have no index page on the website';
      if (shown(link)) return null;
      return link.authorId
        ? 'no published post credits its author, so the website has no archive for them'
        : 'no published post is filed under it, so the website has no archive for it';
    }
    return null;
  };
  // Where each link that stays goes on the website (#6220), so the review shows the address as well as the words: a
  // page's, an entry's or an archive's route, or the address a link keeps.
  const routes = new Map<string, string>();
  const routeKey = (link: LinkValue) =>
    link.type === 'entry'
      ? `entry\n${link.target}`
      : link.type === 'collection' && link.term
        ? `term\n${link.target}\n${link.term.taxonomy}\n${link.term.id}`
        : link.type === 'collection' && link.authorId
          ? `author\n${link.target}\n${link.authorId}`
          : null;
  const destination = (link: LinkValue): string | undefined => {
    if (link.type === 'url' || link.type === 'email' || link.type === 'tel') return link.target || undefined;
    if (link.type === 'anchor') return link.target ? `#${link.target}` : undefined;
    if (link.type === 'page') return Object.hasOwn(state.pages, link.target) ? state.pages[link.target].route : undefined;
    if (link.type === 'collection' && !link.term && !link.authorId)
      return Object.hasOwn(indexes, link.target) ? indexes[link.target] : undefined;
    const key = routeKey(link);
    if (!key) return undefined;
    if (!routes.size)
      for (const [route, l] of Object.entries(linkRoutes(state))) {
        const k = routeKey(l);
        if (k && !routes.has(k)) routes.set(k, route);
      }
    return routes.get(key);
  };
  // The menu as it would be, with its links to the old site's shop (#6177) left out, or with `keepStore` kept going there.
  const offerOf = (m: PlannedMenu, keepStore: boolean, language: string | undefined) => {
    // Each link as it stays, or why it doesn't: the Home page's link goes to the project's own Home.
    const items = m.items.map((it) => {
      const link = it.link && it.link.type === 'page' && !it.link.target ? { ...it.link, target: state.site.homePageId } : it.link;
      const left = it.why ?? (link ? why(link) : 'it links nowhere');
      // A link to a page of the old site's shop that won't be published here (#6177): left out, or kept going there.
      const shop = it.store && left ? it.store : undefined;
      if (shop?.url && keepStore)
        return { ...it, link: { type: 'url', target: shop.url, ...(it.newTab ? { newTab: true } : {}) } as LinkValue, left: null, shop };
      return { ...it, ...(link ? { link } : {}), left: shop ? storeMenuWhy(shop.page) : left, shop };
    });
    // The depth each has in the WordPress menu, for the review, and the link it shows under once those left out go.
    const byId = new Map(items.map((it) => [it.id, it]));
    const depth = new Map<string, number>();
    const stays = new Map<string, number>();
    for (const it of items) {
      const parent = it.parent ? byId.get(it.parent) : undefined;
      depth.set(it.id, parent ? (depth.get(parent.id) ?? 0) + 1 : 0);
      // How many links above it stay: the nearest one's count, and one more.
      let up = parent;
      while (up && up.left) up = up.parent ? byId.get(up.parent) : undefined;
      stays.set(it.id, up ? (stays.get(up.id) ?? 0) + 1 : 0);
    }
    const kept = items.filter((it) => !it.left);
    const preview: PostImportMenu = {
      id: m.id,
      name: m.name,
      locations: m.locations,
      ...(m.suggested ? { suggested: m.suggested } : {}),
      ...(language ? { language } : {}),
      items: items.map((it) => {
        const to = !it.left && it.link ? destination(it.link) : undefined;
        return {
          label: it.label,
          depth: depth.get(it.id) ?? 0,
          ...(it.newTab ? { newTab: true as const } : {}),
          ...(it.left ? { left: it.left } : {}),
          ...(it.left && it.absentType ? { absentType: it.absentType } : {}),
          ...(to ? { to } : {})
        };
      }),
      header: { refused: '' },
      footer: { refused: '' },
      ...(languages.length ? { languages: languages.map((l) => ({ language: l, header: { refused: '' }, footer: { refused: '' } })) } : {})
    };
    const rows: MenuRowSet = languages.length ? { languages: Object.fromEntries(languages.map((l) => [l, {}])) } : {};
    for (const { part, place } of places) {
      const made = partOffer(place, part, kept, stays);
      const own = place.language;
      (own ? preview.languages!.find((l) => l.language === own)! : preview)[part] = made.part;
      if (made.rows) (own ? rows.languages![own] : rows)[part] = made.rows;
    }
    return { preview, rows, items };
  };
  return menus.map((m): MenuOffer => {
    const language = hints.get(m.id);
    const left = offerOf(m, false, language);
    const shop = left.items.flatMap((it) => (it.shop?.url ? [{ label: it.label, url: it.shop.url }] : []));
    if (!shop.length) return { preview: left.preview, rows: left.rows };
    const kept = offerOf(m, true, language);
    return {
      preview: {
        ...left.preview,
        store: {
          links: shop,
          items: kept.preview.items,
          header: kept.preview.header,
          footer: kept.preview.footer,
          ...(kept.preview.languages ? { languages: kept.preview.languages } : {})
        }
      },
      rows: left.rows,
      storeRows: kept.rows
    };
  });
}

/** What the header's or footer's menu at `place` would be with `kept`'s links in place of its own, or why it can't take them. */
function partOffer(
  place: MenuPlace,
  part: MenuPart,
  kept: ReadonlyArray<PlannedMenuItem & { link?: LinkValue }>,
  stays: ReadonlyMap<string, number>
): { part: PostImportMenuPart; rows?: MenuRows } {
  const { state, language, localize } = place;
  if (place.refused) return { part: { refused: place.refused } };
  const where = `${language ? `${englishLanguageName(language)} ` : ''}${part}`;
  // The shared menu is the one of no language, even when the site's own language has a version of its own.
  const menu = shellMenus(state, part).find((m) =>
    language ? m.language !== undefined && languageKey(m.language) === languageKey(language) : !m.language
  );
  if (!menu) return { part: { refused: `The ${where} has no menu.` } };
  if (isBinding(menu.node.props.links) || (menu.node.listSources && Object.hasOwn(menu.node.listSources, 'links')))
    return { part: { refused: `The ${where}’s menu shows links from somewhere else.` } };
  if (lockedAt(state.site.shell[part], menu.node.id)) return { part: { refused: `The ${where}’s menu is locked.` } };
  if (!kept.length) return { part: { refused: 'None of its links can come.' } };
  const { schema } = menu;
  const groups = menuGroups(schema);
  const labelMax = schema.fields.label?.type === 'string' ? schema.fields.label.maxLength : undefined;
  let flattened = 0;
  let cut = 0;
  const links = kept.map((it) => {
    const under = (stays.get(it.id) ?? 0) > 0;
    if (under && !groups) flattened++;
    else if ((stays.get(it.id) ?? 0) > 1) flattened++;
    const label = labelMax !== undefined && it.label.length > labelMax ? clipLabel(it.label, labelMax) : it.label;
    if (label !== it.label) cut++;
    return { label, link: it.link, ...(schema.fields.sub?.type === 'boolean' ? { sub: groups && under } : {}) };
  });
  try {
    normalizeProp(schema, links, state, `The ${where}’s menu`, menu.node.props.links ?? schema.default);
  } catch (e) {
    return { part: { refused: (e as Error).message } };
  }
  // Content mode keeps the design as it is: a whole menu's links replaced is a change to it.
  const rows: MenuRows = { nodeId: menu.node.id, links, ...(localize ? { localize } : {}) };
  const designKept = localize ? null : contentModeRefusal(state, menuOperations(state, [{ part, rows }]));
  if (designKept) return { part: { refused: designKept.message } };
  return {
    part: {
      links: links.length,
      ...(flattened ? { flattened } : {}),
      ...(cut ? { shortened: cut } : {}),
      ...(part === 'header' && followsPageOrder(state) ? { ownOrder: true as const } : {}),
      ...(localize ? { creates: true as const } : {})
    },
    rows
  };
}

/** `label` cut to `max` characters, never between the halves of one character. */
export function clipLabel(label: string, max: number): string {
  const cut = label.slice(0, max);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trim();
}

/**
 * The operations that put the chosen menus in place, after the rest of the import's: a header that follows the Pages
 * order keeps the menu's own order instead, so the links stay as the WordPress menu had them. A language without its own
 * version of the part gets one (#6312), a copy of the one its pages show, whose links the menu's then replace: every
 * copy before any menu's links, so each is of the part as the review checked the menu against it.
 */
export function menuOperations(
  state: Pick<ProjectState, 'site'>,
  chosen: ReadonlyArray<{ part: MenuPart; rows: MenuRows }>
): EditOperation[] {
  const ops: EditOperation[] = [];
  if (chosen.some((c) => c.part === 'header') && followsPageOrder(state as ProjectState))
    ops.push({ type: 'site.update', headerMenuOrder: 'own' } as EditOperation);
  for (const { part, rows } of chosen) if (rows.localize) ops.push({ type: 'shell.localize', part, ...structuredClone(rows.localize) });
  for (const { part, rows } of chosen)
    ops.push({
      type: 'instance.setProp',
      owner: { kind: 'shell', id: part },
      nodeId: rows.nodeId,
      prop: 'links',
      value: structuredClone(rows.links)
    } as EditOperation);
  return ops;
}
