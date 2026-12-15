/**
 * The old site's Redirection rules in a database import (#6157): which rules are simple redirects, where each leads once
 * the site's pages and posts have moved, what the author confirms, and why every other rule is left to them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { migrationRedirects } from '@generator/migration-redirects';
import { migrationParity } from '@generator/migration-parity';
import { traceRedirect } from '@shared/redirects';
import { newMigrationBatchId, WORDPRESS_MIGRATION_BATCH } from '@shared/wordpress-migration';
import { readWxr } from '../../src/main/posts-import/wxr';
import { readDumpSite } from '../../src/main/posts-import/wordpress-dump';
import { wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { checkPlan, planOperations, planPostImport, selectPlan, type PostImportPlan } from '../../src/main/posts-import/plan';
import { oldAddressesOf, redirectionOffers, redirectionRows, type RedirectionOffer } from '../../src/main/posts-import/redirections';
import { mayMatch, sourceRedirections, MAX_REDIRECTIONS, type RedirectionRow } from '../../src/main/posts-import/wordpress-redirections';
import { migrationBatch } from '../../src/main/posts-import/wordpress-migration';
import { keepSite, keptSite } from '../../src/main/posts-import/kept-site';
import type { WordPressSite } from '../../src/main/posts-import/wordpress-site';
import { dumpOfSite, type DumpOptions, type RedirectionRule } from './wordpress-dump-fixture';

const item = (id: number, type: 'post' | 'page', title: string, slug: string, status = 'publish') =>
  `<item><title>${title}</title><link>https://quay.example/${type === 'post' ? 'event/' : ''}${slug}/</link><dc:creator><![CDATA[ana]]></dc:creator><wp:post_id>${id}</wp:post_id><wp:post_name>${slug}</wp:post_name><wp:post_type>${type}</wp:post_type><wp:status>${status}</wp:status><wp:post_date>2026-03-01 10:00:00</wp:post_date><wp:post_date_gmt>2026-03-01 10:00:00</wp:post_date_gmt><excerpt:encoded><![CDATA[]]></excerpt:encoded><content:encoded><![CDATA[<p>Text of ${title}.</p>]]></content:encoded></item>`;
const exportOf = (...items: string[]) =>
  `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Quay Arts</title><link>https://quay.example</link><description>Arts by the water</description><wp:wxr_version>1.2</wp:wxr_version><wp:base_site_url>https://quay.example</wp:base_site_url><wp:base_blog_url>https://quay.example</wp:base_blog_url><wp:author><wp:author_login><![CDATA[ana]]></wp:author_login><wp:author_display_name><![CDATA[Ana]]></wp:author_display_name></wp:author>${items.join('')}</channel></rss>`;

const ITEMS = [
  item(1, 'page', 'Programme', 'programme'),
  item(2, 'page', 'Book', 'book'),
  item(3, 'post', 'Late reading', 'late-reading'),
  item(4, 'page', 'Access', 'access')
];

/** The site as its dump is read, with the plugin's `rules`. */
async function siteOf(rules: RedirectionRule[] | undefined, options: DumpOptions = {}, items = ITEMS): Promise<WordPressSite> {
  const sql = dumpOfSite(readWxr(exportOf(...items), 'export.xml'), {
    structure: '/event/%postname%/',
    ...(rules ? { redirections: rules } : {}),
    ...options
  });
  return readDumpSite(async function* () {
    yield Buffer.from(sql);
  });
}

const SCRATCH = mkdtempSync(join(tmpdir(), 'posts-import-redirections-'));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const sourceOf = (site: WordPressSite) =>
  wordpressSource(site, { label: 'quay', pictures: folderLookup(SCRATCH, SCRATCH), pages: {}, withPages: true, readFrom: 'dump' });

const starter = (): ProjectState => createStarterState('business', 'Quay Arts', false);

