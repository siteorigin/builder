/**
 * Full-article RSS (#2128): a collection's feed items can carry the whole article as HTML (`<content:encoded>`) with
 * full addresses, every item names its entry's groupings as categories and its featured image, and each collection in
 * the site's feed has a feed of its own that its pages name.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { GenerationCache } from '@generator/cache';
import { richTextMarkdown } from '@generator/markdown';
import { RSS_PATH, collectionFeedPath, generateCollectionRssFeed, generateRssFeed, isRssPath } from '@generator/rss';
import { absoluteHref, articleHtml } from '@generator/article-html';
import { validateState } from '@pipeline/validate';
import { heldAsMedia } from '../../src/main/project/versions';
import { copy, run, seoSite } from './fixtures/seo-site';
import { assertWellFormed } from './fixtures/xml';

const SITE = 'https://example.com/studio';
const SPRING = `${SITE}/blog/spring-pottery-classes/`;

const collection = (collectionId: string, fields: Record<string, unknown>): EditOperation =>
  ({ type: 'collection.update', collectionId, ...fields }) as EditOperation;
const update = (entryId: string, fields: Record<string, unknown>, collectionId = 'posts'): EditOperation =>
  ({ type: 'entry.update', collectionId, entryId, ...fields }) as EditOperation;

const unescape = (t: string) =>
  t
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Each item's XML, the feed checked well-formed first. */
function itemsOf(xml: string | null): string[] {
  expect(xml).not.toBeNull();
  expect(assertWellFormed(xml!)).toBe('rss');
  return [...xml!.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, body]) => body);
}

/** The article HTML an item carries, as a feed reader reads it out of the XML. */
const contentOf = (item: string) => {
  const m = /<content:encoded>([^<]*)<\/content:encoded>/.exec(item);
  return m ? unescape(m[1]) : undefined;
};

const BODY: RichText = [
  {
    type: 'p',
    spans: [
      { text: 'See ' },
      { text: 'our services', link: { type: 'page', target: 'pg_services' } },
      { text: ', ' },
      { text: 'the kiln', link: { type: 'anchor', target: 'kiln' } },
      { text: ' and ' },
      { text: 'a secret', link: { type: 'entry', target: 'en_draft' } },
      { text: '.' }
    ]
  },
  { type: 'blockquote', spans: [{ text: 'A sponsor', link: { type: 'url', target: 'https://shop.example/', rel: ['sponsored'] } }] },
  { type: 'h2', spans: [{ text: 'Code <b> & "quotes" ]]>' }] },
  { type: 'image', assetId: 'img_bowls', alt: 'Three bowls', caption: 'Fresh from the kiln' },
  { type: 'image', assetId: 'img_texture', alt: 'Clay', decorative: true },
  { type: 'ul', items: [[{ text: 'Wheel', strong: true }], [{ text: 'Glaze' }]] },
  { type: 'ol', depth: 1, items: [[{ text: 'Dip' }]] },
  { type: 'pre', lang: 'bash', spans: [{ text: 'kiln --fire\n  </pre>' }] },
  {
    type: 'table',
    head: true,
    rows: [
      [[{ text: 'Day' }], [{ text: 'Class' }]],
      [[{ text: 'Mon' }], [{ text: 'Throwing', em: true }]]
    ]
  },
  { type: 'hr' }
];

/** The seo site with a draft post, the post's text above, and its collection's items carrying the full article. */
function fullSite(): ProjectState {
  const { state } = seoSite();
  return run(
    state,
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft', title: 'Unannounced', draft: true } as EditOperation,
    update('en_spring', { body: BODY }),
    collection('posts', { rssContent: 'full' })
  );
}

describe('a link whose words are partly marked (#6438)', () => {
  const link = { type: 'url', target: 'https://book.example/' } as const;
  const body: RichText = [
    {
      type: 'p',
      spans: [
        { text: 'Arrange your ', link },
        { text: 'first', strong: true, link },
        { text: ' visit', link }
      ]
    }
  ];

  it('is one link in the article HTML and in the Markdown', () => {
    const state = fullSite();
    expect(articleHtml(state, body, SITE, SPRING)).toBe(
      '<p><a href="https://book.example/">Arrange your <strong>first</strong> visit</a></p>'
    );
    expect(richTextMarkdown({ state, route: '/blog/x/', listedPage: () => true, listedEntry: () => true, href: (p) => p }, body)).toBe(
      '[Arrange your **first** visit](https://book.example/)'
    );
  });
});

