/**
 * SiteOrigin Page Builder layouts in a WordPress export (#2154): `panels_data` meta, the block editor's layout block and
 * `[siteorigin_widget]` shortcodes read into a post's text, and into sections of the site's design on a page.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { validateState } from '@pipeline/validate';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { importedPageId, knownPosts, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { layoutBlockParts, layoutWidgets, pageBuilderParts, phpUnserialize, shortcodeParts } from '../../src/main/posts-import/siteorigin';
import type { ParsedSource } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-so-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A value as PHP's serialize() writes it: lengths in bytes. */
function ser(v: unknown): string {
  if (v === null || v === undefined) return 'N;';
  if (typeof v === 'boolean') return `b:${v ? 1 : 0};`;
  if (typeof v === 'number') return Number.isInteger(v) ? `i:${v};` : `d:${v};`;
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as Record<string, unknown>);
  return `a:${entries.length}:{${entries.map(([k, x]) => `${typeof k === 'number' ? `i:${k};` : ser(k)}${ser(x)}`).join('')}}`;
}

const at = (grid: number, cell: number, cls: string, i: number) => ({ panels_info: { class: cls, grid, cell, id: i, widget_index: i } });

/** A layout of widgets, each `[class, settings]`, all in one row and column. */
const layout = (...widgets: Array<[string, Record<string, unknown>]>) => ({
  widgets: widgets.map(([cls, w], i) => ({ ...w, ...at(0, 0, cls, i) })),
  grids: [{ cells: 1 }],
  grid_cells: [{ grid: 0, weight: 1 }]
});

/** A WordPress export of `items`, in a folder of its own, with `files` beside it in its uploads folder. */
function wxr(items: string[], files: string[] = []): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  for (const f of files) {
    mkdirSync(dirname(join(dir, 'uploads', f)), { recursive: true });
    writeFileSync(join(dir, 'uploads', f), `picture ${f}`);
  }
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>https://old.example</link><wp:wxr_version>1.2</wp:wxr_version>${items.map((i) => `<item>${i}</item>`).join('')}</channel></rss>`
  );
  return join(dir, 'export.xml');
}
const entry = (type: string, id: number, title: string, slug: string, body: string, extra = '') =>
  `<wp:post_id>${id}</wp:post_id><wp:post_type>${type}</wp:post_type><title><![CDATA[${title}]]></title><wp:post_name>${slug}</wp:post_name><link>https://old.example/${slug}/</link><wp:status>publish</wp:status><wp:post_date>2020-01-02 00:00:00</wp:post_date><content:encoded><![CDATA[${body}]]></content:encoded>${extra}`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const attachment = (id: number, file: string, alt: string) =>
  `<wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>https://old.example/wp-content/uploads/${file}</wp:attachment_url>${meta('_wp_attachment_image_alt', alt)}`;
const layoutBlock = (data: unknown) =>
  `<!-- wp:siteorigin-panels/layout-block ${JSON.stringify({ panelsData: data }).replace(/--/g, '\\u002d\\u002d')} /-->`;

