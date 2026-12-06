/**
 * An old address that leads to the site's feed (#3660): a WordPress site's `/feed/` sent to `/rss.xml`, which the
 * website does while it has its feed (a public URL and a published post), and waits for without a warning until then.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, generateRedirectModule, nodeRedirectLocation, redirectFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { generateHostRedirects, generateVercelConfig, HOST_REDIRECTS_FILE, HTACCESS_FILE } from '@generator/host-redirects';
import { siteFeedGap } from '@generator/rss';
import { redirectSourceProblem, redirectTargetProblem, resolveRedirects } from '@shared/redirects';
import { RSS_HREF, RSS_PATH } from '@shared/rss-files';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The change was not refused.');
};
const codes = (s: ProjectState) =>
  validateState(s)
    .filter((d) => d.code.startsWith('REDIRECT_'))
    .map((d) => d.code);

/** A blog with one draft post, its old feed address kept, and no public URL yet. */
function site() {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter workshop',
      publishedAt: '2026-01-12',
      body: ['Bring an apron.']
    },
    { type: 'redirect.add', from: '/feed/', to: '/rss.xml' }
  );
}
const withUrl = (s: ProjectState, baseUrl = 'https://example.com') => run(s, { type: 'site.update', baseUrl });
const publish = (s: ProjectState) => run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', draft: false });

describe('an old address leading to the site’s feed', () => {
  it('is an address a redirect can lead to, kept as /rss.xml however it is typed, but never an old address itself', () => {
    expect(redirectTargetProblem(RSS_HREF)).toBeNull();
    expect(redirectTargetProblem(`${RSS_HREF}?utm_source=feed`)).toBeNull();
    expect(redirectSourceProblem(RSS_HREF)).not.toBeNull();
    // Another file is still no place to send visitors to.
    expect(redirectTargetProblem('/about.html')).not.toBeNull();
    expect(site().site.redirects).toEqual([{ from: '/feed/', to: '/rss.xml', custom: true }]);
    const typed = run(
      site(),
      { type: 'redirect.add', from: '/blog/feed/', to: ' /RSS.xml ' },
      { type: 'redirect.update', from: '/feed/', to: '/rss.xml?from=feed' }
    );
    expect(typed.site.redirects!.map((r) => [r.from, r.to])).toEqual([
      ['/feed/', '/rss.xml?from=feed'],
      ['/blog/feed/', '/rss.xml']
    ]);
    expect(refusal(site(), { type: 'redirect.add', from: '/rss.xml', to: '/about/' })).toMatch(/rss\.xml/);
  });

  it('waits without a warning until the website has its feed, then sends visitors there, and waits again once it has not', () => {
    const waiting = (s: ProjectState) => resolveRedirects(s, 'website').problems;
    // No public URL, then no published post: the website has no feed, so the old address waits.
    for (const s of [site(), publish(site()), withUrl(site())]) {
      expect(siteFeedGap(s)).not.toBeNull();
      expect(resolveRedirects(s, 'website').live).toEqual([]);
      expect(waiting(s)).toEqual([{ kind: 'pending', from: '/feed/', to: '/rss.xml' }]);
      expect(codes(s)).toEqual([]);
      expect(generateHostRedirects(publishedState(s))).toBeNull();
      expect(generateProject(s).has(redirectFile('/feed/'))).toBe(false);
    }
    // A collection left out of the feed gives it no post.
    expect(waiting(run(withUrl(publish(site())), { type: 'collection.update', collectionId: 'posts', rss: false }))).toEqual([
      { kind: 'pending', from: '/feed/', to: '/rss.xml' }
    ]);
    const live = withUrl(publish(site()));
    expect(siteFeedGap(live)).toBeNull();
    expect(resolveRedirects(live, 'website').live.map((r) => [r.from, r.to, r.temporary])).toEqual([['/feed/', '/rss.xml', false]]);
    expect(waiting(live)).toEqual([]);
    expect(codes(live)).toEqual([]);
    // Taking the post back to a draft leaves the feed, and the redirect, out again; the redirect itself is kept.
    const again = run(live, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', draft: true });
    expect(waiting(again)).toEqual([{ kind: 'pending', from: '/feed/', to: '/rss.xml' }]);
    expect(again.site.redirects!.map((r) => [r.from, r.to])).toEqual([['/feed/', '/rss.xml']]);
  });

  it('writes every host’s rule and the old address’s page to the feed’s file, under the site’s sub-path', () => {
    const s = withUrl(publish(site()), 'https://example.com/studio');
    const files = generateProject(s);
    expect(files.has(RSS_PATH)).toBe(true);
    expect(files.get(HOST_REDIRECTS_FILE)).toContain('/studio/feed/ /studio/rss.xml 301!\n');
    expect(files.get(HOST_REDIRECTS_FILE)).toContain('/studio/feed /studio/rss.xml 301\n');
    expect(JSON.parse(generateVercelConfig(s)!).redirects).toEqual([
      { source: '/studio/feed/', destination: '/studio/rss.xml', statusCode: 301 },
      { source: '/studio/feed', destination: '/studio/rss.xml', statusCode: 301 }
    ]);
    expect(files.get(redirectFile('/feed/'))).toContain(`resolve("/rss.xml")`);
    expect(files.get(HTACCESS_FILE)).toContain('RedirectMatch 301 "^/studio/feed/?$" "/studio/rss.xml"');
    // A Node.js server answers it itself, with no slash added to the file's address.
    const node = { ...s, site: { ...s.site, deployTarget: 'node' as const } };
    expect(nodeRedirectLocation(node, '/rss.xml')).toBe('/studio/rss.xml');
    expect(generateRedirectModule(node, '/feed/', { to: '/rss.xml', query: '', hash: '', temporary: false })).toContain('/studio/rss.xml');
  });

  it('is followed through another old address that leads to /feed/', () => {
    const s = run(withUrl(publish(site())), { type: 'redirect.add', from: '/rss/', to: '/feed/' });
    const chained = resolveRedirects(s, 'website');
    expect(chained.live.map((r) => [r.from, r.to])).toEqual([
      ['/feed/', '/rss.xml'],
      ['/rss/', '/rss.xml']
    ]);
    // Before the website has its feed, both wait for it.
    expect(resolveRedirects(run(site(), { type: 'redirect.add', from: '/rss/', to: '/feed/' }), 'website').problems).toEqual([
      { kind: 'pending', from: '/feed/', to: '/rss.xml' },
      { kind: 'pending', from: '/rss/', to: '/rss.xml' }
    ]);
  });

  it('counts a published post a draft page’s address hides in the editor, as the website has it', () => {
    // A draft page at the published post's address (a hand-edited clash): the website leaves the draft out, so the
    // post, and the feed, are there.
    const base = withUrl(publish(site()));
    const home = base.pages[base.site.homePageId];
    const s: ProjectState = {
      ...base,
      pages: { ...base.pages, pg_clash01: { ...home, id: 'pg_clash01', title: 'Clash', route: '/blog/winter-workshop/', draft: true } },
      site: { ...base.site, pageOrder: [...base.site.pageOrder, 'pg_clash01'] }
    };
    expect(siteFeedGap(s)).toBeNull();
    expect(resolveRedirects(s, 'website').live.map((r) => r.from)).toEqual(['/feed/']);
  });
});
