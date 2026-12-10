/**
 * Starters for a workspace in front of the canvas (#2059): the SEO view's Overview or an archive, a post in the writer,
 * a component edited everywhere and a collection layout each offer starters about what they show, in Edit and in Ask,
 * never about the page out of sight under them.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ElementRef, ProjectState } from '@shared/types';
import type { SeoFinding } from '@shared/seo';
import { createStarterState } from '@catalogue/starters';
import { runSeoAudit } from '@pipeline/seo-audit';
import { countChatStarters, workspaceStarters, type WorkspaceScope, type WorkspaceStarterInput } from '@shared/chatSuggestions';

const AUDIT = 'Audit the site’s SEO and AI readiness and fix what you can';
const SITE_TEXTS = 'Improve the search titles and meta descriptions of the site’s pages';
const MISSING_ASK = 'Which pages are missing a search title or meta description?';

const biz = () => createStarterState('business', 'Studio', false);
const none: WorkspaceScope = { component: null, selection: null, selectionLabel: null };

const run = (state: ProjectState, scope: Partial<WorkspaceScope>, over: Partial<WorkspaceStarterInput> = {}) =>
  workspaceStarters({ state, scope: { ...none, ...scope }, ask: false, toSelection: false, developerMode: false, ...over });
const texts = (list: ReturnType<typeof run>) => (list ?? []).map((s) => s.text);

/** Only a collection's settings are read: its own, from a source (synced), or with no body (fields alone). */
function withCollection(state: ProjectState, id: string, settings: Record<string, unknown>): ProjectState {
  state.collections = {
    ...state.collections,
    [id]: { settings: { id, name: id, ...settings }, entries: {} } as unknown as ProjectState['collections'][string]
  };
  return state;
}

function expectWorkspace(state: ProjectState, list: ReturnType<typeof run>, ask: boolean) {
  expect(list).not.toBeNull();
  expect(list!.length).toBeGreaterThanOrEqual(2);
  expect(list!.length).toBeLessThanOrEqual(3);
  expect(new Set(texts(list)).size).toBe(list!.length);
  for (const s of list!) {
    expect(s.kind).toBe(ask ? 'ask' : 'workspace');
    // Nothing names a page of the site, the one out of sight under the workspace among them.
    for (const p of Object.values(state.pages)) expect(s.text).not.toContain(`“${p.title}”`);
  }
}

