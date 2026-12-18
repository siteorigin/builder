// Fix with AI (#599) and Write or Improve with AI (#3109): a Search & AI readiness finding, a Project health warning, or
// a page's or entry's search title or description, open the AI chat with the request in the message box and the scope it needs: the page it is about, or the
// whole site. Nothing is sent, and a message already being written is never replaced.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import type { ChatEditScope, ChatMode, ProjectSnapshot } from '@shared/api';
import type { SeoFinding } from '@shared/seo';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { runSeoAudit } from '@pipeline/seo-audit';
import { withTypedSeo } from '../../src/renderer/src/lib/seo-preview';
import {
  archiveHandoff,
  diagnosticHandoff,
  findingHandoff,
  guestCanSend,
  previewHandoff,
  seoFieldActionLabel,
  type SeoHandoff
} from '@shared/seoHandoff';
import { validateState } from '@pipeline/validate';
import { getTheme } from '@catalogue/index';
import { refLabel } from '@shared/model';
import { paletteContrastDiagnostics } from '@pipeline/accessibility';

const newConversation = vi.fn();
const send = vi.fn();
const saved: unknown[] = [];
vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async (s: unknown) => void saved.push(s) }, ai: { newConversation, send }, platform: 'darwin' }
});

const base = createStarterState('business', 'Studio', false);
const home = base.site.homePageId;
const about = base.site.pageOrder.find((id) => base.pages[id].title === 'About')!;
const contact = base.site.pageOrder.find((id) => base.pages[id].title === 'Contact')!;

const finding = (code: string, destination: SeoFinding['destination'], extra: Partial<SeoFinding> = {}): SeoFinding => ({
  code,
  severity: 'warning',
  message: code,
  pillar: 'content',
  explanation: '',
  aiFixable: true,
  destination,
  ...extra
});
const pageSeo = (pageId: string, field: 'title' | 'description' | 'noindex' | 'socialImage') => ({
  kind: 'pageSeo' as const,
  pageId,
  field
});

