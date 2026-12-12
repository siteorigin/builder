/**
 * The site a WordPress review's first read keeps (#3699): each choice after converts it again rather than reading the
 * export, so converting what was kept gives exactly what converting the export does, for every choice, and what is kept
 * holds nothing the conversion doesn't read.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { keepSite, keptSite } from '../../src/main/posts-import/kept-site';
import { keptItem, keptSiteHeader, wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { postMeta } from '../../src/main/posts-import/wordpress-meta';
import { folderLookup } from '../../src/main/posts-import/pictures';
import type { WordPressItem, WordPressSite } from '../../src/main/posts-import/wordpress-site';
import type { KnownPosts } from '../../src/main/posts-import/source';
import type { PostReadProgress } from '../../src/shared/api';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'posts-import-kept-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const entry = (type: string, id: number, title: string, slug: string, body: string, extra = '', status = 'publish') =>
  `<item><wp:post_id>${id}</wp:post_id><wp:post_type>${type}</wp:post_type><title><![CDATA[${title}]]></title><wp:post_name>${slug}</wp:post_name><link>https://riverside.example/${slug}/</link><wp:status>${status}</wp:status><wp:post_date>2020-01-02 00:00:00</wp:post_date><dc:creator>baker</dc:creator><content:encoded><![CDATA[${body}]]></content:encoded>${extra}</item>`;
const attachment = (id: number, parent: number, order: number, file: string, alt: string, caption: string) =>
  `<item><wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:status>inherit</wp:status><wp:post_parent>${parent}</wp:post_parent><wp:menu_order>${order}</wp:menu_order><title>${file}</title><wp:attachment_url>https://riverside.example/wp-content/uploads/${file}</wp:attachment_url><excerpt:encoded><![CDATA[${caption}]]></excerpt:encoded>${meta('_wp_attachment_image_alt', alt)}${meta('_wp_attached_file', file)}</item>`;
const elementor = JSON.stringify([
  {
    id: 'a1',
    elType: 'section',
    settings: {},
    isInner: false,
    elements: [
      {
        id: 'a2',
        elType: 'column',
        settings: { _column_size: 100 },
        isInner: false,
        elements: [{ id: 'a3', elType: 'widget', widgetType: 'heading', settings: { title: 'Fresh daily' }, elements: [] }]
      }
    ]
  }
]);
const panels = JSON.stringify({
  widgets: [
    { text: '<p>Our ovens.</p>', panels_info: { class: 'SiteOrigin_Widget_Editor_Widget', grid: 0, cell: 0, id: 0, widget_index: 0 } }
  ],
  grids: [{ cells: 1 }],
  grid_cells: [{ grid: 0, weight: 1 }]
});
const SECRET = 'sk_live_do_not_keep';

/**
 * The bakery's export with what a real site holds beside its posts: a portfolio, posts in the trash and kept private,
 * a type with nothing to bring, revisions, menu items, form entries and orders, pages laid out with Elementor and Page
 * Builder, SEO settings, footnotes, featured pictures and attached galleries, custom fields with and without their ACF
 * field (#3879), and meta no reader looks at.
 */
