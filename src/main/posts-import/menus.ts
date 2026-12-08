/**
 * A WordPress site's navigation menus as an import brings them (#3706): each menu's links pointed at what the import
 * makes of the posts, pages and categories they went to (plan.ts plans them), then checked against the project as the
 * import leaves it, so the review shows which links come and which are left out, and where each menu can go. Choosing
 * a menu for the header or footer replaces that menu's links in the same change as the rest of the import.
 */
import type { EditOperation } from '@shared/ops';
import type { LinkValue, ProjectState } from '@shared/types';
import { findEntry, isDraftEntry } from '@shared/collections';
import { collectionIndexRoutes, linkShown } from '@shared/archives';
import { linkFromTarget, type RichPages } from '@shared/richtext';
import { isDraftPage } from '@engine/published-state';
import { menuGroups, shellMenu, shellMenuRoom } from '@engine/tree';
import { lockedAt } from '@engine/locks';
import { normalizeProp } from '@engine/values';
import { followsPageOrder } from '@engine/header-order';
import { contentModeRefusal } from '@pipeline/content-mode';
import type { PostImportMenu, PostImportMenuPart } from '@shared/api';
import { importedPageId, type SourceMenu } from './source';

/** A link of an imported menu (#3706): where it goes in the project, or why it is left out. */
export interface PlannedMenuItem {
  id: string;
  /** The item it is under in the WordPress menu. */
  parent?: string;
  label: string;
  newTab?: true;
  link?: LinkValue;
  why?: string;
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
  /** The term a category or tag of that name is in the collection after the import, if it is one there. */
  termId(taxonomy: 'categories' | 'tags', label: string): string | undefined;
  /** The post types the import brings as posts. */
  postTypes: ReadonlySet<string>;
  /** The old site's key, which the project knows its earlier imports by. */
  siteKey?: string;
  /** The project's pages, an earlier import's by the ID it gave them too (readerPages). */
  pages: RichPages;
  /** The entry an earlier import of the site made of its post `postId`, if the project has it. */
  earlierEntry(postId: string): string | undefined;
  /** The link to an author's archive here that an address of the old site's author's archive becomes (#4339), if it is one. */
  authorLink?(url: string): LinkValue | null;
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
      return {
        id: it.id,
        ...(it.parent ? { parent: it.parent } : {}),
        label: it.label,
        ...(it.newTab ? { newTab: true as const } : {}),
        ...found
      };
    })
  }));
}

