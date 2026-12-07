/**
 * The Layout choice of a collection's index (#2621): the ready-made layouts its index and archives can take, written as
 * plain Svelte and CSS, what each shows, and a layout of its own never discarded without being asked to.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { ARCHIVE_LAYOUTS, resolveArchivePreset, type ArchivePreset } from '@shared/archive-presets';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { publicationPlan, siteLinks } from '@generator/checks';
import { visitorTextFor } from '@shared/visitor-text';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

const PHOTO: AssetRecord = {
  id: 'a_kiln',
  name: 'Kiln',
  file: 'static/assets/kiln-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  width: 1200,
  height: 800,
  hash: 'h',
  kind: 'image',
  createdAt: '2026-01-01',
  description: 'The studio kiln',
  variants: [{ width: 480, file: 'static/assets/kiln-1a2b3c4d-480w.jpg' }]
} as AssetRecord;

const post = (entryId: string, title: string, publishedAt: string, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft: false,
    body: [`${title} body.`],
    excerpt: `${title} in short.`,
    authors: [{ credit: 'Mara Quinn' }],
    featuredImage: PHOTO.id,
    terms: { categories: ['news'] },
    ...extra
  }) as EditOperation;

/** Four published posts with pictures, newest first: Delta, Charlie, Bravo, Alpha. */
function blog(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.site.language = 'en-GB';
  start.assets.assets[PHOTO.id] = PHOTO;
  return run(
    start,
    {
      type: 'collection.create',
      collectionId: 'posts',
      taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' } } } }
    } as EditOperation,
    post('en_alpha', 'Alpha', '2026-01-01'),
    post('en_bravo', 'Bravo', '2026-02-01'),
    post('en_charlie', 'Charlie', '2026-03-01'),
    post('en_delta', 'Delta', '2026-04-01')
  );
}

const set = (s: ProjectState, archivePreset: ArchivePreset | null, more: Record<string, unknown> = {}) =>
  run(s, { type: 'collection.update', collectionId: 'posts', archivePreset, ...more } as EditOperation);

const INDEX = 'src/routes/blog/+page.svelte';
const files = (s: ProjectState) => generateProject(publishedState(s));
const index = (s: ProjectState, file = INDEX) => files(s).get(file)!;
const markup = (source: string) => source.slice(0, source.indexOf('<style>'));
const style = (source: string) => source.slice(source.indexOf('<style>'));
/** What the build of the exported project says of the page's styles. */
const unused = (source: string) =>
  compile(source, { generate: 'server' })
    .warnings.filter((w) => w.code === 'css_unused_selector')
    .map((w) => w.message);
const order = (source: string) =>
  [...markup(source).matchAll(/class="so-archive__(?:title|post-title)"><a [^>]*>\{"([^"]+)"\}/g)].map((m) => m[1]);
const count = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].length;

