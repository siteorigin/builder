/**
 * The Pages outline with pages folded away (#2538): which rows show, and that moving a folded page, or dropping one
 * beside it, keeps what is folded under it with it.
 */
import { describe, expect, it } from 'vitest';
import { ancestorsOf, blockOf, dropOn, moved, outline, stepped, visiblePages } from '../../src/renderer/src/lib/page-outline';

const routes: Record<string, string> = {
  home: '/',
  about: '/about/',
  hannah: '/about/hannah/',
  diary: '/about/hannah/diary/',
  marcus: '/about/marcus/',
  services: '/services/',
  design: '/services/design/',
  contact: '/contact/',
  // Listed apart from the section its address belongs to.
  stray: '/about/stray/'
};
const st = { pages: Object.fromEntries(Object.entries(routes).map(([id, route]) => [id, { route }])) };
const order = Object.keys(routes);
const place = outline(st, order);
const show = (...folded: string[]) => visiblePages(order, place, new Set(folded));
const parents = (o: string[]) => Object.fromEntries([...outline(st, o)].map(([id, p]) => [id, p.parent ?? null]));

describe('folded pages in the Pages outline', () => {
  it('shows every page while nothing is folded', () => {
    expect(show()).toEqual(order);
  });

  it('hides everything drawn under a folded page, at any depth, and nothing listed apart from it', () => {
    expect(show('about')).toEqual(['home', 'about', 'services', 'design', 'contact', 'stray']);
    expect(blockOf(order, place, 'about')).toEqual(['about', 'hannah', 'diary', 'marcus']);
  });

  it('keeps an inner fold while the outer one is open or closed', () => {
    expect(show('hannah')).toEqual(order.filter((id) => id !== 'diary'));
    expect(show('about', 'hannah')).toEqual(show('about'));
  });

  it('a folded page with nothing under it, or gone from the order, hides nothing', () => {
    expect(show('contact', 'deleted')).toEqual(order);
  });

  it('names the pages a page is drawn under, nearest first', () => {
    expect(ancestorsOf(place, 'diary')).toEqual(['hannah', 'about']);
    expect(ancestorsOf(place, 'stray')).toEqual([]);
  });

  it('moving a folded page keeps its whole block together and in place under it', () => {
    const down = stepped(st, order, place, 'about', 1)!;
    expect(down).toEqual(['home', 'services', 'design', 'about', 'hannah', 'diary', 'marcus', 'contact', 'stray']);
    expect(parents(down)).toEqual(parents(order));
    const up = stepped(st, down, outline(st, down), 'about', -1)!;
    expect(up).toEqual(order);
  });

  it('a drop after a folded page lands after what is folded under it', () => {
    const folded = new Set(['services', 'about']);
    expect(dropOn(order, place, folded, 'services', true)).toBe('design');
    expect(dropOn(order, place, folded, 'services', false)).toBe('services');
    // Dropped on the row itself it would split the block and regroup its page, which a move never does.
    expect(moved(st, order, place, 'about', 'services', true)).toBeNull();
    const o = moved(st, order, place, 'about', dropOn(order, place, folded, 'services', true), true)!;
    expect(o).toEqual(['home', 'services', 'design', 'about', 'hannah', 'diary', 'marcus', 'contact', 'stray']);
    expect(parents(o)).toEqual(parents(order));
  });

  it('a drop after an open page is on that page', () => {
    expect(dropOn(order, place, new Set(), 'services', true)).toBe('services');
  });
});
