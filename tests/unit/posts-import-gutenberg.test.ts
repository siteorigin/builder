/**
 * Core block-editor layouts in a WordPress export (#3874): covers, columns, groups, buttons and media beside text on an
 * imported page read into sections of the site's design, and anything a section can't hold whole read as the page's
 * text, its words, pictures and links kept.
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
import { gutenbergParts, parseBlocks, type Block } from '../../src/main/posts-import/gutenberg';
import type { ParsedSource } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-gb-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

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
const entry = (type: string, id: number, title: string, slug: string, body: string) =>
  `<wp:post_id>${id}</wp:post_id><wp:post_type>${type}</wp:post_type><title><![CDATA[${title}]]></title><wp:post_name>${slug}</wp:post_name><link>https://old.example/${slug}/</link><wp:status>publish</wp:status><wp:post_date>2020-01-02 00:00:00</wp:post_date><content:encoded><![CDATA[${body}]]></content:encoded>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const attachment = (id: number, file: string, alt: string) =>
  `<wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>https://old.example/wp-content/uploads/${file}</wp:attachment_url>${meta('_wp_attachment_image_alt', alt)}`;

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
          ? `[${b.alt}]`
          : '---'
  );

let pictures = 0;
function commit(state: ProjectState, source: ParsedSource, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, source, '2026-12-06'), existing);
  expect(plan.problems).toEqual([]);
  const assets = plan.media
    .filter((m) => m.path)
    .map((m) => ({
      id: `a_gb${pictures}`,
      name: m.key,
      file: `static/assets/gb${pictures}-1a2b3c4d.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
      hash: `gb${pictures++}`,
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
/** A page's sections, top to bottom, each its component, the options it was given and its props: the title section above them left out. */
const sections = (s: ProjectState, route: string) => {
  const p = pageAt(s, route);
  return p.rootIds
    .map((nid) => p.nodes[nid])
    .map((n) =>
      n.kind === 'instance'
        ? { componentId: s.components[n.definitionId].componentId, variants: n.variants ?? {}, props: n.props }
        : { componentId: n.kind, variants: {}, props: {} }
    )
    .filter((x) => x.componentId !== 'intro.page');
};

const UP = 'https://old.example/wp-content/uploads/2020/01';
const FILES = ['2020/01/oven.jpg', '2020/01/ada.jpg', '2020/01/rye.jpg'];
const ATTACHMENTS = [
  attachment(50, '2020/01/oven.jpg', 'The oven'),
  attachment(51, '2020/01/ada.jpg', 'Ada'),
  attachment(52, '2020/01/rye.jpg', 'Rye loaves')
];
const VISIT = entry('page', 21, 'Visit', 'visit', '<!-- wp:paragraph --><p>Since 1990.</p><!-- /wp:paragraph -->');

// Blocks as the block editor saves them.
const block = (name: string, attrs: Record<string, unknown> | null, html: string) =>
  `<!-- wp:${name}${attrs ? ` ${JSON.stringify(attrs)}` : ''} -->\n${html}\n<!-- /wp:${name} -->`;
const heading = (words: string, level = 2) =>
  block('heading', level === 2 ? null : { level }, `<h${level} class="wp-block-heading">${words}</h${level}>`);
const paragraph = (words: string) => block('paragraph', null, `<p>${words}</p>`);
const button = (label: string, href: string, newTab = false) =>
  block(
    'button',
    null,
    `<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="${href}"${newTab ? ' target="_blank" rel="noreferrer noopener"' : ''}>${label}</a></div>`
  );
const buttons = (...inner: string[]) => block('buttons', null, `<div class="wp-block-buttons">${inner.join('\n')}</div>`);
const image = (id: number, file: string, alt: string) =>
  block(
    'image',
    { id, sizeSlug: 'large' },
    `<figure class="wp-block-image size-large"><img src="${UP}/${file}" alt="${alt}" class="wp-image-${id}"/></figure>`
  );
const column = (...inner: string[]) => block('column', null, `<div class="wp-block-column">${inner.join('\n')}</div>`);
const columns = (...cols: string[]) => block('columns', null, `<div class="wp-block-columns">${cols.join('\n')}</div>`);
const group = (...inner: string[]) =>
  block('group', { layout: { type: 'constrained' } }, `<div class="wp-block-group">${inner.join('\n')}</div>`);
