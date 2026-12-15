/**
 * A collection's index and its category, tag and author archive pages (see shared/archives.ts), written as static pages inside the site's
 * own header and footer. Each lists its share of the collection's published entries in the collection's order
 * (`entryOrder` when set, otherwise newest first), in the ready-made
 * layout the collection chooses (shared/archive-presets.ts): cards (featured picture, categories, title, date and
 * author, or a record's facts, and excerpt), each one link to its entry through its title, or whole posts one after
 * another. It links to the pages before and after it in its series,
 * in its head (`<link rel="prev">`, `<link rel="next">`) and in a labelled list of page links. Everything shown is
 * written into the page when the site is generated: until a visitor uses an index's search, filters or sorting
 * (generator/collection-browse.ts), their browser looks nothing up.
 */
import type { ArchivePage } from '@shared/archives';
import { resolveArchivePreset, type ArchiveImageShape, type ResolvedArchivePreset } from '@shared/archive-presets';
import {
  archivePages,
  archiveTerms,
  archiveVersionKey,
  archiveWords,
  fillWords as fill,
  groupingName,
  hasArchiveLayout,
  isIndexArchive,
  sameArchiveSeries
} from '@shared/archives';
import { projectAuthors } from '@shared/authors';
import { checkProfileUrl } from '@shared/site-identity';
import { entryRow, recordFacts, type EntryRow } from '@shared/entry-feed';
import { archivePageSize, collectionKind } from '@shared/collections';
import { cleanSpans, mapRuns, toRichText, type RichSpan, type RichTextBlock } from '@shared/richtext';
import {
  BROWSE_ADDRESS_FILE,
  BROWSE_COMPONENT_FILE,
  browseControls,
  browseIndexFile,
  browsesIndex,
  controlsAct
} from './collection-browse';
import { collectionDirection, collectionLanguage, translationGroup } from '@shared/languages';
import { routeDir } from '@shared/routes';
import { visitorTextFor } from '@shared/visitor-text';
import type { AuthorProfile, EntryDoc, NodeTree, ProjectState } from '@shared/types';
import { derived } from './cache';
import {
  ARTICLE_BODY_CLASS,
  ARTICLE_RULES,
  HEADER_NOTE,
  MARKDOWN_ALTERNATE,
  RUNTIME_DIR,
  breadcrumbContext,
  collectionAlternateTags,
  collectionFeedTag,
  collectionVersionsOf,
  emitArchiveLayout,
  js,
  relImport,
  resolveImage,
  resolveRichText,
  seoHead,
  type GenerateOptions
} from './index';
import { hasMarkdownMirror } from './llms';
import { HERO_ASSET_IMPORT, heroPreload, routeCssImport } from './routes';
import { archiveMetadata } from './seo-metadata';
import { archiveGraphScript, archiveTrail } from './structured-data';

/** The route file of an archive page. */
export function archiveFile(route: string): string {
  return `src/routes/${routeDir(route)}/+page.svelte`;
}

/**
 * The archive pages of one collection, worked out once per state in a cached run: an archive page depends on its own
 * series and the entries it lists, not on every entry of every collection.
 */
export function collectionArchives(state: ProjectState, collectionId: string): ArchivePage[] {
  return derived(state, `archivePages:${collectionId}`, (s) => siteArchives(s).filter((p) => p.collectionId === collectionId));
}

/** Every archive page of the site (see shared/archives.ts), worked out once per state in a cached run. */
export function siteArchives(state: ProjectState): ArchivePage[] {
  return derived(state, 'archivePages', archivePages);
}

/** The page numbers its page links show: the first, the last and two on either side of the current one; null for a gap. */
export function pageLinks(page: number, pages: number): Array<number | null> {
  const out: Array<number | null> = [];
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 2) out.push(n);
    else if (out[out.length - 1] !== null) out.push(null);
  }
  return out;
}

const href = (route: string) => `{resolve(${js(route)})}`;

/** How wide a picture is shown in each place a ready-made layout puts one, for the browser to pick its file by. */
const SIZES = {
  lead: '(min-width: 768px) 50vw, 100vw',
  column: '(min-width: 48rem) 48rem, 100vw',
  side: '(min-width: 768px) 40vw, 100vw',
  2: '(min-width: 768px) 50vw, 100vw',
  3: '(min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw',
  4: '(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw'
} as const;

/** A heading of an entry's text, a level down: on an index the entry's title is already a heading under the page's. */
const DEMOTED: Record<string, string> = { h2: 'h3', h3: 'h4', h4: 'h5' };

/** Rich text whose links to a section (`#...`) lead to that section of the page at `route`. */
function onPage(value: unknown, route: string): unknown {
  if (Array.isArray(value)) return value.map((v) => onPage(v, route));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      const to = key === 'link' ? (v as { href?: unknown } | null)?.href : undefined;
      return [key, typeof to === 'string' && to.startsWith('#') ? { ...(v as object), href: `${route}${to}` } : onPage(v, route)];
    })
  );
}

/**
 * An entry's own text as an index showing whole posts draws it: its headings a level down, and a link to a section of
 * the entry's page leading there rather than to a section of the index, which so has none of the text's IDs: two posts'
 * first notes would both be `fn-1` (#6187).
 */
function postBody(state: ProjectState, body: unknown, route: string): unknown[] {
  const unnamed = (run: RichSpan[]) => (run.some((s) => s.id) ? cleanSpans(run.map(({ id: _id, ...s }) => s)) : run);
  const text = toRichText(body).map((b) => {
    const { id: _id, ...block } = mapRuns(b, unnamed) as RichTextBlock;
    return block;
  });
  const blocks = onPage(resolveRichText(text, { state }), route) as Array<{ type: string }>;
  return blocks.map((block) => (Object.hasOwn(DEMOTED, block.type) ? { ...block, type: DEMOTED[block.type] } : block));
}

/**
 * One archive page: `route` must be one of the collection's archive pages in `state`. With an archive layout of the
 * collection's own, the layout shows the page's entries between its heading and its page links (see
 * emitArchiveLayout); otherwise they are the ready-made cards.
 */
