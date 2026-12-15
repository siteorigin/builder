/**
 * Core block-editor layouts in a WordPress export (#3874): covers, columns, groups, buttons and media beside text on an
 * imported page read into sections of the site's design, and anything a section can't hold whole read as the page's
 * text, its words, pictures and links kept.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { validateState } from '@pipeline/validate';
import { emptyReport, htmlToRichText } from '@shared/html-reader';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { knownPosts, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { gutenbergParts, parseBlocks, postListCount, withoutListMessages, type Block } from '../../src/main/posts-import/gutenberg';
import { readWordPressDump } from '../../src/main/posts-import/wordpress-dump';
import { listedEntries } from '@shared/entry-feed';
import { gzipSync } from 'node:zlib';
import { dumpOfSite } from './wordpress-dump-fixture';
import type { ParsedSource } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-gb-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function wxr(items: string[], files: string[] = [], channel = ''): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  for (const f of files) {
    mkdirSync(dirname(join(dir, 'uploads', f)), { recursive: true });
    writeFileSync(join(dir, 'uploads', f), `picture ${f}`);
  }
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>https://old.example</link><wp:wxr_version>1.2</wp:wxr_version>${channel}${items.map((i) => `<item>${i}</item>`).join('')}</channel></rss>`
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
function commit(
  state: ProjectState,
  source: ParsedSource,
  existing: 'skip' | 'update' = 'skip',
  plan = selectPlan(planPostImport(state, source, '2026-12-06'), existing)
) {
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
/** The page's first Posts section. */
const postsOf = (s: ProjectState, route: string) => sections(s, route).find((x) => x.componentId === 'blog.posts')!;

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

/** A Query Loop as the block editor saves it (#6159): its post template, pages of posts and its message for no results. */
const queryLoop = (query: Record<string, unknown>, template = '') =>
  block(
    'query',
    {
      queryId: 1,
      query: {
        perPage: 2,
        pages: 0,
        offset: 0,
        postType: 'post',
        order: 'desc',
        orderBy: 'date',
        author: '',
        search: '',
        exclude: [],
        sticky: '',
        inherit: false,
        ...query
      }
    },
    `<div class="wp-block-query">${block(
      'post-template',
      null,
      template || '<!-- wp:post-featured-image {"isLink":true} /-->\n<!-- wp:post-title {"isLink":true} /-->\n<!-- wp:post-excerpt /-->'
    )}\n${block('query-pagination', null, '<!-- wp:query-pagination-previous /-->\n<!-- wp:query-pagination-next /-->')}\n${block(
      'query-no-results',
      null,
      paragraph('No studio notes yet. Check again next week.')
    )}</div>`
  );
/** Published posts, the newest last, the first two filed under Kiln (term 7) and the last under Glaze (term 8). */
const kilnPost = (n: number, category: [string, string]) =>
  entry('post', n, `Kiln note ${n}`, `kiln-note-${n}`, paragraph(`Firing ${n}.`)).replace('2020-01-02 00:00:00', `2020-01-0${n} 00:00:00`) +
  `<category domain="category" nicename="${category[0]}"><![CDATA[${category[1]}]]></category>`;
const POSTS = [kilnPost(1, ['kiln', 'Kiln']), kilnPost(2, ['kiln', 'Kiln']), kilnPost(3, ['glaze', 'Glaze'])];
const TERMS =
  '<wp:category><wp:term_id>7</wp:term_id><wp:category_nicename>kiln</wp:category_nicename><wp:category_parent></wp:category_parent><wp:cat_name><![CDATA[Kiln]]></wp:cat_name></wp:category>' +
  '<wp:category><wp:term_id>8</wp:term_id><wp:category_nicename>glaze</wp:category_nicename><wp:category_parent></wp:category_parent><wp:cat_name><![CDATA[Glaze]]></wp:cat_name></wp:category>' +
  '<wp:category><wp:term_id>1</wp:term_id><wp:category_nicename>uncategorized</wp:category_nicename><wp:category_parent></wp:category_parent><wp:cat_name><![CDATA[Uncategorized]]></wp:cat_name></wp:category>';
const STORIES = (list: string) =>
  entry(
    'page',
    20,
    'Stories from the kiln',
    'stories',
    [heading('From the teaching team'), list, paragraph('Classes hold eight.')].join('\n')
  );
const MESSAGE = 'No studio notes yet';

/** The titles each Posts section of a page lists, as the site shows them, and every word its sections show. */
const listed = (s: ProjectState, route: string) =>
  sections(s, route)
    .filter((x) => x.componentId === 'blog.posts')
    .map((x) => {
      const p = x.props as { collection: string; category: string; tag: string; count: number };
      return listedEntries(s, { collection: p.collection, category: p.category, tag: p.tag, count: p.count }).entries.map((e) => e.title);
    });

