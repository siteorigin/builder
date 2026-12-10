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
  folderLabel,
  isFolder,
  movesWithHint,
  moved,
  outline,
  pagesOf,
  savedOrderFor,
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

describe('pages sharing a folder with no page at it (#5315)', () => {
  // Fifteen service pages under "/services/", which has no page, saved with Contact between them, and a lone page in
  // another folder with none.
  const details = Array.from({ length: 15 }, (_, i) => [`d${i + 1}`, `/services/detail-${i + 1}/`] as const);
  // Saved as the project saves an order, each page's subpages straight after it.
  const r: Record<string, string> = {
    home: '/',
    about: '/about/',
    team: '/about/people/ana/',
    team2: '/about/people/ben/',
    ...Object.fromEntries(details.slice(0, 2)),
    contact: '/contact/',
    ...Object.fromEntries(details.slice(2)),
    lone: '/legal/terms/'
  };
  const grouped = site(r);
  const keep = Object.keys(r);
  const drawn = outline(grouped, keep);
  const services = 'folder:/services/';

  it('draws them under one folder row where the first is listed, and leaves a lone page as it is', () => {
    const ids = details.map(([id]) => id);
    expect(drawn.order).toEqual(['home', 'about', 'folder:/about/people/', 'team', 'team2', services, ...ids, 'contact', 'lone']);
    expect(isFolder(services)).toBe(true);
    expect(drawn.place.get(services)).toEqual({ depth: 0, parent: undefined });
    for (const id of ids) expect(drawn.place.get(id)).toEqual({ depth: 1, parent: services });
    // Inside a page's section too: the folder sits at the section's depth.
    expect(drawn.place.get('folder:/about/people/')).toEqual({ depth: 1, parent: 'about' });
    expect(drawn.place.get('team')).toEqual({ depth: 2, parent: 'folder:/about/people/' });
    expect(drawn.place.get('lone')).toEqual({ depth: 0, parent: undefined });
    expect(folderLabel(grouped, drawn.order, drawn.place, services)).toBe('/services/');
    expect(pagesOf(drawn.order)).toHaveLength(Object.keys(r).length);
  });

  it('folds the folder’s pages away with it, and counts them as its block', () => {
    expect(visiblePages(drawn.order, drawn.place, new Set([services]))).toEqual([
      'home',
      'about',
      'folder:/about/people/',
      'team',
      'team2',
      services,
      'contact',
      'lone'
    ]);
    expect(blockOf(drawn.order, drawn.place, services)).toHaveLength(16);
    expect(ancestorsOf(drawn.place, 'd7')).toEqual([services]);
  });

  it('matches a folder in another case to the same one, and gives way to a page made at it', () => {
    const mixed = site({ a: '/Services/a/', b: '/services/b/' });
    expect(outline(mixed, ['a', 'b']).order).toEqual(['folder:/services/', 'a', 'b']);
    expect(folderLabel(mixed, outline(mixed, ['a', 'b']).order, outline(mixed, ['a', 'b']).place, 'folder:/services/')).toBe('/Services/');
    const made = site({ a: '/services/a/', b: '/services/b/', s: '/services/' });
    expect(outline(made, ['a', 'b', 's']).order).toEqual(['s', 'a', 'b']);
  });

  it('moves a page within its folder keeping every other page’s slot in the saved order', () => {
    const o = stepped(grouped, drawn.order, drawn.place, 'd2', -1)!;
    expect(o.slice(5, 8)).toEqual([services, 'd2', 'd1']);
    const saved = savedOrderFor(grouped, keep, drawn.order, drawn.place, 'd2', o);
    // Contact stays between the second and third service pages, where it was saved.
    expect(saved.slice(0, 7)).toEqual(['home', 'about', 'team', 'team2', 'd2', 'd1', 'contact']);
    expect(saved).toHaveLength(keep.length);
    expect(outline(grouped, saved).order).toEqual(o);
    // A page moved to the end of the folder goes after its last page.
    const last = moved(grouped, drawn.order, drawn.place, 'd1', 'd15', true)!;
    const lastSaved = savedOrderFor(grouped, keep, drawn.order, drawn.place, 'd1', last);
    expect(lastSaved.indexOf('d1')).toBe(lastSaved.indexOf('d15') + 1);
    // Contact keeps its slot, seventh, though the pages around it changed places.
    expect(lastSaved.indexOf('contact')).toBe(6);
    expect(outline(grouped, lastSaved).order).toEqual(last);
  });

  it('changes places only among the pages a move goes past, whatever lies between them in the saved order', () => {
    const three = site({ home: '/', a: '/services/a/', b: '/services/b/', c: '/services/c/', x: '/contact/' });
    for (const [saved, want] of [
      [
        ['home', 'a', 'x', 'b', 'c'],
        ['home', 'b', 'x', 'a', 'c']
      ],
      [
        ['home', 'a', 'b', 'x', 'c'],
        ['home', 'b', 'a', 'x', 'c']
      ]
    ]) {
      const drawn3 = outline(three, saved);
      expect(drawn3.order).toEqual(['home', 'folder:/services/', 'a', 'b', 'c', 'x']);
      const o = stepped(three, drawn3.order, drawn3.place, 'a', 1)!;
      expect(o).toEqual(['home', 'folder:/services/', 'b', 'a', 'c', 'x']);
      // Contact keeps its place among the folder's pages, so a header menu that follows page order is not reshuffled.
      expect(savedOrderFor(three, saved, drawn3.order, drawn3.place, 'a', o)).toEqual(want);
    }
  });

  it('moves a folder past a page with subpages keeping the page after both in its slot', () => {
    const nested = site({
      home: '/',
      p: '/products/',
      p1: '/products/one/',
      a: '/services/a/',
      a1: '/services/a/more/',
      x: '/contact/',
      b: '/services/b/',
      c: '/services/c/'
    });
    const saved = ['home', 'p', 'p1', 'a', 'a1', 'x', 'b', 'c'];
    const drawnN = outline(nested, saved);
    const o = stepped(nested, drawnN.order, drawnN.place, 'folder:/services/', -1)!;
    expect(o).toEqual(['home', 'folder:/services/', 'a', 'a1', 'b', 'c', 'p', 'p1', 'x']);
    expect(savedOrderFor(nested, saved, drawnN.order, drawnN.place, 'folder:/services/', o)).toEqual([
      'home',
      'a',
      'a1',
      'p',
      'p1',
      'x',
      'b',
      'c'
    ]);
  });

  it('settles a folder move on a large site after a bounded search, still drawing the move', () => {
    const a = Array.from({ length: 100 }, (_, i) => [`a${i}`, `/alpha/p${i}/`] as const);
    const b = Array.from({ length: 100 }, (_, i) => [`b${i}`, `/beta/p${i}/`] as const);
    const plain = Array.from({ length: 298 }, (_, i) => [`x${i}`, `/plain-${i}/`] as const);
    const big = site(Object.fromEntries([['home', '/'], ...a, ...b, ['contact', '/contact/'], ...plain]));
    const ids = (l: readonly (readonly [string, string])[]) => l.map(([id]) => id);
    const saved = ['home', ...ids(a.slice(0, 95)), 'b0', 'contact', ...ids(a.slice(95)), ...ids(b.slice(1)), ...ids(plain)];
    const drawnBig = outline(big, saved);
    const o = stepped(big, drawnBig.order, drawnBig.place, 'folder:/alpha/', 1)!;
    expect(o).toBeTruthy();
    const started = performance.now();
    const out = savedOrderFor(big, saved, drawnBig.order, drawnBig.place, 'folder:/alpha/', o);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(outline(big, out).order).toEqual(o);
    // Every page outside the folder keeps its order, as a header menu that follows page order shows it.
    const outside = (l: string[]) => l.filter((x) => !x.startsWith('a'));
    expect(outside(out)).toEqual(outside(saved));
  });

  it('saves subpages straight after their page, as the project saves any order', () => {
    const kids = site({ home: '/', a: '/services/a/', x: '/contact/', b: '/services/b/', b1: '/services/b/one/', c: '/services/c/' });
    const saved = ['home', 'a', 'x', 'b', 'b1', 'c'];
    const drawnK = outline(kids, saved);
    const o = stepped(kids, drawnK.order, drawnK.place, 'a', 1)!;
    const out = savedOrderFor(kids, saved, drawnK.order, drawnK.place, 'a', o);
    expect(out.indexOf('b1')).toBe(out.indexOf('b') + 1);
    expect(outline(kids, out).order).toEqual(o);
  });

  it('moves a page past a folder with all of its pages, and a folder never reaches the project', () => {
    const o = stepped(grouped, drawn.order, drawn.place, 'contact', -1)!;
    expect(o.slice(5, 7)).toEqual(['contact', services]);
    const saved = savedOrderFor(grouped, keep, drawn.order, drawn.place, 'contact', o);
    expect(saved.some(isFolder)).toBe(false);
    expect(saved.indexOf('contact')).toBeLessThan(saved.indexOf('d1'));
    expect(outline(grouped, saved).order).toEqual(o);
    // A page can't go in among the folder's pages: its address keeps it out.
    expect(moved(grouped, drawn.order, drawn.place, 'contact', 'd5', false)).toBeNull();
  });

  it('saves the listed order, as before, where no folder is drawn', () => {
    const o = stepped(st, order, place, 'contact', -1)!;
    expect(savedOrderFor(st, saved, order, place, 'contact', o)).toEqual(o);
  });
});
