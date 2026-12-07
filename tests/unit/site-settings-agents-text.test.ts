/**
 * Site styles' Site search, AI agents and Visitor text sections: what their closed headings say, the language names, the warning
 * for a wording that leaves out a fill-in, and the marks a changed wording carries.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectState, SiteDoc } from '@shared/types';
import { VISITOR_TEXT_GROUPS, type VisitorTextField } from '@shared/visitor-text';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const AGENTS_PATH = '../../src/renderer/src/panels/AgentDiscovery';
const VISITOR_PATH = '../../src/renderer/src/panels/VisitorText';
const SEARCH_PATH = '../../src/renderer/src/panels/SiteSearchFields';
type SearchProps = { state: Pick<ProjectState, 'site'>; onChange: (patch: Record<string, unknown>) => unknown };
let siteSearchScope: (site: SiteDoc) => string;
let SiteSearchFields: FunctionComponent<SearchProps>;
type VisitorProps = { state: Pick<ProjectState, 'site' | 'pages'>; onCommit: () => unknown };
let agentsScope: (site: SiteDoc) => string;
type AgentsProps = { state: ProjectState; onChange: (patch: Record<string, unknown>) => unknown };
let AgentDiscoveryFields: FunctionComponent<AgentsProps>;
let changedVisitorText: (site: SiteDoc) => number;
let visitorTextScope: (site: SiteDoc) => string | undefined;
let languageName: (code: string) => string;
let missingFills: (f: VisitorTextField, text: string) => string[];
let VisitorTextFields: FunctionComponent<VisitorProps>;

beforeAll(async () => {
  ({ siteSearchScope, SiteSearchFields } = (await import(/* @vite-ignore */ SEARCH_PATH)) as {
    siteSearchScope: typeof siteSearchScope;
    SiteSearchFields: typeof SiteSearchFields;
  });
  ({ agentsScope, AgentDiscoveryFields } = (await import(/* @vite-ignore */ AGENTS_PATH)) as {
    agentsScope: typeof agentsScope;
    AgentDiscoveryFields: typeof AgentDiscoveryFields;
  });
  ({ changedVisitorText, visitorTextScope, languageName, missingFills, VisitorTextFields } = (await import(
    /* @vite-ignore */ VISITOR_PATH
  )) as {
    changedVisitorText: typeof changedVisitorText;
    visitorTextScope: typeof visitorTextScope;
    languageName: typeof languageName;
    missingFills: typeof missingFills;
    VisitorTextFields: typeof VisitorTextFields;
  });
});

const field = (key: string): VisitorTextField => VISITOR_TEXT_GROUPS.flatMap((g) => g.fields).find((f) => f.key === key)!;
const site = (extra: Partial<SiteDoc>) => ({ language: 'en', pageOrder: [], ...extra }) as unknown as SiteDoc;

describe('Site search', () => {
  const shown = (extra: Partial<SiteDoc>) =>
    renderToStaticMarkup(createElement(SiteSearchFields, { state: { site: site(extra) }, onChange: () => {} }));

  it('says in its closed heading which search the website runs', () => {
    expect(siteSearchScope(site({}))).toBe('Own index');
    expect(siteSearchScope(site({ search: { endpoint: 'https://search.example.com/api/search' } }))).toBe('Own index');
    expect(siteSearchScope(site({ search: { provider: 'searchsocket' } }))).toBe('Upstash search');
  });

  it('asks for the SearchSocket address only once SearchSocket is chosen, and says searches fail without one that works', () => {
    expect(shown({})).not.toContain('site-search-endpoint');
    const empty = shown({ search: { provider: 'searchsocket' } });
    expect(empty).toContain('id="site-search-endpoint"');
    expect(empty).toContain('Searches fail until it is set');
    // An address written by hand that the website cannot ask is shown with what is wrong with it.
    const plain = shown({ search: { provider: 'searchsocket', endpoint: 'http://search.example.com/api/search' } });
    expect(plain).toContain('must start with https://');
    expect(plain).toContain('Searches fail until it is corrected.');
    const working = shown({ search: { provider: 'searchsocket', endpoint: 'https://search.example.com/api/search' } });
    expect(working).not.toContain('Searches fail');
    expect(working).toContain('The editor’s preview searches this site’s own index');
  });

  it('offers Upstash search by the service’s name, with what it needs and where to set it up (#3602)', () => {
    const own = shown({});
    expect(own).toContain('Upstash search (SearchSocket)');
    expect(own).not.toContain('data-testid="site-search-setup"');
    const upstash = shown({ search: { provider: 'searchsocket' } });
    expect(upstash).toContain('data-testid="site-search-setup"');
    expect(upstash).toContain('Upstash Vector index');
    // Upstash no longer offers the BGE model SearchSocket's Quickstart names; the panel names the one to pick.
    expect(upstash).toContain('openai/text-embedding-3-small');
    expect(upstash).toContain('UPSTASH_VECTOR_REST_URL');
    expect(upstash).toContain('UPSTASH_VECTOR_REST_TOKEN');
    expect(upstash).toContain('data-url="https://console.upstash.com/vector"');
    expect(upstash).toContain('data-url="https://github.com/gregpriday/searchsocket#quickstart"');
    expect(upstash).toContain('Create an Upstash Vector index');
    expect(upstash).toContain('Set up and deploy SearchSocket');
  });
});

