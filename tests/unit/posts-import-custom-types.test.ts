/**
 * A WordPress export's custom post types (#2132): the reader offers each of the site's own types, reads those chosen as
 * posts (title, slug, text, featured picture, custom taxonomies, search settings, old address), and leaves WordPress's
 * internal types out.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { isCustomPostType, readWordPress } from '../../src/main/posts-import/wxr';
import { planPostImport } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-types-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function wxr(items: string[]): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  mkdirSync(join(dir, 'uploads/2021/05'), { recursive: true });
  writeFileSync(join(dir, 'uploads/2021/05/bridge.jpg'), 'picture');
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Studio</title><link>https://old.example</link><wp:base_blog_url>https://old.example</wp:base_blog_url><wp:wxr_version>1.2</wp:wxr_version>${items.map((i) => `<item>${i}</item>`).join('')}</channel></rss>`
  );
  return join(dir, 'export.xml');
}

const field = (k: string, v: string) => `<${k}><![CDATA[${v}]]></${k}>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const term = (domain: string, nicename: string, label: string) =>
  `<category domain="${domain}" nicename="${nicename}"><![CDATA[${label}]]></category>`;
const entry = (id: number, type: string, title: string, slug: string, link: string, extra = '', status = 'publish') =>
  `<wp:post_id>${id}</wp:post_id>${field('wp:post_type', type)}${field('title', title)}${field('wp:post_name', slug)}${field('link', link)}${field('wp:status', status)}${field('wp:post_date', '2021-05-04 10:00:00')}<content:encoded><![CDATA[<p>${title} text.</p>]]></content:encoded>${extra}`;

const EXPORT = [
  entry(1, 'post', 'Studio news', 'studio-news', 'https://old.example/2021/05/studio-news/', term('category', 'news', 'News')),
  entry(
    2,
    'jetpack-portfolio',
    'River bridge',
    'river-bridge',
    'https://old.example/portfolio/river-bridge/',
    term('jetpack-portfolio-type', 'bridges', 'Bridges') +
      term('jetpack-portfolio-tag', 'steel', 'Steel') +
      term('category', 'news', 'News') +
      term('post_format', 'post-format-gallery', 'Gallery') +
      meta('_thumbnail_id', '9') +
      meta('_yoast_wpseo_metadesc', 'A steel bridge over the river.')
  ),
  entry(
    3,
    'jetpack-portfolio',
    'Old tower',
    'old-tower',
    'https://old.example/portfolio/old-tower/',
    term('jetpack-portfolio-type', 'towers', 'News')
  ),
  entry(4, 'jetpack-portfolio', 'Binned', 'binned', 'https://old.example/portfolio/binned/', '', 'trash'),
  entry(5, 'tribe_events', 'Open day', 'open-day', 'https://old.example/event/open-day/'),
  `<wp:post_id>9</wp:post_id>${field('wp:post_type', 'attachment')}${field('title', 'Bridge')}${field('wp:attachment_url', 'https://old.example/wp-content/uploads/2021/05/bridge.jpg')}${field('wp:post_parent', '2')}${field('wp:status', 'inherit')}`,
  entry(6, 'wp_block', 'Call to action', 'cta', ''),
  entry(7, 'custom_css', 'theme', 'theme', ''),
  entry(8, 'acf-field-group', 'Fields', 'fields', ''),
  entry(10, 'nav_menu_item', '', '10', '')
];

describe('custom post types in a WordPress export (#2132)', () => {
  it('offers the site’s own post types, never WordPress’s, with how many of each there are to bring', async () => {
    const source = await readWordPress(wxr(EXPORT), {});
    expect(source.postTypes).toEqual([
      { type: 'post', count: 1, chosen: true },
      { type: 'jetpack-portfolio', count: 2, chosen: false },
      { type: 'tribe_events', count: 1, chosen: false }
    ]);
    // Posts by default, the rest named as not chosen.
    expect(source.posts.map((p) => p.title)).toEqual(['Studio news']);
    expect(source.skipped).toEqual([
      '2 “jetpack-portfolio” items (“River bridge” and “Old tower”): its type is not chosen for this import.',
      '1 “tribe_events” item (“Open day”): its type is not chosen for this import.',
      '1 reusable block (“Call to action”): only posts are imported.',
      '1 other item (“theme”): only posts are imported.',
      '1 other item (“Fields”): only posts are imported.',
      '1 menu item: it is in no menu the import can bring.'
    ]);
    expect(['portfolio', 'jetpack-portfolio', 'tribe_events', 'case_study'].every(isCustomPostType)).toBe(true);
    expect(
      [
        'post',
        'page',
        'attachment',
        'revision',
        'nav_menu_item',
        'wp_block',
        'custom_css',
        'customize_changeset',
        'wp_template',
        'acf-field',
        'elementor-hf',
        'Not A Key'
      ].some(isCustomPostType)
    ).toBe(false);
    // Posts are offered first, wherever the export has them.
    const late = await readWordPress(wxr([...EXPORT.slice(1), EXPORT[0]]), {});
    expect(late.postTypes?.map((t) => t.type)).toEqual(['post', 'jetpack-portfolio', 'tribe_events']);
    // Nothing chosen brings nothing, where the default would bring posts.
    expect((await readWordPress(wxr(EXPORT), {}, undefined, undefined, false, [])).posts).toEqual([]);
  });

  it('reads a chosen custom type as posts: title, slug, text, featured picture, its own taxonomies, search settings and old address', async () => {
    const source = await readWordPress(wxr(EXPORT), {}, undefined, undefined, false, ['jetpack-portfolio']);
    expect(source.postTypes?.filter((t) => t.chosen).map((t) => t.type)).toEqual(['jetpack-portfolio']);
    const [bridge, tower] = source.posts;
    expect(source.posts).toHaveLength(2);
    expect([bridge.key, bridge.postId, bridge.title, bridge.slug, bridge.date, bridge.draft, bridge.oldPath]).toEqual([
      'wp:2',
      '2',
      'River bridge',
      'river-bridge',
      '2021-05-04',
      false,
      '/portfolio/river-bridge/'
    ]);
    expect(bridge.body).toEqual([{ type: 'p', spans: [{ text: 'River bridge text.' }] }]);
    expect(bridge.featured).toBeDefined();
    expect(source.media.find((m) => m.key === bridge.featured)?.path).toMatch(/bridge\.jpg$/);
    // A tag-like taxonomy files it under tags, any other under categories, by name alone; post formats never.
    expect(bridge.categories).toEqual([{ label: 'News', slug: 'news' }, { label: 'Bridges' }]);
    expect(bridge.tags).toEqual([{ label: 'Steel' }]);
    expect(tower.categories).toEqual([{ label: 'News' }]);
    // One item filed under the same name twice is filed under it once.
    const twice = await readWordPress(
      wxr([
        entry(
          2,
          'portfolio',
          'Mill',
          'mill',
          'https://old.example/portfolio/mill/',
          term('portfolio_category', 'news', 'News') + term('portfolio_type', 'news-2', 'news') + term('category', 'news', 'News')
        )
      ]),
      {}
    );
    expect(twice.posts[0].categories).toEqual([{ label: 'News', slug: 'news' }]);
    expect(bridge.seo).toEqual({ description: 'A steel bridge over the river.' });
    expect(source.skipped).toContain('1 post (“Studio news”): posts are not chosen for this import.');
    expect(source.skipped).toContain('1 post (“Binned”) in the trash or never started.');

    // Several at once, posts among them, each by its own ID.
    const both = await readWordPress(wxr(EXPORT), {}, undefined, undefined, false, ['post', 'jetpack-portfolio', 'tribe_events']);
    expect(both.posts.map((p) => p.key)).toEqual(['wp:1', 'wp:2', 'wp:3', 'wp:5']);
  });

  it('chooses an export’s one custom type when it has no posts, and none of several', async () => {
    const one = await readWordPress(wxr(EXPORT.filter((i) => !/post_type><!\[CDATA\[(post|tribe_events)\]/.test(i))), {});
    expect(one.posts.map((p) => p.title)).toEqual(['River bridge', 'Old tower']);
    // An import into Posts, which brings the pages, keeps to posts.
    const intoPosts = await readWordPress(
      wxr(EXPORT.filter((i) => !/post_type><!\[CDATA\[(post|tribe_events)\]/.test(i))),
      {},
      undefined,
      undefined,
      true
    );
    expect(intoPosts.posts).toEqual([]);
    const several = await readWordPress(wxr(EXPORT.filter((i) => !/post_type><!\[CDATA\[post\]/.test(i))), {});
    expect(several.posts).toEqual([]);
    // Nothing chosen: the review says to choose.
    const plan = planPostImport(createStarterState('business', 'Studio', false), several, '2026-11-24');
    expect(plan.problems).toContain('Choose the post types to import from export.xml.');
    expect(postImportPreview('r', plan).postTypes).toEqual([
      { type: 'jetpack-portfolio', count: 2, chosen: false },
      { type: 'tribe_events', count: 1, chosen: false }
    ]);
  });

  it('keeps a custom item’s old address working, and builds no category archive from a custom taxonomy', async () => {
    const source = await readWordPress(wxr(EXPORT), {}, undefined, undefined, false, ['jetpack-portfolio']);
    const plan = planPostImport(createStarterState('business', 'Studio', false), source, '2026-11-24');
    expect(plan.problems).toEqual([]);
    const bridge = plan.posts.find((p) => p.title === 'River bridge')!;
    expect(bridge.redirectFrom).toBe('/portfolio/river-bridge/');
    // “News” from the category and from the portfolio type are one category; “Bridges” is a category of its own.
    expect(plan.newTerms.categories).toEqual(['News', 'Bridges']);
    // The one real WordPress category keeps its archive; the custom taxonomy's terms have none to keep.
    expect(plan.archiveRedirects.map((r) => r.from)).toEqual(['/category/news/']);
  });
});