const cover = (img: { id: number; file: string; alt: string } | null, ...inner: string[]) =>
  block(
    'cover',
    img ? { url: `${UP}/${img.file}`, id: img.id, dimRatio: 50 } : { overlayColor: 'primary' },
    `<div class="wp-block-cover"><span aria-hidden="true" class="wp-block-cover__background has-background-dim"></span>${img ? `<img class="wp-block-cover__image-background wp-image-${img.id}" alt="${img.alt}" src="${UP}/${img.file}" data-object-fit="cover"/>` : ''}<div class="wp-block-cover__inner-container">${inner.join('\n')}</div></div>`
  );
const mediaText = (img: { id: number; file: string; alt: string }, right: boolean, ...inner: string[]) => {
  const media = `<figure class="wp-block-media-text__media"><img src="${UP}/${img.file}" alt="${img.alt}" class="wp-image-${img.id} size-full"/></figure>`;
  const content = `<div class="wp-block-media-text__content">${inner.join('\n')}</div>`;
  return block(
    'media-text',
    { mediaId: img.id, mediaType: 'image', ...(right ? { mediaPosition: 'right' } : {}) },
    `<div class="wp-block-media-text${right ? ' has-media-on-the-right' : ''} is-stacked-on-mobile">${right ? content + media : media + content}</div>`
  );
};
const OVEN = { id: 50, file: 'oven.jpg', alt: 'The oven' };
const ADA = { id: 51, file: 'ada.jpg', alt: 'Ada' };

/** A block-editor home page: a cover, a grid of cards, media beside text, a call to action and a row of buttons alone. */
const HOME = [
  cover(
    OVEN,
    heading('Fresh every morning', 1),
    paragraph('Bread baked <strong>before dawn</strong>.'),
    buttons(button('About us', 'https://old.example/visit/'), button('Order', 'https://shop.example/order', true))
  ),
  columns(
    column(
      image(50, 'oven.jpg', 'The oven'),
      heading('Wood fired', 3),
      paragraph('Our oven runs on oak.'),
      buttons(button('How', '/visit/'))
    ),
    column(image(51, 'ada.jpg', 'Ada'), heading('Hand made', 3), paragraph('Shaped by Ada.')),
    column(heading('Local', 3))
  ),
  mediaText(
    ADA,
    true,
    heading('Meet Ada'),
    paragraph('Ada has baked here <em>since 1990</em>. Read <a href="https://old.example/visit/">her story</a>.'),
    block(
      'list',
      null,
      `<ul class="wp-block-list">${block('list-item', null, '<li>Rye</li>')}${block('list-item', null, '<li>Spelt</li>')}</ul>`
    ),
    buttons(button('Visit', '/visit/'))
  ),
  // An empty paragraph the editor leaves behind is nothing.
  group(
    heading('Hungry?'),
    paragraph('Order before noon.'),
    paragraph('&nbsp;'),
    buttons(button('Order now', 'https://shop.example/order'))
  ),
  paragraph('Questions? We are happy to help.'),
  buttons(button('Contact us', 'mailto:hello@bakery.example'))
].join('\n\n');

/** A Page Builder layout block holding SiteOrigin call-to-action widgets, each its title and a button. */
const ctaLayout = (...titles: string[]) =>
  `<!-- wp:siteorigin-panels/layout-block ${JSON.stringify({ panelsData: { widgets: titles.map((title, cell) => ({ title, button: { text: 'Go', url: 'https://shop.example/' }, panels_info: { class: 'SiteOrigin_Widget_Cta_Widget', grid: 0, cell } })) } })} /-->`;
/** Every word a page shows, section by section: headings, labels, leads and text. */
const words = (s: ProjectState, route: string) => JSON.stringify(sections(s, route).map((x) => x.props));

const named = (xs: Array<string | Block>): unknown[] =>
  xs.filter((x): x is Block => typeof x !== 'string').map((b) => [b.name, ...named(b.inner)]);

