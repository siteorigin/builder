/**
 * Elementor layouts in a WordPress export (#2491): `_elementor_data` read into a post's text, and into sections of the
 * site's design on a page, in place of the plain copy Elementor keeps in the post's content.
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
import { knownPosts, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { elementorParts, elementorWidget } from '../../src/main/posts-import/elementor';
import type { SoWidget } from '../../src/main/posts-import/siteorigin';
import type { ParsedSource } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-el-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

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
const attachment = (id: number, file: string, alt: string, caption = '') =>
  `<wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>https://old.example/wp-content/uploads/${file}</wp:attachment_url><excerpt:encoded><![CDATA[${caption}]]></excerpt:encoded>${meta('_wp_attachment_image_alt', alt)}`;
/** An item's metas as Elementor saves them: built with it, and its layout as JSON. */
const elementor = (data: unknown) =>
  meta('_elementor_edit_mode', 'builder') + meta('_elementor_data', typeof data === 'string' ? data : JSON.stringify(data));

let ids = 0;
const id = () => (ids++).toString(16).padStart(7, '0');
const widget = (widgetType: string, settings: Record<string, unknown> = {}) => ({
  id: id(),
  elType: 'widget',
  widgetType,
  settings,
  elements: []
});
const column = (...elements: unknown[]) => ({ id: id(), elType: 'column', settings: { _column_size: 100 }, elements, isInner: false });
const section = (settings: Record<string, unknown>, ...columns: unknown[]) => ({
  id: id(),
  elType: 'section',
  settings,
  elements: columns,
  isInner: false
});
const container = (settings: Record<string, unknown>, ...elements: unknown[]) => ({
  id: id(),
  elType: 'container',
  settings,
  elements,
  isInner: false
});
const upload = (n: number, file: string) => ({ id: n, url: `https://old.example/wp-content/uploads/${file}` });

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
          ? `[${b.alt}${b.caption ? ` / ${b.caption}` : ''}]`
          : '---'
  );

