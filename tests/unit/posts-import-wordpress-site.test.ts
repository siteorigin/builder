/**
 * A WordPress site model (#3696): a WXR export is read into it, and one conversion turns it into the import's posts and
 * pages, so a site read from anywhere else (a database dump) comes in the same as its export.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { wordpressSiteKey, type WordPressItem, type WordPressSite } from '../../src/main/posts-import/wordpress-site';
import { postMeta } from '../../src/main/posts-import/wordpress-meta';
import { folderLookup } from '../../src/main/posts-import/pictures';

const FIXTURE = join(__dirname, 'fixtures', 'posts-import', 'wordpress');
const scratch = mkdtempSync(join(tmpdir(), 'posts-import-site-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The Riverside Bakery export with its uploads folder beside it, as posts-import.test.ts reads it. */
function wordpressFolder(): string {
  const dir = mkdtempSync(join(scratch, 'wp-'));
  cpSync(FIXTURE, dir, { recursive: true });
  for (const f of ['uploads/2019/03/snow.jpg', 'uploads/2019/03/loaf.jpg', 'uploads/2019/04/tart.png']) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), `picture ${f}`);
  }
  return dir;
}

const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

/** An item with nothing said of it but `fields`, as a database row with empty columns reads. */
const item = (fields: Partial<WordPressItem>): WordPressItem => ({
  id: '',
  type: '',
  status: '',
  password: false,
  date: '',
  dateGmt: '',
  modified: '',
  modifiedGmt: '',
  slug: '',
  parent: '',
  menuOrder: 0,
  title: '',
  content: '',
  excerpt: '',
  author: '',
  link: '',
  terms: [],
  meta: postMeta([]),
  ...fields
});

/** The site tests/unit/fixtures/posts-import/wordpress/export.xml holds, written out by hand: no XML anywhere. */
function riverside(): WordPressSite {
  const home = 'https://riverside.example';
  return {
    url: home,
    home,
    siteKey: wordpressSiteKey(home),
    name: 'Riverside Bakery',
    language: 'en-US',
    authors: [{ login: 'sam', id: '1', name: 'Sam Baker', slug: 'sam' }],
    terms: [{ id: '2', taxonomy: 'category', slug: 'news', name: 'News' }],
    items: [
      item({
        id: '7',
        type: 'attachment',
        status: 'inherit',
        title: 'Snow day',
        link: `${home}/snow/`,
        attachmentUrl: `${home}/wp-content/uploads/2019/03/snow.jpg`,
        menuOrder: Number('')
      }),
      item({
        id: '12',
        type: 'post',
        status: 'publish',
        title: 'Winter workshop &amp; tasting',
        link: `${home}/2019/03/winter-workshop/`,
        feedDate: 'Fri, 01 Mar 2019 10:00:00 +0000',
        author: 'sam',
        date: '2019-03-01 10:00:00',
        dateGmt: '2019-03-01 10:00:00',
        slug: 'winter-workshop',
        excerpt: 'A hands-on <em>bread</em> workshop.',
        content: [
          '<!-- wp:paragraph -->',
          `<p>Join us for a <strong>bread-making</strong> workshop. Read about our <a href="${home}/2019/04/spring-menu/">spring menu</a> too.</p>`,
          '<!-- /wp:paragraph -->',
          '',
          '<!-- wp:heading -->',
          '<h2>What to bring</h2>',
          '<!-- /wp:heading -->',
          '',
          '<!-- wp:list -->',
          '<ul><li>An apron</li><li>A <em>big</em> appetite</li></ul>',
          '<!-- /wp:list -->',
          '',
          '<!-- wp:quote -->',
          '<blockquote class="wp-block-quote"><p>The best loaf in town.</p></blockquote>',
          '<!-- /wp:quote -->',
          '',
          '<!-- wp:image {"id":8} -->',
          `<figure class="wp-block-image"><img src="${home}/wp-content/uploads/2019/03/loaf-300x200.jpg" alt="A fresh loaf" class="wp-image-8"/><figcaption>Fresh from the oven</figcaption></figure>`,
          '<!-- /wp:image -->',
          '',
          '<!-- wp:html -->',
          "<script>alert('tracking')</script>",
          '<iframe src="https://ads.example/banner"></iframe>',
          '<!-- /wp:html -->',
          '',
          '<!-- wp:embed {"url":"https://www.youtube.com/watch?v=abc123"} -->',
          '<figure class="wp-block-embed is-type-video"><div class="wp-block-embed__wrapper">',
          'https://www.youtube.com/watch?v=abc123',
          '</div></figure>',
          '<!-- /wp:embed -->'
        ].join('\n'),
        terms: [
          { taxonomy: 'category', slug: 'news', name: 'News' },
          { taxonomy: 'category', slug: 'workshops', name: 'Workshops' },
          { taxonomy: 'post_tag', slug: 'bread', name: 'Bread' }
        ],
        meta: postMeta([['_thumbnail_id', '7']])
      }),
      item({
        id: '13',
        type: 'post',
        status: 'publish',
        title: 'Spring menu',
        link: `${home}/2019/04/spring-menu/`,
        author: 'sam',
        date: '2019-04-02 09:30:00',
        slug: 'spring-menu',
        content: [
          'Our spring menu is here.',
          'It has <b>new</b> pastries.',
          '',
          `[caption id="attachment_9" align="aligncenter" width="300"]<img src="${home}/wp-content/uploads/2019/04/tart.png" alt="Rhubarb tart" /> Rhubarb tart[/caption]`,
          '',
          '[gallery ids="7,8"]',
          '',
          `<a href="javascript:alert(1)" onclick="steal()">Click here</a> for <a href="${home}/2019/03/winter-workshop/">the workshop</a>.`
        ].join('\n'),
        terms: [
          { taxonomy: 'category', slug: 'news', name: 'News' },
          { taxonomy: 'category', slug: 'uncategorized', name: 'Uncategorized' }
        ]
      }),
      item({
        id: '14',
        type: 'post',
        status: 'draft',
        title: 'Summer plans',
        link: `${home}/?p=14`,
        author: 'sam',
        date: '0000-00-00 00:00:00',
        dateGmt: '0000-00-00 00:00:00',
        content: `<p>Coming soon: <img src="${home}/wp-content/uploads/2019/05/missing.jpg" alt="Not here"></p>`
      }),
      item({ id: '2', type: 'page', status: 'publish', title: 'About us', link: `${home}/about/`, content: '<p>We bake.</p>' }),
      item({ id: '3', type: 'post', status: 'trash', title: 'Old post', link: `${home}/old/` })
    ]
  };
}

