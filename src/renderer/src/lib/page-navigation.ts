/**
 * A page's title, the labels visitors read for it, and the order of the site's menu. A page is named three times
 * over: its title (what Pages and the inspector show), its page heading, and the menu links that go to it. The heading
 * and the links start as copies of the title, so a rename leaves them behind until the author says otherwise. The
 * Pages panel's order and the header menu's order are independent too while the menu keeps an order of its own
 * (engine/header-order.ts): moving a page leaves the menu as it was.
 * These are the plans both offers make, as edits that keep every label and link the author chose.
 */
import { isBinding, type InstanceNode, type LinkValue, type OwnerRef, type ProjectState } from '@shared/types';
import { canonicalRels, linkRels } from '@shared/link-rel';
import { linkCount } from '@shared/link-count';
import type { EditOperation } from '@shared/ops';
import { footerMenuRoom, headerMenu, headerMenuRoom, menuGroups, shellMenu, shellMenus, shownUnder } from '@engine/tree';
import { englishLanguageName } from '@shared/shell-languages';
import { pageLanguage } from '@shared/languages';
import { withArticle } from '@shared/collections';
import { pagesShowing } from '@shared/page-shell';
import { resolveRedirects } from '@shared/redirects';
import { headerOrder } from '@engine/header-order';
import { pageHeadings } from '@generator/checks';

/** A visitor-facing label that still reads as the page's old name. */
export interface RenameLabel {
  /** Names it across revisions, for the checkbox that chooses it. */
  key: string;
  /** Where visitors read it. */
  where: string;
  /** Chosen to update unless the author unticks it. A label that may have been the author's own choice starts unticked. */
  preselect: boolean;
  /** What it says now: one of the old names. */
  text: string;
  /** The edit that makes it read the page's current title. */
  op: EditOperation;
}

type MenuItem = { id?: unknown; label?: unknown; link?: unknown };

/** The items a menu shows: the placement's own list, or its definition's while it has none (as the engine reads it). */
function menuItems(menu: { node: InstanceNode; schema: { default: unknown } }): MenuItem[] | null {
  const own = menu.node.props.links;
  if (isBinding(own)) return null;
  const list = Array.isArray(own) ? own : menu.schema.default;
  return Array.isArray(list) ? (list as MenuItem[]) : null;
}

/** A link straight to the page, not to a section of it. */
const pageLink = (v: unknown, pageId: string): v is LinkValue =>
  !!v && typeof v === 'object' && (v as LinkValue).type === 'page' && (v as LinkValue).target === pageId && !(v as LinkValue).anchor;

/**
 * The labels that still say `from` (the page's name before it was renamed to its current title): the page's own
 * Heading 1 when a section's heading field holds exactly that text, and the shared header's and footer's menu links
 * to the page labelled exactly that. A label that differs at all (in case, in spacing) was written by someone, and is
 * left alone, and so is a link to a section of the page. A page with its own menu label (`navLabel`) names its menu
 * links on purpose, so with one the links are offered unticked, and a menu label that is the old name is offered
 * (unticked) to give up for the title. The address is never part of it.
 */