function richExport(): string {
  const dir = mkdtempSync(join(scratch, 'wp-'));
  cpSync(join(__dirname, 'fixtures', 'posts-import', 'wordpress'), dir, { recursive: true });
  for (const f of ['uploads/2019/03/snow.jpg', 'uploads/2019/03/loaf.jpg', 'uploads/2019/04/tart.png', 'uploads/2020/01/oven.jpg']) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), `picture ${f}`);
  }
  const items = [
    entry(
      'portfolio',
      40,
      'Wedding cake',
      'wedding-cake',
      '<p>Tiers. [gallery]</p><p>See <a href="https://riverside.example/birthday-cake/">the other</a>.</p>',
      `<category domain="portfolio_category" nicename="cakes"><![CDATA[Cakes]]></category>${meta('_thumbnail_id', '70')}${meta('_yoast_wpseo_title', '%%title%% %%sep%% %%sitename%%')}${meta('_yoast_wpseo_metadesc', 'Our cakes.')}${meta('_yoast_wpseo_opengraph-image-id', '71')}${meta('_api_key', SECRET)}${meta('stripe_api_key', SECRET)}${meta('oven', 'Deck oven')}${meta('_oven', 'field_60a1')}`
    ),
    entry(
      'portfolio',
      39,
      'Cake list',
      'cake-list',
      '<p>See <a href="https://riverside.example/?p=99">the old one</a>.</p>',
      `<category domain="category" nicename="workshops"><![CDATA[Workshops]]></category><category domain="category" nicename="news"><![CDATA[News]]></category>${meta('_yoast_wpseo_title', '%%primary_category%% cakes | %%title%%')}${meta('_yoast_wpseo_primary_category', '2')}${meta('_seopress_titles_title', '%%post_category%% at %%sitename%%')}${meta('_seopress_robots_primary_cat', '2')}`
    ),
    entry(
      'portfolio',
      41,
      'Birthday cake',
      'birthday-cake',
      '<p>Candles.<sup data-fn="f1" class="fn"><a href="#f1" id="f1-link">1</a></sup></p>',
      `${meta('footnotes', JSON.stringify([{ id: 'f1', content: 'Eighteen.' }]))}${meta('rank_math_robots', 'a:1:{i:0;s:7:"noindex";}')}${meta('rank_math_title', '%title% %sep% %sitename%')}${meta('serves', '12')}`
    ),
    entry('portfolio', 42, 'Old cake', 'old-cake', '<p>Gone.</p>', '', 'trash'),
    entry('event', 43, 'Bake-off', 'bake-off', '<p>Never.</p>', '', 'trash'),
    entry('post', 44, 'Staff notes', 'staff-notes', '<p>Rota.</p>', '<wp:post_password>hunter2</wp:post_password>', 'private'),
    entry('post', 45, 'Binned', 'binned', `<p>${SECRET} binned</p>`, '', 'trash'),
    entry(
      'page',
      46,
      'Ovens',
      'ovens',
      '<p>Plain copy.</p>',
      `${meta('_elementor_edit_mode', 'builder')}${meta('_elementor_data', elementor)}${meta('_seopress_titles_title', '%%post_title%%')}`
    ),
    entry('page', 47, 'Visit', 'visit', '<p>Plain copy.</p>', meta('panels_data', panels)),
    `<item><wp:post_id>59</wp:post_id><wp:post_type>page</wp:post_type><title>Welcome</title><wp:post_name>home</wp:post_name><link>https://riverside.example/</link><wp:status>publish</wp:status><content:encoded><![CDATA[<p>Hello.</p>]]></content:encoded></item>`,
    ...Array.from({ length: 55 }, (_, i) => entry('news', 100 + i, `Notice ${i}`, `notice-${i}`, `<p>Notice ${i}.</p>`)),
    entry('page', 48, 'Old page', 'old-page', `<p>${SECRET} page</p>`, '', 'trash'),
    entry('revision', 49, 'Wedding cake', 'wedding-cake-revision', `<p>${SECRET} revision</p>`, '', 'inherit'),
    entry('nav_menu_item', 50, 'Menu', 'menu', '', meta('_menu_item_url', 'https://riverside.example/')),
    entry('feedback', 51, 'Contact form entry', 'feedback', `<p>${SECRET} feedback</p>`, meta('_feedback_email', 'jo@example.com')),
    entry('shop_order', 52, 'Order', 'order', '', meta('_billing_email', 'jo@example.com')),
    entry('acf-field', 53, 'Oven', 'field_60a1', `a:2:{s:4:"type";s:4:"text";s:13:"default_value";s:${SECRET.length}:"${SECRET}";}`),
    attachment(70, 40, 2, '2020/01/oven.jpg', 'An oven', 'The <em>big</em> oven'),
    attachment(71, 40, 1, '2019/03/loaf.jpg', 'A loaf', '').replace('</item>', '<wp:post_mime_type>image/jpeg</wp:post_mime_type></item>'),
    attachment(73, 40, 3, '2019/04/tart.png', 'A tart', 'Tart').replace(
      '</item>',
      '<wp:post_mime_type>application/octet-stream</wp:post_mime_type></item>'
    ),
    attachment(72, 0, 0, 'brochure.pdf', '', '')
  ];
  const file = join(dir, 'export.xml');
  // The site's address with a name and password, and a token, in it: neither is kept.
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace(
      '<wp:base_blog_url>https://riverside.example</wp:base_blog_url>',
      '<wp:base_blog_url>https://baker:hunter3@riverside.example?token=t0ken</wp:base_blog_url>'
    )
  );
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace(
      '</channel>',
      `<wp:term><wp:term_id>9</wp:term_id><wp:term_taxonomy>nav_menu</wp:term_taxonomy><wp:term_slug>main</wp:term_slug><wp:term_name>Primary navigation</wp:term_name></wp:term>${items.join('')}</channel>`
    )
  );
  return file;
}