describe('what a feed item carries', () => {
  it('is the summary alone by default, the feed reading as it always has', () => {
    const { state } = seoSite();
    const xml = generateRssFeed(state)!;
    const [item] = itemsOf(xml);
    expect(item).not.toContain('content:encoded');
    expect(xml).toMatch(
      /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom" xmlns:dc="http:\/\/purl\.org\/dc\/elements\/1\.1\/">\n/
    );
  });

  it('is the whole article as HTML with full addresses when the collection asks for it, beside its summary', () => {
    const xml = generateRssFeed(fullSite())!;
    expect(xml).toContain('xmlns:content="http://purl.org/rss/1.0/modules/content/"');
    const [item] = itemsOf(xml);
    expect(item).toContain('<description>Spring wheel classes open for bookings');
    const html = contentOf(item)!;
    // Links go to full addresses under the site's base path; one within the page to that place on the entry's page;
    // one to a draft keeps its words alone.
    expect(html).toContain(`<p>See <a href="${SITE}/services/">our services</a>, <a href="${SPRING}#kiln">the kiln</a> and a secret.</p>`);
    // Every character the author wrote is text, "]]>" included.
    // A relationship the author declared stays with the link.
    expect(html).toContain('<blockquote><a href="https://shop.example/" rel="sponsored">A sponsor</a></blockquote>');
    expect(html).toContain('<h2>Code &lt;b&gt; &amp; "quotes" ]]&gt;</h2>');
    expect(html).toContain(
      `<figure><img src="${SITE}/assets/img_bowls-1a2b3c4d.png" alt="Three bowls" width="1200" height="630"><figcaption>Fresh from the kiln</figcaption></figure>`
    );
    expect(html).toContain(`<img src="${SITE}/assets/img_texture-1a2b3c4d.png" alt=""`);
    expect(html).toContain('<ul><li><strong>Wheel</strong></li><li>Glaze<ol><li>Dip</li></ol></li></ul>');
    expect(html).toContain('<pre><code class="language-bash">kiln --fire\n  &lt;/pre&gt;</code></pre>');
    expect(html).toContain(
      '<table><thead><tr><th>Day</th><th>Class</th></tr></thead><tbody><tr><td>Mon</td><td><em>Throwing</em></td></tr></tbody></table>'
    );
    expect(html).toContain('<hr>');
  });

  it('is the summary again when the collection goes back to it, the setting kept only while it says something', () => {
    const s = fullSite();
    expect(s.collections.posts.settings.rssContent).toBe('full');
    for (const rssContent of ['summary', null]) {
      const back = run(s, collection('posts', { rssContent }));
      expect(Object.hasOwn(back.collections.posts.settings, 'rssContent')).toBe(false);
      const [item] = itemsOf(generateRssFeed(back));
      expect(item).not.toContain('content:encoded');
      expect(item).toContain('<description>Spring wheel classes open for bookings');
    }
    const created = run(seoSite().state, { type: 'collection.create', collectionId: 'notes', rssContent: 'full' } as EditOperation);
    expect(created.collections.notes.settings.rssContent).toBe('full');
  });

  it('refuses a hand-edited setting that is neither', () => {
    const s = copy(fullSite());
    (s.collections.posts.settings as { rssContent: unknown }).rssContent = 'everything';
    expect(
      validateState(s)
        .map((p) => p.message ?? String(p))
        .join('\n')
    ).toMatch(/RSS feed items carry is not summary or full/);
  });

  it('leaves out text the entry’s page does not show', () => {
    const s = copy(fullSite());
    // A layout without the entry's text: nothing of it is published, in the feed either.
    const t = s.collections.posts.settings.template;
    t.rootIds = [];
    expect(contentOf(itemsOf(generateRssFeed(s))[0])).toBeUndefined();
  });

  it('leaves out text the layout places but hides at every size', () => {
    const s = copy(fullSite());
    expect(contentOf(itemsOf(generateRssFeed(s))[0])).toBeDefined();
    const t = s.collections.posts.settings.template;
    for (const id of t.rootIds) (t.nodes[id] as { styles?: unknown }).styles = { base: { hidden: true } };
    expect(contentOf(itemsOf(generateRssFeed(s))[0])).toBeUndefined();
  });

  it('leaves out text hidden at every size between its layers, and keeps text one size shows', () => {
    const s = copy(fullSite());
    const t = s.collections.posts.settings.template;
    const nodes = t.nodes as Record<string, { id: string; children?: string[]; slots?: Record<string, string[]>; styles?: unknown }>;
    const body = Object.values(nodes).find((n) => JSON.stringify(n).includes('"$entry":"body"'))!;
    const parent = Object.values(nodes).find(
      (n) => n.children?.includes(body.id) || Object.values(n.slots ?? {}).some((ids) => ids.includes(body.id))
    )!;
    expect(body && parent).toBeTruthy();
    // Its section hidden on tablets and desktops, the text itself on phones: no size shows it.
    parent.styles = { tablet: { hidden: true }, desktop: { hidden: true } };
    body.styles = { phone: { hidden: true } };
    expect(contentOf(itemsOf(generateRssFeed(s))[0])).toBeUndefined();
    // Shown on desktops, it is published.
    parent.styles = { tablet: { hidden: true } };
    expect(contentOf(itemsOf(generateRssFeed(s))[0])).toBeDefined();
  });

  it('keeps text whose only hidden layer is a repeat, which writes no element to hide', () => {
    const s = copy(fullSite());
    const t = s.collections.posts.settings.template;
    const nodes = t.nodes as Record<string, { id: string; kind: string; children?: string[]; styles?: unknown }>;
    const body = Object.values(nodes).find((n) => JSON.stringify(n).includes('"$entry":"body"'))!;
    const parent = Object.values(nodes).find((n) => n.children?.includes(body.id))!;
    // The body's parent read as a repeat: its stored styles never reach the page.
    parent.kind = 'repeat';
    parent.styles = { base: { hidden: true } };
    expect(contentOf(itemsOf(generateRssFeed(s))[0])).toBeDefined();
  });

  it('writes nothing for text with nothing in it, and keeps other addresses as they are', () => {
    expect(articleHtml(fullSite(), [], SITE, SPRING)).toBe('');
    expect(absoluteHref('#kiln', SITE, SPRING)).toBe(`${SPRING}#kiln`);
    expect(absoluteHref('mailto:a@example.com', SITE, SPRING)).toBe('mailto:a@example.com');
    expect(absoluteHref('https://other.example/x', SITE, SPRING)).toBe('https://other.example/x');
    expect(absoluteHref('/café/?q=a%20b#top', SITE, SPRING)).toBe(`${SITE}/caf%C3%A9/?q=a%20b#top`);
  });
});

