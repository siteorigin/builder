/**
 * The SEO and agentic readiness audit (#580): rules over a project's state that say what keeps its website from being
 * found, shared and understood, each finding a Diagnostic with a pillar, an explanation, whether the AI can fix it and
 * where the author does. A well set-up site has no findings; each change below brings in exactly the one it should.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState, RichText } from '@shared/types';
import type { EditorDestination } from '@shared/api';
import type { SeoFinding } from '@shared/seo';
import { runSeoAudit, type SeoAuditRule } from '@pipeline/seo-audit';
import { BASELINE_SEO_RULES, linkWords, SEO_DESCRIPTION_RANGE, SEO_TITLE_RANGE } from '@pipeline/seo-rules';
import { diagnosticKey, validateState } from '@pipeline/validate';
import { treeFor } from '@shared/model';
import { destinationLabel, noteState } from '../../src/renderer/src/lib/destinations';
import { needsFixing } from '../../src/renderer/src/lib/seo-health';
import { AUDIT_SITE_URL, auditSite, copy, POST_BODY, run } from './fixtures/seo-site';
import { withPublished } from '@shared/published';
import { createStarterState } from '@catalogue/starters';

/** The project once the website has been exported as it is now: its pages' addresses are kept working when they move (#890). */
const exported = (s: ProjectState): ProjectState => ({ ...s, published: withPublished(s.published, s) ?? s.published });

const codes = (s: ProjectState) => runSeoAudit(s).map((f) => f.code);
/** The SEO fixture as a project made before #586 has it: nothing said of who publishes the site. */
const unidentifiedSite = () => auditSite({ identity: false });

const only = (s: ProjectState, code: string) => runSeoAudit(s).filter((f) => f.code === code);
const x = (n: number) => 'x'.repeat(n);

/** A finding's destination names something the project has, as the editor would open it. */
function expectValidDestination(s: ProjectState, f: SeoFinding) {
  const d = f.destination as EditorDestination | undefined;
  if (!d) return;
  switch (d.kind) {
    case 'pageSeo':
      expect(Object.hasOwn(s.pages, d.pageId), f.code).toBe(true);
      break;
    case 'entry': {
      const entry = s.collections[d.collectionId]?.entries[d.entryId];
      expect(entry, f.code).toBeTruthy();
      if (d.picture) expect(entry.body.filter((b) => b.type === 'image').length).toBeGreaterThanOrEqual(d.picture);
      break;
    }
    case 'element':
      expect(Object.hasOwn(treeFor(s, d.owner)?.nodes ?? {}, d.nodeId), f.code).toBe(true);
      break;
    case 'collection':
      expect(Object.hasOwn(s.collections, d.collectionId), f.code).toBe(true);
      break;
    case 'site':
      expect([
        'baseUrl',
        'favicon',
        'socialImage',
        'identity',
        'publisherUrl',
        'logo',
        'sameAs',
        'llmsTxt',
        'crawlerPolicy',
        'noindex'
      ]).toContain(d.field);
      break;
    default:
      throw new Error(`Unexpected destination ${d.kind}`);
  }
  expect(destinationLabel(d)).toBeTruthy();
}

/** The shared header's placement. */
const headerOf = (s: ProjectState) => Object.values(s.site.shell.header.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;

/** A header menu item, added by hand as a project edited outside the app might have it. */
function addMenuItem(s: ProjectState, label: string, link: unknown) {
  const inst = headerOf(s);
  (inst.props.links as unknown[]).push({ id: `i${(inst.props.links as unknown[]).length + 1}`, label, link });
  return inst.id;
}

describe('runSeoAudit on a well set-up site', () => {
  it('finds nothing', () => {
    const { state } = auditSite();
    expect(runSeoAudit(state)).toEqual([]);
    // Nor do drafts with every problem the rules know of: they are not on the website.
    const s = run(
      state,
      { type: 'page.create', pageId: 'pg_secret', title: 'Secret', route: '/secret/' },
      { type: 'page.update', pageId: 'pg_secret', draft: true },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_draft',
        title: 'Draft',
        body: [
          { type: 'h4', spans: [{ text: 'Deep' }] },
          { type: 'image', assetId: 'img_bowls', alt: '' }
        ]
      }
    );
    expect(runSeoAudit(s)).toEqual([]);
    // Published, the same documents are judged.
    const live = run(
      s,
      { type: 'page.update', pageId: 'pg_secret', draft: false },
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_draft',
        draft: false,
        body: [
          { type: 'h2', spans: [{ text: 'Top' }] },
          { type: 'h4', spans: [{ text: 'Deep' }] },
          { type: 'image', assetId: 'img_bowls', alt: '' }
        ]
      }
    );
    // The page has no description of its own, nor the post one or an excerpt, so both show the site's, as the posts
    // index does: all three are the ones to fix.
    expect(new Set(codes(live))).toEqual(
      new Set(['SEO_PAGE_UNLINKED', 'SEO_DESCRIPTION_INHERITED', 'SEO_ENTRY_HEADING_SKIP', 'ALT_MISSING'])
    );
    expect(only(live, 'SEO_DESCRIPTION_INHERITED').map((f) => [f.owner, f.severity])).toEqual([
      [{ kind: 'page', id: 'pg_secret' }, 'warning'],
      [{ kind: 'entry', id: 'en_draft' }, 'warning'],
      [{ kind: 'collection', id: 'posts' }, 'warning']
    ]);
  });
});