describe('workspace starters', () => {
  it('leave a plain canvas page, selected or not, to the page’s own starters', () => {
    const state = biz();
    const ref: ElementRef = {
      owner: { kind: 'page', id: state.site.homePageId },
      instancePath: [],
      nodeId: state.pages[state.site.homePageId].rootIds[0]
    };
    expect(run(state, {})).toBeNull();
    expect(run(state, {}, { ask: true })).toBeNull();
    expect(run(state, { selection: ref, selectionLabel: 'Hero' }, { toSelection: true })).toBeNull();
  });

  it('offer none in the writer with no post open', () => {
    expect(run(biz(), { empty: true })).toEqual([]);
    expect(run(biz(), { empty: true }, { ask: true })).toEqual([]);
  });

  it('are counted for the editor’s timing marks when a workspace is in front, and not otherwise', () => {
    let worked = 0;
    countChatStarters(() => worked++);
    try {
      run(biz(), {});
      run(biz(), { empty: true });
      expect(worked).toBe(0);
      run(biz(), { empty: true, seo: { view: 'overview' } });
      run(biz(), { post: { collectionId: 'posts', entryId: 'e', title: 'A' } });
      expect(worked).toBe(2);
    } finally {
      countChatStarters(null);
    }
  });

  describe('the SEO view’s Overview', () => {
    const seo = { view: 'overview' as const };

    it('starts from the audit’s findings in Edit, and asks about them in Ask', () => {
      const state = biz();
      const findings = runSeoAudit(state);
      const edit = run(state, { empty: true, seo }, { seoFindings: findings });
      expectWorkspace(state, edit, false);
      // The audit's own first: a starter it found, ahead of the general ones.
      expect(texts(edit)[0]).not.toBe(AUDIT);
      expect(texts(edit)).toContain(AUDIT);
      const ask = run(state, { empty: true, seo }, { ask: true, seoFindings: findings });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('Which SEO findings should I fix first, and why?');
      expect(texts(ask)).toContain('How well can AI agents read and cite this site?');
    });

    it('leads with the site’s pages’ missing descriptions when the audit finds them', () => {
      const state = biz();
      const home = state.site.homePageId;
      const missing: SeoFinding = {
        code: 'SEO_DESCRIPTION_MISSING',
        severity: 'warning',
        message: '',
        pillar: 'content',
        explanation: '',
        aiFixable: true,
        owner: { kind: 'page', id: home },
        destination: { kind: 'pageSeo', pageId: home, field: 'description' }
      };
      expect(texts(run(state, { empty: true, seo }, { seoFindings: [missing] }))).toEqual([
        'Write the missing meta descriptions for the site’s pages',
        AUDIT,
        SITE_TEXTS
      ]);
      expect(texts(run(state, { empty: true, seo }, { ask: true, seoFindings: [missing] }))).toContain(MISSING_ASK);
    });

    it('offers the general starters with no findings, and asks nothing about missing descriptions', () => {
      expect(texts(run(biz(), { empty: true, seo }, { seoFindings: [] }))).toEqual([AUDIT, SITE_TEXTS]);
      const ask = run(biz(), { empty: true, seo }, { ask: true, seoFindings: [] });
      expectWorkspace(biz(), ask, true);
      expect(texts(ask)).not.toContain(MISSING_ASK);
    });
  });

  describe('an SEO archive', () => {
    it('names a collection’s index by its heading', () => {
      const state = biz();
      const edit = run(state, { empty: true, seo: { view: 'archive', collectionId: 'posts', title: 'Field notes' } });
      expectWorkspace(state, edit, false);
      expect(texts(edit)[0]).toBe('Write a better search description for the “Field notes” index');
      const ask = run(state, { empty: true, seo: { view: 'archive', collectionId: 'posts', title: 'Journal' } }, { ask: true });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('What title and description does the site give the “Journal” index in search results?');
    });

    it('offers a category’s archive its description, and a tag’s, which has none of its own, only its name', () => {
      const state = biz();
      const term = (taxonomy: string) => ({
        view: 'archive' as const,
        collectionId: 'posts',
        term: { taxonomy, id: 'kilns' },
        title: 'Kilns'
      });
      expect(texts(run(state, { empty: true, seo: term('categories') }))[0]).toBe(
        'Write a better search description for the “Kilns” archive'
      );
      const tag = run(state, { empty: true, seo: term('tags') });
      expectWorkspace(state, tag, false);
      expect(texts(tag)).toEqual([
        'Suggest a clearer name for the “Kilns” archive in search results, and ask me before renaming it',
        AUDIT
      ]);
    });

    it('offers a synced collection’s index, which changes at its source, only the rest of the site', () => {
      const state = withCollection(biz(), 'feed', { sourceId: 'src_feed' });
      expect(texts(run(state, { empty: true, seo: { view: 'archive', collectionId: 'feed', title: 'Feed' } }))).toEqual([
        AUDIT,
        SITE_TEXTS
      ]);
    });
  });

  describe('a post', () => {
    const post = { collectionId: 'posts', entryId: 'e1', title: 'Glazing at home' };

    it('names the post, by its collection’s noun, in Edit and in Ask', () => {
      const state = biz();
      const edit = run(state, { post }, { entryNoun: 'essay' });
      expectWorkspace(state, edit, false);
      expect(texts(edit)).toEqual([
        'Proofread the essay “Glazing at home” and fix spelling and grammar',
        'Tighten the opening paragraph of the essay “Glazing at home”'
      ]);
      expect(texts(run(state, { post: { ...post, title: 'Kiln care' } }, { entryNoun: 'post' }))[0]).toBe(
        'Proofread the post “Kiln care” and fix spelling and grammar'
      );
      const ask = run(state, { post }, { ask: true, entryNoun: 'essay' });
      expectWorkspace(state, ask, true);
      expect(texts(ask)).toEqual([
        'Summarize the essay “Glazing at home” in a few sentences',
        'What would make the opening of the essay “Glazing at home” clearer?'
      ]);
    });

    it('asks nothing of the opening of an entry with no body', () => {
      const state = withCollection(biz(), 'team', { hasBody: false });
      const scope = { post: { collectionId: 'team', entryId: 'e1', title: 'Ana' } };
      expect(texts(run(state, scope, { entryNoun: 'person' }))).toEqual([
        'Proofread the person “Ana” and fix spelling and grammar',
        'Ask me for any details the person “Ana” is missing, then fill them in'
      ]);
      expect(texts(run(state, scope, { ask: true, entryNoun: 'person' }))[1]).toBe(
        'Which details of the person “Ana” are missing or unclear?'
      );
    });

    it('offers no changes to an entry of a synced collection, which changes at its source, but still answers questions', () => {
      const state = withCollection(biz(), 'feed', { sourceId: 'src_feed' });
      const synced = { ...post, collectionId: 'feed' };
      expect(run(state, { post: synced })).toEqual([]);
      expectWorkspace(state, run(state, { post: synced }, { ask: true }), true);
    });
  });

  describe('a collection layout', () => {
    it('names an entry layout and an index layout apart, in Edit and in Ask', () => {
      const state = biz();
      const entry = run(state, { template: { collectionId: 'posts', name: 'Team' } });
      expectWorkspace(state, entry, false);
      expect(texts(entry)[0]).toBe('Make the title stand out more in the “Team” entry layout');
      const index = run(state, { template: { collectionId: 'posts', archive: true, name: 'Journal' } });
      expectWorkspace(state, index, false);
      expect(texts(index)[0]).toBe('Add more space between the entries in the “Journal” index layout');
      expect(texts(run(state, { template: { collectionId: 'posts', archive: true, name: 'Journal' } }, { ask: true }))[0]).toBe(
        'Which fields does the “Journal” index layout show?'
      );
      const askEntry = run(state, { template: { collectionId: 'posts', name: 'Team' } }, { ask: true });
      expectWorkspace(state, askEntry, true);
      expect(texts(askEntry)[0]).toBe('Which fields does the “Team” entry layout show?');
    });
  });

  describe('a component edited everywhere', () => {
    // Only a code component is told apart, by its kind; any other id stands for a managed design.
    const component = { id: 'design_split_hero', name: 'Split hero' };
    const heading: ElementRef = {
      owner: { kind: 'component', id: component.id },
      instancePath: [],
      nodeId: 'n_heading'
    } as unknown as ElementRef;

    it('names the component in Edit and in Ask', () => {
      const state = biz();
      const edit = run(state, { component });
      expectWorkspace(state, edit, false);
      expect(texts(edit)).toEqual([
        'Make the spacing in “Split hero” work better on phones',
        'Improve the contrast and readability of the text in “Split hero”'
      ]);
      expect(texts(run(state, { component: { ...component, name: 'Price row' } }))[0]).toBe(
        'Make the spacing in “Price row” work better on phones'
      );
      const ask = run(state, { component }, { ask: true });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('Which properties can I change on “Split hero”, and where?');
    });

    it('keeps to a selected element inside it, and to the whole component when the message does not', () => {
      const state = biz();
      const scope = { component, selection: heading, selectionLabel: 'Heading' };
      const edit = run(state, scope, { toSelection: true });
      expectWorkspace(state, edit, false);
      expect(texts(edit)).toEqual(['Make the heading stand out more', 'Improve the spacing around the heading on phones']);
      expect(texts(run(state, scope, { ask: true, toSelection: true }))[0]).toBe(
        'What does the heading in “Split hero” show, and where does it come from?'
      );
      expect(texts(run(state, scope))[0]).toBe('Make the spacing in “Split hero” work better on phones');
    });

    it('offers no change kept to a selected slot outlet that draws nothing, but does to one with a fallback', () => {
      const state = biz();
      const outlet = (children?: string[]) =>
        ({
          id: component.id,
          name: 'Split hero',
          kind: 'managed',
          owner: 'project',
          tree: {
            rootIds: ['n_slot'],
            nodes: {
              n_slot: { id: 'n_slot', kind: 'slot', slot: 'content', ...(children ? { children } : {}) },
              n_fallback: { id: 'n_fallback', kind: 'text', tag: 'p', text: 'Fallback' }
            }
          }
        }) as unknown as ComponentDefinition;
      const scope = { component, selection: { ...heading, nodeId: 'n_slot' } as ElementRef, selectionLabel: 'Content' };
      state.components[component.id] = outlet();
      expect(run(state, scope, { toSelection: true })).toEqual([]);
      state.components[component.id] = outlet(['n_fallback']);
      expect(texts(run(state, scope, { toSelection: true }))).toEqual([
        'Make the content stand out more',
        'Improve the spacing around the content on phones'
      ]);
    });

    it('offers a code component’s source changes only with Developer mode on', () => {
      const state = biz();
      state.components.code_price = {
        id: 'code_price',
        name: 'Price card',
        kind: 'code',
        owner: 'project'
      } as unknown as ComponentDefinition;
      const code = { id: 'code_price', name: 'Price card' };
      expect(run(state, { component: code })).toEqual([]);
      expect(texts(run(state, { component: code }, { developerMode: true }))).toEqual([
        'Make the layout of “Price card” work better on phones',
        'Fix any accessibility issues in the markup of “Price card”'
      ]);
      expect(texts(run(state, { component: code }, { ask: true }))).toEqual([
        'Which properties can I change on “Price card”, and where?',
        'What defaults and variants does “Price card” define?'
      ]);
    });
  });
});