export function renameLabels(state: ProjectState, pageId: string, from: string | readonly string[]): RenameLabel[] {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return [];
  const to = page.title;
  // The page's old names (more than one when the rename replaced a title changed elsewhere), never its current one.
  const names = new Set((typeof from === 'string' ? [from] : from).filter((n) => n && n !== to));
  if (!names.size) return [];
  const old = (v: unknown): v is string => typeof v === 'string' && names.has(v);
  const out: RenameLabel[] = [];
  const owner: OwnerRef = { kind: 'page', id: pageId };
  // The headings visitors read as the page's title, by the section that shows them (the outline reads spaces as one).
  const words = (t: string) => t.replace(/\s+/g, ' ').trim();
  const titles = new Map<string, Set<string>>();
  for (const h of pageHeadings(state, pageId, { shell: false }).outline)
    if (h.level === 1 && h.owner.kind === 'page' && h.owner.id === pageId)
      titles.set(h.nodeId, (titles.get(h.nodeId) ?? new Set()).add(h.text));
  for (const [id, shown] of titles) {
    const n = page.nodes[id];
    const text = n?.kind === 'instance' ? n.props.heading : undefined;
    // The section's heading field holds an old name, and it is that very text the section shows as the Heading 1.
    if (n?.kind !== 'instance' || !old(text) || !shown.has(words(text))) continue;
    const def = state.components[n.definitionId];
    if (def?.properties.heading?.type !== 'string') continue;
    out.push({
      key: `heading:${id}`,
      where: `${def.name} heading`,
      preselect: true,
      text,
      op: { type: 'instance.setProp', owner, nodeId: id, prop: 'heading', value: to }
    });
  }
  const nav = typeof page.navLabel === 'string' && page.navLabel ? page.navLabel : undefined;
  const chosen = nav !== undefined;
  // Every language's own header and footer too (shared/shell-languages.ts).
  for (const [part, menu] of [
    ...shellMenus(state, 'header').map((m) => ['header', m] as const),
    ...shellMenus(state, 'footer').map((m) => ['footer', m] as const)
  ]) {
    const items = menuItems(menu);
    if (!items) continue;
    const where = `${part === 'header' ? 'Header menu link' : 'Footer link'}${menu.language ? ` (${englishLanguageName(menu.language)})` : ''}`;
    for (const item of items) {
      if (!item || typeof item.id !== 'string' || !old(item.label) || !pageLink(item.link, pageId)) continue;
      out.push({
        key: `${part}:${menu.node.id}:${item.id}`,
        where,
        preselect: !chosen,
        text: item.label,
        op: {
          type: 'instance.setProp',
          owner: { kind: 'shell', id: part },
          nodeId: menu.node.id,
          prop: 'links',
          itemId: item.id,
          field: 'label',
          value: to
        }
      });
    }
  }
  if (old(nav))
    out.push({
      key: 'navLabel',
      where: 'Menu label for new menu links',
      preselect: false,
      text: nav,
      op: { type: 'page.update', pageId, navLabel: '' }
    });
  return out;
}

/**
 * What a rename's offer says about the page's address, `was` being the one it had when it was renamed. Once the page
 * has moved, the old address is named only while a kept redirect takes visitors from it to the page, which a draft has
 * none of; otherwise nothing is said. It says what the project keeps, not what links do now: that waits for a publish,
 * and a holding page in Maintenance mode has no redirects.
 */
export function renameAddressNote(state: ProjectState, pageId: string, was: string): string | null {
  const page = state.pages[pageId];
  if (!page) return null;
  if (page.route === was) return `The address stays ${was}, so links already shared keep working.`;
  const draft = page.draft === true && pageId !== state.site.homePageId;
  const from = was.toLowerCase();
  if (draft || !resolveRedirects(state, 'website').live.some((r) => r.from.toLowerCase() === from && r.page?.id === pageId)) return null;
  return `The address is now ${page.route}, with a redirect kept from ${was}.`;
}

/** The header menu's page links, reordered to follow the Pages panel. */
export interface HeaderOrderPlan {
  /** The header's own placement and the edits that reorder its links, one move each. */
  ops: EditOperation[];
  /** The menu's labels as it lists them now, and as it would once the edits apply: one per top-level link, with its submenu. */
  before: string[];
  after: string[];
}

/**
 * Reorder the header menu's links to the pages to follow the Pages panel's order, once (engine/header-order.ts has
 * the rules: only links straight to a page linked once move, among the places such links hold, and every submenu
 * stays whole). Null when there is no menu to reorder or it already follows the pages.
 */