describe('the index layout choice', () => {
  it('is Featured first when nothing is chosen, with the lead on the first page of the index alone', () => {
    const s = run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2 } as EditOperation);
    expect(resolveArchivePreset(s.collections.posts.settings)).toMatchObject({
      chosen: 'featured',
      layout: 'featured',
      columns: 3,
      shape: '3/2'
    });
    // Choosing it by name writes the same pages.
    expect([...files(set(s, { layout: 'featured' }))]).toEqual([...files(s)]);
    const first = index(s);
    // The newest leads, and is not listed again.
    expect(order(first)).toEqual(['Delta', 'Charlie']);
    expect(first).toMatch(/so-archive__card--lead so-archive__card--split">(?:(?!<\/article>)[\s\S])*\{"Delta"\}/);
    expect(count(markup(first), /so-archive__card--lead/g)).toBe(1);
    expect(markup(first)).toContain('<ul class="so-archive__grid">');
    for (const other of ['src/routes/blog/page/2/+page.svelte', 'src/routes/blog/category/news/+page.svelte']) {
      expect(index(s, other), other).not.toContain('so-archive__card--lead');
      expect(index(s, other), other).toContain('<ul class="so-archive__grid">');
    }
  });

  const LIST: Record<(typeof ARCHIVE_LAYOUTS)[number], RegExp> = {
    standard: /<ul class="so-archive__list so-archive__list--narrow">/,
    'image-left': /<ul class="so-archive__list">/,
    'image-right': /<ul class="so-archive__list">/,
    alternating: /<ul class="so-archive__list">/,
    grid: /<ul class="so-archive__grid">/,
    masonry: /<ul class="so-archive__masonry">/,
    featured: /<ul class="so-archive__grid">/,
    full: /<ul class="so-archive__list so-archive__list--narrow">/,
    text: /<ul class="so-archive__list so-archive__list--narrow">/
  };

  it.each(ARCHIVE_LAYOUTS)('writes %s as plain Svelte and CSS, on the index and its archives', (layout) => {
    const s = set(blog(), { layout, show: { readMore: true } }, { pageSize: 3 });
    expect(validateState(s).filter((i) => i.severity === 'error')).toEqual([]);
    const out = files(s);
    for (const file of [INDEX, 'src/routes/blog/page/2/+page.svelte', 'src/routes/blog/category/news/+page.svelte']) {
      const source = out.get(file)!;
      expect(source, file).toMatch(LIST[layout]);
      expect(unused(source), file).toEqual([]);
      expect(source, file).not.toMatch(/data-so-|\.siteorigin|siteorigin-builder/);
      // What each layout alone draws.
      expect(source.includes('so-archive__card--side'), file).toBe(
        layout === 'image-left' || layout === 'image-right' || layout === 'alternating'
      );
      expect(source.includes('<article class="so-archive__post">'), file).toBe(layout === 'full');
      expect(source.includes('<SoImage'), file).toBe(layout !== 'text');
      expect(source.includes('class="so-archive__photo"'), file).toBe(layout === 'masonry' || layout === 'full');
      // The site's own tokens style it.
      expect(style(source), file).toContain('var(--so-');
    }
    const first = out.get(INDEX)!;
    // Every post once, newest first, whatever the layout.
    expect(order(first)).toEqual(['Delta', 'Charlie', 'Bravo']);
    expect(first.includes('so-archive__card--lead')).toBe(layout === 'featured');
  });

  it('keeps one post with a picture, and one without, free of unused styles in every layout', () => {
    const start = run(
      blog(),
      { type: 'collection.update', collectionId: 'posts', pageSize: 1 } as EditOperation,
      post('en_words', 'Words', '2026-05-01', { featuredImage: undefined, terms: {}, body: [] })
    );
    for (const layout of ARCHIVE_LAYOUTS) {
      const s = set(start, { layout, columns: 4, imageShape: '1/1' });
      // The newest, alone on the first page, has no picture (Featured first leads with it).
      expect(index(s), layout).not.toContain('<SoImage');
      for (const [file, source] of files(s))
        if (file.startsWith('src/routes/blog/') && file.endsWith('+page.svelte') && source.includes('class="so-archive"'))
          expect(unused(source), `${layout} ${file}`).toEqual([]);
    }
  });

  it('puts the picture first and beside the text only from tablets, on the side the layout names', () => {
    const sides = (layout: ArchivePreset['layout'], language?: string) => {
      const s = language
        ? run(set(blog(), { layout }), { type: 'collection.update', collectionId: 'posts', language } as EditOperation)
        : set(blog(), { layout });
      const source = [...files(s)].find(([file, text]) => file.endsWith('blog/+page.svelte') && text.includes('so-archive__list'))![1];
      return {
        source,
        flipped: [
          ...markup(source).matchAll(
            /<article class="so-archive__card so-archive__card--side( so-archive__card--flip)?">\s*<div class="so-archive__media"><SoImage [^\n]*<\/div>\s*<div class="so-archive__text">/g
          )
        ].map((m) => !!m[1])
      };
    };
    expect(sides('image-left').flipped).toEqual([false, false, false, false]);
    expect(sides('image-right').flipped).toEqual([true, true, true, true]);
    expect(sides('alternating').flipped).toEqual([false, true, false, true]);
    // Left and right are the screen's own, in text running either way; alternating starts where reading starts.
    expect(sides('image-left', 'ar').flipped).toEqual([true, true, true, true]);
    expect(sides('image-right', 'ar').flipped).toEqual([false, false, false, false]);
    expect(sides('alternating', 'ar').flipped).toEqual([false, true, false, true]);
    // Side by side only within the wide-screen query: below it the card stays the column it is, picture on top.
    const css = style(sides('alternating').source);
    expect(css).toMatch(/@media \(min-width: 768px\) \{\s*\.so-archive__card--side \{\s*display: grid;/);
    expect(count(css, /grid-template-columns: minmax\(0, [23]fr\)/g)).toBe(2);
    expect(css).not.toMatch(/\n\t\.so-archive__card--side \{/);
  });

  it('lays out Grid and Masonry in the columns chosen, cropping pictures to one shape or none', () => {
    const grid = index(set(blog(), { layout: 'grid', columns: 4, imageShape: '1/1' }));
    expect(markup(grid)).toContain('<ul class="so-archive__grid so-archive__grid--4">');
    expect(style(grid)).toMatch(/@media \(min-width: 1280px\) \{\s*\.so-archive__grid--4 \{\s*grid-template-columns: repeat\(4,/);
    expect(style(grid)).toContain('aspect-ratio: 1 / 1;');
    expect(grid).toContain('(min-width: 1280px) 25vw');
    const masonry = index(set(blog(), { layout: 'masonry', columns: 2, imageShape: '1/1' }));
    expect(markup(masonry)).toContain('<ul class="so-archive__masonry so-archive__masonry--2">');
    expect(style(masonry)).toMatch(/\.so-archive__masonry--2 \{\s*column-count: 2;/);
    expect(style(masonry)).toContain('break-inside: avoid;');
    // Uncropped: no rule gives its pictures a shape.
    expect(masonry).toContain('class="so-archive__photo"');
    expect(style(masonry)).not.toContain('aspect-ratio');
    // Standard's pictures are wide unless told otherwise.
    expect(style(index(set(blog(), { layout: 'standard' })))).toContain('aspect-ratio: 16 / 9;');
  });

  it('shows each part of a post only while the layout is asked to', () => {
    const shown = (preset: ArchivePreset) => {
      const m = markup(index(set(blog(), preset)));
      return ['excerpt', 'meta', 'category', 'more']
        .filter((part) => m.includes(`so-archive__${part}"`))
        .concat(/<time /.test(m) ? ['date'] : [], m.includes('Mara Quinn') ? ['author'] : []);
    };
    expect(shown({ layout: 'grid' })).toEqual(['excerpt', 'meta', 'category', 'date', 'author']);
    expect(shown({ layout: 'grid', show: { excerpt: false, date: false, author: false, categories: false } })).toEqual([]);
    expect(shown({ layout: 'grid', show: { date: false, readMore: true } })).toEqual(['excerpt', 'meta', 'category', 'more', 'author']);
    // Text only is a title, date and excerpt, and has no pictures whatever else it is asked to show.
    expect(shown({ layout: 'text' })).toEqual(['excerpt', 'meta', 'date']);
    expect(index(set(blog(), { layout: 'text', imageShape: '1/1' }))).not.toMatch(/SoImage|so-archive__image|aspect-ratio/);
    // Read more is a cue: the title's link stays each post's one link.
    const more = markup(index(set(blog(), { layout: 'grid', show: { readMore: true, categories: false } })));
    expect(more).toContain('<span class="so-archive__more" aria-hidden="true">{"Read more"}</span>');
    expect(count(more, /<a href=\{resolve\("\/blog\/delta\/"\)\}>/g)).toBe(1);
  });

  it('shows each post whole in Full post, its headings a level down and its section links leading to its page', () => {
    const body = [
      { type: 'h2', spans: [{ text: 'Firing' }] },
      { type: 'h3', spans: [{ text: 'Loading' }] },
      { type: 'h4', spans: [{ text: 'Cooling' }] },
      { type: 'p', spans: [{ text: 'See ' }, { text: 'the schedule', link: { type: 'anchor', target: 'schedule' } }] },
      { type: 'image', assetId: PHOTO.id, alt: 'Shelves', caption: 'The shelves' }
    ];
    const s = set(run(blog(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_delta', body } as EditOperation), {
      layout: 'full'
    });
    const source = index(s);
    const m = markup(source);
    expect(source).toContain('import SoRichText from');
    expect(count(m, /<article class="so-archive__post">/g)).toBe(4);
    expect(m).toContain('<h2 class="so-archive__post-title"><a href={resolve("/blog/delta/")}>{"Delta"}</a></h2>');
    expect(m).toContain('"type":"h3"');
    expect(m).toContain('"type":"h5"');
    expect(m).not.toContain('"type":"h2"');
    expect(m).toContain('/blog/delta/#schedule');
    expect(m).toContain('The shelves');
    expect(m).toContain('"type":"h4"');
    for (const title of ['Alpha', 'Bravo', 'Charlie']) expect(m).toContain(`${title} body.`);
    // The whole post is there: no excerpt of it, and no card covering its links.
    expect(m).not.toMatch(/so-archive__(excerpt|more|card)\b/);
    expect(style(source)).toContain(':global(.so-article-body .so-rich__figure)');
    expect(style(source)).not.toContain('::after');
    expect(unused(source)).toEqual([]);
    expect(files(s).get('src/lib/siteorigin/runtime/RichText.svelte')).toContain('<h5>');
  });

  it('falls back to Standard for Full post while the entries have no text of their own', () => {
    const s = run(
      createStarterState('business', 'Riverside Studio', false),
      {
        type: 'collection.create',
        collectionId: 'projects',
        name: 'Projects',
        route: '/projects/',
        hasBody: false,
        archivePreset: { layout: 'full' }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_one',
        title: 'One',
        excerpt: 'A short account.',
        draft: false
      } as EditOperation
    );
    expect(resolveArchivePreset(s.collections.projects.settings)).toMatchObject({ chosen: 'full', layout: 'standard' });
    const source = index(s, 'src/routes/projects/+page.svelte');
    expect(source).toContain('<ul class="so-archive__list so-archive__list--narrow">');
    expect(source).toContain('<article class="so-archive__card">');
    expect(source).toContain('A short account.');
    expect(source).not.toContain('SoRichText');
    // The choice stays, and takes effect once entries have text.
    const written = run(s, { type: 'collection.update', collectionId: 'projects', hasBody: true } as EditOperation);
    expect(resolveArchivePreset(written.collections.projects.settings).layout).toBe('full');
  });

  it('draws visitor browsing’s results in the layout, with its options and no unused styles', () => {
    const browsing = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      pageSize: 2,
      browse: { search: true }
    } as EditOperation);
    const results = (source: string) => source.slice(source.indexOf('{#snippet results'), source.indexOf('{/snippet}') + 10);
    const listOf = (source: string) => source.match(/<ul class="(so-archive__(?:grid|masonry|list)[^"]*)">/)![1];
    const classesOf = (source: string) => [...new Set([...source.matchAll(/so-archive__[a-z-]+/g)].map((m) => m[0]))].sort();
    for (const layout of ARCHIVE_LAYOUTS) {
      const out = files(set(browsing, { layout, columns: 4, imageShape: '1/1', show: { readMore: true } }));
      for (const file of [INDEX, 'src/routes/blog/page/2/+page.svelte']) {
        const source = out.get(file)!;
        expect(source, `${layout} ${file}`).toContain('{#snippet results(entries)}');
        expect(unused(source), `${layout} ${file}`).toEqual([]);
      }
      const page = markup(out.get(INDEX)!);
      const live = results(page);
      // Full post has no body among results, and Featured first no lead: each is drawn as the layout beside it.
      const drawn = layout === 'full' ? 'standard' : layout;
      const twin = markup(index(set(blog(), { layout: drawn, columns: 4, imageShape: '1/1', show: { readMore: true } })));
      if (layout !== 'full' && layout !== 'featured') {
        const listed = twin.slice(twin.indexOf('<ul class="so-archive__'), twin.indexOf('</ul>'));
        expect(listOf(live), layout).toBe(listOf(listed));
        // The prerendered cards and the results use the same parts of the layout.
        const written = classesOf(listed).filter(
          (c) => !/card--|__more|__media|__image|__photo|__text|__title|__meta|__excerpt|__category|__card$/.test(c)
        );
        expect(classesOf(live), layout).toEqual(expect.arrayContaining(written));
      }
      expect(live, layout).toContain(`<ul class="${listOf(live)}">`);
      // Full post has no read-more cue to show.
      if (layout !== 'full') expect(live, layout).toContain('so-archive__more');
    }
    const live = (layout: ArchivePreset['layout'], more: Partial<ArchivePreset> = {}) =>
      results(markup(index(set(browsing, { layout, ...more }))));
    expect(live('masonry', { columns: 2 })).toContain('<ul class="so-archive__masonry so-archive__masonry--2">');
    expect(live('masonry')).toContain('class="so-archive__photo"');
    expect(live('grid', { columns: 4, imageShape: '1/1' })).toContain('<ul class="so-archive__grid so-archive__grid--4">');
    expect(live('grid', { columns: 4, imageShape: '1/1' })).toContain('so-archive__card--shaped');
    expect(live('grid')).not.toContain('so-archive__card--shaped');
    expect(live('standard')).toContain('so-archive__list so-archive__list--narrow');
    expect(live('text')).not.toContain('<SoImage');
    expect(live('image-left')).toContain('so-archive__card--side');
    expect(live('image-left')).not.toContain('so-archive__card--flip');
    expect(live('image-right')).toContain("' so-archive__card--flip'");
    expect(live('alternating')).toContain('i % 2 === 1');
    // Full post falls back to Standard.
    expect(live('full')).toContain('so-archive__list so-archive__list--narrow');
    expect(live('grid')).toContain("{#if c}{', '}{/if}");
    expect(live('full')).not.toContain('SoRichText');
    // Standard's own options, not Full post's: its excerpt and its 16:9 picture.
    expect(live('full')).toContain('entry.excerpt');
    expect(style(index(set(browsing, { layout: 'full' })))).toContain('aspect-ratio: 16 / 9;');
    // Options: a part left out is left out of the results.
    const bare = live('grid', { show: { excerpt: false, date: false, author: false, categories: false } });
    for (const part of ['entry.excerpt', 'entry.date', 'entry.byline', 'entry.categories']) expect(bare).not.toContain(part);
    expect(live('grid')).not.toContain('so-archive__more');
    expect(live('grid', { show: { readMore: true } })).toContain('so-archive__more');
  });

  it('shows the excerpt of a whole post that has no text yet', () => {
    const s = set(run(blog(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_delta', body: [] } as EditOperation), {
      layout: 'full'
    });
    const m = markup(index(s));
    expect(m).toContain('<p class="so-archive__excerpt">{"Delta in short."}</p>');
    expect(m).not.toContain('Charlie in short.');
    expect(unused(index(s))).toEqual([]);
  });

  it('goes back to the default with null', () => {
    const chosen = set(blog(), { layout: 'text' });
    expect(chosen.collections.posts.settings.archivePreset).toEqual({ layout: 'text' });
    const s = set(chosen, null);
    expect(s.collections.posts.settings.archivePreset).toBeUndefined();
    expect(index(s)).toContain('so-archive__card--lead');
  });

  it('replaces a layout of the collection’s own only when the same change lets it go', () => {
    const designed = run(blog(), { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    expect(() => set(designed, { layout: 'grid' })).toThrow(/layout of its own/);
    expect(() => set(blog(), { layout: 'grid' }, { archiveTemplate: 'start' })).toThrow(/layout of its own/);
    const switched = set(designed, { layout: 'grid' }, { archiveTemplate: null });
    expect(switched.collections.posts.settings.archiveTemplate).toBeUndefined();
    expect(index(switched)).toContain('<ul class="so-archive__grid">');
    // A choice made before designing is kept behind the design, and shows again without it.
    const kept = run(set(blog(), { layout: 'text' }), {
      type: 'collection.update',
      collectionId: 'posts',
      archiveTemplate: 'start'
    } as EditOperation);
    expect(kept.collections.posts.settings.archivePreset).toEqual({ layout: 'text' });
    expect(index(kept)).not.toContain('so-archive__list');
    const restored = run(kept, { type: 'collection.update', collectionId: 'posts', archiveTemplate: null } as EditOperation);
    expect(index(restored)).toContain('<ul class="so-archive__list so-archive__list--narrow">');
  });

  it('refuses a choice it does not know, and reports a damaged one', () => {
    for (const archivePreset of [
      { layout: 'carousel' },
      { layout: 'grid', columns: 5 },
      { layout: 'grid', imageShape: '2/1' },
      { layout: 'grid', show: { title: false } },
      { layout: 'grid', gap: 1 }
    ])
      expect(validateOperation({ type: 'collection.update', collectionId: 'posts', archivePreset }).ok, JSON.stringify(archivePreset)).toBe(
        false
      );
    const s = structuredClone(blog());
    s.collections.posts.settings.archivePreset = { layout: 'carousel' } as never;
    expect(
      validateState(s)
        .map((i) => i.message)
        .join(' ')
    ).toMatch(/index layout/);
    expect(resolveArchivePreset(s.collections.posts.settings).layout).toBe('featured');
    for (const damaged of [
      { layout: 'grid', columns: 7 },
      { layout: 'grid', imageShape: '9/9' },
      { layout: 'grid', show: { excerpt: 'yes' } }
    ]) {
      s.collections.posts.settings.archivePreset = damaged as never;
      expect(
        validateState(s)
          .map((i) => i.message)
          .join(' '),
        JSON.stringify(damaged)
      ).toMatch(/index/);
    }
  });
});

describe('entry text an index shows whole', () => {
  /** The entry layout leaves the text out, so only a Full post index shows it. */
  function hidden(): ProjectState {
    const s = structuredClone(
      run(
        blog(),
        { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' } as EditOperation,
        { type: 'page.update', pageId: 'pg_soon', draft: true } as EditOperation,
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_delta',
          body: [{ type: 'p', spans: [{ text: 'See what is coming', link: { type: 'page', target: 'pg_soon' } }] }]
        } as EditOperation
      )
    );
    const template = s.collections.posts.settings.template!;
    const body = Object.values(template.nodes).find((n) => n.kind === 'text' && JSON.stringify(n.text) === '{"$entry":"body"}')!;
    for (const n of Object.values(template.nodes)) if (n.kind === 'element') n.children = n.children.filter((c) => c !== body.id);
    delete template.nodes[body.id];
    return s;
  }
  const bodyLinks = (s: ProjectState) => siteLinks(publishedState(s)).filter((l) => l.owner.kind === 'entry' && l.owner.id === 'en_delta');

  it('is checked as text visitors read, links to drafts among it', () => {
    expect(publicationPlan(hidden()).draftLinks.filter((l) => l.owner.kind === 'entry')).toEqual([]);
    expect(bodyLinks(hidden())).toEqual([]);
    const whole = set(hidden(), { layout: 'full' });
    expect(publicationPlan(whole).draftLinks.filter((l) => l.owner.kind === 'entry')).toMatchObject([
      { owner: { id: 'en_delta' }, pageId: 'pg_soon' }
    ]);
    // As the website has it, the draft's link is its words alone; a link that leads somewhere is listed.
    const linked = set(
      run(hidden(), {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_delta',
        body: [{ type: 'p', spans: [{ text: 'Read on', link: { type: 'url', target: 'https://example.org/' } }] }]
      } as EditOperation),
      { layout: 'full' }
    );
    expect(bodyLinks(linked)).toHaveLength(1);
    // A layout of the collection's own takes the whole posts' place, and their text with it.
    const designed = run(linked, { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    expect(bodyLinks(designed)).toEqual([]);
  });
});

describe('a record pictured by a picture field of its own (#4124)', () => {
  const PLAN: AssetRecord = { ...PHOTO, id: 'a_plan', name: 'Plan', file: 'static/assets/plan-5e6f7a8b.jpg', variants: [] } as AssetRecord;
  /** A Spaces collection whose photo is a field of its own: the Loft fills only that; the Cellar has no picture at all. */
  function spaces(): ProjectState {
    const s = blog();
    s.assets.assets[PLAN.id] = PLAN;
    return run(
      s,
      {
        type: 'collection.create',
        collectionId: 'spaces',
        kind: 'structured',
        singularName: 'Space',
        route: '/spaces/',
        pages: { detail: true, archive: true },
        fields: {
          capacity: { type: 'number', label: 'Capacity' },
          plan: { type: 'image', label: 'Floor plan' },
          photo: { type: 'image', label: 'Photo' }
        }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'spaces',
        entryId: 'en_loft',
        title: 'The Loft',
        slug: 'loft',
        draft: false,
        publishedAt: '2026-03-01',
        values: { capacity: 40, photo: { assetId: PHOTO.id, alt: 'The loft at dusk' } }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'spaces',
        entryId: 'en_cellar',
        title: 'The Cellar',
        slug: 'cellar',
        draft: false,
        publishedAt: '2026-02-01',
        values: { capacity: 12 }
      } as EditOperation,
      {
        type: 'collection.update',
        collectionId: 'spaces',
        archivePreset: { layout: 'grid', imageShape: '3/2', show: {} }
      } as EditOperation
    );
  }
  const SPACES = 'src/routes/spaces/+page.svelte';

  it('shows the first filled picture field on the ready-made index’s cards, the featured image before it', () => {
    const s = spaces();
    const page = markup(index(s, SPACES));
    expect(page).toContain('kiln-1a2b3c4d');
    expect(page).toContain('The loft at dusk');
    // A featured image still pictures its card, before any field.
    const featured = run(s, { type: 'entry.update', collectionId: 'spaces', entryId: 'en_loft', featuredImage: PLAN.id } as EditOperation);
    expect(markup(index(featured, SPACES))).toContain('plan-5e6f7a8b');
    expect(markup(index(featured, SPACES))).not.toContain('kiln-1a2b3c4d');
    // The fields' order decides between two filled ones.
    const both = run(s, {
      type: 'entry.update',
      collectionId: 'spaces',
      entryId: 'en_loft',
      values: { plan: { assetId: PLAN.id, alt: 'Its plan' } }
    } as EditOperation);
    expect(markup(index(both, SPACES))).toContain('plan-5e6f7a8b');
    expect(markup(index(both, SPACES))).not.toContain('kiln-1a2b3c4d');
    // Text only shows no picture, as before.
    const text = run(s, { type: 'collection.update', collectionId: 'spaces', archivePreset: { layout: 'text' } } as EditOperation);
    expect(markup(index(text, SPACES))).not.toContain('kiln-1a2b3c4d');
  });

  it('starts a designed index from the card picture, which reads the photo too', () => {
    for (const layout of ['grid', 'image-left'] as const) {
      const s = run(
        spaces(),
        { type: 'collection.update', collectionId: 'spaces', archivePreset: { layout, imageShape: '3/2', show: {} } } as EditOperation,
        { type: 'collection.update', collectionId: 'spaces', archiveTemplate: 'start' } as EditOperation
      );
      expect(validateState(s).filter((i) => i.severity === 'error')).toEqual([]);
      const nodes = Object.values(s.collections.spaces.settings.archiveTemplate!.nodes) as unknown as Array<Record<string, unknown>>;
      const image = nodes.find((n) => n.kind === 'image')!;
      expect(image).toMatchObject({ image: { $item: 'cardImage' }, when: { $item: 'cardImage' } });
      // The side layout's picture column shows only for a record with a card picture, so the Cellar has none.
      if (layout === 'image-left')
        expect(nodes.find((n) => n.kind === 'element' && (n.children as string[] | undefined)?.includes(image.id as string))).toMatchObject(
          {
            when: { $item: 'cardImage' }
          }
        );
      expect(nodes.some((n) => JSON.stringify(n).includes('featuredImage'))).toBe(false);
      const page = markup(index(s, SPACES));
      expect(page).toContain('kiln-1a2b3c4d');
    }
    // An article's designed index still starts from its featured image.
    const posts = run(blog(), { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    const image = Object.values(posts.collections.posts.settings.archiveTemplate!.nodes).find((n) => n.kind === 'image');
    expect(image).toMatchObject({ image: { $item: 'featuredImage' } });
  });

  it('leaves an article’s picture fields out of its card', () => {
    const s = run(
      blog(),
      { type: 'collection.update', collectionId: 'posts', fields: { logo: { type: 'image', label: 'Sponsor logo' } } } as EditOperation,
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_alpha',
        featuredImage: null,
        values: { logo: { assetId: PHOTO.id, alt: 'Logo' } }
      } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_bravo', featuredImage: null } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_charlie', featuredImage: null } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_delta', featuredImage: null } as EditOperation
    );
    expect(markup(index(s))).not.toContain('kiln-1a2b3c4d');
  });
});

describe('a layout of its own, started from the ready-made one (#3095)', () => {
  const start = (s: ProjectState, collectionId = 'posts') =>
    run(s, { type: 'collection.update', collectionId, archiveTemplate: 'start' } as EditOperation);
  const tree = (s: ProjectState, collectionId = 'posts') => s.collections[collectionId].settings.archiveTemplate!;
  const nodes = (s: ProjectState, collectionId = 'posts') =>
    Object.values(tree(s, collectionId).nodes) as unknown as Array<Record<string, unknown>>;
  const reads = (s: ProjectState, collectionId = 'posts') =>
    nodes(s, collectionId).flatMap((n) =>
      ['text', 'label', 'image', 'datetime', 'link'].flatMap((k) =>
        n[k] && typeof n[k] === 'object' && '$item' in (n[k] as object) ? [(n[k] as { $item: string }).$item] : []
      )
    );
  const section = (s: ProjectState, collectionId = 'posts') => tree(s, collectionId).nodes[tree(s, collectionId).rootIds[0]];
  // The row inside the section lays the entries out and holds them to the page width (#4229).
  const layoutRow = (s: ProjectState, collectionId = 'posts') => {
    const sec = section(s, collectionId) as unknown as { children: string[] };
    return tree(s, collectionId).nodes[sec.children[0]];
  };
  const picture = (s: ProjectState, collectionId = 'posts') => nodes(s, collectionId).find((n) => n.kind === 'image');

  it('keeps the columns, the picture’s shape and the parts the cards show', () => {
    const s = start(set(blog(), { layout: 'grid', columns: 4, imageShape: '1/1', show: { author: false, readMore: true } }));
    expect(validateState(s).filter((i) => i.severity === 'error')).toEqual([]);
    expect(s.collections.posts.settings.archivePreset).toEqual({
      layout: 'grid',
      columns: 4,
      imageShape: '1/1',
      show: { author: false, readMore: true }
    });
    expect(layoutRow(s).styles).toMatchObject({ base: { layout: 'grid', columns: 4 }, tablet: { columns: 2 }, phone: { columns: 1 } });
    expect(picture(s)).toMatchObject({
      image: { $item: 'featuredImage' },
      when: { $item: 'featuredImage' },
      styles: { base: { aspectRatio: '1/1', objectFit: 'cover' } }
    });
    expect(reads(s)).toEqual(expect.arrayContaining(['featuredImage', 'categories.links', 'title', 'entryLink', 'publishedAt', 'excerpt']));
    expect(reads(s)).not.toContain('author');
    expect(nodes(s).some((n) => n.name === 'Read more')).toBe(true);
    const page = markup(index(s));
    expect(page).toContain('Delta in short.');
    expect(page).not.toContain('so-archive__card');
  });

  it('leaves out each part the cards leave out, and shows the author when asked', () => {
    const s = start(
      set(blog(), { layout: 'standard', show: { categories: false, date: false, excerpt: false, readMore: false, author: true } })
    );
    expect(reads(s).sort()).toEqual(['entryLink', 'featuredImage', 'title', 'author'].sort());
    const shown = start(set(blog(), { layout: 'standard', show: { readMore: true } }));
    // The cue leads to the post too, and the categories to their archives.
    expect(nodes(shown).find((n) => n.name === 'Read more')).toMatchObject({
      kind: 'link',
      link: { $item: 'entryLink' },
      label: 'Read more'
    });
    expect(nodes(shown).find((n) => n.name === 'Categories')).toMatchObject({
      rich: true,
      text: { $item: 'categories.links' },
      when: { $item: 'categories' }
    });
    expect(markup(index(shown))).toContain('Read more');
  });

  it('starts Full post from each post’s summary, its picture in its own shape', () => {
    const s = start(set(blog(), { layout: 'full' }));
    expect(reads(s)).toContain('excerpt');
    expect(reads(s)).not.toContain('body');
    expect((picture(s) as { styles: { base: object } }).styles.base).not.toHaveProperty('aspectRatio');
    expect(markup(index(s))).toContain('Delta in short.');
  });

  it('starts Text only without pictures, and one column of the default with its three', () => {
    const text = start(set(blog(), { layout: 'text' }));
    expect(picture(text)).toBeUndefined();
    expect(layoutRow(text).styles).toMatchObject({ base: { layout: 'stack' } });
    const featured = start(blog());
    expect(layoutRow(featured).styles).toMatchObject({
      base: { layout: 'grid', columns: 3 },
      tablet: { columns: 2 },
      phone: { columns: 1 }
    });
    expect(picture(featured)).toMatchObject({ styles: { base: { aspectRatio: '3/2' } } });
    // Masonry leaves each picture its shape.
    expect((picture(start(set(blog(), { layout: 'masonry', columns: 2 }))) as { styles: { base: object } }).styles.base).not.toHaveProperty(
      'aspectRatio'
    );
  });

  it('sets the picture beside the text from tablets, on the side the layout names', () => {
    const right = start(set(blog(), { layout: 'image-right' }));
    const media = nodes(right).find((n) => n.name === 'Picture') as {
      styles: { base: Record<string, unknown>; phone: Record<string, unknown> };
    };
    expect(media.styles.base).toMatchObject({ width: '40%', order: 1 });
    const card = nodes(right).find((n) => n.kind === 'element' && n.tag === 'article') as { styles: { base: object; phone: object } };
    expect(card.styles).toMatchObject({ base: { layout: 'row' }, phone: { layout: 'stack' } });
    const left = start(set(blog(), { layout: 'image-left' }));
    // Right to left, the sides are the screen's: the left picture goes after the text there. Wording and direction
    // are those the same change gives the collection.
    const rtl = (layout: 'image-left' | 'image-right' | 'alternating') =>
      run(
        blog(),
        { type: 'collection.update', collectionId: 'posts', archivePreset: { layout, show: { readMore: true } } } as EditOperation,
        { type: 'collection.update', collectionId: 'posts', language: 'ar', archiveTemplate: 'start' } as EditOperation
      );
    const mediaOf = (s: ProjectState) =>
      nodes(s).find((n) => n.name === 'Picture') as { styles: { base: Record<string, unknown>; phone: Record<string, unknown> } };
    expect(mediaOf(rtl('image-left')).styles.base).toMatchObject({ order: 1 });
    expect(mediaOf(rtl('image-right')).styles.base).not.toHaveProperty('order');
    expect(mediaOf(rtl('alternating')).styles.base).not.toHaveProperty('order');
    expect(mediaOf(rtl('image-left')).styles.phone).toEqual({ width: 'fill', order: 0 });
    expect(nodes(rtl('image-left')).find((n) => n.name === 'Read more')!.label).toBe(visitorTextFor({}, 'ar').archiveReadMore);
    expect(visitorTextFor({}, 'ar').archiveReadMore).not.toBe('Read more');
    const alternating = start(set(blog(), { layout: 'alternating' }));
    const alternatingCard = nodes(alternating).find((n) => n.tag === 'article') as { children: string[]; styles: object };
    expect(alternatingCard.styles).toMatchObject({ base: { layout: 'row' } });
    expect(tree(alternating).nodes[alternatingCard.children[0]]).toMatchObject({ name: 'Picture' });
    expect((nodes(left).find((n) => n.name === 'Picture') as { styles: { base: object } }).styles.base).not.toHaveProperty('order');
    expect(validateState(right).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('shows a record’s facts where an article’s card shows its date, and never its publication date', () => {
    let s = run(
      blog(),
      {
        type: 'collection.create',
        collectionId: 'projects',
        kind: 'structured',
        singularName: 'Project',
        route: '/work/',
        pages: { detail: true, archive: true },
        fields: {
          client: { type: 'string', label: 'Client' },
          notes: { type: 'string', label: 'Notes', multiline: true },
          completed: { type: 'date', label: 'Completed' },
          budget: { type: 'number', label: 'Budget' },
          size: { type: 'number', label: 'Size' }
        }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_mill',
        title: 'The Old Mill',
        slug: 'old-mill',
        draft: false,
        publishedAt: '2026-03-01',
        featuredImage: PHOTO.id,
        values: { client: 'Hart Family', completed: '2025-11-20' }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_dock',
        title: 'Dockside Offices',
        slug: 'dockside',
        draft: false,
        publishedAt: '2026-05-01',
        values: { client: 'Northwind Ltd' }
      } as EditOperation,
      {
        type: 'collection.update',
        collectionId: 'projects',
        archivePreset: { layout: 'grid', imageShape: '3/2', show: { date: true, author: true } }
      } as EditOperation
    );
    // An article's card keeps its date and author, whatever facts its fields could give.
    const editorial = start(
      run(blog(), {
        type: 'collection.update',
        collectionId: 'posts',
        fields: { venue: { type: 'string', label: 'Venue' } }
      } as EditOperation)
    );
    expect(reads(editorial)).toEqual(expect.arrayContaining(['publishedAt', 'author']));
    expect(reads(editorial).some((f) => f.startsWith('field.'))).toBe(false);
    const first = start(s, 'projects');
    expect(validateState(first).filter((i) => i.severity === 'error')).toEqual([]);
    // The first three facts, a passage not among them.
    expect(reads(first, 'projects')).toEqual(expect.arrayContaining(['field.client', 'field.completed', 'field.budget']));
    expect(reads(first, 'projects')).not.toEqual(expect.arrayContaining(['publishedAt']));
    expect(reads(first, 'projects')).not.toContain('author');
    expect(reads(first, 'projects')).not.toContain('field.notes');
    expect(reads(first, 'projects')).not.toContain('field.size');
    expect(nodes(first, 'projects').find((n) => n.tag === 'dd' && JSON.stringify(n.text) === '{"$item":"field.completed"}')).toMatchObject({
      datetime: { $item: 'field.completed' }
    });
    const page = markup(files(first).get('src/routes/work/+page.svelte')!);
    expect(page).toContain('Hart Family');
    expect(page).toContain('Client');
    expect(page).not.toContain('2026-03-01');
    // The facts its cards are set to show, when it chose them.
    s = run(s, { type: 'collection.update', collectionId: 'projects', cardFields: ['size'] } as EditOperation);
    const chosen = start(s, 'projects');
    expect(reads(chosen, 'projects').filter((f) => f.startsWith('field.'))).toEqual(['field.size']);
    // None, when its cards are set to show none.
    const none = start(run(s, { type: 'collection.update', collectionId: 'projects', cardFields: [] } as EditOperation), 'projects');
    expect(reads(none, 'projects').filter((f) => f.startsWith('field.'))).toEqual([]);
    expect(nodes(none, 'projects').some((n) => n.tag === 'dl')).toBe(false);
    // A field the same change removes is never shown, nor one in its place.
    const removed = run(run(s, { type: 'collection.update', collectionId: 'projects', cardFields: ['client'] } as EditOperation), {
      type: 'collection.update',
      collectionId: 'projects',
      fields: {
        notes: { type: 'string', label: 'Notes', multiline: true },
        completed: { type: 'date', label: 'Completed' },
        budget: { type: 'number', label: 'Budget' },
        size: { type: 'number', label: 'Size' }
      },
      archiveTemplate: 'start'
    } as EditOperation);
    expect(validateState(removed).filter((i) => i.severity === 'error')).toEqual([]);
    expect(reads(removed, 'projects').filter((f) => f.startsWith('field.'))).toEqual([]);
    // Settled by the rest of the same change: a fact it chooses there is the one its cards show.
    const same = run(s, {
      type: 'collection.update',
      collectionId: 'projects',
      cardFields: ['client'],
      archiveTemplate: 'start'
    } as EditOperation);
    expect(reads(same, 'projects').filter((f) => f.startsWith('field.'))).toEqual(['field.client']);
  });
});