describe('AI agents', () => {
  it('says in its closed heading which of its features are on, or how many past two', () => {
    // A new project writes the page index and nothing else.
    expect(agentsScope(site({}))).toBe('Page index on');
    expect(agentsScope(site({ llmsTxt: false, webmcp: true }))).toBe('WebMCP on');
    expect(agentsScope(site({ markdownMirrors: true }))).toBe('Page index and Page copies on');
    expect(agentsScope(site({ llmsTxt: false }))).toBe('All off');
    expect(agentsScope(site({ llmsTxt: false, llmsFull: true, markdownMirrors: true, webmcp: true }))).toBe('3 on');
    expect(agentsScope(site({ llmsFull: true, markdownMirrors: true, webmcp: true }))).toBe('4 on');
    // Traditional search engines only leaves the page index off (#2249).
    expect(agentsScope(site({ crawlerPolicy: { preset: 'search-engines-only' } }))).toBe('All off');
    expect(agentsScope(site({ crawlerPolicy: { preset: 'search-engines-only' }, llmsTxt: true }))).toBe('Page index on');
  });

  it('says when Crawlers keeps AI search and AI assistants out, with the page index off (#2249)', () => {
    const shown = (extra: Partial<SiteDoc>) =>
      renderToStaticMarkup(createElement(AgentDiscoveryFields, { state: { site: site(extra) } as ProjectState, onChange: () => {} }));
    expect(shown({ llmsTxt: false })).not.toContain('agents-ai-blocked');
    const blocked = shown({ crawlerPolicy: { preset: 'search-engines-only' } });
    expect(blocked).toContain('data-testid="agents-ai-blocked"');
    expect(blocked).toMatch(/id="site-llms-txt"[^>]*aria-checked="false"|aria-checked="false"[^>]*id="site-llms-txt"/);
  });
});

