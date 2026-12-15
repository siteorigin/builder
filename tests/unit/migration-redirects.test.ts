/**
 * The redirects the WordPress migration scorecard adds by itself (#5795): only from an address one imported page or
 * post had, to that item where it is on the website now; every other is left to Redirects.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { WordpressMigrationUrl } from '@shared/wordpress-migration';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { migrationParity } from '@generator/migration-parity';
import { migrationRedirects, migrationRedirectWay } from '@generator/migration-redirects';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

const site = () =>
  run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'page.create', pageId: 'pg_pricing01', title: 'Pricing', route: '/pricing/' },
    { type: 'page.create', pageId: 'pg_places001', title: 'Places', route: '/places/' },
    { type: 'page.create', pageId: 'pg_draft0001', title: 'Soon', route: '/soon/' },
    { type: 'page.update', pageId: 'pg_draft0001', draft: true },
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_levain', title: 'Levain', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft', title: 'Unfinished' }
  );
const page = (from: string, pageId = 'pg_pricing01', extra: Partial<WordpressMigrationUrl> = {}): WordpressMigrationUrl => ({
  kind: 'page',
  from,
  status: 'unmapped',
  target: { kind: 'page', pageId },
  ...extra
});
const post = (from: string, entryId = 'en_levain'): WordpressMigrationUrl => ({
  kind: 'post',
  from,
  status: 'unmapped',
  target: { kind: 'entry', collectionId: 'posts', entryId }
});
let batches = 0;
const imported = (s: ProjectState, ...urls: WordpressMigrationUrl[]) =>
  run(s, {
    type: 'wordpressMigration.record',
    batch: { id: `wm_test${++batches + 1000}`, importedAt: '2026-12-01T10:00:00.000Z', items: [], urls }
  } as EditOperation);
const plan = (s: ProjectState) => migrationRedirects(s, migrationParity(s)!);
const offered = (s: ProjectState) => [...plan(s).ops.keys()];
const rowOf = (s: ProjectState, from: string) => migrationParity(s)!.rows.find((r) => r.from === from)!;

describe('migrationRedirects', () => {
  it('gives one address its redirect, to the item itself, which the scorecard then counts as redirected', () => {
    const s = imported(site(), page('/old-prices/'), post('/2019/05/levain/'));
    const { ops } = plan(s);
    expect([...ops.values()]).toEqual([
      { type: 'redirect.add', from: '/old-prices/', pageId: 'pg_pricing01' },
      { type: 'redirect.add', from: '/2019/05/levain/', entryId: 'en_levain' }
    ]);
    for (const op of ops.values()) expect(validateOperation(op).ok).toBe(true);
    const one = run(s, ops.get('/old-prices/')!);
    expect(migrationParity(one)!.counts).toEqual({ matched: 0, redirected: 1, unmapped: 1 });
    expect(rowOf(one, '/old-prices/')).toMatchObject({ outcome: 'redirected', status: 301, to: '/pricing/', title: 'Pricing' });
    expect(rowOf(one, '/old-prices/').via).toBeUndefined();
    expect(offered(one)).toEqual(['/2019/05/levain/']);
  });

  it('gives all of them theirs in one change, beside the redirects already there, and follows the item when it moves', () => {
    const s = imported(
      run(site(), { type: 'redirect.add', from: '/kept/', pageId: 'pg_places001' }),
      page('/a/'),
      page('/b/'),
      page('/old.html/', 'pg_places001'),
      post('/Café Levain/')
    );
    const ops = [...plan(s).ops.values()];
    expect(ops.map((o) => o.from)).toEqual(['/a/', '/b/', '/old.html', '/Café Levain/']);
    const all = run(s, ...ops);
    expect(all.site.redirects).toHaveLength(s.site.redirects!.length + 4);
    expect(all.site.redirects![0]).toEqual(s.site.redirects![0]);
    expect(migrationParity(all)!.counts).toEqual({ matched: 0, redirected: 4, unmapped: 0 });
    const moved = run(all, { type: 'page.update', pageId: 'pg_pricing01', route: '/fees/' });
    expect(rowOf(moved, '/a/')).toMatchObject({ outcome: 'redirected', status: 301, to: '/fees/' });
    expect(rowOf(moved, '/a/').via).toBeUndefined();
  });

  it('offers none whose item is unknown, gone, a draft or an archive, or whose address the website can’t answer', () => {
    const s = imported(
      site(),
      { kind: 'post', from: '/unknown/', status: 'unmapped' },
      page('/deleted/', 'pg_places001'),
      page('/to-draft/', 'pg_draft0001'),
      post('/to-draft-post/', 'en_draft'),
      { kind: 'feed', from: '/feed/', status: 'unmapped', target: { kind: 'feed' } },
      { kind: 'category', from: '/category/news/', status: 'unmapped', target: { kind: 'collection', collectionId: 'posts' } },
      page('/?p=42'),
      page('/PRICING/'),
      page('/soon/'),
      // Inside the folders the collection keeps for its archive.
      page('/blog/category/old/')
    );
    const left = run(s, { type: 'page.remove', pageId: 'pg_places001' });
    expect(migrationParity(left)!.counts.unmapped).toBe(10);
    expect(offered(left)).toEqual([]);
    // The draft once published is known again.
    expect(offered(run(left, { type: 'page.update', pageId: 'pg_draft0001', draft: false }))).toEqual(['/to-draft/']);
  });

  it('offers none for an address more than one item had, in any spelling or import', () => {
    const same = imported(site(), page('/shared/'), post('/shared/'));
    expect([offered(same), plan(same).held.get('/shared/')]).toEqual([[], 'contested']);
    const marked = imported(site(), page('/shared/', 'pg_pricing01', { contested: true }));
    expect(offered(marked)).toEqual([]);
    const spelled = imported(site(), page('/About-Us/'), page('/about-us/', 'pg_places001'));
    expect(offered(spelled)).toEqual([]);
    const across = imported(imported(site(), page('/shared/')), page('/shared/', 'pg_places001'));
    expect(offered(across)).toEqual([]);
    // What an earlier import brought and the project no longer has gives way to what a later one did.
    expect(offered(run(across, { type: 'page.remove', pageId: 'pg_pricing01' }))).toEqual(['/shared/']);
    // But not one that stood for a second item too, which has no row of its own.
    const both = imported(imported(site(), page('/shared/', 'pg_pricing01', { contested: true })), page('/shared/', 'pg_places001'));
    expect(offered(run(both, { type: 'page.remove', pageId: 'pg_pricing01' }))).toEqual([]);
    // A redirect at a path sends on its queries too: never another item's.
    expect(offered(imported(site(), page('/news/'), post('/news/?p=42')))).toEqual([]);
    expect(offered(imported(site(), page('/news/'), page('/news/?p=42')))).toEqual(['/news/']);
    // Nor once that item has gone, when only a later import found the path alone.
    const query = imported(imported(site(), page('/news/?p=42', 'pg_places001')), page('/news/'));
    expect(offered(run(query, { type: 'page.remove', pageId: 'pg_places001' }))).toEqual([]);
    // The same item found twice is one claim.
    expect(offered(imported(imported(site(), page('/shared/')), page('/shared/')))).toEqual(['/shared/']);
  });

  it('makes no chain and no loop', () => {
    const s = imported(
      run(
        site(),
        // Leads to an address that has nothing yet: a redirect there would carry it on through a second one.
        { type: 'redirect.add', from: '/older/', to: '/old/' },
        { type: 'redirect.add', from: '/x/', to: '/nowhere/' }
      ),
      page('/old/'),
      page('/older/'),
      page('/x/'),
      page('/fine/')
    );
    expect(offered(s)).toEqual(['/fine/']);
    expect(plan(s).held.get('/old/')).toBe('led-to');
    const after = run(s, ...plan(s).ops.values());
    expect(migrationParity(after)!.rows.filter((r) => r.via || r.reason === 'loop')).toEqual([]);
  });

  it('reads an address as the website published in a folder has it', () => {
    const s = imported(
      run(site(), { type: 'site.update', baseUrl: 'https://riverside.example/studio' }),
      page('/studio/old/'),
      page('/elsewhere/')
    );
    // One set aside, outside that folder, sends no one to the address.
    const aside = { type: 'redirect.add', from: 'https://old.example/older/', oldUrl: 'https://old.example/older/', to: '/old/' };
    expect(offered(run(s, aside as EditOperation))).toEqual(['/studio/old/']);
    expect(migrationRedirectWay(s, '/studio/old/')).toEqual({ add: '/old/' });
    expect([...plan(s).ops.values()]).toEqual([{ type: 'redirect.add', from: '/old/', pageId: 'pg_pricing01' }]);
    expect(rowOf(run(s, ...plan(s).ops.values()), '/studio/old/')).toMatchObject({ outcome: 'redirected', to: '/studio/pricing/' });
    expect(migrationRedirectWay(s, '/elsewhere/')).toEqual({});
  });

  it('offers nothing redirect.add refuses', () => {
    const odd = [
      '/a//b/',
      '/a%2Fb/',
      '/%/',
      '/a:b/',
      '/con/',
      '/*/',
      `/${'x'.repeat(600)}/`,
      '/1/2/3/4/5/6/7/8/',
      '/assets/x.png',
      '/%C3%A9t%C3%A9/'
    ];
    const s = imported(site(), ...odd.map((from) => page(from)));
    for (const [from, op] of plan(s).ops) expect(rowOf(run(s, op), from).outcome, from).toBe('redirected');
    expect(offered(s)).toContain('/%C3%A9t%C3%A9/');
  });
});

describe('migrationRedirectWay', () => {
  it('leads to the redirect kept, or a new one from the address, and chooses nothing', () => {
    const s = imported(run(site(), { type: 'redirect.add', from: '/kept/', to: '/nowhere/' }), page('/kept/'), page('/lost/'));
    expect(migrationRedirectWay(s, '/kept/')).toEqual({ kept: '/kept/' });
    expect(migrationRedirectWay(s, '/lost/')).toEqual({ add: '/lost/' });
    // None can be kept at a page's or draft's address, nor from a query.
    for (const from of ['/soon/', '/PRICING/', '/?p=42']) expect(migrationRedirectWay(s, from)).toEqual({});
  });
});