describe('baseline rules', () => {
  it('says when the public URL is missing or cannot be used, leading to the Public URL field', () => {
    const { state } = auditSite();
    const missing = only(run(state, { type: 'site.update', baseUrl: '' }), 'SEO_BASE_URL_MISSING');
    expect(missing).toEqual([
      expect.objectContaining({
        severity: 'warning',
        pillar: 'technical',
        site: 'baseUrl',
        aiFixable: false,
        destination: { kind: 'site', field: 'baseUrl' }
      })
    ]);
    expect(missing[0].owner).toBeUndefined();
    // Someone with no address learns where one comes from (#6835); one who typed something is told only what it is for.
    const fromHost = 'when you publish with a supported host, such as Cloudflare, SiteOrigin Studio can use the address the host gives you';
    expect(missing[0].explanation).toMatch(/^Without it the website has no canonical links/);
    expect(missing[0].explanation).toContain(fromHost);
    expect(missing[0].explanation).toContain('you can use a domain you own later');
    expect(missing[0].explanation).toContain('If you export files or publish with Git, enter the address once you know');
    const folder = only(run(state, { type: 'site.update', baseUrl: '/handbook' }), 'SEO_BASE_URL_MISSING');
    expect(folder[0].explanation).not.toContain('No address yet');
    // Content mode keeps the site's settings as they are, so a publish sets no address either.
    const content = copy(run(state, { type: 'site.update', baseUrl: '' }));
    content.manifest.editingMode = 'content';
    expect(only(content, 'SEO_BASE_URL_MISSING')[0].explanation).toMatch(/^Without it the website has no canonical links[^?]*$/);
    const bad = copy(state);
    bad.site.baseUrl = 'ftp://example.com';
    expect(only(bad, 'SEO_BASE_URL_INVALID')[0].explanation).not.toContain('No address yet');
    expect(only(bad, 'SEO_BASE_URL_INVALID')).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('“ftp://example.com” can’t be used'),
        destination: { kind: 'site', field: 'baseUrl' }
      })
    ]);
    expect(codes(run(state, { type: 'site.update', baseUrl: '' }))).toContain('SEO_BASE_URL_MISSING');
    const query = copy(state);
    query.site.baseUrl = 'https://example.com/?ref=1';
    expect(codes(query)).toContain('SEO_BASE_URL_INVALID');
    const numeric = copy(state);
    (numeric.site as { baseUrl: unknown }).baseUrl = 42;
    expect(codes(numeric)).toContain('SEO_BASE_URL_INVALID');
    // Without one, the other rules still run.
    expect(codes(run(state, { type: 'site.update', baseUrl: '', favicon: null }))).toEqual(['SEO_BASE_URL_MISSING', 'SEO_FAVICON_MISSING']);
  });

  it('says when the Home page asks search engines not to list it', () => {
    const { state, home } = auditSite();
    const s = run(state, { type: 'page.update', pageId: home, noindex: true });
    expect(runSeoAudit(s)).toEqual([
      expect.objectContaining({
        code: 'SEO_HOME_NOINDEX',
        severity: 'warning',
        pillar: 'technical',
        owner: { kind: 'page', id: home },
        site: 'noindex',
        aiFixable: true,
        destination: { kind: 'pageSeo', pageId: home, field: 'noindex' }
      })
    ]);
  });

  it('says when a title is missing, repeated in the same language, or outside the range that reads well', () => {
    const { state, home, services } = auditSite();
    // A Home page without a title of its own is named by the site, and a site saved without a name (by hand) has none.
    const missing = copy(run(state, { type: 'page.update', pageId: home, seoTitle: '' }));
    missing.site.name = ' ';
    expect(only(missing, 'SEO_TITLE_MISSING')).toEqual([
      expect.objectContaining({
        owner: { kind: 'page', id: home },
        site: 'title',
        destination: { kind: 'pageSeo', pageId: home, field: 'title' },
        aiFixable: true
      })
    ]);
    // Told apart from case and spacing; both pages are named.
    const dup = run(state, { type: 'page.update', pageId: services, seoTitle: 'riverside  STUDIO · Pottery classes and handmade work' });
    expect(only(dup, 'SEO_TITLE_DUPLICATE').map((f) => f.owner)).toEqual([
      { kind: 'page', id: home },
      { kind: 'page', id: services }
    ]);
    // The same words in another language are another title.
    expect(codes(run(dup, { type: 'page.update', pageId: services, language: 'fr' }))).toEqual([]);
    // A page search engines are not to list is not judged.
    expect(codes(run(dup, { type: 'page.update', pageId: services, noindex: true }))).toEqual([]);
    const lengths = (n: number) => only(run(state, { type: 'page.update', pageId: services, seoTitle: x(n) }), 'SEO_TITLE_LENGTH');
    expect(SEO_TITLE_RANGE).toEqual({ min: 15, max: 60 });
    expect([14, 15, 60, 61].map((n) => lengths(n).length)).toEqual([1, 0, 0, 1]);
    // An entry's is changed in its title.
    const longPost = run(state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring pottery classes for complete beginners, every week'
    });
    expect(only(longPost, 'SEO_TITLE_LENGTH')).toEqual([
      expect.objectContaining({
        owner: { kind: 'entry', id: 'en_spring' },
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'title' }
      })
    ]);
    // A narrow title can fit past the range: the explanation never says it is cut for certain (#5702).
    expect(lengths(61)[0].explanation).toBe(
      'Search results may cut a browser title this long short. The search preview in the SEO view estimates whether it fits.'
    );
    expect(lengths(61)[0]).toMatchObject({
      severity: 'info',
      pillar: 'content',
      message: expect.stringContaining('61 characters'),
      destination: { kind: 'pageSeo', pageId: services, field: 'title' }
    });
  });

  it('judges a Chinese, Japanese or Korean title or description on the room it takes, and says its range in its own characters (#2214)', () => {
    const { state, services } = auditSite();
    const title = (text: string) => only(run(state, { type: 'page.update', pageId: services, seoTitle: text }), 'SEO_TITLE_LENGTH');
    // A results line fits 30 full-width letters: 31 is cut, and 52 nearly in half.
    expect([7, 8, 30, 31].map((n) => title('陶'.repeat(n)).length)).toEqual([1, 0, 0, 1]);
    expect(title('陶'.repeat(52))[0].message).toMatch(/ has a browser title of 52 characters; 8 to 30 reads best\.$/);
    const description = (n: number) =>
      only(run(state, { type: 'page.update', pageId: services, description: 'あ'.repeat(n) }), 'SEO_DESCRIPTION_LENGTH');
    // 48 fill a phone's description whole and say enough; 24 say as little as 48 Latin letters.
    expect([24, 25, 48, 80, 81].map((n) => description(n).length)).toEqual([1, 0, 0, 0, 1]);
    expect(description(24)[0].message).toMatch(/ has a description of 24 characters; 25 to 80 reads best\.$/);
    expect(description(24)[0].explanation).toMatch(/this short says little/);
    expect(description(81)[0].explanation).toMatch(
      /^Search results may cut a description this long short\. The search preview in the SEO view estimates whether it fits\.$/
    );
    // An entry's title, with the site's name after it, is judged the same way: 20 full-width letters and 40 others are
    // 60 characters but 80 units.
    const mixed = only(
      run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', title: '陶'.repeat(20) + 'a'.repeat(21) }),
      'SEO_TITLE_LENGTH'
    );
    expect(mixed).toEqual([
      expect.objectContaining({
        owner: { kind: 'entry', id: 'en_spring' },
        message: expect.stringMatching(/ has a browser title of 60 characters; 12 to 45 reads best\.$/)
      })
    ]);
  });

  it('says when a description is missing, shared, or outside the range search results show', () => {
    const { state, home, services } = auditSite();
    const none = run(state, { type: 'site.update', description: '' }, { type: 'page.update', pageId: services, description: '' });
    expect(only(none, 'SEO_DESCRIPTION_MISSING')).toEqual([
      expect.objectContaining({
        owner: { kind: 'page', id: services },
        severity: 'warning',
        destination: { kind: 'pageSeo', pageId: services, field: 'description' }
      })
    ]);
    // Told apart from case and spacing.
    const cased = run(state, {
      type: 'page.update',
      pageId: services,
      description: state.pages[home].seo.description!.toUpperCase().replace(/ /g, '  ')
    });
    expect(only(cased, 'SEO_DESCRIPTION_DUPLICATE').map((f) => f.owner?.id)).toEqual([home, services]);
    // Two pages left to the site's description share it: Home's is the site's, so the other page (and the posts index,
    // which shows it too) is the one with no description of its own (#4212).
    const inherited = run(
      state,
      { type: 'page.update', pageId: home, description: '' },
      { type: 'page.update', pageId: services, description: '' }
    );
    expect(only(inherited, 'SEO_DESCRIPTION_DUPLICATE')).toEqual([]);
    expect(only(inherited, 'SEO_DESCRIPTION_INHERITED').map((f) => f.owner)).toEqual([
      { kind: 'page', id: services },
      { kind: 'collection', id: 'posts' }
    ]);
    // Quoted, the shared words end the sentence: one full stop, never a second after the closing quote.
    const sentence = 'We make pots by hand in a small riverside studio.';
    const stopped = only(
      run(
        state,
        { type: 'page.update', pageId: home, description: sentence },
        { type: 'page.update', pageId: services, description: sentence }
      ),
      'SEO_DESCRIPTION_DUPLICATE'
    );
    expect(stopped.map((f) => f.message.endsWith(`“${sentence}”`))).toEqual([true, true]);
    const open = only(
      run(
        state,
        { type: 'page.update', pageId: home, description: 'Pots by hand' },
        { type: 'page.update', pageId: services, description: 'Pots by hand' }
      ),
      'SEO_DESCRIPTION_DUPLICATE'
    );
    expect(open.map((f) => f.message.endsWith('“Pots by hand”.'))).toEqual([true, true]);
    const lengths = (n: number) =>
      only(run(state, { type: 'page.update', pageId: services, description: x(n) }), 'SEO_DESCRIPTION_LENGTH').length;
    expect(SEO_DESCRIPTION_RANGE).toEqual({ min: 50, max: 160 });
    expect([49, 50, 160, 161].map(lengths)).toEqual([1, 0, 0, 1]);
    // An entry's is changed in its excerpt, in the editor: the AI changes no collection entry yet (#599).
    const entryless = run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: 'Short.' });
    expect(only(entryless, 'SEO_DESCRIPTION_LENGTH')).toEqual([
      expect.objectContaining({
        owner: { kind: 'entry', id: 'en_spring' },
        aiFixable: true,
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'excerpt' }
      })
    ]);
    // A page's the AI can set.
    expect(only(run(state, { type: 'page.update', pageId: services, description: x(10) }), 'SEO_DESCRIPTION_LENGTH')).toEqual([
      expect.objectContaining({ owner: { kind: 'page', id: services }, aiFixable: true })
    ]);
  });

  it('issue 4212: a page added without a description is the one flagged, never Home showing the site’s', () => {
    const fresh = run(createStarterState('business', 'Riverside Studio', false), { type: 'site.update', baseUrl: AUDIT_SITE_URL });
    const home = fresh.site.homePageId;
    // The starter's Home shows the site's description, and its other pages have their own: nothing repeats.
    const repeats = (s: ProjectState) => codes(s).filter((c) => c === 'SEO_DESCRIPTION_DUPLICATE' || c === 'SEO_DESCRIPTION_INHERITED');
    expect(repeats(fresh)).toEqual([]);
    const s = run(fresh, { type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' });
    const described = runSeoAudit(s).filter((f) => f.code === 'SEO_DESCRIPTION_DUPLICATE' || f.code === 'SEO_DESCRIPTION_INHERITED');
    expect(described.filter((f) => f.owner?.kind === 'page' && f.owner.id === home)).toEqual([]);
    expect(described).toEqual([
      expect.objectContaining({
        code: 'SEO_DESCRIPTION_INHERITED',
        severity: 'warning',
        owner: { kind: 'page', id: 'pg_pricing' },
        message: `“Pricing” has no description of its own, so it shows the site’s, the same words as 1 other page: “${s.site.description}”`,
        destination: { kind: 'pageSeo', pageId: 'pg_pricing', field: 'description' },
        aiFixable: true
      })
    ]);
    // It says what this page lacks, not whose words it repeats.
    expect(described[0].message).not.toMatch(/Home/);
    // Each further page without one is flagged on its own; Home's count never grows.
    const more = run(s, { type: 'page.create', pageId: 'pg_faq', title: 'FAQ', route: '/faq/' });
    expect(only(more, 'SEO_DESCRIPTION_INHERITED').map((f) => [f.owner?.id, f.message.match(/, the same words as (.+?): “/)?.[1]])).toEqual(
      [
        ['pg_pricing', '2 other pages'],
        ['pg_faq', '2 other pages']
      ]
    );
    expect(only(more, 'SEO_DESCRIPTION_DUPLICATE')).toEqual([]);
    // Its own words fix it.
    const fixed = run(s, {
      type: 'page.update',
      pageId: 'pg_pricing',
      description: 'Fixed fees for rooms, whole homes and small workplaces, with what each includes.'
    });
    expect(repeats(fixed)).toEqual([]);
  });

  it('issue 4212: a page alone in showing the site’s description repeats nothing, and gets no notice of its own', () => {
    const { state, services } = auditSite();
    // The posts index shows the site's description too: given words of its own, the page is alone in showing it.
    const alone = run(
      state,
      { type: 'collection.update', collectionId: 'posts', description: 'Notes from the studio: classes, firings and new work for sale.' },
      { type: 'page.update', pageId: services, description: '' }
    );
    expect(codes(alone).filter((c) => c.startsWith('SEO_DESCRIPTION_'))).toEqual([]);
  });

  it('issue 4212: words written for a page repeat words written for another, or what Home shows, never a page left to the site’s', () => {
    const { state, home, services } = auditSite();
    const site = state.site.description;
    const own = (s: ProjectState) =>
      runSeoAudit(s)
        .filter((f) => f.code.startsWith('SEO_DESCRIPTION_') && f.code !== 'SEO_DESCRIPTION_LENGTH')
        .map((f) => `${f.owner?.kind}:${f.owner?.id} ${f.code}`);
    // Two pages written alike are both flagged, as before.
    const sentence = 'Wheel classes, glazing workshops and commissioned tableware, all by the river.';
    expect(
      own(
        run(
          state,
          { type: 'page.update', pageId: home, description: sentence },
          { type: 'page.update', pageId: services, description: sentence }
        )
      )
    ).toEqual([`page:${home} SEO_DESCRIPTION_DUPLICATE`, `page:${services} SEO_DESCRIPTION_DUPLICATE`]);
    // Words written to match what Home shows (the site's) repeat Home, which is not at fault.
    const matched = run(
      state,
      { type: 'collection.update', collectionId: 'posts', description: 'Notes from the studio: classes, firings and new work for sale.' },
      { type: 'page.update', pageId: home, description: '' },
      { type: 'page.update', pageId: services, description: site }
    );
    expect(own(matched)).toEqual([`page:${services} SEO_DESCRIPTION_DUPLICATE`]);
    expect(only(matched, 'SEO_DESCRIPTION_DUPLICATE')[0].message).toMatch(/^“Services” has the same description as “Home”: /);
    // Home's own words matching the site's, shown by a page with none of its own: that page is the one to fix.
    const borrowed = run(
      state,
      { type: 'collection.update', collectionId: 'posts', description: 'Notes from the studio: classes, firings and new work for sale.' },
      { type: 'page.update', pageId: home, description: site },
      { type: 'page.update', pageId: services, description: '' }
    );
    expect(own(borrowed)).toEqual([`page:${services} SEO_DESCRIPTION_INHERITED`]);
    // A post's excerpt is words of its own: the same as Home's written ones, both are a repeat.
    const post = run(borrowed, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: site });
    expect(own(post)).toEqual([
      `page:${home} SEO_DESCRIPTION_DUPLICATE`,
      `page:${services} SEO_DESCRIPTION_INHERITED`,
      'entry:en_spring SEO_DESCRIPTION_DUPLICATE'
    ]);
    // A post with no excerpt shows the site's description, as the page does.
    const bare = run(borrowed, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: '' });
    expect(own(bare)).toEqual([`page:${services} SEO_DESCRIPTION_INHERITED`, 'entry:en_spring SEO_DESCRIPTION_INHERITED']);
    expect(only(bare, 'SEO_DESCRIPTION_INHERITED')[1].destination).toEqual({
      kind: 'entry',
      collectionId: 'posts',
      entryId: 'en_spring',
      field: 'excerpt'
    });
  });

  it('issue 4212: Home in another language showing the site’s description is never at fault either', () => {
    const { state, home } = auditSite();
    const s = run(
      state,
      { type: 'page.update', pageId: home, description: '' },
      { type: 'page.create', pageId: 'pg_fr_home', title: 'Accueil', route: '/fr/' },
      { type: 'page.update', pageId: 'pg_fr_home', language: 'fr', linkTranslationTo: home },
      { type: 'page.create', pageId: 'pg_fr_about', title: 'À propos', route: '/fr/a-propos/' },
      { type: 'page.update', pageId: 'pg_fr_about', language: 'fr' }
    );
    // Each language's words are told apart: the French page repeats the French Home alone, the index the English one.
    expect(only(s, 'SEO_DESCRIPTION_INHERITED').map((f) => [f.owner, f.message.match(/, the same words as (.+?): “/)?.[1]])).toEqual([
      [{ kind: 'page', id: 'pg_fr_about' }, '1 other page'],
      [{ kind: 'collection', id: 'posts' }, '1 other page']
    ]);
    expect(only(s, 'SEO_DESCRIPTION_DUPLICATE')).toEqual([]);
  });

  it('issue 4212: a collection’s index showing the site’s description is judged as a page is', () => {
    const { state, home } = auditSite();
    // Alone in showing it (Home has words of its own), the index repeats nothing.
    expect(codes(state).filter((c) => c.startsWith('SEO_DESCRIPTION_'))).toEqual([]);
    // With Home showing it too, the index is the one with no description of its own.
    const s = run(state, { type: 'page.update', pageId: home, description: '' });
    expect(only(s, 'SEO_DESCRIPTION_INHERITED')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        owner: { kind: 'collection', id: 'posts' },
        site: 'description',
        message: `“Posts” (index) has no description of its own, so it shows the site’s, the same words as 1 other page: “${state.site.description}”`,
        aiFixable: true
      })
    ]);
    expect(runSeoAudit(s).filter((f) => f.owner?.kind === 'page' && f.owner.id === home && f.code.startsWith('SEO_DESCRIPTION_'))).toEqual(
      []
    );
    // Words of its own fix it; the same words as a page's are a repeat on both, as two pages' are.
    const words = 'Notes from the studio: classes, firings and new work for sale.';
    const described = run(s, { type: 'collection.update', collectionId: 'posts', description: words });
    expect(codes(described).filter((c) => c.startsWith('SEO_DESCRIPTION_'))).toEqual([]);
    const twin = run(described, { type: 'page.update', pageId: 'pg_services', description: words });
    expect(only(twin, 'SEO_DESCRIPTION_DUPLICATE').map((f) => [f.owner, f.message.replace(/: “.*$/su, '')])).toEqual([
      [{ kind: 'page', id: 'pg_services' }, '“Services” has the same description as “Posts” (index)'],
      [{ kind: 'collection', id: 'posts' }, '“Posts” (index) has the same description as “Services”']
    ]);
    // Only its first page is judged: the rest of its series says the same. A term's archive never shows the site's.
    const paged = run(
      s,
      {
        type: 'collection.update',
        collectionId: 'posts',
        pageSize: 1,
        taxonomies: { categories: { label: 'Categories', terms: { classes: { label: 'Classes' } } } }
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_autumn',
        title: 'Autumn',
        publishedAt: '2027-09-01',
        draft: false,
        excerpt: 'Autumn classes: glazing, trimming and a firing night with the whole studio.'
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['classes'] } }
    );
    expect(only(paged, 'SEO_DESCRIPTION_INHERITED').map((f) => f.owner)).toEqual([{ kind: 'collection', id: 'posts' }]);
    const counted = run(paged, { type: 'page.update', pageId: 'pg_services', description: '' });
    expect(
      only(counted, 'SEO_DESCRIPTION_INHERITED').map((f) => [f.owner?.id, f.message.match(/, the same words as (.+?): “/)?.[1]])
    ).toEqual([
      ['pg_services', '2 other pages'],
      ['posts', '2 other pages']
    ]);
    // A synced collection's index is written at its source: the AI can't fix it here.
    const synced = copy(s);
    (synced.collections.posts.settings as { sourceId?: string }).sourceId = 'src_posts';
    expect(only(synced, 'SEO_DESCRIPTION_INHERITED').find((f) => f.owner?.kind === 'collection')?.aiFixable).toBe(false);
  });

  it('says once when pages are shared without a picture, and on its own for a page whose picture has gone', () => {
    const { state, services } = auditSite();
    const none = run(state, { type: 'site.update', socialImage: null });
    expect(only(none, 'SEO_SOCIAL_IMAGE_MISSING')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        pillar: 'social',
        message: 'The site has no sharing image.',
        destination: { kind: 'site', field: 'socialImage' }
      })
    ]);
    // A page with its own picture needs none from the site.
    const some = run(none, { type: 'page.update', pageId: services, socialImage: 'img_bowls' });
    expect(only(some, 'SEO_SOCIAL_IMAGE_MISSING').map((f) => f.message)).toEqual(['3 of the site’s 4 pages have no sharing image.']);
    const gone = copy(some);
    delete gone.assets.assets.img_bowls;
    expect(only(gone, 'SEO_SOCIAL_IMAGE_MISSING')).toEqual([
      expect.objectContaining({
        owner: { kind: 'page', id: services },
        destination: { kind: 'pageSeo', pageId: services, field: 'socialImage' }
      }),
      expect.objectContaining({ message: '3 of the site’s 4 pages have no sharing image.' })
    ]);
    expect(only(gone, 'SEO_SOCIAL_IMAGE_MISSING')[1].owner).toBeUndefined();
    // A page search engines are not to list is still shared.
    const hidden = copy(run(state, { type: 'page.update', pageId: services, noindex: true }));
    hidden.pages[services].seo.socialImage = 'img_gone';
    expect(only(hidden, 'SEO_SOCIAL_IMAGE_MISSING')).toEqual([
      expect.objectContaining({
        owner: { kind: 'page', id: services },
        destination: { kind: 'pageSeo', pageId: services, field: 'socialImage' }
      })
    ]);
    const siteGone = copy(state);
    delete siteGone.assets.assets.img_share;
    expect(only(siteGone, 'SEO_SOCIAL_IMAGE_MISSING').map((f) => f.message)).toEqual([
      'The site’s sharing image is no longer in the library, so the site is shared without one.'
    ]);
  });

  it('says when the site has no icon of its own', () => {
    const { state } = auditSite();
    expect(runSeoAudit(run(state, { type: 'site.update', favicon: null }))).toEqual([
      expect.objectContaining({
        code: 'SEO_FAVICON_MISSING',
        severity: 'info',
        pillar: 'social',
        site: 'favicon',
        destination: { kind: 'site', field: 'favicon' }
      })
    ]);
    const notPicture = copy(state);
    notPicture.assets.assets.img_icon.kind = 'document';
    expect(codes(notPicture)).toEqual(['SEO_FAVICON_MISSING']);
    const gone = copy(state);
    delete gone.assets.assets.img_icon;
    expect(codes(gone)).toEqual(['SEO_FAVICON_MISSING']);
  });

  it('says when the site doesn’t say who publishes it, or links to no profile that confirms who that is', () => {
    const plain = unidentifiedSite().state;
    expect(runSeoAudit(plain)).toEqual([
      expect.objectContaining({
        code: 'SEO_ENTITY_IDENTITY_MISSING',
        severity: 'warning',
        pillar: 'entity',
        site: 'identity',
        aiFixable: false,
        destination: { kind: 'site', field: 'identity' }
      })
    ]);
    // A kind, named by the site, with no profile: who it is can't be confirmed.
    const person = run(plain, { type: 'site.update', identity: { kind: 'Person' } });
    expect(runSeoAudit(person)).toEqual([
      expect.objectContaining({
        code: 'SEO_ENTITY_SAME_AS_MISSING',
        severity: 'info',
        pillar: 'entity',
        site: 'sameAs',
        aiFixable: false,
        message: expect.stringContaining('its author'),
        destination: { kind: 'site', field: 'sameAs' }
      })
    ]);
    // Plenty of publishers keep no profiles on purpose, so it is a note: nothing is counted as needing to be fixed.
    expect(runSeoAudit(person).filter(needsFixing)).toEqual([]);
    for (const kind of ['Organization', 'LocalBusiness'] as const)
      expect(runSeoAudit(run(plain, { type: 'site.update', identity: { kind } })), kind).toContainEqual(
        expect.objectContaining({ code: 'SEO_ENTITY_SAME_AS_MISSING', severity: 'info' })
      );
    // A kind chosen with no name at all, its own or the site's, says no one.
    const nameless = copy(run(person, { type: 'site.update', identity: { sameAs: ['https://github.com/riverside'] } }));
    nameless.site.name = '  ';
    expect(runSeoAudit(nameless)).toEqual([
      expect.objectContaining({ code: 'SEO_ENTITY_IDENTITY_MISSING', message: 'The site’s publisher has no name.', site: 'identity' })
    ]);
    expect(runSeoAudit(run(person, { type: 'site.update', identity: { sameAs: ['https://github.com/riverside'] } }))).toEqual([]);
    // Values edited into the file by hand that Site details would refuse count as none.
    const damaged = copy(auditSite().state);
    damaged.site.identity = { kind: 'Company' as never, sameAs: ['https://www.wikidata.org/wiki/Q123456'] };
    expect(codes(damaged)).toEqual(['SEO_ENTITY_IDENTITY_MISSING']);
    damaged.site.identity = { kind: 'Organization', sameAs: ['javascript:alert(1)', 'not an address'] };
    expect(codes(damaged)).toEqual(['SEO_ENTITY_SAME_AS_MISSING']);
    (damaged.site as { identity: unknown }).identity = 'Organization';
    expect(codes(damaged)).toEqual(['SEO_ENTITY_IDENTITY_MISSING']);
    // Clearing it all is the same as never saying.
    expect(codes(run(auditSite().state, { type: 'site.update', identity: null }))).toEqual(['SEO_ENTITY_IDENTITY_MISSING']);
  });

  it('says when nothing on the rest of the site links to a page', () => {
    const { state, home } = auditSite();
    const s = run(
      state,
      { type: 'page.create', pageId: 'pg_kilns', title: 'Kiln hire', route: '/kiln-hire/' },
      {
        type: 'page.update',
        pageId: 'pg_kilns',
        seoTitle: 'Kiln hire by the hour · Riverside Studio',
        description: 'Hire our electric and gas kilns by the hour, with firing help from the studio team.'
      }
    );
    expect(runSeoAudit(s)).toEqual([
      expect.objectContaining({
        code: 'SEO_PAGE_UNLINKED',
        severity: 'warning',
        pillar: 'content',
        owner: { kind: 'page', id: 'pg_kilns' },
        site: 'incoming-links',
        aiFixable: false
      })
    ]);
    // A link in a published post's text counts; one in a draft's does not.
    const linkTo = (target: unknown): RichText => [...POST_BODY, { type: 'p', spans: [{ text: 'Book the kilns', link: target as never }] }];
    expect(
      codes(
        run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body: linkTo({ type: 'page', target: 'pg_kilns' }) })
      )
    ).toEqual([]);
    expect(
      codes(
        run(s, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          draft: true,
          body: linkTo({ type: 'page', target: 'pg_kilns' })
        })
      )
    ).toContain('SEO_PAGE_UNLINKED');
    // So does a typed address of the page on the site's public URL, or of an old address kept for it.
    expect(
      codes(
        run(s, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          body: linkTo({ type: 'url', target: 'https://riverside-pottery.co.za/studio/kiln-hire/' })
        })
      )
    ).toEqual([]);
    expect(
      codes(
        run(s, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          body: linkTo({ type: 'url', target: 'https://riverside-pottery.co.za/studio/kiln-hire/index.html' })
        })
      )
    ).toEqual([]);
    const moved = run(exported(s), { type: 'page.update', pageId: 'pg_kilns', route: '/kilns/' });
    expect(moved.site.redirects).toContainEqual({ from: '/kiln-hire/', pageId: 'pg_kilns' });
    expect(
      codes(
        run(moved, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          body: linkTo({ type: 'url', target: 'https://riverside-pottery.co.za/studio/kiln-hire/' })
        })
      )
    ).toEqual([]);
    // An address elsewhere, or outside the site's sub-path, is no link to it; nor is a link to it from a draft page.
    expect(
      codes(
        run(s, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          body: linkTo({ type: 'url', target: 'https://other.example/studio/kiln-hire/' })
        })
      )
    ).toContain('SEO_PAGE_UNLINKED');
    expect(
      codes(
        run(s, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          body: linkTo({ type: 'url', target: 'https://riverside-pottery.co.za/kiln-hire/' })
        })
      )
    ).toContain('SEO_PAGE_UNLINKED');
    // The header shown on other pages counts; the Home page and pages search engines are not to list are not judged.
    expect(codes(run(s, { type: 'page.update', pageId: 'pg_kilns', noindex: true }))).toEqual([]);
    const menu = copy(s);
    addMenuItem(menu, 'Kiln hire', { type: 'page', target: 'pg_kilns' });
    expect(codes(menu)).toEqual([]);
    expect(only(s, 'SEO_PAGE_UNLINKED').map((f) => f.owner?.id)).not.toContain(home);
  });

  it('does not count a link a page has to itself, or a header only that page shows', () => {
    const { state, services } = auditSite();
    // A site of pages alone, where only Services shows the header and footer with their links to Services.
    const s = copy(state);
    s.collections = {};
    for (const id of s.site.pageOrder) s.pages[id].showHeader = s.pages[id].showFooter = id === services;
    expect(only(s, 'SEO_PAGE_UNLINKED').map((f) => f.owner?.id)).toEqual([services]);
    s.pages[s.site.homePageId].showHeader = true;
    expect(only(s, 'SEO_PAGE_UNLINKED')).toEqual([]);
    // A page's own link to itself leads nowhere new either.
    const self = run(state, { type: 'page.create', pageId: 'pg_kilns', title: 'Kiln hire', route: '/kiln-hire/', layoutId: 'intro' });
    const own = copy(self);
    own.pages.pg_kilns.nodes.self_link = {
      id: 'self_link',
      kind: 'link',
      label: 'Kiln hire prices',
      link: { type: 'page', target: 'pg_kilns' },
      appearance: 'primary'
    } as never;
    own.pages.pg_kilns.rootIds.push('self_link');
    expect(only(own, 'SEO_PAGE_UNLINKED').map((f) => f.owner?.id)).toEqual(['pg_kilns']);
    // The same link on another page is one.
    own.pages[state.site.homePageId].nodes.self_link = structuredClone(own.pages.pg_kilns.nodes.self_link);
    own.pages[state.site.homePageId].rootIds.push('self_link');
    expect(only(own, 'SEO_PAGE_UNLINKED')).toEqual([]);
  });

  it('says when a link’s words say nothing of where it goes, leading to where they are changed', () => {
    const { state } = auditSite();
    const menu = copy(state);
    const nodeId = addMenuItem(menu, 'Click here!', { type: 'page', target: 'pg_services' });
    expect(runSeoAudit(menu)).toEqual([
      expect.objectContaining({
        code: 'SEO_LINK_TEXT_GENERIC',
        severity: 'info',
        pillar: 'content',
        message: 'A link says only “Click here!” in the shared header.',
        owner: { kind: 'shell', id: 'header' },
        nodeId,
        aiFixable: true,
        destination: { kind: 'element', owner: { kind: 'shell', id: 'header' }, nodeId }
      })
    ]);
    const text = run(state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      body: [
        ...POST_BODY,
        { type: 'p', spans: [{ text: 'For dates, ' }, { text: 'read more', link: { type: 'page', target: 'pg_services' } }] }
      ]
    });
    // A post's text is changed in the editor: the AI changes no collection entry yet (#599).
    expect(runSeoAudit(text)).toEqual([
      expect.objectContaining({
        code: 'SEO_LINK_TEXT_GENERIC',
        owner: { kind: 'entry', id: 'en_spring' },
        site: 'link|body:0',
        aiFixable: true,
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body' }
      })
    ]);
    // Words that name the destination are fine, however they start.
    const named = run(state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      body: [...POST_BODY, { type: 'p', spans: [{ text: 'Read more about our classes', link: { type: 'page', target: 'pg_services' } }] }]
    });
    expect(runSeoAudit(named)).toEqual([]);
    expect(['Read more →', ' LEARN  more. ', 'Here…'].map(linkWords)).toEqual(['read more', 'learn more', 'here']);
    // Words on a link that goes nowhere show on no link.
    const noLink = copy(state);
    Object.assign(headerOf(noLink).props, { ctaLabel: 'Read more', ctaLink: { type: 'none', target: '' } });
    expect(runSeoAudit(noLink)).toEqual([]);
    Object.assign(headerOf(noLink).props, { ctaLink: { type: 'page', target: 'pg_services' } });
    expect(codes(noLink)).toEqual(['SEO_LINK_TEXT_GENERIC']);
    // A name that names the destination is no generic word.
    const go = copy(state);
    addMenuItem(go, 'Go', { type: 'page', target: 'pg_services' });
    expect(runSeoAudit(go)).toEqual([]);
  });

  it('issue 1518: says when a link on the site’s own address goes where the website has nothing, once per address', () => {
    const { state } = auditSite();
    // The fixture's public URL is https://riverside-pottery.co.za/studio: only addresses under it are the site's own.
    const linking = (s: ProjectState, entryId: string, ...targets: string[]) =>
      run(s, {
        type: 'entry.update',
        collectionId: 'posts',
        entryId,
        body: [
          ...POST_BODY,
          ...targets.map((target, i) => ({
            type: 'p' as const,
            spans: [{ text: `See ${i}: ` }, { text: `the place numbered ${i}`, link: { type: 'url' as const, target } }]
          }))
        ]
      });
    const fine = linking(
      state,
      'en_spring',
      'https://riverside-pottery.co.za/studio/services/',
      'https://riverside-pottery.co.za/studio/services/index.html#prices',
      'https://riverside-pottery.co.za/studio/blog/',
      'https://riverside-pottery.co.za/studio/files/price-list.pdf',
      'https://riverside-pottery.co.za/studio/services/?m=spring&s=',
      'https://riverside-pottery.co.za/about/team/',
      'https://other.example/studio/about/team/'
    );
    expect(only(fine, 'SEO_LINK_OWN_MISSING')).toEqual([]);
    const broken = linking(
      state,
      'en_spring',
      'https://riverside-pottery.co.za/studio/about/team/',
      'https://riverside-pottery.co.za/studio/?p=88',
      'https://riverside-pottery.co.za/studio/about/team/'
    );
    // The same address over plain http, an old site's page file, and one read by its query whatever its file, are too.
    const older = linking(
      state,
      'en_spring',
      'http://riverside-pottery.co.za/studio/about/team/',
      'https://riverside-pottery.co.za/studio/contact.html',
      'https://riverside-pottery.co.za/studio/index.php?p=12',
      'http://other.example/studio/about/team/'
    );
    expect(only(older, 'SEO_LINK_OWN_MISSING').map((f) => f.site)).toEqual([
      'own-link|http://riverside-pottery.co.za/studio/about/team/',
      'own-link|https://riverside-pottery.co.za/studio/contact.html',
      'own-link|https://riverside-pottery.co.za/studio/index.php?p=12'
    ]);
    expect(only(broken, 'SEO_LINK_OWN_MISSING')).toEqual([
      // WordPress read a post by its number; the website has no page for it, whatever is at the address before it.
      expect.objectContaining({
        message: '“Spring pottery classes” links to https://riverside-pottery.co.za/studio/?p=88, where the website has no page.'
      }),
      expect.objectContaining({
        severity: 'warning',
        pillar: 'content',
        message: '“Spring pottery classes” links to https://riverside-pottery.co.za/studio/about/team/, where the website has no page.',
        owner: { kind: 'entry', id: 'en_spring' },
        site: 'own-link|https://riverside-pottery.co.za/studio/about/team/',
        aiFixable: false,
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body' }
      })
    ]);
    for (const f of only(broken, 'SEO_LINK_OWN_MISSING')) expectValidDestination(broken, f);
    // Two posts linking to it are one finding, naming the first and counting the rest, before an address one links to:
    // two posts of the same title are two places.
    const second = run(broken, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_autumn',
      title: 'Spring pottery classes',
      publishedAt: '2027-03-01',
      draft: false,
      excerpt: 'Glazes for autumn.',
      body: POST_BODY
    });
    const both = linking(second, 'en_autumn', 'https://riverside-pottery.co.za/studio/about/team/');
    expect(only(both, 'SEO_LINK_OWN_MISSING').map((f) => f.message)).toEqual([
      '“Spring pottery classes” and 1 other place link to https://riverside-pottery.co.za/studio/about/team/, where the website has no page.',
      '“Spring pottery classes” links to https://riverside-pottery.co.za/studio/?p=88, where the website has no page.'
    ]);
    // An old address that leads nowhere answers nothing; one kept working answers it, and so does a page made there.
    expect(only(run(broken, { type: 'redirect.add', from: '/about/team/', to: '/nowhere/' }), 'SEO_LINK_OWN_MISSING')).toHaveLength(2);
    expect(
      only(run(broken, { type: 'redirect.add', from: '/about/team/', pageId: 'pg_services' }), 'SEO_LINK_OWN_MISSING').map((f) => f.site)
    ).toEqual(['own-link|https://riverside-pottery.co.za/studio/?p=88']);
    expect(
      only(run(broken, { type: 'page.create', title: 'Team', route: '/about/team/' }), 'SEO_LINK_OWN_MISSING').map((f) => f.site)
    ).toEqual(['own-link|https://riverside-pottery.co.za/studio/?p=88']);
    // A draft there is left to the export, which already stops at links to a draft.
    expect(
      only(run(broken, { type: 'page.create', title: 'Team', route: '/about/team/', draft: true }), 'SEO_LINK_OWN_MISSING').map(
        (f) => f.site
      )
    ).toEqual(['own-link|https://riverside-pottery.co.za/studio/?p=88']);
    // Without a public URL, no address is the site's own.
    expect(only(run(broken, { type: 'site.update', baseUrl: '' }), 'SEO_LINK_OWN_MISSING')).toEqual([]);
  });

  it('says when a picture in a published post has no description, as Project health does', () => {
    const { state } = auditSite();
    const body: RichText = POST_BODY.map((b) => (b.type === 'image' && b.assetId === 'img_bowls' ? { ...b, alt: '  ' } : b));
    const s = run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body });
    const [f] = runSeoAudit(s);
    expect(f).toMatchObject({
      code: 'ALT_MISSING',
      severity: 'warning',
      pillar: 'agentic',
      owner: { kind: 'entry', id: 'en_spring' },
      site: 'body|alt|1',
      aiFixable: false,
      destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body', picture: 1 }
    });
    // The same finding as Project health's, told apart the same way.
    expect(
      validateState(s)
        .filter((d) => d.code === 'ALT_MISSING')
        .map(diagnosticKey)
    ).toEqual([diagnosticKey(f)]);
    // A decorative picture needs none.
    expect(
      runSeoAudit(
        run(state, {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          body: body.map((b) => (b.type === 'image' ? { ...b, decorative: true } : b))
        })
      )
    ).toEqual([]);
    // Each picture is numbered as the writer shows it.
    const second = POST_BODY.map((b) => (b.type === 'image' && b.assetId === 'img_texture' ? { ...b, decorative: false } : b)) as RichText;
    expect(
      runSeoAudit(run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body: second })).map((f) => [
        f.code,
        f.site,
        f.destination
      ])
    ).toEqual([['ALT_MISSING', 'body|alt|2', { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body', picture: 2 }]]);
  });

  it('says when a post’s headings skip a level below its title', () => {
    const { state } = auditSite();
    const skipped = run(state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      body: [
        { type: 'h2', spans: [{ text: 'Classes' }] },
        { type: 'h4', spans: [{ text: 'Fees' }] },
        { type: 'h2', spans: [{ text: 'Dates' }] }
      ]
    });
    expect(runSeoAudit(skipped)).toEqual([
      expect.objectContaining({
        code: 'SEO_ENTRY_HEADING_SKIP',
        severity: 'warning',
        pillar: 'agentic',
        message: expect.stringContaining('“Fees” is a Heading 4 after a Heading 2'),
        site: 'body|heading|1',
        aiFixable: true,
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body' }
      })
    ]);
    const deeper = run(state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      body: [
        { type: 'h2', spans: [{ text: 'Classes' }] },
        { type: 'h3', spans: [{ text: 'Fees' }] },
        { type: 'h2', spans: [{ text: 'Dates' }] },
        { type: 'h4', spans: [{ text: 'Spring' }] }
      ]
    });
    expect(only(deeper, 'SEO_ENTRY_HEADING_SKIP').map((f) => [f.site, f.aiFixable])).toEqual([['body|heading|3', true]]);
    // Its first heading follows whatever its layout shows above the text, so it is not judged.
    const first = run(state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      body: [
        { type: 'h4', spans: [{ text: 'Fees' }] },
        { type: 'p', spans: [{ text: 'Twenty a class.' }] }
      ]
    });
    expect(only(first, 'SEO_ENTRY_HEADING_SKIP')).toEqual([]);
  });

  it('leads every finding to something the project has, in a fixed order, the same on every run', () => {
    const { state, services } = auditSite();
    let s = run(
      state,
      {
        type: 'site.update',
        socialImage: null,
        favicon: null,
        identity: { sameAs: null },
        llmsTxt: false,
        noindex: true,
        crawlerPolicy: { preset: 'custom', overrides: { 'OAI-SearchBot': 'disallow' } }
      },
      { type: 'page.update', pageId: state.site.homePageId, noindex: true },
      { type: 'page.update', pageId: services, seoTitle: 'Short', description: '' },
      { type: 'page.create', pageId: 'pg_lost', title: 'Lost', route: '/lost/' },
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_spring',
        body: [
          { type: 'h2', spans: [{ text: 'Fees', link: { type: 'page', target: services } }] },
          { type: 'h4', spans: [{ text: 'Spring' }] },
          { type: 'image', assetId: 'img_bowls', alt: '' },
          { type: 'p', spans: [{ text: 'here', link: { type: 'page', target: services } }] }
        ]
      }
    );
    s = copy(s);
    addMenuItem(s, 'More', { type: 'page', target: services });
    const found = runSeoAudit(s);
    for (const f of found) expectValidDestination(s, f);
    expect(new Set(found.map(diagnosticKey)).size).toBe(found.length);
    // Pillars in their order, the most serious first within each.
    const order = ['technical', 'entity', 'agentic', 'content', 'social'];
    const ranks = found.map((f) => order.indexOf(f.pillar) * 3 + ['error', 'warning', 'info'].indexOf(f.severity));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(found.map((f) => f.code))).toEqual(
      new Set([
        'SEO_SITE_NOINDEX',
        'SEO_HOME_NOINDEX',
        'SEO_ENTITY_SAME_AS_MISSING',
        'SEO_ENTRY_HEADING_SKIP',
        'ALT_MISSING',
        'SEO_AI_SEARCH_CRAWLERS_BLOCKED',
        'SEO_TITLE_LENGTH',
        'SEO_DESCRIPTION_INHERITED',
        'SEO_PAGE_UNLINKED',
        'SEO_LINK_TEXT_GENERIC',
        'SEO_SOCIAL_IMAGE_MISSING',
        'SEO_FAVICON_MISSING'
      ])
    );
    for (const f of found) expect(f.explanation.length, f.code).toBeGreaterThan(20);
    expect(JSON.stringify(runSeoAudit(structuredClone(s)))).toBe(JSON.stringify(found));
    // Findings that say where they are fixed do. A collection's index is written in the SEO view, which its finding names.
    for (const f of found)
      if (!['SEO_PAGE_UNLINKED'].includes(f.code) && f.owner?.kind !== 'collection') expect(f.destination, f.code).toBeTruthy();
    expect(found.filter((f) => f.owner?.kind === 'collection')).toEqual([
      expect.objectContaining({
        code: 'SEO_DESCRIPTION_INHERITED',
        owner: { kind: 'collection', id: 'posts' },
        aiFixable: true,
        explanation: expect.stringMatching(/written in the SEO view/)
      })
    ]);
    expect(found.find((f) => f.owner?.kind === 'collection')?.destination).toBeUndefined();
    expect(found.filter((f) => f.code === 'SEO_DESCRIPTION_INHERITED').map((f) => f.owner)).toEqual([
      { kind: 'page', id: services },
      { kind: 'page', id: 'pg_lost' },
      { kind: 'collection', id: 'posts' }
    ]);
    expect(found.find((f) => f.code === 'SEO_AI_SEARCH_CRAWLERS_BLOCKED')?.destination).toEqual({ kind: 'site', field: 'crawlerPolicy' });
    expect(found.find((f) => f.code === 'SEO_SITE_NOINDEX')?.destination).toEqual({ kind: 'site', field: 'noindex' });
  });
});