describe('workspace starters in Content mode (#5244)', () => {
  const locked = () => {
    const state = withCollection(biz(), 'posts', { name: 'Journal' });
    state.manifest = { ...state.manifest, editingMode: 'content' };
    return state;
  };

  it('offer no change to a layout, a component or a collection’s own search details, and keep questions', () => {
    const state = locked();
    const component = { id: 'design_split_hero', name: 'Split hero' };
    expect(run(state, { template: { collectionId: 'posts', name: 'Journal' } })).toEqual([]);
    expect(run(state, { template: { collectionId: 'posts', archive: true, name: 'Journal' } })).toEqual([]);
    expect(run(state, { component })).toEqual([]);
    // A code component, which Developer mode would let a change reach.
    const code = Object.values(state.components).find((d) => d.kind === 'code')!;
    const codeScope = { component: { id: code.id, name: code.name } };
    state.manifest = { ...state.manifest, editingMode: undefined };
    expect(texts(run(state, codeScope, { developerMode: true })).length).toBeGreaterThan(0);
    state.manifest = { ...state.manifest, editingMode: 'content' };
    expect(run(state, codeScope, { developerMode: true })).toEqual([]);
    expect(run(state, { empty: true, seo: { view: 'archive', collectionId: 'posts', title: 'Journal' } })).toEqual([]);
    for (const scope of [{ component }, { template: { collectionId: 'posts', name: 'Journal' } }])
      expect(texts(run(state, scope, { ask: true })).length).toBeGreaterThan(0);
  });

  it('keep a post’s words and the pages’ search details, without an audit that reaches the site’s settings', () => {
    const state = locked();
    expect(texts(run(state, { post: { collectionId: 'posts', entryId: 'e', title: 'Kiln care' } }, { entryNoun: 'post' }))[0]).toBe(
      'Proofread the post “Kiln care” and fix spelling and grammar'
    );
    const overview = texts(run(state, { empty: true, seo: { view: 'overview' } }, { seoFindings: runSeoAudit(state) }));
    expect(overview).toContain(SITE_TEXTS);
    expect(overview).not.toContain(AUDIT);
    expect(overview.join('\n')).not.toMatch(/structured data/);
    const siteOnly = {
      code: 'SEO_SEARCH_CRAWLERS_BLOCKED',
      severity: 'info',
      message: '',
      pillar: 'agentic',
      explanation: '',
      aiFixable: true
    } as SeoFinding;
    expect(texts(run(state, { empty: true, seo: { view: 'overview' } }, { seoFindings: [siteOnly] }))).toEqual([SITE_TEXTS]);
    // A site with no words on its pages has nothing to describe yet.
    const blank = createStarterState('blank', 'Kloof', false);
    blank.manifest = { ...blank.manifest, editingMode: 'content' };
    expect(run(blank, { empty: true, seo: { view: 'overview' } }, { seoFindings: [siteOnly] })).toEqual([]);
  });
});
