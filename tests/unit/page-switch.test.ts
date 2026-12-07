import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@pipeline/validate';
import {
  commandText,
  exactDetailFirst,
  isAddress,
  matchesNear,
  matchesWords,
  pageChoices,
  pageMenuItems
} from '../../src/renderer/src/lib/page-switch';

/** The issue's studio site: two pages titled Portfolio, at /lookbook/ and /portfolio-archive/. */
function twoPortfolios() {
  const s = structuredClone(createStarterState('business', 'Test Studio', false)) as ProjectState;
  const [, a, b] = s.site.pageOrder;
  s.pages[a].title = 'Portfolio';
  s.pages[a].route = '/lookbook/';
  s.pages[b].title = 'Portfolio';
  s.pages[b].route = '/portfolio-archive/';
  return { s, a, b };
}

describe('page switchers', () => {
  it('gives the switchers one page list: a radio row per page with its address, the shown page chosen or none (#953)', () => {
    const { s, a, b } = twoPortfolios();
    const opened: string[] = [];
    const rows = pageMenuItems(s, a, (id) => opened.push(id));
    expect(rows.map((r) => r.id)).toEqual(s.site.pageOrder);
    expect(rows.find((r) => r.id === s.site.homePageId)).toMatchObject({ hint: 'Home page at /', checked: false });
    expect(rows.find((r) => r.id === a)).toMatchObject({ label: 'Portfolio', hint: '/lookbook/', checked: true });
    expect(rows.find((r) => r.id === b)).toMatchObject({ label: 'Portfolio', hint: '/portfolio-archive/', checked: false });
    rows.find((r) => r.id === b)!.onSelect!();
    // The chosen page can be chosen again (it then selects the page itself).
    rows.find((r) => r.id === a)!.onSelect!();
    expect(opened).toEqual([b, a]);
    // A component or layout open: every row is still a choice, none of them chosen.
    expect(pageMenuItems(s, null, () => {}).every((r) => r.checked === false)).toBe(true);
  });

  it('lists every page in site order with its published address, and `/` for the home page', () => {
    const { s, a, b } = twoPortfolios();
    const choices = pageChoices(s);
    expect(choices.map((c) => c.id)).toEqual(s.site.pageOrder);
    expect(choices.find((c) => c.id === a)).toMatchObject({ title: 'Portfolio', address: '/lookbook/', home: false });
    expect(choices.find((c) => c.id === b)).toMatchObject({ title: 'Portfolio', address: '/portfolio-archive/', home: false });
    const home = choices.find((c) => c.id === s.site.homePageId)!;
    expect(home).toMatchObject({ address: '/', home: true });
    expect(choices.filter((c) => c.home)).toHaveLength(1);
  });

  it('keeps same-title pages valid and gives each a distinct choice', () => {
    const { s } = twoPortfolios();
    const before = validateState(createStarterState('business', 'Test Studio', false)).length;
    expect(validateState(s).length).toBeLessThanOrEqual(before);
    const same = pageChoices(s).filter((c) => c.title === 'Portfolio');
    expect(same).toHaveLength(2);
    expect(new Set(same.map((c) => c.address)).size).toBe(2);
  });

  it('follows a renamed title or address', () => {
    const { s, a, b } = twoPortfolios();
    s.pages[a].title = 'Lookbook';
    s.pages[b].route = '/archive/';
    const choices = pageChoices(s);
    expect(choices.find((c) => c.id === a)).toMatchObject({ title: 'Lookbook', address: '/lookbook/' });
    expect(choices.find((c) => c.id === b)).toMatchObject({ title: 'Portfolio', address: '/archive/' });
  });

  it('skips a page id that has no page', () => {
    const { s } = twoPortfolios();
    s.site.pageOrder.push('missing');
    expect(pageChoices(s).map((c) => c.id)).not.toContain('missing');
  });

  it('matches a command by its address as well as its title', () => {
    const { s, a, b } = twoPortfolios();
    const entries = pageChoices(s).map((c) => ({ id: c.id, text: commandText(`Go to ${c.title}`, c.address) }));
    const find = (q: string) => entries.filter((e) => matchesWords(q, e.text)).map((e) => e.id);
    expect(find('/lookbook/')).toEqual([a]);
    expect(find('lookbook')).toEqual([a]);
    expect(find('portfolio-archive')).toEqual([b]);
    expect(find('go portfolio').sort()).toEqual([a, b].sort());
    expect(find('portfolio /lookbook/')).toEqual([a]);
    expect(find('/nothing-here/')).toEqual([]);
  });

  it('matches words in any order and case, and everything for an empty query', () => {
    expect(matchesWords('', 'Undo')).toBe(true);
    expect(matchesWords('   ', 'Undo')).toBe(true);
    expect(matchesWords('PAGE go', 'Go to page')).toBe(true);
    expect(matchesWords('go nowhere', 'Go to page')).toBe(false);
  });

  it('matches a word with one letter wrong, missing, extra or swapped, but never a short word', () => {
    expect(matchesNear('stlyes', 'Site styles')).toBe(true);
    expect(matchesNear('pubish', 'Publish')).toBe(true);
    expect(matchesNear('seting', 'Open settings')).toBe(true);
    expect(matchesNear('settinfgs', 'Open settings')).toBe(true);
    expect(matchesNear('publsh site', 'Publish this site')).toBe(true);
    // Exact matches are matches too, and every word still has to be found.
    expect(matchesNear('styles', 'Site styles')).toBe(true);
    expect(matchesNear('stlyes zzzz', 'Site styles')).toBe(false);
    // Two slips, or a word of three letters or fewer, never match near.
    expect(matchesNear('sttyels', 'Site styles')).toBe(false);
    expect(matchesNear('fqa', 'FAQ')).toBe(false);
    expect(matchesNear('hx', 'hr')).toBe(false);
    expect(matchesNear('', 'Undo')).toBe(true);
    // The start of a longer word counts only for a word of six letters or more, and a typed address is never read as words.
    expect(matchesNear('hide sidebar', 'Show the sidebar')).toBe(false);
    expect(matchesNear('publosh', 'Publish')).toBe(true);
    expect(matchesNear('setttin', 'App settings')).toBe(true);
    expect(matchesNear('/publish/changes/', 'Publish changes')).toBe(false);
    expect(matchesNear('!!!', 'Publish changes')).toBe(false);
  });

  it('puts an exact address first so a result cap cannot drop it', () => {
    const entries = [
      ...Array.from({ length: 45 }, (_, i) => ({ id: `n${i}`, detail: `/lookbook/collection-${i}/` })),
      { id: 'exact', detail: '/lookbook/' }
    ];
    expect(exactDetailFirst(entries, ' /LOOKBOOK/ ')[0].id).toBe('exact');
    expect(
      exactDetailFirst(entries, '/lookbook/')
        .slice(1)
        .map((e) => e.id)
    ).toEqual(entries.slice(0, 45).map((e) => e.id));
    expect(exactDetailFirst(entries, '')).toBe(entries);
    expect(exactDetailFirst(entries, 'lookbook')[0].id).toBe('n0');
  });

  it('matches without the accents a title or address is written with, as the sidebar lists do (#2296)', () => {
    expect(matchesWords('cafe terrace', 'Go to Café Terrace /cafe-terrace/')).toBe(true);
    expect(matchesWords('zurich', 'Go to Zürich')).toBe(true);
    // Decomposed accents fold the same as precomposed ones, in the text and in the query.
    expect(matchesWords('zurich', 'Go to Zu\u0308rich')).toBe(true);
    expect(matchesWords('Zu\u0308rich', 'Go to Zürich')).toBe(true);
    expect(matchesWords('zurich', 'Go to Zagreb')).toBe(false);
    expect(matchesWords('cafe terrace', 'Go to Café Terrace')).toBe(true);
    // A search of accents alone matches nothing.
    expect(matchesWords('\u0301', 'Go to Café')).toBe(false);
  });

  it('takes an address typed without its closing slash, or in other case or accents, as that address (#2296)', () => {
    expect(isAddress('/departments/transport/', '/departments/transport')).toBe(true);
    expect(isAddress('/departments/transport/', ' /Departments/Transport/ ')).toBe(true);
    expect(isAddress('/zürich/', '/zurich')).toBe(true);
    expect(isAddress('/zurich/', '/Zürich')).toBe(true);
    // Literally, only the accents as typed: /が/ is not /か/.
    expect(isAddress('/か/', '/が/', true)).toBe(false);
    expect(isAddress('/が/', '/が', true)).toBe(true);
    expect(isAddress('/が/', '/か\u3099', true)).toBe(true);
    expect(isAddress('/か/', '/か\u3099', true)).toBe(false);
    expect(isAddress('/', '/')).toBe(true);
    expect(isAddress('/departments/transport/', '/departments')).toBe(false);
    expect(isAddress('/departments/transport/', 'departments/transport')).toBe(false);
    expect(isAddress('/', '')).toBe(false);
    expect(isAddress(undefined, '/')).toBe(false);
    const entries = [
      ...Array.from({ length: 45 }, (_, i) => ({ id: `n${i}`, detail: `/departments/transport/route-${i}/` })),
      { id: 'exact', detail: '/departments/transport/' }
    ];
    expect(exactDetailFirst(entries, '/departments/transport')[0].id).toBe('exact');
  });
});
