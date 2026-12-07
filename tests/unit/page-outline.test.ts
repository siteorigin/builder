/**
 * The Pages outline: every page under the page its address is inside, whatever the saved order holds between them
 * (#2717); and, with pages folded away (#2538), which rows show, and that moving a folded page, or dropping one beside
 * it, keeps what is folded under it with it.
 */
import { describe, expect, it } from 'vitest';
import {
  ancestorsOf,
  blockOf,
  dropOn,
  movesWithHint,
  moved,
  outline,
  stepped,
  visiblePages
} from '../../src/renderer/src/lib/page-outline';

const routes: Record<string, string> = {
  home: '/',
  about: '/about/',
  hannah: '/about/hannah/',
  diary: '/about/hannah/diary/',
  marcus: '/about/marcus/',
  services: '/services/',
  design: '/services/design/',
  contact: '/contact/',
  // Saved apart from the section its address belongs to, and its folder in another case.
  stray: '/About/stray/'
};
const site = (r: Record<string, string>) => ({ pages: Object.fromEntries(Object.entries(r).map(([id, route]) => [id, { id, route }])) });
const st = site(routes);
const saved = Object.keys(routes);
const { order, place } = outline(st, saved);
const show = (...folded: string[]) => visiblePages(order, place, new Set(folded));
const parents = (o: string[]) => Object.fromEntries([...outline(st, o).place].map(([id, p]) => [id, p.parent ?? null]));
// As listed: the stray page under About, after its saved siblings.
const listed = ['home', 'about', 'hannah', 'diary', 'marcus', 'stray', 'services', 'design', 'contact'];

describe('a project saved with subpages listed apart (#2717)', () => {
  const apart = site({
    home: '/',
    about: '/about/',
    contact: '/contact/',
    hannah: '/about/hannah/',
    marcus: '/about/marcus/',
    sofia: '/about/sofia/'
  });
  const drawn = outline(apart, Object.keys(apart.pages));

  it('draws every page under the page its address is inside, siblings in their saved order', () => {
    expect(drawn.order).toEqual(['home', 'about', 'hannah', 'marcus', 'sofia', 'contact']);
    for (const id of ['hannah', 'marcus', 'sofia']) expect(drawn.place.get(id)).toEqual({ depth: 1, parent: 'about' });
    expect(visiblePages(drawn.order, drawn.place, new Set(['about']))).toEqual(['home', 'about', 'contact']);
  });

  it('draws a page saved before its parent, or past a folder with no page, under the nearest page above its address', () => {
    const deep = site({ bio: '/about/team/bio/', home: '/', about: '/about/', contact: '/contact/' });
    const { order, place } = outline(deep, Object.keys(deep.pages));
    expect(order).toEqual(['home', 'about', 'bio', 'contact']);
    expect(place.get('bio')).toEqual({ depth: 1, parent: 'about' });
  });

  it('moves a page among its siblings, and a section with all its pages', () => {
    expect(stepped(apart, drawn.order, drawn.place, 'sofia', -1)).toEqual(['home', 'about', 'hannah', 'sofia', 'marcus', 'contact']);
    expect(stepped(apart, drawn.order, drawn.place, 'about', 1)).toEqual(['home', 'contact', 'about', 'hannah', 'marcus', 'sofia']);
    expect(stepped(apart, drawn.order, drawn.place, 'hannah', -1)).toBeNull();
    expect(stepped(apart, drawn.order, drawn.place, 'sofia', 1)).toBeNull();
  });

  it('refuses a drop anywhere but among the page’s siblings', () => {
    expect(moved(apart, drawn.order, drawn.place, 'hannah', 'contact', true)).toBeNull();
    expect(moved(apart, drawn.order, drawn.place, 'contact', 'marcus', false)).toBeNull();
    // Before the next page at the top level is the end of the section above it.
    expect(moved(apart, drawn.order, drawn.place, 'hannah', 'contact', false)).toEqual([
      'home',
      'about',
      'marcus',
      'sofia',
      'hannah',
      'contact'
    ]);
  });
});

describe('folded pages in the Pages outline', () => {
  it('shows every page while nothing is folded', () => {
    expect(order).toEqual(listed);
    expect(show()).toEqual(listed);
  });

  it('hides everything under a folded page, at any depth', () => {
    expect(show('about')).toEqual(['home', 'about', 'services', 'design', 'contact']);
    expect(blockOf(order, place, 'about')).toEqual(['about', 'hannah', 'diary', 'marcus', 'stray']);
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
    expect(ancestorsOf(place, 'stray')).toEqual(['about']);
  });

  it('moving a folded page keeps its whole block together and in place under it', () => {
    const down = stepped(st, order, place, 'about', 1)!;
    expect(down).toEqual(['home', 'services', 'design', 'about', 'hannah', 'diary', 'marcus', 'stray', 'contact']);
    expect(parents(down)).toEqual(parents(order));
    const up = stepped(st, down, outline(st, down).place, 'about', -1)!;
    expect(up).toEqual(order);
  });

  it('a drop after a folded page lands after what is folded under it', () => {
    const folded = new Set(['services', 'about']);
    expect(dropOn(order, place, folded, 'services', true)).toBe('design');
    expect(dropOn(order, place, folded, 'services', false)).toBe('services');
    // Dropped on the row itself it would split the block and regroup its page, which a move never does.
    expect(moved(st, order, place, 'about', 'services', true)).toBeNull();
    const o = moved(st, order, place, 'about', dropOn(order, place, folded, 'services', true), true)!;
    expect(o).toEqual(['home', 'services', 'design', 'about', 'hannah', 'diary', 'marcus', 'stray', 'contact']);
    expect(parents(o)).toEqual(parents(order));
  });

  it('offers no drop on the page’s own pages, or where it already is', () => {
    expect(moved(st, order, place, 'about', 'diary', true)).toBeNull();
    expect(moved(st, order, place, 'about', 'about', false)).toBeNull();
    expect(moved(st, order, place, 'about', 'services', false)).toBeNull();
  });

  it('a drop after an open page is on that page', () => {
    expect(dropOn(order, place, new Set(), 'services', true)).toBe('services');
  });
});

describe('movesWithHint (#4087)', () => {
  it('names subpages, singular and plural, and nothing for a page without any', () => {
    expect(movesWithHint(0)).toBeUndefined();
    expect(movesWithHint(1)).toBe('with its subpage');
    expect(movesWithHint(3)).toBe('with its 3 subpages');
  });
});
