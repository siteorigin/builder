/** A WordPress item's meta is read as plain keys and values, wherever the item came from (#3690). */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWordPress, wxrPostMeta } from '../../src/main/posts-import/wxr';
import { footnotesOf, postMeta } from '../../src/main/posts-import/wordpress-meta';
import { wordpressSeo, wordpressSocialImages, type SeoItem } from '../../src/main/posts-import/wordpress-seo';
import { childElement, childElements, parseXml } from '../../src/main/posts-import/xml';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-meta-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SHARE = 'https://old.example/wp-content/uploads/share.jpg';
const OWN = 'https://old.example/2019/03/counting/';

/** The rows a database dump keeps for one post, `wp_postmeta`'s `meta_key` and `meta_value`, two keys among them kept twice. */
const ROWS: Array<[string, string]> = [
  ['_yoast_wpseo_title', '%%title%% for %%category%% %%sep%% %%sitename%%'],
  ['_yoast_wpseo_metadesc', 'Grazing &amp; counting: %%excerpt%%'],
  ['_yoast_wpseo_meta-robots-noindex', ' 2 '],
  ['_yoast_wpseo_opengraph-image', ` ${SHARE} `],
  ['footnotes', JSON.stringify([{ id: 'fn-1', content: 'The first note.' }])],
  ['_yoast_wpseo_title', 'A later copy WordPress never reads'],
  ['footnotes', '[]']
];

const cdata = (v: string) => `<![CDATA[${v}]]>`;

/** The same post as a WXR export holds it. */
function exportFile(): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  // A row the export wrote with no value comes first: its key reads as empty, never as the later row's value.
  const metas = `<wp:postmeta><wp:meta_key>panels_data</wp:meta_key></wp:postmeta>${ROWS.map(([k, v]) => `<wp:postmeta><wp:meta_key>${k}</wp:meta_key><wp:meta_value>${cdata(v)}</wp:meta_value></wp:postmeta>`).join('')}<wp:postmeta><wp:meta_key>panels_data</wp:meta_key><wp:meta_value>${cdata('a:0:{}')}</wp:meta_value></wp:postmeta>`;
  const body =
    '<!-- wp:paragraph --><p>Text<sup data-fn="fn-1" class="fn"><a href="#fn-1" id="fn-1-link">1</a></sup>.</p><!-- /wp:paragraph -->\n<!-- wp:footnotes /-->';
  const item = `<item><title>Counting</title><link>${OWN}</link><wp:post_id>7</wp:post_id><wp:post_name>counting</wp:post_name><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_date>2019-03-01 10:00:00</wp:post_date><category domain="category" nicename="fields">${cdata('Fields')}</category><excerpt:encoded>${cdata('Herds, tallied.')}</excerpt:encoded><content:encoded>${cdata(body)}</content:encoded>${metas}</item>`;
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Old Grazing</title><link>https://old.example</link><language>en-US</language><wp:wxr_version>1.2</wp:wxr_version>${item}</channel></rss>`
  );
  return join(dir, 'export.xml');
}

/** What the post's own fields say of it, however its source holds them. */
const about: SeoItem = {
  title: 'Counting',
  site: 'Old Grazing',
  excerpt: 'Herds, tallied.',
  protected: false,
  categories: [{ slug: 'fields', label: 'Fields' }],
  tags: [],
  categorySlugs: new Map(),
  listedSlugs: new Set(),
  date: '2019-03-01',
  modified: null,
  author: '',
  language: 'en-US'
};

describe('WordPress post meta as plain keys and values (#3690)', () => {
  it('gives the same search title, description, robots, sharing picture and footnotes as the matching WXR item', async () => {
    const meta = postMeta(ROWS);
    const fromRows = wordpressSeo(meta, about, OWN, 'https://old.example');
    expect(fromRows).toEqual({
      seo: { title: 'Counting for Fields - Old Grazing', description: 'Grazing & counting: Herds, tallied.', noindex: false },
      notes: []
    });
    expect(wordpressSocialImages(meta)).toEqual([{ id: '', url: SHARE }]);
    expect(footnotesOf(meta)).toEqual([{ id: 'fn-1', content: 'The first note.' }]);

    const file = exportFile();
    const source = await readWordPress(file, {});
    const [post] = source.posts;
    expect(post.seo).toEqual(fromRows.seo);
    expect(post.socialImages?.map((key) => source.media.find((m) => m.key === key)?.ref)).toEqual([SHARE]);
    expect(JSON.stringify(post.body)).toContain('The first note.');
    expect(post.notes).toEqual(['Its footnote is under a Footnotes heading, and its number no longer links to it.']);

    // The export's item, read as meta, is the same meta.
    const channel = childElement(parseXml(readFileSync(file, 'utf8')), 'channel')!;
    expect([...wxrPostMeta(childElements(channel, 'item')[0])]).toEqual([['panels_data', ''], ...meta]);
  });

  it('reads a key kept twice as its first value, even an empty one, and a missing key as absent', () => {
    const meta = postMeta([
      ['_elementor_data', ''],
      ['_elementor_data', '[{"elType":"container"}]'],
      ['_thumbnail_id', '12']
    ]);
    expect(meta.get('_elementor_data')).toBe('');
    expect(meta.get('_thumbnail_id')).toBe('12');
    expect(meta.get('panels_data')).toBeUndefined();
    expect(footnotesOf(postMeta([['footnotes', '[{"id":']]))).toEqual([]);
    expect(wordpressSeo(postMeta([]), about, '', undefined)).toEqual({ notes: [] });
  });
});
