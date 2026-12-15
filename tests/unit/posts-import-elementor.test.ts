/**
 * Elementor layouts in a WordPress export (#2491): `_elementor_data` read into a post's text, and into sections of the
 * site's design on a page, in place of the plain copy Elementor keeps in the post's content.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { validateState } from '@pipeline/validate';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { knownPosts, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import {
  elementorDevices,
  elementorParts,
  elementorSettingsKept,
  elementorWidget,
  GLOBAL_CLASSES_NOTE
} from '../../src/main/posts-import/elementor';
import { keptSiteHeader, wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { folderLookup } from '../../src/main/posts-import/pictures';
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
/**
 * The copy Elementor writes of `layout` into the item's text each time it saves it (#6319): every word the layout holds,
 * a button's label it leaves at its default among them, after words `COPY` stands for that the import never brings.
 */
const copyOf = (layout: unknown) => {
  const words: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') words.push(v);
    else if (v && typeof v === 'object') {
      const o = v as { widgetType?: unknown; settings?: { text?: unknown } };
      if (o.widgetType === 'button' && o.settings?.text === undefined) words.push('Click here');
      Object.values(v).forEach(walk);
    }
  };
  walk(layout);
  return `${COPY}<p>${words.join(' ')}</p>`;
};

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

  it('heads each panel of a nested widget with its label, in order, and flags a pairing it can’t be sure of (#6168)', () => {
    const panel = (words: string) => container({}, widget('text-editor', { editor: words }));
    const nested = (type: string, settings: Record<string, unknown>, ...panels: unknown[]) => {
      const layout = [container({}, { ...widget(type, settings), elements: panels })];
      const [part] = elementorParts('builder', JSON.stringify(layout)) as Array<{ widgets: SoWidget[]; notes?: string[] }>;
      return { read: part.widgets.map((w) => (w.kind === 'text' ? w.title || w.html : w.kind)), notes: part.notes };
    };
    // Elementor's own numbered labels, which it doesn't save.
    expect(nested('nested-tabs', {}, panel('A'), panel('B'), panel('C'))).toEqual({
      read: ['Tab #1', 'A', 'Tab #2', 'B', 'Tab #3', 'C'],
      notes: ['Its nested tabs are shown one after another, each under its label.']
    });
    expect(nested('nested-accordion', { items: [{ item_title: 'Parking' }, { item_title: '' }] }, panel('A'), panel('B'))).toEqual({
      read: ['Parking', 'A', 'Item #2', 'B'],
      notes: [
        'The items of its nested accordion are shown one after another, each under its label.',
        'An accordion item had no label: it is headed with its number.'
      ]
    });
    expect(nested('nested-tabs', { tabs: [{ tab_title: 'One' }] }, panel('A'), panel('B'))).toEqual({
      read: ['One', 'A', 'Tab #2', 'B'],
      notes: [
        'Its nested tabs are shown one after another, each under its label.',
        'Check which label heads which content in its nested tabs: it has 1 label for 2 panels.'
      ]
    });
    // A label with nothing under it would head what follows: it is named instead. An empty slot takes no label.
    expect(nested('nested-tabs', { tabs: [{ tab_title: 'One' }, { tab_title: 'Two' }] }, null, panel('A'), container({}))).toEqual({
      read: ['One', 'A'],
      notes: [
        'Its nested tabs are shown one after another, each under its label.',
        'Labels in its nested tabs with nothing under them were left out: “Two”.'
      ]
    });
    expect(nested('nested-tabs', { tabs: [{ tab_title: 'One' }, { tab_title: 'Two' }] }, panel('A'))).toEqual({
      read: ['One', 'A'],
      notes: [
        'Its nested tabs are shown one after another, each under its label.',
        'Check which label heads which content in its nested tabs: it has 2 labels for 1 panel.',
        'Labels in its nested tabs with nothing under them were left out: “Two”.'
      ]
    });
    // Nor does an editor holding only space take one.
    expect(nested('nested-tabs', { tabs: [{ tab_title: 'One' }, { tab_title: 'Two' }] }, panel('A'), panel('<p>&nbsp;</p>')).read).toEqual([
      'One',
      'A',
      '<p>&nbsp;</p>'
    ]);
    // A card after the tabs never joins the last panel's cards, under its label.
    const box = (title_text: string) => widget('icon-box', { title_text });
    const outside = [
      container({}, { ...widget('nested-tabs', { tabs: [{ tab_title: 'One' }] }), elements: [container({}, box('In'))] }, box('Out'))
    ];
    expect((elementorParts('builder', JSON.stringify(outside)) as Array<{ widgets: SoWidget[] }>)[0].widgets).toHaveLength(3);
    // Nor do cards after tabs inside a panel join the cards of the inner panel.
    const tabs = (...elements: unknown[]) => ({ ...widget('nested-tabs', { tabs: [{ tab_title: 'T' }] }), elements });
    const within = [container({}, tabs(container({}, tabs(container({}, box('In'))), box('After'))))];
    expect((elementorParts('builder', JSON.stringify(within)) as Array<{ widgets: SoWidget[] }>)[0].widgets).toHaveLength(4);
    // What a linked container in a panel claimed stays its own: the one around the tabs never links it too.
    const to = (name: string) => ({ html_tag: 'a', link: { url: `https://${name}.example/` } });
    const inner = container(to('inner'), widget('heading', { title: 'A' }), widget('heading', { title: 'B' }));
    const around = [container(to('outer'), { ...widget('nested-tabs', { tabs: [{ tab_title: 'One' }] }), elements: [inner] })];
    const linked = JSON.stringify((elementorParts('builder', JSON.stringify(around)) as Array<{ widgets: SoWidget[] }>)[0].widgets);
    expect(linked).toContain('https://inner.example/');
    expect(linked).not.toContain('https://outer.example/');
    // A blank label is said beside a mismatch too.
    expect(nested('nested-tabs', { tabs: [{ tab_title: '' }] }, panel('A'), panel('B')).notes).toContain(
      'A tab had no label: it is headed with its number.'
    );
    // More labels past the panels than one call takes arguments are named, never an import that fails.
    expect(nested('nested-tabs', { tabs: Array(200_000).fill({ tab_title: 'x' }) }, panel('A')).notes).toContainEqual(
      expect.stringContaining('“x” and 199989 more.')
    );
    // Every label counted and used, however many.
    const many = Array.from({ length: 61 }, (_, i) => `T${i}`);
    const all = nested('nested-tabs', { tabs: many.map((tab_title) => ({ tab_title })) }, ...many.map((t) => panel(`in ${t}`)));
    expect(all.read.slice(-2)).toEqual(['T60', 'in T60']);
    expect(all.notes).toHaveLength(1);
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
  it('keeps a nested panel’s own heading and widgets under its label, however many panels there are (#6168)', async () => {
    const tabs = Array.from({ length: 10 }, (_, i) => ({ tab_title: `Day ${i}` }));
    const panels = tabs.map((_, i) =>
      container(
        {},
        widget('heading', { title: `Hours ${i}`, header_size: `h${(i % 3) + 1}` }),
        widget('call-to-action', { title: `Book ${i}`, description: 'Ahead.' })
      )
    );
    const layout = [container({}, { ...widget('nested-tabs', { tabs: [...tabs, { tab_title: 'Spare' }] }), elements: panels })];
    const s = site();
    const source = await read(wxr([entry('page', 91, 'Week', 'week', copyOf(layout), elementor(layout))]), s);
    expect(source.pages![0].notes).toEqual([
      'Its nested tabs are shown one after another, each under its label.',
      'Check which label heads which content in its nested tabs: it has 11 labels for 10 panels.',
      'Labels in its nested tabs with nothing under them were left out: “Spare”.'
    ]);
    const { plan, after } = commit(s, source);
    expect(plan.pages[0].notes.join(' ')).not.toContain('longer than a page holds');
    const shown = sections(after, '/week/');
    const body = shown.flatMap((x) =>
      x.componentId === 'content.text' ? text(x.props.body as RichText) : [`[${x.props.heading as string}]`]
    );
    expect(shown.filter((x) => x.componentId === 'cta.banner')).toHaveLength(4);
    expect(body.filter((b) => b.startsWith('h3:'))).toEqual(tabs.map((t) => `h3:${t.tab_title}`));
    expect(body.slice(0, 4)).toEqual(['[Week]', 'h3:Day 0', 'h4:Hours 0', '[Book 0]']);
    expect(body.slice(-3)).toEqual(['h4:Hours 9', 'h4:Book 9', 'p:Ahead.']);
  });

  it('keeps the portrait of a testimonial in a later nested panel, in a section of its own (#6168)', async () => {
    const call = (i: number) => container({}, widget('call-to-action', { title: `Book ${i}`, description: 'Ahead.' }));
    const quote = widget('testimonial', { testimonial_content: 'Good.', testimonial_name: 'Ada', testimonial_image: ADA });
    const panels = [call(1), call(2), call(3), call(4), container({}, quote)];
    const layout = [container({}, { ...widget('nested-tabs', {}), elements: panels })];
    const s = site();
    const source = await read(wxr([entry('page', 92, 'Praise', 'praise', COPY, elementor(layout)), ...ATTACHMENTS], FILES), s);
    const { after } = commit(s, source);
    const shown = sections(after, '/praise/');
    const grid = shown.find((x) => x.componentId === 'testimonials.grid')!;
    expect(grid.props).toMatchObject({ items: [{ name: 'Ada', portrait: { assetId: expect.stringMatching(/^a_el/) } }] });
  });

  it('keeps each nested tab’s label above its own content, so two tabs’ instructions stay apart (#6168)', async () => {
    const panel = (words: string) => container({}, widget('text-editor', { editor: `<p>${words}</p>` }));
    const layout = [
      container({}, widget('heading', { title: 'Check-in times' }), {
        ...widget('nested-tabs', { tabs: [{ tab_title: 'Weekday check-in' }, { tab_title: 'Weekend check-in' }] }),
        elements: [panel('Arrive between 15:00 and 18:00.'), panel('Arrive between 12:00 and 14:00.')]
      })
    ];
    const s = site();
    const source = await read(wxr([entry('page', 90, 'Arrival', 'arrival', copyOf(layout), elementor(layout))]), s);
    expect(source.pages![0].notes).toEqual(['Its nested tabs are shown one after another, each under its label.']);
    const { after } = commit(s, source);
    const shown = sections(after, '/arrival/').filter((x) => x.componentId === 'content.text');
    expect(shown.map((x) => x.props.heading)).toEqual(['Check-in times']);
    expect(shown.flatMap((x) => text(x.props.body as RichText))).toEqual([
      'h3:Weekday check-in',
      'p:Arrive between 15:00 and 18:00.',
      'h3:Weekend check-in',
      'p:Arrive between 12:00 and 14:00.'
    ]);
  });

  it('records the shortcode a heading loses to the video section it leads (#5797)', async () => {
    const row = section(
      {},
      column(
        widget('heading', { title: 'Watch us bake [bake_timer id="3"]' }),
        widget('video', { video_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
      )
    );
    const source = await read(wxr([entry('page', 20, 'Home bakery', 'home-bakery', COPY, elementor([row]))], FILES), site());
    expect(source.pages![0].widgets).toHaveLength(1);
    expect(source.pages![0].migration?.shortcodes).toEqual(['bake_timer']);
  });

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
    // The plugin's shortcode is in the migration record too, for its author to replace (#5797).
    expect(page.migration?.shortcodes).toEqual(['products']);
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
          entry('post', 1, 'Our day', 'our-day', copyOf(containerLayout()), elementor(containerLayout())),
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

describe('Elementor content hidden on every device (#6166)', () => {
  const LEFT_OUT = 'Content its Elementor layout hides on every screen size was left out, as WordPress never shows it.';
  const GUESSED =
    'Content its Elementor layout hides on desktop, tablet and mobile was left out. The export doesn’t say which Elementor kit the site uses, which says whether it added other screen sizes (laptop, widescreen or an extra tablet or mobile size): if it did, check none of it shows there.';
  const SOME_SIZES =
    'Some of its Elementor layout was shown only on some screen sizes, and is brought for every size: check which of it to keep before publishing.';
  const HIDDEN = { hide_desktop: 'hidden-desktop', hide_tablet: 'hidden-tablet', hide_mobile: 'hidden-mobile' };
  const count = (notes: string[], note: string) => notes.filter((n) => n === note).length;
  const texts = (parts: ReturnType<typeof elementorParts>) =>
    Array.isArray(parts)
      ? parts.flatMap((p) => ('widgets' in p ? p.widgets.map((w) => (w.kind === 'text' ? w.html : w.kind)) : []))
      : parts;
  const flags = (parts: ReturnType<typeof elementorParts>) =>
    Array.isArray(parts) && 'widgets' in parts[0] ? { hidden: !!parts[0].hidden, someDevices: !!parts[0].someDevices } : null;
  const layout = (...elements: unknown[]) => elementorParts('builder', JSON.stringify(elements));
  /** A kit as Elementor saves it: its template type, and its settings in PHP's serialized form. */
  const kit = (postId: number, sizes?: string[]) =>
    entry(
      'elementor_library',
      postId,
      'Default Kit',
      `default-kit-${postId}`,
      '',
      meta('_elementor_template_type', 'kit') +
        meta(
          '_elementor_page_settings',
          sizes
            ? `a:1:{s:18:"active_breakpoints";a:${sizes.length}:{${sizes.map((x, i) => `i:${i};s:${`viewport_${x}`.length}:"viewport_${x}";`).join('')}}}`
            : 'a:0:{}'
        )
    );
  const offers = () => [
    container({}, widget('heading', { title: 'May offer' }), widget('text-editor', { editor: '<p>65% off in May.</p>' })),
    container(
      HIDDEN,
      widget('heading', { title: 'Winter 2023 clearance' }),
      widget('button', { text: 'Book with SUNNY21', link: { url: 'https://old.example/book?code=SUNNY21' } })
    ),
    container(
      {},
      widget('text-editor', { editor: '<p>Two free nights.</p>', ...HIDDEN }),
      widget('text-editor', { editor: '<p>Book soon.</p>' })
    )
  ];

  it('leaves out an element hidden on desktop, tablet and mobile, and everything inside it', async () => {
    const s = site();
    const source = await read(wxr([entry('post', 1, 'Offers', 'offers', COPY, elementor(offers()))]), s);
    const post = source.posts[0];
    expect(text(post.body)).toEqual(['h2:May offer', 'p:65% off in May.', 'p:Book soon.']);
    expect(JSON.stringify(post.body)).not.toMatch(/Winter 2023|SUNNY21|free nights/);
    expect([count(post.notes, GUESSED), count(post.notes, LEFT_OUT), count(post.notes, SOME_SIZES)]).toEqual([1, 0, 0]);
  });

  it('leaves out what the elements it is in hide on some sizes and it hides on the rest, however deep', () => {
    const parts = layout(
      section(
        { hide_desktop: 'hidden-desktop' },
        column({
          ...widget('nested-tabs', { hide_tablet: 'hidden-tablet' }),
          elements: [widget('text-editor', { editor: '<p>Retired.</p>', hide_mobile: 'hidden-mobile' })]
        })
      ),
      container({}, widget('text-editor', { editor: '<p>Shown.</p>' }))
    );
    // The tabs, shown on phones, hold nothing that is: their labels are named, never heading what follows (#6168).
    expect(texts(parts)).toEqual(['<p>Shown.</p>']);
    expect(JSON.stringify(parts)).toContain('with nothing under them were left out: “Tab #1”');
    expect(flags(parts)).toEqual({ hidden: true, someDevices: false });
  });

  it('hides nothing by a switch saved off, or with a value Elementor never saves for it', () => {
    for (const settings of [{ hide_desktop: '' }, { hide_mobile: 'yes' }, { hide_tablet: 'hidden-mobile' }, { hide_desktop: true }]) {
      const parts = layout(container({ ...HIDDEN, ...settings }, widget('heading', { title: 'Kept' })));
      expect(texts(parts)).toEqual(['<h2>Kept</h2>']);
      expect(flags(parts)).toEqual({ hidden: false, someDevices: true });
    }
    const shown = layout(container({ hide_desktop: '', hide_mobile: 'yes' }, widget('heading', { title: 'Kept' })));
    expect(flags(shown)).toEqual({ hidden: false, someDevices: false });
  });

  it('says both when it leaves out one element and brings another shown on some sizes, never for a widget it can’t bring', () => {
    const parts = layout(
      container({}, widget('text-editor', { editor: '<p>Mobile only.</p>', hide_desktop: 'hidden-desktop', hide_tablet: 'hidden-tablet' })),
      container(HIDDEN, widget('heading', { title: 'Gone' }))
    );
    expect(flags(parts)).toEqual({ hidden: true, someDevices: true });
    const unbrought = layout(
      container({ hide_mobile: 'hidden-mobile' }, widget('form', {})),
      container({}, widget('heading', { title: 'Hi' }))
    );
    expect(texts(unbrought)).toEqual(['unsupported', '<h2>Hi</h2>']);
    expect(flags(unbrought)).toEqual({ hidden: false, someDevices: false });
  });

  it('without a kit, goes by desktop, tablet and mobile alone, whatever switches the layout has, and says they were guessed', () => {
    const parts = layout(
      container(HIDDEN, widget('heading', { title: 'Gone' })),
      container({ hide_laptop: '', hide_widescreen: 'hidden-widescreen' }, widget('heading', { title: 'Everywhere' }))
    );
    expect(texts(parts)).toEqual(['<h2>Everywhere</h2>']);
    expect(parts).toMatchObject([{ hidden: true, sizesGuessed: true }]);
    expect(elementorParts('builder', JSON.stringify([container(HIDDEN, widget('heading', { title: 'Gone' }))]), 0b111)).toEqual([
      { widgets: [], hidden: true }
    ]);
  });

  it('says content a layout hides on a size beyond the three is brought for every size, when the sizes are guessed', () => {
    const laptop = [container({ hide_laptop: 'hidden-laptop' }, widget('heading', { title: 'Not on laptops' }))];
    expect(flags(layout(...laptop))).toEqual({ hidden: false, someDevices: true });
    expect(flags(elementorParts('builder', JSON.stringify(laptop), 0b111))).toEqual({ hidden: false, someDevices: false });
    expect(flags(elementorParts('builder', JSON.stringify(laptop), 0b10111))).toEqual({ hidden: false, someDevices: true });
  });

  it('leaves out what an Elementor 4 element’s own styles hide on every size, as smaller sizes take it from larger', () => {
    const display = (...at: Array<[string, string]>) => ({
      id: id(),
      elType: 'e-flexbox',
      settings: { classes: { $$type: 'classes', value: ['e-1-local'] } },
      styles: {
        'e-1-local': {
          id: 'e-1-local',
          label: 'local',
          type: 'class',
          variants: at.map(([breakpoint, value]) => ({
            meta: { breakpoint, state: null },
            props: { display: { $$type: 'string', value } }
          }))
        }
      }
    });
    const holding = (el: object, title: string) => ({ ...el, elements: [widget('heading', { title })] });
    const parts = layout(
      holding(display(['desktop', 'none']), 'Gone everywhere'),
      holding(display(['desktop', 'none'], ['mobile', 'flex']), 'On phones'),
      holding(display(['tablet', 'none']), 'Big screens only')
    );
    expect(texts(parts)).toEqual(['<h2>On phones</h2>', '<h2>Big screens only</h2>']);
    expect(flags(parts)).toMatchObject({ hidden: true, someDevices: true });
    // Alone, it leaves a layout that shows nothing, never one that can't be read.
    expect(layout(holding(display(['desktop', 'none']), 'Gone'))).toEqual([{ widgets: [], hidden: true, sizesGuessed: true }]);
    // A size the site doesn't show sets nothing the others take; one it shows does.
    const laptop = JSON.stringify([holding(display(['desktop', 'none'], ['laptop', 'flex']), 'Laptops down')]);
    expect(elementorParts('builder', laptop, 0b111)).toEqual([{ widgets: [], hidden: true }]);
    expect(texts(elementorParts('builder', laptop, 0b10111))).toEqual(['<h2>Laptops down</h2>']);
    // A display switched off sets nothing.
    const off = display(['desktop', 'none'], ['mobile', 'flex']);
    (off.styles['e-1-local'].variants[1].props.display as Record<string, unknown>).disabled = true;
    expect(texts(layout(holding(off, 'Gone')))).toEqual([]);
    // Its own styles win over a global class beside them wherever they set a display, as Elementor writes them after it.
    const withGlobal = (...at: Array<[string, string]>) => {
      const el = display(...at);
      el.settings.classes.value.push('g-123');
      return el;
    };
    expect(texts(layout(holding(withGlobal(['desktop', 'none']), 'Gone')))).toEqual([]);
    // Where they leave the display unset, the global class may hide it: brought, and the item says so once.
    const kept = layout(holding(withGlobal(['tablet', 'none']), 'Maybe'));
    expect(texts(kept)).toEqual(['<h2>Maybe</h2>']);
    expect(flags(kept)).toEqual({ hidden: false, someDevices: true });
    expect(kept).toMatchObject([{ notes: [GLOBAL_CLASSES_NOTE] }]);
    // A global class alone, which the import can't read, may hide it: brought, and said once for the item.
    const classed = { id: id(), elType: 'e-div-block', settings: { classes: { $$type: 'classes', value: ['g-123'] } }, styles: {} };
    const named = layout(holding(classed, 'Classed'), holding({ ...classed, id: id() }, 'Classed too'));
    expect(texts(named)).toEqual(['<h2>Classed</h2>', '<h2>Classed too</h2>']);
    expect(named).toMatchObject([{ notes: [expect.stringMatching(/global classes, which the import doesn’t read/)] }]);
    // Its own classes are read, and say nothing of the kind.
    expect(layout(holding(display(['tablet', 'flex']), 'Local'))).not.toMatchObject([{ notes: expect.anything() }]);
    // A style its classes don't name isn't one it has.
    const unnamed = display(['desktop', 'flex']);
    (unnamed.styles as Record<string, unknown>)['e-2-local'] = {
      id: 'e-2-local',
      type: 'class',
      variants: [{ meta: { breakpoint: 'desktop', state: null }, props: { display: { $$type: 'string', value: 'none' } } }]
    };
    expect(texts(layout(holding(unnamed, 'Shown')))).toEqual(['<h2>Shown</h2>']);
    // Every variant is read, however many: the last to set a size's display sets it.
    const flexes = Array.from({ length: 60 }, (): [string, string] => ['desktop', 'flex']);
    expect(texts(layout(holding(display(['desktop', 'none'], ...flexes), 'Shown again')))).toEqual(['<h2>Shown again</h2>']);
    expect(texts(layout(holding(display(...flexes, ['desktop', 'none']), 'Hidden last')))).toEqual([]);
    // A class named over and over is read once.
    const repeated = display(...Array.from({ length: 5000 }, (): [string, string] => ['desktop', 'flex']));
    repeated.settings.classes.value = Array.from({ length: 100_000 }, () => 'e-1-local');
    expect(texts(layout(holding(repeated, 'Named often')))).toEqual(['<h2>Named often</h2>']);
    // A variant naming no size, or an empty one, is desktop's.
    for (const breakpoint of [undefined, '']) {
      const bare = display(['desktop', 'none']);
      (bare.styles['e-1-local'].variants[0].meta as { breakpoint?: string }).breakpoint = breakpoint;
      expect(texts(layout(holding(bare, 'Gone')))).toEqual([]);
    }
    // With the sizes guessed, one hidden on a laptop alone is said to be for some sizes.
    expect(flags(layout(holding(display(['laptop', 'none']), 'Not on laptops')))).toEqual({ hidden: false, someDevices: true });
    // An element with no type that hides everything it holds leaves a layout that shows nothing.
    const untyped = { ...holding(display(['desktop', 'none']), 'Gone'), elType: undefined };
    expect(layout(untyped)).toMatchObject([{ widgets: [], hidden: true }]);
    // A layout that can't be read with a display none in it is never brought from its copy.
    expect(elementorParts('builder', `${JSON.stringify([holding(display(['desktop', 'none']), 'Gone')]).slice(0, -2)}`)).toBe('hiding');
    // A display set for a hover hides nothing.
    const hover = {
      ...display(['desktop', 'none']),
      styles: { a: { variants: [{ meta: { breakpoint: 'desktop', state: 'hover' }, props: { display: { value: 'none' } } }] } }
    };
    expect(texts(layout(holding(hover, 'Kept')))).toEqual(['<h2>Kept</h2>']);
  });

  it('reads the sizes a site shows from its Elementor kit, as Elementor finds them', () => {
    const settings = (sizes: string[]) =>
      `a:1:{s:18:"active_breakpoints";a:${sizes.length}:{${sizes.map((x, i) => `i:${i};s:${x.length}:"${x}";`).join('')}}}`;
    const kit = (id: string, sizes?: string[], status = 'publish') => ({ id, status, settings: sizes ? settings(sizes) : undefined });
    const opts = (o: Record<string, string>) => new Map(Object.entries(o));
    expect(elementorDevices([])).toBeUndefined();
    // An export names no active kit: its only published one, never a draft or one of two.
    expect(elementorDevices([kit('1'), kit('2')])).toBeUndefined();
    expect(elementorDevices([kit('1', ['viewport_laptop'], 'draft'), kit('2')])).toBe(0b111);
    expect(elementorDevices([kit('1')])).toBe(0b111);
    // A database that names no active kit: Elementor shows the three, whatever kits it holds.
    expect(elementorDevices([kit('1', ['viewport_laptop'])], opts({}))).toBe(0b111);
    expect(elementorDevices([], opts({}))).toBe(0b111);
    // Desktop, tablet and mobile always, whatever the list leaves out.
    expect(elementorDevices([kit('1', ['viewport_mobile', 'viewport_laptop'])])).toBe(0b10111);
    // Sparse, as PHP keeps a list a key was taken out of.
    expect(
      elementorDevices([{ id: '1', status: 'publish', settings: 'a:1:{s:18:"active_breakpoints";a:1:{i:3;s:19:"viewport_widescreen";}}' }])
    ).toBe(0b1111);
    const two = [kit('1', ['viewport_laptop']), kit('2', ['viewport_widescreen', 'viewport_tablet_extra', 'viewport_mobile_extra'])];
    expect(elementorDevices(two, opts({ elementor_active_kit: '2' }))).toBe(0b1101111);
    // The kit it names is gone: Elementor shows the three.
    expect(elementorDevices(two, opts({ elementor_active_kit: '9' }))).toBe(0b111);
    // Extra sizes turned off: the three, whatever the kit lists.
    expect(
      elementorDevices(two, opts({ elementor_active_kit: '1', 'elementor_experiment-additional_custom_breakpoints': 'inactive' }))
    ).toBe(0b111);
    // Hidden on desktop, tablet and mobile: on a site whose kit shows laptops too, still shown there.
    const three = JSON.stringify([container(HIDDEN, widget('heading', { title: 'On laptops' }))]);
    expect(texts(elementorParts('builder', three, 0b10111))).toEqual(['<h2>On laptops</h2>']);
    // A switch for a size the kit doesn't show changes nothing.
    const stray = JSON.stringify([container(HIDDEN, widget('heading', { title: 'Gone' })), container({ hide_laptop: '' })]);
    expect(elementorParts('builder', stray, 0b111)).toEqual([{ widgets: [], hidden: true }]);
  });

  it('keeps only the sizes a kit lists of its settings', () => {
    const full =
      'a:3:{s:10:"custom_css";s:21:"a{background:url(x)};";s:18:"active_breakpoints";a:2:{i:0;s:15:"viewport_mobile";i:1;s:15:"viewport_laptop";}s:12:"system_color";s:4:"#fff";}';
    expect(elementorSettingsKept(full)).toBe('a:1:{s:18:"active_breakpoints";a:1:{i:0;s:15:"viewport_laptop";}}');
    expect(elementorDevices([{ id: '1', status: 'publish', settings: elementorSettingsKept(full) }])).toBe(0b10111);
    expect(elementorSettingsKept('a:1:{s:10:"custom_css";s:3:"a{}";}')).toBe('a:0:{}');
  });

  it('takes the sizes from the export’s kit', async () => {
    const s = site();
    const page = (id: number) =>
      entry(
        'page',
        id,
        `Offers ${id}`,
        `offers-${id}`,
        COPY,
        elementor([container(HIDDEN, widget('heading', { title: `Shown on laptops ${id}` }))])
      );
    const withLaptop = await read(wxr([kit(90, ['mobile', 'tablet', 'laptop']), page(20)]), s);
    expect(JSON.stringify(withLaptop.pages![0].body)).toContain('Shown on laptops 20');
    expect(count(withLaptop.pages![0].notes, SOME_SIZES)).toBe(1);
    // What a review keeps of the site holds the sizes, never the kit.
    const file = wxr([kit(90, ['mobile', 'tablet', 'laptop']), page(22)]);
    const parsed = readWxr(readFileSync(file, 'utf8'), 'export.xml');
    const header = keptSiteHeader(parsed);
    expect(header.elementorDevices).toBe(0b10111);
    const again = await wordpressSource(
      { ...header, items: parsed.items.filter((i) => i.type !== 'elementor_library') },
      {
        label: 'export.xml',
        pictures: folderLookup(dirname(file), realpathSync(dirname(file))),
        pages: pagesOf(s),
        known: knownPosts(s),
        withPages: true,
        readFrom: 'export'
      }
    );
    expect(JSON.stringify(again.pages![0].body)).toContain('Shown on laptops 22');
    const defaults = await read(wxr([kit(90), page(21)]), s);
    expect(JSON.stringify(defaults.pages![0].body)).not.toContain('Shown on laptops');
    expect(count(defaults.pages![0].notes, LEFT_OUT)).toBe(1);
  });

  it('brings a page all of whose layout is hidden as a page that shows nothing, never its copy, and a post without its copy’s teaser', async () => {
    const s = site();
    const retired = '<p>Retired teaser words.</p><!--more--><p>Code SUNNY21.</p>';
    const source = await read(
      wxr([
        entry('page', 20, 'Retired', 'retired', retired, elementor([container(HIDDEN, widget('heading', { title: 'Retired heading' }))])),
        entry(
          'post',
          1,
          'Old deal',
          'old-deal',
          retired,
          elementor([section(HIDDEN, column(widget('heading', { title: 'Retired heading' })))])
        ),
        entry(
          'post',
          2,
          'Part retired',
          'part-retired',
          `<h2>Still on</h2>${retired}`,
          elementor([
            container({}, widget('heading', { title: 'Still on' })),
            container(HIDDEN, widget('heading', { title: 'Retired heading' }))
          ])
        ),
        entry(
          'post',
          3,
          'Phones only',
          'phones-only',
          '<p>Shown teaser.</p><!--more--><p>More.</p><h2>Small</h2>',
          elementor([container({ hide_desktop: 'hidden-desktop' }, widget('heading', { title: 'Small' }))])
        ),
        entry(
          'post',
          4,
          'Own excerpt',
          'own-excerpt',
          retired,
          elementor([container(HIDDEN, widget('heading', { title: 'Retired heading' }))]) +
            '<excerpt:encoded><![CDATA[Written by hand.]]></excerpt:encoded>'
        )
      ]),
      s
    );
    const page = source.pages!.find((p) => p.title === 'Retired')!;
    expect(page).toMatchObject({ body: [], draft: false });
    expect(count(page.notes, GUESSED)).toBe(1);
    const post = (title: string) => source.posts.find((p) => p.title === title)!;
    expect(post('Old deal').body).toEqual([]);
    expect(post('Old deal').excerpt).toBeUndefined();
    expect(count(post('Old deal').notes, GUESSED)).toBe(1);
    expect(text(post('Part retired').body)).toEqual(['h2:Still on']);
    expect(post('Part retired').excerpt).toBeUndefined();
    expect(post('Phones only').excerpt).toBe('Shown teaser.');
    expect(post('Own excerpt').excerpt).toBe('Written by hand.');
    expect(JSON.stringify(source)).not.toMatch(/SUNNY21|Retired heading|Retired teaser/);
  });

  it('never reads the teaser of a layout with something hidden past the most widgets it reads', async () => {
    const s = site();
    const many = Array.from({ length: 1700 }, () => widget('divider'));
    const source = await read(
      wxr([
        entry(
          'post',
          1,
          'Long',
          'long',
          '<p>Retired teaser words.</p><!--more-->',
          elementor([container({}, ...many), container(HIDDEN, widget('heading', { title: 'Late' }))])
        )
      ]),
      s
    );
    expect(source.posts[0].excerpt).toBeUndefined();
    expect(source.posts[0].notes.filter((n) => n === GUESSED || n === LEFT_OUT)).toEqual([]);
  });

  it('never brings the plain copy in place of a layout it can’t read that hides something', async () => {
    const hiding = `[{"elType":"container","settings":${JSON.stringify(HIDDEN)},"elements":[`;
    expect(elementorParts('builder', hiding)).toBe('hiding');
    expect(elementorParts('builder', `[${'{"elType":"container","settings":{"hide_mobile":"hidden-mobile"}},'.repeat(160_000)}{}]`)).toBe(
      'hiding'
    );
    expect(elementorParts('builder', '[{"elType":"container","settings":{"hide_mobile":""},"elements":[')).toBe('damaged');
    // Read whole, but with nothing in it known, it is one that can't be read.
    expect(elementorParts('builder', '[{"settings":{"hide_mobile":"hidden-mobile"},"elements":[]}]')).toBe('hiding');
    // Encoded twice, its quotes escaped, it is read the same way; a switch naming another size than its own hides nothing.
    expect(elementorParts('builder', JSON.stringify(hiding))).toBe('hiding');
    expect(elementorParts('builder', '[{"elType":"container","settings":{"hide_tablet":"hidden-mobile"},"elements":[')).toBe('damaged');
    const spaced = `{"$$type":"string",${' '.repeat(300)}"value":"none"}`;
    expect(
      elementorParts('builder', `[{"elType":"e-div-block","styles":{"a":{"variants":[{"props":{"display":${spaced}}}]}},"elements":[`)
    ).toBe('hiding');
    // A run of backslashes is read in no more time than its length takes.
    expect(elementorParts('builder', `[${'\\'.repeat(2_000_000)}`)).toBe('damaged');
    // Something of no known type shown beside a hidden one: never a layout that shows nothing.
    const stray = `[{"settings":${JSON.stringify(HIDDEN)}},{"widgetType":"heading","settings":{"title":"Current"}}]`;
    expect(elementorParts('builder', stray)).toBe('hiding');
    const s = site();
    const source = await read(
      wxr([
        entry('page', 20, 'Offers', 'offers', '<p>Retired offer SUNNY21.</p>', elementor(hiding)),
        entry('post', 1, 'Old deal', 'old-deal', '<p>Retired offer SUNNY21.</p>', elementor(hiding))
      ]),
      s
    );
    expect(source.pages![0]).toMatchObject({ unread: true, draft: true, body: [] });
    expect(source.posts[0]).toMatchObject({ draft: true });
    expect(JSON.stringify(source)).not.toContain('SUNNY21');
  });

  it('says on an update that the sections an earlier import made stay, when the layout now hides something', async () => {
    const cards = (hide: Record<string, string>) =>
      elementor([
        section(
          hide,
          column(widget('icon-box', { title_text: 'Winter deal', description_text: 'Half off.' })),
          column(widget('icon-box', { title_text: 'Free nights', description_text: 'Two of them.' }))
        ),
        container({}, widget('text-editor', { editor: '<p>Welcome.</p>' }))
      ]);
    const NOTE =
      'Updating changes only its text: the other sections an earlier import made of it stay. Check none of them shows what its layout now hides.';
    const s = site();
    const { after } = commit(s, await read(wxr([entry('page', 20, 'Offers', 'offers', COPY, cards({}))]), s));
    const plan = async (hide: Record<string, string>) =>
      selectPlan(
        planPostImport(after, await read(wxr([entry('page', 20, 'Offers', 'offers', COPY, cards(hide))]), after), '2026-11-30'),
        'update'
      ).pages.find((p) => p.title === 'Offers')!;
    expect((await plan(HIDDEN)).notes).toContain(NOTE);
    // Its layout now unreadable, and hiding something: the page stays as it is, and the review still says so.
    const unreadable = await read(
      wxr([
        entry('page', 20, 'Offers', 'offers', COPY, elementor(`[{"elType":"container","settings":${JSON.stringify(HIDDEN)},"elements":[`))
      ]),
      after
    );
    // The review lists it from the whole plan: updating leaves out a page it couldn't read.
    const kept = planPostImport(after, unreadable, '2026-11-30').pages.find((p) => p.title === 'Offers')!;
    expect(kept.existing).toMatchObject({ unread: true });
    expect(kept.notes).toContain(NOTE);
    expect((await plan({})).notes).not.toContain(NOTE);
    // As the Home page, which an update held back as a draft leaves as it is, it still says so.
    const offers = (await plan({})).pageId!;
    const asHome = { ...after, site: { ...after.site, homePageId: offers } };
    const guessed = `<!-- wp:paragraph --><p>Welcome.</p><!-- /wp:paragraph -->`;
    const home = planPostImport(
      asHome,
      await read(wxr([entry('page', 20, 'Offers', 'offers', guessed, cards(HIDDEN))]), asHome),
      '2026-11-30'
    );
    const homePage = home.pages.find((p) => p.pageId === offers)!;
    expect(homePage.existing).toMatchObject({ kept: true });
    expect(homePage.notes).toContain(NOTE);
    // A page an earlier import made of text alone has no other section to keep.
    const plain = site();
    const { after: textOnly } = commit(plain, await read(wxr([entry('page', 20, 'Offers', 'offers', COPY)]), plain));
    const hidingNow = elementor(`[{"elType":"container","settings":${JSON.stringify(HIDDEN)},"elements":[`);
    const unreadText = planPostImport(
      textOnly,
      await read(wxr([entry('page', 20, 'Offers', 'offers', COPY, hidingNow)]), textOnly),
      '2026-11-30'
    );
    expect(unreadText.pages.find((p) => p.title === 'Offers')!.notes).not.toContain(NOTE);
  });

  it('holds back as a draft an item read from its text on a guess, when its Elementor layout hides something', async () => {
    // An HTML widget kept block-editor markup in the copy, so the text reads as the block editor's.
    const offer = '<!-- wp:paragraph --><p>Retired offer SUNNY21.</p><!-- /wp:paragraph -->';
    const hiding = elementor([container(HIDDEN, widget('html', { html: offer })), container({}, widget('heading', { title: 'Now' }))]);
    const shown = elementor([container({}, widget('heading', { title: 'Now' }))]);
    const s = site();
    const source = await read(
      wxr([entry('page', 20, 'Offers', 'offers', offer, hiding), entry('page', 21, 'Menu', 'menu', offer, shown)]),
      s
    );
    expect(source.pages![0]).toMatchObject({
      draft: true,
      draftReason: expect.stringContaining('hides some of its content'),
      layoutHides: true
    });
    expect(source.pages![0].notes).toContainEqual(expect.stringMatching(/doesn’t say whether the site still runs Elementor/));
    expect(source.pages![1]).toMatchObject({ draft: false });
    expect(source.pages![1].layoutHides).toBeUndefined();
    // A layout styled by global classes says so, as one it brings does.
    const classed = elementor([
      {
        id: 'g1',
        elType: 'e-div-block',
        settings: { classes: { $$type: 'classes', value: ['g-1'] } },
        styles: {},
        elements: [widget('heading', { title: 'Now' })]
      }
    ]);
    const global = await read(wxr([entry('page', 24, 'Classed', 'classed', offer, classed)]), s);
    expect(global.pages![0]).toMatchObject({ draft: false, notes: expect.arrayContaining([GLOBAL_CLASSES_NOTE]) });
    // One cut at the most a layout brings may hide something past it, or a layout that can't be read may.
    const past = elementor([
      container({}, ...Array.from({ length: 1700 }, () => widget('divider'))),
      container(HIDDEN, widget('html', { html: offer }))
    ]);
    const unreadable = elementor(`[{"elType":"container","settings":${JSON.stringify(HIDDEN)},"elements":[`);
    const more = await read(
      wxr([entry('page', 22, 'Long', 'long', offer, past), entry('page', 23, 'Broken', 'broken', offer, unreadable)]),
      s
    );
    expect(more.pages!.map((p) => [p.title, p.draft, p.layoutHides])).toEqual([
      ['Long', true, true],
      ['Broken', true, true]
    ]);
  });

  it('brings a button shown on phones and one shown on bigger screens both, and says so once', async () => {
    const s = site();
    const source = await read(
      wxr([
        entry(
          'page',
          20,
          'Home',
          'home',
          COPY,
          elementor([
            container(
              { hide_desktop: 'hidden-desktop', hide_tablet: 'hidden-tablet' },
              widget('button', { text: 'Call us', link: { url: 'tel:+15550100' } })
            ),
            container({ hide_mobile: 'hidden-mobile' }, widget('button', { text: 'Email us', link: { url: 'mailto:stay@old.example' } }))
          ])
        )
      ]),
      s
    );
    const home = source.pages![0];
    expect(home.body).toEqual([
      { type: 'p', spans: [{ text: 'Call us', link: { type: 'tel', target: '+15550100' } }] },
      { type: 'p', spans: [{ text: 'Email us', link: { type: 'email', target: 'stay@old.example' } }] }
    ]);
    expect([count(home.notes, SOME_SIZES), count(home.notes, LEFT_OUT)]).toEqual([1, 0]);
  });
});

describe('an Elementor container that is a link (#6167)', () => {
  /** A container set to the link tag, as Elementor saves it. */
  const card = (url: string, ...elements: unknown[]) => container({ html_tag: 'a', link: { url } }, ...elements);
  const picture = () => widget('image', { image: OVEN });
  const room = (url: string) =>
    card(url, picture(), widget('heading', { title: 'Room' }), widget('text-editor', { editor: '<p>Quiet.</p>' }));

  const ROOMS = [entry('page', 2, 'Studio room', 'studio', '<p>Studio.</p>'), entry('page', 3, 'Pricing', 'pricing', '<p>Pricing.</p>')];
  const stay = async (type: string, layout: unknown[], s = site()) => {
    const source = await read(wxr([entry(type, 1, 'Stay with us', 'stay', COPY, elementor(layout)), ...ROOMS, ...ATTACHMENTS], FILES), s);
    const item = [...source.pages!, ...source.posts].find((p) => p.title === 'Stay with us')!;
    return { source, item, ...commit(s, source) };
  };

  it('keeps each card’s destination on its picture and heading once it is flattened', async () => {
    const { item, after } = await stay('page', [room('https://old.example/studio/'), room('/pricing/')]);
    const to = (route: string) => ({ type: 'page', target: pageAt(after, route).id });
    const found = sections(after, '/stay/');
    const images = found.flatMap((n) => (n.componentId === 'media.gallery' ? (n.props as { images: unknown[] }).images : []));
    expect(images).toMatchObject([
      { action: 'link', link: to('/studio/') },
      { action: 'link', link: to('/pricing/') }
    ]);
    const bodies = found.flatMap((n) => (n.componentId === 'content.text' ? (n.props as { body: RichText }).body : []));
    expect(bodies.filter((b) => b.type === 'h3')).toMatchObject([
      { spans: [{ text: 'Room', link: to('/studio/') }] },
      { spans: [{ text: 'Room', link: to('/pricing/') }] }
    ]);
    expect(item.notes.filter((n) => /link/i.test(n))).toEqual([]);
  });

  it('keeps a child’s own link, and gives the card’s to what has none', () => {
    const own = card(
      '/studio/',
      widget('image', { image: OVEN, link_to: 'custom', link: { url: '/pricing/' } }),
      widget('heading', { title: 'Own', link: { url: '/pricing/' } }),
      widget('button', { text: 'Book' }),
      widget('button', { text: 'Prices', link: { url: '/pricing/' } }),
      widget('image-gallery', { wp_gallery: [ADA] }),
      container({}, widget('heading', { title: 'Room', header_size: 'h4' }))
    );
    const inner = card('/studio/', picture(), card('/pricing/', widget('heading', { title: 'In' }), widget('heading', { title: 'Too' })));
    const hrefs = (layout: unknown[]) =>
      (elementorParts('builder', JSON.stringify(layout)) as Array<{ widgets: SoWidget[] }>)[0].widgets.map((w) =>
        w.kind === 'image' ? w.href : w.kind === 'button' ? w.button.href : w.kind === 'text' ? w.html : w.kind
      );
    expect(hrefs([own])).toEqual([
      '/pricing/',
      // A section's own heading would lose its link, so it is a subheading.
      '<h3><a href="/pricing/">Own</a></h3>',
      '/studio/',
      '/pricing/',
      '',
      '<h4><a href="/studio/">Room</a></h4>'
    ]);
    expect(hrefs([inner])).toEqual(['/studio/', '<h3><a href="/pricing/">In</a></h3>', '<h2>Too</h2>']);
    // A link left as `#` is none; a gallery set to open nothing is the card's, and a dynamic link stays the child's.
    const rest = card(
      '/studio/',
      widget('button', { text: 'Book', link: { url: '#' } }),
      widget('heading', { title: 'Room', link: { url: '#' } }),
      widget('image-gallery', { wp_gallery: [ADA], gallery_link: 'none' }),
      widget('button', { text: 'Menu', link: { url: '' }, __dynamic__: { link: '[elementor-tag]' } })
    );
    expect(hrefs([rest])).toEqual(['/studio/', '<h3><a href="/studio/">Room</a></h3>', '/studio/', '']);
    // A heading with a dynamic link and an address saved too keeps that one.
    const tagged = widget('heading', { title: 'Rates', link: { url: '/pricing/' }, __dynamic__: { link: '[elementor-tag]' } });
    expect(hrefs([card('/studio/', picture(), tagged)])).toEqual(['/studio/', '<h3><a href="/pricing/">Rates</a></h3>']);
  });

  it('opens what carries the card’s link in a new tab as the card did', () => {
    const tab = container({ html_tag: 'a', link: { url: '/studio/', is_external: 'on' } }, picture(), widget('heading', { title: 'Room' }));
    expect(elementorParts('builder', JSON.stringify([tab]))).toMatchObject([
      { widgets: [{ href: '/studio/', newTab: true }, { html: '<h3><a href="/studio/" target="_blank">Room</a></h3>' }] }
    ]);
  });

  it('gives a box of an icon the card’s link as its own, and leaves an element not set to a link alone', () => {
    const box = widget('icon-box', { title_text: 'Rooms' });
    const read = (settings: Record<string, unknown>) =>
      (elementorParts('builder', JSON.stringify([container(settings, box)])) as Array<{ widgets: SoWidget[] }>)[0].widgets[0];
    expect(read({ html_tag: 'a', link: { url: '/studio/', is_external: 'on' } })).toMatchObject({
      items: [{ more: { label: 'Rooms', href: '/studio/', newTab: true } }]
    });
    expect(read({ html_tag: 'div', link: { url: '/studio/' } })).toMatchObject({ items: [{ more: null }] });
    const own = widget('icon-box', { title_text: 'Rates', link: { url: '/pricing/' } });
    expect(elementorParts('builder', JSON.stringify([card('/studio/', own)]))).toMatchObject([
      { widgets: [{ items: [{ more: { href: '/pricing/', newTab: false } }] }], unkeptLinks: ['/studio/'] }
    ]);
  });

  it('keeps a post’s card on its heading, whose pictures hold no links', async () => {
    const { item, after } = await stay('post', [room('/studio/')]);
    expect(item.body[1]).toMatchObject({ type: 'h2', spans: [{ text: 'Room', link: {} }] });
    expect(JSON.stringify(Object.values(after.collections.posts.entries))).toContain(`"target":"${pageAt(after, '/studio/').id}"`);
    expect(item.notes.filter((n) => /link/i.test(n))).toEqual([]);
  });

  it('keeps a hero card’s destination as its button', async () => {
    const hero = container(
      { html_tag: 'a', link: { url: '/studio/' }, background_background: 'classic', background_image: OVEN },
      widget('heading', { title: 'Garden Studio' })
    );
    const { after } = await stay('page', [hero]);
    expect(sections(after, '/stay/').find((n) => n.componentId === 'hero.split')?.props).toMatchObject({
      primaryLabel: 'Garden Studio',
      primaryLink: { type: 'page', target: pageAt(after, '/studio/').id }
    });
  });

  it('labels a hero card’s button with its heading’s words, and keeps a full hero as it is', async () => {
    const backdrop = { background_background: 'classic', background_image: OVEN, html_tag: 'a', link: { url: '/studio/' } };
    const one = container(
      backdrop,
      widget('heading', { title: 'Bed &amp; <em>Breakfast</em>' }),
      widget('button', { text: 'Prices', link: { url: '/pricing/' } })
    );
    expect(elementorParts('builder', JSON.stringify([one]))).toMatchObject([
      { widgets: [{ frames: [{ buttons: [{ label: 'Prices' }, { label: 'Bed & Breakfast', href: '/studio/' }] }] }] }
    ]);
    // A button with no words is never shown: it neither takes a place nor carries the link.
    const blank = container(backdrop, widget('heading', { title: 'Room' }), widget('button', { text: '', link: { url: '/studio/' } }));
    expect(elementorParts('builder', JSON.stringify([blank]))).toMatchObject([
      { widgets: [{ frames: [{ buttons: [{ label: '' }, { label: 'Room', href: '/studio/' }] }] }] }
    ]);
    const prices = widget('button', { text: 'Prices', link: { url: '/pricing/' } });
    const full = container(backdrop, widget('heading', { title: 'Room' }), prices, prices);
    const { item, after } = await stay('page', [full]);
    expect(sections(after, '/stay/').some((n) => n.componentId === 'hero.split')).toBe(true);
    expect(item.notes).toContain('The link “/studio/” was dropped with its Elementor container: nothing in it can hold the link.');
  });

  it('keeps a child heading’s own link, which a section’s heading would lose', async () => {
    const priced = card('/studio/', picture(), widget('heading', { title: 'Pricing', link: { url: '/pricing/' } }));
    const { after, item } = await stay('page', [priced]);
    const main = JSON.stringify(sections(after, '/stay/'));
    for (const route of ['/studio/', '/pricing/']) expect(main).toContain(`"target":"${pageAt(after, route).id}"`);
    expect(item.notes.filter((n) => /link/i.test(n))).toEqual([]);
    const bodies = sections(after, '/stay/').flatMap((n) => (n.props as { body?: RichText }).body ?? []);
    expect(bodies.filter((x) => x.type === 'h3')).toMatchObject([
      { spans: [{ text: 'Pricing', link: { target: pageAt(after, '/pricing/').id } }] }
    ]);
  });

  it('names a destination nothing in the card can hold', async () => {
    const words = card('/studio/', widget('text-editor', { editor: '<p>Quiet.</p>' }));
    const dropped = 'The link “/studio/” was dropped with its Elementor container: nothing in it can hold the link.';
    expect((await stay('page', [words])).item.notes).toContain(dropped);
    expect((await stay('page', [card('/pricing/', widget('spacer')), picture()])).item.notes).toContain(
      dropped.replace('studio', 'pricing')
    );
    // Alone in its layout, with nothing to show, its page still reads the content.
    const alone = (await stay('page', [card('/studio/', widget('spacer'))])).item;
    expect([alone.notes.includes(dropped), JSON.stringify(alone)]).toEqual([true, expect.stringContaining('Plain words.')]);
    // A post's picture can't hold it either.
    expect((await stay('post', [card('/studio/', picture())])).item.notes).toContain(dropped);
  });
});

describe('a layout a page builder left behind when the page moved to another editor (#6319)', () => {
  /** A Page Builder layout of one editor widget, as WordPress serializes it. */
  const panels = (title: string, words: string) => {
    const s = (v: string) => `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
    const widget = `a:3:{${s('title')}${s(title)}${s('text')}${s(`<p>${words}</p>`)}${s('panels_info')}a:1:{${s('class')}${s('SiteOrigin_Widget_Editor_Widget')}}}`;
    return meta('panels_data', `a:1:{${s('widgets')}a:1:{i:0;${widget}}}`);
  };
  const layout = (title: string, words: string) =>
    elementor([container({}, widget('heading', { title }), widget('text-editor', { editor: `<p>${words}</p>` }))]);
  /** Text Beaver Builder wrote: its layout, in the block it keeps it in. */
  const beaver = (title: string, words: string) =>
    `<!-- wp:fl-builder/layout --><div class="fl-builder-content"><h2>${title}</h2><p>${words}</p></div><!-- /wp:fl-builder/layout -->`;
  const shown = (source: ParsedSource, title: string) => {
    const page = source.pages!.find((p) => p.title === title)!;
    return { page, words: JSON.stringify([page.body, page.widgets ?? []]) };
  };

  it('brings the layout an item’s text says it has now, and holds back one whose text says otherwise for its author to compare', async () => {
    const studio = [
      container({}, widget('heading', { title: 'Studio hire' }), widget('button', { link: { url: 'https://old.example/book/' } }))
    ];
    const source = await read(
      wxr([
        entry(
          'page',
          30,
          'Portrait studio',
          'portrait',
          beaver('Portrait studio', '£135, by the garden entrance.'),
          layout('Portrait studio', '£45, by the old mill entrance.')
        ),
        entry('page', 31, 'Supper', 'supper', beaver('Supper', '£156 including plates.'), panels('Supper', '£81, bring crockery.')),
        entry('page', 32, 'Kitchen', 'kitchen', '<h2>Kitchen</h2><p>£96 a head.</p>', layout('Kitchen', '£34 a head.')),
        entry(
          'page',
          33,
          'Library',
          'library',
          '<!-- wp:paragraph --><p>Library £39 at 09:30.</p><!-- /wp:paragraph -->',
          panels('Library', '£12 at 06:00.')
        ),
        // Its text is the copy Elementor wrote of its layout: the layout is what the old site shows.
        entry('page', 34, 'Studio hire', 'studio-hire', copyOf(studio), elementor(studio)),
        entry('post', 5, 'Kitchen news', 'kitchen-news', '<p>Supper club, £96 a head.</p>', layout('Supper club', '£34 a head.'))
      ]),
      site()
    );
    for (const [title, now, then] of [
      ['Portrait studio', '£135', '£45'],
      ['Supper', '£156', '£81'],
      ['Library', '£39', '£12']
    ]) {
      const { page, words } = shown(source, title);
      expect([title, words.includes(now), words.includes(then), page.draft]).toEqual([title, true, false, false]);
    }
    // Plain HTML can be the copy a running Elementor shows its layout in place of: the export doesn't say which.
    const kitchen = shown(source, 'Kitchen');
    expect(kitchen.words).toContain('£34');
    expect(kitchen.page).toMatchObject({ draft: true, draftReason: 'its text and its Elementor layout differ' });
    expect(kitchen.page.notes).toEqual([
      'Its text and its Elementor layout differ, and the export doesn’t say whether the site still runs Elementor, which shows the layout in place of the text. The layout was brought: check which one the old site shows before publishing. The layout has “Kitchen £34 a head”, where its text has “Kitchen £96 a head”.'
    ]);
    const post = source.posts.find((p) => p.title === 'Kitchen news')!;
    expect(post).toMatchObject({ draft: true, draftReason: 'its text and its Elementor layout differ' });
    expect(text(post.body)).toEqual(['h2:Supper club', 'p:£34 a head.']);
    const hire = shown(source, 'Studio hire');
    expect(hire.page).toMatchObject({ draft: false, notes: [] });
    expect(hire.words).toContain('Studio hire');
    expect(hire.words).not.toContain('Copy Elementor keeps');
  });

  it('reads text in blocks over a layout left behind, even one whose own widget of HTML held block markup', async () => {
    const hours = [
      container(
        {},
        widget('heading', { title: 'Hours' }),
        widget('html', { html: '<!-- wp:paragraph --><p>Nine to five.</p><!-- /wp:paragraph -->' })
      )
    ];
    const text =
      '<!-- wp:heading --><h2>Hours</h2><!-- /wp:heading --><!-- wp:paragraph --><p>Nine to five. Ring the bell at the side gate.</p><!-- /wp:paragraph -->';
    const source = await read(wxr([entry('page', 35, 'Hours', 'hours', text, elementor(hours))]), site());
    const { page, words } = shown(source, 'Hours');
    expect(page).toMatchObject({ draft: false, notes: [] });
    expect(words).toContain('side gate');
  });
});
