/**
 * Room in the header menu (#1931): the links on the bar and the links in its submenus are counted apart, so one
 * long dropdown doesn't use up the menu, and a page nested deeper than a submenu joins the submenu it belongs in.
 */
import { describe, expect, it } from 'vitest';
import type { ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenu, headerMenuRoom, headerMenuSlot } from '@engine/tree';
import { themeUpdates } from '@engine/theme-updates';
import { connectedList } from '@generator/collection-loops';
import { definitionHash } from '@shared/definition-hash';

const fresh = () => createStarterState('business', 'Test Studio', false);
const menu = (s: ProjectState) => (headerMenu(s)!.node.props.links ?? []) as ListItem[];
const menuRows = (s: ProjectState) => menu(s).map((i) => `${i.sub ? '  ' : ''}${i.label}`);
const header = { kind: 'shell', id: 'header' } as const;
/** The business starter with its menu replaced by `top` top-level links, each followed by `sub` submenu links. */
function withMenu(top: number, sub = 0): ProjectState {
  const s = fresh();
  const links: ListItem[] = [];
  for (let i = 0; i < top; i++) {
    links.push({ id: `t${i}`, label: `Top ${i}`, link: { type: 'url', target: `https://example.com/${i}` }, sub: false });
    for (let j = 0; j < sub; j++)
      links.push({ id: `t${i}s${j}`, label: `Sub ${i}.${j}`, link: { type: 'url', target: `https://example.com/${i}/${j}` }, sub: true });
  }
  headerMenu(s)!.node.props.links = links;
  return s;
}
const setLinks = (s: ProjectState, value: unknown) =>
  applyOperations(s, [{ type: 'instance.setProp', owner: header, nodeId: headerMenu(s)!.node.id, prop: 'links', value }]);