describe('reading block-editor blocks', () => {
  it('reads blocks nested in blocks, those that hold nothing, and the HTML between them', () => {
    const cols = columns(column(paragraph('One')), column('<!-- wp:spacer {"height":"20px"} /-->'));
    const text = `<p>Before</p>\n${cols}\n<!-- wp:core/separator /-->`;
    const blocks = parseBlocks(text)!;
    expect(named(blocks)).toEqual([['columns', ['column', ['paragraph']], ['column', ['spacer']]], ['separator']]);
    expect(blocks[0]).toBe('<p>Before</p>\n');
    const b = blocks[1] as Block;
    expect(text.slice(b.start, b.end)).toBe(cols);
    const spacer = b.inner.filter((x): x is Block => typeof x !== 'string')[1].inner.find((x): x is Block => typeof x !== 'string')!;
    expect(spacer.attrs).toEqual({ height: '20px' });
    expect(parseBlocks('<p>No blocks</p>')).toBeNull();
  });

  it('never takes a comment that only looks like a block’s, and marks a block left open or closed out of turn as damaged', () => {
    const blocks = parseBlocks(
      '<!-- wp:group --><div><!-- wp:groupish --><!-- wp:paragraph --><p>Open</p><!-- /wp:group --><!-- /wp:columns -->'
    )!;
    const g = blocks[0] as Block;
    expect(g.name).toBe('group');
    expect(g.damaged).toBeUndefined();
    // A block of another name, left open: the paragraph inside it ends with the group, as it does.
    const [ish] = g.inner.filter((x): x is Block => typeof x !== 'string');
    expect([ish.name, ish.damaged, ish.inner.filter((x): x is Block => typeof x !== 'string').map((x) => [x.name, x.damaged])]).toEqual([
      'groupish',
      true,
      [['paragraph', true]]
    ]);
    // A layout left open, its button whole, is read as the HTML it was; so is one a closer with more than its name ends.
    const go = buttons(button('Go', '/go/'));
    const open = `<!-- wp:buttons --><div class="wp-block-buttons">${button('X', '/x/')}</div>`;
    expect(gutenbergParts(`${go}${open}`)).toEqual([
      {
        widgets: [
          {
            kind: 'gutenberg',
            layout: { type: 'cta', heading: '', lead: '', buttons: [{ label: 'Go', href: '/go/', newTab: false }] },
            html: go
          }
        ]
      },
      { html: open }
    ]);
    expect(named(parseBlocks('<!-- wp:group --><p>A</p><!-- /wp:group junk --><!-- a note on wp:group --><!-- /wp:group -->')!)).toEqual([
      ['group']
    ]);
    const junk = '<!-- wp:group --><p>A</p><!-- /wp:group junk --><!-- /wp:group -->';
    expect(parseBlocks(junk)![0]).toMatchObject({ end: junk.length });
    expect((parseBlocks(junk)![0] as Block).damaged).toBeUndefined();
    // Settings that can't be read leave a layout as its HTML.
    expect(gutenbergParts(`<!-- wp:buttons {"a": -->${button('Go', '/go/')}<!-- /wp:buttons -->`)).toBeNull();
    expect(gutenbergParts(`<!-- wp:buttons {"a":"${'x'.repeat(20_000)}"} -->${button('Go', '/go/')}<!-- /wp:buttons -->`)).toBeNull();
  });

  it('reads hostile nesting and settings in time, as HTML past the most it follows', () => {
    const deep = '<!-- wp:group -->'.repeat(40) + '<p>Deep</p>' + '<!-- /wp:group -->'.repeat(40);
    expect(parseBlocks(deep)).toBeNull();
    expect(gutenbergParts(deep)).toBeNull();
    expect(parseBlocks('<!-- wp:spacer /-->'.repeat(20_001))).toBeNull();
    const start = performance.now();
    parseBlocks(`<!-- wp:group ${' '.repeat(200_000)}x -->`.repeat(5));
    parseBlocks(`<!-- wp:paragraph {"a":"${'}'.repeat(100_000)}" -->`);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(parseBlocks('<!-- wp:paragraph {"a":1, -->x<!-- /wp:paragraph -->')![0]).toMatchObject({ attrs: {}, damaged: true });
    // A button left without its closing tag, many times over, is read in time.
    const t = performance.now();
    expect(
      gutenbergParts(buttons(block('button', null, `<div class="wp-block-button">${'<a href="/x">'.repeat(100_000)}</div>`)))
    ).toBeNull();
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe('importing block-editor layouts from a WordPress export (#3874)', () => {
  it('fills a page’s covers, columns, media beside text, groups and buttons with the site’s sections, its links to imported pages', async () => {
    const s = site();
    const source = await read(wxr([entry('page', 20, 'Home bakery', 'home-bakery', HOME), VISIT, ...ATTACHMENTS], FILES), s);
    expect(source.pages!.find((p) => p.title === 'Home bakery')!.builder).toBe('block editor');
    const { after } = commit(s, source);
    const visit = pageAt(after, '/visit/');
    const shown = sections(after, '/home-bakery/');
    expect(shown.map((x) => x.componentId)).toEqual([
      'hero.split',
      'features.grid',
      'content.media',
      'cta.banner',
      'content.text',
      'cta.banner'
    ]);
    const [hero, cards, media, cta, prose, contact] = shown;
    expect(hero.props).toMatchObject({
      heading: 'Fresh every morning',
      lead: 'Bread baked before dawn.',
      primaryLabel: 'About us',
      primaryLink: { type: 'page', target: visit.id },
      secondaryLabel: 'Order',
      secondaryLink: { type: 'url', target: 'https://shop.example/order', newTab: true },
      image: { assetId: expect.stringMatching(/^a_gb/), alt: 'The oven' }
    });
    const oven = (hero.props.image as { assetId: string }).assetId;
    expect(cards.variants).toEqual({});
    expect(cards.props).toMatchObject({
      items: [
        {
          title: 'Wood fired',
          description: 'Our oven runs on oak.',
          image: { assetId: oven, alt: 'The oven' },
          linkLabel: 'How',
          link: { type: 'page', target: visit.id }
        },
        {
          title: 'Hand made',
          description: 'Shaped by Ada.',
          image: { assetId: expect.stringMatching(/^a_gb/), alt: 'Ada' },
          linkLabel: ''
        },
        { title: 'Local', description: '', image: { assetId: null }, linkLabel: '' }
      ]
    });
    // Its picture on the end side, as on the old site; its text whole, its link to the imported page.
    expect(media.variants).toEqual({ layout: 'media-end' });
    const ada = (cards.props.items as Array<{ image: { assetId: string } }>)[1].image.assetId;
    expect(ada).not.toBe(oven);
    expect(media.props).toMatchObject({
      heading: 'Meet Ada',
      image: { assetId: ada, alt: 'Ada' },
      actionLabel: 'Visit',
      actionLink: { type: 'page', target: visit.id },
      linkLabel: ''
    });
    const body = media.props.body as RichText;
    expect(text(body)).toEqual(['p:Ada has baked here since 1990. Read her story.', 'ul:Rye | Spelt']);
    expect((body[0] as { spans: unknown[] }).spans).toEqual([
      { text: 'Ada has baked here ' },
      { text: 'since 1990', em: true },
      { text: '. Read ' },
      { text: 'her story', link: { type: 'page', target: visit.id } },
      { text: '.' }
    ]);
    expect(cta.props).toMatchObject({
      heading: 'Hungry?',
      lead: 'Order before noon.',
      primaryLabel: 'Order now',
      primaryLink: { type: 'url', target: 'https://shop.example/order' },
      secondaryLabel: ''
    });
    expect(text(prose.props.body as RichText)).toEqual(['p:Questions? We are happy to help.']);
    expect(contact.props).toMatchObject({
      heading: '',
      lead: '',
      primaryLabel: 'Contact us',
      primaryLink: { type: 'email', target: 'hello@bakery.example' }
    });
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('gives two or four columns of cards their own layout, and media on the start side the design’s own', async () => {
    const s = site();
    const two = columns(column(heading('One'), paragraph('First.')), column(heading('Two'), paragraph('Second.')));
    const four = columns(...['A', 'B', 'C', 'D'].map((t) => column(heading(t))));
    const source = await read(
      wxr(
        [entry('page', 20, 'Cards', 'cards', [two, four, mediaText(ADA, false, paragraph('Ada bakes.'))].join('\n')), ...ATTACHMENTS],
        FILES
      ),
      s
    );
    const { after } = commit(s, source);
    const shown = sections(after, '/cards/');
    expect(shown.map((x) => [x.componentId, x.variants])).toEqual([
      ['features.grid', { layout: 'two-columns' }],
      ['features.grid', { layout: 'four-columns' }],
      ['content.media', {}]
    ]);
    expect(shown[2].props).toMatchObject({ heading: '', body: [{ type: 'p', spans: [{ text: 'Ada bakes.' }] }] });
  });

  it('reads a group that is no call to action block by block, its layouts among its text', async () => {
    const s = site();
    const body = group(
      heading('Our story'),
      paragraph('It began in a garage.'),
      cover(null, heading('Open daily'), paragraph('From seven.')),
      paragraph('Come by.')
    );
    const source = await read(wxr([entry('page', 20, 'Story', 'story', body)]), s);
    const { after } = commit(s, source);
    const shown = sections(after, '/story/');
    // Its colour alone behind the cover's words: a hero without a picture.
    expect(shown.map((x) => x.componentId)).toEqual(['content.text', 'hero.centered', 'content.text']);
    expect(shown[0].props).toMatchObject({ heading: 'Our story' });
    expect(text(shown[0].props.body as RichText)).toEqual(['p:It began in a garage.']);
    expect(shown[1].props).toMatchObject({ heading: 'Open daily', lead: 'From seven.' });
    expect(text(shown[2].props.body as RichText)).toEqual(['p:Come by.']);
  });

  it('keeps a block a section can’t hold whole in the page’s text, every word, picture and link in it', async () => {
    const s = site();
    const blocks = [
      // A column with a list in it, a cover with no heading (its backdrop never a picture of the page's, as before), and
      // media beside a linked heading and a second picture, its button to a page by its ID.
      columns(
        column(heading('Breads'), block('list', null, '<ul><li>Rye</li><li>Spelt</li></ul>')),
        column(heading('Cakes'), paragraph('On Fridays.'))
      ),
      block(
        'cover',
        { url: `${UP}/oven.jpg`, id: 50, hasParallax: true },
        `<div class="wp-block-cover has-parallax" style="background-image:url(${UP}/oven.jpg)"><div class="wp-block-cover__inner-container">${paragraph('Warm inside.')}</div></div>`
      ),
      mediaText(
        ADA,
        true,
        heading('<a href="https://old.example/visit/">Meet Ada</a>'),
        image(52, 'rye.jpg', 'Rye loaves'),
        buttons(button('Visit', '/?p=21&amp;mode=briefing'))
      ),
      // Cards whose words link somewhere, and columns of their own widths.
      columns(column(heading('Flour'), paragraph('From <a href="https://mills.example/">the mill</a>.')), column(heading('Water'))),
      block(
        'columns',
        null,
        `<div class="wp-block-columns">${block('column', { width: '66.66%' }, `<div class="wp-block-column">${heading('Wide')}</div>`)}${block('column', { width: '33.33%' }, `<div class="wp-block-column">${heading('Narrow')}</div>`)}</div>`
      )
    ].join('\n');
    const source = await read(wxr([entry('page', 20, 'Mixed', 'mixed', blocks), VISIT, ...ATTACHMENTS], FILES), s);
    expect(source.pages!.find((p) => p.title === 'Mixed')!.widgets).toBeUndefined();
    const { after } = commit(s, source);
    const visit = pageAt(after, '/visit/');
    const shown = sections(after, '/mixed/');
    expect([...new Set(shown.map((x) => x.componentId))].sort()).toEqual(['content.text', 'media.gallery']);
    const all = shown.flatMap((x) => [
      ...(x.props.heading ? [`heading:${x.props.heading as string}`] : []),
      ...(x.props.body ? text(x.props.body as RichText) : []),
      ...((x.props.images as Array<{ image: { alt: string } }> | undefined)?.map((i) => `[${i.image.alt}]`) ?? [])
    ]);
    // Each text section's first heading its own (see headedSections).
    expect(all).toEqual([
      'heading:Breads',
      'ul:Rye | Spelt',
      'heading:Cakes',
      'p:On Fridays.',
      'p:Warm inside.',
      'heading:Meet Ada',
      '[Rye loaves]',
      'p:Visit',
      '[Ada]',
      'heading:Flour',
      'p:From the mill.',
      'heading:Water',
      'heading:Wide',
      'heading:Narrow'
    ]);
    const spans = shown.flatMap((x) => (x.props.body as RichText | undefined) ?? []).flatMap((b) => ('spans' in b ? b.spans : []));
    expect(spans.find((x) => x.text === 'Visit')!.link).toMatchObject({ type: 'page', target: visit.id });
    expect(spans.find((x) => x.text === 'the mill')!.link).toEqual({ type: 'url', target: 'https://mills.example/' });
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('leaves a post’s blocks as its text, and a page built with Page Builder its layout around them', async () => {
    const s = site();
    const panels = `<!-- wp:siteorigin-panels/layout-block ${JSON.stringify({ panelsData: { widgets: [{ text: '<p>From Page Builder</p>', panels_info: { class: 'SiteOrigin_Widget_Editor_Widget', grid: 0, cell: 0 } }] } })} /-->`;
    const source = await read(
      wxr([
        entry('post', 1, 'News', 'news', HOME),
        entry(
          'page',
          20,
          'Both',
          'both',
          [cover(null, heading('Welcome')), panels, group(heading('Call'), buttons(button('Ring', 'tel:123')))].join('\n')
        )
      ]),
      s
    );
    expect(text(source.posts[0].body)).toEqual([
      '[The oven]',
      'h2:Fresh every morning',
      'p:Bread baked before dawn.',
      'p:About us',
      'p:Order',
      '[The oven]',
      'h3:Wood fired',
      'p:Our oven runs on oak.',
      'p:How',
      '[Ada]',
      'h3:Hand made',
      'p:Shaped by Ada.',
      'h3:Local',
      'h2:Meet Ada',
      'p:Ada has baked here since 1990. Read her story.',
      'ul:Rye | Spelt',
      'p:Visit',
      '[Ada]',
      'h2:Hungry?',
      'p:Order before noon.',
      'p:Order now',
      'p:Questions? We are happy to help.',
      'p:Contact us'
    ]);
    const page = source.pages!.find((p) => p.title === 'Both')!;
    expect(page.builder).toBeUndefined();
    const { after } = commit(s, source);
    const shown = sections(after, '/both/');
    expect(shown.map((x) => x.componentId)).toEqual(['hero.centered', 'content.text', 'cta.banner']);
    expect(text(shown[1].props.body as RichText)).toEqual(['p:From Page Builder']);
    expect(shown[2].props).toMatchObject({ heading: 'Call', primaryLabel: 'Ring', primaryLink: { type: 'tel', target: '123' } });
  });

  it('keeps a button that links nowhere, a shortcode in a heading’s line, and words beside a group’s blocks in the page’s text', async () => {
    const s = site();
    const blocks = [
      buttons(block('button', null, '<div class="wp-block-button"><a class="wp-block-button__link">Coming soon</a></div>')),
      cover(null, heading('Our breads'), paragraph('[gallery ids="50"]')),
      group(heading('Visit'), '<p>Stray words</p>', buttons(button('Map', 'https://maps.example/')))
    ].join('\n');
    const source = await read(wxr([entry('page', 20, 'Odd', 'odd', blocks), ...ATTACHMENTS], FILES), s);
    const { after } = commit(s, source);
    // The group is no call to action with words beside its blocks: read block by block, its own row of buttons one.
    expect(sections(after, '/odd/').map((x) => x.componentId)).toEqual([
      'content.text',
      'content.text',
      'media.gallery',
      'content.text',
      'cta.banner'
    ]);
    const shown = words(after, '/odd/');
    for (const w of ['Coming soon', 'Our breads', 'The oven', 'Stray words', 'Map']) expect(shown).toContain(w);
  });

  it('brings a page’s layouts as its text when as sections they would leave some of its text out', async () => {
    const s = site();
    const rows = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `${paragraph(`Line ${i + 1}.`)}\n${buttons(button(`Button ${i + 1}`, 'https://shop.example/'))}`
      ).join('\n');
    // A few parting the text: sections of their own.
    const { after: few } = commit(s, await read(wxr([entry('page', 20, 'Short', 'short', rows(3))]), s));
    expect(sections(few, '/short/').map((x) => x.componentId)).toEqual([
      'content.text',
      'cta.banner',
      'content.text',
      'cta.banner',
      'content.text',
      'cta.banner'
    ]);
    // Twelve would part it into more text sections than a page is given: every word comes, as its text.
    const { plan, after } = commit(s, await read(wxr([entry('page', 20, 'Long', 'long', rows(12))]), s));
    expect(plan.pages[0].draft).toBe(false);
    expect(plan.pages[0].notes).toContain(
      'Its block editor layouts came as its text: as sections of their own, they would part its text into more sections than a page is given.'
    );
    const shown = sections(after, '/long/');
    expect([...new Set(shown.map((x) => x.componentId))]).toEqual(['content.text']);
    const all = words(after, '/long/');
    for (let i = 1; i <= 12; i++) {
      expect(all).toContain(`Line ${i}.`);
      expect(all).toContain(`Button ${i}`);
    }
  });

  it('brings a page whose layouts came as its text the same way again on update, every word kept', async () => {
    const s = site();
    const rows = Array.from(
      { length: 25 },
      (_, i) => `${paragraph(`Line ${i + 1}.`)}\n${buttons(button(`Button ${i + 1}`, 'https://shop.example/'))}`
    ).join('\n');
    const page = () => entry('page', 20, 'Long', 'long', rows);
    const { plan: first, after: made } = commit(s, await read(wxr([page()]), s));
    expect(first.pages[0].draft).toBe(false);
    const { after } = commit(made, await read(wxr([page()]), made), 'update');
    expect(pageAt(after, '/long/').draft).toBeFalsy();
    const all = words(after, '/long/');
    for (const n of [1, 24, 25]) {
      expect(all).toContain(`Line ${n}.`);
      expect(all).toContain(`Button ${n}`);
    }
  });

  it('reads a page with footnotes whole, its footnotes under its text as before', async () => {
    const s = site();
    const body = `${paragraph('Baked daily<sup data-fn="fn1" class="fn"><a href="#fn1" id="fn1-link">1</a></sup>.')}\n${buttons(button('Order', 'https://shop.example/'))}\n<!-- wp:footnotes /-->`;
    const source = await read(wxr([entry('page', 20, 'Notes', 'notes', body)]), s);
    expect(source.pages![0].widgets).toBeUndefined();
    expect(source.pages![0].builder).toBeUndefined();
    // A footnote's number alone is enough; the words of one in the text are not.
    const numbered = await read(
      wxr([
        entry(
          'page',
          20,
          'Notes',
          'notes',
          `${paragraph('Baked<sup data-fn="fn1"><a href="#fn1">1</a></sup>.')}\n${buttons(button('Order', 'https://shop.example/'))}`
        )
      ]),
      s
    );
    expect(numbered.pages![0].widgets).toBeUndefined();
    // Their list alone too.
    const listed = await read(
      wxr([
        entry(
          'page',
          20,
          'Notes',
          'notes',
          `${paragraph('Baked.')}\n${buttons(button('Order', 'https://shop.example/'))}\n<!-- wp:footnotes /-->`
        )
      ]),
      s
    );
    expect(listed.pages![0].widgets).toBeUndefined();
    const spoken = await read(
      wxr([
        entry('page', 20, 'Notes', 'notes', `${paragraph('Set data-fn= on a sup.')}\n${buttons(button('Order', 'https://shop.example/'))}`)
      ]),
      s
    );
    expect(spoken.pages![0].widgets).toHaveLength(1);
  });

  it('numbers block-editor sections apart from Page Builder’s, so updating a page with both finds each again', async () => {
    const s = site();
    const page = (...ctas: string[]) => entry('page', 20, 'Both', 'both', [ctaLayout(...ctas), cover(null, heading('Welcome'))].join('\n'));
    const { after: first } = commit(s, await read(wxr([page('Book')]), s));
    const before = pageAt(first, '/both/');
    expect(before.rootIds.filter((id) => /^n_wp(so|gb)/.test(id))).toEqual(['n_wpso1', 'n_wpgb1']);
    // A second call to action in the Page Builder layout: no section of the import's to take, so its words come as text.
    const { after } = commit(first, await read(wxr([page('Book', 'Call')]), first), 'update');
    const shown = sections(after, '/both/');
    expect(shown.filter((x) => x.componentId === 'hero.centered').map((x) => x.props.heading)).toEqual(['Welcome']);
    expect(JSON.stringify(shown.filter((x) => x.componentId === 'content.text').map((x) => x.props))).not.toContain('Welcome');
    expect(words(after, '/both/')).toContain('Call');
  });
});
