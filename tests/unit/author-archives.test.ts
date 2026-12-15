/**
 * Authors' archives (#4333): each author of the site's directory credited on a published entry of a collection with
 * archives has paginated pages of their own under it, at `author/<slug>/`, introduced by the author's portrait, role,
 * bio and profile links, listed in the sitemap, linked across translated collections, and kept working at the
 * addresses an export delivered when the author's slug or the collection's address changes.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, generateSitemap } from '@generator/index';
import { archiveFile } from '@generator/archive';
import { languageSwitch } from '@generator/language-switcher';
import { publishedState } from '@engine/published-state';
import { runSeoAudit } from '@pipeline/seo-audit';
import { normalizeLink } from '@engine/values';
import { linkToTarget } from '@shared/richtext';
import { liveRedirects } from '@shared/redirects';
import { publishedDocProblem, withPublished } from '@shared/published';
import { deliveredEntries, hasAuthorArchives, RESERVED_GROUPING_IDS } from '@shared/collections';
import {
  archivePages,
  archivePathTail,
  archiveWords,
  authorArchiveTail,
  collectionIndexRoutes,
  deliveredArchives,
  isIndexArchive,
  linkRoutes,
  redirectedAuthorSlugs
} from '@shared/archives';
import { freeAuthorSlug } from '@shared/authors';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** The project once the website has been exported as it is now (#3093). */
function exported(s: ProjectState): ProjectState {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
}
const post = (entryId: string, publishedAt: string, authors: unknown, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title: `Post ${entryId}`,
    slug: entryId.slice(3),
    publishedAt,
    draft: false,
    ...(authors ? { authors } : {}),
    ...extra
  }) as EditOperation;
const portrait: AssetRecord = {
  id: 'img_ana',
  name: 'Ana',
  file: 'static/assets/ana-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  hash: 'hash-ana',
  kind: 'image',
  width: 400,
  height: 400,
  createdAt: '2026-01-01T00:00:00.000Z'
};

/**
 * A blog of one entry a page: Ana and Sam co-write one post, Ana writes another and Sam a third; a guest's name is
 * written out on a fourth; Dee is credited only on a draft, and Noor on nothing. Ana's slug is also a category's ID.
 */
function blog(): ProjectState {
  const start = createStarterState('business', 'Riverside Bakery', false);
  start.assets.assets.img_ana = portrait;
  return run(
    start,
    { type: 'site.update', baseUrl: 'https://example.com' } as EditOperation,
    {
      type: 'author.create',
      authorId: 'au_ana1',
      name: 'Ana Ruiz',
      slug: 'ana',
      role: 'Head baker',
      bio: 'Writes about <b>bread</b>.\n\nAnd about rye.',
      avatar: 'img_ana',
      url: 'https://ana.example',
      sameAs: ['https://bsky.app/profile/ana', 'https://ana.example/']
    } as EditOperation,
    { type: 'author.create', authorId: 'au_sam1', name: 'Sam Lee', slug: 'sam' } as EditOperation,
    { type: 'author.create', authorId: 'au_dee1', name: 'Dee', slug: 'dee' } as EditOperation,
    { type: 'author.create', authorId: 'au_noor', name: 'Noor', slug: 'noor' } as EditOperation,
    {
      type: 'collection.create',
      collectionId: 'posts',
      pageSize: 1,
      taxonomies: { categories: { label: 'Categories', terms: { ana: { label: 'Ana’s picks' } } }, tags: { label: 'Tags', terms: {} } }
    } as EditOperation,
    post('en_both', '2026-11-01', [{ authorId: 'au_ana1' }, { authorId: 'au_sam1' }], { terms: { categories: ['ana'] } }),
    post('en_ana', '2026-11-02', [{ authorId: 'au_ana1' }]),
    post('en_sam', '2026-11-04', [{ authorId: 'au_sam1' }, { credit: 'Ana Ruiz' }]),
    post('en_guest', '2026-11-03', [{ credit: 'A guest' }]),
    post('en_draft', '2026-11-05', [{ authorId: 'au_dee1' }], { draft: true })
  );
}

const authorPages = (s: ProjectState) =>
  archivePages(s)
    .filter((p) => p.authorId)
    .map((p) => ({ authorId: p.authorId, route: p.route, page: p.page, pages: p.pages, entryIds: p.entryIds, prev: p.prev, next: p.next }));