describe('importing a page’s lists of posts from a WordPress export (#6159)', () => {
  it('lists the newest posts the import brings where a Query Loop was, never its message for no results', async () => {
    const s = site();
    const source = await read(wxr([STORIES(queryLoop({})), ...POSTS], [], TERMS), s);
    const { plan, after } = commit(s, source);
    const shown = sections(after, '/stories/');
    // The heading above the list heads it (#6291), rather than a section of its own over it.
    expect(shown.map((x) => x.componentId)).toEqual(['blog.posts', 'content.text']);
    expect(text(shown[1].props.body as RichText)).toEqual(['p:Classes hold eight.']);
    expect(shown[0]).toMatchObject({
      variants: { layout: 'standard' },
      props: {
        heading: 'From the teaching team',
        collection: 'posts',
        count: 2,
        category: '',
        tag: '',
        showExcerpt: true,
        showDate: false,
        showAuthor: false
      }
    });
    expect(words(after, '/stories/')).not.toContain(MESSAGE);
    // The two newest, as WordPress's first page listed them.
    expect(listed(after, '/stories/')).toEqual([['Kiln note 3', 'Kiln note 2']]);
    // Its pages of older posts are not part of it, and the review says so.
    const page = plan.pages.find((p) => p.title === 'Stories from the kiln')!;
    expect(page.notes).toEqual([
      'Its list of posts shows the newest posts in a Posts section, without the pages of older posts the old site linked to.'
    ]);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('says a Query Loop put the site’s sticky posts first, from an export and a database alike, and lists into the import’s own blog', async () => {
    // Its sticky post protected by a password, which WordPress still lists first.
    const stuck = [
      POSTS[0].replace('<wp:status>', '<wp:is_sticky>1</wp:is_sticky><wp:post_password>clay</wp:post_password><wp:status>'),
      ...POSTS.slice(1)
    ];
    const note = 'Its Query Loop put the site’s sticky posts first: its Posts section lists every post by its date.';
    const s = site();
    const file = wxr([STORIES(queryLoop({})), ...stuck], [], TERMS);
    expect(commit(s, await read(file, s)).plan.pages[0].notes).toContain(note);
    // Told to leave them in date order, or of one category (an archive, which WordPress never puts them first in), or
    // with no sticky post at all, it lists as WordPress did.
    for (const [loop, posts] of [
      [queryLoop({ sticky: 'ignore' }), stuck],
      [queryLoop({ taxQuery: { category: [7] } }), stuck],
      [queryLoop({}), [POSTS[0].replace('<wp:status>', '<wp:is_sticky>0</wp:is_sticky><wp:status>'), ...POSTS.slice(1)]]
    ] as const)
      expect(commit(s, await read(wxr([STORIES(loop), ...posts], [], TERMS), s)).plan.pages[0].notes).not.toContain(note);
    const dir = mkdtempSync(join(scratch, 'dump-'));
    writeFileSync(join(dir, 'site.sql'), dumpOfSite(readWxr(readFileSync(file, 'utf8'), 'export.xml')));
    const dumped = await readWordPressDump(join(dir, 'site.sql'), pagesOf(s), undefined, knownPosts(s), true, ['post']);
    expect(commit(s, dumped as ParsedSource).plan.pages[0].notes).toContain(note);
    // Into a blog called Journal: the section lists Journal, wherever the design would look by itself.
    expect(Object.keys(s.collections)).toEqual([]);
    const journal = applyOperations(s, [
      { type: 'collection.create', collectionId: 'journal', name: 'Journal', route: '/journal/' } as EditOperation
    ]).state;
    const source = await read(file, journal);
    const plan = selectPlan(planPostImport(journal, source, '2026-12-06', { collectionId: 'journal' }), 'skip');
    const { after } = commit(journal, source, 'skip', plan);
    expect(sections(after, '/stories/').find((x) => x.componentId === 'blog.posts')!.props.collection).toBe('journal');
    expect(listed(after, '/stories/')).toEqual([['Kiln note 3', 'Kiln note 2']]);
  });

  it('lists the posts of the one of two categories of one name a Query Loop chose (#6282)', async () => {
    const s = site();
    const cat = (id: number, slug: string, name: string, parent = '') =>
      `<wp:category><wp:term_id>${id}</wp:term_id><wp:category_nicename>${slug}</wp:category_nicename><wp:category_parent>${parent}</wp:category_parent><wp:cat_name><![CDATA[${name}]]></wp:cat_name></wp:category>`;
    const terms = TERMS + cat(10, 'notes-kiln', 'Notes', 'kiln') + cat(11, 'notes-glaze', 'Notes', 'glaze');
    const posts = [kilnPost(1, ['notes-kiln', 'Notes']), kilnPost(2, ['notes-glaze', 'Notes'])];
    const { after } = commit(s, await read(wxr([STORIES(queryLoop({ taxQuery: { category: [11] } })), ...posts], [], terms), s));
    expect(sections(after, '/stories/').find((x) => x.componentId === 'blog.posts')!.props).toMatchObject({ category: 'Notes (Glaze)' });
    expect(listed(after, '/stories/')).toEqual([['Kiln note 2']]);
  });

  it('lists a Latest Posts block’s posts, of the one category it names, in a grid as it showed them', async () => {
    const s = site();
    const latest = `<!-- wp:latest-posts {"postsToShow":3,"categories":[{"id":7,"value":"Kiln"}],"displayFeaturedImage":true,"displayPostDate":true,"postLayout":"grid","columns":2} /-->`;
    const { plan, after } = commit(s, await read(wxr([STORIES(latest), ...POSTS], [], TERMS), s));
    const shown = sections(after, '/stories/');
    expect(shown.map((x) => x.componentId)).toEqual(['blog.posts', 'content.text']);
    expect(shown[0]).toMatchObject({
      variants: { layout: 'grid' },
      props: { category: 'Kiln', count: 3, columns: '2', showDate: true, showExcerpt: false, showAuthor: false }
    });
    expect(listed(after, '/stories/')).toEqual([['Kiln note 2', 'Kiln note 1']]);
    expect(plan.pages.find((p) => p.title === 'Stories from the kiln')!.notes).toEqual([]);
    // A Query Loop of one category by its ID, as newer editors keep it, and of one tag, the same way.
    const glazed = await read(wxr([STORIES(queryLoop({ taxQuery: { include: { category: [8] } } })), ...POSTS], [], TERMS), s);
    expect(listed(commit(s, glazed).after, '/stories/')).toEqual([['Kiln note 3']]);
    const tagged = POSTS.map((p, i) => (i === 0 ? `${p}<category domain="post_tag" nicename="raku"><![CDATA[Raku]]></category>` : p));
    const tag = '<wp:tag><wp:term_id>9</wp:term_id><wp:tag_slug>raku</wp:tag_slug><wp:tag_name><![CDATA[Raku]]></wp:tag_name></wp:tag>';
    const raku = commit(s, await read(wxr([STORIES(queryLoop({ taxQuery: { post_tag: [9] } })), ...tagged], [], TERMS + tag), s)).after;
    expect(sections(raku, '/stories/').find((x) => x.componentId === 'blog.posts')!.props).toMatchObject({ tag: 'Raku', category: '' });
    expect(listed(raku, '/stories/')).toEqual([['Kiln note 1']]);
    // A grid that showed no pictures is a list of words: the section's grid would show them.
    const words = commit(
      s,
      await read(wxr([STORIES('<!-- wp:latest-posts {"postLayout":"grid","columns":2} /-->'), ...POSTS], [], TERMS), s)
    );
    expect(postsOf(words.after, '/stories/')).toMatchObject({ variants: { layout: 'text' } });
    // As older editors kept a Query Loop's grid, with a Read more link of its own words.
    const older = block(
      'query',
      { query: { perPage: 3, inherit: false }, displayLayout: { type: 'flex', columns: 4 } },
      `<div class="wp-block-query">${block('post-template', null, '<!-- wp:post-featured-image /-->\n<!-- wp:post-title /-->\n<!-- wp:read-more {"content":"Read the field notes"} /-->')}</div>`
    );
    const grid = commit(s, await read(wxr([STORIES(older), ...POSTS], [], TERMS), s));
    // WordPress's own Read more words, and a newer grid's columns over an older one's.
    const marked = older.replace('Read the field notes', 'Read the <strong>field</strong> notes &amp; more');
    expect(postsOf(commit(s, await read(wxr([STORIES(marked), ...POSTS], [], TERMS), s)).after, '/stories/').props.readMoreLabel).toBe(
      'Read the field notes & more'
    );
    const plainMore = older.replace(' {"content":"Read the field notes"}', '');
    expect(plainMore).toContain('<!-- wp:read-more /-->');
    expect(postsOf(commit(s, await read(wxr([STORIES(plainMore), ...POSTS], [], TERMS), s)).after, '/stories/').props).toMatchObject({
      showReadMore: true,
      readMoreLabel: 'Read more'
    });
    const both =
      '<!-- wp:latest-posts {"displayFeaturedImage":true,"postLayout":"grid","columns":4,"layout":{"type":"grid","columnCount":2}} /-->';
    expect(postsOf(commit(s, await read(wxr([STORIES(both), ...POSTS], [], TERMS), s)).after, '/stories/').props.columns).toBe('2');
    // A newer layout that says nothing of a grid leaves the older settings standing, as WordPress reads them.
    const partial = '<!-- wp:latest-posts {"displayFeaturedImage":true,"postLayout":"grid","columns":4,"layout":{}} /-->';
    expect(postsOf(commit(s, await read(wxr([STORIES(partial), ...POSTS], [], TERMS), s)).after, '/stories/')).toMatchObject({
      variants: { layout: 'grid' },
      props: { columns: '4' }
    });
    expect(postsOf(grid.after, '/stories/')).toMatchObject({
      variants: { layout: 'grid' },
      props: { columns: '4', count: 3, showReadMore: true, readMoreLabel: 'Read the field notes', showExcerpt: false }
    });
  });

  it('lists a Spectra Post Grid’s posts in a grid as it showed them, and says one it can’t bring was left out (#6283)', async () => {
    const s = site();
    const grid =
      '<!-- wp:uagb/post-grid {"btnBorderStyle":"none","block_id":"81aba991","postsToShow":3,"displayPostAuthor":true,"displayPostComment":false} /-->';
    const { plan, after } = commit(s, await read(wxr([STORIES(grid), ...POSTS], [], TERMS), s));
    const shown = sections(after, '/stories/');
    expect(shown.map((x) => x.componentId)).toEqual(['blog.posts', 'content.text']);
    // Spectra's own defaults: a picture, the date and an excerpt, three columns, and its Read More link.
    expect(shown[0]).toMatchObject({
      variants: { layout: 'grid' },
      props: {
        count: 3,
        columns: '3',
        category: '',
        tag: '',
        showExcerpt: true,
        showDate: true,
        showAuthor: true,
        showCategories: false,
        showReadMore: true,
        readMoreLabel: 'Read more'
      }
    });
    expect(listed(after, '/stories/')).toEqual([['Kiln note 3', 'Kiln note 2', 'Kiln note 1']]);
    expect(text(shown[1].props.body as RichText)).toEqual(['p:Classes hold eight.']);
    expect(plan.pages.find((p) => p.title === 'Stories from the kiln')!.notes).toEqual([]);
    // Of one category, with its own words for the link and its taxonomy shown, without pictures, and paged.
    const kiln =
      '<!-- wp:uagb/post-grid {"categories":"7","displayPostTaxonomy":true,"ctaText":"Open the note","displayPostImage":false,"postPagination":true} /-->';
    const one = commit(s, await read(wxr([STORIES(kiln), ...POSTS], [], TERMS), s));
    expect(postsOf(one.after, '/stories/')).toMatchObject({
      variants: { layout: 'text' },
      props: { category: 'Kiln', count: 6, showCategories: true, readMoreLabel: 'Open the note' }
    });
    expect(listed(one.after, '/stories/')).toEqual([['Kiln note 2', 'Kiln note 1']]);
    expect(one.plan.pages[0].notes).toEqual([
      'Its list of posts shows the newest posts in a Posts section, without the pages of older posts the old site linked to.'
    ]);
    // One column is a list, and no link means none.
    const single = '<!-- wp:uagb/post-grid {"columns":1,"displayPostLink":false} /-->';
    expect(postsOf(commit(s, await read(wxr([STORIES(single), ...POSTS], [], TERMS), s)).after, '/stories/')).toMatchObject({
      variants: { layout: 'standard' },
      props: { showReadMore: false }
    });
    // Its cards show only the parts their layout names, each as its settings say, in the columns it chose.
    const plain =
      '<!-- wp:uagb/post-grid {"columns":2,"displayPostTaxonomy":true,"layoutConfig":[["uagb/post-title"],["uagb/post-taxonomy"]]} /-->';
    expect(postsOf(commit(s, await read(wxr([STORIES(plain), ...POSTS], [], TERMS), s)).after, '/stories/')).toMatchObject({
      variants: { layout: 'text' },
      props: { showExcerpt: false, showDate: false, showAuthor: false, showCategories: false, showReadMore: false }
    });
    const two = '<!-- wp:uagb/post-grid {"columns":2,"displayPostExcerpt":false} /-->';
    expect(postsOf(commit(s, await read(wxr([STORIES(two), ...POSTS], [], TERMS), s)).after, '/stories/')).toMatchObject({
      variants: { layout: 'grid' },
      props: { columns: '2', showExcerpt: false, showDate: true, showAuthor: false }
    });
    // Of one tag, and with another taxonomy named that it neither filters by nor shows.
    const tagged = POSTS.map((p, i) => (i === 0 ? `${p}<category domain="post_tag" nicename="raku"><![CDATA[Raku]]></category>` : p));
    const tag = '<wp:tag><wp:term_id>9</wp:term_id><wp:tag_slug>raku</wp:tag_slug><wp:tag_name><![CDATA[Raku]]></wp:tag_name></wp:tag>';
    const raku = commit(
      s,
      await read(wxr([STORIES('<!-- wp:uagb/post-grid {"categories":"9","taxonomyType":"post_tag"} /-->'), ...tagged], [], TERMS + tag), s)
    ).after;
    expect(postsOf(raku, '/stories/').props).toMatchObject({ tag: 'Raku', category: '' });
    expect(listed(raku, '/stories/')).toEqual([['Kiln note 1']]);
    // Settings of a type Spectra doesn't take, which WordPress reads as unset: every post, in its own card layout.
    for (const list of [
      '<!-- wp:uagb/post-grid {"taxonomyType":"product_cat"} /-->',
      '<!-- wp:uagb/post-grid {"categories":0,"layoutConfig":null} /-->'
    ])
      expect(listed(commit(s, await read(wxr([STORIES(list), ...POSTS], [], TERMS), s)).after, '/stories/'), list).toEqual([
        ['Kiln note 3', 'Kiln note 2', 'Kiln note 1']
      ]);
    // Its terms above the title, where its layout holds them.
    const above = '<!-- wp:uagb/post-grid {"displayPostTaxonomy":true,"displayPostTaxonomyAboveTitle":"aboveTitle"} /-->';
    expect(postsOf(commit(s, await read(wxr([STORIES(above), ...POSTS], [], TERMS), s)).after, '/stories/').props.showCategories).toBe(
      true
    );
    // Spectra lists a sticky post by its date, so nothing is said of it.
    const stuck = [POSTS[0].replace('<wp:status>', '<wp:is_sticky>1</wp:is_sticky><wp:status>'), ...POSTS.slice(1)];
    expect(commit(s, await read(wxr([STORIES(grid), ...stuck], [], TERMS), s)).plan.pages[0].notes).toEqual([]);
    // Any list it can't bring is said to be left out, never passed over as a page that comes in as it is.
    const note = 'A list of posts WordPress filled in where it was shown was left out: a Posts section can’t list the posts it chose.';
    for (const list of [
      '<!-- wp:uagb/post-grid {"orderBy":"title"} /-->',
      '<!-- wp:uagb/post-grid {"order":"asc"} /-->',
      '<!-- wp:uagb/post-grid {"postType":"page"} /-->',
      '<!-- wp:uagb/post-grid {"enableOffset":true,"postsOffset":2} /-->',
      '<!-- wp:uagb/post-grid {"displayPostContentRadio":"full_post"} /-->',
      '<!-- wp:uagb/post-grid {"displayPostTitle":false} /-->',
      '<!-- wp:uagb/post-grid {"categories":"7","taxonomyType":"product_cat"} /-->',
      '<!-- wp:uagb/post-grid {"taxonomyType":"product_cat","displayPostTaxonomy":true} /-->',
      '<!-- wp:uagb/post-grid {"categories":"0"} /-->',
      '<!-- wp:uagb/post-grid {"layoutConfig":[["uagb/post-image"],["uagb/post-excerpt"]]} /-->',
      '<!-- wp:uagb/post-masonry {"postsToShow":3} /-->',
      '<!-- wp:uagb/post-carousel /-->',
      '<!-- wp:uagb/post-timeline /-->'
    ]) {
      const { plan, after } = commit(s, await read(wxr([STORIES(list), ...POSTS], [], TERMS), s));
      expect(
        sections(after, '/stories/').map((x) => x.componentId),
        list
      ).toEqual(['content.text']);
      expect(plan.pages[0].notes, list).toContain(note);
    }
    // An offset that is switched off, or 0, skips nothing.
    for (const list of [
      '<!-- wp:uagb/post-grid {"enableOffset":false,"postsOffset":2} /-->',
      '<!-- wp:uagb/post-grid {"enableOffset":true} /-->'
    ])
      expect(
        sections(commit(s, await read(wxr([STORIES(list), ...POSTS], [], TERMS), s)).after, '/stories/').map((x) => x.componentId),
        list
      ).toContain('blog.posts');
    expect(postListCount('<!-- wp:uagb/post-grid /-->\n<!-- wp:uagb/post-grid-child /-->\n<!-- wp:uagb/post-masonry {} /-->')).toBe(2);
  });

  it('says a list it can’t bring was left out, its message for no results never shown in its place', async () => {
    const s = site();
    const note = (why: string) => `A list of posts WordPress filled in where it was shown was left out: ${why}`;
    const cases: Array<[string, string]> = [
      // Of one author, of the page's own query, of a category none of the posts the import brings is filed under.
      [queryLoop({ author: '3' }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ inherit: true }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ offset: 2 }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ sticky: 'only' }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ sticky: 'exclude' }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ offset: '2' }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ search: 'kiln' }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ taxQuery: { category: [1] } }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({ taxQuery: { category: [7, 8] } }), 'a Posts section can’t list the posts it chose.'],
      [queryLoop({}, '<!-- wp:post-title /-->\n<!-- wp:post-content /-->'), 'a Posts section can’t list the posts it chose.'],
      ['<!-- wp:latest-posts {"selectedAuthor":2} /-->', 'a Posts section can’t list the posts it chose.']
    ];
    for (const [list, why] of cases) {
      const { plan, after } = commit(s, await read(wxr([STORIES(list), ...POSTS], [], TERMS), s));
      expect(
        sections(after, '/stories/').map((x) => x.componentId),
        list
      ).toEqual(['content.text']);
      expect(words(after, '/stories/')).not.toContain(MESSAGE);
      expect(words(after, '/stories/')).toContain('Classes hold eight.');
      expect(plan.pages[0].notes, list).toContain(note(why));
    }
  });

  it('reads a Query Loop whose settings leave its own query out as one of its own, as WordPress does', async () => {
    const s = site();
    // No `inherit` among its settings, and its offset as a word.
    const loop = queryLoop({}).replace('"offset":0,', '').replace('"inherit":false', '"offset":"0"');
    expect(loop).not.toContain('inherit');
    const { after } = commit(s, await read(wxr([STORIES(loop), ...POSTS], [], TERMS), s));
    expect(listed(after, '/stories/')).toEqual([['Kiln note 3', 'Kiln note 2']]);
  });

  it('never lists posts from an empty source or an import that leaves posts out, and says why', async () => {
    const s = site();
    const note =
      'A list of posts WordPress filled in where it was shown was left out: the import doesn’t bring the site’s posts, and only them, into the blog.';
    // No posts at all: WordPress showed its message, which would be wrong once the blog has a post.
    const empty = commit(s, await read(wxr([STORIES(queryLoop({}))]), s));
    expect(sections(empty.after, '/stories/').map((x) => x.componentId)).toEqual(['content.text']);
    expect(words(empty.after, '/stories/')).not.toContain(MESSAGE);
    expect(empty.plan.pages[0].notes).toEqual([note]);
    // Posts left out of the import.
    const file = wxr([STORIES(queryLoop({})), ...POSTS], [], TERMS);
    const without = await readWordPress(file, pagesOf(s), undefined, knownPosts(s), true, []);
    const { plan, after } = commit(s, without);
    expect(sections(after, '/stories/').map((x) => x.componentId)).toEqual(['content.text']);
    expect(words(after, '/stories/')).not.toContain(MESSAGE);
    expect(plan.pages[0].notes).toEqual([note]);
    // Posts with another type of the site's, which the blog would list among them.
    const work = entry('portfolio', 40, 'A bowl', 'a-bowl', paragraph('Thrown.'));
    const mixed = await readWordPress(
      wxr([STORIES(queryLoop({})), ...POSTS, work], [], TERMS),
      pagesOf(s),
      undefined,
      knownPosts(s),
      true,
      ['post', 'portfolio']
    );
    expect(mixed.pages![0].notes).toEqual([note]);
    // Another type alone.
    const others = await readWordPress(
      wxr([STORIES(queryLoop({})), ...POSTS, work], [], TERMS),
      pagesOf(s),
      undefined,
      knownPosts(s),
      true,
      ['portfolio']
    );
    expect(others.pages![0].notes).toEqual([note]);
    // Its drafts alone: the list is the blog's, showing none until one is published.
    const drafts = POSTS.map((p) => p.replace('<wp:status>publish</wp:status>', '<wp:status>draft</wp:status>'));
    const later = commit(s, await read(wxr([STORIES(queryLoop({})), ...drafts], [], TERMS), s)).after;
    expect(listed(later, '/stories/')).toEqual([[]]);
    expect(words(later, '/stories/')).not.toContain(MESSAGE);
  });

  it('never brings the message as a post’s text, a page’s with footnotes, or an excerpt, and says the list was left out', async () => {
    const s = site();
    const teased = await read(
      wxr([
        entry(
          'post',
          31,
          'Teaser',
          'teaser',
          [paragraph('Lead.'), queryLoop({}), paragraph('On.'), '<!--more-->', paragraph('Rest.')].join('\n')
        )
      ]),
      s
    );
    expect(teased.posts[0].excerpt).toBe('Lead. On.');
    const body = [paragraph('Before.'), '<!--more-->', queryLoop({}), paragraph('After.')].join('\n');
    const source = await read(wxr([entry('post', 30, 'Roundup', 'roundup', body), ...POSTS], [], TERMS), s);
    const post = source.posts.find((p) => p.title === 'Roundup')!;
    expect(text(post.body)).toEqual(['p:Before.', 'p:After.']);
    expect(post.notes).toContain(
      'A list of posts WordPress filled in where it was shown was left out: a post’s text can’t list other posts.'
    );
    // A post's damaged message is said to be damaged too.
    const open = queryLoop({}).replace('<!-- /wp:query-no-results -->', '');
    const damagedPost = (await read(wxr([entry('post', 32, 'Open', 'open', open)]), s)).posts[0];
    expect(damagedPost.notes).toContain(
      'A Query Loop’s message for no results is damaged, so it came as its text: check that it doesn’t show beside the posts.'
    );
    const footnoted = `${paragraph('Baked<sup data-fn="fn1" class="fn"><a href="#fn1" id="fn1-link">1</a></sup>.')}\n${queryLoop({})}\n<!-- wp:footnotes /-->`;
    const page = (await read(wxr([entry('page', 20, 'Notes', 'notes', footnoted), ...POSTS], [], TERMS), s)).pages![0];
    expect(JSON.stringify(page.body)).not.toContain(MESSAGE);
    expect(page.notes).toContain(
      'A list of posts WordPress filled in where it was shown was left out: a Posts section can’t list the posts it chose.'
    );
  });

  it('says a damaged message for no results came as the page’s text, its words and the page’s after it kept', async () => {
    const s = site();
    const open = queryLoop({}).replace('<!-- /wp:query-no-results -->', '');
    const { plan, after } = commit(s, await read(wxr([STORIES(open), ...POSTS], [], TERMS), s));
    expect(words(after, '/stories/')).toContain('Classes hold eight.');
    expect(words(after, '/stories/')).toContain(MESSAGE);
    expect(plan.pages[0].notes).toContain(
      'A Query Loop’s message for no results is damaged, so it came as its text: check that it doesn’t show beside the posts.'
    );
  });

  it('never makes a Posts section of a Query Loop whose message for no results stays, its words kept as the page’s', async () => {
    // The same loop with its message as WordPress writes it is one.
    const s0 = site();
    expect(
      sections(commit(s0, await read(wxr([STORIES(queryLoop({})), ...POSTS], [], TERMS), s0)).after, '/stories/').some(
        (x) => x.componentId === 'blog.posts'
      )
    ).toBe(true);
    for (const opener of ['<!--wp:query-no-results -->', '<!--wp:query-no-results {"className":"notice"} -->']) {
      const s = site();
      const lookalike = queryLoop({})
        .replace('<!-- wp:query-no-results -->', opener)
        .replace('<!-- /wp:query-no-results -->', '<!--/wp:query-no-results -->');
      const { plan, after } = commit(s, await read(wxr([STORIES(lookalike), ...POSTS], [], TERMS), s));
      expect(words(after, '/stories/')).toContain(MESSAGE);
      expect(sections(after, '/stories/').some((x) => x.componentId === 'blog.posts')).toBe(false);
      expect(plan.pages[0].notes).toContain(
        'A Query Loop’s message for no results is damaged, so it came as its text: check that it doesn’t show beside the posts.'
      );
      expect(plan.pages[0].notes.some((n) => n.startsWith('A list of posts WordPress filled in where it was shown was left out'))).toBe(
        true
      );
    }
  });

  it('says a list it can’t bring was left out beside one it reads more leniently than WordPress', async () => {
    const s = site();
    const both = '<!--wp:latest-posts /-->\n<!-- wp:latest-posts {"selectedAuthor":2} /-->';
    const { plan, after } = commit(s, await read(wxr([STORIES(both), ...POSTS], [], TERMS), s));
    expect(sections(after, '/stories/').filter((x) => x.componentId === 'blog.posts')).toHaveLength(1);
    // A slash against its name and spaced from the comment's end is no block's, as the layouts read it.
    expect(postListCount('<!-- wp:latest-posts/ -->')).toBe(0);
    expect(postListCount('<!-- wp:latest-posts / -->')).toBe(1);
    // Its settings' end spaced, as the layouts read it too.
    const spaced = both.replace('<!--wp:latest-posts /-->', '<!-- wp:latest-posts / -->');
    expect((await read(wxr([STORIES(spaced), ...POSTS], [], TERMS), s)).pages![0].notes).toContain(
      'A list of posts WordPress filled in where it was shown was left out: a Posts section can’t list the posts it chose.'
    );
    expect(plan.pages[0].notes).toContain(
      'A list of posts WordPress filled in where it was shown was left out: a Posts section can’t list the posts it chose.'
    );
  });

  it('says a list the page can’t give a section of its own, or a page already here has none for, was left out', async () => {
    const s = site();
    // Lines and buttons enough that the page's layouts come as its text: its list with them, as nothing.
    const rows = Array.from(
      { length: 12 },
      (_, i) => `${paragraph(`Line ${i + 1}.`)}\n${buttons(button(`Button ${i + 1}`, 'https://shop.example/'))}`
    );
    const long = entry('page', 20, 'Stories from the kiln', 'stories', [queryLoop({}), ...rows].join('\n'));
    const { plan } = commit(s, await read(wxr([long, ...POSTS], [], TERMS), s));
    expect(plan.pages[0].notes).toContain(
      'A list of posts WordPress filled in where it was shown was left out: the page could not give it a Posts section of its own.'
    );
    expect(plan.pages[0].notes.join(' ')).not.toContain('pages of older posts');
    // A page imported before without a list, which has one now: updated, its text alone comes, and it says so.
    const first = commit(s, await read(wxr([STORIES(paragraph('Soon.')), ...POSTS], [], TERMS), s)).after;
    const again = selectPlan(
      planPostImport(first, await read(wxr([STORIES(queryLoop({})), ...POSTS], [], TERMS), first), '2026-12-06'),
      'update'
    );
    expect(again.pages[0].notes).toContain(
      'A list of posts WordPress filled in where it was shown was left out: the page already here has no Posts section the import made for it.'
    );
  });

  it('reads a database backup’s Query Loop the same way, gzipped', async () => {
    const s = site();
    const dir = mkdtempSync(join(scratch, 'dump-'));
    const wxrSite = readWxr(readFileSync(wxr([STORIES(queryLoop({})), ...POSTS], [], TERMS), 'utf8'), 'export.xml');
    writeFileSync(join(dir, 'site.sql.gz'), gzipSync(dumpOfSite(wxrSite)));
    const source = await readWordPressDump(join(dir, 'site.sql.gz'), pagesOf(s), undefined, knownPosts(s), true, ['post']);
    expect('kind' in source && source.kind).toBe('wordpress');
    const { after } = commit(s, source as ParsedSource);
    expect(sections(after, '/stories/').map((x) => x.componentId)).toEqual(['blog.posts', 'content.text']);
    expect(words(after, '/stories/')).not.toContain(MESSAGE);
    expect(listed(after, '/stories/')).toEqual([['Kiln note 3', 'Kiln note 2']]);
  });

  it('takes out every message for no results as WordPress’s parser reads them, and leaves one it doesn’t end as text', () => {
    const q = (inner: string) => `<!-- wp:query {"query":{}} --><div>${inner}</div><!-- /wp:query -->`;
    const msg = block('query-no-results', null, paragraph('None.'));
    const cut = (t: string) => withoutListMessages(t);
    for (const [t, text] of [
      [`<p>A</p>${q(`<i>x</i>${msg}<b>y</b>`)}<p>B</p>`, `<p>A</p>${q('<i>x</i><b>y</b>')}<p>B</p>`],
      // Nested in one: the outer goes whole. Two side by side: both go.
      [`<p>A</p>${block('query-no-results', null, q(msg))}<p>B</p>`, '<p>A</p><p>B</p>'],
      [`<p>A</p>${msg}<p>B</p>${msg}<p>C</p>`, '<p>A</p><p>B</p><p>C</p>'],
      // A core/ name, settings of its own however long, and one that holds nothing.
      ['<p>A</p><!-- wp:core/query-no-results {"a":1} --><p>None.</p><!-- /wp:core/query-no-results --><p>B</p>', '<p>A</p><p>B</p>'],
      [`<!-- wp:query-no-results {"a":"${'x'.repeat(20_000)}"} --><p>None.</p><!-- /wp:query-no-results --><p>Keep</p>`, '<p>Keep</p>'],
      ['<p>A</p><!-- wp:query-no-results /--><p>B</p>', '<p>A</p><p>B</p>'],
      // Blocks inside it, however deep, a closer with settings, and comments WordPress doesn't read as blocks.
      [
        '<!-- wp:group -->'.repeat(30) + msg + '<!-- /wp:group -->'.repeat(30),
        '<!-- wp:group -->'.repeat(30) + '<!-- /wp:group -->'.repeat(30)
      ],
      ['<!-- wp:query-no-results --><!-- wp:group --><p>F</p><!-- /wp:group {} --><!-- /wp:query-no-results -->B', 'B'],
      [
        `<!-- wp:query-no-results --><!-- wp:html --><p>F</p><!-- /wp:group editorial marker --><!-- /wp:html --><!-- /wp:query-no-results -->B`,
        'B'
      ],
      // Ones WordPress doesn't read, around one it does: a loop's settings never closed, then its closer with none open.
      [`<!-- wp:query {broken -->${msg}<!-- /wp:query --><p>Keep</p>`, '<!-- wp:query {broken --><!-- /wp:query --><p>Keep</p>'],
      ['<p>A</p>', '<p>A</p>']
    ])
      expect(cut(t), t.slice(0, 80)).toEqual({ text, damaged: false });
    // One WordPress doesn't end with its own closer, or doesn't read as a block, stays as the text it is, said to be.
    for (const t of [
      // Left open, to its Query Loop's end or the text's, or with a block left open inside it.
      q('<!-- wp:query-no-results --><p>None.</p>') + '<p>Keep</p>',
      '<p>A</p><!-- wp:query-no-results --><p>None.</p><p>Keep</p>',
      '<!-- wp:query-no-results --><!-- wp:group -->hidden<!-- /wp:query-no-results --><p>Keep</p>',
      // Ended by another block's closer: a loop's, or a group's with none open inside it.
      'A<!-- wp:query-no-results -->hidden<!-- /wp:query -->Keep',
      q('<!-- wp:query-no-results -->x<!-- /wp:query-no-results note -->Keep'),
      q(`<!-- wp:query-no-results --><p>Fallback</p><!-- /wp:group -->${paragraph('Keep')}<!-- /wp:query-no-results -->`),
      `<!-- wp:query-no-results --><!--wp:group --><p>F</p><!-- /wp:group --><p>Keep</p><!-- /wp:query-no-results -->`,
      // Comments WordPress doesn't read as one: no space, a no-break space, words, or settings never closed.
      '<p>A</p><!--wp:query-no-results --><p>Keep</p><!--/wp:query-no-results -->',
      '<p>A</p><!-- wp:query-no-results --><p>Keep</p><!-- /wp:query-no-results -->',
      '<p>A</p><!-- wp:query-no-results editorial note --><p>Keep</p>',
      '<p>A</p><!-- wp:query-no-results-->',
      '<!-- wp:query-no-results {editor note --><p>None.</p><!-- /wp:query-no-results --><p>Keep</p>',
      // A closer that holds nothing, which WordPress reads as a block of its own.
      '<p>A</p><!-- /wp:query-no-results /--><p>Keep</p>',
      // Read apart by WordPress's parsers: a block comment that isn't one whole HTML comment (settings borrowed from
      // another comment, or one inside an editorial comment), or a vertical tab.
      '<!-- wp:query-no-results {broken --><p>Keep</p><!-- editorial {} --><!-- /wp:query-no-results -->',
      `${q(`<!-- wp:group {broken -->${msg.replace('query-no-results -->', 'query-no-results {"className":"notice"} -->')}`)}<p>Keep</p>`,
      `<!-- editorial <!-- wp:query-no-results --><p>Keep</p><!-- /wp:query-no-results -->`,
      '<!--\vwp:query-no-results --><p>Keep</p><!-- /wp:query-no-results -->',
      '<!--\fwp:query-no-results --><p>Keep</p><!-- /wp:query-no-results -->',
      // A comment a browser ends at `--!>`, whose settings WordPress's older parser reads on into the next.
      '<!-- wp:query-no-results {broken --!><p>Keep</p><!-- editorial {} --><!-- /wp:query-no-results -->',
      `<!-- \v/wp:group -->${q(msg)}`,
      // After a closer with none open, which leaves the rest as plain HTML.
      `A<!-- /wp:query -->${msg}B`,
      // Inside a loop's settings that run past its comment, to the first that end as settings do.
      `<!-- wp:query {broken -->${msg}<!-- wp:paragraph {"align":"center"} --><p>Keep</p><!-- /wp:paragraph -->`
    ])
      expect(cut(t), t.slice(0, 80)).toEqual({ text: t, damaged: true });
    // Many, open and never closed, or settings never closed, are read in time.
    const t = performance.now();
    cut(`${'<!-- wp:query-no-results -->'.repeat(20_000)}${'<!-- /wp:query -->'.repeat(20_000)}`);
    cut(`${'<!-- wp:query {'.repeat(20_000)}<!-- wp:query-no-results -->${'} x'.repeat(20_000)}`);
    cut(`${'<!--x--!>'.repeat(40_000)}${'x'.repeat(100_000)}-->${msg}`);
    postListCount(`<!-- wp:query${' '.repeat(100_000)}x-->`);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe('an accordion’s titles (#6218)', () => {
  const header = (title: string) =>
    `<button class="kt-blocks-accordion-header kt-acccordion-button-label-show" type="button"><span class="kt-blocks-accordion-title-wrap"><span class="kt-blocks-accordion-title">${title}</span></span><span class="kt-blocks-accordion-icon-trigger"></span></button>`;
  const pane = (n: number, title: string, answer: string) =>
    `<!-- wp:kadence/pane {"uniqueID":"9_${n}"} --><div class="wp-block-kadence-pane kt-accordion-pane kt-accordion-pane-${n}"><div class="kt-accordion-header-wrap">${header(title)}</div><div class="kt-accordion-panel"><div class="kt-accordion-panel-inner"><!-- wp:paragraph --><p>${answer}</p><!-- /wp:paragraph --></div></div></div><!-- /wp:kadence/pane -->`;
  const kadence = `<!-- wp:kadence/accordion {"uniqueID":"9_a","paneCount":3} --><div class="wp-block-kadence-accordion alignnone"><div class="kt-accordion-wrap kt-accordion-has-3-panes"><div class="kt-accordion-inner-wrap">${pane(1, 'What should I bring?', 'A mug and a tin.')}${pane(2, 'Which entrance do I use?', 'The blue door.')}${pane(3, 'When should I arrive?', 'At 08:45.')}</div></div></div><!-- /wp:kadence/accordion -->`;

  const one = async (body: string, type = 'page') => {
    const s = site();
    const source = await read(wxr([entry(type, 3, 'Workshop', 'workshop', body)]), s);
    const [post] = [...(source.pages ?? []), ...source.posts];
    return post;
  };

  it('keeps each question above its answer, and says the panels no longer open and close', async () => {
    for (const type of ['page', 'post']) {
      const post = await one(kadence, type);
      expect(text(post.body)).toEqual([
        'h3:What should I bring?',
        'p:A mug and a tin.',
        'h3:Which entrance do I use?',
        'p:The blue door.',
        'h3:When should I arrive?',
        'p:At 08:45.'
      ]);
      expect(post.notes).toEqual([
        '3 accordion titles became headings, each above its text, which is now always shown: there are no panels to open and close.'
      ]);
    }
  });

  it('keeps a heading’s own level and drops the open and close mark, a real form’s buttons still left out', async () => {
    const core = `<!-- wp:accordion --><div class="wp-block-accordion"><!-- wp:accordion-item --><div class="wp-block-accordion-item"><!-- wp:accordion-heading --><h4 class="wp-block-accordion-heading"><button type="button" class="wp-block-accordion-heading__toggle"><span class="wp-block-accordion-heading__toggle-title">Is there parking?</span><span class="wp-block-accordion-heading__toggle-icon" aria-hidden="true">+</span></button></h4><!-- /wp:accordion-heading --><!-- wp:accordion-panel --><div role="region" class="wp-block-accordion-panel"><!-- wp:paragraph --><p>By the barn.</p><!-- /wp:paragraph --></div><!-- /wp:accordion-panel --></div><!-- /wp:accordion-item --></div><!-- /wp:accordion -->`;
    const handWritten = `<!-- wp:html --><h2><button aria-expanded="false" aria-controls="x">Can I bring a dog?</button></h2><div id="x"><p>On a lead.</p></div><!-- /wp:html -->`;
    const form = `<!-- wp:html --><form><input name="email"><button type="submit">Send</button><button aria-expanded="false">Menu</button></form><!-- /wp:html -->`;
    const post = await one(core + handWritten + form);
    expect(text(post.body)).toEqual(['h4:Is there parking?', 'p:By the barn.', 'h2:Can I bring a dog?', 'p:On a lead.']);
    expect(post.notes).toEqual([
      'Left out 3 form fields and buttons.',
      '2 accordion titles became headings, each above its text, which is now always shown: there are no panels to open and close.'
    ]);
  });

  it('keeps a title whose shown words are all hidden from screen readers, and never a form’s submit button', async () => {
    const hidden = header('<span aria-hidden="true">Where do we park?</span>');
    const submit = '<form><h2><button type="submit" aria-expanded="false">Send</button></h2></form>';
    const inForm = '<form><h2><button aria-expanded="false">Choose</button></h2></form>';
    const post = await one(`<!-- wp:html -->${hidden}<p>By the barn.</p>${submit}${inForm}<!-- /wp:html -->`);
    expect(text(post.body)).toEqual(['h3:Where do we park?', 'p:By the barn.']);
    expect(post.notes).toContain('Left out 2 form fields and buttons.');
  });

  it('leaves a published page’s buttons out, whose closed panels’ answers it never shows', () => {
    const report = emptyReport();
    const body = htmlToRichText(
      `${header('Where do we park?')}<div hidden><p>By the barn.</p></div><p>Open daily.</p>`,
      { image: () => null, link: () => null, published: { display: () => null } },
      report
    );
    expect(text(body)).toEqual(['p:Open daily.']);
    expect(report).toMatchObject({ forms: 1, panels: 0 });
  });
});

describe('the heading above a page’s list of posts (#6291)', () => {
  const LATEST = '<!-- wp:latest-posts {"postsToShow":3,"displayPostDate":true} /-->';
  const page = (top: string) => entry('page', 20, 'Stories from the kiln', 'stories', [paragraph('Our notes.'), top, LATEST].join('\n'));

  it('heads the list it is above, rather than a section of its own over it', async () => {
    const s = site();
    const { after } = commit(s, await read(wxr([page(heading('From the ferry desk')), ...POSTS], [], TERMS), s));
    const shown = sections(after, '/stories/');
    expect(shown.map((x) => [x.componentId, x.props.heading])).toEqual([
      ['content.text', ''],
      ['blog.posts', 'From the ferry desk']
    ]);
    expect(text(shown[0].props.body as RichText)).toEqual(['p:Our notes.']);
  });

  it('leaves a heading with more than plain words in the text, where it keeps them', async () => {
    const s = site();
    const { after } = commit(s, await read(wxr([page(heading('From the <em>ferry</em> desk')), ...POSTS], [], TERMS), s));
    const shown = sections(after, '/stories/');
    expect(shown.map((x) => x.componentId)).toEqual(['content.text', 'content.text', 'blog.posts']);
    expect(shown[1].props.heading).toBe('From the ferry desk');
    expect(shown[2].props.heading).toBe('');
  });

  it('updating, takes the heading from the text only while the list still shows it, so a changed one is never lost', async () => {
    const s = site();
    const { after } = commit(s, await read(wxr([page(heading('From the ferry desk')), ...POSTS], [], TERMS), s));
    // The same words again: the list keeps them, and no section comes for them.
    const same = commit(after, await read(wxr([page(heading('From the ferry desk')), ...POSTS], [], TERMS), after), 'update').after;
    expect(sections(same, '/stories/').map((x) => [x.componentId, x.props.heading])).toEqual(
      sections(after, '/stories/').map((x) => [x.componentId, x.props.heading])
    );
    // New words: the list the import made is left as it is, and they come as text above it.
    const renamed = commit(after, await read(wxr([page(heading('Harbour departures')), ...POSTS], [], TERMS), after), 'update').after;
    const shown = sections(renamed, '/stories/');
    expect(shown.map((x) => x.componentId)).toEqual(['content.text', 'content.text', 'blog.posts']);
    expect([shown[1].props.heading, shown[2].props.heading]).toEqual(['Harbour departures', 'From the ferry desk']);
  });
});