export function generateArchive(state: ProjectState, collectionId: string, route: string, opts: GenerateOptions = {}): string {
  const series = collectionArchives(state, collectionId);
  const here = series.find((p) => p.route === route)!;
  const collection = state.collections[collectionId];
  const site = state.site;
  const words = visitorTextFor(site, collectionLanguage(state, collection.settings));
  const file = archiveFile(route);
  // Category labels link to their archive while the category has one.
  const archives = new Map(series.filter((p) => p.term?.taxonomy === 'categories' && p.page === 1).map((p) => [p.term!.id, p.route]));
  const terms = new Map(archiveTerms(collection, 'categories').map((t) => [t.id, t.label]));
  const { heading } = archiveWords(state, here);
  // A category's, tag's or author's pages lead back to the whole collection's index, by its own heading.
  const index = isIndexArchive(here) ? undefined : series.find((p) => isIndexArchive(p) && p.page === 1);
  const rctx = { state };
  // A collection of records lists them as records (#1857): each card shows the record's facts where an article's shows
  // its date and author, as its page does.
  const records = collectionKind(collection.settings) === 'structured';
  // What the markup below turns out to hold, so that the page is styled for that and nothing more: Svelte warns of
  // every selector that matches nothing, in the build of the exported project.
  const uses = new Set<ArchivePart>();
  // The picture shapes it crops to other than the cards' own 3 by 2.
  const shapes = new Set<ArchiveImageShape>();

  // The ready-made layout the collection chooses, with every option it uses settled.
  const preset = resolveArchivePreset(collection.settings);
  const rtl = collectionDirection(state, collection.settings) === 'rtl';
  const entryRouteOf = (entryId: string) => `${collection.settings.route}${collection.entries[entryId].slug}/`;
  // Each address has its own first picture, including later pages and terms without a featured lead. Keep an
  // author's introduction ahead of their posts and never promote a later card when the first one has no picture.
  let preload: string | null = null;
  const priority = (id: string, image: Record<string, unknown>, sizes: string) => {
    if (here.authorId || id !== here.entryIds[0] || !image.src) return '';
    preload = heroPreload({ image, sizes });
    return ' eager';
  };

  // What a post's card and its whole text share: its categories, and its date and author or its facts.
  const categories = (entry: EntryDoc) => {
    const ids = preset.show.categories && Array.isArray(entry.terms?.categories) ? entry.terms.categories.filter((t) => terms.has(t)) : [];
    if (!ids.length) return [];
    uses.add('category');
    const labels = ids.map((t) => {
      const label = `{${js(terms.get(t))}}`;
      const to = archives.get(t);
      if (!to || to === route) return `<span>${label}</span>`;
      uses.add('categoryLink');
      return `<a href=${href(to)}>${label}</a>`;
    });
    return [`\t\t\t\t<p class="so-archive__category">${labels.join(', ')}</p>`];
  };
  const details = (entry: EntryDoc, row: EntryRow) => {
    const meta = records
      ? []
      : [
          preset.show.date && row.date ? `<time datetime=${js(row.date)}>{${js(row.dateLabel)}}</time>` : '',
          preset.show.author && row.byline ? `<span>{${js(row.byline)}}</span>` : ''
        ].filter(Boolean);
    if (meta.length) uses.add('meta');
    const facts = records ? recordFacts(state, collection, entry) : [];
    if (facts.length) uses.add('facts');
    return [
      ...(meta.length ? [`\t\t\t\t<p class="so-archive__meta">${meta.join(' ')}</p>`] : []),
      ...(facts.length
        ? [
            `\t\t\t\t<dl class="so-archive__facts">${facts.map((f) => `<div><dt>{${js(f.label)}}</dt><dd>${f.datetime ? `<time datetime=${js(f.datetime)}>{${js(f.value)}}</time>` : `{${js(f.value)}}`}</dd></div>`).join('')}</dl>`
          ]
        : [])
    ];
  };

  const card = (entryId: string, lead: boolean, index: number) => {
    const entry = collection.entries[entryId];
    const row = entryRow(state, collection, entry);
    const image = preset.layout !== 'text' && row.image?.assetId ? resolveImage(row.image, rctx) : null;
    // Masonry leaves each picture its own shape.
    const whole = preset.layout === 'masonry';
    // The side by side layouts: the picture first, so it is on top where the two stack, and beside the text from tablets.
    const side = !lead && !!image && (preset.layout === 'image-left' || preset.layout === 'image-right' || preset.layout === 'alternating');
    // Whether it goes on the far side of where reading starts: left and right are the screen's, whichever way the text
    // runs; alternating starts where reading starts.
    const flip = side && (preset.layout === 'alternating' ? index % 2 === 1 : (preset.layout === 'image-right') !== rtl);
    const shaped = !!image && !whole && !!preset.shape && preset.shape !== '3/2';
    uses.add('card');
    if (lead) uses.add('lead');
    if (image) uses.add(whole ? 'photo' : 'image');
    // The lead's picture takes every card picture's rule, and one of its own.
    if (image && lead) uses.add('leadImage');
    // The lead sets its picture beside its text; without one, its text takes the whole width.
    if (image && lead) uses.add('split');
    if (side) uses.add('side');
    if (flip) uses.add('flip');
    if (shaped) shapes.add(preset.shape!);
    const lines: string[] = [];
    if (image) {
      const sizes = lead ? SIZES.lead : side ? SIZES.side : preset.layout === 'standard' ? SIZES.column : SIZES[preset.columns];
      const picture = `<SoImage image={${js(image)}} sizes=${js(sizes)}${priority(entryId, image, sizes)} class="so-archive__${whole ? 'photo' : 'image'}" />`;
      // Beside the text, a box of its own: the picture may be written as a <picture> around it.
      lines.push(side ? `\t\t\t<div class="so-archive__media">${picture}</div>` : `\t\t\t${picture}`);
    }
    lines.push(`\t\t\t<div class="so-archive__text">`);
    lines.push(...categories(entry));
    lines.push(`\t\t\t\t<h2 class="so-archive__title"><a href=${href(entryRouteOf(entryId))}>{${js(row.title)}}</a></h2>`);
    lines.push(...details(entry, row));
    if (preset.show.excerpt && row.excerpt) {
      uses.add('excerpt');
      lines.push(`\t\t\t\t<p class="so-archive__excerpt">{${js(row.excerpt)}}</p>`);
    }
    // A cue only: the title's link, which covers the card, is the post's one link and stop.
    if (preset.show.readMore) {
      uses.add('more');
      lines.push(`\t\t\t\t<span class="so-archive__more" aria-hidden="true">{${js(words.archiveReadMore)}}</span>`);
    }
    lines.push(`\t\t\t</div>`);
    const classes = [
      'so-archive__card',
      lead && 'so-archive__card--lead',
      lead && image && 'so-archive__card--split',
      side && 'so-archive__card--side',
      flip && 'so-archive__card--flip',
      shaped && 'so-archive__card--shaped'
    ]
      .filter(Boolean)
      .join(' ');
    return `<article class="${classes}">\n${lines.join('\n')}\n\t\t</article>`;
  };

  // A whole post: its picture, categories, title, date and author, and its text. Its title links to its own page.
  const post = (entryId: string) => {
    const entry = collection.entries[entryId];
    const row = entryRow(state, collection, entry);
    const image = row.image?.assetId ? resolveImage(row.image, rctx) : null;
    uses.add('post');
    const lines: string[] = [];
    if (image) {
      uses.add('postPhoto');
      lines.push(
        `\t\t\t<SoImage image={${js(image)}} sizes=${js(SIZES.column)}${priority(entryId, image, SIZES.column)} class="so-archive__photo" />`
      );
    }
    lines.push(
      `\t\t\t<div class="so-archive__text">`,
      ...categories(entry),
      `\t\t\t\t<h2 class="so-archive__post-title"><a href=${href(entryRouteOf(entryId))}>{${js(row.title)}}</a></h2>`,
      ...details(entry, row),
      `\t\t\t</div>`
    );
    const body = postBody(state, entry.body, entryRouteOf(entryId));
    if (body.length) {
      uses.add('body');
      lines.push(`\t\t\t<SoRichText value={${js(body)}} class=${js(ARTICLE_BODY_CLASS)} />`);
    } else if (row.excerpt) {
      // An entry with no text yet still says what it is about.
      uses.add('excerpt');
      lines.push(`\t\t\t<p class="so-archive__excerpt">{${js(row.excerpt)}}</p>`);
    }
    return `<article class="so-archive__post">\n${lines.join('\n')}\n\t\t</article>`;
  };

  // The first page of a Featured first index leads with its newest entry, shown large; every other page, and every
  // term's archive, is the rest of the layout.
  const ids = here.entryIds.filter((id) => Object.hasOwn(collection.entries, id));
  // Every page of the index, with something to list, gives visitors the collection's search, filters and sorting
  // when it offers them (only with a control that does something: a filter whose grouping has lost its last term
  // offers none), each working over the whole collection, so a visitor who follows Next or opens a shared later page
  // can still browse (#1894). Until a visitor uses one, the page shows what is written below, its page links too.
  const controls =
    isIndexArchive(here) && ids.length > 0 && browsesIndex(state, collectionId) ? browseControls(state, collectionId) : undefined;
  const browsing = controlsAct(controls);
  const load = js(relImport(file, `${RUNTIME_DIR}/${browseIndexFile(collectionId)}`));
  // Its address names the view a visitor chose, so copying it shares that view (#1895).
  const browseOpen = `<SoBrowse controls={${js(controls)}} address={so_address} load={() => import(${load})} size={${archivePageSize(collection.settings)}} name={${js(heading)}}>`;
  const layout = hasArchiveLayout(collection.settings)
    ? emitArchiveLayout(state, collectionId, ids, file, opts, browsing ? { matches: 'so_matches' } : undefined)
    : null;
  const lead = !layout && preset.layout === 'featured' && isIndexArchive(here) && here.page === 1 && ids.length ? ids[0] : undefined;
  const rest = layout ? [] : lead ? ids.slice(1) : ids;
  const body: string[] = [];
  if (lead) body.push(`\t\t${card(lead, true, 0)}`);
  if (rest.length) {
    // Three columns unless the layout is told otherwise, which a class of its own says.
    const columns = preset.columns === 3 ? '' : (String(preset.columns) as '2' | '4');
    let list: string;
    if (preset.layout === 'grid' || preset.layout === 'featured') {
      uses.add('grid');
      if (columns) uses.add(`grid${columns}`);
      list = `so-archive__grid${columns ? ` so-archive__grid--${columns}` : ''}`;
    } else if (preset.layout === 'masonry') {
      uses.add('masonry');
      if (columns) uses.add(`masonry${columns}`);
      list = `so-archive__masonry${columns ? ` so-archive__masonry--${columns}` : ''}`;
    } else {
      uses.add('list');
      if (rest.length > 1) uses.add('divide');
      // One column of a reading width, unless the picture sits beside the text.
      const narrow = preset.layout === 'standard' || preset.layout === 'text' || preset.layout === 'full';
      if (narrow) uses.add('narrow');
      list = `so-archive__list${narrow ? ' so-archive__list--narrow' : ''}`;
    }
    const item = (id: string, i: number) => (preset.layout === 'full' ? post(id) : card(id, false, i));
    body.push(
      `\t\t<ul class="${list}">\n${rest.map((id, i) => `\t\t\t<li>${item(id, i).replace(/\n/g, '\n\t')}</li>`).join('\n')}\n\t\t</ul>`
    );
  }
  if (!ids.length && !layout) {
    uses.add('empty');
    body.push(`\t\t<p class="so-archive__empty">{${js(words.archiveEmpty)}}</p>`);
  }
  if (here.pages > 1) {
    uses.add('pages');
    const step = (to: string | undefined, rel: 'prev' | 'next', label: string) =>
      to ? `\t\t\t<a class="so-archive__step" rel=${js(rel)} href=${href(to)}>{${js(label)}}</a>` : '';
    const links = pageLinks(here.page, here.pages);
    if (links.includes(null)) uses.add('gap');
    const numbers = links
      .map((n) => {
        if (n === null) return `\t\t\t\t<li aria-hidden="true">…</li>`;
        const to = series.find((p) => sameArchiveSeries(p, here) && p.page === n)!.route;
        // Wording that leaves the number out still names each link apart.
        const name = words.archivePage.includes('{page}') ? fill(words.archivePage, { page: n }) : `${words.archivePage} ${n}`;
        return `\t\t\t\t<li><a href=${href(to)} aria-label={${js(name)}}${n === here.page ? ' aria-current="page"' : ''}>${n}</a></li>`;
      })
      .join('\n');
    body.push(
      [
        `\t\t<nav class="so-archive__pages" aria-label={${js(words.archiveNav)}}>`,
        step(here.prev, 'prev', words.archivePrevious),
        `\t\t\t<ol>\n${numbers}\n\t\t\t</ol>`,
        step(here.next, 'next', words.archiveNext),
        `\t\t</nav>`
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  // With the ready-made cards, the cards that match take the place of the page's own.
  if (browsing && !layout) {
    // Results carry no post body: Full post takes Standard's own options there, not its own.
    const stored = collection.settings.archivePreset as object | undefined;
    const resultPreset =
      preset.layout === 'full'
        ? resolveArchivePreset({ ...collection.settings, archivePreset: { ...stored, layout: 'standard' } })
        : preset;
    const content = body.splice(0).map((b) => b.replace(/^/gm, '\t'));
    body.push(
      [`\t\t${browseOpen}`, browseResults(resultPreset, words, records, rtl, uses, shapes), ...content, `\t\t</SoBrowse>`].join('\n')
    );
  }

  // What it says when it is found or shared, as a page does: its title and description, its sharing tags, its own
  // address and, once the site has a public URL, the site's structured data with its trail from Home.
  // A linked collection's index names its versions in other languages, the first page of each, and so does the first
  // page of an author's archive, naming the author's in the other versions that have one (#4333): a later page or a
  // term's archive lists other entries than any page of another version would.
  const versionKey = archiveVersionKey(here);
  const first = !!versionKey && !!translationGroup(collection.settings);
  const versions = versionKey && first ? (collectionVersionsOf(state)[versionKey] ?? []) : [];
  const head = seoHead(state, archiveMetadata(state, here), { article: false, alternates: versions.map((v) => v.language) });
  if (preload) head.splice(1, 0, preload);
  if (versionKey && first) head.push(...collectionAlternateTags(state, versionKey));
  // A collection's index has a Markdown copy beside it for AI agents, while the site writes them (see generator/llms.ts).
  if (
    isIndexArchive(here) &&
    here.page === 1 &&
    hasMarkdownMirror(state, { kind: 'archive', collectionId, page: here.page, pages: here.pages, route })
  )
    head.push(MARKDOWN_ALTERNATE);
  const graph = archiveGraphScript(state, collectionId, route);
  if (graph) head.push(`\t{@html ${js(graph)}}`);
  // Every page of its archives names the collection's own feed, as its entries' pages do.
  const ownFeed = collectionFeedTag(state, collectionId);
  if (ownFeed) head.push(ownFeed);
  if (here.prev) head.push(`\t<link rel="prev" href=${href(here.prev)} />`);
  if (here.next) head.push(`\t<link rel="next" href=${href(here.next)} />`);

  // An author's archive introduces the author under its heading: portrait, role, bio and profile links (#4333).
  const author = here.authorId ? authorIntro(state, here.authorId, uses) : [];
  const imports = [
    // The archive layout's own stylesheet on the website, first (see generateRouteCss).
    ...(layout ? [routeCssImport(state, file, { kind: 'archive', id: collectionId }, opts)].filter(Boolean) : []),
    `\timport { resolve } from '$app/paths';`,
    ...(preload ? [HERO_ASSET_IMPORT] : []),
    ...(uses.has('image') || uses.has('photo') || uses.has('postPhoto') || uses.has('avatar')
      ? [`\timport SoImage from ${js(relImport(file, `${RUNTIME_DIR}/Image.svelte`))};`]
      : []),
    ...(uses.has('body') ? [`\timport SoRichText from ${js(relImport(file, `${RUNTIME_DIR}/RichText.svelte`))};`] : []),
    ...(browsing
      ? [
          `\timport SoBrowse from ${js(relImport(file, `${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`))};`,
          `\timport { browseAddress } from ${js(relImport(file, `${RUNTIME_DIR}/${BROWSE_ADDRESS_FILE}`))};`
        ]
      : [])
  ];
  // The layout's own imports, each once (the layout may show pictures too).
  for (const line of layout?.imports ?? []) if (!imports.includes(line)) imports.push(line);
  // The trail from Home, for a breadcrumb the layout shows (intro.page's).
  const crumbs = layout
    ? breadcrumbContext(state, collection.settings.archiveTemplate as NodeTree, (s) => archiveTrail(s, collectionId, route))
    : null;
  if (crumbs) imports.push(crumbs.imports);
  const script = [imports.join('\n'), browsing ? `\tconst so_address = browseAddress();` : '', crumbs?.script ?? '', layout?.script ?? '']
    .filter(Boolean)
    .join('\n\n');
  if (here.term || here.authorId) uses.add('eyebrow');
  if (index) uses.add('trail');
  if (here.page > 1) uses.add('count');
  // While a later page lists matches from the whole collection, which page this is says nothing about them.
  if (here.page > 1 && browsing) uses.add('browseCount');
  const intro = [
    here.term || here.authorId
      ? `\t\t\t<p class="so-archive__eyebrow">${index ? `<a href=${href(index.route)}>{${js(archiveWords(state, index).heading)}}</a><span aria-hidden="true">/</span>` : ''}{${js(here.authorId ? words.archiveAuthor : here.term!.taxonomy === 'tags' ? words.archiveTag : here.term!.taxonomy === 'categories' ? words.archiveCategory : groupingName(collection, here.term!.taxonomy))}}</p>`
      : '',
    `\t\t\t<h1 class="so-archive__heading">{${js(heading)}}</h1>`,
    ...author,
    here.page > 1 ? `\t\t\t<p class="so-archive__count">{${js(fill(words.archivePageOf, { page: here.page, count: here.pages }))}}</p>` : ''
  ].filter(Boolean);
  const header = `\t\t<header class="so-archive__header">\n${intro.join('\n')}\n\t\t</header>`;
  // With a layout of its own: the heading, the layout's sections at the page's full width, then the page links.
  const section = (inner: string) =>
    `<section class="so-archive">\n\t<div class="so-container so-archive__inner">\n${inner}\n\t</div>\n</section>`;
  const sections = layout
    ? browsing
      ? designedBrowse(
          browseOpen,
          section(`${header}\n\t\t{@render so_bar()}`),
          layout.markup,
          body.length ? section(body.join('\n')) : '',
          section(`\t\t<div class="so-browse__more-row">{@render so_more()}</div>`).replace(
            '<section class="so-archive">',
            '<section class="so-archive so-browse__more-band">'
          )
        )
      : [section(header), layout.markup, body.length ? section(body.join('\n')) : ''].filter(Boolean).join('\n')
    : section(`${header}\n${body.join('\n')}`);
  return (
    HEADER_NOTE(`siteorigin/collections/${collectionId}/collection.json`) +
    `<script>\n${script}\n</script>\n\n<svelte:head>\n${head.join('\n')}\n</svelte:head>\n\n` +
    `${sections}\n\n${archiveStyle(uses, shapes)}`
  );
}

/**
 * An index's own design as visitors browse it: the heading with the controls below it (`top`, which places them as
 * `so_bar`), then the layout's sections, always shown, their loops over the page's entries showing the entries that
 * match once a visitor uses a control (see emitArchiveLayout), and below them the page links until then (`pages`),
 * and after that, while more match than show, the button that shows more (`more`, which places it as `so_more`).
 */
function designedBrowse(open: string, top: string, markup: string, pages: string, more: string): string {
  const tab = (t: string) => t.replace(/^/gm, '\t\t');
  return [
    open,
    `\t{#snippet frame(so_bar)}`,
    tab(top),
    `\t{/snippet}`,
    `\t{#snippet content(so_matches, so_more)}`,
    tab(markup),
    `\t\t{#if so_more}`,
    tab(more).replace(/^/gm, '\t'),
    ...(pages ? [`\t\t{:else if !so_matches}`, tab(pages).replace(/^/gm, '\t')] : []),
    `\t\t{/if}`,
    `\t{/snippet}`,
    `</SoBrowse>`
  ].join('\n');
}

/**
 * The snippet an index's browse component lists the entries that match with: each entry drawn in the collection's
 * ready-made layout with its shared options, written from the entry's row in the collection's browse index (see
 * generator/collection-browse.ts) as the page's own cards are written from the entry. A result carries no post body, so
 * Full post draws as Standard, and Featured first as its grid (there is no lead among results). Every part it uses is
 * added to `uses`, and every picture shape to `shapes`, so the page's styles cover it.
 */
function browseResults(
  preset: ResolvedArchivePreset,
  words: { archiveReadMore: string },
  records: boolean,
  rtl: boolean,
  uses: Set<ArchivePart>,
  shapes: Set<ArchiveImageShape>
): string {
  const layout = preset.layout === 'full' ? 'standard' : preset.layout;
  const columns = preset.columns === 3 ? '' : (String(preset.columns) as '2' | '4');
  let list: string;
  if (layout === 'grid' || layout === 'featured') {
    uses.add('grid');
    if (columns) uses.add(`grid${columns}`);
    list = `so-archive__grid${columns ? ` so-archive__grid--${columns}` : ''}`;
  } else if (layout === 'masonry') {
    uses.add('masonry');
    if (columns) uses.add(`masonry${columns}`);
    list = `so-archive__masonry${columns ? ` so-archive__masonry--${columns}` : ''}`;
  } else {
    uses.add('list');
    uses.add('divide');
    const narrow = layout === 'standard' || layout === 'text';
    if (narrow) uses.add('narrow');
    list = `so-archive__list${narrow ? ' so-archive__list--narrow' : ''}`;
  }
  const pictured = layout !== 'text';
  const whole = layout === 'masonry';
  const side = layout === 'image-left' || layout === 'image-right' || layout === 'alternating';
  const shaped = pictured && !whole && !!preset.shape && preset.shape !== '3/2';
  uses.add('card');
  if (pictured) uses.add(whole ? 'photo' : 'image');
  if (side) uses.add('side');
  // The side the picture goes on: the screen's own for left and right; alternating starts where reading starts.
  const flip = !side ? '' : layout === 'alternating' ? 'i % 2 === 1' : (layout === 'image-right') !== rtl ? 'true' : '';
  if (flip) uses.add('flip');
  if (shaped) shapes.add(preset.shape!);
  const sizes = side ? SIZES.side : layout === 'standard' ? SIZES.column : SIZES[preset.columns];
  const picture = `<SoImage image={entry.image} sizes=${js(sizes)} class="so-archive__${whole ? 'photo' : 'image'}" />`;
  // A card without a picture has none of the picture's classes.
  const withPicture = [side && 'so-archive__card--side', flip && 'so-archive__card--flip', shaped && 'so-archive__card--shaped'].filter(
    Boolean
  ) as string[];
  const classes = withPicture.map((c) =>
    c === 'so-archive__card--flip' && flip !== 'true' ? `{entry.image && ${flip} ? ' ${c}' : ''}` : `{entry.image ? ' ${c}' : ''}`
  );
  const dynamic = `class="so-archive__card${classes.join('')}"`;
  const lines = [
    `{#snippet results(entries)}`,
    `\t<ul class="${list}">`,
    `\t\t{#each entries as entry, i (entry.id)}`,
    `\t\t\t<li>`,
    `\t\t\t\t<article ${dynamic}>`
  ];
  if (pictured)
    lines.push(
      side
        ? `\t\t\t\t\t{#if entry.image}<div class="so-archive__media">${picture}</div>{/if}`
        : `\t\t\t\t\t{#if entry.image}${picture}{/if}`
    );
  lines.push(`\t\t\t\t\t<div class="so-archive__text">`);
  if (preset.show.categories) {
    uses.add('category');
    uses.add('categoryLink');
    lines.push(
      `\t\t\t\t\t\t{#if entry.categories.length}<p class="so-archive__category">{#each entry.categories as category, c (c)}{#if c}{', '}{/if}{#if category.route}<a href={resolve(category.route)}>{category.label}</a>{:else}<span>{category.label}</span>{/if}{/each}</p>{/if}`
    );
  }
  lines.push(`\t\t\t\t\t\t<h2 class="so-archive__title"><a href={resolve(entry.route)}>{entry.title}</a></h2>`);
  if (records) {
    uses.add('facts');
    lines.push(
      `\t\t\t\t\t\t{#if entry.facts.length}<dl class="so-archive__facts">{#each entry.facts as fact, f (f)}<div><dt>{fact.label}</dt><dd>{#if fact.datetime}<time datetime={fact.datetime}>{fact.value}</time>{:else}{fact.value}{/if}</dd></div>{/each}</dl>{/if}`
    );
  } else if (preset.show.date || preset.show.author) {
    uses.add('meta');
    const date = preset.show.date ? `{#if entry.date}<time datetime={entry.date}>{entry.dateLabel}</time>{/if}` : '';
    const byline = preset.show.author ? `{#if entry.byline}<span>{entry.byline}</span>{/if}` : '';
    const gap = preset.show.date && preset.show.author ? `{#if entry.date && entry.byline}{' '}{/if}` : '';
    lines.push(
      `\t\t\t\t\t\t{#if ${[preset.show.date && 'entry.date', preset.show.author && 'entry.byline'].filter(Boolean).join(' || ')}}<p class="so-archive__meta">${date}${gap}${byline}</p>{/if}`
    );
  }
  if (preset.show.excerpt) {
    uses.add('excerpt');
    lines.push(`\t\t\t\t\t\t{#if entry.excerpt}<p class="so-archive__excerpt">{entry.excerpt}</p>{/if}`);
  }
  if (preset.show.readMore) {
    uses.add('more');
    lines.push(`\t\t\t\t\t\t<span class="so-archive__more" aria-hidden="true">{${js(words.archiveReadMore)}}</span>`);
  }
  lines.push(`\t\t\t\t\t</div>`, `\t\t\t\t</article>`, `\t\t\t</li>`, `\t\t{/each}`, `\t</ul>`, `{/snippet}`);
  return lines.map((l) => `\t\t\t${l}`).join('\n');
}

/** The parts of an archive page that not every one has, each with rules of its own. */
type ArchivePart =
  | 'eyebrow'
  | 'author'
  | 'about'
  | 'avatar'
  | 'role'
  | 'bio'
  | 'links'
  | 'trail'
  | 'count'
  | 'browseCount'
  | 'empty'
  | 'grid'
  | 'grid2'
  | 'grid4'
  | 'masonry'
  | 'masonry2'
  | 'masonry4'
  | 'list'
  | 'divide'
  | 'narrow'
  | 'card'
  | 'lead'
  | 'split'
  | 'side'
  | 'flip'
  | 'image'
  | 'leadImage'
  | 'photo'
  | 'post'
  | 'postPhoto'
  | 'body'
  | 'category'
  | 'categoryLink'
  | 'meta'
  | 'facts'
  | 'excerpt'
  | 'more'
  | 'pages'
  | 'gap';

/** A style rule: its selectors, each with the part it matches (none: every page has it), its declarations, and its media query if it has one. */
type ArchiveRule = [selectors: Array<[selector: string, part?: ArchivePart]>, declarations: string, media?: string];

/** How an archive page looks: the site's own type, colours and spacing, through its design tokens. */
const ARCHIVE_RULES: ArchiveRule[] = [
  [[['.so-archive']], `padding-block: var(--so-space-3xl, 5rem);`],
  [
    [['.so-archive__inner']],
    `display: flex;
flex-direction: column;
gap: var(--so-space-2xl, 3rem);`
  ],
  [
    [['.so-archive__header']],
    `display: flex;
flex-direction: column;
gap: var(--so-space-sm, 0.75rem);`
  ],
  [
    [
      ['.so-archive__eyebrow', 'eyebrow'],
      ['.so-archive__category', 'category']
    ],
    `font-family: var(--so-text-eyebrow-family, inherit);
font-size: var(--so-text-eyebrow-size, 0.78rem);
line-height: var(--so-text-eyebrow-line-height, 1.4);
font-weight: var(--so-text-eyebrow-weight, 600);
letter-spacing: var(--so-text-eyebrow-tracking, 0.12em);
font-feature-settings: var(--so-text-eyebrow-features, normal);
font-variation-settings: var(--so-text-eyebrow-variations, normal);
text-transform: var(--so-text-eyebrow-transform, uppercase);
color: var(--so-color-brand, inherit);`
  ],
  [
    // A category link (and, on a category's pages, the link back to the index) is a label, not a link in running text:
    // underlined only under the pointer, and at least 44px square to hit. It sits above the card's own link.
    [
      ['.so-archive__category a', 'categoryLink'],
      ['.so-archive__eyebrow a', 'trail']
    ],
    `position: relative;
z-index: 1;
display: inline-flex;
align-items: center;
min-height: 2.75rem;
min-inline-size: 2.75rem;
color: inherit;
text-decoration: none;`
  ],
  [
    // The link back to the index is underlined at rest: it is the one link in the heading.
    [
      ['.so-archive__category a:hover', 'categoryLink'],
      ['.so-archive__eyebrow a', 'trail']
    ],
    `text-decoration: underline;
text-underline-offset: 0.2em;`
  ],
  [[['.so-archive__eyebrow span', 'trail']], `margin-inline: var(--so-space-xs, 0.5rem);`],
  [
    [['.so-archive__heading']],
    `font-family: var(--so-text-h1-family, inherit);
font-size: var(--so-text-h1-size, 2.5rem);
line-height: var(--so-text-h1-line-height, 1.1);
font-weight: var(--so-text-h1-weight, 600);
letter-spacing: var(--so-text-h1-tracking, normal);
font-feature-settings: var(--so-text-h1-features, normal);
font-variation-settings: var(--so-text-h1-variations, normal);
text-transform: var(--so-text-h1-transform, none);`
  ],
  [
    // An author's introduction (#4333): the portrait beside the words, each as wide as the reading measure allows.
    [['.so-archive__author', 'author']],
    `display: flex;
flex-wrap: wrap;
align-items: flex-start;
gap: var(--so-space-md, 1rem) var(--so-space-lg, 1.5rem);
max-inline-size: 48rem;`
  ],
  [
    [['.so-archive__author :global(.so-archive__avatar)', 'avatar']],
    `flex: none;
inline-size: 6rem;
block-size: 6rem;
object-fit: cover;
border-radius: 50%;`
  ],
  [
    [['.so-archive__about', 'about']],
    `display: flex;
flex: 1 1 16rem;
flex-direction: column;
gap: var(--so-space-xs, 0.5rem);`
  ],
  [[['.so-archive__role', 'role']], `font-weight: 600;`],
  [[['.so-archive__bio', 'bio']], `white-space: pre-line;`],
  [
    [['.so-archive__links', 'links']],
    `display: flex;
flex-wrap: wrap;
gap: var(--so-space-xs, 0.5rem) var(--so-space-md, 1rem);
margin: 0;
padding: 0;
list-style: none;`
  ],
  [
    // Each profile link at least 44px tall to hit.
    [['.so-archive__links a', 'links']],
    `display: inline-flex;
align-items: center;
min-height: 2.75rem;
color: inherit;
text-underline-offset: 0.2em;`
  ],
  [
    [
      ['.so-archive__count', 'count'],
      ['.so-archive__meta', 'meta'],
      ['.so-archive__excerpt', 'excerpt'],
      ['.so-archive__empty', 'empty']
    ],
    `color: var(--so-color-muted, inherit);`
  ],
  [
    // A later page's count of pages hides while the controls list matches from every page (#1894).
    [['.so-archive:has(:global(.so-browse[data-matching])) .so-archive__count', 'browseCount']],
    `display: none;`
  ],
  [
    // The theme divides the date from the author (a line holding a date), spaced as this gap.
    [['.so-archive__meta', 'meta']],
    `display: flex;
flex-wrap: wrap;
column-gap: var(--so-space-sm, 0.75rem);
font-family: var(--so-text-small-family, inherit);
font-size: var(--so-text-small-size, 0.875rem);
line-height: var(--so-text-small-line-height, 1.5);`
  ],
  [
    // A record's facts: each its label over its value, as many to a row as fit the card (one, in a card narrower than
    // a column, as with enlarged text on a phone), in the small type a date line takes.
    [['.so-archive__facts', 'facts']],
    `display: grid;
grid-template-columns: repeat(auto-fill, minmax(min(7.5rem, 100%), 1fr));
gap: var(--so-space-xs, 0.5rem) var(--so-space-md, 1rem);
margin: 0;
font-family: var(--so-text-small-family, inherit);
font-size: var(--so-text-small-size, 0.875rem);
line-height: var(--so-text-small-line-height, 1.5);`
  ],
  [[['.so-archive__facts dt', 'facts']], `color: var(--so-color-muted, inherit);`],
  // A long value (a catalogue number, an address) wraps inside its card rather than running past its border.
  [
    [['.so-archive__facts dd', 'facts']],
    `margin: 0;
overflow-wrap: anywhere;`
  ],
  [
    // The Posts section's Grid columns: one on phones, two on tablets, three from desktops.
    [['.so-archive__grid', 'grid']],
    `display: grid;
grid-template-columns: minmax(0, 1fr);
gap: var(--so-space-xl, 2rem);
margin: 0;
padding: 0;
list-style: none;`
  ],
  [[['.so-archive__grid', 'grid']], `grid-template-columns: repeat(2, minmax(0, 1fr));`, '(min-width: 768px)'],
  [[['.so-archive__grid', 'grid']], `grid-template-columns: repeat(3, minmax(0, 1fr));`, '(min-width: 1024px)'],
  [[['.so-archive__grid--2', 'grid2']], `grid-template-columns: repeat(2, minmax(0, 1fr));`, '(min-width: 1024px)'],
  [[['.so-archive__grid--4', 'grid4']], `grid-template-columns: repeat(4, minmax(0, 1fr));`, '(min-width: 1280px)'],
  [
    // Columns of cards of their own heights, filled down one column and then the next.
    [['.so-archive__masonry', 'masonry']],
    `column-count: 1;
column-gap: var(--so-space-xl, 2rem);
margin: 0;
padding: 0;
list-style: none;`
  ],
  [[['.so-archive__masonry', 'masonry']], `column-count: 2;`, '(min-width: 768px)'],
  [[['.so-archive__masonry', 'masonry']], `column-count: 3;`, '(min-width: 1024px)'],
  [[['.so-archive__masonry--2', 'masonry2']], `column-count: 2;`, '(min-width: 1024px)'],
  [[['.so-archive__masonry--4', 'masonry4']], `column-count: 4;`, '(min-width: 1280px)'],
  [
    [['.so-archive__masonry > li', 'masonry']],
    `break-inside: avoid;
margin-block-end: var(--so-space-xl, 2rem);`
  ],
  [
    [['.so-archive__list', 'list']],
    `display: flex;
flex-direction: column;
gap: var(--so-space-xl, 2rem);
margin: 0;
padding: 0;
list-style: none;`
  ],
  [[['.so-archive__list--narrow', 'narrow']], `max-inline-size: 48rem;`],
  [
    // A rule between one post and the next, so a post without a picture is plainly its own.
    [['.so-archive__list > li + li', 'divide']],
    `padding-block-start: var(--so-space-xl, 2rem);
border-block-start: var(--so-border-default, 1px solid currentColor);`
  ],
  [
    [['.so-archive__card', 'card']],
    `position: relative;
display: flex;
flex-direction: column;
gap: var(--so-space-sm, 0.75rem);`
  ],
  [
    // Each card of the grid is a bordered box with no fill, as the Posts section's Grid cards are, so a post without a picture
    // is plainly its own and does not read as the caption of the picture beside it.
    [['.so-archive__grid .so-archive__card', 'grid']],
    `height: 100%;
padding: var(--so-space-md, 1rem);
border: var(--so-border-default, 1px solid currentColor);
border-radius: var(--so-radius-lg, 10px);`
  ],
  [
    [['.so-archive__masonry .so-archive__card', 'masonry']],
    `padding: var(--so-space-md, 1rem);
border: var(--so-border-default, 1px solid currentColor);
border-radius: var(--so-radius-lg, 10px);`
  ],
  [
    // The lead's picture, text and their lines spaced as the Featured post section spaces its card.
    [['.so-archive__card--lead', 'lead']],
    `gap: var(--so-space-lg, 1.5rem);`
  ],
  [[['.so-archive__card--lead .so-archive__text', 'lead']], `gap: var(--so-space-md, 1rem);`],
  [
    // The whole card opens its entry: the title's link reaches over it, so the card has one link and one stop.
    [['.so-archive__title a::after', 'card']],
    `content: '';
position: absolute;
inset: 0;
border-radius: inherit;`
  ],
  [
    // Focus on the title's link rings the whole card it opens.
    [['.so-archive__card:has(.so-archive__title a:focus-visible)', 'card']],
    `outline: 2px solid var(--so-surface-ink, var(--so-color-focus, currentColor));
outline-offset: 3px;`
  ],
  [[['.so-archive__title a:focus-visible', 'card']], `outline: none;`],
  [
    [['.so-archive__text', 'card']],
    `display: flex;
flex-direction: column;
gap: var(--so-space-sm, 0.75rem);`
  ],
  [
    [['.so-archive__card :global(.so-archive__image)', 'image']],
    `width: 100%;
height: auto;
aspect-ratio: 3 / 2;
object-fit: cover;
border-radius: var(--so-radius-md, 6px);`
  ],
  [
    // A picture left its own shape.
    [
      ['.so-archive__card :global(.so-archive__photo)', 'photo'],
      ['.so-archive__post :global(.so-archive__photo)', 'postPhoto']
    ],
    `width: 100%;
height: auto;
border-radius: var(--so-radius-md, 6px);`
  ],
  [
    [['.so-archive__title', 'card']],
    `font-family: var(--so-text-h3-family, inherit);
font-size: var(--so-text-h3-size, 1.2rem);
line-height: var(--so-text-h3-line-height, 1.35);
font-weight: var(--so-text-h3-weight, 600);
letter-spacing: var(--so-text-h3-tracking, normal);
font-feature-settings: var(--so-text-h3-features, normal);
font-variation-settings: var(--so-text-h3-variations, normal);`
  ],
  [
    [['.so-archive__title a', 'card']],
    `display: inline-flex;
align-items: center;
min-height: 2.75rem;
min-inline-size: 2.75rem;
color: inherit;
text-decoration: none;`
  ],
  [
    // Under the pointer anywhere the title's link reaches (not on a category link, which goes elsewhere).
    [
      ['.so-archive__title a:hover', 'card'],
      ['.so-archive__title a:focus-visible', 'card']
    ],
    `text-decoration: underline;
text-decoration-thickness: 1px;
text-underline-offset: 0.15em;`
  ],
  [
    [['.so-archive__card--split', 'split']],
    `display: grid;
grid-template-columns: 1fr 1fr;
align-items: center;
gap: var(--so-space-xl, 2rem);`,
    '(min-width: 768px)'
  ],
  [
    // The picture beside the text from tablets; below that the two stack, the picture first.
    [['.so-archive__card--side', 'side']],
    `display: grid;
grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
align-items: start;
gap: var(--so-space-xl, 2rem);`,
    '(min-width: 768px)'
  ],
  [[['.so-archive__card--flip', 'flip']], `grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);`, '(min-width: 768px)'],
  [[['.so-archive__card--flip .so-archive__media', 'flip']], `grid-area: 1 / 2;`, '(min-width: 768px)'],
  [[['.so-archive__card--flip .so-archive__text', 'flip']], `grid-area: 1 / 1;`, '(min-width: 768px)'],
  [
    // A whole post: its picture, its heading and its text, one under another.
    [['.so-archive__post', 'post']],
    `display: flex;
flex-direction: column;
gap: var(--so-space-md, 1rem);`
  ],
  [
    [['.so-archive__post .so-archive__text', 'post']],
    `display: flex;
flex-direction: column;
gap: var(--so-space-sm, 0.75rem);`
  ],
  [
    [['.so-archive__post-title', 'post']],
    `font-family: var(--so-text-h2-family, inherit);
font-size: var(--so-text-h2-size, 2rem);
line-height: var(--so-text-h2-line-height, 1.2);
font-weight: var(--so-text-h2-weight, 600);
letter-spacing: var(--so-text-h2-tracking, normal);
font-feature-settings: var(--so-text-h2-features, normal);
font-variation-settings: var(--so-text-h2-variations, normal);`
  ],
  [
    [['.so-archive__post-title a', 'post']],
    `display: inline-flex;
align-items: center;
min-height: 2.75rem;
min-inline-size: 2.75rem;
color: inherit;
text-decoration: none;`
  ],
  [
    [
      ['.so-archive__post-title a:hover', 'post'],
      ['.so-archive__post-title a:focus-visible', 'post']
    ],
    `text-decoration: underline;
text-decoration-thickness: 1px;
text-underline-offset: 0.15em;`
  ],
  [
    // A heading of the text a level below an entry page's smallest (its h4 is drawn as h5 here). Its spacing and case
    // are Heading 4's where the theme has one, and the surrounding text's otherwise (an unset variable inherits).
    [[':global(.so-article-body h5)', 'body']],
    `margin-top: var(--so-space-lg, 1.5rem);
font-family: var(--so-text-h4-family, inherit);
font-size: var(--so-text-h4-size, 1.05rem);
line-height: var(--so-text-h4-line-height, 1.4);
font-weight: var(--so-text-h4-weight, 600);
letter-spacing: var(--so-text-h4-tracking);
font-feature-settings: var(--so-text-h4-features, normal);
font-variation-settings: var(--so-text-h4-variations, normal);
text-transform: var(--so-text-h4-transform);`
  ],
  [
    [['.so-archive__more', 'more']],
    `color: var(--so-color-brand, inherit);
font-weight: 600;
text-decoration: underline;
text-underline-offset: 0.2em;`
  ],
  [
    [['.so-archive__card--lead .so-archive__title', 'lead']],
    `font-family: var(--so-text-h2-family, inherit);
font-size: var(--so-text-h2-size, 2rem);
line-height: var(--so-text-h2-line-height, 1.2);
font-weight: var(--so-text-h2-weight, 600);
letter-spacing: var(--so-text-h2-tracking, normal);
font-feature-settings: var(--so-text-h2-features, normal);
font-variation-settings: var(--so-text-h2-variations, normal);`
  ],
  [[['.so-archive__card--lead :global(.so-archive__image)', 'leadImage']], `border-radius: var(--so-radius-lg, 10px);`],
  [
    [['.so-archive__pages', 'pages']],
    `display: flex;
flex-wrap: wrap;
align-items: center;
gap: var(--so-space-md, 1rem);`
  ],
  [
    [['.so-archive__pages ol', 'pages']],
    `display: flex;
flex-wrap: wrap;
gap: var(--so-space-xs, 0.5rem);
margin: 0;
padding: 0;
list-style: none;`
  ],
  [
    [['.so-archive__pages a', 'pages']],
    `display: inline-flex;
align-items: center;
justify-content: center;
min-width: 2.75rem;
min-height: 2.75rem;
padding-inline: var(--so-space-sm, 0.75rem);
border: var(--so-border-default, 1px solid currentColor);
border-radius: var(--so-radius-md, 6px);
color: inherit;
text-decoration: none;`
  ],
  [[['.so-archive__pages a:hover', 'pages']], `border-color: currentColor;`],
  [
    [[".so-archive__pages a[aria-current='page']", 'pages']],
    `background: var(--so-color-text, #111);
color: var(--so-color-background, #fff);`
  ],
  [[[".so-archive__pages li[aria-hidden='true']", 'gap']], `align-self: center;`]
];

/**
 * The style block of a page holding `uses`: each selector that matches something on it, and no other. `shapes` are the
 * picture shapes it crops to other than the cards' own, and a page showing whole posts takes an entry page's rules for
 * their text.
 */
/** The addresses an author's profile links to: their own website, then their profiles elsewhere, each once. */
function authorLinks(author: AuthorProfile): string[] {
  const out: string[] = [];
  for (const raw of [author.url, ...(Array.isArray(author.sameAs) ? author.sameAs : [])]) {
    const checked = typeof raw === 'string' ? checkProfileUrl(raw) : undefined;
    if (checked?.ok && checked.value && !out.includes(checked.value)) out.push(checked.value);
  }
  return out;
}

/** What a profile link says: the site it goes to, without its `www.` ("bsky.app", "example.com"). */
function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

/**
 * The markup that introduces author `authorId` under their archive's heading (#4333): their portrait when it is a
 * picture in the library, their role, their bio (a paragraph for each run of text between blank lines) and their
 * profile links. Nothing for an author the directory no longer has, or one with none of these. `uses` learns which
 * parts it holds, so the page is styled for those alone.
 */
function authorIntro(state: ProjectState, authorId: string, uses: Set<ArchivePart>): string[] {
  const authors = projectAuthors(state);
  const author = Object.hasOwn(authors, authorId) ? authors[authorId] : undefined;
  if (!author) return [];
  const asset =
    typeof author.avatar === 'string' && Object.hasOwn(state.assets?.assets ?? {}, author.avatar)
      ? state.assets.assets[author.avatar]
      : undefined;
  // The name beside it says whose it is: the portrait is decorative.
  const image = asset?.kind === 'image' ? resolveImage({ assetId: asset.id, alt: '', decorative: true }, { state }) : null;
  const role = typeof author.role === 'string' ? author.role.trim() : '';
  const bio =
    typeof author.bio === 'string'
      ? author.bio
          .split(/\n\s*\n/)
          .map((p) => p.trim())
          .filter(Boolean)
      : [];
  const links = authorLinks(author);
  if (!image && !role && !bio.length && !links.length) return [];
  uses.add('author');
  const text: string[] = [];
  if (role) {
    uses.add('role');
    text.push(`\t\t\t\t\t<p class="so-archive__role">{${js(role)}}</p>`);
  }
  if (bio.length) {
    uses.add('bio');
    for (const p of bio) text.push(`\t\t\t\t\t<p class="so-archive__bio">{${js(p)}}</p>`);
  }
  if (links.length) {
    uses.add('links');
    text.push(
      `\t\t\t\t\t<ul class="so-archive__links">${links.map((url) => `<li><a href={${js(url)}} rel="me">{${js(linkHost(url))}}</a></li>`).join('')}</ul>`
    );
  }
  if (image) uses.add('avatar');
  if (text.length) uses.add('about');
  return [
    `\t\t\t<div class="so-archive__author">`,
    ...(image ? [`\t\t\t\t<SoImage image={${js(image)}} sizes="6rem" eager class="so-archive__avatar" />`] : []),
    ...(text.length ? [`\t\t\t\t<div class="so-archive__about">`, ...text, `\t\t\t\t</div>`] : []),
    `\t\t\t</div>`
  ];
}

function archiveStyle(uses: ReadonlySet<ArchivePart>, shapes: ReadonlySet<ArchiveImageShape>): string {
  const indent = (text: string) => text.replace(/^/gm, '\t');
  const rules = ARCHIVE_RULES.flatMap(([selectors, declarations, media]) => {
    const matched = selectors.filter(([, part]) => !part || uses.has(part)).map(([selector]) => selector);
    if (!matched.length) return [];
    const rule = `${matched.join(',\n')} {\n${indent(declarations)}\n}`;
    return [indent(media ? `@media ${media} {\n${indent(rule)}\n}` : rule)];
  });
  // After the cards' own shape, which it replaces. A page shows one collection's choice, so one shape at most.
  for (const shape of shapes)
    rules.push(`\t.so-archive__card--shaped :global(.so-archive__image) {\n\t\taspect-ratio: ${shape.replace('/', ' / ')};\n\t}`);
  return `<style>\n${rules.join('\n')}\n${uses.has('body') ? ARTICLE_RULES : ''}</style>\n`;
}