/** The issue's site: Home, Systems with six pages inside it, Qualification Lab and About, each added to the menu. */
function systemsSite(): ProjectState {
  const children = ['Pumps', 'Valves', 'Filters', 'Sensors', 'Controls', 'Software'].map((t) => ({
    type: 'page.create' as const,
    title: t,
    route: `/systems/${t.toLowerCase()}/`,
    addToNavigation: true
  }));
  return applyOperations(fresh(), [
    { type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/', addToNavigation: true },
    ...children,
    { type: 'page.create', title: 'Qualification Lab', addToNavigation: true },
    { type: 'page.create', title: 'Careers', addToNavigation: true }
  ]).state;
}

describe('header menu room', () => {
  it('still takes a top-level page when one dropdown holds six links', () => {
    const s = systemsSite();
    expect(menu(s).length).toBeGreaterThanOrEqual(10);
    const r = applyOperations(s, [{ type: 'page.create', title: 'Partners', addToNavigation: true }]);
    expect(r.results[0].addedToNavigation).toBe(true);
    expect(menuRows(r.state).at(-1)).toBe('Partners');
  });

  it('limits the top level and the whole menu apart', () => {
    const { schema } = headerMenu(fresh())!;
    expect(schema.maxTopLevel).toBe(10);
    expect(schema.max).toBe(40);
    expect(headerMenuRoom(withMenu(4, 6))).toMatchObject({ count: 28, topLevel: 4, top: true, sub: true });
    expect(headerMenuRoom(withMenu(10))).toMatchObject({ count: 10, topLevel: 10, top: false, sub: true });
    expect(headerMenuRoom(withMenu(10, 3))).toMatchObject({ count: 40, top: false, sub: false });
    // A full menu has no room at the top level either, however few links show there.
    const nine = withMenu(9, 3);
    headerMenu(nine)!.node.props.links = [
      ...(headerMenu(nine)!.node.props.links as ListItem[]),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `more${i}`,
        label: `More ${i}`,
        link: { type: 'url', target: 'https://example.com' },
        sub: true
      }))
    ];
    expect(headerMenuRoom(nine)).toMatchObject({ count: 40, topLevel: 9, top: false, sub: false });
  });

  it('puts a page inside another in a submenu of a full top level, and leaves out a top-level page', () => {
    let s = withMenu(9);
    s = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/', addToNavigation: true }
    ]).state;
    expect(headerMenuRoom(s)).toMatchObject({ topLevel: 10, top: false, sub: true });
    const child = applyOperations(s, [{ type: 'page.create', title: 'Pumps', route: '/systems/pumps/', addToNavigation: true }]);
    expect(child.results[0].addedToNavigation).toBe(true);
    expect(menuRows(child.state).slice(-2)).toEqual(['Systems', '  Pumps']);
    const top = applyOperations(child.state, [{ type: 'page.create', title: 'Contact us', addToNavigation: true }]);
    expect(top.results[0].addedToNavigation).toBe(false);
    expect(menu(top.state)).toHaveLength(11);
    // A collection's index link goes at the top level too.
    const blog = applyOperations(child.state, [{ type: 'collection.create', collectionId: 'posts', addToNavigation: true }]);
    expect(blog.results[0]).toMatchObject({ addedToNavigation: false });
    expect(blog.state.collections.posts).toBeDefined();
  });

  it('leaves a page out of a menu holding as many links as it takes', () => {
    let s = withMenu(9, 3);
    s = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/', addToNavigation: true }
    ]).state;
    expect(menu(s)).toHaveLength(37);
    s = applyOperations(
      s,
      ['a', 'b', 'c'].map((t) => ({ type: 'page.create' as const, title: t, route: `/systems/${t}/`, addToNavigation: true }))
    ).state;
    expect(headerMenuRoom(s)).toMatchObject({ count: 40, sub: false });
    const r = applyOperations(s, [{ type: 'page.create', title: 'd', route: '/systems/d/', addToNavigation: true }]);
    expect(r.results[0].addedToNavigation).toBe(false);
    expect(menu(r.state)).toHaveLength(40);
  });

  it('refuses an edit that shows more links at a full top level, however it gets there', () => {
    const s = withMenu(10, 1);
    const node = headerMenu(s)!.node.id;
    const refused = /at most 10 items at the top level/;
    // Turning off "show under the link above".
    expect(() =>
      applyOperations(s, [
        { type: 'instance.setProp', owner: header, nodeId: node, prop: 'links', itemId: 't3s0', field: 'sub', value: false }
      ])
    ).toThrow(refused);
    // Moving a submenu link to the top, where nothing is above it: it keeps its mark but shows at the top level.
    expect(() =>
      applyOperations(s, [{ type: 'instance.listMove', owner: header, nodeId: node, prop: 'links', itemId: 't3s0', index: 0 }])
    ).toThrow(refused);
    // Adding a top-level link, or replacing the list with too many.
    expect(() =>
      applyOperations(s, [
        {
          type: 'instance.listInsert',
          owner: header,
          nodeId: node,
          prop: 'links',
          item: { label: 'More', link: { type: 'url', target: 'https://example.com/more' } }
        }
      ])
    ).toThrow(refused);
    expect(() =>
      setLinks(
        s,
        Array.from({ length: 11 }, (_, i) => ({ label: `L${i}`, link: { type: 'url', target: 'https://example.com' } }))
      )
    ).toThrow(refused);
    // Moving the first link down leaves the submenu link after it first, where it shows at the top level.
    const first = withMenu(10, 0);
    const marked = [
      { ...(menu(first)[0] as ListItem), sub: false },
      { id: 'lead', label: 'Lead', link: { type: 'url', target: 'https://example.com/lead' }, sub: true },
      ...menu(first).slice(1)
    ];
    headerMenu(first)!.node.props.links = marked;
    expect(() =>
      applyOperations(first, [
        { type: 'instance.listMove', owner: header, nodeId: headerMenu(first)!.node.id, prop: 'links', itemId: 't0', index: 5 }
      ])
    ).toThrow(refused);
    // A submenu link still goes in, and moving a submenu link between submenus is fine.
    const added = applyOperations(s, [
      {
        type: 'instance.listInsert',
        owner: header,
        nodeId: node,
        prop: 'links',
        item: { label: 'More', link: { type: 'url', target: 'https://example.com/more' }, sub: true }
      }
    ]).state;
    expect(menu(added)).toHaveLength(21);
    const moved = applyOperations(s, [
      { type: 'instance.listMove', owner: header, nodeId: node, prop: 'links', itemId: 't3s0', index: 2 }
    ]).state;
    expect(menuRows(moved).slice(0, 4)).toEqual(['Top 0', '  Sub 0.0', '  Sub 3.0', 'Top 1']);
  });

  it('lets a menu over its top-level limit be edited back down to it', () => {
    const s = withMenu(12);
    const node = headerMenu(s)!.node.id;
    const t = applyOperations(s, [
      { type: 'instance.setProp', owner: header, nodeId: node, prop: 'links', itemId: 't5', field: 'sub', value: true }
    ]).state;
    expect(headerMenuRoom(t)).toMatchObject({ topLevel: 11 });
  });

  it('refuses an edit a menu that follows the pages would reorder past its top-level limit', () => {
    // Ten pages, the menu linking each at the top level, its first link marked for a submenu (shown at the top level).
    let s = applyOperations(fresh(), [
      ...Array.from({ length: 8 }, (_, i) => ({ type: 'page.create' as const, pageId: `pg_p${i}`, title: `P${i}`, route: `/p${i}/` })),
      { type: 'page.create', pageId: 'pg_last', title: 'Last', route: '/last/' }
    ]).state;
    const pages = s.site.pageOrder.filter((id) => id !== 'pg_last');
    headerMenu(s)!.node.props.links = pages
      .slice(0, 10)
      .map((id, i) => ({ id: `m${i}`, label: s.pages[id].title, link: { type: 'page', target: id }, sub: i === 0 }));
    s = applyOperations(s, [{ type: 'site.update', headerMenuOrder: 'follow' }]).state;
    expect(headerMenuRoom(s)).toMatchObject({ topLevel: 10 });
    // Inserted first, the new link sorts to the end, where Last is in Pages, and the marked link is first again.
    const node = headerMenu(s)!.node.id;
    expect(() =>
      applyOperations(s, [
        {
          type: 'instance.listInsert',
          owner: header,
          nodeId: node,
          prop: 'links',
          index: 0,
          item: { label: 'Last', link: { type: 'page', target: 'pg_last' } }
        }
      ])
    ).toThrow(/at most 10 items at the top level/);
  });

  it('shows no more of a collection’s entries in a connected menu than its top level takes', () => {
    let s = applyOperations(fresh(), [
      { type: 'collection.create', collectionId: 'posts' },
      ...Array.from({ length: 12 }, (_, i) => ({
        type: 'entry.create' as const,
        collectionId: 'posts',
        title: `Post ${i}`,
        publishedAt: `2026-01-${String(i + 1).padStart(2, '0')}`,
        draft: false
      }))
    ]).state;
    const node = headerMenu(s)!.node.id;
    s = applyOperations(s, [
      {
        type: 'instance.setListSource',
        owner: header,
        nodeId: node,
        prop: 'links',
        source: { query: { collectionId: 'posts' }, fields: { label: 'title', link: 'entryLink' } }
      }
    ]).state;
    const menuOf = headerMenu(s)!;
    const listing = connectedList(s, s.components[menuOf.node.definitionId], menuOf.node, 'links')!;
    expect(listing.items).toHaveLength(10);
    expect(listing.entries).toHaveLength(10);
  });

  it('holds back a theme update whose header takes fewer top-level links than the menu shows', () => {
    const s = withMenu(12);
    const id = headerMenu(s)!.node.definitionId;
    // The installed header as an earlier version without the limit, locked as installed.
    const older = structuredClone(s.components[id]);
    const links = older.properties.links;
    if (links.type === 'list') delete links.maxTopLevel;
    s.components[id] = older;
    s.themeLock.components[id] = { ...s.themeLock.components[id], hash: definitionHash(older) };
    const updates = themeUpdates(s);
    expect(updates.available.map((u) => u.id)).not.toContain(id);
    expect(updates.kept.find((k) => k.id === id)?.reason).toMatch(/at most 10 items at the top level/);
    // Within the limit, it is offered.
    const fits = withMenu(10);
    fits.components[id] = structuredClone(older);
    fits.themeLock.components[id] = { ...fits.themeLock.components[id], hash: definitionHash(older) };
    expect(themeUpdates(fits).available.map((u) => u.id)).toContain(id);
  });

  it('puts a page deeper than a submenu in the submenu its section is in', () => {
    let s = systemsSite();
    s = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_deep', title: 'Pump Spares', route: '/systems/pumps/spares/', addToNavigation: true }
    ]).state;
    const rows = menuRows(s);
    // At the end of Systems' submenu, not at the top level.
    expect(rows.slice(rows.indexOf('Systems'), rows.indexOf('Systems') + 8)).toEqual([
      'Systems',
      '  Pumps',
      '  Valves',
      '  Filters',
      '  Sensors',
      '  Controls',
      '  Software',
      '  Pump Spares'
    ]);
    const pumps = Object.values(s.pages).find((p) => p.title === 'Pumps')!.id;
    // The slot says when it is a section further up than the page's parent.
    expect(headerMenuSlot(s, menu(s), 'pg_deep')).toMatchObject({ sub: true, under: 'Systems', deep: true });
    expect(headerMenuSlot(s, menu(s), pumps)).not.toHaveProperty('deep');
  });
});
