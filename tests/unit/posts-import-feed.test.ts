/**
 * A WordPress import keeps the old site's feed address working (#3660): `/feed/` under the old installation goes on to
 * the website's feed, `/rss.xml`, while the website has its feed. An address something else holds can't, and the review
 * says why; a Markdown folder, and an import that brings no post, keep none.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { publishedState } from '@engine/published-state';
import { generateHostRedirects } from '@generator/host-redirects';
import { resolveRedirects } from '@shared/redirects';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { readMarkdownFolder } from '../../src/main/posts-import/folder';
import { planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import type { ParsedSource } from '../../src/main/posts-import/source';

const FIXTURES = join(__dirname, 'fixtures', 'posts-import');
const scratch = mkdtempSync(join(tmpdir(), 'posts-import-feed-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function wordpressFolder(): string {
  const dir = mkdtempSync(join(scratch, 'wp-'));
  cpSync(join(FIXTURES, 'wordpress'), dir, { recursive: true });
  for (const f of ['uploads/2019/03/snow.jpg', 'uploads/2019/03/loaf.jpg', 'uploads/2019/04/tart.png']) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), `picture ${f}`);
  }
  return dir;
}
const wordpress = async (siteKey?: string) => {
  const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
  if (siteKey) source.siteKey = siteKey;
  return source;
};

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);
const feedRules = (s: ProjectState) => (s.site.redirects ?? []).filter((r) => r.to === '/rss.xml').map((r) => r.from);

/** Apply a plan as the commit does, each picture standing in as a library image of its own. */
let pictures = 0;
function commit(state: ProjectState, source: ParsedSource, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, source, '2026-11-24'), existing);
  expect(plan.problems).toEqual([]);
  const assets = plan.media.map((m) => ({
    id: `a_img${pictures}`,
    name: m.key,
    file: `static/assets/img${pictures}-1a2b3c4d.jpg`,
    mime: 'image/jpeg',
    bytes: 10,
    hash: `h${pictures++}`,
    kind: 'image' as const,
    createdAt: '2026-01-01T00:00:00.000Z'
  }));
  const ids = new Map(plan.media.map((m, i) => [m.key, assets[i].id]));
  const ops = planOperations(plan, ids, assets).map((op) => {
    const v = validateOperation(op);
    expect(v).toMatchObject({ ok: true });
    return (v as { op: EditOperation }).op;
  });
  return { plan, after: applyOperations(state, ops).state };
}