describe('the request for a finding', () => {
  it('asks for a page’s missing, repeated or badly sized search title and meta description, on that page alone', () => {
    const page = (text: string, pageId = about): SeoHandoff => ({ mode: 'edit', scope: 'page', pageId, text });
    expect(findingHandoff(base, finding('SEO_DESCRIPTION_MISSING', pageSeo(about, 'description')))).toEqual(
      page('Write a meta description for the “About” page')
    );
    expect(findingHandoff(base, finding('SEO_TITLE_MISSING', pageSeo(about, 'title')))).toEqual(
      page('Write a search title for the “About” page')
    );
    expect(findingHandoff(base, finding('SEO_TITLE_DUPLICATE', pageSeo(contact, 'title')))).toEqual(
      page('Give the “Contact” page a search title of its own that no other page shares', contact)
    );
    expect(findingHandoff(base, finding('SEO_TITLE_LENGTH', pageSeo(about, 'title'), { severity: 'info' }))).toEqual(
      page('Rewrite the search title of the “About” page in 15 to 60 characters')
    );
    expect(findingHandoff(base, finding('SEO_DESCRIPTION_LENGTH', pageSeo(about, 'description'), { severity: 'info' }))).toEqual(
      page('Rewrite the meta description of the “About” page in 50 to 160 characters')
    );
    expect(findingHandoff(base, finding('SEO_HOME_NOINDEX', pageSeo(home, 'noindex'), { pillar: 'technical' }))).toEqual(
      page('Let search engines list the “Home” page again', home)
    );
    expect(findingHandoff(base, finding('SEO_DESCRIPTION_DUPLICATE', pageSeo(about, 'description')))).toEqual(
      page('Give the “About” page a meta description of its own that no other page shares')
    );
    // A page showing the site's description is given one of its own (#4212).
    expect(findingHandoff(base, finding('SEO_DESCRIPTION_INHERITED', pageSeo(about, 'description')))).toEqual(
      page('Give the “About” page a meta description of its own that no other page shares')
    );
    // A listing setting this knows no request for gets none.
    expect(findingHandoff(base, finding('SEO_SOMETHING_ELSE', pageSeo(home, 'noindex')))).toBeNull();
  });

  it('names a page by its address too when another page has the same title', () => {
    const twin = applyOperations(base, [{ type: 'page.create', title: 'About', route: '/team/about/', layoutId: 'intro' }]);
    const id = twin.results[0].pageId as string;
    expect(findingHandoff(twin.state, finding('SEO_DESCRIPTION_MISSING', pageSeo(id, 'description')))?.text).toBe(
      'Write a meta description for the “About” (/team/about/) page'
    );
  });

  it('asks for robots.txt as a change to the whole site', () => {
    const site = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'site', text, hostOnly: true });
    expect(findingHandoff(base, finding('SEO_SEARCH_CRAWLERS_BLOCKED', { kind: 'site', field: 'crawlerPolicy' }))).toEqual(
      site('Let search engines crawl the whole website again in robots.txt, keeping the other crawler rules')
    );
    // Whether AI training crawlers are let in is the author's own choice, which the request leaves alone.
    expect(findingHandoff(base, finding('SEO_AI_SEARCH_CRAWLERS_BLOCKED', { kind: 'site', field: 'crawlerPolicy' }))).toEqual(
      site('Let AI search engines crawl the whole website again in robots.txt, keeping the other crawler rules')
    );
  });

  it('rewords a link with generic words on its page, or across the site when it is in the shared header', () => {
    const pageNode = base.pages[about].rootIds[0];
    const headerNode = base.site.shell.header.rootIds[0];
    const onPage = finding(
      'SEO_LINK_TEXT_GENERIC',
      { kind: 'element', owner: { kind: 'page', id: about }, nodeId: pageNode },
      { message: 'A link says only “Read more”.', severity: 'info' }
    );
    expect(findingHandoff(base, onPage)).toEqual({
      mode: 'edit',
      scope: 'page',
      pageId: about,
      text: 'Reword the “Read more” link on the “About” page so its words say where it leads'
    });
    const inHeader = finding(
      'SEO_LINK_TEXT_GENERIC',
      { kind: 'element', owner: { kind: 'shell', id: 'header' }, nodeId: headerNode },
      { message: 'A link says only “Click here!” in the shared header.', severity: 'info' }
    );
    expect(findingHandoff(base, inHeader)).toEqual({
      mode: 'edit',
      scope: 'site',
      text: 'Reword the “Click here!” link in the site header so its words say where it leads'
    });
    const footerNode = base.site.shell.footer.rootIds[0];
    const inFooter = {
      ...inHeader,
      message: 'A link says only “More” in the shared footer.',
      destination: { kind: 'element' as const, owner: { kind: 'shell' as const, id: 'footer' }, nodeId: footerNode }
    };
    expect(findingHandoff(base, inFooter)).toEqual({
      mode: 'edit',
      scope: 'site',
      text: 'Reword the “More” link in the site footer so its words say where it leads'
    });
    // The element gone since, or a layout's link (its layout is opened to be changed), gets none.
    expect(
      findingHandoff(base, { ...onPage, destination: { kind: 'element', owner: { kind: 'page', id: about }, nodeId: 'n_gone' } })
    ).toBeNull();
    expect(
      findingHandoff(base, { ...inFooter, destination: { kind: 'element', owner: { kind: 'shell', id: 'footer' }, nodeId: 'n_gone' } })
    ).toBeNull();
    expect(
      findingHandoff(base, { ...onPage, destination: { kind: 'element', owner: { kind: 'template', id: 'posts' }, nodeId: pageNode } })
    ).toBeNull();
  });

  it('offers none for what the AI can’t fix, what it can’t reach, or what has gone', () => {
    expect(findingHandoff(base, finding('SEO_BASE_URL_MISSING', { kind: 'site', field: 'baseUrl' }, { aiFixable: false }))).toBeNull();
    expect(findingHandoff(base, finding('SEO_DESCRIPTION_MISSING', pageSeo(about, 'description'), { aiFixable: false }))).toBeNull();
    // An entry that has gone gets none.
    expect(
      findingHandoff(base, finding('SEO_DESCRIPTION_MISSING', { kind: 'entry', collectionId: 'posts', entryId: 'en_1', field: 'excerpt' }))
    ).toBeNull();
    expect(findingHandoff(base, finding('SEO_DESCRIPTION_MISSING', pageSeo('pg_gone', 'description')))).toBeNull();
    expect(findingHandoff(base, finding('SEO_SOCIAL_IMAGE_MISSING', pageSeo(about, 'socialImage')))).toBeNull();
    expect(findingHandoff(base, finding('SEO_SOMETHING_NEW', { kind: 'site', field: 'favicon' }))).toBeNull();
    expect(findingHandoff(base, finding('SEO_SOMETHING_NEW', undefined))).toBeNull();
  });

  it('offers none, rather than taking the dialog down, for a project document with something unexpected in it', () => {
    const damaged = structuredClone(base);
    (damaged.pages[contact] as { title?: unknown }).title = undefined;
    expect(() => findingHandoff(damaged, finding('SEO_DESCRIPTION_MISSING', pageSeo(about, 'description')))).not.toThrow();
    expect(findingHandoff(damaged, finding('SEO_DESCRIPTION_MISSING', pageSeo(about, 'description')))).toBeNull();
    expect(previewHandoff(damaged, { kind: 'page', pageId: about }, 'title')).toBeNull();
  });

  it('turns the audit’s own findings into requests, a post’s about that post alone', () => {
    const s = structuredClone(base);
    s.site.description = '';
    s.pages[about].seo = { ...s.pages[about].seo, description: '' };
    const missing = runSeoAudit(s).find((f) => f.code === 'SEO_DESCRIPTION_MISSING' && f.owner?.id === about)!;
    expect(missing).toMatchObject({ aiFixable: true, destination: pageSeo(about, 'description') });
    expect(findingHandoff(s, missing)).toEqual({
      mode: 'edit',
      scope: 'page',
      pageId: about,
      text: 'Write a meta description for the “About” page'
    });
    const posted = applyOperations(s, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_spring',
        title: 'Spring',
        publishedAt: '2027-03-02',
        draft: false,
        excerpt: 'Short.',
        body: [{ type: 'p', spans: [{ text: 'Classes open.' }] }]
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', seoTitle: 'Spring' }
    ]);
    const entryFindings = runSeoAudit(posted.state).filter((f) => f.owner?.kind === 'entry');
    // Its own search title too short, and its excerpt standing in for a description too short: each asked for as the
    // entry's own search setting.
    const post = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'entry', collectionId: 'posts', entryId: 'en_spring', text });
    const asked = Object.fromEntries(entryFindings.map((f) => [f.code, findingHandoff(posted.state, f)]));
    expect(asked.SEO_TITLE_LENGTH).toEqual(
      post('Write a search title of 15 to 60 characters for the post “Spring”, in its Search & sharing settings')
    );
    expect(asked.SEO_DESCRIPTION_LENGTH).toEqual(
      post('Write a meta description of 50 to 160 characters for the post “Spring”, in its Search & sharing settings')
    );
    // A Japanese title too long for a results line is asked for in its own characters, as the audit judges it (#2214).
    const japanese = applyOperations(s, [{ type: 'page.update', pageId: about, seoTitle: '陶'.repeat(52) }]).state;
    const long = runSeoAudit(japanese).find((f) => f.code === 'SEO_TITLE_LENGTH' && f.owner?.id === about)!;
    expect(findingHandoff(japanese, long)).toEqual({
      mode: 'edit',
      scope: 'page',
      pageId: about,
      text: 'Rewrite the search title of the “About” page in 8 to 30 characters'
    });
  });

  it('asks for a post’s skipped heading and generic link in its own text, and none for a synced post’s', () => {
    const posted = applyOperations(base, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_spring',
        title: 'Spring',
        publishedAt: '2027-03-02',
        draft: false,
        body: [
          { type: 'h2', spans: [{ text: 'Classes' }] },
          { type: 'h4', spans: [{ text: 'Fees' }] },
          { type: 'p', spans: [{ text: 'read more', link: { type: 'url', target: 'https://example.org/' } }] }
        ]
      }
    ]).state;
    const post = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'entry', collectionId: 'posts', entryId: 'en_spring', text });
    const found = runSeoAudit(posted).filter((f) => f.code === 'SEO_ENTRY_HEADING_SKIP' || f.code === 'SEO_LINK_TEXT_GENERIC');
    const asked = Object.fromEntries(found.map((f) => [f.code, findingHandoff(posted, f)]));
    expect(asked.SEO_ENTRY_HEADING_SKIP).toEqual(
      post('Make the heading “Fees” in the text of the post “Spring” a Heading 3, so its headings skip no level')
    );
    expect(asked.SEO_LINK_TEXT_GENERIC).toEqual(post('Reword the “read more” link in the post “Spring” so its words say where it leads'));
    const synced = structuredClone(posted);
    (synced.collections.posts.settings as { sourceId?: string }).sourceId = 'src_1';
    for (const f of found) expect(findingHandoff(synced, f)).toBeNull();
    expect(previewHandoff(synced, { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' }, 'description')).toBeNull();
    const theirs = runSeoAudit(synced).filter((x) => x.owner?.kind === 'entry');
    expect(theirs.map((f) => f.code)).toEqual(expect.arrayContaining(['SEO_ENTRY_HEADING_SKIP', 'SEO_LINK_TEXT_GENERIC']));
    for (const f of theirs) expect(f.aiFixable, f.code).toBe(false);
    // The entry's own title is never read as the warning about its heading.
    const skip = found.find((f) => f.code === 'SEO_ENTRY_HEADING_SKIP')!;
    const titled = {
      ...skip,
      message: `Blog: “the heading is a Heading 4 after a Heading 1”: the heading “Fees” is a Heading 4 after a Heading 2, skipping a level.`
    };
    expect(findingHandoff(posted, titled)?.text).toContain('a Heading 3,');
  });

  it('asks for a link to a collection nothing leads to, and a description of its index', () => {
    const s = applyOperations(base, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring', publishedAt: '2027-03-02', draft: false }
    ]).state;
    const unlinked = runSeoAudit(s).find((f) => f.code === 'SEO_ARCHIVE_UNLINKED')!;
    const name = s.collections.posts.settings.name;
    expect(findingHandoff(s, unlinked)).toEqual({
      mode: 'edit',
      scope: 'site',
      text: `Add a link to the “${name}” index in the site’s menu or on a page, so visitors and search engines can find it`
    });
    expect(archiveHandoff(s, 'posts', undefined)).toEqual({
      mode: 'edit',
      scope: 'site',
      hostOnly: true,
      text: `Write a meta description of 50 to 160 characters for the “${name}” index`
    });
    // The index showing the site's description, as the starter's Home does, asks for one of its own (#4212); a post
    // showing it is given its own search description.
    const inherited = runSeoAudit(s).filter((f) => f.code === 'SEO_DESCRIPTION_INHERITED');
    expect(inherited.map((f) => f.owner)).toEqual([
      { kind: 'entry', id: 'en_spring' },
      { kind: 'collection', id: 'posts' }
    ]);
    expect(findingHandoff(s, inherited[1])).toEqual(archiveHandoff(s, 'posts', undefined));
    expect(findingHandoff(s, inherited[0])).toEqual({
      mode: 'edit',
      scope: 'entry',
      collectionId: 'posts',
      entryId: 'en_spring',
      text: 'Give the post “Spring” a meta description of its own that no other page shares'
    });
    // An index whose written words repeat another's asks the same.
    const spring = 'Spring classes, firings and new work for sale at the studio.';
    const twins = applyOperations(s, [
      { type: 'collection.update', collectionId: 'posts', description: spring },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: spring }
    ]).state;
    const repeated = runSeoAudit(twins).filter((f) => f.code === 'SEO_DESCRIPTION_DUPLICATE');
    expect(repeated.map((f) => f.owner)).toEqual([
      { kind: 'entry', id: 'en_spring' },
      { kind: 'collection', id: 'posts' }
    ]);
    expect(findingHandoff(twins, repeated[1])).toEqual(archiveHandoff(twins, 'posts', undefined));
    // A synced collection's index is written at its source.
    const synced = structuredClone(s);
    (synced.collections.posts.settings as { sourceId?: string }).sourceId = 'src_posts';
    expect(runSeoAudit(synced).find((f) => f.code === 'SEO_DESCRIPTION_INHERITED' && f.owner?.kind === 'collection')?.aiFixable).toBe(
      false
    );
    expect(findingHandoff(synced, { ...inherited[1], aiFixable: true })).toBeNull();
    // A published category has one of its own to write.
    const filed = applyOperations(s, [
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['news'] } }
    ]).state;
    expect(archiveHandoff(filed, 'posts', { taxonomy: 'categories', id: 'news' })?.text).toBe(
      `Write a meta description of 50 to 160 characters for the “News” category of “${name}”`
    );
    // An archive with a post's title asks for one of its own, a tag's too; the post is led to its search title, so the
    // name its page shows stays (#5949).
    const alike = applyOperations(s, [
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Spring', termId: 'spring' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { tags: ['spring'] } },
      {
        type: 'collection.update',
        collectionId: 'posts',
        termSearch: { taxonomyId: 'tags', termId: 'spring', seoTitle: `Spring · ${s.site.name}` }
      }
    ]).state;
    const same = runSeoAudit(alike).filter((f) => f.code === 'SEO_TITLE_DUPLICATE');
    expect(same.map((f) => [f.owner, f.term])).toEqual([
      [{ kind: 'entry', id: 'en_spring' }, undefined],
      [
        { kind: 'collection', id: 'posts' },
        { taxonomy: 'tags', id: 'spring' }
      ]
    ]);
    expect(same[0].destination).toEqual({ kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'seoTitle' });
    expect(findingHandoff(alike, same[0])?.text).toBe('Give the post “Spring” a search title of its own that no other page shares');
    expect(findingHandoff(alike, same[1])).toEqual({
      mode: 'edit',
      scope: 'site',
      hostOnly: true,
      text: `Give the archive page of the “Spring” tag of “${name}” at /blog/tag/spring/ a search title of its own that no other page shares, keeping its name and address`
    });
    expect(same[1].explanation).toContain('choose the archive at /blog/tag/spring/ in its list');
    // Content mode withholds the archive tool, so neither finding nor view offers what it would write.
    const content = { ...alike, manifest: { ...alike.manifest, editingMode: 'content' as const } };
    expect(findingHandoff(content, same[1])).toBeNull();
    expect(archiveHandoff(content, 'posts', undefined)).toBeNull();
    // Two archives that read alike are each asked for by their own address, an index by its own.
    expect(archiveHandoff(alike, 'posts', undefined, 'title')?.text).toContain(`the archive page of “${name}” at /blog/ a search title`);
    const grouping = (id: string) => ({ [id]: { label: 'Topics', terms: { glaze: { label: 'Glaze' } } } });
    const twinned = applyOperations(s, [
      { type: 'collection.update', collectionId: 'posts', taxonomies: { ...grouping('topics'), ...grouping('subjects') } }
    ]).state;
    const asked = ['topics', 'subjects'].map((taxonomy) => archiveHandoff(twinned, 'posts', { taxonomy, id: 'glaze' }, 'title')?.text);
    expect(asked[0]).toContain(' at /blog/topics/glaze/ ');
    expect(asked[1]).toContain(' at /blog/subjects/glaze/ ');
    // A tag's description isn't offered, and a collection or category that has gone gets none.
    expect(archiveHandoff(s, 'posts', { taxonomy: 'tags', id: 'x' })).toBeNull();
    expect(archiveHandoff(s, 'posts', { taxonomy: 'categories', id: 'gone' })).toBeNull();
    expect(archiveHandoff(s, 'gone', undefined)).toBeNull();
  });
});