/** What the export's site converts to, read fresh, and from what a review kept of it, for one choice. */
async function both(
  file: string,
  kept: { file: string; bytes: number; sha256: string },
  withPages: boolean,
  postTypes: readonly string[] | undefined,
  known?: KnownPosts
) {
  const emitted = { fresh: [] as unknown[], kept: [] as unknown[] };
  const fresh = await readWordPress(file, pages, (p) => emitted.fresh.push(...p), known, withPages, postTypes);
  const again = await readWordPress(file, pages, (p) => emitted.kept.push(...p), known, withPages, postTypes, undefined, { from: kept });
  return { fresh: { ...fresh, emitted: emitted.fresh }, again: { ...again, emitted: emitted.kept } };
}

describe('the site a review keeps (#3699)', { timeout: 60_000 }, () => {
  it('converts to exactly what the export does, for every choice of post types, pages and posts already here', async () => {
    const file = richExport();
    const keep = join(mkdtempSync(join(scratch, 'read-')), 'site.bin');
    const first = await readWordPress(file, pages, undefined, undefined, true, undefined, undefined, { keep });
    expect(first.kept).toMatchObject({ bytes: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const kept = { file: keep, ...first.kept! };
    // Kept, the export is never read again: a choice made after it changed on disk still converts what was read.
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replaceAll('Wedding cake', 'Changed cake'));
    const changed = await readWordPress(file, pages, undefined, undefined, true, ['portfolio'], undefined, { from: kept });
    expect(changed.posts.map((p) => p.title)).toEqual(['Wedding cake', 'Cake list', 'Birthday cake']);
    writeFileSync(file, original);

    // Posts the project already has, among them one the import left out before (#3652).
    const known: KnownPosts = {
      ids: { 'https://riverside.example': { '41': 'entry-birthday', '99': 'entry-gone' } },
      paths: {},
      mount: '',
      here: { posts: { 'https://riverside.example': ['41', '99'] }, files: {} }
    };
    let checked = 0;
    for (const withPages of [true, false])
      for (const postTypes of [undefined, [], ['post'], ['portfolio'], ['news'], ['post', 'portfolio', 'event', 'news']])
        for (const k of [undefined, known]) {
          const { fresh, again } = await both(file, kept, withPages, postTypes, k);
          expect(again).toEqual(fresh);
          checked++;
        }
    expect(checked).toBe(24);
    // The choices did change what was converted, so the comparison is of something.
    const { fresh: posts } = await both(file, kept, true, ['post']);
    const { fresh: portfolio } = await both(file, kept, true, ['portfolio'], known);
    expect([posts.posts.length, portfolio.posts.length, portfolio.pages!.length]).toEqual([4, 3, 4]);
    // A link to a post the export leaves out goes to its entry; the old front page is known; galleries and SEO read.
    const json = JSON.stringify(portfolio);
    expect(json).toContain('entry-gone');
    expect(portfolio.pages!.some((p) => p.frontPage)).toBe(true);
    expect(json).toContain('News cakes | Cake list');
    // Posts were handed on in batches as they were read, kept or not.
    const { fresh: news, again: newsKept } = await both(file, kept, false, ['news']);
    expect([news.emitted.length, newsKept.emitted.length]).toEqual([50, 50]);
    expect(portfolio.skipped.join(' ')).toMatch(/Contact form entry/);
    // The posts' custom fields (#3879) come from the site kept as from the export: each post's own, typed by its ACF field.
    const { again: fields } = await both(file, kept, false, ['portfolio']);
    expect(fields.posts.map((p) => p.customFields)).toEqual([
      { oven: { value: 'Deck oven', acf: 'text', label: 'Oven' } },
      undefined,
      { serves: { value: '12' } }
    ]);
  });

  it('keeps every meta key the conversion reads, and none it doesn’t', async () => {
    const file = richExport();
    const site = readWxr(readFileSync(file, 'utf8'), 'export.xml');
    const asked = new Set<string>();
    class Asked extends Map<string, string> {
      override get(key: string) {
        asked.add(key);
        return super.get(key);
      }
    }
    for (const item of site.items) item.meta = new Asked(item.meta);
    for (const withPages of [true, false]) {
      const copy: WordPressSite = { ...site, items: [...site.items] };
      await wordpressSource(copy, {
        label: 'export.xml',
        pictures: folderLookup(dirname(file), dirname(file)),
        pages,
        withPages,
        postTypes: ['post', 'portfolio'],
        readFrom: 'export'
      });
    }
    // Each one read is kept of a post that can be imported, of whatever plugin; the alternative text of an attachment.
    // A custom field's ACF reference (#3879) is asked of each key that could be a field, and kept only beside a field
    // read (below): with no field beside it, none is kept.
    const refs = new Set(['_oven', '_serves']);
    for (const ref of refs) expect(asked.has(ref), ref).toBe(true);
    const every = postMeta([...asked].map((k) => [k, refs.has(k) ? 'field_60a1' : 'value'] as const));
    const post = (type: string, status = 'publish'): WordPressItem => ({
      ...site.items.find((i) => i.type === 'post')!,
      type,
      status,
      meta: every
    });
    expect(asked.size).toBeGreaterThan(20);
    for (const type of ['post', 'page', 'portfolio'])
      expect(new Set(keptItem(post(type)).meta.keys())).toEqual(new Set([...asked].filter((k) => !refs.has(k))));
    expect([...keptItem(post('attachment')).meta.keys()]).toEqual(['_wp_attachment_image_alt']);
    // Meta no reader asks for is left out, and a credential's, which could be a field but is never offered.
    expect(
      keptItem({
        ...post('post'),
        meta: postMeta([
          ['_api_key', SECRET],
          ['api_key', SECRET],
          ['stripeWebhookSecret', SECRET],
          ['_edit_lock', '1']
        ])
      }).meta.size
    ).toBe(0);
    // A post's custom field and its ACF field's reference are kept as read (#3879), never of a page; a repeater's count
    // and rows, which no field is read of, are left out.
    const acfFields = new Map([
      ['field_60a1', { type: 'text', label: 'Oven', nested: false }],
      ['field_60a2', { type: 'repeater', label: 'Team', nested: false }]
    ]);
    const custom = postMeta([
      ['venue', 'Hall'],
      ['team', '1'],
      ['team_0_name', 'Jo'],
      ['_venue', 'field_60a1'],
      ['_team', 'field_60a2']
    ]);
    expect([...keptItem({ ...post('post'), meta: custom }, acfFields).meta.keys()]).toEqual(['venue', '_venue']);
    expect(keptItem({ ...post('page'), meta: custom }, acfFields).meta.size).toBe(0);
    // An ACF field keeps what it says of the fields, its type alone of its settings, nothing else of its item.
    const acf: WordPressItem = {
      ...post('acf-field'),
      id: '53',
      slug: 'field_60a1',
      parent: '12',
      title: 'Oven',
      content: `a:2:{s:4:"type";s:4:"text";s:13:"default_value";s:${SECRET.length}:"${SECRET}";}`,
      excerpt: SECRET
    };
    expect(keptItem(acf)).toMatchObject({
      id: '53',
      slug: 'field_60a1',
      parent: '12',
      title: 'Oven',
      content: 'a:1:{s:4:"type";s:4:"text";}',
      excerpt: ''
    });
    expect(keptItem(acf).meta.size).toBe(0);
  });

  it('leaves out what the conversion only counts or names, and every field no reader looks at', async () => {
    const file = richExport();
    const keep = join(mkdtempSync(join(scratch, 'read-')), 'site.bin');
    const first = await readWordPress(file, pages, undefined, undefined, true, undefined, undefined, { keep });
    const bytes = readFileSync(keep);
    // Neither the secret in unused meta and in the text of revisions, trashed and form items, nor the post's password,
    // nor the form's and order's addresses.
    for (const leftOut of [SECRET, 'hunter2', 'hunter3', 't0ken', 'jo@example.com'])
      expect(bytes.includes(Buffer.from(leftOut)), leftOut).toBe(false);
    const site = await keptSite({ file: keep, ...first.kept! });
    const titled = (type: string) => site.items.filter((i) => i.type === type).map((i) => [i.title, i.content, i.meta.size]);
    // Named by its title, as the review names it, and nothing else.
    expect(titled('feedback')).toEqual([['Contact form entry', '', 0]]);
    expect(titled('revision')).toEqual([['', '', 0]]);
    expect(titled('shop_order')).toEqual([['Order', '', 0]]);
    // The private post is kept to be imported as a draft, its password only as having one.
    expect(site.items.find((i) => i.id === '44')).toMatchObject({ title: 'Staff notes', password: true });
    expect(site.items.find((i) => i.title === 'Binned')).toMatchObject({ content: '', status: 'trash' });
    // Categories, and the menus a menu item is filed under (#3706), whose items keep what their links are made of.
    expect([...new Set(site.terms.map((t) => t.taxonomy))]).toEqual(['category', 'nav_menu']);
    expect(site.terms.find((t) => t.taxonomy === 'nav_menu')).toEqual({
      id: '9',
      taxonomy: 'nav_menu',
      slug: 'main',
      name: 'Primary navigation'
    });
    expect(site.items.find((i) => i.type === 'nav_menu_item')).toMatchObject({ id: '50', title: 'Menu', content: '' });
    expect([...site.items.find((i) => i.type === 'nav_menu_item')!.meta]).toEqual([['_menu_item_url', 'https://riverside.example/']]);
    expect([site.home, site.siteKey]).toEqual(['https://riverside.example/', 'https://riverside.example']);
    // An address that is not a web one is kept as it is: read again, it has the same origin.
    expect(
      keptSiteHeader({ home: 'blob:https://riverside.example/id', name: '', language: '', items: [], terms: [], authors: [] }).home
    ).toBe('blob:https://riverside.example/id');
    // A site key the source gave, even an empty one, is the one kept.
    expect(
      keptSiteHeader({ home: 'https://riverside.example/blog', siteKey: '', name: '', language: '', items: [], terms: [], authors: [] })
        .siteKey
    ).toBe('');
  });

  it('is read back only as written: one changed, grown or cut short is refused', async () => {
    const file = richExport();
    const dir = mkdtempSync(join(scratch, 'read-'));
    const keep = join(dir, 'site.bin');
    const { kept } = await readWordPress(file, pages, undefined, undefined, true, undefined, undefined, { keep });
    const site = { file: keep, ...kept! };
    const refused = { message: 'What the review read changed on this computer. Choose Import… again.' };
    const bytes = readFileSync(keep);
    const flipped = Buffer.from(bytes);
    flipped[flipped.length - 3] ^= 1;
    writeFileSync(keep, flipped);
    await expect(keptSite(site)).rejects.toMatchObject(refused);
    writeFileSync(keep, bytes.subarray(0, bytes.length - 1));
    await expect(keptSite({ ...site, bytes: bytes.length - 1 })).rejects.toMatchObject(refused);
    writeFileSync(keep, bytes);
    appendFileSync(keep, 'x');
    await expect(keptSite(site)).rejects.toMatchObject(refused);
    rmSync(keep);
    await expect(keptSite(site)).rejects.toMatchObject(refused);
    // And a file already there is never written over.
    writeFileSync(keep, 'mine');
    await expect(readWordPress(file, pages, undefined, undefined, true, undefined, undefined, { keep })).rejects.toThrow(
      /could not keep what was read/
    );
    expect(readFileSync(keep, 'utf8')).toBe('mine');
  });

  it('round-trips a site larger than a block, an item larger than one, and many small ones, in order', async () => {
    const big = 'x'.repeat(3 * 1024 * 1024);
    const item = (i: number, content = `<p>${i}</p>`): WordPressItem => ({
      id: String(i),
      type: 'post',
      status: 'publish',
      password: false,
      date: '2020-01-02 00:00:00',
      dateGmt: '',
      modified: '',
      modifiedGmt: '',
      slug: `p${i}`,
      parent: '',
      menuOrder: 0,
      title: `P${i}`,
      content,
      excerpt: '',
      author: '',
      link: '',
      terms: [],
      meta: postMeta([['_thumbnail_id', String(i)]])
    });
    const site: WordPressSite = {
      home: 'https://riverside.example',
      siteKey: '',
      name: 'Bakery',
      language: 'en',
      terms: [],
      authors: [],
      items: [item(0, big), ...Array.from({ length: 5000 }, (_, i) => item(i + 1))]
    };
    const keep = join(mkdtempSync(join(scratch, 'read-')), 'site.bin');
    // Each step of writing and reading it back is said, so a slow disk is never taken for a reader that stopped (#3691).
    const writing: PostReadProgress[] = [];
    const reading: PostReadProgress[] = [];
    const kept = await keepSite(site, keep, (p) => writing.push(p));
    const back = await keptSite({ file: keep, ...kept }, (p) => reading.push(p));
    expect([writing[0], writing.at(-1), writing.length]).toEqual([
      { phase: 'keep', done: 0, total: 5001 },
      { phase: 'keep', done: 5001, total: 5001 },
      5002
    ]);
    expect(reading.at(-1)).toEqual({ phase: 'file', done: kept.bytes, total: kept.bytes });
    expect(reading.length).toBeGreaterThan(2);
    expect(reading.every((p, i) => p.phase === 'file' && (i === 0 || p.done > reading[i - 1].done))).toBe(true);
    expect(back.items).toHaveLength(5001);
    expect(back.items[0].content).toBe(big);
    expect(back.items.map((i) => i.id)).toEqual(site.items.map((i) => i.id));
    expect(back.items[4321].meta.get('_thumbnail_id')).toBe('4321');
    expect([back.home, back.siteKey]).toEqual(['https://riverside.example/', '']);
  });
});