/** The codes of the rules #1635 added. */
const ISSUE_1635 = [
  'SEO_BASE_URL_PLACEHOLDER',
  'SEO_LINK_PLACEHOLDER',
  'SEO_PUBLISHER_URL_PLACEHOLDER',
  'SEO_PUBLISHER_PROFILE_PLACEHOLDER',
  'SEO_CANONICAL_INVALID',
  'SEO_CANONICAL_INSECURE',
  'SEO_CANONICAL_TARGET_MISSING',
  'SEO_CANONICAL_TARGET_DRAFT',
  'SEO_CANONICAL_TARGET_NOINDEX',
  'SEO_ARCHIVE_EMPTY',
  'SEO_ARCHIVE_UNLINKED',
  'SEO_LOCAL_BUSINESS_DETAILS_MISSING'
];

describe('issue 1635: placeholder addresses, canonical URLs, collection indexes and local businesses', () => {
  const SITE = 'https://riverside-pottery.co.za/studio';
  const withLink = (s: ProjectState, link: unknown, entryId = 'en_spring') =>
    run(s, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId,
      body: [...POST_BODY, { type: 'p', spans: [{ text: 'Book the kilns', link: link as never }] }]
    });

  it('finds none of them on the starters or on a configured site', () => {
    expect(runSeoAudit(auditSite().state)).toEqual([]);
    for (const starter of ['blank', 'business', 'showcase'] as const) {
      const s = run(createStarterState(starter, 'Riverside Studio', false), { type: 'site.update', baseUrl: SITE });
      expect(
        codes(s).filter((c) => ISSUE_1635.includes(c)),
        starter
      ).toEqual([]);
    }
  });

  it('says when the public URL is a reserved example host or this computer', () => {
    const { state } = auditSite();
    for (const [url, host] of [
      ['https://example.com/studio', 'example.com'],
      ['https://shop.example.org', 'shop.example.org'],
      ['https://riverside.example', 'riverside.example'],
      ['https://studio.test', 'studio.test'],
      ['https://studio.invalid', 'studio.invalid'],
      ['https://localhost/studio', 'localhost'],
      ['https://127.0.0.1', '127.0.0.1'],
      ['https://[::1]', '[::1]']
    ]) {
      const found = only(run(state, { type: 'site.update', baseUrl: url }), 'SEO_BASE_URL_PLACEHOLDER');
      expect(found, url).toEqual([
        expect.objectContaining({
          severity: 'warning',
          pillar: 'technical',
          site: 'baseUrl',
          aiFixable: false,
          destination: { kind: 'site', field: 'baseUrl' },
          message: expect.stringContaining(`is on ${host}`)
        })
      ]);
    }
    // A host that only has the words in it is a real one; one that can't be used is said as that alone.
    expect(codes(run(state, { type: 'site.update', baseUrl: 'https://notexample.com' }))).toEqual([]);
    expect(codes(run(state, { type: 'site.update', baseUrl: 'https://example.community' }))).toEqual([]);
    const plain = copy(state);
    plain.site.baseUrl = 'http://studio.example';
    expect(codes(plain).filter((c) => c.startsWith('SEO_BASE_URL'))).toEqual(['SEO_BASE_URL_INVALID']);
    // http:// on this computer is an address the site can be built for (#2916), and still this computer's own.
    plain.site.baseUrl = 'http://localhost';
    expect(codes(plain).filter((c) => c.startsWith('SEO_BASE_URL'))).toEqual(['SEO_BASE_URL_PLACEHOLDER']);
  });

  it('says a folder set alone gives the site no address to link to (#2916)', () => {
    const { state } = auditSite();
    const found = only(run(state, { type: 'site.update', baseUrl: '/handbook/' }), 'SEO_BASE_URL_MISSING');
    expect(found).toEqual([
      expect.objectContaining({
        severity: 'warning',
        site: 'baseUrl',
        aiFixable: false,
        message: 'The public site URL names only the folder /handbook, with no address.',
        destination: { kind: 'site', field: 'baseUrl' }
      })
    ]);
    expect(
      codes(run(state, { type: 'site.update', baseUrl: 'http://intranet.local/handbook' })).filter((c) => c.startsWith('SEO_BASE_URL'))
    ).toEqual([]);
  });

  it('says when a link the website shows leads to a placeholder or local address, leading to the link', () => {
    const { state } = auditSite();
    const local = only(withLink(state, { type: 'url', target: 'http://127.0.0.1:5173/kilns/' }), 'SEO_LINK_PLACEHOLDER');
    expect(local).toEqual([
      expect.objectContaining({
        severity: 'warning',
        pillar: 'content',
        owner: { kind: 'entry', id: 'en_spring' },
        message:
          '“Spring pottery classes” links to http://127.0.0.1:5173/kilns/, which is on 127.0.0.1, which each visitor’s own computer answers.',
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body' }
      })
    ]);
    for (const target of [
      'https://example.com/',
      'https://www.example.net/a',
      'https://kilns.test/',
      'https://x.invalid',
      'http://localhost:3000/',
      'https://dev.localhost/',
      'https://[::1]:8080/'
    ])
      expect(codes(withLink(state, { type: 'url', target })), target).toContain('SEO_LINK_PLACEHOLDER');
    // A real host, one that only names an example in its query, an email address and a draft's link are not judged.
    expect(local[0].explanation).toMatch(/^An address on this computer works only while/);
    expect(only(withLink(state, { type: 'url', target: 'https://kilns.test/' }), 'SEO_LINK_PLACEHOLDER')[0].explanation).toMatch(
      /^Example and test addresses are reserved/
    );
    for (const link of [
      { type: 'url', target: 'https://notexample.com/?next=https://example.org' },
      { type: 'email', target: 'hello@example.com' },
      { type: 'tel', target: '+27215550134' }
    ])
      expect(codes(withLink(state, link)), link.target).toEqual([]);
    expect(
      codes(
        run(withLink(state, { type: 'url', target: 'https://example.com/' }), {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          draft: true
        })
      )
    ).not.toContain('SEO_LINK_PLACEHOLDER');
    // The shared header's link leads to its element.
    const menu = copy(state);
    const nodeId = addMenuItem(menu, 'Shop', { type: 'url', target: 'https://shop.example/' });
    expect(only(menu, 'SEO_LINK_PLACEHOLDER')).toEqual([
      expect.objectContaining({
        owner: { kind: 'shell', id: 'header' },
        nodeId,
        message:
          'The shared header links to https://shop.example/, which is on shop.example, a placeholder address that is nobody’s website.',
        destination: { kind: 'element', owner: { kind: 'shell', id: 'header' }, nodeId }
      })
    ]);
  });

  it('says when the publisher’s web address or a profile is a placeholder, leading to its field', () => {
    const { state } = auditSite();
    const s = run(state, {
      type: 'site.update',
      identity: {
        url: 'https://riverside.example/',
        sameAs: ['https://www.wikidata.org/wiki/Q123456', 'https://localhost/me', 'https://profiles.example.com/riverside']
      }
    });
    expect(only(s, 'SEO_PUBLISHER_URL_PLACEHOLDER')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        pillar: 'entity',
        site: 'identity.url',
        destination: { kind: 'site', field: 'publisherUrl' },
        message:
          'The publisher’s web address https://riverside.example/ is on riverside.example, a placeholder address that is nobody’s website.'
      })
    ]);
    expect(only(s, 'SEO_PUBLISHER_PROFILE_PLACEHOLDER').map((f) => [f.site, f.destination])).toEqual([
      ['sameAs|https://localhost/me', { kind: 'site', field: 'sameAs' }],
      ['sameAs|https://profiles.example.com/riverside', { kind: 'site', field: 'sameAs' }]
    ]);
    expect(destinationLabel({ kind: 'site', field: 'publisherUrl' })).toBe('Go to publisher’s web address');
    // A real address of the publisher's own is fine.
    expect(codes(run(state, { type: 'site.update', identity: { url: 'https://riverside-pottery.co.za/' } }))).toEqual([]);
  });

  it('says when a listed page’s or post’s canonical URL can’t be used, is insecure, or names a page search engines can’t list', () => {
    const { state, services, home } = auditSite();
    const canonical = (s: ProjectState, url: unknown) => {
      const c = copy(s);
      c.pages[services].seo = { ...c.pages[services].seo, canonical: url as string };
      return c;
    };
    const on = (s: ProjectState) => runSeoAudit(s).filter((f) => f.code.startsWith('SEO_CANONICAL'));
    const dest = { kind: 'pageSeo', pageId: services, field: 'canonical' };
    // Its own address, another listed page, the collection's index, another site's page and a file of the site are fine.
    for (const url of [
      `${SITE}/services/`,
      `${SITE}/`,
      `${SITE}/blog/`,
      `${SITE}/blog/spring-pottery-classes/`,
      'https://magazine.co.za/classes/',
      `${SITE}/files/brochure.pdf`
    ])
      expect(on(canonical(state, url)), url).toEqual([]);
    expect(on(canonical(state, 'not a url'))).toEqual([
      expect.objectContaining({
        code: 'SEO_CANONICAL_INVALID',
        severity: 'warning',
        pillar: 'technical',
        owner: { kind: 'page', id: services },
        site: 'canonical',
        destination: dest,
        message: expect.stringContaining('“Services” has a canonical URL that can’t be used: ')
      })
    ]);
    expect(on(canonical(state, 42)).map((f) => f.code)).toEqual(['SEO_CANONICAL_INVALID']);
    expect(on(canonical(state, 'http://magazine.co.za/classes/'))).toEqual([
      expect.objectContaining({ code: 'SEO_CANONICAL_INSECURE', destination: dest })
    ]);
    expect(on(canonical(state, `${SITE}/nowhere/`))).toEqual([
      expect.objectContaining({
        code: 'SEO_CANONICAL_TARGET_MISSING',
        message: `“Services” names ${SITE}/nowhere/ as its canonical URL: an address where the website has no page.`,
        destination: dest
      })
    ]);
    const drafted = run(
      state,
      { type: 'page.create', pageId: 'pg_winter', title: 'Winter', route: '/winter/' },
      { type: 'page.update', pageId: 'pg_winter', draft: true }
    );
    expect(on(canonical(drafted, `${SITE}/winter/`)).map((f) => f.code)).toEqual(['SEO_CANONICAL_TARGET_DRAFT']);
    expect(on(canonical(run(state, { type: 'page.update', pageId: home, noindex: true }), `${SITE}/`)).map((f) => f.code)).toEqual([
      'SEO_CANONICAL_TARGET_NOINDEX'
    ]);
    // A page search engines are not to list, or a draft, is not judged.
    expect(on(run(canonical(state, 'not a url'), { type: 'page.update', pageId: services, noindex: true }))).toEqual([]);
    expect(on(run(canonical(state, `${SITE}/nowhere/`), { type: 'page.update', pageId: services, draft: true }))).toEqual([]);
    // A folder is judged whatever its name; a file is not.
    expect(on(canonical(state, `${SITE}/release-1.2/`)).map((f) => f.code)).toEqual(['SEO_CANONICAL_TARGET_MISSING']);
    // A post's leads to its own canonical URL field, for each kind of problem.
    for (const [url, code] of [
      ['not a url', 'SEO_CANONICAL_INVALID'],
      ['http://magazine.co.za/classes/', 'SEO_CANONICAL_INSECURE'],
      [`${SITE}/`, null]
    ] as const) {
      const p = copy(state);
      p.collections.posts.entries.en_spring.seo = { canonical: url };
      expect(
        on(p).map((f) => f.code),
        url
      ).toEqual(code ? [code] : []);
    }
    const post = copy(state);
    post.collections.posts.entries.en_spring.seo = { canonical: `${SITE}/gone/` };
    expect(on(post)).toEqual([
      expect.objectContaining({
        code: 'SEO_CANONICAL_TARGET_MISSING',
        owner: { kind: 'entry', id: 'en_spring' },
        destination: { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'canonical' }
      })
    ]);
    expect(destinationLabel({ kind: 'pageSeo', pageId: services, field: 'canonical' })).toBe('Go to canonical URL');
    expect(destinationLabel({ kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'canonical' })).toBe(
      'Go to canonical URL'
    );
  });

  it('follows an old address kept working to the page it leads to', () => {
    const { state, services } = auditSite();
    const moved = run(exported(state), { type: 'page.update', pageId: services, route: '/classes/' });
    expect(moved.site.redirects).toContainEqual({ from: '/services/', pageId: services });
    const c = copy(moved);
    c.pages[c.site.homePageId].seo = { ...c.pages[c.site.homePageId].seo, canonical: `${SITE}/services/` };
    expect(codes(c).filter((x) => x.startsWith('SEO_CANONICAL'))).toEqual([]);
    c.pages[services].seo = { ...c.pages[services].seo, noindex: true };
    expect(codes(c).filter((x) => x.startsWith('SEO_CANONICAL'))).toEqual(['SEO_CANONICAL_TARGET_NOINDEX']);
  });

  it('says when a collection’s index lists nothing, or nothing outside the collection links to it', () => {
    const { state } = auditSite();
    // Its only entry a draft, the index lists nothing.
    const empty = run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: true });
    expect(only(empty, 'SEO_ARCHIVE_EMPTY')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        pillar: 'content',
        owner: { kind: 'collection', id: 'posts' },
        site: 'archive',
        aiFixable: false,
        message: expect.stringMatching(/publishes an index at \/blog\/ with no published entries to list\.$/),
        // Its entries, and the settings that turn its index off (#4213).
        destination: { kind: 'collection', collectionId: 'posts' }
      })
    ]);
    for (const f of only(empty, 'SEO_ARCHIVE_EMPTY')) expectValidDestination(empty, f);
    expect(codes(empty)).not.toContain('SEO_ARCHIVE_UNLINKED');
    // With the header's Journal link gone, nothing leads to it: its own entry's text does not count.
    const unlinked = copy(state);
    const header = headerOf(unlinked);
    header.props.links = (header.props.links as Array<{ id: string }>).filter((i) => i.id !== 'i_journal');
    expect(only(unlinked, 'SEO_ARCHIVE_UNLINKED')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        owner: { kind: 'collection', id: 'posts' },
        site: 'incoming-links',
        aiFixable: true,
        message: expect.stringMatching(
          /^No link on the rest of the site leads to “.+”: neither its index at \/blog\/ nor any of its entries\.$/
        )
      })
    ]);
    expect(codes(withLink(unlinked, { type: 'collection', target: 'posts' }))).toContain('SEO_ARCHIVE_UNLINKED');
    // A link from a page to one of its entries, to its index, or to its index's address does.
    for (const link of [
      { type: 'entry', target: 'en_spring' },
      { type: 'collection', target: 'posts' },
      { type: 'url', target: `${SITE}/blog/` },
      { type: 'url', target: `${SITE}/blog/spring-pottery-classes/` }
    ]) {
      const linked = copy(unlinked);
      addMenuItem(linked, 'Journal', link);
      expect(codes(linked), JSON.stringify(link)).not.toContain('SEO_ARCHIVE_UNLINKED');
    }
    // A collection without an index page is not judged, with entries or without.
    for (const base of [empty, unlinked]) {
      const noIndex = copy(base);
      noIndex.collections.posts.settings.pages = { detail: true, archive: false };
      expect(codes(noIndex).filter((c) => c.startsWith('SEO_ARCHIVE'))).toEqual([]);
    }
    // A link in a page's own content counts; one in the collection's own entry layout does not.
    const fromPage = run(
      unlinked,
      {
        type: 'node.insert',
        newNodeId: 'n_journal',
        owner: { kind: 'page', id: unlinked.site.homePageId },
        parentId: null,
        componentId: 'cta.banner'
      },
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: unlinked.site.homePageId },
        nodeId: 'n_journal',
        prop: 'primaryLink',
        value: { type: 'collection', target: 'posts' }
      }
    );
    expect(codes(fromPage)).not.toContain('SEO_ARCHIVE_UNLINKED');
    const layout = { kind: 'template', id: 'posts' } as const;
    const fromLayout = run(
      unlinked,
      { type: 'node.insert', newNodeId: 'n_journal', owner: layout, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: layout, nodeId: 'n_journal', prop: 'primaryLink', value: { type: 'collection', target: 'posts' } }
    );
    expect(codes(fromLayout)).toContain('SEO_ARCHIVE_UNLINKED');
    // A header only the collection's own pages show (every page hides it) brings no one in.
    const hidden = copy(unlinked);
    addMenuItem(hidden, 'Journal', { type: 'collection', target: 'posts' });
    for (const p of Object.values(hidden.pages)) p.showHeader = false;
    expect(codes(hidden)).toContain('SEO_ARCHIVE_UNLINKED');
  });

  it('counts a collection loop on a page that links each row to its entry, and an index layout’s links', () => {
    const { state } = auditSite();
    const unlinked = copy(state);
    const header = headerOf(unlinked);
    header.props.links = (header.props.links as Array<{ id: string }>).filter((i) => i.id !== 'i_journal');
    const owner = { kind: 'page', id: unlinked.site.homePageId } as const;
    const looped = (field: 'link' | 'when' | null) => {
      let s = run(
        unlinked,
        { type: 'node.insert', newNodeId: 'n_box', owner, parentId: null, primitive: 'container' },
        { type: 'node.insert', newNodeId: 'n_loop', owner, parentId: 'n_box', primitive: 'repeat', query: { collectionId: 'posts' } },
        { type: 'node.insert', newNodeId: 'n_card', owner, parentId: 'n_loop', primitive: 'container' },
        { type: 'node.insert', newNodeId: 'n_view', owner, parentId: 'n_card', primitive: 'button', text: 'Read the post' }
      );
      if (field) s = run(s, { type: 'node.setBinding', owner, nodeId: 'n_view', field, binding: { $item: 'entryLink' } });
      return s;
    };
    // The row's button, inside its card, links to the post.
    expect(codes(looped('link'))).not.toContain('SEO_ARCHIVE_UNLINKED');
    // A loop that lists the posts without linking to them leads nowhere, even one that shows a button only when a post has a page.
    expect(codes(looped(null))).toContain('SEO_ARCHIVE_UNLINKED');
    expect(codes(looped('when'))).toContain('SEO_ARCHIVE_UNLINKED');
    // The index's own layout: its placeholder link is reported, and its link to another collection reaches it.
    const archive = { kind: 'archive', id: 'posts' } as const;
    const s = run(
      state,
      { type: 'collection.create', collectionId: 'work', name: 'Work' },
      {
        type: 'entry.create',
        collectionId: 'work',
        entryId: 'en_mill',
        title: 'The old mill',
        publishedAt: '2027-01-02',
        draft: false,
        excerpt: 'Restoring the old mill by the river, one beam at a time.'
      },
      { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' },
      { type: 'node.insert', newNodeId: 'n_shop', owner: archive, parentId: null, componentId: 'cta.banner' },
      {
        type: 'instance.setProp',
        owner: archive,
        nodeId: 'n_shop',
        prop: 'primaryLink',
        value: { type: 'url', target: 'https://shop.example/' }
      },
      { type: 'node.insert', newNodeId: 'n_work', owner: archive, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: archive, nodeId: 'n_work', prop: 'primaryLink', value: { type: 'collection', target: 'work' } }
    );
    expect(only(s, 'SEO_LINK_PLACEHOLDER')).toEqual([
      expect.objectContaining({
        owner: archive,
        nodeId: 'n_shop',
        message: expect.stringMatching(/^The .+ index layout links to https:\/\/shop\.example\/, /),
        destination: { kind: 'element', owner: archive, nodeId: 'n_shop' }
      })
    ]);
    expect(only(s, 'SEO_ARCHIVE_UNLINKED')).toEqual([]);
    for (const f of runSeoAudit(s)) expectValidDestination(s, f);
  });

  it('says when a local business has no address or service area, or no telephone number or opening hours, leading to Site details', () => {
    const { state } = auditSite();
    const local = (identity: Record<string, unknown>) =>
      only(
        run(state, { type: 'site.update', identity: { kind: 'LocalBusiness', name: 'Riverside Studio', ...identity } as never }),
        'SEO_LOCAL_BUSINESS_DETAILS_MISSING'
      );
    expect(local({})).toEqual([
      expect.objectContaining({
        severity: 'warning',
        pillar: 'entity',
        site: 'identity.local',
        aiFixable: false,
        destination: { kind: 'site', field: 'identity' },
        message: 'The site is published by a local business with no address or service area, and no telephone number or opening hours.'
      })
    ]);
    expect(local({ address: '12 River Road, Riverside' }).map((f) => f.message)).toEqual([
      'The site is published by a local business with no telephone number or opening hours.'
    ]);
    expect(local({ telephone: '+27 21 555 0134', openingHours: ['Mo-Fr 09:00-17:00'] }).map((f) => f.message)).toEqual([
      'The site is published by a local business with no address or service area.'
    ]);
    // The parts of a postal address are an address its structured data gives, without the line the site shows (#4107),
    // once they place the business: a street, a town or a postal code, each on its own. A region or a country does not.
    expect(local({ telephone: '+27 21 555 0134', streetAddress: '12 River Road', addressLocality: 'Riverside' })).toEqual([]);
    for (const part of [{ streetAddress: '12 River Road' }, { addressLocality: 'Riverside' }, { postalCode: '7700' }])
      expect(local({ telephone: '+27 21 555 0134', ...part }), Object.keys(part)[0]).toEqual([]);
    expect(local({ telephone: '+27 21 555 0134', addressRegion: 'Western Cape', addressCountry: 'ZA' }).map((f) => f.message)).toEqual([
      'The site is published by a local business with no address or service area.'
    ]);
    // A business placed by them still needs a way to reach it.
    expect(local({ streetAddress: '12 River Road', postalCode: '7700' }).map((f) => f.message)).toEqual([
      'The site is published by a local business with no telephone number or opening hours.'
    ]);
    // A business that works where its customers are names the areas it serves instead of a street address (#2161).
    expect(local({ telephone: '+27 21 555 0134', areaServed: ['Cape Town Southern Suburbs', 'Atlantic Seaboard'] })).toEqual([]);
    expect(local({ areaServed: ['Cape Town Southern Suburbs'], openingHours: ['Mo-Fr 08:00-17:00'] })).toEqual([]);
    expect(local({ address: '12 River Road, Riverside', areaServed: ['Riverside'], telephone: '+27 21 555 0134' })).toEqual([]);
    expect(local({ areaServed: ['Cape Town Southern Suburbs'] }).map((f) => f.message)).toEqual([
      'The site is published by a local business with no telephone number or opening hours.'
    ]);
    // A service area edited into the file in a shape the website can't use says nothing of where the business works.
    const unusableArea = copy(state);
    unusableArea.site.identity = {
      kind: 'LocalBusiness',
      name: 'Riverside Studio',
      telephone: '+27 21 555 0134',
      areaServed: [42, 'x'.repeat(101)]
    } as never;
    expect(only(unusableArea, 'SEO_LOCAL_BUSINESS_DETAILS_MISSING').map((f) => f.message)).toEqual([
      'The site is published by a local business with no address or service area.'
    ]);
    expect(local({ address: '12 River Road, Riverside', email: 'hello@riverside-pottery.co.za' }).map((f) => f.message)).toEqual([
      'The site is published by a local business with no telephone number or opening hours.'
    ]);
    const malformed = copy(state);
    malformed.site.identity = {
      kind: 'LocalBusiness',
      name: 'Riverside Studio',
      address: '12 River Road, Riverside',
      telephone: 'call us',
      openingHours: ['whenever']
    } as never;
    expect(codes(malformed)).toContain('SEO_LOCAL_BUSINESS_DETAILS_MISSING');
    expect(local({ address: '12 River Road, Riverside', telephone: '+27 21 555 0134' })).toEqual([]);
    expect(local({ address: '12 River Road, Riverside', openingHours: ['Mo-Fr 09:00-17:00'] })).toEqual([]);
    // An organization or a person needs neither.
    expect(codes(run(state, { type: 'site.update', identity: { kind: 'Person', name: 'Ann Potter' } }))).not.toContain(
      'SEO_LOCAL_BUSINESS_DETAILS_MISSING'
    );
  });
});