describe('the request for a search title or description (#3109)', () => {
  const post = (extra: Record<string, unknown> = {}) =>
    applyOperations(base, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_spring',
        title: 'Spring classes',
        publishedAt: '2027-03-02',
        excerpt: 'Wheel classes.',
        ...extra
      }
    ]).state;
  const spring = { kind: 'entry' as const, collectionId: 'posts', entryId: 'en_spring' };
  const onPage = (text: string, pageId = about): SeoHandoff => ({ mode: 'edit', scope: 'page', pageId, text });
  const onPost = (text: string): SeoHandoff => ({ mode: 'edit', scope: 'entry', collectionId: 'posts', entryId: 'en_spring', text });
  // The starter's pages come with descriptions of their own: these have none, so each field shows its default.
  const blank = applyOperations(
    base,
    [about, contact].map((pageId) => ({ type: 'page.update' as const, pageId, seoTitle: '', description: '' }))
  ).state;

  it('is called Write with AI while the field shows its default, and Improve with AI once it holds the author’s text', () => {
    expect(seoFieldActionLabel(undefined)).toBe('Write with AI');
    expect(seoFieldActionLabel('')).toBe('Write with AI');
    expect(seoFieldActionLabel('   ')).toBe('Write with AI');
    expect(seoFieldActionLabel('Pottery classes in Leeds')).toBe('Improve with AI');
  });

  it('asks to write a page’s own search title, or its own description, while each shows the default, on that page alone', () => {
    expect(previewHandoff(blank, { kind: 'page', pageId: about }, 'title')).toEqual(
      onPage(
        'Read the “About” page and write a search title of its own for search results, link previews and AI answers, in its Search & sharing settings. Change only its search title.'
      )
    );
    expect(previewHandoff(blank, { kind: 'page', pageId: about }, 'description')).toEqual(
      onPage(
        'Read the “About” page and write a meta description of its own for search results, link previews and AI answers, in its Search & sharing settings. Change only its meta description.'
      )
    );
    expect(previewHandoff(blank, { kind: 'page', pageId: contact }, 'title')?.text).toMatch(
      /^Read the “Contact” page and write a search title/
    );
    expect(previewHandoff(blank, { kind: 'page', pageId: 'pg_gone' }, 'title')).toBeNull();
  });

  it('asks to improve a page’s field once it holds the author’s text, saved or typed, quoting what is not saved, and leaves the other field to its own', () => {
    const titled = applyOperations(blank, [{ type: 'page.update', pageId: about, seoTitle: 'About our studio' }]).state;
    const subject = { kind: 'page' as const, pageId: about };
    // Saved: improve it. The description beside it still shows its default, so its own request is to write one.
    expect(previewHandoff(titled, subject, 'title')).toEqual(
      onPage(
        'Read the “About” page and improve its search title for search results, link previews and AI answers, in its Search & sharing settings. Change only its search title.'
      )
    );
    expect(previewHandoff(titled, subject, 'description')?.text).toMatch(/^Read the “About” page and write a meta description of its own/);
    // Typed and not saved: improve it, quoting it, and only in its own field's request.
    const typed = withTypedSeo(blank, subject, { description: 'Wheel and glaze classes for beginners.' });
    expect(previewHandoff(blank, subject, 'description', typed)).toEqual(
      onPage(
        'Read the “About” page and improve its meta description for search results, link previews and AI answers, in its Search & sharing settings. Change only its meta description.\nMeta description typed but not saved: Wheel and glaze classes for beginners.'
      )
    );
    expect(previewHandoff(blank, subject, 'title', typed)?.text).not.toContain('typed but not saved');
    // Cleared in the field and not saved: it shows the default again, so the request is to write one.
    const cleared = withTypedSeo(titled, subject, { title: '' });
    expect(previewHandoff(titled, subject, 'title', cleared)?.text).toMatch(/^Read the “About” page and write a search title of its own/);
  });

  it('quotes a typed description that differs from the saved one only past the length it is quoted to', () => {
    const subject = { kind: 'page' as const, pageId: about };
    const long = applyOperations(blank, [{ type: 'page.update', pageId: about, description: `${'a'.repeat(305)}x` }]).state;
    const h = previewHandoff(long, subject, 'description', withTypedSeo(long, subject, { description: `${'a'.repeat(305)}y` }))!;
    expect(h.text.split('\n')[1]).toMatch(/^Meta description typed but not saved: a{299}…$/);
    // The same text, typed again, is not a change.
    expect(
      previewHandoff(long, subject, 'description', withTypedSeo(long, subject, { description: `${'a'.repeat(305)}x` }))!.text
    ).not.toContain('typed but not saved');
  });

  it('asks for an edit of one of a post’s search fields, write or improve by what it shows, quoting only what is typed there and not saved', () => {
    const s = post();
    expect(previewHandoff(s, spring, 'title')).toEqual(
      onPost(
        'Read the post “Spring classes” and write a search title of its own for search results, link previews and AI answers, in its Search & sharing settings. Change only its search title.'
      )
    );
    expect(previewHandoff(s, spring, 'description')).toEqual(
      onPost(
        'Read the post “Spring classes” and write a meta description of its own for search results, link previews and AI answers, in its Search & sharing settings. Change only its meta description.'
      )
    );
    const typed = withTypedSeo(s, spring, { description: 'Autumn dates' });
    expect(previewHandoff(s, spring, 'description', typed)).toEqual(
      onPost(
        'Read the post “Spring classes” and improve its meta description for search results, link previews and AI answers, in its Search & sharing settings. Change only its meta description.\nMeta description typed but not saved: Autumn dates'
      )
    );
    expect(previewHandoff(s, spring, 'title', typed)?.text).not.toContain('Autumn dates');
    const saved = applyOperations(s, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', seoTitle: 'Spring wheel classes' }
    ]).state;
    expect(previewHandoff(saved, spring, 'title')).toEqual(
      onPost(
        'Read the post “Spring classes” and improve its search title for search results, link previews and AI answers, in its Search & sharing settings. Change only its search title.'
      )
    );
    expect(previewHandoff(s, { ...spring, entryId: 'en_gone' }, 'title')).toBeNull();
  });

  it('asks a live session’s guest a question about one of a post’s fields, with what it holds as typed', () => {
    const r = post({ draft: false, excerpt: 'Wheel  classes\nfor beginners.', body: [{ type: 'p', spans: [{ text: 'x'.repeat(700) }] }] });
    // Nothing of its own in the field: a suggestion to paste in.
    const write = previewHandoff(r, spring, 'title', r, true)!;
    expect(write.mode).toBe('ask');
    const lines = write.text.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      'Suggest a search title (15 to 60 characters) for my post “Spring classes”, for me to paste into its Search & sharing settings.',
      'Post title: Spring classes',
      'Excerpt: Wheel classes for beginners.'
    ]);
    // The opening is clipped, and a field with nothing in it is left out.
    expect(lines[3]).toMatch(/^Opening: x{599}…$/);
    expect(lines).toHaveLength(4);
    // A description typed a moment ago, and not saved yet, is the one asked about, and the title is not.
    const typed = withTypedSeo(r, spring, { description: 'Autumn dates' });
    const improve = previewHandoff(typed, spring, 'description', typed, true)!.text.split('\n');
    expect(improve.slice(0, 3)).toEqual([
      'Suggest a better meta description (50 to 160 characters) for my post “Spring classes” than the one it has now, for me to paste into its Search & sharing settings.',
      'Post title: Spring classes',
      'Meta description now: Autumn dates'
    ]);
    expect(previewHandoff(typed, spring, 'title', typed, true)!.text).not.toContain('Autumn dates');
    expect(previewHandoff(r, { ...spring, entryId: 'en_gone' }, 'title', r, true)).toBeNull();
    // Saved since the fields last drew (its excerpt), with what they show typed laid over it: the latest save for the
    // rest, the typed text for the field.
    const newer = applyOperations(r, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: 'Evening wheel classes.' }
    ]).state;
    const mixed = previewHandoff(newer, spring, 'description', typed, true)!.text.split('\n');
    expect(mixed).toContain('Excerpt: Evening wheel classes.');
    expect(mixed).toContain('Meta description now: Autumn dates');
  });

  it('quotes the post’s own search title, clips by characters as a reader counts them, and survives damaged text', () => {
    const r = applyOperations(base, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_glaze',
        title: 'Glazes',
        publishedAt: '2027-03-02',
        draft: false,
        excerpt: `${'a'.repeat(298)}😀 and more`,
        body: [{ type: 'p', spans: [{ text: 'Kiln days.' }] }]
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_glaze', seoTitle: 'Glaze classes' }
    ]);
    const subject = { kind: 'entry' as const, collectionId: 'posts', entryId: 'en_glaze' };
    const lines = previewHandoff(r.state, subject, 'title', r.state, true)!.text.split('\n');
    expect(lines[0]).toMatch(/^Suggest a better search title /);
    expect(lines).toContain('Search title now: Glaze classes');
    // Cut after the emoji, never through it.
    expect(lines).toContain(`Excerpt: ${'a'.repeat(298)}😀…`);
    const damaged = structuredClone(r.state);
    (damaged.collections.posts.entries.en_glaze as { body: unknown }).body = [{ type: 'p', spans: 'not spans' }];
    const h = previewHandoff(damaged, subject, 'title', damaged, true)!;
    expect(h.mode).toBe('ask');
    expect(h.text).not.toContain('Opening:');
  });
});