function menuLink(target: SourceMenu['items'][number]['target'], at: MenuLinks, newTab: boolean): { link: LinkValue } | { why: string } {
  const tab = newTab ? { newTab: true } : {};
  switch (target.kind) {
    case 'post': {
      const entry = target.key ? at.entryIds.get(target.key) : target.postId ? at.earlierEntry(target.postId) : undefined;
      return entry ? { link: { type: 'entry', target: entry, ...tab } } : { why: target.why ?? 'its post is not imported' };
    }
    case 'page': {
      const imported = target.key ? at.pageIds.get(target.key) : undefined;
      // A page an earlier import of the site brought, wherever it is now.
      const earlier = !imported && at.siteKey && target.postId ? at.pages[importedPageId(at.siteKey, target.postId)]?.id : undefined;
      const page = imported ?? earlier;
      return page ? { link: { type: 'page', target: page, ...tab } } : { why: target.why ?? 'its page is not imported' };
    }
    case 'term': {
      const id = at.termId(target.taxonomy, target.label);
      return id
        ? { link: { type: 'collection', target: at.collectionId, term: { taxonomy: target.taxonomy, id }, ...tab } }
        : { why: `its ${target.taxonomy === 'categories' ? 'category' : 'tag'} (${target.label}) comes with no imported post` };
    }
    case 'index':
      return at.postTypes.has(target.postType)
        ? { link: { type: 'collection', target: at.collectionId, ...tab } }
        : { why: `it lists the site’s “${target.postType}” items, which this import doesn’t bring` };
    case 'home':
      return { link: { type: 'page', target: '', ...tab } };
    case 'none':
      return { link: { type: 'none', target: '' } };
    case 'url': {
      // An author's old archive goes to their archive here (#4339).
      const author = at.authorLink?.(target.url);
      if (author) return { link: { ...author, ...tab } };
      const link = linkFromTarget(target.url, at.pages, newTab);
      return link ? { link } : { why: `its address (${target.url.slice(0, 80)}) is not one a link can keep` };
    }
    case 'lost':
      return { why: target.why };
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
  /** The rows each part takes, and the shared header's or footer's placement they replace the links of. */
  rows: Partial<Record<MenuPart, { nodeId: string; links: Array<Record<string, unknown>> }>>;
}

export function menuOffers(state: ProjectState, menus: readonly PlannedMenu[]): MenuOffer[] {
  if (!menus.length) return [];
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
  return menus.map((m) => {
    // Each link as it stays, or why it doesn't: the Home page's link goes to the project's own Home.
    const items = m.items.map((it) => {
      const link = it.link && it.link.type === 'page' && !it.link.target ? { ...it.link, target: state.site.homePageId } : it.link;
      const left = it.why ?? (link ? why(link) : 'it links nowhere');
      return { ...it, ...(link ? { link } : {}), left };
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
      items: items.map((it) => ({
        label: it.label,
        depth: depth.get(it.id) ?? 0,
        ...(it.newTab ? { newTab: true as const } : {}),
        ...(it.left ? { left: it.left } : {})
      })),
      header: { refused: '' },
      footer: { refused: '' }
    };
    const rows: MenuOffer['rows'] = {};
    for (const part of ['header', 'footer'] as const) {
      const offer = partOffer(state, part, kept, stays);
      preview[part] = offer.part;
      if (offer.rows) rows[part] = offer.rows;
    }
    return { preview, rows };
  });
}

/** What the shared header's or footer's menu would be with `kept`'s links in place of its own, or why it can't take them. */
function partOffer(
  state: ProjectState,
  part: MenuPart,
  kept: ReadonlyArray<PlannedMenuItem & { link?: LinkValue }>,
  stays: ReadonlyMap<string, number>
): { part: PostImportMenuPart; rows?: MenuOffer['rows'][MenuPart] } {
  const where = part === 'header' ? 'header' : 'footer';
  const menu = shellMenu(state, part);
  if (!menu) return { part: { refused: `The ${where} has no menu.` } };
  if (!shellMenuRoom(state, part)) return { part: { refused: `The ${where}’s menu shows links from somewhere else.` } };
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
  const designKept = contentModeRefusal(state, menuOperations(state, { [part]: { nodeId: menu.node.id, links } }));
  if (designKept) return { part: { refused: designKept.message } };
  return {
    part: {
      links: links.length,
      ...(flattened ? { flattened } : {}),
      ...(cut ? { shortened: cut } : {}),
      ...(part === 'header' && followsPageOrder(state) ? { ownOrder: true as const } : {})
    },
    rows: { nodeId: menu.node.id, links }
  };
}

/** `label` cut to `max` characters, never between the halves of one character. */
export function clipLabel(label: string, max: number): string {
  const cut = label.slice(0, max);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trim();
}

/**
 * The operations that put the chosen menus in place, after the rest of the import's: a header that follows the Pages
 * order keeps the menu's own order instead, so the links stay as the WordPress menu had them.
 */
export function menuOperations(
  state: Pick<ProjectState, 'site'>,
  chosen: Partial<Record<MenuPart, { nodeId: string; links: Array<Record<string, unknown>> }>>
): EditOperation[] {
  const ops: EditOperation[] = [];
  if (chosen.header && followsPageOrder(state as ProjectState)) ops.push({ type: 'site.update', headerMenuOrder: 'own' } as EditOperation);
  for (const part of ['header', 'footer'] as const) {
    const rows = chosen[part];
    if (rows)
      ops.push({
        type: 'instance.setProp',
        owner: { kind: 'shell', id: part },
        nodeId: rows.nodeId,
        prop: 'links',
        value: structuredClone(rows.links)
      } as EditOperation);
  }
  return ops;
}
