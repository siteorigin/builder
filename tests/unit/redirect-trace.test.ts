/**
 * Test an address (#4551): any address followed on the website, redirect by redirect, to where visitors land, as the
 * website's own rules (resolveRedirects) have it.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { liveRedirects, traceRedirect } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { createRedirectTracer } from '@engine/redirect-trace';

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

const hops = (s: ProjectState, input: string) => traceRedirect(s, input)?.hops.map((h) => [h.from, h.to, h.temporary]);

describe('traceRedirect', () => {
  it('follows a chain hop by hop, and lands where the website sends visitors in one redirect', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/c/', to: '/docs/#guide' },
      { type: 'redirect.add', from: '/b/', to: '/c/?v=2', temporary: true },
      { type: 'redirect.add', from: '/a/', to: '/b/' }
    );
    const t = traceRedirect(s, 'https://old.example.com/A?ref=mail#top')!;
    expect(t.path).toBe('/A/');
    expect(hops(s, '/a/')).toEqual([
      ['/a/', '/b/', false],
      ['/b/', '/c/?v=2', true],
      ['/c/', '/docs/#guide', false]
    ]);
    expect(t.end).toMatchObject({ kind: 'page', to: '/docs/', title: 'Docs', draft: false });
    // The query a redirect names replaces the visitor's; so does the section. One temporary makes the whole way temporary.
    expect(t.landing).toBe('/docs/?v=2#guide');
    expect(t.temporary).toBe(true);
    // The website agrees.
    const live = liveRedirects(publishedState(s)).find((r) => r.from === '/a/')!;
    expect(live.to + live.query + live.hash).toBe(t.landing);
    // A visitor's own query and section go along where no redirect names one.
    const plain = run(site(), { type: 'redirect.add', from: '/old/', pageId: 'pg_pricing01' });
    expect(traceRedirect(plain, '/old/?ref=mail#plans')).toMatchObject({
      hops: [{ from: '/old/', to: '/pricing/', title: 'Pricing', temporary: false }],
      landing: '/pricing/?ref=mail#plans',
      temporary: false
    });
  });

  it('says where a way ends nowhere: a loop, nothing there yet, or a draft', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/gone/', to: '/nowhere/' },
      { type: 'redirect.add', from: '/later/', to: '/soon/' },
      { type: 'redirect.add', from: '/x/', to: '/y/' }
    );
    // A loop made by hand (the operations refuse one): every address round it, and the way in.
    const looped: ProjectState = {
      ...s,
      site: {
        ...s.site,
        redirects: [...(s.site.redirects ?? []), { from: '/y/', custom: true, to: '/x/' }, { from: '/in/', custom: true, to: '/x/' }]
      }
    };
    expect(traceRedirect(looped, '/in/')).toMatchObject({
      end: { kind: 'loop', cycle: ['/x/', '/y/'] },
      hops: [{ from: '/in/' }, { from: '/x/' }, { from: '/y/' }]
    });
    expect(traceRedirect(looped, '/in/')!.landing).toBeUndefined();
    expect(traceRedirect(s, '/gone')).toMatchObject({ end: { kind: 'missing', to: '/nowhere/' } });
    expect(traceRedirect(s, '/later/')).toMatchObject({ end: { kind: 'page', title: 'Soon', draft: true } });
    expect(traceRedirect(s, '/later/')!.landing).toBeUndefined();
  });

  it('says what is at an address with no redirect, and takes another site’s address as the end', () => {
    const s = run(site(), { type: 'redirect.add', from: '/shop/', to: 'https://shop.example.com/cart' });
    expect(traceRedirect(s, '/shop/?a=1#b')).toMatchObject({
      end: { kind: 'external', to: 'https://shop.example.com/cart' },
      landing: 'https://shop.example.com/cart'
    });
    expect(traceRedirect(s, '/pricing')).toMatchObject({ hops: [], end: { kind: 'page', title: 'Pricing', draft: false } });
    expect(traceRedirect(s, '/soon/')).toMatchObject({ hops: [], end: { kind: 'page', draft: true } });
    expect(traceRedirect(s, '/nothing-here/')).toMatchObject({ hops: [], end: { kind: 'none' } });
    expect(traceRedirect(s, '   ')).toBeNull();
  });

  it('reads an address of the site’s own public URL within its sub-path', () => {
    const s = run(
      site(),
      { type: 'site.update', baseUrl: 'https://riverside.example.com/studio' },
      { type: 'redirect.add', from: '/old/', pageId: 'pg_docs00001' }
    );
    expect(traceRedirect(s, 'https://riverside.example.com/studio/old/')).toMatchObject({
      path: '/old/',
      end: { kind: 'page', title: 'Docs' }
    });
  });

  it('answers an old file’s address only as spelled, as the host’s rules and the server match it', () => {
    const s = run(site(), { type: 'redirect.add', from: '/Brochure.pdf', pageId: 'pg_docs00001' });
    expect(traceRedirect(s, '/Brochure.pdf')).toMatchObject({ end: { kind: 'page', title: 'Docs' } });
    expect(traceRedirect(s, '/brochure.pdf')).toMatchObject({ hops: [], end: { kind: 'none' } });
  });

  it('lands under the site’s sub-path, and says an address of its host outside it is not the website’s', () => {
    const s = run(
      site(),
      { type: 'site.update', baseUrl: 'https://riverside.example.com/studio' },
      { type: 'redirect.add', from: '/old/', pageId: 'pg_docs00001' }
    );
    expect(traceRedirect(s, '/old/?a=1')!.landing).toBe('/studio/docs/?a=1');
    expect(traceRedirect(s, 'https://riverside.example.com/old/')).toMatchObject({
      hops: [],
      end: { kind: 'outside', base: 'https://riverside.example.com/studio' }
    });
  });

  it('says the site’s feed is at its own address once the website has one', () => {
    const s = run(
      site(),
      { type: 'site.update', baseUrl: 'https://riverside.example.com' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }
    );
    expect(traceRedirect(s, '/rss.xml')).toMatchObject({ hops: [], end: { kind: 'feed', to: '/rss.xml' } });
    expect(traceRedirect(site(), '/rss.xml')).toMatchObject({ end: { kind: 'none' } });
  });

  it('says a collection’s archive page is at its own address, with no redirect', () => {
    const s = run(site(), { type: 'collection.create', collectionId: 'posts' });
    const blog = s.collections.posts.settings.route as string;
    expect(traceRedirect(s, blog)).toMatchObject({ hops: [], end: { kind: 'archive', to: blog } });
  });

  it('answers as the exported website does where an archive takes an address back once drafts are left out', () => {
    let s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }
    );
    s = structuredClone(s);
    const blog = s.collections.posts.settings.route as string;
    // The second keeps the archive page from its address, so the first is kept there; the website, worked out again
    // without the draft, gives the address back to the archive page.
    s.site.redirects = [
      { from: blog, to: 'https://example.com/', custom: true },
      { from: blog, pageId: 'pg_pricing01', custom: true }
    ];
    expect(traceRedirect(s, blog)).toMatchObject({ end: { kind: 'external' } });
    expect(createRedirectTracer(s)(blog)).toMatchObject({ hops: [], end: { kind: 'archive', to: blog } });
    // So it is where the redirect the first reading follows leads nowhere.
    const nowhere = structuredClone(s);
    nowhere.site.redirects![0] = { from: blog, to: '/missing/', custom: true };
    expect(traceRedirect(nowhere, blog)).toMatchObject({ end: { kind: 'missing' } });
    expect(createRedirectTracer(nowhere)(blog)).toMatchObject({ hops: [], end: { kind: 'archive', to: blog } });
    // A redirect leading nowhere with no archive to take its address still says why.
    const lost = run(
      site(),
      { type: 'redirect.add', from: '/gone/', to: '/nowhere/' },
      { type: 'page.update', pageId: 'pg_draft0001', draft: true }
    );
    expect(createRedirectTracer(lost)('/gone/')).toMatchObject({ end: { kind: 'missing', to: '/nowhere/' } });
    // Where the website agrees, the way as the author made it is kept, hop by hop.
    const chain = run(site(), { type: 'redirect.add', from: '/b/', to: '/docs/' }, { type: 'redirect.add', from: '/a/', to: '/b/' });
    expect(createRedirectTracer(chain)('/a/')!.hops).toHaveLength(2);
  });
});