interface EditorState {
  snapshot: ProjectSnapshot | null;
  pageId: string | null;
  selection: ElementRef | null;
  rightTab: string;
  dockOpen: boolean;
  aiOpen: boolean;
  modal: unknown;
  mode: 'edit' | 'preview';
  definitionMode: { definitionId: string; returnPageId: string } | null;
  templateMode: { collectionId: string } | null;
  chatMode: ChatMode;
  chatContextEnabled: { page: boolean; scope: ChatEditScope };
  chatFocus: { workspaceKey: string; pageId: string; at: number } | null;
  conversation: { id: string } | null;
  chatDrafts: Record<string, string>;
  chatImages: Record<string, string[]>;
  activeRunId: string | null;
  runStatus: string | null;
  toasts: Array<{ text: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let actions: { openSeoChat: (h: SeoHandoff) => Promise<boolean> };
let store: { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };

const headerRef: ElementRef = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: base.site.shell.header.rootIds[0] };
const toAbout: SeoHandoff = { mode: 'edit', scope: 'page', pageId: about, text: 'Write a meta description for the “About” page' };
const toSite: SeoHandoff = { mode: 'edit', scope: 'site', text: 'Turn on llms.txt so AI agents get an index of the site’s pages' };

describe('opening the chat with the request', () => {
  beforeEach(async () => {
    saved.length = 0;
    newConversation.mockReset();
    send.mockReset();
    vi.resetModules();
    actions = await load('../../src/renderer/src/lib/actions');
    store = await load('../../src/renderer/src/store');
    store.setState({
      snapshot: { state: base, revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot,
      pageId: home,
      selection: headerRef,
      rightTab: 'inspect',
      dockOpen: false,
      aiOpen: false,
      modal: { kind: 'health', section: 'seo' },
      mode: 'edit',
      chatMode: 'ask',
      chatContextEnabled: { page: false, scope: 'selection' },
      conversation: { id: 'c_1' },
      chatDrafts: {},
      chatImages: {}
    });
  });

  it('opens the page a finding is about, with the request in the box and the page as its scope, and sends nothing', async () => {
    // From a visitor's view too: the request is an edit, made in Edit.
    store.setState({ mode: 'preview' });
    expect(await actions.openSeoChat(toAbout)).toBe(true);
    const s = store.getState();
    expect(s.mode).toBe('edit');
    expect([s.pageId, s.selection, s.modal]).toEqual([about, null, null]);
    expect([s.aiOpen, s.rightTab, s.chatMode]).toEqual([true, 'inspect', 'edit']);
    expect(s.chatContextEnabled).toEqual({ page: true, scope: 'page' });
    expect(s.chatDrafts).toEqual({ c_1: toAbout.text });
    expect(s.chatFocus).toEqual({ workspaceKey: 'opening#1', pageId: about, at: expect.any(Number) });
    expect(send).not.toHaveBeenCalled();
    expect(newConversation).not.toHaveBeenCalled();
    expect(saved).toContainEqual({ chatMode: 'edit' });
  });

  it('asks for a change to the whole site from the page on screen, leaving what is selected there', async () => {
    expect(await actions.openSeoChat(toSite)).toBe(true);
    const s = store.getState();
    expect([s.pageId, s.selection, s.modal, s.chatMode, s.aiOpen, s.rightTab]).toEqual([home, headerRef, null, 'edit', true, 'inspect']);
    expect(s.chatContextEnabled).toEqual({ page: true, scope: 'site' });
    expect(s.chatDrafts).toEqual({ c_1: toSite.text });
  });

  it('leaves a component edited everywhere for its page, so the request is not about the component', async () => {
    store.setState({ definitionMode: { definitionId: Object.keys(base.components)[0], returnPageId: contact } });
    expect(await actions.openSeoChat(toSite)).toBe(true);
    const s = store.getState();
    expect([s.definitionMode, s.pageId]).toEqual([null, contact]);
    expect(s.chatContextEnabled.scope).toBe('site');
    // A collection's layout too.
    store.setState({ templateMode: { collectionId: 'posts' }, chatDrafts: {} });
    expect(await actions.openSeoChat(toSite)).toBe(true);
    expect(store.getState().templateMode).toBeNull();
  });

  it('asks a question without moving anything or changing the scope', async () => {
    const ask: SeoHandoff = { mode: 'ask', text: 'Suggest a search title' };
    store.setState({ chatMode: 'edit' });
    expect(await actions.openSeoChat(ask)).toBe(true);
    const s = store.getState();
    expect([s.pageId, s.selection, s.chatMode]).toEqual([home, headerRef, 'ask']);
    expect(s.chatContextEnabled).toEqual({ page: false, scope: 'selection' });
    expect(s.chatDrafts).toEqual({ c_1: ask.text });
  });

  it('opens a new conversation rather than replace a message being written, which stays with its own', async () => {
    for (const unsent of [{ chatDrafts: { c_1: 'My own words' } }, { chatImages: { c_1: ['a_photo'] } }]) {
      newConversation.mockReset().mockResolvedValue({ id: 'c_2', messages: [] });
      store.setState({ conversation: { id: 'c_1' }, chatDrafts: {}, chatImages: {}, ...unsent });
      expect(await actions.openSeoChat(toAbout)).toBe(true);
      const s = store.getState();
      expect(newConversation).toHaveBeenCalledTimes(1);
      expect(s.conversation).toEqual({ id: 'c_2', messages: [] });
      expect(s.chatDrafts).toEqual({ ...(unsent.chatDrafts ?? {}), c_2: toAbout.text });
      expect(s.chatImages).toEqual(unsent.chatImages ?? {});
      expect(s.chatContextEnabled).toEqual({ page: true, scope: 'page' });
    }
    // Spaces alone are no message: the request takes their place in the same conversation.
    newConversation.mockReset();
    store.setState({ conversation: { id: 'c_2' }, chatDrafts: { c_2: '   ' }, chatImages: {} });
    expect(await actions.openSeoChat(toAbout)).toBe(true);
    expect(newConversation).not.toHaveBeenCalled();
    expect(store.getState().chatDrafts).toEqual({ c_2: toAbout.text });
  });

  it('does nothing when the project changed, or the page went, while the new conversation opened', async () => {
    store.setState({ chatDrafts: { c_1: 'Mine' } });
    let open!: (c: { id: string; messages: never[] }) => void;
    newConversation.mockReturnValue(new Promise((r) => (open = r)));
    const pending = actions.openSeoChat(toAbout);
    // A second click meanwhile opens no second conversation.
    expect(await actions.openSeoChat(toAbout)).toBe(false);
    store.setState({ snapshot: { state: base, revision: 1, workspaceKey: 'opening#2' } as unknown as ProjectSnapshot });
    open({ id: 'c_2', messages: [] });
    expect(await pending).toBe(false);
    expect(newConversation).toHaveBeenCalledTimes(1);
    expect(store.getState().conversation).toEqual({ id: 'c_1' });
    expect(store.getState().modal).toEqual({ kind: 'health', section: 'seo' });

    const gone: ProjectState = structuredClone(base);
    delete gone.pages[about];
    gone.site.pageOrder = gone.site.pageOrder.filter((id) => id !== about);
    newConversation.mockResolvedValue({ id: 'c_3', messages: [] });
    const later = actions.openSeoChat(toAbout);
    store.setState({ snapshot: { state: gone, revision: 2, workspaceKey: 'opening#2' } as unknown as ProjectSnapshot });
    expect(await later).toBe(false);
    expect(newConversation).toHaveBeenCalledTimes(2);
    // The AI writes to the new conversation now, so the chat shows it; the message being written stays with its own.
    expect(store.getState().conversation).toEqual({ id: 'c_3', messages: [] });
    expect(store.getState().pageId).toBe(home);
    expect(store.getState().chatDrafts).toEqual({ c_1: 'Mine' });
    expect(store.getState().toasts.map((t) => t.text)).toContain('That page is no longer on the site.');
    // A dialog the author opened meanwhile stays open, and the chat stays where it is.
    newConversation.mockReset().mockResolvedValue({ id: 'c_4', messages: [] });
    store.setState({
      snapshot: { state: base, revision: 3, workspaceKey: 'opening#2' } as unknown as ProjectSnapshot,
      conversation: { id: 'c_1' },
      modal: null
    });
    const meanwhile = actions.openSeoChat(toAbout);
    store.setState({ modal: { kind: 'settings', tab: 'ai' } });
    expect(await meanwhile).toBe(false);
    expect([store.getState().modal, store.getState().aiOpen, store.getState().conversation]).toEqual([
      { kind: 'settings', tab: 'ai' },
      false,
      { id: 'c_4', messages: [] }
    ]);
    store.setState({
      snapshot: { state: gone, revision: 2, workspaceKey: 'opening#2' } as unknown as ProjectSnapshot,
      modal: { kind: 'health', section: 'seo' }
    });
    // Gone before it is asked for: nothing opens at all.
    newConversation.mockReset();
    expect(await actions.openSeoChat(toAbout)).toBe(false);
    expect(newConversation).not.toHaveBeenCalled();
  });

  it('waits while the AI works on another request, or while the conversation loads', async () => {
    store.setState({ activeRunId: 'run_1', runStatus: 'awaiting-input' });
    expect(await actions.openSeoChat(toAbout)).toBe(false);
    expect(store.getState().toasts.map((t) => t.text)).toEqual([
      'The AI is waiting for your answer in the AI panel. You can try again once you answer and it finishes.'
    ]);
    store.setState({ toasts: [], runStatus: 'running' });
    expect(await actions.openSeoChat(toAbout)).toBe(false);
    store.setState({ activeRunId: null, runStatus: null, conversation: null });
    expect(await actions.openSeoChat(toAbout)).toBe(false);
    const s = store.getState();
    expect([s.pageId, s.aiOpen, s.chatDrafts]).toEqual([home, false, {}]);
    expect(s.toasts.map((t) => t.text)).toEqual([
      'The AI is working. You can try again once it finishes.',
      'The AI conversation is still loading. Try again in a moment.'
    ]);
  });

  it('opens once the last request has ended, whatever run ID the chat still holds', async () => {
    // Whether a request runs is its status's to say alone: a run ID with no status holds nothing.
    store.setState({ activeRunId: 'run_1', runStatus: null });
    expect(await actions.openSeoChat(toAbout)).toBe(true);
    expect(store.getState().chatDrafts).toEqual({ c_1: toAbout.text });
  });
});

// Write or Improve with AI in the SEO view (#701, #3109): about the page or post chosen there, whatever the post writer
// holds out of sight under the view. The writer is saved first only when it holds that same post, never another.
describe('Write or Improve with AI on a picked document', () => {
  type ViewState = EditorState & {
    leftTab: string | null;
    postView: 'write' | 'preview';
    post: { collectionId: string; entryId: string } | null;
    seoSubject: unknown;
  };
  type Entry = { kind: 'entry'; collectionId: string; entryId: string };
  let view: {
    getState: () => ViewState;
    setState: (p: Partial<ViewState>) => void;
  };
  let handoff: {
    postPreviewHandoff: (
      s: Entry,
      field: 'title' | 'description',
      typed: { title?: string; description?: string },
      from: 'writer' | 'view',
      intent?: 'write' | 'improve'
    ) => Promise<SeoHandoff | null>;
    openSeoChat: (h: SeoHandoff) => Promise<boolean>;
  };
  let writer: {
    setOpenWriter: (
      flush: () => Promise<boolean>,
      all?: () => Promise<boolean>,
      post?: { collectionId: string; entryId: string }
    ) => () => void;
  };
  const blog = applyOperations(base, [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring classes',
      publishedAt: '2027-03-02',
      draft: false,
      excerpt: 'Wheel classes.'
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter hours',
      publishedAt: '2026-11-14',
      excerpt: 'Short days.'
    }
  ]).state;
  const spring: Entry = { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' };
  const winter: Entry = { kind: 'entry', collectionId: 'posts', entryId: 'en_winter' };
  const snap = (state: ProjectState, revision = 1, workspaceKey = 'opening#1') =>
    ({ state, revision, workspaceKey }) as unknown as ProjectSnapshot;
  /** The project once the writer's save of an excerpt lands. */
  const withExcerpt = (entryId: string, excerpt: string) =>
    applyOperations(blog, [{ type: 'entry.update', collectionId: 'posts', entryId, excerpt }]).state;

  beforeEach(async () => {
    vi.resetModules();
    const a = await load('../../src/renderer/src/lib/actions');
    handoff = a;
    view = await load('../../src/renderer/src/store');
    writer = await load('../../src/renderer/src/lib/post-draft');
    newConversation.mockReset();
    // The SEO view in front, the post writer out of sight under it.
    view.setState({
      snapshot: snap(blog),
      pageId: home,
      selection: null,
      modal: null,
      mode: 'edit',
      leftTab: 'seo',
      postView: 'write',
      post: null,
      seoSubject: spring,
      conversation: { id: 'c_1' },
      chatDrafts: {},
      chatImages: {},
      runStatus: null,
      rightTab: 'inspect',
      dockOpen: false,
      chatMode: 'ask',
      chatContextEnabled: { page: false, scope: 'selection' }
    });
  });

  /** The request to edit a post's search settings, as the chat gets it. */
  const editOf = (entryId: string, title: string) => ({
    mode: 'edit',
    scope: 'entry',
    collectionId: 'posts',
    entryId,
    text: expect.stringContaining(`Read the post “${title}”`)
  });

  it('asks about a post picked in the view with no post open in the writer, saving nothing', async () => {
    expect(await handoff.postPreviewHandoff(spring, 'description', {}, 'view')).toEqual(editOf('en_spring', 'Spring classes'));
  });

  it('never saves the other post the writer holds, and asks about the picked one', async () => {
    const saves: string[] = [];
    const off = writer.setOpenWriter(
      async () => (saves.push('flush'), true),
      async () => (saves.push('all'), true),
      { collectionId: 'posts', entryId: 'en_winter' }
    );
    view.setState({ post: { collectionId: 'posts', entryId: 'en_winter' } });
    const h = await handoff.postPreviewHandoff(spring, 'description', { description: 'Typed in the view' }, 'view');
    expect(saves).toEqual([]);
    expect(h).toEqual(editOf('en_spring', 'Spring classes'));
    expect(h?.text).toContain('Meta description typed but not saved: Typed in the view');
    expect(h?.text).not.toContain('Winter hours');
    off();
  });

  it('saves the picked post first when the writer holds it out of sight, so the AI reads it as typed', async () => {
    const saves: string[] = [];
    const off = writer.setOpenWriter(
      async () => (saves.push('flush'), true),
      async () => {
        saves.push('all');
        // What the writer held lands in the project a moment later, before the question is worked out.
        await new Promise((r) => setTimeout(r, 0));
        view.setState({
          snapshot: snap(
            applyOperations(blog, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', title: 'Evening classes' }]).state,
            2
          )
        });
        return true;
      },
      { collectionId: 'posts', entryId: 'en_spring' }
    );
    view.setState({ post: { collectionId: 'posts', entryId: 'en_spring' } });
    const h = await handoff.postPreviewHandoff(spring, 'description', {}, 'view');
    expect(saves).toEqual(['all']);
    expect(h).toEqual(editOf('en_spring', 'Evening classes'));
    // A refused save still asks: the writer says what could not be saved, and Send saves it again first.
    view.setState({ snapshot: snap(withExcerpt('en_spring', 'Saved before.'), 3) });
    const refused = writer.setOpenWriter(
      async () => (saves.push('refused text'), false),
      async () => (saves.push('refused'), false),
      { collectionId: 'posts', entryId: 'en_spring' }
    );
    expect(await handoff.postPreviewHandoff(spring, 'description', {}, 'view')).toEqual(editOf('en_spring', 'Spring classes'));
    expect(saves).toEqual(['all', 'refused']);
    refused();
    off();
  });

  it('asks nothing once the author moved on while the post saved, or when the post has gone', async () => {
    let land!: () => void;
    const off = writer.setOpenWriter(
      async () => true,
      () => new Promise<boolean>((r) => (land = () => r(true))),
      { collectionId: 'posts', entryId: 'en_spring' }
    );
    // Another post chosen in the view.
    let asked = handoff.postPreviewHandoff(spring, 'description', {}, 'view');
    await Promise.resolve();
    view.setState({ seoSubject: winter });
    land();
    expect(await asked).toBeNull();
    // The view put away (the Pages panel).
    view.setState({ seoSubject: spring });
    asked = handoff.postPreviewHandoff(spring, 'description', {}, 'view');
    await Promise.resolve();
    view.setState({ leftTab: 'pages' });
    land();
    expect(await asked).toBeNull();
    // A dialog, or another project.
    for (const meanwhile of [{ modal: { kind: 'settings' } }, { snapshot: snap(blog, 1, 'opening#2') }] as Partial<ViewState>[]) {
      view.setState({ leftTab: 'seo', modal: null, snapshot: snap(blog) });
      asked = handoff.postPreviewHandoff(spring, 'description', {}, 'view');
      await Promise.resolve();
      view.setState(meanwhile);
      land();
      expect(await asked).toBeNull();
    }
    // Away and back to the same post before the save lands: another request may have been made meanwhile.
    view.setState({ leftTab: 'seo', modal: null, snapshot: snap(blog), seoSubject: spring });
    asked = handoff.postPreviewHandoff(spring, 'description', {}, 'view');
    await Promise.resolve();
    view.setState({ seoSubject: winter });
    view.setState({ seoSubject: spring });
    land();
    expect(await asked).toBeNull();
    off();
    // Not the view's document: nothing is asked.
    view.setState({ leftTab: 'seo', modal: null, snapshot: snap(blog), seoSubject: winter });
    expect(await handoff.postPreviewHandoff(spring, 'description', {}, 'view')).toBeNull();
    // Gone from the project while chosen and held in the writer: nothing is asked, and nothing saved.
    const gone: Entry = { ...spring, entryId: 'en_gone' };
    const saves: string[] = [];
    const held = writer.setOpenWriter(
      async () => (saves.push('flush'), true),
      async () => (saves.push('all'), true),
      { collectionId: 'posts', entryId: 'en_gone' }
    );
    view.setState({ seoSubject: gone });
    expect(await handoff.postPreviewHandoff(gone, 'description', {}, 'view')).toBeNull();
    expect(saves).toEqual([]);
    held();
  });

  it('from the writer, asks only while the writer is in front on that post', async () => {
    view.setState({ leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' } });
    const off = writer.setOpenWriter(
      async () => true,
      async () => true,
      { collectionId: 'posts', entryId: 'en_spring' }
    );
    expect((await handoff.postPreviewHandoff(spring, 'title', { title: 'Spring wheel classes' }, 'writer'))?.text).toContain(
      'Search title typed but not saved: Spring wheel classes'
    );
    // About another post than the one in front: nothing.
    expect(await handoff.postPreviewHandoff(winter, 'description', {}, 'writer')).toBeNull();
    // The writer's previews are not the view's: with the view in front they ask nothing.
    view.setState({ leftTab: 'seo' });
    expect(await handoff.postPreviewHandoff(spring, 'description', {}, 'writer')).toBeNull();
    off();
  });

  it('asks to write a description the author cleared in the view, though the project still holds the saved one, and to improve one typed', async () => {
    const described = applyOperations(blog, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', description: 'Wheel classes on Tuesdays and Thursdays.' }
    ]).state;
    view.setState({ snapshot: snap(described) });
    expect((await handoff.postPreviewHandoff(spring, 'description', { description: '' }, 'view'))?.text).toMatch(
      /^Read the post “Spring classes” and write a meta description of its own /
    );
    expect((await handoff.postPreviewHandoff(spring, 'description', {}, 'view'))?.text).toMatch(
      /^Read the post “Spring classes” and improve its meta description /
    );
    // The title beside it shows its default: its own request is to write one.
    expect((await handoff.postPreviewHandoff(spring, 'title', {}, 'view'))?.text).toMatch(
      /^Read the post “Spring classes” and write a search title of its own .*Change only its search title\.$/
    );
  });

  it('asks for what the action said when pressed, though the writer’s save lands a description meanwhile', async () => {
    const off = writer.setOpenWriter(
      async () => true,
      async () => {
        await new Promise((r) => setTimeout(r, 0));
        view.setState({
          snapshot: snap(
            applyOperations(blog, [
              { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', description: 'Typed in the writer a moment ago.' }
            ]).state,
            2
          )
        });
        return true;
      },
      { collectionId: 'posts', entryId: 'en_spring' }
    );
    view.setState({ post: { collectionId: 'posts', entryId: 'en_spring' } });
    // The view showed the default when Write with AI was pressed: write one, as it said.
    expect((await handoff.postPreviewHandoff(spring, 'description', {}, 'view', 'write'))?.text).toMatch(
      /^Read the post “Spring classes” and write a meta description of its own /
    );
    // Pressed once the view shows the saved text, it improves it.
    expect((await handoff.postPreviewHandoff(spring, 'description', {}, 'view', 'improve'))?.text).toMatch(
      /^Read the post “Spring classes” and improve its meta description /
    );
    off();
  });

  it('opens the page picked in the view, out of the view, with the request about it in the chat', async () => {
    view.setState({ seoSubject: { kind: 'page', pageId: about }, mode: 'preview' });
    const h = previewHandoff(blog, { kind: 'page', pageId: about }, 'description')!;
    expect(await handoff.openSeoChat(h)).toBe(true);
    const s = view.getState();
    // The page is on the canvas, so the request stays with it whatever the view shows next.
    expect([s.leftTab, s.pageId, s.mode, s.aiOpen, s.rightTab, s.chatMode]).toEqual(['pages', about, 'edit', true, 'inspect', 'edit']);
    expect(s.chatContextEnabled).toEqual({ page: true, scope: 'page' });
    expect(s.chatDrafts).toEqual({ c_1: h.text });
  });
});

// Project health's warnings: only the ones whose fix is words the AI can write, on the element or page they are about.
describe('the request for a Project health warning', () => {
  const warning = (s: ProjectState, code: string, at: (d: ReturnType<typeof validateState>[number]) => boolean = () => true) =>
    validateState(s).find((d) => d.code === code && at(d))!;

  it('asks for words on the element a warning is about, selected, and for the site’s own in the header', () => {
    const nodeId = base.pages[about].rootIds[0];
    const alt = {
      severity: 'warning' as const,
      code: 'ALT_MISSING',
      message: 'About: an image has no alternative text.',
      owner: { kind: 'page', id: about },
      nodeId
    };
    const h = diagnosticHandoff(base, alt);
    expect(h).toMatchObject({
      mode: 'edit',
      scope: 'selection',
      pageId: about,
      ref: { owner: { kind: 'page', id: about }, instancePath: [], nodeId }
    });
    expect(h?.text).toMatch(/^Add alternative text to each image without it in the .+ on the “About” page/);
    // The same warning about several of the page's elements is one request, about the page.
    expect(diagnosticHandoff(base, alt, 3)).toMatchObject({
      mode: 'edit',
      scope: 'page',
      pageId: about,
      text: expect.stringContaining('3 places on the “About” page')
    });
    const header = base.site.shell.header.rootIds[0];
    expect(
      diagnosticHandoff(base, { ...alt, code: 'LINK_NAME_MISSING', owner: { kind: 'shell', id: 'header' }, nodeId: header })
    ).toMatchObject({ mode: 'edit', scope: 'site', text: expect.stringContaining('in the site header') });
    // An element gone since, a component's design, or a post's picture (which only the author describes) gets none.
    expect(diagnosticHandoff(base, { ...alt, nodeId: 'n_gone' })).toBeNull();
    expect(diagnosticHandoff(base, { ...alt, owner: { kind: 'component', id: 'c' } })).toBeNull();
    expect(diagnosticHandoff(base, { ...alt, owner: { kind: 'entry', id: 'en_1' }, nodeId: undefined })).toBeNull();
  });

  it('asks for copy in place of the starter’s sample words, and leaves its photos to the author', () => {
    const s = createStarterState('business', 'Studio', true);
    const samples = validateState(s).filter((d) => d.code.startsWith('SAMPLE_'));
    const copy = samples.filter(
      (d) =>
        (d.code === 'SAMPLE_STARTER_COPY' || d.code === 'SAMPLE_DEFAULT' || d.code === 'SAMPLE_ELEMENT_STUB') &&
        d.owner?.kind === 'page' &&
        d.nodeId
    );
    expect(copy.length).toBeGreaterThan(0);
    for (const d of copy)
      expect(diagnosticHandoff(s, d), d.message).toMatchObject({
        mode: 'edit',
        scope: 'selection',
        text: expect.stringMatching(/^Replace the sample text/)
      });
    const photo = {
      severity: 'warning' as const,
      code: 'SAMPLE_STARTER_PHOTO',
      message: 'photo',
      owner: { kind: 'page', id: about },
      nodeId: s.pages[about]?.rootIds[0] ?? copy[0].nodeId,
      site: JSON.stringify({ kind: 'element', nodeId: 'n', value: 'a' })
    };
    expect(diagnosticHandoff(s, photo)).toBeNull();
  });

  it('asks for a heading level only where the page can set it, on the heading’s own element', () => {
    const made = applyOperations(base, [{ type: 'page.create', title: 'Kilns', route: '/kilns/', layoutId: 'intro' }]);
    const pageId = made.results[0].pageId as string;
    const owner = { kind: 'page' as const, id: pageId };
    const inserted = applyOperations(made.state, [{ type: 'node.insert', owner, primitive: 'heading' }]);
    const nodeId = inserted.results[0].nodeId as string;
    const added = applyOperations(inserted.state, [
      { type: 'node.setContent', owner, nodeId, field: 'tag', value: 'h4' },
      { type: 'node.setContent', owner, nodeId, field: 'text', value: 'Firing times' }
    ]);
    const skip = warning(added.state, 'HEADING_LEVEL_SKIP', (d) => d.owner?.id === pageId);
    const level = /Make it Heading (\d)\.$/.exec(skip.message)![1];
    expect(diagnosticHandoff(added.state, skip)).toMatchObject({
      mode: 'edit',
      scope: 'selection',
      pageId,
      ref: { nodeId },
      text: `Make the heading “Firing times” on the “Kilns” page a Heading ${level}, so its headings skip no level`
    });
  });

  it('asks for readable colors and a sound layout on the page a design warning is about, in its own words (#5307)', () => {
    const nodeId = base.pages[about].rootIds[0];
    const name = refLabel(base, { owner: { kind: 'page', id: about }, instancePath: [], nodeId });
    const at = { severity: 'warning' as const, owner: { kind: 'page', id: about }, nodeId };
    for (const [code, lead] of [
      ['TEXT_CONTRAST_LOW', `Make the text in the ${name} on the “About” page readable against what is behind it`],
      ['TEXT_CONTRAST_UNVERIFIED', `Make sure the text in the ${name} on the “About” page reads well over its background picture`],
      ['LAYOUT_STICKY_CLIPPED', `Let the sticky element in the ${name} on the “About” page stick while the page scrolls`],
      ['LAYOUT_ABSOLUTE_UNANCHORED', `Place the absolutely positioned element in the ${name} on the “About” page against a container`],
      ['LAYOUT_SPAN_OVERFLOW', `Make the grid item in the ${name} on the “About” page fit the columns of its grid`],
      ['CONTAINER_COLLAPSE', `Give the ${name} on the “About” page the room its parent has for it`]
    ] as const) {
      const message = `About: the heading “Opening hours” ${code}. Set its Position to Relative.`;
      // What settles it may be around the element (the section behind the text, the clipping container, the grid), so
      // the page is the request's reach; the warning's own words say which element, and how its check would fix it.
      const h = diagnosticHandoff(base, { ...at, code, message });
      expect(h, code).toMatchObject({ mode: 'edit', scope: 'page', pageId: about });
      expect(h?.text, code).toMatch(new RegExp(`^${lead.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      expect(h?.text, code).toContain(`. The check found: the heading “Opening hours” ${code}. Set its Position to Relative.`);
      // Several places are asked of the page once, with no one place's words.
      const several = diagnosticHandoff(base, { ...at, code, message }, 2)?.text;
      expect(several, code).toContain('2 places on the “About” page');
      expect(several, code).not.toContain('The check found');
    }
    // A page title with a colon of its own is the label, not part of what the check found.
    const titled = structuredClone(base);
    titled.pages[about].title = 'Services: Repairs';
    expect(
      diagnosticHandoff(titled, { ...at, code: 'LAYOUT_SPAN_OVERFLOW', message: 'Services: Repairs: the card spans 4 columns.' })?.text
    ).toMatch(/\. The check found: the card spans 4 columns\.$/);
    // In the shared header, a change to the whole site; an element gone since, or a component's design, gets none.
    const header = base.site.shell.header.rootIds[0];
    expect(
      diagnosticHandoff(base, { ...at, code: 'LAYOUT_SPAN_OVERFLOW', message: 'm', owner: { kind: 'shell', id: 'header' }, nodeId: header })
    ).toMatchObject({ mode: 'edit', scope: 'site', text: expect.stringContaining('in the site header') });
    expect(diagnosticHandoff(base, { ...at, code: 'TEXT_CONTRAST_LOW', message: 'm', nodeId: 'n_gone' })).toBeNull();
    expect(
      diagnosticHandoff(base, { ...at, code: 'LAYOUT_STICKY_CLIPPED', message: 'm', owner: { kind: 'component', id: 'c' } })
    ).toBeNull();
  });

  it('asks the whole site for a design warning in a project component’s design or a collection’s layout (#5307)', () => {
    const home = { kind: 'page' as const, id: base.site.homePageId };
    const made = applyOperations(base, [
      { type: 'component.createFromNode', owner: home, nodeId: base.pages[home.id].rootIds[0], name: 'Band' }
    ]);
    const defId = made.results[0].definitionId as string;
    const def = made.state.components[defId];
    const nodeId = def.tree!.rootIds[0];
    const warning = {
      severity: 'warning' as const,
      code: 'LAYOUT_SPAN_OVERFLOW',
      message: 'Band: it spans 4 columns.',
      owner: { kind: 'component', id: defId },
      nodeId
    };
    const h = diagnosticHandoff(made.state, warning);
    // A guest's grant changes pages, never a component's design: offered to the host alone.
    expect(h).toMatchObject({ mode: 'edit', scope: 'site', hostOnly: true });
    expect(h?.text).toMatch(/^Make the grid item in the .+ in the design of the “Band” component fit the columns of its grid/);
    expect(h?.text).toContain('The check found: it spans 4 columns.');
    // A theme's own component is not the project's to change.
    const theme = structuredClone(made.state);
    theme.components[defId].owner = 'theme';
    expect(diagnosticHandoff(theme, warning)).toBeNull();
    // A collection's post layout.
    const notes = applyOperations(base, [
      {
        type: 'collection.create',
        collectionId: 'notes',
        name: 'Notes',
        kind: 'editorial',
        route: '/notes/',
        pages: { detail: true, archive: true }
      }
    ]).state;
    const layout = notes.collections.notes.settings.template!;
    expect(
      diagnosticHandoff(notes, {
        ...warning,
        code: 'TEXT_CONTRAST_LOW',
        owner: { kind: 'template', id: 'notes' },
        nodeId: layout.rootIds[0]
      })
    ).toMatchObject({
      mode: 'edit',
      scope: 'site',
      hostOnly: true,
      text: expect.stringMatching(/^Make the text in the .+ in the “Notes” post layout readable/)
    });
  });

  it('asks for the site’s colors where a theme pair is too faint to read (#5307)', () => {
    // A theme pair's text colour made the same as the page: the real finding, as Project health lists it.
    const pair = getTheme(base.site.themeId).contrastPairs!.find((p) => p.state === 'rest')!;
    const faded = structuredClone(base);
    faded.tokens.overrides = { ...faded.tokens.overrides, [pair.fg]: { token: pair.bg as string } as never };
    const faint = paletteContrastDiagnostics(faded).find((d) => d.site === `contrast:light:${pair.id}`)!;
    expect(faint.code).toBe('COLOR_CONTRAST_LOW');
    const min = /below the ([\d.]+):1/.exec(faint.message)![1];
    const h = diagnosticHandoff(faded, faint);
    expect(h).toEqual({
      mode: 'edit',
      scope: 'site',
      text: `Change the site’s colors so “${pair.use}” is readable, reaching a contrast of at least ${min}:1, keeping the site’s look as close as it can`
    });
    // Site styles are a collaborator's to change, so a live session's guest is offered it too.
    expect(guestCanSend(h!)).toBe(true);
    // A finding with no palette named, or none of the pair's contrast said, gets none.
    expect(diagnosticHandoff(base, { ...faint, site: undefined })).toBeNull();
    expect(diagnosticHandoff(base, { ...faint, message: 'Site colors are hard to read.' })).toBeNull();
  });

  it('offers none for a card’s inherited picture, whose description is the library’s', () => {
    const card = {
      severity: 'warning' as const,
      code: 'ALT_MISSING',
      message: 'About: the “Team” card shows its page’s sharing image, which has no description.',
      owner: { kind: 'page', id: about },
      nodeId: base.pages[about].rootIds[0]
    };
    expect(diagnosticHandoff(base, card)).toBeNull();
  });

  it('offers none for what only the author knows or chooses', () => {
    const nodeId = base.pages[about].rootIds[0];
    for (const code of [
      'FORM_UNCONNECTED',
      'BUTTON_UNLINKED',
      'MENU_LINK_UNLINKED',
      'LINK_BROKEN',
      'SECTION_EMPTY',
      'VIDEO_URL_UNSUPPORTED',
      'SAMPLE_CONTACT',
      'SOMETHING_NEW'
    ])
      expect(
        diagnosticHandoff(base, { severity: 'warning', code, message: code, owner: { kind: 'page', id: about }, nodeId }),
        code
      ).toBeNull();
  });

  it('gives a live session’s guest only what its host takes: a page’s or the whole site’s', () => {
    const entry: SeoHandoff = { mode: 'edit', scope: 'entry', collectionId: 'posts', entryId: 'en_1', text: 'x' };
    const element: SeoHandoff = {
      mode: 'edit',
      scope: 'selection',
      pageId: about,
      ref: { owner: { kind: 'page', id: about }, instancePath: [], nodeId: 'n' },
      text: 'x'
    };
    const settings = findingHandoff(base, finding('SEO_SEARCH_CRAWLERS_BLOCKED', { kind: 'site', field: 'crawlerPolicy' }))!;
    expect([entry, element, settings, toAbout, toSite, { mode: 'ask' as const, text: 'x' }].map(guestCanSend)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true
    ]);
  });
});

describe('opening the chat on an entry or an element', () => {
  type View = EditorState & {
    leftTab: string | null;
    postView: 'write' | 'preview';
    post: { collectionId: string; entryId: string } | null;
    seoSubject: unknown;
  };
  let view: { getState: () => View; setState: (p: Partial<View>) => void };
  let open: (h: SeoHandoff) => Promise<boolean>;
  const blog = applyOperations(base, [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', publishedAt: '2027-03-02' }
  ]).state;
  const toPost: SeoHandoff = {
    mode: 'edit',
    scope: 'entry',
    collectionId: 'posts',
    entryId: 'en_spring',
    text: 'Write a search title for the post “Spring classes”'
  };

  beforeEach(async () => {
    send.mockReset();
    vi.resetModules();
    open = (await load('../../src/renderer/src/lib/actions')).openSeoChat;
    view = await load('../../src/renderer/src/store');
    view.setState({
      snapshot: { state: blog, revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot,
      pageId: home,
      selection: null,
      modal: { kind: 'health' },
      mode: 'edit',
      leftTab: 'pages',
      postView: 'write',
      post: null,
      seoSubject: null,
      conversation: { id: 'c_1' },
      chatDrafts: {},
      chatImages: {},
      runStatus: null,
      rightTab: 'inspect',
      dockOpen: false,
      chatMode: 'ask',
      chatContextEnabled: { page: true, scope: 'page' }
    });
  });

  it('opens the post in the writer from Project health, with the request in the box, and sends nothing', async () => {
    expect(await open(toPost)).toBe(true);
    const s = view.getState();
    expect([s.leftTab, s.postView, s.post, s.modal]).toEqual(['posts', 'write', { collectionId: 'posts', entryId: 'en_spring' }, null]);
    expect([s.aiOpen, s.rightTab, s.chatMode, s.chatDrafts]).toEqual([true, 'inspect', 'edit', { c_1: toPost.text }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('saves another post open in the writer first, and goes no further when the author moved on meanwhile', async () => {
    const writer = await load('../../src/renderer/src/lib/post-draft');
    let land!: () => void;
    const off = writer.setOpenWriter(
      () => new Promise<boolean>((r) => (land = () => r(true))),
      async () => true,
      { collectionId: 'posts', entryId: 'en_winter' }
    );
    view.setState({ post: { collectionId: 'posts', entryId: 'en_winter' } });
    let opened = open(toPost);
    view.setState({ modal: { kind: 'settings' } });
    land();
    expect(await opened).toBe(false);
    expect([view.getState().modal, view.getState().leftTab, view.getState().chatDrafts]).toEqual([{ kind: 'settings' }, 'pages', {}]);
    opened = open(toPost);
    land();
    expect(await opened).toBe(true);
    expect(view.getState().post).toEqual({ collectionId: 'posts', entryId: 'en_spring' });
    off();
  });

  it('saves what the writer holds again after a new conversation opens, before leaving it', async () => {
    const writer = await load('../../src/renderer/src/lib/post-draft');
    const saves: string[] = [];
    let held = true;
    const off = writer.setOpenWriter(
      async () => (saves.push(held ? 'saved' : 'refused'), held),
      async () => true,
      { collectionId: 'posts', entryId: 'en_winter' }
    );
    view.setState({ post: { collectionId: 'posts', entryId: 'en_winter' }, chatDrafts: { c_1: 'My own words' } });
    // By the time the conversation opens, the writer holds text it cannot save.
    newConversation.mockReset().mockImplementation(async () => ((held = false), { id: 'c_2', messages: [] }));
    expect(await open(toPost)).toBe(false);
    expect(saves).toEqual(['saved', 'refused']);
    expect([view.getState().leftTab, view.getState().post]).toEqual(['pages', { collectionId: 'posts', entryId: 'en_winter' }]);
    off();
  });

  it('keeps the SEO view that has the post chosen', async () => {
    view.setState({ modal: null, leftTab: 'seo', seoSubject: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' } });
    expect(await open(toPost)).toBe(true);
    expect([view.getState().leftTab, view.getState().post, view.getState().chatDrafts]).toEqual(['seo', null, { c_1: toPost.text }]);
  });

  it('changes nothing in a window with no room for the post beside the chat, or for a post that has gone', async () => {
    const screen = (globalThis as unknown as { window: { innerWidth?: number } }).window;
    screen.innerWidth = 700;
    try {
      expect(await open(toPost)).toBe(false);
    } finally {
      delete screen.innerWidth;
    }
    expect(await open({ ...toPost, entryId: 'en_gone' } as SeoHandoff)).toBe(false);
    const s = view.getState();
    expect([s.leftTab, s.post, s.chatDrafts, s.aiOpen]).toEqual(['pages', null, {}, false]);
  });

  it('selects the element a request is about on its page', async () => {
    const ref: ElementRef = { owner: { kind: 'page', id: about }, instancePath: [], nodeId: base.pages[about].rootIds[0] };
    expect(await open({ mode: 'edit', scope: 'selection', pageId: about, ref, text: 'Give the heading words' })).toBe(true);
    const s = view.getState();
    expect([s.pageId, s.selection, s.chatContextEnabled]).toEqual([about, ref, { page: true, scope: 'selection' }]);
  });
});