describe("an author's archive", () => {
  it("lists each credited author's published entries in the collection's order, a page at a time, co-written ones in each", () => {
    const s = blog();
    expect(hasAuthorArchives(s.collections.posts.settings)).toBe(true);
    expect(authorPages(s)).toEqual([
      {
        authorId: 'au_ana1',
        route: '/blog/author/ana/',
        page: 1,
        pages: 2,
        entryIds: ['en_ana'],
        prev: undefined,
        next: '/blog/author/ana/page/2/'
      },
      {
        authorId: 'au_ana1',
        route: '/blog/author/ana/page/2/',
        page: 2,
        pages: 2,
        entryIds: ['en_both'],
        prev: '/blog/author/ana/',
        next: undefined
      },
      {
        authorId: 'au_sam1',
        route: '/blog/author/sam/',
        page: 1,
        pages: 2,
        entryIds: ['en_sam'],
        prev: undefined,
        next: '/blog/author/sam/page/2/'
      },
      {
        authorId: 'au_sam1',
        route: '/blog/author/sam/page/2/',
        page: 2,
        pages: 2,
        entryIds: ['en_both'],
        prev: '/blog/author/sam/',
        next: undefined
      }
    ]);
    // The category with Ana's slug as its ID keeps its own archive, and the index stays the collection's.
    expect(archivePages(s).some((p) => p.term?.id === 'ana' && p.route === '/blog/category/ana/')).toBe(true);
    expect(collectionIndexRoutes(s)).toEqual({ posts: '/blog/' });
    expect(
      archivePages(s)
        .filter((p) => isIndexArchive(p))
        .map((p) => p.route)
    ).toEqual(['/blog/', '/blog/page/2/', '/blog/page/3/', '/blog/page/4/']);
    // A page reading an author's archive's address back finds a link to it (#4339), as it does a term's.
    expect(linkRoutes(s)['/blog/author/ana/']).toEqual({ type: 'collection', target: 'posts', authorId: 'au_ana1' });
    expect(linkRoutes(s)['/blog/author/sam/']).toEqual({ type: 'collection', target: 'posts', authorId: 'au_sam1' });
    expect(Object.hasOwn(linkRoutes(s), '/blog/author/ana/page/2/')).toBe(false);
    // So does a link field, by its address or its text form, and what it reads back it writes back the same.
    const toAna = { type: 'collection', target: 'posts', authorId: 'au_ana1' };
    expect(normalizeLink('/blog/author/ana/', s, 'Link')).toEqual(toAna);
    expect(normalizeLink('collection:posts/author/au_ana1', s, 'Link')).toEqual(toAna);
    expect(normalizeLink(linkToTarget(normalizeLink('collection:posts/author/au_sam1', s, 'Link'), s.pages), s, 'Link')).toMatchObject({
      authorId: 'au_sam1'
    });
    expect(
      archiveWords(
        s,
        archivePages(s).find((p) => p.authorId === 'au_ana1' && p.page === 2)!
      )
    ).toMatchObject({
      heading: 'Ana Ruiz',
      name: 'Ana Ruiz – Page 2 of 2',
      title: 'Posts by Ana Ruiz – Page 2 of 2 · Riverside Bakery',
      description: 'Posts by Ana Ruiz, from Riverside Bakery.'
    });
  });

  it('has its title judged beside the pages’ and the other archives’ (#5949)', () => {
    const titled = run(blog(), { type: 'collection.update', collectionId: 'posts', seoTitle: 'Posts by Ana Ruiz · Riverside Bakery' });
    const shared = (s: ProjectState) => runSeoAudit(s).filter((f) => f.code === 'SEO_TITLE_DUPLICATE');
    expect(shared(blog())).toEqual([]);
    const found = shared(titled);
    expect(found.map((f) => [f.message, f.aiFixable])).toEqual([
      ['“Posts” (index) has the same browser title as “Ana Ruiz” (author in Posts): “Posts by Ana Ruiz · Riverside Bakery”.', true],
      ['“Ana Ruiz” (author in Posts) has the same browser title as “Posts” (index): “Posts by Ana Ruiz · Riverside Bakery”.', false]
    ]);
    expect(found[1].explanation).toContain('the name of the author or the collection');
    // A page with the author's title is told of it, as the author's archive is.
    const site = blog();
    const page = run(site, {
      type: 'page.update',
      pageId: site.site.homePageId,
      seoTitle: 'Posts by Ana Ruiz · Riverside Bakery'
    } as EditOperation);
    expect(shared(page).map((f) => f.owner)).toEqual([
      { kind: 'page', id: page.site.homePageId },
      { kind: 'collection', id: 'posts' }
    ]);
    // Two authors of one name are each told of, by their addresses, and only a new name for one tells them apart.
    const twins = run(blog(), { type: 'author.update', authorId: 'au_sam1', name: 'Ana Ruiz' } as EditOperation);
    expect(shared(twins).map((f) => f.message.split(':')[0])).toEqual([
      '“Ana Ruiz” (author in Posts) at /blog/author/ana/ has the same browser title as “Ana Ruiz” (author in Posts) at /blog/author/sam/',
      '“Ana Ruiz” (author in Posts) at /blog/author/sam/ has the same browser title as “Ana Ruiz” (author in Posts) at /blog/author/ana/'
    ]);
    for (const f of shared(twins)) expect(f.explanation).toMatch(/change the name of one of them\.$/);
    // Two of different names share one only when the site's wording leaves the author out, which no new name settles.
    const worded = structuredClone(blog());
    worded.site.visitorText = { en: { archiveAuthorTitle: '{collection}' } };
    const unnamed = shared(worded).filter((f) => f.message.includes('(author in Posts)'));
    expect(unnamed.length).toBeGreaterThan(1);
    for (const f of unnamed.filter((f) => !f.aiFixable)) expect(f.explanation).toContain('put {author} back in Author title');
  });

  it('follows the collection’s own order and leaves out a retired author never, a removed credit always', () => {
    const s = run(
      blog(),
      { type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_both', 'en_ana', 'en_sam', 'en_guest', 'en_draft'] } as EditOperation,
      { type: 'author.update', authorId: 'au_sam1', retired: true } as EditOperation
    );
    expect(
      authorPages(s)
        .filter((p) => p.authorId === 'au_ana1')
        .map((p) => p.entryIds)
    ).toEqual([['en_both'], ['en_ana']]);
    expect(authorPages(s).some((p) => p.authorId === 'au_sam1')).toBe(true);
    // Publishing the draft gives Dee an archive; taking the credit away takes it.
    const dee = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft', draft: false } as EditOperation);
    expect(authorPages(dee).find((p) => p.authorId === 'au_dee1')?.route).toBe('/blog/author/dee/');
    const gone = run(dee, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_draft',
      authors: [{ credit: 'Dee' }]
    } as EditOperation);
    expect(authorPages(gone).some((p) => p.authorId === 'au_dee1')).toBe(false);
  });

  it('is on by default for articles, off for records, and either as the collection says', () => {
    const off = run(blog(), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    expect(off.collections.posts.settings.authorArchives).toBe(false);
    expect(authorPages(off)).toEqual([]);
    // Term archives off leaves the authors' on.
    const noTerms = run(blog(), { type: 'collection.update', collectionId: 'posts', termArchives: false } as EditOperation);
    expect(authorPages(noTerms).length).toBe(4);
    const records = run(blog(), { type: 'collection.update', collectionId: 'posts', kind: 'structured' } as EditOperation);
    expect(authorPages(records)).toEqual([]);
    const opted = run(records, { type: 'collection.update', collectionId: 'posts', authorArchives: true } as EditOperation);
    expect(authorPages(opted).length).toBe(4);
    // Never without archive pages.
    expect(hasAuthorArchives({ pages: { detail: true, archive: false }, authorArchives: true })).toBe(false);
    // A hand-edited value of another kind is reported.
    const damaged = structuredClone(blog());
    (damaged.collections.posts.settings as unknown as Record<string, unknown>).authorArchives = 'yes';
    expect(validateState(damaged).some((d) => d.message.includes('whether its authors have archive pages'))).toBe(true);
  });

  it('keeps the author/ folder for the archive: no grouping, page or other collection can take it', () => {
    expect(RESERVED_GROUPING_IDS.has('author')).toBe(true);
    expect(() =>
      run(blog(), {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: { author: { label: 'Writers', terms: {} } }
      } as EditOperation)
    ).toThrow(/"author" can't be a grouping ID/);
    expect(() => run(blog(), { type: 'page.create', title: 'Ana', route: '/blog/author/ana/' } as EditOperation)).toThrow(/archive pages/);
    expect(() => run(blog(), { type: 'collection.create', collectionId: 'writers', route: '/blog/author/' } as EditOperation)).toThrow(
      /archive pages/
    );
    // Kept whether its authors' archives are on or not.
    const off = run(blog(), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    expect(() => run(off, { type: 'page.create', title: 'Ana', route: '/blog/author/ana/' } as EditOperation)).toThrow(/archive pages/);
    // Any slug an address can have is read as an author's archive address, in any script.
    expect(archivePathTail('/blog/', '/blog/author/ана/page/2/')).toBe('author/ана/page/2/');
    expect(authorArchiveTail('/blog/', '/blog/author/ана/page/2/')).toEqual({ slug: 'ана', page: 2 });
    expect(archivePathTail('/blog/', '/blog/author/a/b/')).toBeNull();
  });

  it('stops before an address something else holds, as every archive series does', () => {
    const s = structuredClone(blog());
    // A page made by hand before the folder was kept, at the second page's address.
    const res = applyOperations(s, [{ type: 'page.create', title: 'Old', route: '/old-page/' } as EditOperation]);
    const pageId = (res.results[0] as { pageId: string }).pageId;
    res.state.pages[pageId].route = '/blog/author/ana/page/2/';
    const ana = authorPages(res.state).filter((p) => p.authorId === 'au_ana1');
    expect(ana).toEqual([expect.objectContaining({ route: '/blog/author/ana/', pages: 1, next: undefined })]);
  });

  it('lists an entry once however often a hand-edited byline names the author', () => {
    const s = structuredClone(blog());
    s.collections.posts.entries.en_ana.authors = [{ authorId: 'au_ana1' }, { authorId: 'au_ana1' }];
    expect(
      authorPages(s)
        .filter((p) => p.authorId === 'au_ana1')
        .map((p) => p.entryIds)
    ).toEqual([['en_ana'], ['en_both']]);
  });

  it('takes the setting as a new collection is made', () => {
    const s = run(
      blog(),
      { type: 'collection.create', collectionId: 'notes', route: '/notes/', authorArchives: false } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'notes',
        entryId: 'en_note',
        title: 'Note',
        draft: false,
        authors: [{ authorId: 'au_ana1' }]
      } as EditOperation,
      { type: 'collection.create', collectionId: 'staff', route: '/staff/', kind: 'structured', authorArchives: true } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'staff',
        entryId: 'en_staff',
        title: 'Staff',
        draft: false,
        authors: [{ authorId: 'au_ana1' }]
      } as EditOperation
    );
    expect(
      archivePages(s)
        .filter((p) => p.authorId && p.collectionId !== 'posts')
        .map((p) => p.route)
    ).toEqual(['/staff/author/ana/']);
  });

  it("is introduced by the author's portrait, role, bio and profile links, above the entries, in the website", () => {
    const s = blog();
    const files = generateProject(publishedState(s));
    const ana = files.get(archiveFile('/blog/author/ana/'))!;
    expect(ana).toContain('<p class="so-archive__eyebrow">');
    expect(ana).toContain('{"Author"}');
    expect(ana).toContain('<h1 class="so-archive__heading">{"Ana Ruiz"}</h1>');
    expect(ana).toContain('<p class="so-archive__role">{"Head baker"}</p>');
    // The bio is text, a paragraph for each run between blank lines: markup in it is shown as written.
    expect(ana).toContain('<p class="so-archive__bio">{"Writes about \\u003cb>bread\\u003c/b>."}</p>');
    expect(ana).toContain('<p class="so-archive__bio">{"And about rye."}</p>');
    expect(ana).not.toContain('<b>bread</b>.</p>');
    // Each profile once, the website first.
    expect(ana).toContain(
      '<ul class="so-archive__links"><li><a href={"https://ana.example/"} rel="me">{"ana.example"}</a></li><li><a href={"https://bsky.app/profile/ana"} rel="me">{"bsky.app"}</a></li></ul>'
    );
    expect(ana).toMatch(
      /<SoImage image=\{\{"src":"\/assets\/ana-1a2b3c4d\.jpg","alt":"",[^}]*"decorative":true\}\} sizes="6rem" eager class="so-archive__avatar" \/>/
    );
    expect(ana).toContain('import SoImage from');
    expect(ana.indexOf('so-archive__author"')).toBeLessThan(ana.indexOf('so-archive__card'));
    // It leads back to the collection's index, and its page links stay within the author's pages.
    expect(ana).toMatch(/<a href=\{resolve\("\/blog\/"\)\}>\{"Posts"\}<\/a>/);
    expect(ana).toMatch(/<li><a href=\{resolve\("\/blog\/author\/ana\/page\/2\/"\)\} aria-label=/);
    expect(ana).not.toContain('"/blog/page/2/"');
    const sam2 = generateProject(publishedState(s)).get(archiveFile('/blog/author/sam/page/2/'))!;
    expect(sam2).toMatch(/<li><a href=\{resolve\("\/blog\/author\/sam\/"\)\} aria-label=/);
    // A profile address with a brace in it is the address, never a Svelte expression.
    const braced = run(s, { type: 'author.update', authorId: 'au_sam1', url: 'https://sam.example/?ref={x}' } as EditOperation);
    expect(generateProject(publishedState(braced)).get(archiveFile('/blog/author/sam/'))!).toContain(
      '<a href={"https://sam.example/?ref={x}"} rel="me">'
    );
    expect(ana).toContain('.so-archive__author {');
    // Sam has no portrait or profile: no introduction, and none of its styles.
    const sam = files.get(archiveFile('/blog/author/sam/'))!;
    expect(sam).toContain('<h1 class="so-archive__heading">{"Sam Lee"}</h1>');
    expect(sam).not.toContain('so-archive__author');
    expect(sam).not.toContain('so-archive__avatar');
    // In its own design too, above the layout.
    const designed = run(s, { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    const own = generateProject(publishedState(designed)).get(archiveFile('/blog/author/ana/'))!;
    expect(own).toContain('<p class="so-archive__role">{"Head baker"}</p>');
    expect(own.indexOf('so-archive__role')).toBeLessThan(own.indexOf('</header>'));
  });

  it('is in the sitemap, every page of it', () => {
    const xml = generateSitemap(publishedState(blog()))!;
    const authors = [...xml.matchAll(/<loc>https:\/\/example\.com(\/blog\/author\/[^<]*)<\/loc>/g)].map((m) => m[1]);
    expect(authors.sort()).toEqual(['/blog/author/ana/', '/blog/author/ana/page/2/', '/blog/author/sam/', '/blog/author/sam/page/2/']);
    expect(xml).not.toContain('/blog/author/dee/');
    expect(xml).not.toContain('/blog/author/noor/');
  });

  it('names its versions in the linked collections where the author has an archive too, and no others', () => {
    const s = run(
      blog(),
      {
        type: 'collection.create',
        collectionId: 'actualites',
        name: 'Actualités',
        route: '/fr/actualites/',
        language: 'fr',
        linkTranslationTo: 'posts'
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'actualites',
        entryId: 'en_pain',
        title: 'Pain',
        slug: 'pain',
        publishedAt: '2026-11-02',
        draft: false,
        authors: [{ authorId: 'au_ana1' }]
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'actualites',
        entryId: 'en_brouillon',
        title: 'Brouillon',
        slug: 'brouillon',
        publishedAt: '2026-11-02',
        draft: true,
        authors: [{ authorId: 'au_sam1' }]
      } as EditOperation
    );
    const files = generateProject(publishedState(s));
    const tags = (file: string) =>
      [...files.get(file)!.matchAll(/<link rel="alternate" hreflang="([^"]+)" href=\{"([^"]+)"\} \/>/g)].map((m) => [m[1], m[2]]);
    const anaSet = [
      ['fr', 'https://example.com/fr/actualites/author/ana/'],
      ['en', 'https://example.com/blog/author/ana/'],
      ['x-default', 'https://example.com/blog/author/ana/']
    ];
    expect(tags(archiveFile('/blog/author/ana/'))).toEqual(anaSet);
    expect(tags(archiveFile('/fr/actualites/author/ana/'))).toEqual(anaSet);
    // Sam's French credit is on a draft: no version to name. A later page names none either.
    expect(tags(archiveFile('/blog/author/sam/'))).toEqual([]);
    expect(tags(archiveFile('/blog/author/ana/page/2/'))).toEqual([]);
    const fr = files.get(archiveFile('/fr/actualites/author/ana/'))!;
    expect(fr).toContain('{"Auteur"}');
    // The language switcher leads from any page of Ana's archive to hers in French, and from Sam's to the French index.
    const sw = languageSwitch(publishedState(s), new Set())!;
    const hrefs = (id: string) => sw.routes[id]?.map((l) => l.link.href);
    expect(hrefs('/blog/author/ana')).toEqual(['/fr/actualites/author/ana/']);
    expect(hrefs('/blog/author/ana/page/2')).toEqual(['/fr/actualites/author/ana/']);
    expect(hrefs('/fr/actualites/author/ana')).toEqual(['/blog/author/ana/']);
    expect(hrefs('/blog/author/sam')).toEqual(['/fr/actualites/']);
    const xml = generateSitemap(publishedState(s))!;
    const body = xml.match(/<url><loc>https:\/\/example\.com\/fr\/actualites\/author\/ana\/<\/loc>([\s\S]*?)<\/url>/)![1];
    expect([...body.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual(anaSet);
  });
});

describe("an author's archive's old addresses", () => {
  const sent = (s: ProjectState) => Object.fromEntries(liveRedirects(publishedState(s)).map((r) => [r.from, r.to]));
  const rename = (slug: string, authorId = 'au_ana1') => ({ type: 'author.update', authorId, slug }) as EditOperation;

  it('send visitors on to the same page at a new slug, once an export delivered them', () => {
    const moved = run(exported(blog()), rename('ana-ruiz'));
    expect(moved.site.redirects).toEqual(
      expect.arrayContaining([
        { from: '/blog/author/ana/', to: '/blog/author/ana-ruiz/', archiveOf: 'posts' },
        { from: '/blog/author/ana/page/2/', to: '/blog/author/ana-ruiz/page/2/', archiveOf: 'posts' }
      ])
    );
    expect(sent(moved)).toMatchObject({ '/blog/author/ana/': '/blog/author/ana-ruiz/' });
    // An old address the collection keeps in its own author folder is its own: the project reports nothing.
    expect(validateState(moved).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN')).toEqual([]);
    // Renamed again, the oldest address goes straight to the newest, never through the one between.
    const again = run(exported(moved), rename('ruiz'));
    expect(sent(again)).toMatchObject({
      '/blog/author/ana/': '/blog/author/ruiz/',
      '/blog/author/ana-ruiz/': '/blog/author/ruiz/',
      '/blog/author/ana/page/2/': '/blog/author/ruiz/page/2/'
    });
    // Back to the first slug, the archive takes its address back; the delivered ones between lead to it.
    const back = run(again, rename('ana'));
    expect((back.site.redirects ?? []).some((r) => r.from === '/blog/author/ana/')).toBe(false);
    expect(sent(back)).toEqual({
      '/blog/author/ana-ruiz/': '/blog/author/ana/',
      '/blog/author/ana-ruiz/page/2/': '/blog/author/ana/page/2/'
    });
  });

  it('are kept and followed while the author has no archive, and work again once they do', () => {
    const twice = exported(run(exported(blog()), rename('ana-ruiz')));
    const off = run(twice, { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation, rename('ruiz'));
    const on = run(off, { type: 'collection.update', collectionId: 'posts', authorArchives: true } as EditOperation);
    expect(sent(on)).toMatchObject({
      '/blog/author/ana/': '/blog/author/ruiz/',
      '/blog/author/ana-ruiz/': '/blog/author/ruiz/',
      '/blog/author/ana-ruiz/page/2/': '/blog/author/ruiz/page/2/'
    });
    // Renamed while every entry crediting her is a draft, the same.
    const drafted = run(
      twice,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_ana', draft: true } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_both', draft: true } as EditOperation,
      rename('ruiz'),
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_ana', draft: false } as EditOperation
    );
    expect(sent(drafted)).toMatchObject({ '/blog/author/ana-ruiz/': '/blog/author/ruiz/' });
    // A page number the archive cannot have is no address of it: left as it is.
    expect(authorArchiveTail('/blog/', '/blog/author/ana/page/1000000000000/')).toBeNull();
    expect(authorArchiveTail('/blog/', '/blog/author/ana/page/1/')).toBeNull();
    expect(authorArchiveTail('/blog/', '/blog/author/ana/page/02/')).toBeNull();
  });

  it('never lead two authors who swap slugs into each other', () => {
    const swapped = run(exported(blog()), rename('spare'), rename('ana', 'au_sam1'), rename('sam'));
    expect(
      authorPages(swapped)
        .filter((p) => p.page === 1)
        .map((p) => [p.authorId, p.route])
    ).toEqual([
      ['au_ana1', '/blog/author/sam/'],
      ['au_sam1', '/blog/author/ana/']
    ]);
    const off = run(swapped, { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    expect(validateState(off).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
    // Swapped while their archives are off: no loop either, and each delivered address follows its own author.
    const offFirst = run(exported(blog()), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    const swappedOff = run(offFirst, rename('spare'), rename('ana', 'au_sam1'), rename('sam'));
    expect(validateState(swappedOff).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
    const stored = Object.fromEntries((swappedOff.site.redirects ?? []).map((r) => [r.from, r.to]));
    expect(stored).toEqual({ '/blog/author/ana/': '/blog/author/sam/', '/blog/author/ana/page/2/': '/blog/author/sam/page/2/' });
  });

  it('stay with the author an export delivered them for, never one who had the slug only in the editor', () => {
    const renamed = run(exported(blog()), rename('ana-ruiz'));
    // Noor, with no archive in the collection, takes Ana's old slug and leaves it again.
    const passing = run(renamed, rename('ana', 'au_noor'), rename('noor', 'au_noor'));
    expect(sent(passing)).toMatchObject({ '/blog/author/ana/': '/blog/author/ana-ruiz/' });
    // Noor, credited in the collection but never exported at the slug, when the collection moves.
    const credited = run(renamed, rename('ana', 'au_noor'), post('en_noor', '2026-05-01', [{ authorId: 'au_noor' }]), {
      type: 'collection.update',
      collectionId: 'posts',
      route: '/journal/'
    } as EditOperation);
    expect(authorPages(credited).find((p) => p.authorId === 'au_noor')?.route).toBe('/journal/author/ana/');
    expect(sent(credited)).toMatchObject({ '/blog/author/ana/': '/journal/author/ana-ruiz/' });
  });

  it('break a loop at the address an archive page has, keeping the one visitors still reach', () => {
    const draft = (entryId: string) => ({ type: 'entry.update', collectionId: 'posts', entryId, draft: true }) as EditOperation;
    // Ana's entries are drafts when she takes Sam's old slug: Sam's archive answers at hers, and his old address is free.
    const s = run(exported(blog()), rename('spare'), rename('ana', 'au_sam1'), draft('en_ana'), draft('en_both'), rename('sam'));
    expect(authorPages(s).map((p) => p.route)).toEqual(['/blog/author/ana/']);
    expect(sent(s)['/blog/author/sam/']).toBe('/blog/author/ana/');
    expect(validateState(s).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
  });

  it('follow each author through a swap and a move, and through a move made while author pages were off', () => {
    const swapped = run(exported(blog()), rename('spare'), rename('ana', 'au_sam1'), rename('sam'));
    const moved = run(swapped, { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/blog/author/ana/': '/journal/author/sam/', '/blog/author/sam/': '/journal/author/ana/' });
    const off = (on: boolean) => ({ type: 'collection.update', collectionId: 'posts', authorArchives: on }) as EditOperation;
    const away = run(exported(blog()), off(false), {
      type: 'collection.update',
      collectionId: 'posts',
      route: '/journal/'
    } as EditOperation);
    expect(sent(run(away, off(true), rename('ana-ruiz')))).toMatchObject({ '/blog/author/ana/': '/journal/author/ana-ruiz/' });
  });

  it('never loop, resurrect a removed one, or lead onto something else when the collection moves', () => {
    const move = (route: string) => ({ type: 'collection.update', collectionId: 'posts', route }) as EditOperation;
    const archive = (on: boolean) =>
      ({ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: on } }) as EditOperation;
    const loops = (s: ProjectState) => validateState(s).filter((d) => d.code === 'REDIRECT_LOOP');
    // Moved back to an exported prefix while the whole archive is off.
    const there = exported(run(exported(blog()), move('/journal/')));
    expect(loops(run(there, archive(false), move('/blog/')))).toEqual([]);
    // Swapped, moved away, exported, moved back with author pages off.
    const swapped = exported(run(exported(blog()), rename('spare'), rename('ana', 'au_sam1'), rename('sam'), move('/journal/')));
    expect(
      loops(run(swapped, { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation, move('/blog/')))
    ).toEqual([]);
    // An old address the author stopped keeping stays gone.
    const removed = run(exported(blog()), rename('ana-ruiz'), { type: 'redirect.remove', from: '/blog/author/ana/' } as EditOperation);
    expect(sent(run(removed, move('/journal/')))['/blog/author/ana/']).toBeUndefined();
    // A page at the new address, with the archive off, is not where Ana's old address leads.
    const page = run(
      exported(blog()),
      { type: 'page.create', pageId: 'pg_journal', title: 'Journal', route: '/journal-page/' } as EditOperation,
      archive(false),
      { type: 'page.create', pageId: 'pg_ana', title: 'Ana', route: '/journal/author/ana/' } as EditOperation,
      move('/journal/')
    );
    expect(sent(page)['/blog/author/ana/']).toBeUndefined();
    // Nor, renamed while the archive is off, a page at the author's new address.
    const renamed = run(
      exported(blog()),
      archive(false),
      { type: 'page.create', pageId: 'pg_ruiz', title: 'Ruiz', route: '/blog/author/ana-ruiz/' } as EditOperation,
      rename('ana-ruiz')
    );
    expect(renamed.pages.pg_ruiz?.route).toBe('/blog/author/ana-ruiz/');
    expect((renamed.site.redirects ?? []).some((r) => r.from === '/blog/author/ana/')).toBe(false);
  });

  it('keep the addresses of each export when the collection moves back or turns author pages on as it moves', () => {
    const move = (route: string) => ({ type: 'collection.update', collectionId: 'posts', route }) as EditOperation;
    const archive = (on: boolean) =>
      ({ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: on } }) as EditOperation;
    // Exported at both prefixes, moved back with the archive off, then on again: the second export's addresses lead home.
    const there = exported(run(exported(blog()), move('/journal/')));
    expect(sent(run(there, archive(false), move('/blog/'), archive(true)))).toMatchObject({
      '/journal/author/ana/': '/blog/author/ana/'
    });
    // Author pages turned on in the same change that moves the collection.
    const off = run(exported(blog()), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    const both = run(off, { type: 'collection.update', collectionId: 'posts', route: '/journal/', authorArchives: true } as EditOperation);
    expect(sent(both)).toMatchObject({ '/blog/author/ana/': '/journal/author/ana/' });
    // A temporary old address with a query stays so through a move.
    const tuned = run(exported(blog()), rename('ana-ruiz'), {
      type: 'redirect.update',
      from: '/blog/author/ana/',
      to: '/blog/author/ana-ruiz/?view=list#posts',
      temporary: true
    } as EditOperation);
    expect(run(tuned, move('/journal/')).site.redirects?.find((r) => r.from === '/blog/author/ana/')).toMatchObject({
      to: '/journal/author/ana-ruiz/?view=list#posts',
      temporary: true
    });
  });

  it('never lead on through a rule of the author’s own at the new address, nor loop through a former prefix', () => {
    const move = (route: string) => ({ type: 'collection.update', collectionId: 'posts', route }) as EditOperation;
    const archive = (on: boolean) =>
      ({ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: on } }) as EditOperation;
    const outside = run(exported(blog()), archive(false), {
      type: 'redirect.add',
      from: '/journal/author/ana/',
      to: 'https://elsewhere.example/'
    } as EditOperation);
    expect(sent(run(outside, move('/journal/')))['/blog/author/ana/']).toBeUndefined();
    const away = run(exported(blog()), move('/journal/'), archive(false), {
      type: 'redirect.add',
      from: '/journal/author/ana-ruiz/',
      to: '/blog/author/ana/'
    } as EditOperation);
    expect(validateState(run(away, rename('ana-ruiz'))).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
  });

  it('leave a loop of no author address alone', () => {
    // A category alias and a hand-written rule back to it, hidden by the live category page.
    const s = run(blog(), { type: 'redirect.add', from: '/old-news/', to: '/blog/category/ana/', archiveOf: 'posts' } as EditOperation);
    const looped = {
      ...s,
      site: {
        ...s.site,
        redirects: [...(s.site.redirects ?? []), { from: '/blog/category/ana/', to: '/old-news/', custom: true as const }]
      }
    };
    const renamed = run(looped, rename('ana-ruiz'));
    expect(renamed.site.redirects?.some((r) => r.from === '/old-news/')).toBe(true);
  });

  it('can be made temporary in place', () => {
    const renamed = run(exported(blog()), rename('ana-ruiz'));
    const temporary = run(renamed, {
      type: 'redirect.update',
      from: '/blog/author/ana/',
      to: '/blog/author/ana-ruiz/',
      temporary: true
    } as EditOperation);
    expect(temporary.site.redirects?.find((r) => r.from === '/blog/author/ana/')).toMatchObject({ temporary: true, archiveOf: 'posts' });
  });

  it('are kept for an author renamed while no entry credits them', () => {
    const only = (entryId: string, authors: unknown) =>
      ({ type: 'entry.update', collectionId: 'posts', entryId, authors }) as EditOperation;
    const cleared = run(
      exported(blog()),
      only('en_ana', [{ credit: 'A guest' }]),
      only('en_both', [{ authorId: 'au_sam1' }]),
      rename('ana-ruiz')
    );
    const back = run(cleared, only('en_ana', [{ authorId: 'au_ana1' }]));
    expect(sent(back)).toMatchObject({ '/blog/author/ana/': '/blog/author/ana-ruiz/' });
  });

  it("keep an imported author's fallback at a slug an author passes through", () => {
    const imported = run(exported(blog()), {
      type: 'redirect.add',
      from: '/blog/author/jane/',
      to: '/blog/',
      archiveOf: 'posts'
    } as EditOperation);
    const off = run(imported, rename('jane'), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    expect(sent(off)['/blog/author/jane/']).toBe('/blog/');
  });

  it("are recorded with the author an export delivered each for, and only for an archive's address", () => {
    const record = exported(blog()).published!;
    expect(record.archiveAuthors).toMatchObject({ '/blog/author/ana/': 'au_ana1', '/blog/author/sam/page/2/': 'au_sam1' });
    expect(Object.keys(record.archiveAuthors!).every((k) => k.includes('/author/'))).toBe(true);
    expect(publishedDocProblem(record)).toBeNull();
    expect(publishedDocProblem({ ...record, archiveAuthors: { '/nowhere/': 'au_ana1' } })).toMatch(/not an exported archive address/);
    expect(publishedDocProblem({ pages: {}, entries: {}, archiveAuthors: { '/nowhere/': 'au_ana1' } })).toMatch(/never exported/);
    // Delivered again for another author, the address is theirs.
    const again = exported(run(exported(blog()), rename('ana-ruiz'), rename('ana', 'au_sam1'))).published!;
    expect(again.archiveAuthors!['/blog/author/ana/']).toBe('au_sam1');
  });

  it('are not kept when no export ever delivered them', () => {
    const moved = run(blog(), rename('ana-ruiz'));
    expect(moved.site.redirects ?? []).toEqual([]);
  });

  it('are never taken by a new author given no address, only by one asking for it (#6513)', () => {
    const renamed = run(exported(blog()), rename('ana-ruiz'));
    const added = run(renamed, { type: 'author.create', authorId: 'au_new1', name: 'Ana' } as EditOperation);
    expect(added.authors!.authors.au_new1.slug).toBe('ana-2');
    // Credited and published, the newcomer has an archive of their own, and the old link still reaches its author.
    const credited = run(added, post('en_new', '2026-11-06', [{ authorId: 'au_new1' }]));
    expect(sent(credited)).toMatchObject({ '/blog/author/ana/': '/blog/author/ana-ruiz/' });
    expect(authorPages(credited).find((p) => p.authorId === 'au_new1')?.route).toBe('/blog/author/ana-2/');
    // Reusing it on purpose is still theirs to do.
    const typed = run(renamed, { type: 'author.create', authorId: 'au_new1', name: 'Ana', slug: 'ana' } as EditOperation);
    expect(typed.authors!.authors.au_new1.slug).toBe('ana');
  });

  it('are read however the collection’s address is spelled, later pages too, for a new author’s address (#6513)', () => {
    // One collection at ガ, its old addresses kept with the accent as a character of its own.
    const redirected = redirectedAuthorSlugs({
      collections: { posts: { settings: { route: '/\u30ac/' } } },
      site: {
        redirects: [
          { from: '/\u30ab\u3099/author/ana/', to: '/' },
          { from: '/\u30ab\u3099/author/ana-2/page/2/', to: '/' }
        ]
      }
    } as unknown as ProjectState);
    expect(freeAuthorSlug({}, 'Ana', redirected)).toBe('ana-3');
  });

  it('give way to another author who takes the slug, and follow the newest occupant once it was delivered', () => {
    const renamed = run(exported(blog()), rename('ana-ruiz'));
    const taken = run(renamed, rename('ana', 'au_sam1'));
    // Sam's archive is what the website has at the address now.
    expect(authorPages(taken).find((p) => p.authorId === 'au_sam1')?.route).toBe('/blog/author/ana/');
    expect(sent(taken)['/blog/author/ana/']).toBeUndefined();
    // Delivered there, then renamed: the address follows Sam.
    const left = run(exported(taken), rename('sam-lee', 'au_sam1'));
    expect(sent(left)).toMatchObject({ '/blog/author/ana/': '/blog/author/sam-lee/' });
  });

  it('keep an imported site’s bookmark for the author it was kept for, whoever the address was delivered for since (#5961)', () => {
    const oldUrl = 'https://old.example/blog/author/ana/';
    const renamed = run(exported(blog()), rename('ana-ruiz'));
    renamed.site.redirects = renamed.site.redirects!.map((r) => (r.from === '/blog/author/ana/' ? { ...r, oldUrl } : r));
    const taken = exported(run(renamed, rename('ana', 'au_sam1')));
    const bookmark = (s: ProjectState) => s.site.redirects!.filter((r) => r.oldUrl !== undefined);
    const left = run(taken, rename('sam-lee', 'au_sam1'));
    expect(sent(left)).toMatchObject({ '/blog/author/ana/': '/blog/author/sam-lee/' });
    expect(bookmark(left)).toEqual([{ from: oldUrl, to: '/blog/author/ana-ruiz/', archiveOf: 'posts', oldUrl }]);
    // The same as the collection moves.
    const moved = run(taken, { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/blog/author/ana/': '/journal/author/ana/' });
    expect(bookmark(moved)).toEqual([{ from: oldUrl, to: '/journal/author/ana-ruiz/', archiveOf: 'posts', oldUrl }]);
  });

  it('follow the collection when it moves, its slug and all, and stay with the author when it moves back', () => {
    const moved = run(exported(blog()), { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(moved)).toMatchObject({
      '/blog/author/ana/': '/journal/author/ana/',
      '/blog/author/ana/page/2/': '/journal/author/ana/page/2/',
      '/blog/author/sam/': '/journal/author/sam/'
    });
    // An author renamed after an earlier rename and a move: the alias kept for the first slug follows both.
    const renamed = run(exported(blog()), rename('ana-ruiz'));
    const thenMoved = run(renamed, { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(thenMoved)).toMatchObject({ '/blog/author/ana/': '/journal/author/ana-ruiz/' });
    // Moved away, renamed, moved back: the first slug's address still leads to the author.
    const away = run(exported(blog()), { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    const home = run(away, rename('ana-ruiz'), { type: 'collection.update', collectionId: 'posts', route: '/blog/' } as EditOperation);
    expect(sent(home)).toMatchObject({ '/blog/author/ana/': '/blog/author/ana-ruiz/' });
    // While Sam's address, unchanged, is the archive's again.
    expect((home.site.redirects ?? []).some((r) => r.from === '/blog/author/sam/')).toBe(false);
    // An address another author's archive was delivered at follows that author, not the one who had it before.
    const taken = exported(run(exported(blog()), rename('ana-ruiz'), rename('ana', 'au_sam1')));
    const away2 = run(taken, { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(away2)).toMatchObject({
      '/blog/author/ana/': '/journal/author/ana/',
      '/blog/author/ana-ruiz/': '/journal/author/ana-ruiz/'
    });
  });

  it("let an import keep a WordPress author's old address in the author folder until an archive is there", () => {
    const s = run(blog(), { type: 'redirect.add', from: '/blog/author/jane/', to: '/blog/', archiveOf: 'posts' } as EditOperation);
    expect(sent(s)).toMatchObject({ '/blog/author/jane/': '/blog/' });
    expect(validateState(s).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN')).toEqual([]);
    // Not an author's own: a page address in the folder stays the archive's.
    expect(() => run(blog(), { type: 'redirect.add', from: '/blog/author/ana/', to: '/' } as EditOperation)).toThrow();
    // One leading to an author's archive (a WordPress author whose profile has another slug here, #4339) goes there.
    const toAna = run(blog(), {
      type: 'redirect.add',
      from: '/blog/author/jane/',
      to: '/blog/author/ana/',
      archiveOf: 'posts'
    } as EditOperation);
    expect(sent(toAna)).toMatchObject({ '/blog/author/jane/': '/blog/author/ana/' });
    // Never to a later page of one, nor to an address no author of the directory has.
    expect(() =>
      run(blog(), {
        type: 'redirect.add',
        from: '/blog/author/jane/',
        to: '/blog/author/ana/page/2/',
        archiveOf: 'posts'
      } as EditOperation)
    ).toThrow(/not another of its pages/);
    expect(() =>
      run(blog(), { type: 'redirect.add', from: '/blog/author/jane/', to: '/blog/author/lee/', archiveOf: 'posts' } as EditOperation)
    ).toThrow(/not another of its pages/);
    // Nor one that would come back round once the author pages are off.
    const toSam = run(blog(), {
      type: 'redirect.add',
      from: '/blog/author/ana/',
      to: '/blog/author/sam/',
      archiveOf: 'posts'
    } as EditOperation);
    expect(() =>
      run(toSam, { type: 'redirect.add', from: '/blog/author/sam/', to: '/blog/author/ana/', archiveOf: 'posts' } as EditOperation)
    ).toThrow(/loop/);
    // Nor round a longer loop, whether an old address added or one changed closes it.
    const alias = (from: string, to: string) => ({ type: 'redirect.add', from, to, archiveOf: 'posts' }) as EditOperation;
    const chain = run(blog(), alias('/blog/author/ana/', '/blog/author/sam/'), alias('/blog/author/sam/', '/blog/author/noor/'));
    expect(() => run(chain, alias('/blog/author/noor/', '/blog/author/ana/'))).toThrow(
      /loop of old addresses once the author pages are off/
    );
    const open = run(chain, alias('/blog/author/noor/', '/blog/'));
    expect(() => run(open, { type: 'redirect.update', from: '/blog/author/noor/', to: '/blog/author/ana/' } as EditOperation)).toThrow(
      /loop of old addresses once the author pages are off/
    );
    expect(() =>
      run(open, { type: 'redirect.update', from: '/blog/author/noor/', to: '/blog/author/dee/' } as EditOperation)
    ).not.toThrow();
    // Two old addresses written alike by hand, both leading out, are no loop.
    const twice = blog();
    twice.site.redirects = [
      { from: '/blog/author/sam/', to: '/blog/', archiveOf: 'posts', custom: true },
      { from: '/blog/author/sam/', to: '/blog/', archiveOf: 'posts', custom: true }
    ] as typeof twice.site.redirects;
    expect(() => run(twice, alias('/blog/author/ana/', '/blog/author/sam/'))).not.toThrow();
    // Changed later, one leads to an author's archive as one added does, and to no other page of theirs.
    const moved = run(s, { type: 'redirect.update', from: '/blog/author/jane/', to: '/blog/author/sam/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/blog/author/jane/': '/blog/author/sam/' });
    expect(moved.site.redirects?.find((r) => r.from === '/blog/author/jane/')?.archiveOf).toBe('posts');
    expect(() => run(s, { type: 'redirect.update', from: '/blog/author/jane/', to: '/blog/author/sam/page/2/' } as EditOperation)).toThrow(
      /not another of its pages/
    );
  });
});
