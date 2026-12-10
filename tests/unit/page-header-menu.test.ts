/** Add a page to the header menu, or take it out, after it is made (#2720): one op, one undo step, one menu. */
import { describe, expect, it } from 'vitest';
import type { ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenuPages, pageHeaderMenu } from '@engine/header-order';
import { headerMenu } from '@engine/tree';

const fresh = () => createStarterState('business', 'Test Studio', false);
const rows = (s: ProjectState, language?: string) =>
  ((headerMenu(s, language)!.node.props.links ?? []) as ListItem[]).map((i) => `${i.sub ? '  ' : ''}${i.label}`);
const footer = (s: ProjectState) => JSON.stringify(s.site.shell.footer);
const set = (s: ProjectState, pageId: string, inMenu: boolean) =>
  applyOperations(s, [{ type: 'page.setHeaderMenu', pageId, inMenu }]).state;

describe('page.setHeaderMenu', () => {
  it('adds a page that is not in the menu at the end, and removes it again, leaving the footer alone', () => {
    const s = applyOperations(fresh(), [{ type: 'page.create', pageId: 'pg_team', title: 'Team' }]).state;
    expect(pageHeaderMenu(s, s.pages.pg_team)).toMatchObject({ linked: false, blocked: null });
    const added = set(s, 'pg_team', true);
    expect(rows(added).at(-1)).toBe('Team');
    expect(pageHeaderMenu(added, added.pages.pg_team).linked).toBe(true);
    expect(footer(added)).toBe(footer(s));
    const removed = set(added, 'pg_team', false);
    expect(rows(removed)).toEqual(rows(s));
    expect(Object.hasOwn(removed.pages, 'pg_team')).toBe(true);
    expect(() => set(added, 'pg_team', true)).toThrow(/already in the header menu/);
    expect(() => set(s, 'pg_team', false)).toThrow(/not in the header menu/);
  });

  it("adds a subpage under its parent's link, and removing a page keeps the links that sat under it", () => {
    let s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_lookbook', title: 'Lookbook', addToNavigation: true },
      { type: 'page.create', pageId: 'pg_kitchens', title: 'Kitchens', route: '/lookbook/kitchens/' },
      { type: 'page.create', title: 'Other', addToNavigation: true }
    ]).state;
    s = set(s, 'pg_kitchens', true);
    const at = rows(s).indexOf('Lookbook');
    expect(rows(s)[at + 1]).toBe('  Kitchens');
    const after = set(s, 'pg_lookbook', false);
    expect(rows(after)).not.toContain('Lookbook');
    expect(rows(after)).toContain('Kitchens');
    // Nothing is left under a link that is gone: Kitchens is top-level now.
    expect(rows(after)).not.toContain('  Kitchens');
  });

  it('places the link in page order when the menu follows the page order', () => {
    let s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_a', title: 'Alpha' },
      { type: 'page.create', pageId: 'pg_b', title: 'Beta', addToNavigation: true },
      { type: 'page.create', pageId: 'pg_c', title: 'Gamma', addToNavigation: true }
    ]).state;
    s = applyOperations(s, [{ type: 'site.update', headerMenuOrder: 'follow' }]).state;
    s = set(s, 'pg_a', true);
    const r = rows(s);
    expect(r.indexOf('Alpha')).toBeGreaterThanOrEqual(0);
    expect(r.indexOf('Alpha')).toBeLessThan(r.indexOf('Beta'));
    expect(r.indexOf('Beta')).toBeLessThan(r.indexOf('Gamma'));
  });

  it('is refused for a draft and for a full menu, with the reason', () => {
    const s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_d', title: 'Soon', draft: true },
      { type: 'page.create', pageId: 'pg_e', title: 'Extra' }
    ]).state;
    expect(pageHeaderMenu(s, s.pages.pg_d).blocked).toMatch(/draft/);
    expect(() => set(s, 'pg_d', true)).toThrow(/draft/);
    const links: ListItem[] = Array.from({ length: 10 }, (_, i) => ({
      id: `t${i}`,
      label: `Top ${i}`,
      link: { type: 'url', target: `https://example.com/${i}` },
      sub: false
    }));
    headerMenu(s)!.node.props.links = links;
    expect(pageHeaderMenu(s, s.pages.pg_e).blocked).toMatch(/full/);
    expect(() => set(s, 'pg_e', true)).toThrow(/full/);
    expect(rows(s)).toHaveLength(10);
  });

  it('does not read or edit a menu whose links come from somewhere else, and keeps a locked or minimum menu', () => {
    let s = applyOperations(fresh(), [{ type: 'page.create', pageId: 'pg_team', title: 'Team', addToNavigation: true }]).state;
    const n = headerMenu(s)!;
    const links = n.node.props.links;
    n.node.props.links = { $prop: 'links' } as never;
    expect(pageHeaderMenu(s, s.pages.pg_team)).toMatchObject({ linked: false });
    expect(() => set(s, 'pg_team', false)).toThrow();
    n.node.props.links = links;
    const min = n.schema.min;
    n.schema.min = (links as ListItem[]).length;
    expect(pageHeaderMenu(s, s.pages.pg_team).removeBlocked).toMatch(/at least/);
    expect(() => set(s, 'pg_team', false)).toThrow(/at least/);
    n.schema.min = min;
    expect(pageHeaderMenu(s, s.pages.pg_team).removeBlocked).toBeNull();
  });

  it("changes only the menu of the page's language", () => {
    let s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_fr', title: 'Équipe', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' },
      { type: 'page.create', pageId: 'pg_en', title: 'Team' }
    ]).state;
    const english = rows(s);
    const french = rows(s, 'fr');
    s = set(s, 'pg_fr', true);
    expect(rows(s)).toEqual(english);
    expect(rows(s, 'fr')).toEqual([...french, 'Équipe']);
    expect(pageHeaderMenu(s, s.pages.pg_en).linked).toBe(false);
    s = set(s, 'pg_en', true);
    expect(rows(s, 'fr')).toEqual([...french, 'Équipe']);
    s = set(s, 'pg_fr', false);
    expect(rows(s, 'fr')).toEqual(french);
    expect(rows(s)).toContain('Team');
  });

  it('answers as one operation (so one history step) with where it landed', () => {
    const s = applyOperations(fresh(), [{ type: 'page.create', pageId: 'pg_team', title: 'Team' }]).state;
    const r = applyOperations(s, [{ type: 'page.setHeaderMenu', pageId: 'pg_team', inMenu: true }]);
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ pageId: 'pg_team', inHeaderMenu: true });
  });
});