let pictures = 0;
function commit(state: ProjectState, source: ParsedSource, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, source, '2026-11-30'), existing);
  expect(plan.problems).toEqual([]);
  const assets = plan.media
    .filter((m) => m.path)
    .map((m) => ({
      id: `a_el${pictures}`,
      name: m.key,
      file: `static/assets/el${pictures}-1a2b3c4d.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
      hash: `el${pictures++}`,
      kind: 'image' as const,
      createdAt: '2026-01-01T00:00:00.000Z'
    }));
  const byKey = new Map(plan.media.filter((m) => m.path).map((m, i) => [m.key, assets[i].id]));
  const ops = planOperations(plan, byKey, assets).map((op) => {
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
    .map((nid) => p.nodes[nid])
    .map((n) =>
      n.kind === 'instance'
        ? { id: n.id, componentId: s.components[n.definitionId].componentId, props: n.props }
        : { id: n.id, componentId: n.kind, props: {} }
    );
};

const OVEN = upload(50, '2020/01/oven.jpg');
const ADA = upload(51, '2020/01/ada.jpg');
const FILES = ['2020/01/oven.jpg', '2020/01/ada.jpg'];
const ATTACHMENTS = [attachment(50, '2020/01/oven.jpg', 'The oven'), attachment(51, '2020/01/ada.jpg', 'Ada', 'Ada at work')];
/** What Elementor keeps in the content beside its layout: never what the import brings. */
const COPY = '<h2>Copy Elementor keeps</h2><p>Plain words.</p>';

/** A page as Elementor 3 lays it out: sections of columns, one section inside another, and its common widgets. */
const sectionLayout = () => [
  // A section whose backdrop is a picture, behind a heading, a line of text and its buttons: a hero.
  section(
    { background_background: 'classic', background_image: OVEN },
    column(
      widget('heading', { title: 'Fresh from the oven', header_size: 'h1' }),
      widget('spacer'),
      widget('text-editor', { editor: '<p>Every <strong>morning</strong>.</p>' }),
      widget('button', { text: 'Visit us', link: { url: 'https://old.example/visit/' } })
    )
  ),
  // Icon boxes side by side: one set of cards.
  section(
    {},
    column(
      widget('icon-box', {
        title_text: 'Organic',
        description_text: 'Flour from local mills.',
        link: { url: 'https://mills.example/', is_external: 'on' }
      })
    ),
    column(widget('icon-box', { title_text: 'Slow', description_text: 'Long rests.' })),
    column(widget('icon-box', { title_text: 'Fresh' }))
  ),
  section(
    {},
    column(
      widget('heading', { title: 'Questions', header_size: 'h3' }),
      widget('accordion', { tabs: [{ tab_title: 'Do you deliver?', tab_content: '<p>Within five miles.</p>' }] })
    )
  ),
  section(
    {},
    column(
      widget('testimonial', {
        testimonial_content: 'Best rye in town.',
        testimonial_name: 'Ada',
        testimonial_job: 'Neighbour',
        testimonial_image: ADA
      })
    ),
    column(widget('testimonial', { testimonial_content: 'Worth the queue.', testimonial_name: 'Ben' }))
  ),
  section(
    {},
    column(
      widget('tabs', {
        tabs: [
          { tab_title: 'Bread', tab_content: '<p>Sourdough and <a href="https://old.example/visit/">rye</a>.</p>' },
          { tab_title: 'Cakes', tab_content: '<p>On Fridays.</p>' }
        ]
      })
    )
  ),
  section(
    {},
    column(
      widget('video', { youtube_url: 'https://www.youtube.com/watch?v=abc123def45' }),
      widget('divider'),
      // A section inside a column, its picture captioned.
      section(
        {},
        column(widget('image', { image: OVEN, caption_source: 'custom', caption: 'Our oven' })),
        column(widget('image', { image: ADA, caption_source: 'attachment' })),
        column(widget('image-box', { image: ADA, title_text: 'Ada bakes', description_text: 'Since 1990.' })),
        column(widget('image-box', { image: OVEN, title_text: 'The oven', link: { url: 'https://old.example/visit/' } }))
      ),
      widget('call-to-action', {
        title: 'Hungry?',
        description: 'Order ahead.',
        button: 'Order',
        link: { url: 'https://shop.example/order' },
        bg_image: OVEN
      }),
      widget('form', { form_name: 'Contact' }),
      widget('eael-adv-tabs'),
      widget('form'),
      // A plugin's shortcode, which only the plugin can show; and WordPress's own, which the import reads.
      widget('shortcode', { shortcode: '[products limit="4"]' }),
      widget('shortcode', { shortcode: '[embed]https://old.example/menu/[/embed]' })
    )
  )
];

/** A post as a flexbox and grid container layout lays it out: containers inside containers. */
const containerLayout = () => [
  container(
    { content_width: 'boxed', flex_direction: 'column' },
    widget('heading', { title: 'How we <em>bake</em>', header_size: 'h2', link: { url: 'https://old.example/visit/' } }),
    container(
      { container_type: 'grid', grid_columns_grid: { unit: 'fr', size: 2 } },
      widget('text-editor', { editor: 'We start at four.\n\nThe ovens are hot by five.' }),
      widget('image', { image: { id: 50, url: 'https://old.example/wp-content/uploads/2020/01/oven.jpg' }, link_to: 'file' })
    ),
    widget('icon-list', {
      icon_list: [
        { text: 'Rye', link: { url: '' } },
        { text: 'Spelt', link: { url: 'https://old.example/visit/' } }
      ]
    }),
    widget('image-gallery', { wp_gallery: [OVEN, ADA] }),
    widget('toggle', { tabs: [{ tab_title: 'Gluten free?', tab_content: 'Not yet.' }] }),
    widget('divider'),
    widget('button', { link: { url: 'https://shop.example/' } })
  )
];

describe('reading Elementor layouts', () => {
  it('reads a layout only for an item Elementor built, and a damaged one as damaged', () => {
    const data = JSON.stringify([container({}, widget('heading', { title: 'Hi' }))]);
    expect(elementorParts(undefined, data)).toBeNull();
    expect(elementorParts('wp_post', data)).toBeNull();
    // Turned back to WordPress's own editor, its old layout stays behind unused.
    expect(elementorParts('', data)).toBeNull();
    expect(elementorParts('builder', data)).toEqual([{ widgets: [{ kind: 'text', title: '', html: '<h2>Hi</h2>', autop: false }] }]);
    // No elements at all is no layout: the content is read instead.
    expect(elementorParts('builder', '[]')).toBe('empty');
    for (const bad of [
      undefined,
      '',
      '{"elType":"section"}',
      '[{"elType":',
      '[null, "x", {"elType":"row"}]',
      'a:1:{i:0;s:1:"x";}',
      `[${' '.repeat(8_000_001)}]`
    ])
      expect(elementorParts('builder', bad)).toBe('damaged');
  });

  it('reads settings saved as an empty list, and skips what isn’t an element', () => {
    const column = {
      elType: 'column',
      settings: [],
      elements: [
        { elType: 'widget', widgetType: 'button', settings: [] },
        { elType: 'widget', widgetType: 'button', settings: { text: 'Order', link: { url: 'https://shop.example/', is_external: 'on' } } }
      ]
    };
    expect(elementorParts('builder', JSON.stringify([{ elType: 'section', settings: [], elements: [null, 'x', 3, column] }]))).toEqual([
      {
        widgets: [
          { kind: 'button', button: { label: 'Click here', href: '', newTab: false } },
          { kind: 'button', button: { label: 'Order', href: 'https://shop.example/', newTab: true } }
        ]
      }
    ]);
  });

  it('leaves out what is past the deepest or most it reads, and says so', () => {
    let deep: unknown = widget('heading', { title: 'Too deep' });
    for (let i = 0; i < 40; i++) deep = container({}, deep);
    expect(elementorParts('builder', JSON.stringify([container({}, widget('heading', { title: 'Shallow' })), deep]))).toEqual([
      { widgets: [{ kind: 'text', title: '', html: '<h2>Shallow</h2>', autop: false }, { kind: 'more' }] }
    ]);
    const many = Array.from({ length: 500 }, (_, i) => container({}, widget('heading', { title: `H${i}` })));
    const parts = elementorParts('builder', JSON.stringify(many));
    expect(Array.isArray(parts) && parts[0]).toMatchObject({ widgets: expect.any(Array) });
    const widgets = (parts as Array<{ widgets: SoWidget[] }>)[0].widgets;
    expect(widgets.length).toBe(401);
    expect(widgets[400]).toEqual({ kind: 'more' });
  });

  it('keeps a backdrop’s hero only for a heading and plain words, never flattening a list into its lead', () => {
    const hero = (editor: string) =>
      elementorParts(
        'builder',
        JSON.stringify([
          section(
            { background_background: 'classic', background_image: OVEN },
            column(widget('heading', { title: 'Trail permit' }), widget('text-editor', { editor }))
          )
        ])
      );
    expect(hero('<p>Reserve a date.</p>')).toEqual([
      {
        widgets: [
          {
            kind: 'hero',
            frames: [{ html: '<h2>Trail permit</h2><p>Reserve a date.</p>', buttons: [], picture: { id: '50', url: OVEN.url, alt: '' } }]
          }
        ]
      }
    ]);
    expect(hero('<ol><li>Reserve a date.</li><li>Collect your permit.</li></ol>')).toEqual([
      {
        widgets: [
          { kind: 'text', title: '', html: '<h2>Trail permit</h2>', autop: false },
          { kind: 'text', title: '', html: '<ol><li>Reserve a date.</li><li>Collect your permit.</li></ol>', autop: true }
        ]
      }
    ]);
    // A linked heading keeps its link in the text, and a backdrop behind anything else is no hero.
    const linked = elementorParts(
      'builder',
      JSON.stringify([
        section(
          { background_background: 'classic', background_image: OVEN },
          column(widget('heading', { title: 'Trail permit', link: { url: 'https://old.example/visit/' } }))
        )
      ])
    );
    expect((linked as Array<{ widgets: SoWidget[] }>)[0].widgets.map((w) => w.kind)).toEqual(['text']);
    const pictured = elementorParts(
      'builder',
      JSON.stringify([
        section(
          { background_background: 'classic', background_image: OVEN },
          column(widget('heading', { title: 'Trail permit' }), widget('image', { image: ADA }))
        )
      ])
    );
    expect((pictured as Array<{ widgets: SoWidget[] }>)[0].widgets.map((w) => w.kind)).toEqual(['text', 'image']);
    // A backdrop gradient is never a picture of the page's.
    expect(
      elementorParts(
        'builder',
        JSON.stringify([section({ background_background: 'gradient', background_image: OVEN }, column(widget('heading', { title: 'Hi' })))])
      )
    ).toEqual([{ widgets: [{ kind: 'text', title: '', html: '<h2>Hi</h2>', autop: false }] }]);
  });

  it('reads hostile markup in time, and never lets a comment left open hide the widgets after it', () => {
    const started = Date.now();
    const angles = '<'.repeat(300_000);
    const parts = elementorParts(
      'builder',
      JSON.stringify([
        section(
          { background_background: 'classic', background_image: OVEN },
          column(
            widget('heading', { title: `${'<a'.repeat(300_000)}x`, link: { url: 'https://old.example/' } }),
            widget('text-editor', { editor: angles })
          )
        ),
        container({}, widget('icon-list', { icon_list: [{ text: '<a'.repeat(5000), link: { url: 'https://old.example/' } }] }))
      ])
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(Array.isArray(parts)).toBe(true);
    // A shortcode widget's plugin shortcodes are taken out in one read, however many brackets it holds.
    const bracketed = elementorWidget('shortcode', { shortcode: `[products]${'[x '.repeat(600_000)}` });
    expect(bracketed[0]).toEqual({ kind: 'unsupported', name: 'shortcode [products]' });
    // A hero's lead never reaches the heading reader unbounded.
    const plainHero = elementorParts(
      'builder',
      JSON.stringify([
        section(
          { background_background: 'classic', background_image: OVEN },
          column(
            widget('heading', { title: `${'<h2>'.repeat(50_000)}x`, header_size: 'p' }),
            widget('text-editor', { editor: '<'.repeat(300_000) })
          )
        )
      ])
    );
    expect((plainHero as Array<{ widgets: SoWidget[] }>)[0].widgets.map((w) => w.kind)).toEqual(['text', 'text']);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('never brings Elementor’s sample words for a field left as it was, and names a widget it can’t bring by its type', () => {
    expect(elementorWidget('heading', {})).toEqual([]);
    expect(elementorWidget('text-editor', {})).toEqual([]);
    expect(elementorWidget('icon-box', {})).toEqual([]);
    expect(elementorWidget('video', {})).toEqual([]);
    expect(elementorWidget('spacer', {})).toEqual([]);
    expect(elementorWidget('price-table', { heading: 'Plans' })).toEqual([{ kind: 'unsupported', name: 'price-table' }]);
    // A video of its own, or an address given in its place.
    expect(elementorWidget('video', { video_type: 'hosted', hosted_url: { id: 60, url: 'https://old.example/tour.mp4' } })).toEqual([
      { kind: 'video', title: '', url: 'https://old.example/tour.mp4', file: '60' }
    ]);
    expect(
      elementorWidget('video', { video_type: 'hosted', insert_url: 'yes', external_url: { url: 'https://cdn.example/tour.mp4' } })
    ).toEqual([{ kind: 'video', title: '', url: 'https://cdn.example/tour.mp4', file: '' }]);
    expect(elementorWidget('video', { video_type: 'vimeo', vimeo_url: 'https://vimeo.com/123' })).toEqual([
      { kind: 'video', title: '', url: 'https://vimeo.com/123', file: '' }
    ]);
    expect(elementorWidget('video', { video_type: 'videopress', hosted_url: { id: 61, url: 'https://old.example/v.mp4' } })).toEqual([
      { kind: 'video', title: '', url: 'https://old.example/v.mp4', file: '61' }
    ]);
    expect(elementorWidget('video', { video_type: 'constructor' })).toEqual([]);
    // A heading saved as a paragraph, an image box with only its picture, and a list item's marks.
    expect(elementorWidget('heading', { title: 'Small print', header_size: 'p' })).toEqual([
      { kind: 'text', title: '', html: '<p>Small print</p>', autop: false }
    ]);
    expect(elementorWidget('image-box', { image: ADA })).toMatchObject([
      { kind: 'features', items: [{ title: '', picture: { id: '51' } }], pictures: true }
    ]);
    expect(elementorWidget('icon-list', { icon_list: [{ text: '<strong>Open</strong> daily [audio]' }] })).toEqual([
      { kind: 'text', title: '', html: '<ul><li><strong>Open</strong> daily &#91;audio&#93;</li></ul>', autop: false }
    ]);
    expect(elementorWidget('heading', { title: 'Note', header_size: 'div' })).toEqual([
      { kind: 'text', title: '', html: '<p>Note</p>', autop: false }
    ]);
    expect(elementorWidget('heading', { title: 'Note', header_size: 'h4' })).toEqual([
      { kind: 'text', title: '', html: '<h4>Note</h4>', autop: false }
    ]);
    expect(elementorWidget('button', { text: 'Go', link: { url: 'https://shop.example/', is_external: 'yes' } })).toEqual([
      { kind: 'button', button: { label: 'Go', href: 'https://shop.example/', newTab: true } }
    ]);
    // A plugin's shortcode is named as left out, and the rest of the widget is brought without it.
    expect(elementorWidget('shortcode', { shortcode: '<p>Our range</p>[products limit="4"][recent_reviews][cart]' })).toEqual([
      { kind: 'unsupported', name: 'shortcode [products]' },
      { kind: 'unsupported', name: 'shortcode [cart]' },
      { kind: 'text', title: '', html: '<p>Our range</p>[recent_reviews]', autop: false }
    ]);
    // A layout with no widget in it at all brings its content.
    expect(elementorParts('builder', JSON.stringify([{ elType: 'widget' }]))).toBe('empty');
    expect(elementorParts('builder', JSON.stringify([container({}, widget('spacer'))]))).toBe('empty');
  });

  it('puts cards side by side together, never one a section can’t show with the rest', () => {
    const row = (...widgets: unknown[]) =>
      (elementorParts('builder', JSON.stringify([section({}, ...widgets.map((w) => column(w)))])) as Array<{ widgets: SoWidget[] }>)[0]
        .widgets;
    const testimonial = (quote: string, name: string) => widget('testimonial', { testimonial_content: quote, testimonial_name: name });
    expect(row(testimonial('Good.', 'Ada'), testimonial('Fine.', 'Ben')).map((w) => w.kind === 'testimonials' && w.items.length)).toEqual([
      2
    ]);
    expect(row(testimonial('Good.', 'Ada'), testimonial('<p><br></p>', 'Ben')).map((w) => w.kind)).toEqual([
      'testimonials',
      'testimonials'
    ]);
    expect(row(widget('image-box', { image: ADA, title_text: 'Ada' }), widget('image-box', { image: OVEN })).map((w) => w.kind)).toEqual([
      'features',
      'features'
    ]);
    expect(
      row(widget('icon-box', { title_text: 'One' }), widget('image-box', { title_text: 'Two', image: OVEN })).map((w) => w.kind)
    ).toEqual(['features', 'features']);
    expect(
      row(widget('icon-box', { title_text: 'One' }), widget('icon-box', { title_text: 'Two' })).map(
        (w) => w.kind === 'features' && w.items.length
      )
    ).toEqual([2]);
  });
});

describe('importing Elementor layouts from a WordPress export (#2491)', () => {
  it('fills a page’s section and column layout with the site’s own sections, never its content’s copy, and names what it can’t bring', async () => {
    const s = site();
    const source = await read(
      wxr(
        [
          entry('page', 20, 'Home bakery', 'home-bakery', COPY, elementor(sectionLayout())),
          entry('page', 21, 'Visit', 'visit', '<p>Find us.</p>'),
          ...ATTACHMENTS
        ],
        FILES
      ),
      s
    );
    const page = source.pages!.find((p) => p.title === 'Home bakery')!;
    expect(page.builder).toBe('Elementor');
    expect(page.notes).toContain(
      'Elementor widgets the import can’t bring were left out: “form”, “eael adv tabs”, “shortcode [products]”.'
    );
    const { plan, after } = commit(s, source);
    const visit = pageAt(after, '/visit/');
    const shown = sections(after, '/home-bakery/');
    expect(JSON.stringify(shown)).not.toContain('Copy Elementor keeps');
    // It opens with its hero, so it has no title section above it, and the hero's heading is the page's (#3653).
    expect(shown.map((x) => x.componentId)).toEqual([
      'hero.split',
      'features.grid',
      'faq.list',
      'testimonials.grid',
      'tabs.showcase',
      'media.video',
      'media.gallery',
      'features.alternating',
      'cta.banner',
      'content.text'
    ]);
    const [hero, features, faq, testimonials, tabs, video, picture, boxes, cta, embed] = shown;
    expect(hero.props).toMatchObject({
      heading: 'Fresh from the oven',
      headingLevel: 'h1',
      lead: 'Every morning.',
      primaryLabel: 'Visit us',
      primaryLink: { type: 'page', target: visit.id },
      image: { assetId: expect.stringMatching(/^a_el/), alt: 'The oven' }
    });
    expect(features.props).toMatchObject({
      heading: '',
      items: [
        {
          title: 'Organic',
          description: 'Flour from local mills.',
          linkLabel: 'Organic',
          link: { type: 'url', target: 'https://mills.example/', newTab: true }
        },
        { title: 'Slow', description: 'Long rests.', linkLabel: '', link: { type: 'none' } },
        { title: 'Fresh', description: '', linkLabel: '' }
      ]
    });
    // The heading above its questions heads them (#3654).
    expect(faq.props).toMatchObject({
      heading: 'Questions',
      items: [{ question: 'Do you deliver?', answer: [{ type: 'p', spans: [{ text: 'Within five miles.' }] }] }],
      structuredData: false
    });
    expect(testimonials.props).toMatchObject({
      items: [
        { quote: 'Best rye in town.', name: 'Ada', role: 'Neighbour', portrait: { assetId: expect.stringMatching(/^a_el/), alt: 'Ada' } },
        { quote: 'Worth the queue.', name: 'Ben', role: '' }
      ]
    });
    // Each tab's text kept whole, its link to the imported page.
    const tabItems = tabs.props.tabs as Array<{ label: string; copy: RichText }>;
    expect(tabItems.map((t) => [t.label, text(t.copy)])).toEqual([
      ['Bread', ['p:Sourdough and rye.']],
      ['Cakes', ['p:On Fridays.']]
    ]);
    expect((tabItems[0].copy[0] as { spans: unknown[] }).spans).toEqual([
      { text: 'Sourdough and ' },
      { text: 'rye', link: { type: 'page', target: visit.id } },
      { text: '.' }
    ]);
    expect(video.props).toMatchObject({ url: { url: 'https://www.youtube.com/watch?v=abc123def45' } });
    const oven = (hero.props.image as { assetId: string }).assetId;
    const ada = (testimonials.props.items as Array<{ portrait: { assetId: string } }>)[0].portrait.assetId;
    expect(oven).not.toBe(ada);
    // Its caption, or its picture's in the media library.
    expect(picture.props.images).toMatchObject([
      { image: { assetId: oven, alt: 'The oven' }, caption: 'Our oven' },
      { image: { assetId: ada, alt: 'Ada' }, caption: 'Ada at work' }
    ]);
    // Image boxes as rows, their pictures on alternate sides, a linked one's link its title's.
    expect(boxes.props).toMatchObject({
      items: [
        { title: 'Ada bakes', text: 'Since 1990.', image: { assetId: ada, alt: 'Ada' }, side: 'end', linkLabel: '' },
        {
          title: 'The oven',
          text: '',
          image: { assetId: oven, alt: 'The oven' },
          side: 'start',
          linkLabel: 'The oven',
          link: { type: 'page', target: visit.id }
        }
      ]
    });
    expect(text(embed.props.body as RichText)).toEqual(['p:https://old.example/menu/']);
    // Its backdrop is never brought as a picture of the page's.
    expect(cta.props).toMatchObject({
      heading: 'Hungry?',
      lead: 'Order ahead.',
      primaryLabel: 'Order',
      primaryLink: { type: 'url', target: 'https://shop.example/order' }
    });
    expect(plan.pages.find((p) => p.title === 'Home bakery')!.notes).toContain(
      'Elementor widgets the import can’t bring were left out: “form”, “eael adv tabs”, “shortcode [products]”.'
    );
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('brings a post’s flexbox and grid containers as clean text, its links and pictures kept', async () => {
    const s = site();
    const source = await read(
      wxr(
        [
          entry('post', 1, 'Our day', 'our-day', COPY, elementor(containerLayout())),
          entry('page', 21, 'Visit', 'visit', '<p>Find us.</p>'),
          ...ATTACHMENTS
        ],
        FILES
      ),
      s
    );
    const post = source.posts[0];
    expect(text(post.body)).toEqual([
      'h2:How we bake',
      'p:We start at four.',
      'p:The ovens are hot by five.',
      '[The oven]',
      'ul:Rye | Spelt',
      '[The oven]',
      '[Ada]',
      'h3:Gluten free?',
      'p:Not yet.',
      '---',
      'p:Click here'
    ]);
    expect(JSON.stringify(post.body)).not.toContain('Copy Elementor keeps');
    expect(post.notes.filter((n) => /Elementor/.test(n))).toEqual([]);
    const { after } = commit(s, source);
    const visit = pageAt(after, '/visit/');
    const story = Object.values(after.collections.posts.entries).find((e) => e.title === 'Our day')!;
    // Its heading's link, and its list's, go to the imported page; its emphasis stays.
    const list = (story.body as RichText).find((b) => b.type === 'ul') as { items: Array<Array<{ text: string; link?: unknown }>> };
    expect(list.items).toEqual([[{ text: 'Rye' }], [{ text: 'Spelt', link: { type: 'page', target: visit.id } }]]);
    expect((story.body as RichText)[0]).toMatchObject({
      type: 'h2',
      spans: expect.arrayContaining([expect.objectContaining({ text: 'bake', em: true, link: { type: 'page', target: visit.id } })])
    });
    expect(JSON.stringify(story.body)).toMatch(/"assetId":"a_el\d+"/);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('reads each widget alone, so a comment or quote one leaves open never takes the widgets after it', async () => {
    const s = site();
    const layout = [
      container(
        {},
        widget('html', { html: '<p title="Example <!-- literal">Before</p>' }),
        widget('heading', { title: 'Still here' }),
        widget('html', { html: '<p>Open<!-- never closed' }),
        widget('heading', { title: 'And here', header_size: 'h3' }),
        widget('html', { html: '<p class="unclosed>Quote' }),
        widget('text-editor', { editor: '<p>Last</p>' })
      )
    ];
    const source = await read(
      wxr([
        entry('post', 1, 'Open', 'open', COPY, elementor(layout)),
        entry('page', 20, 'Open page', 'open-page', COPY, elementor(layout))
      ]),
      s
    );
    for (const body of [source.posts[0].body, source.pages!.find((p) => p.title === 'Open page')!.body]) {
      expect(text(body)).toEqual(expect.arrayContaining(['h2:Still here', 'h3:And here', 'p:Last']));
      expect(text(body)[0]).toBe('p:Before');
    }
  });

  it('keeps tabs with footnotes in the page’s text, never a list of questions without them', async () => {
    const s = site();
    const layout = [
      container(
        {},
        widget('tabs', {
          tabs: [
            { tab_title: 'One', tab_content: '<p>First.</p><!-- wp:footnotes /-->' },
            { tab_title: 'Two', tab_content: '<p>Second.</p>' }
          ]
        })
      )
    ];
    const source = await read(wxr([entry('page', 20, 'Notes', 'notes', COPY, elementor(layout))]), s);
    expect(source.pages![0].widgets).toBeUndefined();
    expect(text(source.pages![0].body)).toEqual(expect.arrayContaining(['h3:One', 'p:First.', 'h3:Two', 'p:Second.']));
  });

  it('reads the content when the layout can’t be read, and says so; with no content either, the page is not brought as written', async () => {
    const s = site();
    const source = await read(
      wxr([
        entry('page', 20, 'Broken', 'broken', COPY, elementor('[{"elType":"section","elements":[')),
        entry(
          'post',
          1,
          'Broken post',
          'broken-post',
          COPY,
          elementor('[{"elType":"widget","widgetType":"heading","settings":{"title":"Hi"}')
        ),
        entry('page', 22, 'Empty', 'empty', '', elementor('[{"elType":'))
      ]),
      s
    );
    const note = 'Its Elementor layout could not be read: its text is the plain copy WordPress kept of it, without the layout’s sections.';
    const broken = source.pages!.find((p) => p.title === 'Broken')!;
    expect(text(broken.body)).toEqual(['h2:Copy Elementor keeps', 'p:Plain words.']);
    expect(broken.notes).toContain(note);
    expect(broken.draft).toBe(false);
    expect(text(source.posts[0].body)).toEqual(['h2:Copy Elementor keeps', 'p:Plain words.']);
    expect(source.posts[0].notes).toContain(note);
    const empty = source.pages!.find((p) => p.title === 'Empty')!;
    expect(empty).toMatchObject({ draft: true, draftReason: 'its text could not be read', body: [] });
  });

  it('reads the content of an item Elementor no longer edits, and prefers Elementor’s layout to a Page Builder one left behind', async () => {
    const s = site();
    const data = JSON.stringify([container({}, widget('heading', { title: 'From Elementor' }))]);
    const panels =
      'a:1:{s:7:"widgets";a:1:{i:0;a:2:{s:4:"text";s:16:"From PageBuilder";s:11:"panels_info";a:1:{s:5:"class";s:31:"SiteOrigin_Widget_Editor_Widget";}}}}';
    const source = await read(
      wxr([
        entry('post', 1, 'Classic again', 'classic-again', '<p>Written in WordPress.</p>', meta('_elementor_data', data)),
        entry('post', 2, 'Both', 'both', COPY, meta('panels_data', panels) + elementor(data)),
        entry('post', 3, 'Page Builder', 'page-builder', COPY, meta('panels_data', panels)),
        // An Elementor layout emptied out, or damaged: its content, never the Page Builder layout left from before.
        entry('post', 4, 'Emptied', 'emptied', COPY, meta('panels_data', panels) + elementor('[]')),
        entry('post', 5, 'Damaged', 'damaged', COPY, meta('panels_data', panels) + elementor('[{'))
      ]),
      s
    );
    const body = (title: string) => text(source.posts.find((p) => p.title === title)!.body);
    expect(body('Classic again')).toEqual(['p:Written in WordPress.']);
    expect(body('Page Builder')).toEqual(['p:From PageBuilder']);
    expect(body('Both')).toEqual(['h2:From Elementor']);
    expect(body('Emptied')).toEqual(['h2:Copy Elementor keeps', 'p:Plain words.']);
    expect(body('Damaged')).toEqual(['h2:Copy Elementor keeps', 'p:Plain words.']);
  });
});

describe('a heading above a section of its own in an Elementor container (#3654)', () => {
  const heading = (title: string, header_size = 'h2') => widget('heading', { title, header_size });
  const GALLERY = () => widget('image-gallery', { wp_gallery: [OVEN, ADA] });
  const VIDEO = () => widget('video', { youtube_url: 'https://www.youtube.com/watch?v=abc123def45' });
  const QUESTIONS = (type: string) => widget(type, { tabs: [{ tab_title: 'Do you deliver?', tab_content: '<p>Within five miles.</p>' }] });
  const TABS = () =>
    widget('tabs', {
      tabs: [
        { tab_title: 'Bread', tab_content: '<p>Sourdough.</p>' },
        { tab_title: 'Cakes', tab_content: '<p>On Fridays.</p>' }
      ]
    });
  /** The sections a page laid out as `layout` comes in as, below its introduction. */
  const imported = async (layout: unknown[], files = FILES) => {
    const s = site();
    const source = await read(wxr([entry('page', 20, 'Clinic', 'clinic', COPY, elementor(layout)), ...ATTACHMENTS], files), s);
    const { after } = commit(s, source);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    return sections(after, '/clinic/').slice(1);
  };

  it('heads the gallery under it, never a text section of the heading alone', async () => {
    const shown = await imported([container({}, heading('Inside the clinic'), GALLERY())]);
    expect(shown.map((x) => x.componentId)).toEqual(['media.gallery']);
    expect(shown[0].props).toMatchObject({
      heading: 'Inside the clinic',
      images: [{ image: { alt: 'The oven' } }, { image: { alt: 'Ada' } }]
    });
  });

  it('heads the video, the questions of an accordion or a toggle, and the tabs under it', async () => {
    const shown = await imported([
      container({}, heading('Watch us <code>bake</code>'), VIDEO()),
      container({}, heading('Questions', 'h3'), QUESTIONS('accordion')),
      container({}, heading('More questions'), QUESTIONS('toggle')),
      container({}, heading('What we make'), TABS())
    ]);
    expect(shown.map((x) => [x.componentId, x.props.heading])).toEqual([
      ['media.video', 'Watch us bake'],
      ['faq.list', 'Questions'],
      ['faq.list', 'More questions'],
      ['tabs.showcase', 'What we make']
    ]);
    // Its words head the section; the player's own title is not them.
    expect(shown[0].props).toMatchObject({ title: '', url: { url: 'https://www.youtube.com/watch?v=abc123def45' } });
  });

  it('heads galleries one after another each with its own, and an update with the same export leaves the page as it is', async () => {
    const s = site();
    const layout = [
      container({}, heading('The rooms'), GALLERY()),
      container({}, heading('The staff'), GALLERY()),
      container({}, widget('text-editor', { editor: '<p>Middle.</p>' })),
      container({}, heading('The garden'), GALLERY()),
      container({}, widget('text-editor', { editor: '<p>End.</p>' }))
    ];
    const file = wxr([entry('page', 20, 'Clinic', 'clinic', COPY, elementor(layout)), ...ATTACHMENTS], FILES);
    const { after } = commit(s, await read(file, s));
    const shown = sections(after, '/clinic/').slice(1);
    expect(shown.map((x) => [x.componentId, x.props.heading])).toEqual([
      ['media.gallery', 'The rooms'],
      ['media.gallery', 'The staff'],
      ['content.text', ''],
      ['media.gallery', 'The garden'],
      ['content.text', '']
    ]);
    const { after: again } = commit(after, await read(file, after), 'update');
    expect(sections(again, '/clinic/')).toEqual(sections(after, '/clinic/'));
  });

  it('keeps a heading with text between it and the gallery over that text, as before', async () => {
    const shown = await imported([
      container({}, heading('Inside the clinic'), widget('text-editor', { editor: '<p>Our rooms.</p>' }), GALLERY())
    ]);
    expect(shown.map((x) => x.componentId)).toEqual(['content.text', 'media.gallery']);
    expect(shown[0].props.heading).toBe('Inside the clinic');
    expect(text(shown[0].props.body as RichText)).toEqual(['p:Our rooms.']);
    expect(shown[1].props.heading).toBe('');
  });

  it('keeps the heading in the text with a gallery whose pictures were not found, or a widget in another container', async () => {
    expect(await imported([container({}, heading('Inside the clinic'), GALLERY())], [])).toMatchObject([
      { componentId: 'content.text', props: { heading: 'Inside the clinic' } }
    ]);
    const shown = await imported([container({}, heading('Watch us bake')), container({}, VIDEO())]);
    expect(shown.map((x) => [x.componentId, x.props.heading])).toEqual([
      ['content.text', 'Watch us bake'],
      ['media.video', '']
    ]);
  });

  it('keeps in the text a heading that links somewhere, one with a spacer under it, and one over a video the text holds', async () => {
    const shown = await imported([
      container({}, widget('heading', { title: 'Inside the clinic', link: { url: 'https://old.example/clinic/' } }), GALLERY()),
      container({}, heading('Watch us bake'), widget('spacer'), VIDEO()),
      container(
        {},
        heading('Our clip'),
        widget('video', { video_type: 'hosted', insert_url: 'yes', external_url: { url: 'http://old.example/clip.mp4' } })
      )
    ]);
    expect(shown.map((x) => [x.componentId, x.props.heading])).toEqual([
      ['content.text', 'Inside the clinic'],
      ['media.gallery', ''],
      ['content.text', 'Watch us bake'],
      ['media.video', ''],
      ['content.text', 'Our clip']
    ]);
    expect(text(shown[4].props.body as RichText)).toEqual(['p:http://old.example/clip.mp4']);
  });

  it('heads only a widget beside it in its own element, and never with a heading a section can’t hold', async () => {
    const shown = await imported([
      container({}, container({}, heading('Watch us bake')), VIDEO()),
      container({}, widget('heading', { title: 'Watch us bake', header_size: 'p' }), VIDEO()),
      container({}, widget('heading', { title: 'Our <img src="https://old.example/logo.png"> clinic' }), QUESTIONS('accordion'))
    ]);
    expect(shown.map((x) => [x.componentId, x.props.heading])).toEqual([
      ['content.text', 'Watch us bake'],
      ['media.video', ''],
      ['content.text', ''],
      ['media.video', ''],
      // As the text has a heading with a picture in it: never the questions' heading.
      ['content.text', 'Our'],
      ['content.text', 'clinic'],
      ['faq.list', '']
    ]);
    expect(text(shown[2].props.body as RichText)).toEqual(['p:Watch us bake']);
  });

  it('keeps the heading over a video the export has no file for, and the pictures under a heading left open', async () => {
    const s = site();
    const layout = [
      container({}, heading('Our clip'), widget('video', { video_type: 'hosted', hosted_url: { id: 999 } })),
      container({}, widget('heading', { title: 'Tour<!--' }), GALLERY()),
      container({}, widget('heading', { title: "Tour<span title='open>" }), GALLERY())
    ];
    const source = await read(wxr([entry('post', 1, 'Clinic', 'clinic', COPY, elementor(layout)), ...ATTACHMENTS], FILES), s);
    expect(text(source.posts[0].body)).toEqual(expect.arrayContaining(['h2:Our clip', '[The oven]', '[Ada]']));
    expect(text(source.posts[0].body).filter((b) => b === '[The oven]')).toHaveLength(2);
  });

  it('keeps the heading as it was in a post’s text', async () => {
    const s = site();
    const layout = [
      container({}, heading('Inside the clinic', 'h3'), GALLERY()),
      container({}, heading('Questions', 'h4'), QUESTIONS('accordion')),
      container({}, heading('Watch us bake'), VIDEO())
    ];
    const source = await read(wxr([entry('post', 1, 'Clinic', 'clinic', COPY, elementor(layout)), ...ATTACHMENTS], FILES), s);
    expect(text(source.posts[0].body).slice(0, 7)).toEqual([
      'h3:Inside the clinic',
      '[The oven]',
      '[Ada]',
      'h4:Questions',
      'h3:Do you deliver?',
      'p:Within five miles.',
      'h2:Watch us bake'
    ]);
  });
});