describe('the WordPress site model (#3696)', () => {
  it('reads an export into the model, item by item, with nothing of its XML', () => {
    const site = readWxr(readFileSync(join(FIXTURE, 'export.xml'), 'utf8'), 'export.xml');
    expect(site).toEqual(riverside());
  });

  it('converts a site built by hand to the same posts, pages, pictures, links and report as its export', async () => {
    for (const withPages of [false, true]) {
      const dir = wordpressFolder();
      const fromExport = await readWordPress(join(dir, 'export.xml'), pages, undefined, undefined, withPages);
      const fromModel = await wordpressSource(riverside(), {
        label: 'export.xml',
        pictures: folderLookup(dir, realpathSync(dir)),
        pages,
        withPages,
        readFrom: 'export'
      });
      expect(fromModel).toEqual(fromExport);
      // The export is read for what it holds, not as an empty source matching an empty one.
      expect(fromExport.posts.map((p) => p.title)).toEqual(['Winter workshop & tasting', 'Spring menu', 'Summer plans']);
      expect(fromExport.media.filter((m) => m.path).length).toBe(3);
      expect(fromExport.pages?.map((p) => p.title)).toEqual(withPages ? ['About us'] : undefined);
      expect(fromExport.posts[0]).toMatchObject({
        featured: expect.any(String),
        author: 'Sam Baker',
        categories: [{ label: 'News' }, { label: 'Workshops' }],
        tags: [{ label: 'Bread' }]
      });
      expect(fromExport.skipped).toContain('1 post (“Old post”) in the trash or never started.');
    }
  });

  it('says why a featured picture was left out in the words of what the site was read from (#5614)', async () => {
    const dir = wordpressFolder();
    const notes = async (readFrom: 'export' | 'dump' | 'backup') => {
      const site = riverside();
      const pictured = site.items.find((i) => i.id === '12')!;
      site.items = [{ ...pictured, meta: postMeta([['_thumbnail_id', '99']]) }];
      const source = await wordpressSource(site, { label: 'riverside', pictures: folderLookup(dir, realpathSync(dir)), pages, readFrom });
      return source.posts[0].notes.filter((n) => n.startsWith('Its featured picture'));
    };
    expect(await notes('export')).toEqual([
      'Its featured picture was left out: the export does not include it. Export All content to bring pictures’ details along.'
    ]);
    expect(await notes('dump')).toEqual(['Its featured picture was left out: the database does not hold it.']);
    expect(await notes('backup')).toEqual(['Its featured picture was left out: the backup’s database does not hold it.']);
  });

  it('leaves the site as it was to be converted again, unless it is to be consumed', async () => {
    const dir = wordpressFolder();
    const at = { label: 'export.xml', pictures: folderLookup(dir, realpathSync(dir)), pages, withPages: true, readFrom: 'export' as const };
    const site = riverside();
    const first = await wordpressSource(site, at);
    expect(first.posts).toHaveLength(3);
    expect(site).toEqual(riverside());
    // Another choice in the review, then the first again: each reads the whole site.
    const postsAlone = await wordpressSource(site, { ...at, withPages: false });
    expect([postsAlone.posts.length, postsAlone.pages]).toEqual([3, undefined]);
    expect(await wordpressSource(site, at)).toEqual(first);
    expect(await wordpressSource(site, { ...at, consume: true })).toEqual(first);
    expect(site.items).toEqual([]);
  });

  it('keeps the export’s tags and other terms, and a category only where the export lists one', () => {
    const cdata = (v: string) => `<![CDATA[${v}]]>`;
    const site = readWxr(
      `<?xml version="1.0"?><rss xmlns:wp="w"><channel><title>Shop</title><link>https://shop.example/blog/</link><wp:wxr_version>1.2</wp:wxr_version><wp:base_site_url>https://shop.example/wp</wp:base_site_url>` +
        `<wp:category><wp:term_id>3</wp:term_id><wp:category_nicename>${cdata('caf%c3%a9')}</wp:category_nicename><wp:cat_name>${cdata('Café')}</wp:cat_name></wp:category>` +
        `<wp:tag><wp:term_id>4</wp:term_id><wp:tag_slug>${cdata('bread')}</wp:tag_slug><wp:tag_name>${cdata('Bread')}</wp:tag_name></wp:tag>` +
        `<wp:term><wp:term_id>5</wp:term_id><wp:term_taxonomy>${cdata('nav_menu')}</wp:term_taxonomy><wp:term_slug>${cdata('main')}</wp:term_slug><wp:term_name>${cdata('Main')}</wp:term_name></wp:term>` +
        `<wp:term><wp:term_id>6</wp:term_id><wp:term_taxonomy>${cdata('category')}</wp:term_taxonomy><wp:term_slug>${cdata('stray')}</wp:term_slug><wp:term_name>${cdata('Stray')}</wp:term_name></wp:term>` +
        `<wp:term><wp:term_id>7</wp:term_id><wp:term_taxonomy>${cdata('post_tag')}</wp:term_taxonomy><wp:term_slug>${cdata('stray-tag')}</wp:term_slug><wp:term_name>${cdata('Stray tag')}</wp:term_name></wp:term>` +
        `</channel></rss>`,
      'shop.xml'
    );
    expect(site).toMatchObject({
      url: 'https://shop.example/wp',
      home: 'https://shop.example/blog/',
      siteKey: 'https://shop.example/blog',
      items: []
    });
    expect(site.terms).toEqual([
      { id: '3', taxonomy: 'category', slug: 'caf%c3%a9', name: 'Café' },
      { id: '4', taxonomy: 'post_tag', slug: 'bread', name: 'Bread' },
      { id: '5', taxonomy: 'nav_menu', slug: 'main', name: 'Main' }
    ]);
  });

  it('knows a site’s posts by its address with its installation’s path, and only an http(s) one', () => {
    expect([
      wordpressSiteKey('https://old.example/'),
      wordpressSiteKey('http://old.example/blog//'),
      wordpressSiteKey('ftp://old.example/'),
      wordpressSiteKey(''),
      wordpressSiteKey('not an address')
    ]).toEqual(['https://old.example', 'http://old.example/blog', undefined, undefined, undefined]);
  });

  it('knows a site whose reader gave no site key by its address', async () => {
    const dir = wordpressFolder();
    const at = { label: 'export.xml', pictures: folderLookup(dir, realpathSync(dir)), pages, readFrom: 'export' as const };
    const { siteKey: _, ...keyless } = { ...riverside(), home: 'https://riverside.example/blog/' };
    expect(await wordpressSource(keyless, at)).toMatchObject({ siteKey: 'https://riverside.example/blog' });
  });
});