export function headerOrderPlan(state: ProjectState): HeaderOrderPlan | null {
  const ops: EditOperation[] = [];
  const before: string[] = [];
  const after: string[] = [];
  const owner: OwnerRef = { kind: 'shell', id: 'header' };
  // Every language's own header too (shared/shell-languages.ts), its links named with the language.
  for (const menu of shellMenus(state, 'header')) {
    const order = headerOrder(state, menu);
    // A row without an ID (a document written by hand) cannot be moved, or moved around, by an edit.
    if (!order || order.items.some((it) => typeof it?.id !== 'string') || !order.changed) continue;
    const { items, desired, groups, wanted, node } = order;
    // One move per link out of place, left to right: each puts the link that belongs there in its place.
    const cur = [...items];
    desired.forEach((want, i) => {
      if (cur[i] === want) return;
      const from = cur.indexOf(want);
      cur.splice(i, 0, cur.splice(from, 1)[0]);
      ops.push({ type: 'instance.listMove', owner, nodeId: node.id, prop: 'links', itemId: want.id as string, index: i });
    });
    before.push(...inLanguage(menuList(groups), menu.language));
    after.push(...inLanguage(menuList(wanted), menu.language));
  }
  return ops.length ? { ops, before, after } : null;
}

/** A language's own menu's labels, each saying the language: "Inicio (Spanish)". */
const inLanguage = (labels: string[], language?: string) =>
  language ? labels.map((l) => `${l} (${englishLanguageName(language)})`) : labels;

const menuLabel = (it: MenuItem) => (typeof it?.label === 'string' && it.label.trim() ? it.label.trim() : 'Link');
/** The menu's labels, one per top-level link, a submenu named after its link: "Lookbook (Kitchens, Baths)". */
const menuList = (gs: MenuItem[][]) =>
  gs.map((g) => (g.length > 1 ? `${menuLabel(g[0])} (${g.slice(1).map(menuLabel).join(', ')})` : menuLabel(g[0])));

/** The header menu as it lists its links now, and as it would once it follows the pages; null without a menu. */
export function headerOrderPreview(state: ProjectState): { before: string[]; after: string[]; changed: boolean } | null {
  // Every language's own header too (shared/shell-languages.ts).
  const orders = shellMenus(state, 'header').flatMap((menu) => {
    const order = headerOrder(state, menu);
    return order ? [{ order, language: menu.language }] : [];
  });
  if (!orders.length) return null;
  return {
    before: orders.flatMap(({ order, language }) => inLanguage(menuList(order.groups), language)),
    after: orders.flatMap(({ order, language }) => inLanguage(menuList(order.wanted), language)),
    changed: orders.some(({ order }) => order.changed)
  };
}

/** Whether a shared header's menu, every language's own included, links straight to the page. */
export function inHeaderMenu(state: ProjectState, pageId: string): boolean {
  return shellMenus(state, 'header').some((menu) => !!menuItems(menu)?.some((it) => pageLink(it?.link, pageId)));
}

/** The footer's links made from the header menu's top-level links. */
export interface FooterCopyPlan {
  /** The edit that replaces every footer link with a copy of a header link, as one change. */
  op: EditOperation;
  /** How many links the footer will list, and how many it lists now (all replaced). */
  count: number;
  replaces: number;
  /** Header links left out because the footer holds fewer links than the header shows. */
  left: number;
  /** Whether the footer already lists exactly these links, in this order. */
  matches: boolean;
}

/**
 * A link's type, target, section, new-tab choice, relationships and count, for comparing: as the engine would save it (`saved`, for the
 * header link a copy is made from) or exactly as it is stored (for the footer's own link), so a footer link written
 * outside the app that goes nowhere never passes for its header link.
 */