describe('the audit runner', () => {
  it('runs a feature’s own rules beside the baseline and refuses two rules of one name', () => {
    const { state } = auditSite();
    const entity: SeoAuditRule = {
      id: 'entity-identity',
      check: () => [
        {
          severity: 'warning',
          code: 'SEO_ENTITY_MISSING',
          message: 'The site does not say who runs it.',
          pillar: 'entity',
          explanation: 'Answer engines check a site’s identity before citing it.',
          aiFixable: false
        }
      ]
    };
    expect(runSeoAudit(state, [entity]).map((f) => f.code)).toEqual(['SEO_ENTITY_MISSING']);
    // Its findings take their place among the baseline's by pillar.
    expect(runSeoAudit(run(state, { type: 'site.update', favicon: null, baseUrl: '' }), [entity]).map((f) => f.code)).toEqual([
      'SEO_BASE_URL_MISSING',
      'SEO_ENTITY_MISSING',
      'SEO_FAVICON_MISSING'
    ]);
    expect(() => runSeoAudit(state, [entity, entity])).toThrow(/both called entity-identity/);
    expect(() => runSeoAudit(state, [{ id: BASELINE_SEO_RULES[0].id, check: () => [] }])).toThrow(/both called/);
    // The same finding from two rules is listed once.
    expect(runSeoAudit(state, [entity, { ...entity, id: 'entity-again' }]).map((f) => f.code)).toEqual(['SEO_ENTITY_MISSING']);
  });

  it('reads damaged documents without failing', () => {
    const { state } = auditSite();
    const s = copy(state);
    (s.collections.posts.entries.en_spring as { body: unknown }).body = [{ type: 'nonsense' }];
    (s.pages[s.site.homePageId].seo as { title: unknown }).title = 7;
    s.site.pageOrder.push('pg_missing');
    (s.collections.posts.entries.en_spring as { featuredImage: unknown }).featuredImage = 'img_bowls';
    (s.assets.assets.img_bowls as { file: unknown }).file = null;
    s.site.favicon = null;
    // A page with no address and an entry that is not one, as a hand edit might leave them.
    s.pages.pg_broken = { ...structuredClone(s.pages[s.site.homePageId]), id: 'pg_broken', route: null as never };
    (s.collections.posts.entries as Record<string, unknown>).en_null = null;
    // The rest of the site is judged all the same.
    expect(codes(s)).toContain('SEO_FAVICON_MISSING');
  });
});