/** The review's rules for `site` into `state`, and the project importing those `confirmed` (every one offered) leaves. */
async function imported(
  site: WordPressSite,
  state = starter(),
  confirmed?: string[],
  existing: 'skip' | 'update' = 'skip'
): Promise<{ plan: PostImportPlan; offers: RedirectionOffer[]; after: ProjectState }> {
  const plan = planPostImport(state, await sourceOf(site), '2026-12-14');
  const chosen = selectPlan(plan, existing);
  let offers: RedirectionOffer[] = [];
  checkPlan(state, chosen, {
    after: (after) => {
      offers = redirectionOffers(state, after, plan, oldAddressesOf(plan));
    }
  });
  expect(chosen.problems).toEqual([]);
  const ids = new Set(confirmed ?? offers.filter((o) => o.op).map((o) => o.preview.id));
  const batch = migrationBatch({
    id: newMigrationBatchId(),
    importedAt: '2026-12-01T10:00:00.000Z',
    plan: chosen,
    reviewed: plan,
    assetIds: new Map(),
    refused: [],
    before: state,
    redirections: redirectionRows(offers, ids)
  })!;
  expect(WORDPRESS_MIGRATION_BATCH.safeParse(batch).success).toBe(true);
  const ops = [
    ...planOperations(chosen, new Map(), [], { site: state.site }),
    ...offers.flatMap((o) => (o.op && ids.has(o.preview.id) ? [o.op] : [])),
    { type: 'wordpressMigration.record', batch } as never
  ];
  return { plan, offers, after: applyOperations(state, ops).state };
}

const reasons = (offers: RedirectionOffer[]) => Object.fromEntries(offers.map((o) => [o.preview.from, o.preview.reason]));
/** Where an address ends up on the website, and by how many redirects. */
const lands = (state: ProjectState, at: string) => {
  const t = traceRedirect(state, at)!;
  return { to: 'to' in t.end ? t.end.to : null, hops: t.hops.length, temporary: t.temporary };
};

/** The issue's own rules: two pages that keep their address, and an event that moves into Posts. */
const ISSUE: RedirectionRule[] = [
  { url: '/line-up/', to: '/programme/' },
  { url: '/reserve/', to: '/book/' },
  { url: '/pots-and-poems/', to: '/event/late-reading/' }
];