describe('headerMenuPages (#5218)', () => {
  it('lists the pages the menu links to plainly, in a submenu too, and leaves out a section link and a page not in it', () => {
    let s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_lookbook', title: 'Lookbook', addToNavigation: true },
      { type: 'page.create', pageId: 'pg_kitchens', title: 'Kitchens', route: '/lookbook/kitchens/' },
      { type: 'page.create', pageId: 'pg_faq', title: 'FAQ' },
      { type: 'page.create', pageId: 'pg_part', title: 'Part' }
    ]).state;
    s = set(s, 'pg_kitchens', true);
    const menu = headerMenu(s)!;
    menu.node.props.links = [
      ...(menu.node.props.links as ListItem[]),
      { id: 'part', label: 'Part', link: { type: 'page', target: 'pg_part', anchor: 'intro' } }
    ] as never;
    const pages = headerMenuPages(s)!;
    for (const id of Object.keys(s.pages)) expect(pages.has(id), id).toBe(pageHeaderMenu(s, s.pages[id]).linked);
    expect(pages.has('pg_lookbook')).toBe(true);
    expect(pages.has('pg_kitchens')).toBe(true);
    expect(pages.has('pg_faq')).toBe(false);
    expect(pages.has('pg_part')).toBe(false);
  });

  it('reads no menu whose links come from somewhere else, and only the menu of the language asked for', () => {
    // Team joins the English menu after French has a header of its own, so only the English menu links to it.
    let s = applyOperations(fresh(), [
      { type: 'page.create', pageId: 'pg_fr', title: 'Équipe', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' },
      { type: 'page.create', pageId: 'pg_team', title: 'Team', addToNavigation: true }
    ]).state;
    s = set(s, 'pg_fr', true);
    expect(headerMenuPages(s)!.has('pg_team')).toBe(true);
    expect(headerMenuPages(s)!.has('pg_fr')).toBe(false);
    expect(headerMenuPages(s, 'fr')!.has('pg_fr')).toBe(true);
    expect(headerMenuPages(s, 'fr')!.has('pg_team')).toBe(false);
    headerMenu(s)!.node.props.links = { $prop: 'links' } as never;
    expect(headerMenuPages(s)).toBeNull();
  });
});
