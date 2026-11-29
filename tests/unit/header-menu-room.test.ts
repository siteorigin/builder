/**
 * Room in the header menu (#1931): the links on the bar and the links in its submenus are counted apart, so one
 * long dropdown doesn't use up the menu, and a page nested deeper than a submenu joins the submenu it belongs in.
 */
import { describe, expect, it } from 'vitest';
import type { ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { headerMenu, headerMenuRoom, headerMenuSlot } from '@engine/tree';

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
    for (let j = 0; j < sub; j++) links.push({ id: `t${i}s${j}`, label: `Sub ${i}.${j}`, link: { type: 'url', target: `https://example.com/${i}/${j}` }, sub: true });
  }
  headerMenu(s)!.node.props.links = links;
  return s;
}
const setLinks = (s: ProjectState, value: unknown) => applyOperations(s, [{ type: 'instance.setProp', owner: header, nodeId: headerMenu(s)!.node.id, prop: 'links', value }]);

/** The issue's site: Home, Systems with six pages inside it, Qualification Lab and About, each added to the menu. */
function systemsSite(): ProjectState {
  const children = ['Pumps', 'Valves', 'Filters', 'Sensors', 'Controls', 'Software'].map((t) => ({ type: 'page.create' as const, title: t, route: `/systems/${t.toLowerCase()}/`, addToNavigation: true }));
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
  });

  it('puts a page inside another in a submenu of a full top level, and leaves out a top-level page', () => {
    let s = withMenu(9);
    s = applyOperations(s, [{ type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/', addToNavigation: true }]).state;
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
    s = applyOperations(s, [{ type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/', addToNavigation: true }]).state;
    expect(menu(s)).toHaveLength(37);
    s = applyOperations(s, ['a', 'b', 'c'].map((t) => ({ type: 'page.create' as const, title: t, route: `/systems/${t}/`, addToNavigation: true }))).state;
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
    expect(() => applyOperations(s, [{ type: 'instance.setProp', owner: header, nodeId: node, prop: 'links', itemId: 't3s0', field: 'sub', value: false }])).toThrow(refused);
    // Moving a submenu link to the top, where nothing is above it: it keeps its mark but shows at the top level.
    expect(() => applyOperations(s, [{ type: 'instance.listMove', owner: header, nodeId: node, prop: 'links', itemId: 't3s0', index: 0 }])).toThrow(refused);
    // Adding a top-level link, or replacing the list with too many.
    expect(() => applyOperations(s, [{ type: 'instance.listInsert', owner: header, nodeId: node, prop: 'links', item: { label: 'More', link: { type: 'url', target: 'https://example.com/more' } } }])).toThrow(refused);
    expect(() => setLinks(s, Array.from({ length: 11 }, (_, i) => ({ label: `L${i}`, link: { type: 'url', target: 'https://example.com' } })))).toThrow(refused);
    // A submenu link still goes in, and moving a submenu link between submenus is fine.
    const added = applyOperations(s, [{ type: 'instance.listInsert', owner: header, nodeId: node, prop: 'links', item: { label: 'More', link: { type: 'url', target: 'https://example.com/more' }, sub: true } }]).state;
    expect(menu(added)).toHaveLength(21);
    const moved = applyOperations(s, [{ type: 'instance.listMove', owner: header, nodeId: node, prop: 'links', itemId: 't3s0', index: 2 }]).state;
    expect(menuRows(moved).slice(0, 4)).toEqual(['Top 0', '  Sub 0.0', '  Sub 3.0', 'Top 1']);
  });

  it('lets a menu over its top-level limit be edited back down to it', () => {
    const s = withMenu(12);
    const node = headerMenu(s)!.node.id;
    const t = applyOperations(s, [{ type: 'instance.setProp', owner: header, nodeId: node, prop: 'links', itemId: 't5', field: 'sub', value: true }]).state;
    expect(headerMenuRoom(t)).toMatchObject({ topLevel: 11 });
  });

  it('puts a page deeper than a submenu in the submenu its section is in', () => {
    let s = systemsSite();
    s = applyOperations(s, [{ type: 'page.create', pageId: 'pg_deep', title: 'Pump Spares', route: '/systems/pumps/spares/', addToNavigation: true }]).state;
    const rows = menuRows(s);
    // At the end of Systems' submenu, not at the top level.
    expect(rows.slice(rows.indexOf('Systems'), rows.indexOf('Systems') + 8)).toEqual(['Systems', '  Pumps', '  Valves', '  Filters', '  Sensors', '  Controls', '  Software', '  Pump Spares']);
    const pumps = Object.values(s.pages).find((p) => p.title === 'Pumps')!.id;
    // The slot says when it is a section further up than the page's parent.
    expect(headerMenuSlot(s, menu(s), 'pg_deep')).toMatchObject({ sub: true, under: 'Systems', deep: true });
    expect(headerMenuSlot(s, menu(s), pumps)).not.toHaveProperty('deep');
  });
});