describe('the old WordPress feed address', () => {
  it('goes on to the website’s feed once it has one, and the review says so', async () => {
    const source = await wordpress();
    const plan = planPostImport(site(), source, '2026-11-24');
    expect(plan.feedRedirect).toEqual({ from: '/feed/' });
    const preview = postImportPreview('r1', plan);
    expect(preview.archiveRedirects.feed).toBe('/feed/');
    expect(preview.archiveRedirects.lost).toEqual([]);

    const { after } = commit(site(), source);
    expect(feedRules(after)).toEqual(['/feed/']);
    // No public URL yet: the website has no feed, so the old address waits for it, with no warning.
    expect(resolveRedirects(after, 'website').problems).toContainEqual({ kind: 'pending', from: '/feed/', to: '/rss.xml' });
    expect(validateState(after).filter((d) => d.code.startsWith('REDIRECT_'))).toEqual([]);
    expect(generateHostRedirects(publishedState(after)) ?? '').not.toContain('/feed/');
    // Given its public URL, the website has its feed (the import brings published posts), and the old address goes there.
    const live = run(after, { type: 'site.update', baseUrl: 'https://riverside.example' });
    expect(resolveRedirects(live, 'website').live.find((r) => r.from === '/feed/')?.to).toBe('/rss.xml');
    expect(generateHostRedirects(publishedState(live))).toContain('/feed/ /rss.xml 301!\n');

    // Imported again, the address is kept once.
    const again = commit(after, await wordpress(), 'update');
    expect(again.plan.feedRedirect).toBeUndefined();
    expect(feedRules(again.after)).toEqual(['/feed/']);
  });

  it('is read under the old installation and the folder the website is published in', async () => {
    // WordPress at /news, the website at the host's root: the old feed was at /news/feed/.
    expect(planPostImport(site(), await wordpress('https://riverside.example/news'), '2026-11-24').feedRedirect).toEqual({
      from: '/news/feed/'
    });
    // The website published in /news too: that is its own /feed/.
    const mounted = run(site(), { type: 'site.update', baseUrl: 'https://riverside.example/news' });
    expect(planPostImport(mounted, await wordpress('https://riverside.example/news'), '2026-11-24').feedRedirect).toEqual({
      from: '/feed/'
    });
    // The website published in another folder: the old feed is outside it.
    const elsewhere = run(site(), { type: 'site.update', baseUrl: 'https://riverside.example/shop' });
    const plan = planPostImport(elsewhere, await wordpress(), '2026-11-24');
    expect(plan.feedRedirect).toEqual({ from: '/feed/', lost: 'it is outside /shop/, where the website is published' });
    expect(postImportPreview('r2', plan).archiveRedirects.lost).toContainEqual({
      from: '/feed/',
      reason: 'it is outside /shop/, where the website is published'
    });
    expect(planOperations(plan, new Map()).some((op) => op.type === 'redirect.add' && op.to === '/rss.xml')).toBe(false);
  });

  it('can’t keep working where a page or another redirect is, and the import goes ahead without it', async () => {
    const withPage = run(site(), { type: 'page.create', pageId: 'pg_feed0001', title: 'Feed', route: '/feed/' });
    const paged = commit(withPage, await wordpress());
    expect(paged.plan.feedRedirect).toEqual({ from: '/feed/', lost: 'it is the address of the page “Feed”' });
    expect(feedRules(paged.after)).toEqual([]);

    const elsewhere = run(site(), { type: 'redirect.add', from: '/feed/', to: '/about/' });
    const sent = commit(elsewhere, await wordpress());
    expect(sent.plan.feedRedirect).toEqual({ from: '/feed/', lost: 'it already sends visitors somewhere else' });
    expect(sent.after.site.redirects?.find((r) => r.from === '/feed/')?.to).toBe('/about/');

    // One the author already sent to the feed, directly or through another old address, needs nothing.
    const kept = run(
      site(),
      { type: 'redirect.add', from: '/rss/', to: '/rss.xml' },
      { type: 'redirect.add', from: '/feed/', to: '/rss/' }
    );
    expect(commit(kept, await wordpress()).plan.feedRedirect).toBeUndefined();
  });

  it('can’t keep working in the archive folders of the collection the posts go to, and the import goes ahead without it', async () => {
    // WordPress at /blog/category, and the posts going to a Posts collection at /blog/, made by the import or there already.
    const made = commit(site(), await wordpress('https://riverside.example/blog/category'));
    expect(made.plan.feedRedirect).toEqual({
      from: '/blog/category/feed/',
      lost: "it is the address of the Posts collection's archive pages"
    });
    expect(feedRules(made.after)).toEqual([]);
    const there = commit(
      run(site(), { type: 'collection.create', collectionId: 'posts' }),
      await wordpress('https://riverside.example/blog/category')
    );
    expect(there.plan.feedRedirect?.lost).toBeDefined();
    expect(feedRules(there.after)).toEqual([]);
    // A collection at /feed/ with no archive pages holds only its entries' addresses: the old feed still goes to the feed.
    const plain = run(site(), {
      type: 'collection.create',
      collectionId: 'posts',
      route: '/feed/',
      pages: { detail: true, archive: false }
    });
    const free = commit(plain, await wordpress());
    expect(free.plan.feedRedirect).toEqual({ from: '/feed/' });
    expect(feedRules(free.after)).toEqual(['/feed/']);
  });

  it('gives way to a post already here that now has the address only when that post is updated', async () => {
    const { after } = commit(site(), await wordpress());
    const removed = run(after, { type: 'redirect.remove', from: '/feed/' });
    const later = async () => {
      const source = await wordpress();
      // The first post's permalink is the old feed's address now, and a post was written since.
      source.posts[0].oldPath = '/feed/';
      source.posts.push({
        key: 'wp:20',
        postId: '20',
        from: 'Autumn',
        title: 'Autumn',
        slug: 'autumn',
        date: '2019-09-01',
        draft: false,
        categories: [],
        tags: [],
        body: [{ type: 'p', spans: [{ text: 'Apples.' }] }],
        oldPath: '/2019/09/autumn/',
        notes: []
      });
      return source;
    };
    const skipped = commit(removed, await later());
    expect(skipped.plan.feedRedirect).toEqual({ from: '/feed/' });
    expect(feedRules(skipped.after)).toEqual(['/feed/']);
    const updated = commit(removed, await later(), 'update');
    expect(updated.plan.feedRedirect?.lost).toBe('it is the old address of a post or page already here, which updating it keeps');
    expect(feedRules(updated.after)).toEqual([]);
  });

  it('is kept only by an import that brings posts from a WordPress site', async () => {
    // A Markdown folder names no old site.
    const dir = mkdtempSync(join(scratch, 'md-'));
    cpSync(join(FIXTURES, 'markdown'), dir, { recursive: true });
    mkdirSync(join(dir, 'images'));
    writeFileSync(join(dir, 'images', 'oven.png'), 'png');
    writeFileSync(join(dir, 'winter-hours', 'snow.jpg'), 'jpg');
    expect(planPostImport(site(), await readMarkdownFolder(dir, {}), '2026-11-24').feedRedirect).toBeUndefined();
    // Every post already here and skipped: the import brings none, so no feed address with them.
    const { after } = commit(site(), await wordpress());
    const removed = run(after, { type: 'redirect.remove', from: '/feed/' });
    const skipped = commit(removed, await wordpress());
    expect(skipped.plan.posts).toEqual([]);
    expect(skipped.plan.feedRedirect).toBeUndefined();
    expect(feedRules(skipped.after)).toEqual([]);
  });
});
