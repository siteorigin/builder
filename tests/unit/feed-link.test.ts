/**
 * A link to the site's RSS feed (#3139): `/rss.xml`, chosen in the link picker or typed in a link field or text, is
 * kept as a `feed` link, which goes to the feed's address on this site (so Preview opens the feed it builds) while the
 * site has a feed, and shows its words alone while it has none.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { linkFromTarget, linkToTarget } from '@shared/richtext';
import { linkShown } from '@shared/archives';
import { hasSiteFeed, siteFeedGap } from '@generator/rss';
import { generateProject, resolveLink } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { siteLinks } from '@generator/checks';
import { articleLinks } from '../../src/renderer/src/lib/article-links';
import { describeLink } from '@shared/find-content';
import { run, seoSite } from './fixtures/seo-site';

const FEED = { type: 'feed', target: '/rss.xml' } as const;
const headerOf = (s: ProjectState) => Object.values(s.site.shell.header.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
const noUrl = (s: ProjectState) => run(s, { type: 'site.update', baseUrl: '' });
const noPost = (s: ProjectState) => run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: true });

describe('a link to the site’s RSS feed', () => {
  it('is what /rss.xml means, written as text, as a web address or as a feed link', () => {
    const { state } = seoSite();
    for (const v of [
      '/rss.xml',
      '/RSS.xml',
      { type: 'url', target: '/rss.xml' },
      FEED,
      { type: 'feed', target: '/RSS.xml', anchor: 'x', query: '?a' }
    ])
      expect(normalizeLink(v, state, 'Link'), JSON.stringify(v)).toEqual(FEED);
    expect(normalizeLink({ ...FEED, newTab: true }, state, 'Link')).toEqual({ ...FEED, newTab: true });
    expect(normalizeLink({ type: 'url', target: '/rss.xml', newTab: true }, state, 'Link')).toEqual({ ...FEED, newTab: true });
    // Only the site's feed: anything else is refused, as an address nothing is at always was.
    expect(() => normalizeLink({ type: 'feed', target: '/rss/posts.xml' }, state, 'Link')).toThrow('a feed link goes to "/rss.xml"');
    expect(() => normalizeLink('/rss.xml#top', state, 'Link')).toThrow();
    // Accepted even while the site has no feed: it is the Public URL, not the link, that is missing.
    expect(normalizeLink('/rss.xml', noUrl(state), 'Link')).toEqual(FEED);
  });

  it('is read and written back in text, and in a post’s writer', () => {
    const { state } = seoSite();
    expect(linkFromTarget('/rss.xml', state.pages)).toEqual(FEED);
    expect(linkFromTarget('/rss.xml', state.pages, true)).toEqual({ ...FEED, newTab: true });
    expect(linkToTarget(FEED, state.pages)).toBe('/rss.xml');
    expect(normalizeRichText('Follow [the feed](/rss.xml).', state, 'Text')).toEqual([
      { type: 'p', spans: [{ text: 'Follow ' }, { text: 'the feed', link: FEED }, { text: '.' }] }
    ]);
    const read = articleLinks(state);
    expect(read.link('/rss.xml', false, [])).toEqual(FEED);
    expect(read.link(`so-link:${JSON.stringify(FEED)}`, false, [])).toEqual(FEED);
    expect(describeLink(state, FEED)).toBe('RSS feed (/rss.xml)');
  });

  it('goes to /rss.xml while the site has a feed, and nowhere without a Public URL or a published post', () => {
    const { state } = seoSite();
    expect(siteFeedGap(state)).toBeNull();
    expect(hasSiteFeed(state)).toBe(true);
    expect(resolveLink(FEED, { state })).toEqual({ href: '/rss.xml' });
    expect(resolveLink({ ...FEED, newTab: true }, { state })).toEqual({ href: '/rss.xml', newTab: true });
    expect(linkShown(state, () => !siteFeedGap(state))(FEED)).toBe(true);
    // A stored target other than the feed's (a hand edit) goes nowhere.
    expect(resolveLink({ type: 'feed', target: '/other.xml' }, { state })).toBeNull();
    for (const [s, gap] of [
      [noUrl(state), 'public-url'],
      [noPost(state), 'entries']
    ] as const) {
      expect(siteFeedGap(s)).toBe(gap);
      expect(resolveLink(FEED, { state: s })).toBeNull();
      expect(resolveLink(FEED, { state: publishedState(s) })).toBeNull();
      expect(hasSiteFeed(s)).toBe(false);
      expect(linkShown(s, () => !siteFeedGap(s))(FEED)).toBe(false);
    }
  });

  it('is a link in the exported header to the feed the site builds, and words alone while there is none', () => {
    const { state } = seoSite();
    const header = headerOf(state);
    const linked = applyOperations(state, [
      {
        type: 'instance.setProp',
        owner: { kind: 'shell', id: 'header' },
        nodeId: header.id,
        prop: 'links',
        value: [{ id: 'i_feed', label: 'Subscribe', link: '/rss.xml' }]
      }
    ]).state;
    expect((headerOf(linked).props.links as Array<{ link: unknown }>)[0].link).toEqual(FEED);
    const out = generateProject(publishedState(linked));
    expect(out.has('static/rss.xml')).toBe(true);
    // At its address on this site, as a page's link is: the header puts the site's base path before it.
    expect(out.get('src/routes/+layout.svelte')).toContain('{"id":"i_feed","label":"Subscribe","link":{"href":"/rss.xml"}');
    expect(siteLinks(linked).some((l) => l.link.type === 'feed' && l.label === 'Subscribe')).toBe(true);
    // Without a feed the header shows the words alone, and nothing checks a link that is not one.
    const off = noUrl(linked);
    const none = generateProject(publishedState(off));
    expect(none.has('static/rss.xml')).toBe(false);
    expect(none.get('src/routes/+layout.svelte')).toContain('{"id":"i_feed","label":"Subscribe","link":null');
    expect(none.get('src/routes/+layout.svelte')).not.toContain('/rss.xml');
    expect(siteLinks(off).some((l) => l.link.type === 'feed')).toBe(false);
  });
});

describe('Collection settings', () => {
  it('say the feed is not made while the site has no Public URL, for a collection listed in it', async () => {
    const { draftFeedNote, schemaDraftOf } = await import('@shared/content');
    const { state } = seoSite();
    const draft = schemaDraftOf(state.collections.posts);
    expect(draftFeedNote(draft, state.site)).toBeNull();
    expect(draftFeedNote(draft, noUrl(state).site)).toBe(
      'The site has no RSS feed at /rss.xml yet: set a Public URL in Site details, and it is made with each published entry listed.'
    );
    // Nothing to say of a collection the feed leaves out, or whose entries have no pages.
    expect(draftFeedNote({ ...draft, rss: false }, noUrl(state).site)).toBeNull();
    expect(draftFeedNote({ ...draft, detail: false }, noUrl(state).site)).toBeNull();
  });
});