const linkKey = (v: unknown, saved: boolean): string => {
  if (!saved) {
    // Stored, each part is taken as it is, kinds and all: a link written outside the app that goes nowhere (a target
    // that is not text, a link that is not an object) matches no header link.
    if (!v || typeof v !== 'object' || Array.isArray(v)) return JSON.stringify({ stored: v ?? null });
    const l = v as Record<string, unknown>;
    return JSON.stringify([
      l.type ?? 'none',
      l.target ?? '',
      l.anchor || '',
      l.newTab === true,
      linkRels(l),
      termKey(l.term) || authorKey(l.authorId),
      linkCount(l) ?? null
    ]);
  }
  if (v === null || v === undefined || v === '') return JSON.stringify(['none', '', '', false, [], '', null]);
  if (typeof v !== 'object') return JSON.stringify({ shorthand: v });
  const l = v as Record<string, unknown>;
  // Saved, as normalizeLink writes it: no link has nothing else; a download has no section and opens no tab of its own.
  const type = typeof l.type === 'string' ? l.type : 'none';
  if (type === 'none') return JSON.stringify(['none', '', '', false, [], '', null]);
  const target = String(l.target ?? '').trim();
  const count = linkCount({ type, target, count: l.count } as LinkValue) ?? null;
  if (type === 'document') return JSON.stringify([type, target, '', false, [], '', count]);
  return JSON.stringify([
    type,
    type === 'anchor' ? target.replace(/^#/, '') : target,
    l.anchor ? String(l.anchor).replace(/^#/, '') : '',
    !!l.newTab,
    type === 'url' ? canonicalRels(l.rel) : [],
    type === 'collection' ? termKey(l.term) || authorKey(l.authorId) : '',
    count
  ]);
};

/** A collection link's author's archive, for comparing (#4339): an index link has none. */
const authorKey = (id: unknown): string => (typeof id === 'string' && id ? `@author/${id}` : '');

/** A collection link's term archive, for comparing (#3140): an index link has none. */
const termKey = (t: unknown): string =>
  t && typeof t === 'object' ? `${String((t as { taxonomy?: unknown }).taxonomy)}/${String((t as { id?: unknown }).id)}` : '';

/**
 * Copy the header menu's top-level links into the footer's links, replacing the footer's own: each keeps its label and
 * destination, in the header's order, and any other field a footer link has starts at its default. A link shown in a
 * submenu stays out, and a footer that holds fewer links than the header shows takes the first ones. Null when there
 * is no header menu with a top-level link, no footer menu, or either list comes from somewhere else.
 */
export function footerCopyPlan(state: ProjectState, footerId?: string): FooterCopyPlan | null {
  // A language's own footer (shared/shell-languages.ts) takes the menu of the header its pages show beside it; the
  // footer every other language shows, the menu of the header pages in the site's language show.
  const footers = shellMenus(state, 'footer');
  const footer = footerId === undefined ? shellMenu(state, 'footer') : (footers.find((m) => m.node.id === footerId) ?? null);
  // The shared footer takes the site language's header; a language's own, the header its first page shows beside it.
  const mark = footers.find((m) => m.node.id === footer?.node.id)?.language;
  const shownWith = footer && mark ? pagesShowing(state, 'footer', footer.node.id)[0] : undefined;
  const header = headerMenu(state, shownWith ? pageLanguage(state.site, shownWith) : mark);
  const from = header && menuItems(header);
  const now = footer && menuItems(footer);
  if (!header || !footer || !from || !now) return null;
  const under = menuGroups(header.schema) ? shownUnder(from) : from.map(() => false);
  const top = from.filter((it, i) => !under[i] && !!it && typeof it === 'object' && !Array.isArray(it));
  if (!top.length) return null;
  // Each link as the header shows it: a field it leaves out reads as the header's default for that field.
  const shown = (it: MenuItem, menu: NonNullable<ReturnType<typeof shellMenu>>, key: 'label' | 'link') =>
    Object.hasOwn(it, key) ? it[key] : (menu.schema.fields[key] as { default?: unknown }).default;
  const copied = top
    .slice(0, footer.schema.max ?? top.length)
    .map((it) => ({ label: structuredClone(shown(it, header, 'label')), link: structuredClone(shown(it, header, 'link')) }));
  if (footer.schema.min !== undefined && copied.length < footer.schema.min) return null;
  // A footer link matches when copying would leave it as it is: its label and destination, and every other field at the
  // default a copied link starts with (a link in another of the footer's columns, #3274, would move to the first).
  const atDefault = (have: Record<string, unknown>) =>
    Object.entries(footer.schema.fields).every(
      ([key, field]) =>
        key === 'label' || key === 'link' || !Object.hasOwn(have, key) || JSON.stringify(have[key]) === JSON.stringify(field.default)
    );
  const same = (want: (typeof copied)[number], have: MenuItem) =>
    !!have &&
    typeof have === 'object' &&
    want.label === shown(have, footer, 'label') &&
    linkKey(want.link, true) === linkKey(shown(have, footer, 'link'), false) &&
    atDefault(have);
  return {
    op: { type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' }, nodeId: footer.node.id, prop: 'links', value: copied },
    count: copied.length,
    replaces: now.length,
    left: top.length - copied.length,
    matches: now.length === copied.length && copied.every((it, i) => same(it, now[i]))
  };
}

/**
 * The menus a link to a new collection's index is offered to (#1882), each while it has room at its top level, where the
 * link goes (#1931): the header's menu and the footer's links.
 */
export function indexMenuOffer(state: ProjectState): { header: boolean; footer: boolean } {
  return { header: !!headerMenuRoom(state)?.top, footer: !!footerMenuRoom(state)?.top };
}

/**
 * The offer's words: "Add a Blog link to the header menu and footer links". `name` is the link's, the collection's own;
 * empty while it has none yet.
 */
export const indexMenuLabel = (offer: { header: boolean; footer: boolean }, name = 'Blog'): string =>
  `Add ${withArticle(name ? `${name} link` : 'link')} to the ${[offer.header && 'header menu', offer.footer && 'footer links'].filter(Boolean).join(' and ')}`;

/** Why a menu with room can still turn down a name of the author's own, which may be longer than "Blog". */
const REFUSED =
  'A menu can’t take a link when it is full or locked, shows links from somewhere else, or allows only labels shorter than this one.';

/**
 * What became of a new collection's links (`addedToNavigation` for the header, `addedToFooter` for the footer's links):
 * where the link was added, and an offered menu that couldn't take it. Nothing when none was asked for. `name` is a
 * collection of the author's own; the blog's link reads "Blog" and goes to the Posts index.
 */
export function indexMenuSaid(
  result: { addedToNavigation?: boolean; addedToFooter?: boolean },
  offer: { header: boolean; footer: boolean },
  name?: string
): string {
  const { addedToNavigation: header, addedToFooter: footer } = result;
  if (header === undefined && footer === undefined) return '';
  const landed = [header && 'header menu', footer && 'footer links'].filter(Boolean);
  if (!landed.length) {
    const tried = [offer.header && 'header menu', offer.footer && 'footer links'].filter(Boolean);
    if (name) return `Its ${name} link could not join the ${tried.join(' or the ') || 'header menu'}. ${REFUSED}`;
    const many = tried.length !== 1 || !offer.header;
    return `Its Blog link could not join the ${tried.join(' or the ') || 'header menu'}, which ${many ? 'are' : 'is'} full or ${many ? 'show' : 'shows'} links from somewhere else: link one to the Posts index in the ${offer.header ? 'header’s menu' : 'footer’s links'}.`;
  }
  const missed = [offer.header && header === false && 'the header menu', offer.footer && footer === false && 'the footer links'].filter(
    Boolean
  );
  const added = `Added the ${name ?? 'Blog'} link to the ${landed.join(' and ')}.`;
  if (!missed.length) return added;
  if (name) return `${added} It could not join ${missed.join(' or ')}. ${REFUSED}`;
  const many = missed.length > 1 || footer === false;
  return `${added} It could not join ${missed.join(' or ')}, which ${many ? 'are' : 'is'} full or ${many ? 'show' : 'shows'} links from somewhere else.`;
}