describe('a feed item’s categories and picture', () => {
  it('names the labels of the entry’s categories, tags and the collection’s own groupings, each once', () => {
    const { state } = seoSite();
    const s = run(
      state,
      collection('posts', {
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' }, glaze: { label: 'Glazes & <slips>' } } },
          tags: { label: 'Tags', terms: { latest: { label: 'News' }, wheel: { label: 'Wheel' } } },
          levels: { label: 'Level', terms: { beginner: { label: 'Beginner' } } }
        }
      }),
      update('en_spring', { terms: { categories: ['glaze', 'news'], tags: ['latest', 'wheel'], levels: ['beginner'] } })
    );
    const [item] = itemsOf(generateRssFeed(s));
    expect([...item.matchAll(/<category>([^<]*)<\/category>/g)].map((m) => unescape(m[1]))).toEqual([
      'Glazes & <slips>',
      'News',
      'Wheel',
      'Beginner'
    ]);
  });

  it('gives the featured image as Media RSS content, and nothing for one the library no longer has', () => {
    const { state } = seoSite();
    const s = run(state, update('en_spring', { featuredImage: 'img_share' }));
    const xml = generateRssFeed(s)!;
    expect(xml).toContain('xmlns:media="http://search.yahoo.com/mrss/"');
    expect(itemsOf(xml)[0]).toContain(
      `<media:content url="${SITE}/assets/img_share-1a2b3c4d.png" medium="image" type="image/png" width="1200" height="630"/>`
    );
    const gone = copy(s);
    delete gone.assets.assets.img_share;
    expect(generateRssFeed(gone)).not.toContain('media:');
  });
});