const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);
const pagesOf = (s: ProjectState) => Object.fromEntries(Object.values(s.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
const read = (file: string, s: ProjectState) => readWordPress(file, pagesOf(s), undefined, knownPosts(s), true);
const text = (body: RichText) =>
  body.map((b) =>
    'spans' in b
      ? `${b.type}:${b.spans.map((x) => x.text).join('')}`
      : 'items' in b
        ? `${b.type}:${b.items.map((i) => i.map((x) => x.text).join('')).join(' | ')}`
        : 'assetId' in b
          ? `[${b.assetId}]`
          : '---'
  );

let pictures = 0;
function commit(state: ProjectState, source: ParsedSource, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, source, '2026-11-24'), existing);
  expect(plan.problems).toEqual([]);
  const assets = plan.media
    .filter((m) => m.path)
    .map((m) => ({
      id: `a_so${pictures}`,
      name: m.key,
      file: `static/assets/so${pictures}-1a2b3c4d.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
      hash: `so${pictures++}`,
      kind: 'image' as const,
      createdAt: '2026-01-01T00:00:00.000Z'
    }));
  const ids = new Map(plan.media.filter((m) => m.path).map((m, i) => [m.key, assets[i].id]));
  const ops = planOperations(plan, ids, assets).map((op) => {
    const v = validateOperation(op);
    expect(v).toMatchObject({ ok: true });
    return (v as { op: EditOperation }).op;
  });
  const { state: after } = applyOperations(state, ops);
  return { plan, after };
}
const pageAt = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)!;
/** A page's sections, top to bottom: each its component and props. */
const sections = (s: ProjectState, route: string) => {
  const p = pageAt(s, route);
  return p.rootIds
    .map((id) => p.nodes[id])
    .map((n) =>
      n.kind === 'instance'
        ? { id: n.id, componentId: s.components[n.definitionId].componentId, props: n.props }
        : { id: n.id, componentId: n.kind, props: {} }
    );
};

describe('reading Page Builder’s serialized layouts', () => {
  it('reads PHP’s serialized arrays, counting a string’s length in bytes', () => {
    const value = { title: 'Café ☕ 🍰', list: ['a', 'b'], n: 3, f: 1.5, yes: true, none: null };
    expect(phpUnserialize(ser(value))).toEqual(value);
    // Keys that aren't 0, 1, 2... stay an object's.
    expect(phpUnserialize('a:2:{i:3;s:1:"x";i:7;s:1:"y";}')).toEqual({ 3: 'x', 7: 'y' });
  });

  it('reads a string whose line breaks lost their carriage returns, as an export can', () => {
    const written = 'a:1:{s:4:"text";s:8:"one\r\ntwo";}'.replace(/\r\n/g, '\n');
    expect(phpUnserialize(written)).toEqual({ text: 'one\r\ntwo' });
    // Line endings mixed: one lost its `\r`, one never had it.
    expect(phpUnserialize('a:1:{s:4:"text";s:6:"a\r\nb\nc";}'.replace('\r\n', '\n'))).toEqual({ text: 'a\nb\nc' });
  });

  it('takes the end of a string whose line breaks all lost their carriage returns before a `";` in the value after it', () => {
    const written = ser(['\r\n'.repeat(13), '";i:1;s:1:"x']).replace(/\r\n/g, '\n');
    expect(phpUnserialize(written)).toEqual(['\r\n'.repeat(13), '";i:1;s:1:"x']);
    // Twelve land the declared length on that `";` exactly, so it reads whole either way: which it is can't be told,
    // and neither is taken.
    expect(phpUnserialize(ser(['\r\n'.repeat(12), '";i:1;s:1:"x']).replace(/\r\n/g, '\n'))).toBeUndefined();
    // Nor text that never had them, whose lengths read whole with them put back too.
    expect(phpUnserialize(`a:2:{i:0;s:36:"Keep${'\n'.repeat(16)}";i:1;s:16:"DROP";i:1;s:1:"X";}`)).toBeUndefined();
    // Text that never had them is read as written.
    expect(phpUnserialize(ser(['one\ntwo', 'x']))).toEqual(['one\ntwo', 'x']);
  });

  it('refuses scalars and objects written other than PHP writes them', () => {
    for (const bad of ['b:2;', 'd:oops;', 'O:1:"stdClass":0:{}']) expect(phpUnserialize(bad)).toBeUndefined();
    expect(phpUnserialize('O:8:"stdClass":0:{}')).toEqual([]);
  });

  it('reads an object’s properties as an array’s, and never makes a PHP object or touches a prototype', () => {
    const v = phpUnserialize(
      'a:2:{s:5:"style";O:8:"stdClass":1:{s:5:"color";s:3:"red";}s:9:"__proto__";a:1:{s:6:"polled";b:1;}}'
    ) as Record<string, unknown>;
    expect(v.style).toEqual({ color: 'red' });
    expect(({} as Record<string, unknown>).polled).toBeUndefined();
  });

  it('refuses what it can’t read whole: damage, references, trailing data and endless nesting', () => {
    for (const bad of [
      'a:1:{s:3:"abc";}',
      'a:1:{i:0;r:1;}',
      's:3:"abc";junk',
      'a:2:{i:0;s:1:"a";}',
      'C:3:"Foo":0:{}',
      `${'a:1:{i:0;'.repeat(100)}N;${'}'.repeat(100)}`
    ])
      expect(phpUnserialize(bad)).toBeUndefined();
  });

  it('puts a layout’s widgets in the order it shows them: row by row, column by column, and layouts inside it in their place', () => {
    const data = {
      widgets: [
        { text: 'second column', ...at(0, 1, 'SiteOrigin_Widget_Editor_Widget', 0) },
        { text: 'second row', ...at(1, 0, 'SiteOrigin_Widget_Editor_Widget', 1) },
        { text: 'first', ...at(0, 0, 'SiteOrigin_Widget_Editor_Widget', 2) },
        {
          panels_data: layout(['SiteOrigin_Widget_Editor_Widget', { text: 'nested' }]),
          ...at(0, 1, 'SiteOrigin_Panels_Widgets_Layout', 3)
        },
        { ...at(1, 0, 'Jetpack_Contact_Form_Widget', 4) }
      ]
    };
    expect(layoutWidgets(data).map((w) => (w.kind === 'text' ? w.html : w.kind === 'unsupported' ? w.name : w.kind))).toEqual([
      'first',
      'second column',
      'nested',
      'second row',
      'Jetpack_Contact_Form_Widget'
    ]);
  });

  it('reads layout blocks where they are among a block-editor post’s other blocks, and a damaged one as damaged', () => {
    const content = `<!-- wp:paragraph --><p>Before</p><!-- /wp:paragraph -->${layoutBlock(layout(['SiteOrigin_Widget_Button_Widget', { text: 'Book -- now', url: 'https://shop.example/' }]))}<!-- wp:paragraph --><p>After</p><!-- /wp:paragraph --><!-- wp:siteorigin-panels/layout-block {"panelsData":{bad} /-->`;
    const parts = layoutBlockParts(content)!;
    expect(
      parts.map((p) =>
        'html' in p
          ? p.html.replace(/<!--.*?-->/g, '')
          : p.widgets.map((w) => (w.kind === 'button' ? w.button.label : w.kind)).join() + (p.damaged ? ' (damaged)' : '')
      )
    ).toEqual(['<p>Before</p>', 'Book -- now', '<p>After</p>', ' (damaged)']);
    // A layout block's settings win over the meta a classic page would have.
    expect(pageBuilderParts(content, ser(layout(['SiteOrigin_Widget_Editor_Widget', { text: 'meta' }])))).toEqual(parts);
  });

  it('takes a damaged layout for one, never for no layout, and a longer block name for another block', () => {
    expect(pageBuilderParts('<p>Mirror</p>', 'a:1:{broken}')).toEqual([{ html: '<p>Mirror</p>' }, { widgets: [], damaged: true }]);
    expect(pageBuilderParts('', JSON.stringify({ widgets: 7 }))).toEqual([{ widgets: [], damaged: true }]);
    // Page Builder turned on and off again leaves an empty layout: no layout at all.
    expect(pageBuilderParts('<p>Plain</p>', 'a:0:{}')).toBeNull();
    expect(pageBuilderParts('<p>Plain</p>', ser({ grids: [] }))).toBeNull();
    expect(pageBuilderParts('<p>Plain</p>', 'N;')).toBeNull();
    // JSON that can't be read is a damaged layout, not none.
    expect(pageBuilderParts('', '{"widgets":[')).toEqual([{ widgets: [], damaged: true }]);
    // A layout kept as JSON is read whole, however much else it keeps.
    expect(
      pageBuilderParts(
        '',
        JSON.stringify({ ...layout(['SiteOrigin_Widget_Editor_Widget', { text: 'Big' }]), notes: 'x'.repeat(2_100_000) })
      )
    ).toEqual([{ widgets: [{ kind: 'text', title: '', html: 'Big', autop: true }] }]);
    expect(layoutBlockParts('<!-- wp:siteorigin-panels/layout-block {"panelsData":{"widgets":7}} /-->')).toEqual([
      { widgets: [], damaged: true }
    ]);
    const meta = ser(layout(['SiteOrigin_Widget_Editor_Widget', { text: 'From meta' }]));
    expect(pageBuilderParts('<!-- wp:siteorigin-panels/layout-block-other /-->', meta)).toEqual([
      { widgets: [{ kind: 'text', title: '', html: 'From meta', autop: true }] }
    ]);
    // A layout inside another kept as JSON, and its grid given as something other than a number.
    const nested = {
      widgets: [
        {
          panels_data: JSON.stringify(layout(['SiteOrigin_Widget_Editor_Widget', { text: 'inner' }])),
          panels_info: { class: 'SiteOrigin_Panels_Widgets_Layout', grid: { toString: 1 }, cell: { toString: 1 } }
        }
      ]
    };
    expect(layoutWidgets(nested)).toEqual([{ kind: 'text', title: '', html: 'inner', autop: true }]);
  });

  it('says where a layout had more widgets than an import brings', () => {
    const many = layout(
      ...Array.from({ length: 401 }, (_, i): [string, Record<string, unknown>] => ['SiteOrigin_Widget_Editor_Widget', { text: `W${i}` }])
    );
    const read = layoutWidgets(many);
    expect(read.length).toBe(401);
    expect(read[400]).toEqual({ kind: 'more' });
  });

  it('reads a video from the first of its sources with an address when the first names a file the export lacks', () => {
    const parts = shortcodeParts(
      `[siteorigin_widget class="SiteOrigin_Widget_Video_Widget"]<input type="hidden" data-value="{}" value="${JSON.stringify({ instance: { host_type: 'self', video: { self_sources: [{ self_video: 90 }, { self_video_fallback: 'https://cdn.example/tour.mp4' }] } } }).replace(/"/g, '&quot;')}" />[/siteorigin_widget]`
    );
    expect(parts).toEqual([{ widgets: [{ kind: 'video', title: '', url: 'https://cdn.example/tour.mp4', file: '90' }] }]);
  });

  it('leaves the text Page Builder wrote when its layout brings nothing but what it had too many of', () => {
    let deep: Record<string, unknown> = layout(['SiteOrigin_Widget_Editor_Widget', { text: 'Too deep' }]);
    for (let i = 0; i < 5; i++) deep = layout(['SiteOrigin_Panels_Widgets_Layout', { panels_data: deep }]);
    expect(pageBuilderParts('<p>Copy</p>', ser(deep))).toBeNull();
  });

  it('reads no further than the last closing shortcode, however many open ones follow it', () => {
    expect(shortcodeParts('[siteorigin_widget class="X"]'.repeat(5000))).toBeNull();
    // Nor an unfinished tag further than the next.
    const started = Date.now();
    expect(shortcodeParts(`[siteorigin_widget class="X"]${'<input '.repeat(20000)}[/siteorigin_widget]`)).toEqual([
      { widgets: [], damaged: true }
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('reads a [siteorigin_widget] shortcode from the settings it holds, the text around it as it is', () => {
    const settings = JSON.stringify({
      instance: { title: 'Ready?', sub_title: 'Ovens open at six', button: { text: 'Order "bread"', url: 'post: 12' } },
      args: { before_widget: '<div>' }
    });
    const content = `<p>Hello</p>[siteorigin_widget class="SiteOrigin_Widget_Cta_Widget"]<input type="hidden" value="${settings.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}" />[/siteorigin_widget]<p>Bye</p>`;
    expect(shortcodeParts(content)).toEqual([
      { html: '<p>Hello</p>' },
      {
        widgets: [
          { kind: 'cta', title: 'Ready?', sub: 'Ovens open at six', button: { label: 'Order "bread"', href: '/?p=12', newTab: false } }
        ]
      },
      { html: '<p>Bye</p>' }
    ]);
  });
});

/** Every common widget, as Page Builder keeps them. */
const everyWidget = (): Array<[string, Record<string, unknown>]> => [
  ['SiteOrigin_Widget_Headline_Widget', { headline: { text: 'Baked daily' }, sub_headline: { text: 'Since 1952' } }],
  ['SiteOrigin_Widget_Editor_Widget', { title: '', text: 'Our sourdough rests for two days.\n\nIt is worth it.', autop: true }],
  [
    'SiteOrigin_Widget_Hero_Widget',
    {
      frames: [
        {
          content: '<h2>Fresh from the oven</h2><p>Every morning.</p>[buttons]',
          buttons: [{ button: { text: 'Visit us', url: 'post: 21' } }, { button: { text: 'Call', url: 'tel:123' } }],
          background: { image: 50 }
        }
      ]
    }
  ],
  [
    'SiteOrigin_Widget_Features_Widget',
    {
      features: [
        { title: 'Organic', text: 'Flour from <b>local</b> mills.', more_text: 'Our mills', more_url: 'https://mills.example/' },
        { title: 'Slow', text: 'Long rests.' }
      ]
    }
  ],
  [
    'SiteOrigin_Widget_Accordion_Widget',
    { title: 'Questions', panels: [{ title: 'Do you deliver?', content_text: '<p>Within five miles.</p>' }] }
  ],
  [
    'SiteOrigin_Widgets_Testimonials_Widget',
    { testimonials: [{ name: 'Ada', location: 'Neighbour', text: 'Best rye in town.', image: 51 }] }
  ],
  [
    'SiteOrigin_Widget_PriceTable_Widget',
    {
      columns: [
        {
          title: 'Weekly loaf',
          price: '$5',
          per: 'per week',
          features: [{ text: 'One loaf' }, { text: 'Free delivery' }],
          button: 'Subscribe',
          url: 'https://shop.example/'
        }
      ]
    }
  ],
  [
    'SiteOrigin_Widget_Cta_Widget',
    { title: 'Hungry?', sub_title: 'Order ahead.', button: { text: 'Order', url: 'https://shop.example/order' } }
  ],
  [
    'SiteOrigin_Widget_Video_Widget',
    { title: 'Tour', host_type: 'external', video: { external_video: 'https://www.youtube.com/watch?v=abc123def45' } }
  ],
  ['SiteOrigin_Widget_Button_Widget', { text: 'See the menu', url: 'https://old.example/menu/' }],
  ['SiteOrigin_Widget_Image_Widget', { image: 50, title: '' }],
  ['Jetpack_Contact_Form_Widget', { title: 'Write to us' }]
];

describe('importing Page Builder layouts from a WordPress export (#2154)', () => {
  it('brings a classic post’s panels_data as its text, never its content’s copy of it, and names the widget it can’t bring', async () => {
    const s = site();
    const source = await read(
      wxr(
        [
          entry(
            'post',
            1,
            'Our story',
            'our-story',
            '<p>Copy that Page Builder writes</p>[siteorigin_widget class="SiteOrigin_Widget_Cta_Widget"]<input type="hidden" value="{}" />[/siteorigin_widget]',
            meta('panels_data', ser(layout(...everyWidget())))
          ),
          entry('page', 21, 'Visit', 'visit', '<p>Find us.</p>'),
          attachment(50, '2020/01/oven.jpg', 'The oven'),
          attachment(51, '2020/01/ada.jpg', 'Ada')
        ],
        ['2020/01/oven.jpg', '2020/01/ada.jpg']
      ),
      s
    );
    const post = source.posts[0];
    expect(text(post.body)).toEqual([
      'h2:Baked daily',
      'p:Since 1952',
      'p:Our sourdough rests for two days.',
      'p:It is worth it.',
      expect.stringMatching(/^\[/),
      'h2:Fresh from the oven',
      'p:Every morning.',
      'p:Visit us Call',
      'h3:Organic',
      'p:Flour from local mills.',
      'p:Our mills',
      'h3:Slow',
      'p:Long rests.',
      'h2:Questions',
      'h3:Do you deliver?',
      'p:Within five miles.',
      'blockquote:Best rye in town.',
      'p:Ada, Neighbour',
      'h3:Weekly loaf',
      'p:$5 per week',
      'ul:One loaf | Free delivery',
      'p:Subscribe',
      'h2:Hungry?',
      'p:Order ahead.',
      'p:Order',
      'p:Tour',
      'p:See the menu',
      expect.stringMatching(/^\[/)
    ]);
    expect(JSON.stringify(post.body)).not.toContain('Copy that Page Builder writes');
    expect(post.notes).toContain('A Page Builder widget the import can’t bring was left out: “Jetpack Contact Form”.');
    // Its button to the page by its ID goes to the imported page.
    const { after } = commit(s, source);
    const visit = pageAt(after, '/visit/');
    const story = Object.values(after.collections.posts.entries).find((e) => e.title === 'Our story')!;
    expect(JSON.stringify(story.body)).toContain(`{"type":"page","target":"${visit.id}"}`);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('fills a block-editor page’s layout block with the site’s own sections, between its text, with no sample words', async () => {
    const s = site();
    const body = `<!-- wp:paragraph --><p>Welcome in.</p><!-- /wp:paragraph -->${layoutBlock(layout(...everyWidget()))}<!-- wp:paragraph --><p>See you soon.</p><!-- /wp:paragraph -->`;
    const source = await read(
      wxr(
        [
          entry('page', 20, 'Home bakery', 'home-bakery', body),
          entry('page', 21, 'Visit', 'visit', '<p>Find us.</p>'),
          attachment(50, '2020/01/oven.jpg', 'The oven'),
          attachment(51, '2020/01/ada.jpg', 'Ada')
        ],
        ['2020/01/oven.jpg', '2020/01/ada.jpg']
      ),
      s
    );
    const { plan, after } = commit(s, source);
    const visit = pageAt(after, '/visit/');
    const shown = sections(after, '/home-bakery/');
    expect(shown.map((x) => x.componentId)).toEqual([
      'intro.page',
      'content.text',
      'content.text',
      'hero.split',
      'features.grid',
      'faq.list',
      'testimonials.grid',
      'pricing.plans',
      'cta.banner',
      'media.video',
      'content.text',
      'media.gallery',
      'content.text'
    ]);
    const [, before, headed, hero, features, faq, testimonials, prices, cta, video, button, picture, last] = shown;
    expect(text(before.props.body as RichText)).toEqual(['p:Welcome in.']);
    // The headline widget's heading heads a text section of its own (#2773).
    expect([headed.props.heading, text(headed.props.body as RichText)]).toEqual([
      'Baked daily',
      ['p:Since 1952', 'p:Our sourdough rests for two days.', 'p:It is worth it.']
    ]);
    expect(hero.props).toMatchObject({
      heading: 'Fresh from the oven',
      headingLevel: 'h2',
      lead: 'Every morning.',
      primaryLabel: 'Visit us',
      primaryLink: { type: 'page', target: visit.id },
      secondaryLabel: 'Call',
      secondaryLink: { type: 'tel', target: '123' },
      image: { assetId: expect.stringMatching(/^a_so/), alt: 'The oven' }
    });
    expect(hero.props.eyebrow).toBe('');
    expect(features.props).toMatchObject({
      heading: '',
      eyebrow: '',
      lead: '',
      items: [
        {
          title: 'Organic',
          description: 'Flour from local mills.',
          linkLabel: 'Our mills',
          link: { type: 'url', target: 'https://mills.example/' }
        },
        { title: 'Slow', description: 'Long rests.', linkLabel: '', link: { type: 'none' } }
      ]
    });
    expect(faq.props).toMatchObject({
      heading: 'Questions',
      items: [{ question: 'Do you deliver?', answer: [{ type: 'p', spans: [{ text: 'Within five miles.' }] }] }],
      structuredData: false
    });
    expect(testimonials.props).toMatchObject({
      items: [
        {
          quote: 'Best rye in town.',
          name: 'Ada',
          role: 'Neighbour',
          source: '',
          portrait: { assetId: expect.stringMatching(/^a_so/), alt: 'Ada' }
        }
      ]
    });
    expect(prices.props).toMatchObject({
      plans: [
        {
          name: 'Weekly loaf',
          price: '$5',
          period: 'per week',
          badge: '',
          actionLabel: 'Subscribe',
          actionLink: { type: 'url', target: 'https://shop.example/' }
        }
      ]
    });
    expect(text((prices.props.plans as Array<{ features: RichText }>)[0].features)).toEqual(['ul:One loaf | Free delivery']);
    expect(cta.props).toMatchObject({
      heading: 'Hungry?',
      lead: 'Order ahead.',
      primaryLabel: 'Order',
      secondaryLabel: '',
      secondaryLink: { type: 'none' }
    });
    expect(video.props).toMatchObject({ title: 'Tour', url: { url: 'https://www.youtube.com/watch?v=abc123def45' }, heading: '' });
    expect(text(button.props.body as RichText)).toEqual(['p:See the menu']);
    expect(picture.props.images).toMatchObject([
      { image: { assetId: hero.props.image && (hero.props.image as { assetId: string }).assetId, alt: 'The oven' } }
    ]);
    expect(text(last.props.body as RichText)).toEqual(['p:See you soon.']);
    expect(shown.slice(3, 10).map((x) => x.id)).toEqual(['n_wpso1', 'n_wpso2', 'n_wpso3', 'n_wpso4', 'n_wpso5', 'n_wpso6', 'n_wpso7']);
    expect(plan.pages[0].notes).toContain('A Page Builder widget the import can’t bring was left out: “Jetpack Contact Form”.');
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('puts a widget a section can’t hold into the page’s text, and a hero whose picture is missing shows its words alone', async () => {
    const s = site();
    const data = layout(
      // A question with no answer is no list of questions.
      [
        'SiteOrigin_Widget_Accordion_Widget',
        {
          panels: [
            { title: 'Open on Sundays?', content_text: '' },
            { title: 'Parking', content_text: 'Behind the shop.' }
          ]
        }
      ],
      ['SiteOrigin_Widget_Hero_Widget', { frames: [{ content: '<h3>Bread club</h3>', buttons: [], background: { image: 50 } }] }]
    );
    const source = await read(
      wxr([entry('page', 20, 'Club', 'club', '', meta('panels_data', ser(data))), attachment(50, '2020/01/gone.jpg', 'Gone')]),
      s
    );
    const { plan, after } = commit(s, source);
    const shown = sections(after, '/club/');
    expect(shown.map((x) => x.componentId)).toEqual(['intro.page', 'content.text', 'hero.centered']);
    expect(text(shown[1].props.body as RichText)).toEqual(['h3:Open on Sundays?', 'h3:Parking', 'p:Behind the shop.']);
    expect(shown[2].props).toMatchObject({ heading: 'Bread club', lead: '' });
    expect(plan.pages[0].notes).toEqual(['A picture of its Page Builder sections was left out: it was not found in the chosen folder.']);
    expect(plan.missing).toEqual([
      expect.objectContaining({ post: 'Club', ref: 'https://old.example/wp-content/uploads/2020/01/gone.jpg' })
    ]);
  });

  it('brings a page that opens with a hero without a title section, its hero’s heading the page’s, a hero further down under it (#3653)', async () => {
    const s = site();
    const hero = (heading: string): [string, Record<string, unknown>] => [
      'SiteOrigin_Widget_Hero_Widget',
      { frames: [{ content: `<h2>${heading}</h2><p>Made to last.</p>`, buttons: [], background: { image: 50 } }] }
    ];
    const data = layout(
      hero('Oak, by hand'),
      ['SiteOrigin_Widget_Cta_Widget', { title: 'Visit', button: { text: 'Go', url: 'https://shop.example/' } }],
      hero('Walnut, too')
    );
    const source = await read(
      wxr(
        [entry('page', 20, 'Home', 'workshop', '', meta('panels_data', ser(data))), attachment(50, '2020/01/oak.jpg', 'Oak')],
        ['2020/01/oak.jpg']
      ),
      s
    );
    const { after } = commit(s, source);
    const shown = sections(after, '/workshop/');
    expect(shown.map((x) => x.componentId)).toEqual(['hero.split', 'cta.banner', 'hero.split']);
    expect(shown[0].props).toMatchObject({ heading: 'Oak, by hand', headingLevel: 'h1', lead: 'Made to last.' });
    expect(shown[2].props).toMatchObject({ heading: 'Walnut, too', headingLevel: 'h2' });
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);

    // A hero of two frames: the first heads the page, the second is under it.
    const frames = await read(
      wxr([
        entry(
          'page',
          20,
          'Home',
          'workshop',
          '',
          meta(
            'panels_data',
            ser(layout(['SiteOrigin_Widget_Hero_Widget', { frames: [{ content: '<h2>One</h2>' }, { content: '<h2>Two</h2>' }] }]))
          )
        )
      ]),
      s
    );
    expect(sections(commit(s, frames).after, '/workshop/').map((x) => [x.componentId, x.props.headingLevel])).toEqual([
      ['hero.centered', 'h1'],
      ['hero.centered', 'h2']
    ]);

    // Text before the hero keeps the title section, and the hero under it.
    const led = await read(
      wxr(
        [
          entry(
            'page',
            20,
            'Home',
            'workshop',
            `<!-- wp:paragraph --><p>Welcome.</p><!-- /wp:paragraph -->${layoutBlock(layout(hero('Oak, by hand')))}`
          ),
          attachment(50, '2020/01/oak.jpg', 'Oak')
        ],
        ['2020/01/oak.jpg']
      ),
      s
    );
    const under = sections(commit(s, led).after, '/workshop/');
    expect(under.map((x) => x.componentId)).toEqual(['intro.page', 'content.text', 'hero.split']);
    expect(under[2].props.headingLevel).toBe('h2');
  });

  it('brings a front page that opens with a hero into an empty Home, and in place of a starter page, without a title section (#3653)', async () => {
    const data = ser(layout(['SiteOrigin_Widget_Hero_Widget', { frames: [{ content: '<h2>Oak, by hand</h2>', buttons: [] }] }]));
    const front = entry('page', 10, 'Home', 'home', '', meta('panels_data', data)).replace(
      'https://old.example/home/',
      'https://old.example/'
    );
    const blank = createStarterState('blank', 'Joinery', false);
    const plan = selectPlan(planPostImport(blank, await read(wxr([front]), blank), '2026-11-24', { frontPage: 'home' }), 'skip');
    expect(plan.pages[0].intoHome).toBeDefined();
    const home = applyOperations(blank, planOperations(plan, new Map())).state;
    expect(sections(home, '/').map((x) => [x.componentId, x.props.heading, x.props.headingLevel])).toEqual([
      ['hero.centered', 'Oak, by hand', 'h1']
    ]);

    const s = site();
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const page = entry('page', 11, 'About', 'about', '', meta('panels_data', data));
    const replaced = selectPlan(
      planPostImport(s, await read(wxr([page]), s), '2026-11-24', {
        replaceStarter: [`${importedPageId('https://old.example', '11')}>${about.id}`]
      }),
      'skip'
    );
    expect(replaced.pages[0].replaces).toBeDefined();
    const after = applyOperations(s, planOperations(replaced, new Map())).state;
    expect(sections(after, '/about/').map((x) => [x.componentId, x.props.heading, x.props.headingLevel])).toEqual([
      ['hero.centered', 'Oak, by hand', 'h1']
    ]);

    // Below the sections Home has already, the hero stays under them.
    const held = s.pages[s.site.homePageId];
    const below = selectPlan(planPostImport(s, await read(wxr([front]), s), '2026-11-24', { frontPage: 'home' }), 'skip');
    expect(below.pages[0].intoHome).toEqual({ importedFrom: expect.any(String) });
    const added = sections(applyOperations(s, planOperations(below, new Map())).state, '/');
    expect(added.map((x) => x.id)).toEqual([...held.rootIds, expect.any(String)]);
    expect(added.at(-1)!.props).toMatchObject({ heading: 'Oak, by hand', headingLevel: 'h2' });

    // A design whose hero can't head a page keeps the title section above it.
    const fixed = site();
    const level = Object.values(fixed.components).find((c) => c.componentId === 'hero.split')!.properties.headingLevel;
    if (level?.type !== 'enum') throw new Error('The hero has no heading level.');
    level.options = level.options.filter((o) => o.value !== 'h1');
    level.default = 'h2';
    const pictured = ser(
      layout(['SiteOrigin_Widget_Hero_Widget', { frames: [{ content: '<h2>Oak, by hand</h2>', buttons: [], background: { image: 50 } }] }])
    );
    const plain = await read(
      wxr(
        [entry('page', 20, 'Home', 'workshop', '', meta('panels_data', pictured)), attachment(50, '2020/01/oak.jpg', 'Oak')],
        ['2020/01/oak.jpg']
      ),
      fixed
    );
    const kept = sections(commit(fixed, plain).after, '/workshop/');
    expect(kept.map((x) => [x.componentId, x.props.headingLevel])).toEqual([
      ['intro.page', 'h1'],
      ['hero.split', 'h2']
    ]);
  });

  it('keeps an accordion’s formatting and links in its drawers, and puts one with a picture into the page’s text (#2178)', async () => {
    const s = site();
    const data = layout(
      [
        'SiteOrigin_Widget_Accordion_Widget',
        {
          title: 'Course outline',
          panels: [
            { title: 'Week 0', content_text: '<h2>Before you come</h2><p>Book a wheel.</p>[mc4wp_form id="7"]' },
            {
              title: 'Week 1',
              content_text:
                '<p>Bring <strong>an apron</strong>.</p><ul><li>Clay</li><li>Slip</li></ul><p>Read the <a href="https://files.example/outline.pdf">outline</a>.</p>'
            }
          ]
        }
      ],
      [
        'SiteOrigin_Widget_Accordion_Widget',
        {
          panels: [
            { title: 'The wheel', content_text: '<p>Round.</p>' },
            { title: 'The kiln', content_text: '<p>Hot.</p><img src="https://old.example/wp-content/uploads/2020/01/oven.jpg" alt="Oven">' }
          ]
        }
      ]
    );
    const source = await read(
      wxr(
        [entry('page', 20, 'Course', 'course', '', meta('panels_data', ser(data))), attachment(50, '2020/01/oven.jpg', 'The oven')],
        ['2020/01/oven.jpg']
      ),
      s
    );
    const { plan, after } = commit(s, source);
    expect(plan.pages[0].notes.join(' ')).toContain('mc4wp_form');
    const shown = sections(after, '/course/');
    expect(shown.filter((x) => x.componentId === 'faq.list')).toHaveLength(1);
    expect(shown.find((x) => x.componentId === 'faq.list')!.props).toMatchObject({
      structuredData: false,
      items: [
        // An article heading is a subheading in a section's text; a shortcode removed is named in the notes.
        {
          question: 'Week 0',
          answer: [
            { type: 'h3', spans: [{ text: 'Before you come' }] },
            { type: 'p', spans: [{ text: 'Book a wheel.' }] }
          ]
        },
        {
          question: 'Week 1',
          answer: [
            { type: 'p', spans: [{ text: 'Bring ' }, { text: 'an apron', strong: true }, { text: '.' }] },
            { type: 'ul', items: [[{ text: 'Clay' }], [{ text: 'Slip' }]] },
            {
              type: 'p',
              spans: [
                { text: 'Read the ' },
                { text: 'outline', link: { type: 'url', target: 'https://files.example/outline.pdf' } },
                { text: '.' }
              ]
            }
          ]
        }
      ]
    });
    const rest = JSON.stringify(shown.filter((x) => x.componentId !== 'faq.list').map((x) => x.props));
    for (const words of ['The wheel', 'Round.', 'The kiln', 'Hot.']) expect(rest).toContain(words);
    expect(rest).toMatch(/"assetId":"a_so/);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('updating a page brought before leaves its Page Builder sections as they are and puts its text over its own', async () => {
    const s = site();
    const build = (words: string) =>
      `<!-- wp:paragraph --><p>${words}</p><!-- /wp:paragraph -->${layoutBlock(layout(['SiteOrigin_Widget_Cta_Widget', { title: words, button: { text: 'Go', url: 'https://shop.example/' } }]))}<!-- wp:paragraph --><p>End.</p><!-- /wp:paragraph -->`;
    const { after: first } = commit(s, await read(wxr([entry('page', 20, 'Offers', 'offers', build('First'))]), s));
    const edited = structuredClone(first);
    const page = pageAt(edited, '/offers/');
    (page.nodes.n_wpso1 as { props: Record<string, unknown> }).props.heading = 'Edited by hand';
    const { plan, after } = commit(edited, await read(wxr([entry('page', 20, 'Offers', 'offers', build('Second'))]), edited), 'update');
    const shown = sections(after, '/offers/');
    expect(shown.map((x) => x.componentId)).toEqual(['intro.page', 'content.text', 'cta.banner', 'content.text']);
    expect(text(shown[1].props.body as RichText)).toEqual(['p:Second']);
    expect(text(shown[3].props.body as RichText)).toEqual(['p:End.']);
    expect(shown[2].props.heading).toBe('Edited by hand');
    expect(plan.pages[0].notes).toContain(
      'Its Page Builder section was left as it is: updating a page already here changes only its text.'
    );
  });

  it('never brings a page whose only layout is damaged as an empty page', async () => {
    const s = site();
    const source = await read(
      wxr([entry('page', 20, 'Broken', 'broken', '<!-- wp:siteorigin-panels/layout-block {"panelsData":{"widgets":[}} /-->')]),
      s
    );
    expect(source.pages![0]).toMatchObject({
      unread: true,
      draft: true,
      notes: ['Its text could not be read: its Page Builder layout is damaged.']
    });
  });

  it('puts a widget whose button goes to an imported post into the page’s text, which links to the post’s entry', async () => {
    const s = site();
    const data = layout(['SiteOrigin_Widget_Cta_Widget', { title: 'Read the story', button: { text: 'Read', url: 'post: 1' } }]);
    const source = await read(
      wxr([
        entry('post', 1, 'Story', 'story', '<p>Once.</p>'),
        entry('page', 20, 'Welcome', 'welcome', '', meta('panels_data', ser(data)))
      ]),
      s
    );
    const { after } = commit(s, source);
    const shown = sections(after, '/welcome/');
    expect(shown.map((x) => x.componentId)).toEqual(['intro.page', 'content.text']);
    const story = Object.values(after.collections.posts.entries).find((e) => e.title === 'Story')!;
    expect(JSON.stringify(shown[1].props.body)).toContain(`{"type":"entry","target":"${story.id}"`);
  });

  it('updating a page finds each widget’s sections by the widgets made into sections before it, not by their kind', async () => {
    const s = site();
    const data = layout(
      ['SiteOrigin_Widget_Cta_Widget', { title: 'Our story', button: { text: 'Read', url: 'post: 1' } }],
      ['SiteOrigin_Widget_Cta_Widget', { title: 'Shop', button: { text: 'Buy', url: 'https://shop.example/' } }]
    );
    const items = () =>
      wxr([entry('post', 1, 'Story', 'story', '<p>Once.</p>'), entry('page', 20, 'Two', 'two', '', meta('panels_data', ser(data)))]);
    const { after: first } = commit(s, await read(items(), s));
    const before = sections(first, '/two/');
    expect(before.map((x) => [x.id, x.componentId])).toEqual(
      [
        ['n_wpintro', 'intro.page'],
        ['n_wptext1', 'content.text'],
        ['n_wpso1', 'cta.banner']
      ].map(([id, c]) => [expect.any(String), c])
    );
    const { after } = commit(first, await read(items(), first), 'update');
    // The first widget's heading heads the text it went into (#2773).
    expect(
      sections(after, '/two/').map((x) => [
        x.componentId,
        x.componentId === 'content.text' ? [x.props.heading, ...text(x.props.body as RichText)] : x.props.heading
      ])
    ).toEqual([
      ['intro.page', 'Two'],
      ['content.text', ['Our story', 'p:Read']],
      ['cta.banner', 'Shop']
    ]);
  });

  it('updating a page whose author removed a Page Builder section brings its words back as text, and keeps galleries either side of one apart', async () => {
    const s = site();
    const img = (n: number) =>
      `<!-- wp:image --><figure><img src="https://old.example/wp-content/uploads/2020/01/p${n}.jpg" alt="P${n}"></figure><!-- /wp:image -->`;
    const para = (t: string) => `<!-- wp:paragraph --><p>${t}</p><!-- /wp:paragraph -->`;
    const cta = (t: string) =>
      layoutBlock(layout(['SiteOrigin_Widget_Cta_Widget', { title: t, button: { text: 'Go', url: 'https://shop.example/' } }]));
    const files = ['2020/01/p1.jpg', '2020/01/p2.jpg', '2020/01/p3.jpg'];
    const body = `${img(1)}${cta('Offer')}${img(2)}${para('Text B')}${img(3)}${para('Text C')}`;
    const { after: first } = commit(s, await read(wxr([entry('page', 20, 'Gallery', 'gallery', body)], files), s));
    const before = sections(first, '/gallery/');
    expect(before.map((x) => x.componentId)).toEqual([
      'intro.page',
      'media.gallery',
      'cta.banner',
      'media.gallery',
      'content.text',
      'media.gallery',
      'content.text'
    ]);
    const { after: again } = commit(first, await read(wxr([entry('page', 20, 'Gallery', 'gallery', body)], files), first), 'update');
    expect(sections(again, '/gallery/').map((x) => [x.id, x.componentId])).toEqual(before.map((x) => [x.id, x.componentId]));
    // The author removes the call to action: updating brings its words back in the text.
    const edited = structuredClone(first);
    const page = pageAt(edited, '/gallery/');
    page.rootIds = page.rootIds.filter((id) => id !== 'n_wpso1');
    delete page.nodes.n_wpso1;
    const { plan, after } = commit(edited, await read(wxr([entry('page', 20, 'Gallery', 'gallery', body)], files), edited), 'update');
    // The call to action's heading heads its text section (#2773).
    expect(
      sections(after, '/gallery/').flatMap((x) =>
        x.componentId === 'content.text' ? [[x.props.heading, ...text(x.props.body as RichText)]] : []
      )
    ).toEqual([
      ['Offer', 'p:Go'],
      ['', 'p:Text B'],
      ['', 'p:Text C']
    ]);
    expect(plan.pages[0].notes.join(' ')).not.toContain('left as it is');
  });

  it('shows a footnote numbered before a section under the text that numbers it', async () => {
    const notes = JSON.stringify([{ id: 'n1', content: 'Baked at dawn.' }]);
    const body = `<!-- wp:paragraph --><p>Before<sup data-fn="n1" class="fn"><a href="#n1" id="n1-link">1</a></sup></p><!-- /wp:paragraph -->${layoutBlock(layout(['SiteOrigin_Widget_Cta_Widget', { title: 'Hungry?' }]))}`;
    const source = await read(wxr([entry('page', 20, 'Notes', 'notes', body, meta('footnotes', notes))]), site());
    expect(JSON.stringify(source.pages![0].body)).toContain('Baked at dawn.');
    expect(source.pages![0].notes).toEqual(['Its footnote is under a Footnotes heading, and its number no longer links to it.']);
  });

  it('links a self-hosted video to its own file when the export lists it, else to its address', async () => {
    const video = layout([
      'SiteOrigin_Widget_Video_Widget',
      {
        title: 'Tour',
        host_type: 'self',
        video: { self_sources: [{ self_video: 50 }, { self_video_fallback: 'https://stale.example/tour.mp4' }] }
      }
    ]);
    const listed = await read(
      wxr([entry('post', 1, 'Tour', 'tour', '', meta('panels_data', ser(video))), attachment(50, '2020/01/tour.mp4', '')]),
      site()
    );
    // The site's own file comes into the library with the post (#3876), its link keeping the address until it does.
    const file = listed.media.find((m) => m.fallback === 'https://old.example/wp-content/uploads/2020/01/tour.mp4')!;
    expect(file).toMatchObject({ file: true });
    expect(JSON.stringify(listed.posts[0].body)).toContain(`{"type":"document","target":"${file.key}"}`);
    const unlisted = await read(wxr([entry('post', 1, 'Tour', 'tour', '', meta('panels_data', ser(video)))]), site());
    expect(JSON.stringify(unlisted.posts[0].body)).toContain('https://stale.example/tour.mp4');
  });

  it('keeps a video only its address can show, and words in brackets, as text', async () => {
    const data = layout(
      [
        'SiteOrigin_Widget_Video_Widget',
        { title: 'Tour', host_type: 'external', video: { external_video: 'https://www.dailymotion.com/video/x7tgad0' } }
      ],
      ['SiteOrigin_Widget_Headline_Widget', { headline: { text: 'Literal [gallery ids=50]' } }]
    );
    const source = await read(
      wxr(
        [entry('page', 20, 'Tour', 'tour', '', meta('panels_data', ser(data))), attachment(50, '2020/01/oven.jpg', 'The oven')],
        ['2020/01/oven.jpg']
      ),
      site()
    );
    const page = source.pages![0];
    expect(page.widgets).toBeUndefined();
    expect(text(page.body)).toEqual(['p:Tour', 'h2:Literal [gallery ids=50]']);
  });

  it('keeps a Custom HTML widget’s link whole in a classic post, and notes the widgets a layout had too many of', async () => {
    const many = layout(
      ['WP_Widget_Custom_HTML', { content: '<a href="https://example.test/">one\n\ntwo</a>' }],
      ['SiteOrigin_Widget_Editor_Widget', { text: 'Before [contact-form-7 id="1"] after' }],
      ...Array.from({ length: 400 }, (): [string, Record<string, unknown>] => ['SiteOrigin_Widget_Editor_Widget', { text: 'More' }])
    );
    const source = await read(wxr([entry('post', 1, 'Links', 'links', '', meta('panels_data', ser(many)))]), site());
    const first = source.posts[0].body[0];
    expect(first.type).toBe('p');
    expect('spans' in first && first.spans.every((x) => x.link?.target === 'https://example.test/')).toBe(true);
    expect(source.posts[0].notes).toContain(
      'Its Page Builder layout has more widgets than an import brings (400): the rest were left out.'
    );
    // A widget's own shortcodes are read as the post's are, named in its notes.
    expect(text(source.posts[0].body)[1]).toBe('p:Before after');
    expect(source.posts[0].notes.join(' ')).toContain('contact-form-7');
  });

  it('leaves a widget whose sections don’t all fit out whole, and again when the page is updated, so it stays a draft', async () => {
    const s = site();
    const cta = (n: number): [string, Record<string, unknown>] => [
      'SiteOrigin_Widget_Cta_Widget',
      { title: `Offer ${n}`, button: { text: 'Go', url: 'https://shop.example/' } }
    ];
    const hero: [string, Record<string, unknown>] = [
      'SiteOrigin_Widget_Hero_Widget',
      { frames: [{ content: '<h2>One</h2>' }, { content: '<h2>Two</h2>' }] }
    ];
    const data = layout(...Array.from({ length: 23 }, (_, i) => cta(i)), hero, cta(23));
    const items = () => wxr([entry('page', 20, 'Offers', 'offers', '', meta('panels_data', ser(data)))]);
    const { plan, after: first } = commit(s, await read(items(), s));
    expect(sections(first, '/offers/').filter((x) => x.componentId.startsWith('hero.'))).toEqual([]);
    expect(sections(first, '/offers/').filter((x) => x.componentId === 'cta.banner').length).toBe(24);
    expect(plan.pages[0]).toMatchObject({
      draft: true,
      draftReason: 'it has more Page Builder sections than a page is given, so some were left out'
    });
    const { plan: again } = commit(first, await read(items(), first), 'update');
    expect(again.pages[0].draft).toBe(true);
    expect(again.pages[0].notes).toContain('2 Page Builder sections past the 24 a page is given were left out.');
  });

  it('reads a classic post’s captions beside a widget’s shortcode as its own reader does', async () => {
    const settings = JSON.stringify({ instance: { text: 'Order', url: 'https://shop.example/' } }).replace(/"/g, '&quot;');
    const body = `[caption caption="Fresh loaves"]\n\n<img src="https://old.example/wp-content/uploads/2020/01/oven.jpg" alt="Oven">\n\n[/caption]\n\n[siteorigin_widget class="SiteOrigin_Widget_Button_Widget"]<input type="hidden" value="${settings}" />[/siteorigin_widget]`;
    const source = await read(wxr([entry('post', 1, 'Loaves', 'loaves', body)], ['2020/01/oven.jpg']), site());
    expect(source.posts[0].body).toEqual([
      expect.objectContaining({ type: 'image', caption: 'Fresh loaves' }),
      expect.objectContaining({ type: 'p' })
    ]);
  });

  it('reads a classic post with only [siteorigin_widget] shortcodes, its other text given its paragraphs', async () => {
    const settings = JSON.stringify({ instance: { headline: { text: 'Hours' }, sub_headline: { text: 'Seven to two' } } }).replace(
      /"/g,
      '&quot;'
    );
    const source = await read(
      wxr([
        entry(
          'post',
          1,
          'Hours',
          'hours',
          `Line one\n\nLine two\n[siteorigin_widget class="SiteOrigin_Widget_Headline_Widget"]<input type="hidden" value="${settings}" />[/siteorigin_widget]`
        )
      ]),
      site()
    );
    expect(text(source.posts[0].body)).toEqual(['p:Line one', 'p:Line two', 'h2:Hours', 'p:Seven to two']);
  });
});