describe('editor destinations for SEO findings', () => {
  it('names each kind’s button, and is never an export note’s to track', () => {
    const { state, services } = auditSite();
    expect(destinationLabel({ kind: 'pageSeo', pageId: services, field: 'title' })).toBe('Go to Search & sharing');
    expect(destinationLabel({ kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'excerpt' })).toBe('Open post');
    expect(destinationLabel({ kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body', picture: 2 })).toBe(
      'Go to picture'
    );
    expect(destinationLabel({ kind: 'element', owner: { kind: 'shell', id: 'header' }, nodeId: 'n1' })).toBe('Show on page');
    for (const destination of [
      { kind: 'pageSeo', pageId: services, field: 'title' },
      { kind: 'entry', collectionId: 'posts', entryId: 'en_spring', field: 'body' },
      { kind: 'element', owner: { kind: 'shell', id: 'header' }, nodeId: 'n1' }
    ] as EditorDestination[])
      expect(noteState(state, { message: 'x', destination }, [])).toBeNull();
  });
});

describe('the header’s search link counts as a link to the Search page (#3279)', () => {
  const withSearch = (showSearch: boolean) => {
    const { state } = auditSite();
    const s = run(
      state,
      { type: 'page.create', pageId: 'pg_search', title: 'Search', route: '/search/' },
      {
        type: 'page.update',
        pageId: 'pg_search',
        seoTitle: 'Search the studio · Riverside Studio',
        description: 'Search every page and post of the Riverside Studio website by the words you are looking for.'
      },
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_search' }, componentId: 'site.search', index: 0 }
    );
    const header = headerOf(s);
    header.props = { ...header.props, showSearch };
    return s;
  };
  const unlinked = (s: ProjectState) => only(s, 'SEO_PAGE_UNLINKED').map((f) => f.owner?.id);

  it('is no warning while the shared header shows search', () => {
    expect(unlinked(withSearch(true))).not.toContain('pg_search');
  });

  it('still warns while the header leaves search off', () => {
    expect(unlinked(withSearch(false))).toContain('pg_search');
  });

  it('does not count a header only the Search page shows', () => {
    const s = withSearch(true);
    for (const id of s.site.pageOrder) s.pages[id].showHeader = id === 'pg_search';
    s.collections = {};
    expect(unlinked(s)).toContain('pg_search');
  });
});