describe('a collection’s own feed', () => {
  /** The seo site with a second collection in the feed, a changelog, and one release in it. */
  function twoFeeds(): ProjectState {
    const { state } = seoSite();
    return run(
      state,
      {
        type: 'collection.create',
        collectionId: 'changelog',
        name: 'Changelog',
        route: '/changelog/',
        description: 'What changed in the studio.'
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'changelog',
        entryId: 'en_v2',
        title: 'Version two',
        publishedAt: '2027-04-01',
        draft: false,
        excerpt: 'New kiln.'
      } as EditOperation
    );
  }

  it('lists only its own entries under a channel of its own, beside the site’s feed of them all', () => {
    const s = twoFeeds();
    expect(itemsOf(generateRssFeed(s))).toHaveLength(2);
    const own = generateCollectionRssFeed(s, 'changelog')!;
    const items = itemsOf(own);
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('<title>Version two</title>');
    expect(own).toContain('<title>Riverside Studio – Changelog</title>');
    expect(own).toContain(`<link>${SITE}/changelog/</link>`);
    expect(own).toContain('<description>What changed in the studio.</description>');
    expect(own).toContain(`<atom:link href="${SITE}/rss/changelog.xml" rel="self" type="application/rss+xml"/>`);
    expect(itemsOf(generateCollectionRssFeed(s, 'posts'))[0]).toContain('<title>Spring pottery classes</title>');
    // One without an index of its own links to the site's home.
    const noIndex = run(s, collection('changelog', { pages: { detail: true, archive: false } }));
    expect(generateCollectionRssFeed(noIndex, 'changelog')).toContain(`<link>${SITE}/</link>`);
    // A collection out of the site's feed has none.
    expect(generateCollectionRssFeed(run(s, collection('changelog', { rss: false })), 'changelog')).toBeNull();
  });

  it('is written beside the site’s feed and named in the head of each of its entries’ and archives’ pages', () => {
    const s = twoFeeds();
    const out = generateProject(publishedState(s));
    expect(out.has(RSS_PATH)).toBe(true);
    expect(out.get(collectionFeedPath('changelog'))).toBe(generateCollectionRssFeed(s, 'changelog'));
    expect(out.get(collectionFeedPath('posts'))).toBe(generateCollectionRssFeed(s, 'posts'));
    const link = (id: string, name: string) =>
      `<link rel="alternate" type="application/rss+xml" title={"Riverside Studio – ${name}"} href={"${SITE}/rss/${id}.xml"} />`;
    const pageOf = (marker: string) => [...out].find(([path, content]) => path.endsWith('+page.svelte') && content.includes(marker))?.[1];
    const release = pageOf('siteorigin/collections/changelog/entries/en_v2.json')!;
    expect(release).toContain(link('changelog', 'Changelog'));
    expect(release).not.toContain('rss/posts.xml');
    expect(pageOf('siteorigin/collections/changelog/collection.json')).toContain(link('changelog', 'Changelog'));
    expect(pageOf('siteorigin/collections/posts/entries/en_spring.json')).toContain(link('posts', 'Posts'));
    // So does each of its groupings' archives.
    const tagged = run(
      s,
      collection('changelog', { taxonomies: { categories: { label: 'Categories', terms: { kiln: { label: 'Kiln' } } } } }),
      update('en_v2', { terms: { categories: ['kiln'] } }, 'changelog')
    );
    const term = [...generateProject(publishedState(tagged))].find(
      ([path]) => path.includes('changelog/category/kiln/') && path.endsWith('+page.svelte')
    )?.[1];
    expect(term).toContain(link('changelog', 'Changelog'));
    // Without a public URL there are no feeds at all.
    const local = generateProject(publishedState(run(s, { type: 'site.update', baseUrl: '' } as EditOperation)));
    expect([...local.keys()].filter(isRssPath)).toEqual([]);
  });

  it('stays right in a cached run as its entries change', () => {
    const cache = new GenerationCache();
    let s = twoFeeds();
    generateProject(s, {}, cache);
    s = run(s, update('en_v2', { title: 'Version three' }, 'changelog'));
    const out = generateProject(s, {}, cache);
    expect(out).toEqual(generateProject(s));
    expect(out.get(collectionFeedPath('changelog'))).toContain('Version three');
    s = run(s, update('en_v2', { draft: true }, 'changelog'));
    const after = generateProject(s, {}, cache);
    expect(after).toEqual(generateProject(s));
    expect(after.has(collectionFeedPath('changelog'))).toBe(false);
  });

  it('is told by its path from a file of the author’s own beside it', () => {
    expect(isRssPath('static/rss/changelog.xml')).toBe(true);
    expect(isRssPath('static/rss.xml')).toBe(true);
    expect(isRssPath('static/rss/nested/changelog.xml')).toBe(false);
    // No collection ID has a dot in it: this is the author's file, which a saved version keeps.
    expect(isRssPath('static/rss/partner.feed.xml')).toBe(false);
    expect(heldAsMedia('static/rss/partner.feed.xml')).toBe(true);
  });
});