describe('Visitor text', () => {
  it('counts the wordings of the author’s own in every language, and says nothing while there are none', () => {
    expect(changedVisitorText(site({}))).toBe(0);
    expect(visitorTextScope(site({}))).toBeUndefined();
    const s = site({
      visitorText: { en: { menu: 'Browse', skipLink: 'Jump to the content' }, fr: { menu: 'Parcourir' } }
    } as Partial<SiteDoc>);
    expect(changedVisitorText(s)).toBe(3);
    expect(visitorTextScope(s)).toBe('3 changed');
  });

  it('names languages in words, keeping a code the system has no name for', () => {
    expect(languageName('en')).toBe('English');
    expect(languageName('fr-CA')).toBe('French (Canada)');
    expect(languageName('qaa')).toBe('qaa');
  });

  it('warns of a fill-in a wording leaves out, but not of one the site adds itself', () => {
    expect(missingFills(field('searchMany'), 'Plenty of pages mention “{query}”')).toEqual(['count']);
    expect(missingFills(field('searchMany'), '{count} pages mention “{query}”')).toEqual([]);
    // An empty field uses the wording shown, which has every fill-in.
    expect(missingFills(field('searchMany'), '  ')).toEqual([]);
    // A post's link puts the title at the end when the wording leaves it out.
    expect(missingFills(field('entryPrevious'), 'Older post')).toEqual([]);
  });

  it('marks a changed wording with its reset and what the empty field would use, and flags a dropped fill-in', () => {
    const state = {
      site: site({ visitorText: { en: { menu: 'Browse', searchMany: 'Plenty of pages mention “{query}”' } } } as Partial<SiteDoc>),
      pages: {}
    } as unknown as Pick<ProjectState, 'site' | 'pages'>;
    const html = renderToStaticMarkup(createElement(VisitorTextFields, { state, onCommit: () => true }));
    expect(html).toContain('aria-label="Set Menu button back to Menu"');
    expect(html).toContain('When empty: <span class="vt-fallback-text" lang="en" dir="ltr">Menu</span>');
    expect(html).toContain('Leaves out {count}, so visitors won’t see it.');
    // Unchanged wordings carry no reset.
    expect(html).not.toContain('Set Skip link back');
    // One language: named in words, with no language choice.
    expect(html).toContain('in English');
    expect(html).not.toContain('<select');
  });

  it('marks each field with the wording’s language and the way it runs, so right-to-left wording keeps its order (#2215)', () => {
    const fields = (extra: Partial<SiteDoc>) => {
      const html = renderToStaticMarkup(
        createElement(VisitorTextFields, {
          state: { site: site(extra), pages: {} } as unknown as Pick<ProjectState, 'site' | 'pages'>,
          onCommit: () => true
        })
      );
      return html.match(/<textarea[^>]*class="textarea vt-input"[^>]*>/g) ?? [];
    };
    const arabic = fields({ language: 'ar' });
    expect(arabic.length).toBeGreaterThan(0);
    for (const tag of arabic) expect(tag).toMatch(/ lang="ar"[^>]* dir="rtl"/);
    // The site's own choice of direction wins for its language, as it does on its pages.
    for (const tag of fields({ language: 'ar', direction: 'ltr' } as Partial<SiteDoc>)) expect(tag).toContain('dir="ltr"');
    for (const tag of fields({})) expect(tag).toMatch(/ lang="en"[^>]* dir="ltr"/);
  });

  it('shows built-in English used for a language with no wording of its own as English, left to right (#2215)', () => {
    const state = {
      site: site({ language: 'fa', visitorText: { fa: { menu: 'منو' }, ar: { searchMany: 'نتائج' } } } as Partial<SiteDoc>),
      pages: {}
    } as unknown as Pick<ProjectState, 'site' | 'pages'>;
    const html = renderToStaticMarkup(createElement(VisitorTextFields, { state, onCommit: () => true }));
    expect(html).toMatch(/<textarea[^>]* lang="fa"[^>]* dir="rtl"[^>]*>منو<\/textarea>/);
    // Persian has no built-in wording: the field's own wording is Persian, what an empty one uses is English.
    expect(html).toContain('When empty: <span class="vt-fallback-text" lang="en" dir="ltr">Menu</span>');
    // Arabic has wording of its own: what an empty field uses is Arabic, right to left.
    const arabic = renderToStaticMarkup(
      createElement(VisitorTextFields, {
        state: {
          site: site({ language: 'ar', visitorText: { ar: { menu: 'القائمة الرئيسية' } } } as Partial<SiteDoc>),
          pages: {}
        } as unknown as Pick<ProjectState, 'site' | 'pages'>,
        onCommit: () => true
      })
    );
    expect(arabic).toContain('When empty: <span class="vt-fallback-text" lang="ar" dir="rtl">القائمة</span>');
    // An English site turned right to left still shows its English fallback left to right.
    const turned = renderToStaticMarkup(
      createElement(VisitorTextFields, {
        state: {
          site: site({ direction: 'rtl', visitorText: { en: { menu: 'Browse' } } } as Partial<SiteDoc>),
          pages: {}
        } as unknown as Pick<ProjectState, 'site' | 'pages'>,
        onCommit: () => true
      })
    );
    expect(turned).toMatch(/<textarea[^>]* lang="en"[^>]* dir="rtl"[^>]*>Browse<\/textarea>/);
    expect(turned).toContain('When empty: <span class="vt-fallback-text" lang="en" dir="ltr">Menu</span>');
  });
});
