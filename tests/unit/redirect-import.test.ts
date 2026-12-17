/**
 * Redirects pasted in bulk (#4551): read from plain lines, CSV and a spreadsheet's tab-separated cells, each line with
 * why it can't be used when it can't.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { parseRedirectImport } from '@shared/redirect-import';
import { planRedirectImport } from '@pipeline/redirect-import';

describe('parseRedirectImport', () => {
  it('reads "from to [301|302]" lines separated by spaces', () => {
    expect(parseRedirectImport('/old/ /new/\n/promo/   /sale/ 302\n/a/ /b/ 301')).toEqual([
      { line: 1, text: '/old/ /new/', from: '/old/', to: '/new/', temporary: false },
      { line: 2, text: '/promo/   /sale/ 302', from: '/promo/', to: '/sale/', temporary: true },
      { line: 3, text: '/a/ /b/ 301', from: '/a/', to: '/b/', temporary: false }
    ]);
  });

  it('reads CSV with quoted fields and a heading row, and TSV from a spreadsheet', () => {
    const csv = parseRedirectImport('From,To,Status\n"/old,one/","/new/?a=1",302\n/x/, /y/ ,\n');
    expect(csv).toEqual([
      { line: 2, text: '"/old,one/","/new/?a=1",302', from: '/old,one/', to: '/new/?a=1', temporary: true },
      { line: 3, text: '/x/, /y/ ,', from: '/x/', to: '/y/', temporary: false }
    ]);
    expect(parseRedirectImport('source\tdestination\n/a/\t/b/\t302\r\n/c/\thttps://shop.example.com/\t\t')).toEqual([
      { line: 2, text: '/a/\t/b/\t302', from: '/a/', to: '/b/', temporary: true },
      { line: 3, text: '/c/\thttps://shop.example.com/', from: '/c/', to: 'https://shop.example.com/', temporary: false }
    ]);
  });

  it('keeps a full address whole, for the project to read (TSV keeps an empty first cell)', () => {
    expect(parseRedirectImport('https://old.example.com/a/ https://old.example.com/b/#top')[0]).toMatchObject({
      from: 'https://old.example.com/a/',
      to: 'https://old.example.com/b/#top'
    });
    expect(parseRedirectImport('/a/\t/b/\n\t/new/\t302')[1]).toMatchObject({
      line: 2,
      problem: expect.stringMatching(/old address and where/)
    });
  });

  it('gives an address without its first "/" one, as the form does', () => {
    expect(parseRedirectImport('old-services services')[0]).toMatchObject({ from: '/old-services', to: '/services' });
  });

  it('leaves out blank lines and comments, and says why a line that is no redirect is left out', () => {
    const lines = parseRedirectImport('# moved in 2024\n\n/only-one/\n/a/ /b/ 307\n/a/ /b/ 301 extra\n/c/ /d/');
    expect(lines).toEqual([
      { line: 3, text: '/only-one/', problem: expect.stringMatching(/old address and where it sends/) },
      { line: 4, text: '/a/ /b/ 307', problem: expect.stringMatching(/“307” is not a redirect type/) },
      { line: 5, text: '/a/ /b/ 301 extra', problem: expect.stringMatching(/more than/) },
      { line: 6, text: '/c/ /d/', from: '/c/', to: '/d/', temporary: false }
    ]);
  });

  it('never takes a first line of addresses for headings', () => {
    expect(parseRedirectImport('old.html new.html')[0]).toMatchObject({ from: '/old.html', to: '/new.html' });
  });

  it('takes a first row of words for headings only when they are headings', () => {
    expect(parseRedirectImport('old,new,302')[0]).toMatchObject({ line: 1, from: '/old', to: '/new', temporary: true });
    expect(parseRedirectImport('Old URL,New URL,Type\n/a/,/b/')).toEqual([
      { line: 2, text: '/a/,/b/', from: '/a/', to: '/b/', temporary: false }
    ]);
  });

  it('keeps spaces inside a CSV cell, and reads two addresses with a comma in one by their spaces', () => {
    expect(parseRedirectImport('/Old brochure.pdf,/about/,301\n/a/ /b/?x=1,2')).toEqual([
      { line: 1, text: '/Old brochure.pdf,/about/,301', from: '/Old brochure.pdf', to: '/about/', temporary: false },
      { line: 2, text: '/a/ /b/?x=1,2', from: '/a/', to: '/b/?x=1,2', temporary: false }
    ]);
  });

  it('reads two addresses parted by a space by their spaces when the only comma is in a query', () => {
    expect(parseRedirectImport('/old/ about?tags=one,two')).toEqual([
      { line: 1, text: '/old/ about?tags=one,two', from: '/old/', to: '/about?tags=one,two', temporary: false }
    ]);
  });

  it('reads a quoted CSV row with a space after its comma as CSV', () => {
    expect(parseRedirectImport('"https://old.example.com/old/", "/about/?tags=one,two"')[0]).toMatchObject({
      from: 'https://old.example.com/old/',
      to: '/about/?tags=one,two'
    });
  });

  it('reads escaped quotes in CSV and old Mac line breaks', () => {
    expect(parseRedirectImport('"/say-""hi""/",/hi/\r/c/ /d/')).toEqual([
      { line: 1, text: '"/say-""hi""/",/hi/', from: '/say-"hi"/', to: '/hi/', temporary: false },
      { line: 2, text: '/c/ /d/', from: '/c/', to: '/d/', temporary: false }
    ]);
  });
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

function site() {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'page.create', pageId: 'pg_pricing01', title: 'Pricing', route: '/pricing/' },
    { type: 'page.create', pageId: 'pg_docs00001', title: 'Docs', route: '/docs/' },
    { type: 'page.create', pageId: 'pg_draft0001', title: 'Soon', route: '/soon/' },
    { type: 'page.update', pageId: 'pg_draft0001', draft: true }
  );
}

const plan = (s: ProjectState, text: string) => planRedirectImport(s, parseRedirectImport(text));

describe('planRedirectImport', () => {
  it('checks each line as Add redirect does, against the lines before it, and adds what it can in one change', () => {
    const s = site();
    const was = JSON.stringify(s.site.redirects ?? []);
    const p = plan(
      s,
      [
        '/a/ /b/',
        '/b/ /a/',
        '/b/ /docs/?v=2#guide 302',
        '/A/ /pricing/',
        '/pricing/ /docs/',
        '/ /docs/',
        '/x/ ftp://files.example.com/'
      ].join('\n')
    );
    expect(p.rows.map((r) => [r.line, r.problem === undefined ? 'ok' : r.problem])).toEqual([
      [1, 'ok'],
      [2, expect.stringMatching(/loop of old addresses/)],
      // The refused line leaves its old address free for a later one.
      [3, 'ok'],
      [4, expect.stringMatching(/already sends visitors on/)],
      [5, expect.stringMatching(/is the address of the page “Pricing”/)],
      [6, expect.stringMatching(/Home page address/)],
      [7, expect.stringMatching(/must start with https:\/\//)]
    ]);
    // Once /b/ is added, /a/ leads somewhere: no warning for it.
    expect(p.rows[0].note).toBeUndefined();
    expect(p.ops).toEqual([
      { type: 'redirect.add', from: '/a/', to: '/b/' },
      { type: 'redirect.add', from: '/b/', to: '/docs/?v=2#guide', temporary: true }
    ]);
    // Nothing is changed until it is added, and then it is added as one batch, as checked.
    expect(JSON.stringify(s.site.redirects ?? [])).toBe(was);
    const after = run(s, ...p.ops);
    expect(after.site.redirects?.slice(-2)).toEqual([
      { from: '/a/', custom: true, to: '/b/' },
      { from: '/b/', custom: true, to: '/docs/?v=2#guide', temporary: true }
    ]);
  });

  it('sends a line to the page or entry at an address by itself, so it follows that one when it moves', () => {
    const p = plan(site(), 'https://old.example.com/about-us/ /Pricing\n/team/ /docs/#people');
    expect(p.ops).toEqual([
      { type: 'redirect.add', from: '/about-us/', pageId: 'pg_pricing01' },
      { type: 'redirect.add', from: '/team/', to: '/docs/#people' }
    ]);
  });

  it('adds a line leading to nothing yet or to a draft, saying what the website does with it', () => {
    const p = plan(site(), '/old-shop/ /shop/\n/coming/ /soon/');
    expect(p.ops).toHaveLength(2);
    expect(p.rows[0].note).toMatch(/nothing at \/shop\/ yet/);
    expect(p.rows[1].note).toMatch(/Soon is a draft/);
  });

  it('takes an address of the site’s own public URL as the site’s, within its sub-path', () => {
    const s = run(site(), { type: 'site.update', baseUrl: 'https://riverside.example.com/studio' });
    const p = plan(s, 'https://riverside.example.com/studio/old-pricing/ https://riverside.example.com/studio/pricing/');
    expect(p.ops).toEqual([{ type: 'redirect.add', from: '/old-pricing/', pageId: 'pg_pricing01' }]);
  });

  it('refuses a line whose address is too long once kept as the site keeps it, and keeps the rest', () => {
    const p = plan(site(), `/good/ /docs/\n/long/ /${'a/'.repeat(999)}b`);
    expect(p.rows[1].problem).toBe('An address on this line is too long.');
    expect(p.ops).toEqual([{ type: 'redirect.add', from: '/good/', pageId: 'pg_docs00001' }]);
  });

  it('checks a long paste without working every redirect out again for each line', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `/old-${i}/ /docs/`).join('\n');
    const p = plan(site(), lines);
    expect(p.ops).toHaveLength(300);
  });

  it('says why a line the paste can’t read is left out, and an old address with a query is refused by name', () => {
    const p = plan(site(), '/only-one/\n/old/?p=12 /docs/');
    expect(p.rows[0].problem).toMatch(/old address and where it sends/);
    expect(p.rows[1].problem).toMatch(/cannot hold a query/);
    expect(p.ops).toEqual([]);
  });
});

describe('redirect.add in a long batch', () => {
  const add = (from: string, to: string): EditOperation => ({ type: 'redirect.add', from, to });
  it('knows each address it has kept, through a redirect removed or sent elsewhere in the same batch', () => {
    // Removed, /a/ is free again.
    const again = run(site(), add('/a/', '/docs/'), { type: 'redirect.remove', from: '/a/' }, add('/a/', '/pricing/'));
    expect(again.site.redirects).toEqual([{ from: '/a/', custom: true, to: '/pricing/' }]);
    // Kept twice is refused, however far apart.
    expect(() => run(site(), add('/a/', '/docs/'), add('/b/', '/docs/'), add('/A/', '/pricing/'))).toThrow(/already sends visitors on/);
    // A loop is found from where each one now leads, after one is sent elsewhere.
    expect(() =>
      run(site(), add('/a/', '/docs/'), add('/b/', '/docs/'), { type: 'redirect.update', from: '/a/', to: '/b/' }, add('/c/', '/a/'), {
        type: 'redirect.update',
        from: '/b/',
        to: '/c/'
      })
    ).toThrow(/loop/);
    expect(() => run(site(), add('/a/', '/b/'), add('/b/', '/a/'))).toThrow(/loop/);
  });

  it('adds thousands at once without looking through every redirect for each', () => {
    const many = Array.from({ length: 6000 }, (_, i) => add(`/old-${i}/`, i % 2 ? '/docs/' : `/gone-${i}/`));
    // On a site an export has delivered, whose old page addresses are kept too.
    const exported = { ...site(), published: { pages: { '/old-docs/': 'pg_docs00001' }, entries: {} } as ProjectState['published'] };
    const t = performance.now();
    const s = run(exported, ...many);
    expect(s.site.redirects).toHaveLength(6000);
    // Looked through whole for each, six thousand take seconds.
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