describe('the Redirection rules of a WordPress database (#6157)', () => {
  it('brings each simple rule to what its destination became, the moved event among them', async () => {
    const { offers, after } = await imported(await siteOf(ISSUE));
    const post = Object.values(after.collections).flatMap((c) => Object.values(c.entries))[0];
    expect(post.title).toBe('Late reading');
    const moved = lands(after, '/event/late-reading/');
    expect(moved).toMatchObject({ hops: 1 });
    expect(offers.map((o) => o.preview)).toEqual([
      { id: '1', from: '/line-up/', target: '/programme/', to: '/programme/', title: 'Programme' },
      { id: '2', from: '/reserve/', target: '/book/', to: '/book/', title: 'Book' },
      { id: '3', from: '/pots-and-poems/', target: '/event/late-reading/', to: moved.to, title: 'Late reading' }
    ]);
    expect(lands(after, '/line-up/')).toEqual({ to: '/programme/', hops: 1, temporary: false });
    expect(lands(after, '/reserve/')).toEqual({ to: '/book/', hops: 1, temporary: false });
    // Straight to the post, never on through its own old address.
    expect(lands(after, '/pots-and-poems/')).toEqual({ to: moved.to, hops: 1, temporary: false });
    const rows = migrationParity(after)!.rows.filter((r) => r.kind === 'redirection');
    expect(rows.map((r) => [r.from, r.outcome, r.title])).toEqual([
      ['/line-up/', 'redirected', 'Programme'],
      ['/reserve/', 'redirected', 'Book'],
      ['/pots-and-poems/', 'redirected', 'Late reading']
    ]);
  });

  it('adds only the rules confirmed, and records the others as not kept', async () => {
    const { after } = await imported(await siteOf(ISSUE), undefined, ['2']);
    expect(lands(after, '/reserve/')).toMatchObject({ to: '/book/', hops: 1 });
    expect(lands(after, '/line-up/')).toMatchObject({ to: null, hops: 0 });
    const rows = after.wordpressMigration!.batches[0].urls.filter((u) => u.kind === 'redirection');
    expect(rows.map((u) => [u.from, u.status, u.reason])).toEqual([
      ['/line-up/', 'unmapped', 'It was left out of the import.'],
      ['/reserve/', 'redirect', undefined],
      ['/pots-and-poems/', 'unmapped', 'It was left out of the import.']
    ]);
  });

  it('leaves out a disabled rule, which answers nothing before another', async () => {
    const { offers } = await imported(
      await siteOf([
        { url: '/line-up/', to: '/book/', status: 'disabled' },
        { url: '/line-up/', to: '/programme/' }
      ])
    );
    expect(offers.map((o) => [o.preview.id, o.preview.to])).toEqual([['2', '/programme/']]);
  });

  it('leaves a rule at a real page’s or post’s address to the author', async () => {
    const { offers, after } = await imported(
      await siteOf([
        { url: '/access/', to: '/book/' },
        { url: '/event/late-reading/', to: '/programme/' },
        { url: '/', to: '/programme/' }
      ])
    );
    expect(offers.every((o) => !o.op)).toBe(true);
    expect(reasons(offers)).toMatchObject({ '/access/': 'The page “Access” has this address.' });
    expect(reasons(offers)['/event/late-reading/']).toMatch(/already sends visitors to|has this address/);
    expect(reasons(offers)['/']).toMatch(/has this address/);
    expect(lands(after, '/access/')).toMatchObject({ to: '/access/', hops: 0 });
    // The page's own row speaks for its address in the scorecard.
    expect(migrationParity(after)!.rows.find((r) => r.from === '/access/')).toMatchObject({ kind: 'page', outcome: 'matched' });
  });

  it('follows one rule on to the next, and tells a loop', async () => {
    const { offers } = await imported(
      await siteOf([
        { url: '/a/', to: 'https://www.quay.example/b' },
        { url: '/b/', to: '/book/', code: 302 },
        { url: '/c/', to: '/d/' },
        { url: '/d/', to: '/c/' },
        { url: '/home-page/', to: '/' }
      ])
    );
    expect(offers[0].preview).toMatchObject({ from: '/a/', to: '/book/', temporary: true });
    expect(offers[1].preview).toMatchObject({ from: '/b/', to: '/book/', temporary: true });
    expect(reasons(offers)).toMatchObject({ '/c/': 'It leads back to itself.', '/d/': 'It leads back to itself.' });
    expect(offers[4].preview).toMatchObject({ to: '/' });
  });

  it('says why each rule that is no simple redirect is not brought', async () => {
    const { offers } = await imported(
      await siteOf([
        { url: '/gone/', action: 'error', code: 410 },
        { url: '/lucky/', action: 'random' },
        { url: '/members/', to: 'a:1:{}', match: 'login' },
        { url: '/shop/', to: 'https://shop.example/' },
        { url: '/search/?q=1', to: '/book/' },
        { url: '/find/', to: '/book/?day=1' },
        { url: '/me/', to: '/people/[userlogin]/' },
        { url: '/old-page/', to: '/never-was/' },
        { url: '^/news/(.*)', to: '/event/$1', regex: true }
      ])
    );
    expect(offers.some((o) => o.op)).toBe(false);
    expect(reasons(offers)).toEqual({
      '/gone/': 'It answers with an error (410).',
      '/lucky/': 'It sends visitors to a random post.',
      '/members/': 'It depends on who visits, such as their browser, language or whether they are logged in.',
      '/shop/': 'It sends visitors to another website.',
      '/search/?q=1': 'It answers an address with a query (“?”) or a section (“#”).',
      '/find/': 'Where it leads has a query (“?”) or a section (“#”).',
      '/me/': 'Where it leads is filled in for each visitor.',
      '/old-page/': 'It leads to /never-was/, which is not a page or post of this import.',
      '^/news/(.*)': 'It matches a pattern, not one address.'
    });
    // A pattern is no address, so the record names none for it.
    expect(redirectionRows(offers, new Set()).map((r) => r.from)).not.toContain('^/news/(.*)');
  });

  it('never sends visitors to a page only the project has', async () => {
    const state = starter();
    const made = applyOperations(state, [{ type: 'page.create', title: 'Tickets', route: '/tickets/' } as never]).state;
    const { offers } = await imported(await siteOf([{ url: '/old-tickets/', to: '/tickets/' }]), made);
    expect(offers[0].preview.reason).toBe('It leads to /tickets/, which is not a page or post of this import.');
  });

  it('keeps the old addresses of a site installed in a folder, for wherever the website is published', async () => {
    const folder = (text: string) => text.replaceAll('https://quay.example', 'https://quay.example/arts');
    const sql = folder(
      dumpOfSite(readWxr(exportOf(...ITEMS), 'export.xml'), {
        structure: '/event/%postname%/',
        redirections: [{ url: '/arts/line-up/', to: '/arts/programme/' }]
      })
    );
    const site = await readDumpSite(async function* () {
      yield Buffer.from(sql);
    });
    // At the host's root, the folder is part of each old address.
    const root = await imported(site);
    expect(root.offers[0].preview).toMatchObject({ from: '/arts/line-up/', title: 'Programme' });
    const rule = root.after.site.redirects!.find((r) => r.oldUrl === 'https://quay.example/arts/line-up/');
    expect(rule).toMatchObject({ from: '/arts/line-up/' });
    // Published in that folder, the website adds it itself.
    const state = starter();
    state.site.baseUrl = 'https://quay.example/arts/';
    const inside = await imported(site, state);
    expect(inside.offers[0]).toMatchObject({ op: { from: '/line-up/' }, preview: { to: '/programme/' } });
    // And outside it, the address is none of the website's.
    state.site.baseUrl = 'https://quay.example/elsewhere/';
    const outside = await imported(site, state);
    expect(outside.offers[0].preview.reason).toContain('outside /elsewhere/');
  });

  it('leaves a rule not confirmed in the inventory, for the scorecard to add its redirect later (#5795)', async () => {
    // The second rule of an address never answers it, so it is no other claim to it.
    const { after } = await imported(await siteOf([...ISSUE, { url: '/Line-Up', to: '/book/' }]), undefined, []);
    const parity = migrationParity(after)!;
    expect(parity.rows.filter((r) => r.kind === 'redirection').map((r) => [r.from, r.outcome])).toEqual([
      ['/line-up/', 'unmapped'],
      ['/reserve/', 'unmapped'],
      ['/pots-and-poems/', 'unmapped']
    ]);
    const { ops, held } = migrationRedirects(after, parity);
    expect([...ops.keys()]).toEqual(['/line-up/', '/reserve/', '/pots-and-poems/']);
    expect([...held]).toEqual([]);
    expect(lands(applyOperations(after, [ops.get('/line-up/')!]).state, '/line-up/').to).toBe('/programme/');
  });

  it('knows the rules an import before kept, and offers the rest on their own', async () => {
    const site = await siteOf(ISSUE);
    const first = await imported(site, undefined, ['1']);
    const again = await imported(await siteOf(ISSUE), first.after);
    expect(again.offers.map((o) => [o.preview.from, !!o.preview.kept, !!o.op])).toEqual([
      ['/line-up/', true, false],
      ['/reserve/', false, true],
      ['/pots-and-poems/', false, true]
    ]);
    expect(lands(again.after, '/pots-and-poems/')).toMatchObject({ hops: 1 });
  });

  it('keeps the rules with the site a review keeps', async () => {
    const site = await siteOf(ISSUE);
    expect(site.redirections).toHaveLength(3);
    const file = join(SCRATCH, 'kept');
    const again = await keptSite({ file, ...(await keepSite(site, file)) });
    expect(again.redirections).toEqual(site.redirections);
    expect((await sourceOf(again)).redirections).toEqual(site.redirections);
  });

  it('follows a long chain past many patterns, before or after them', () => {
    const LONG = 1000;
    const rows = Array.from({ length: LONG }, (_, i) => ({
      id: String(i + 1),
      url: i % 2 ? `/r${i}/` : `^/p${i}/`,
      regex: !(i % 2),
      position: i,
      actionType: 'url',
      actionCode: '301',
      actionData: i + 2 < LONG ? `/r${i + 2}/` : '/book/',
      matchType: 'url'
    }));
    expect(sourceRedirections(rows, ['https://quay.example'])[1].end).toBe('/book/');
    const after = rows.map((r) => ({ ...r, position: r.regex ? r.position + LONG : r.position }));
    expect(sourceRedirections(after, ['https://quay.example'])[0].end).toBe('/book/');
  });

  it('never takes another collection’s archive for what the old site had, and says which sample page is in the way', async () => {
    const state = starter();
    const site = await siteOf([
      { url: '/old-index/', to: '/works/' },
      { url: '/nested-index/', to: '/blog/works/' },
      { url: '/news/', to: '/blog/' },
      { url: '/sample/', to: '/book/' }
    ]);
    const home = state.pages[state.site.homePageId];
    state.pages.pg_sample = { ...home, id: 'pg_sample', title: 'Sample', route: '/sample/' };
    const [posts] = Object.values((await imported(site)).after.collections);
    state.collections.works = { ...posts, settings: { ...posts.settings, id: 'works', name: 'Works', route: '/works/' }, entries: {} };
    state.collections.nested = {
      ...posts,
      settings: { ...posts.settings, id: 'nested', name: 'Nested', route: '/blog/works/' },
      entries: {}
    };
    const plan = planPostImport(state, await sourceOf(site), '2026-12-14');
    const said = (leaving?: string[]) => {
      let offers: RedirectionOffer[] = [];
      checkPlan(state, selectPlan(plan, 'skip'), {
        after: (after) => {
          offers = redirectionOffers(state, after, plan, oldAddressesOf(plan), leaving);
        }
      });
      return reasons(offers);
    };
    expect(said()).toEqual({
      '/old-index/': 'It leads to /works/, which is not a page or post of this import.',
      '/nested-index/': 'It leads to /blog/works/, which is not a page or post of this import.',
      // The blog's own index, with the post the import brought.
      '/news/': undefined,
      '/sample/': 'The page “Sample” has this address.'
    });
    expect(said(['pg_sample'])['/sample/']).toBe('The sample page “Sample” has this address until it is removed.');
  });

  it('takes no rule of a plugin turned off, or a table read in part, and says so', async () => {
    const off = await siteOf(ISSUE, { options: [['active_plugins', 'a:1:{i:0;s:19:"akismet/akismet.php";}']] });
    expect(off).toMatchObject({ redirectionsUnread: 'off' });
    expect(off.redirections).toBeUndefined();
    expect((await sourceOf(off)).skipped.join(' ')).toContain('turned off on the old site');
    const on = await siteOf(ISSUE, { options: [['active_plugins', 'a:1:{i:0;s:27:"redirection/redirection.php";}']] });
    expect(on.redirections).toHaveLength(3);
    const whole = dumpOfSite(readWxr(exportOf(...ITEMS), 'export.xml'), { redirections: ISSUE });
    // Its last row cut short: the rule missed could be the one that answers first.
    const cut = whole.replace(/(INSERT INTO `?wp_redirection_items`?[^;]*),\s*\([^;]*;/, "$1, (9, '/cut/');");
    expect(cut).not.toBe(whole);
    const damaged = await readDumpSite(async function* () {
      yield Buffer.from(cut);
    });
    expect(damaged).toMatchObject({ redirectionsUnread: 'damaged' });
    expect(damaged.redirections).toBeUndefined();
    const many = await siteOf(Array.from({ length: MAX_REDIRECTIONS + 1 }, (_, i) => ({ url: `/r${i}/`, to: '/book/' })));
    expect(many).toMatchObject({ redirectionsUnread: 'many' });
    expect(many.redirections).toBeUndefined();
  });
});

describe('the order the plugin asks its rules in', () => {
  const row = (id: number, over: Partial<RedirectionRow>): RedirectionRow => ({
    id: String(id),
    url: `/r${id}/`,
    regex: false,
    position: id,
    actionType: 'url',
    actionCode: '301',
    actionData: '/book/',
    matchType: 'url',
    ...over
  });
  const read = (...rows: RedirectionRow[]) =>
    Object.fromEntries(sourceRedirections(rows, ['https://quay.example']).map((r) => [r.id, r.reason ?? r.end]));

  it('takes the first rule of an address alone, by its place and then its number', () => {
    expect(read(row(1, { url: '/x/', position: 5, actionData: '/one/' }), row(2, { url: '/X', position: 2, actionData: '/two/' }))).toEqual(
      { 1: 'Another rule for this address comes before it.', 2: '/two/' }
    );
    expect(read(row(3, { url: '/x/', matchType: 'login' }), row(4, { url: '/x/' }))).toMatchObject({
      4: 'Another rule for this address comes before it.'
    });
  });

  it('leaves out a rule a pattern may answer before, at its address or where it leads', () => {
    const pattern = row(1, { url: '^/old/.*', regex: true });
    expect(read(pattern, row(2, { url: '/old/menu/' }))[2]).toContain('may answer this address');
    expect(read(pattern, row(2, { actionData: '/old/menu/' }))[2]).toContain('may answer');
    expect(read(pattern, row(2, { url: '/new/' }))[2]).toBe('/book/');
    // One further down answers only what no rule did.
    expect(read({ ...pattern, position: 9 }, row(2, { url: '/old/menu/' }))[2]).toBe('/book/');
    // Groups number their rules apart: of two in one place, the one made first answers.
    expect(read({ ...pattern, id: '7', position: 3 }, row(3, { url: '/old/menu/' }))[3]).toBe('/book/');
    expect(read({ ...pattern, id: '1', position: 3 }, row(3, { url: '/old/menu/' }))[3]).toContain('may answer this address');
  });

  it.each([
    ['^/old/.*', '/old/x/', true],
    ['^/old/.*', '/new/', false],
    ['/blog', '/my/blog/', true],
    ['^/blog$', '/blog/', true],
    ['^/news?/', '/new/', true],
    ['^/a|b', '/zzz/', true],
    ['^\\/shop\\/', '/shop/x/', true],
    ['^/(en|fr)/', '/de/', true],
    ['^/caf%C3%A9/', '/café/', true],
    ['^/caf%C3%A9/', '/care/', false],
    ['^/j\u00f3.*', '/jo\u0327\u0301/', true],
    ['^/offers/100%-off/', '/old/', false],
    ['^/offers/100%-off/', '/offers/100%-off/', true],
    ['^/cafe.*', '/cafe\u0301/', true],
    ['^/old%3F/', '/ol/', true],
    ['^/%E9/', '/zzz/', true],
    [`^/${'a'.repeat(2000)}`, '/zzz/', true]
  ])('whether %s may match %s', (pattern, path, may) => {
    expect(mayMatch(pattern, path)).toBe(may);
  });
});
