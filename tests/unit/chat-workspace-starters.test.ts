/**
 * Starters for a workspace in front of the canvas (#2059): the SEO view's Overview or an archive, a post in the writer,
 * a component edited everywhere and a collection layout each offer starters about what they show, in Edit and in Ask,
 * never about the page out of sight under them.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ElementRef, ProjectState } from '@shared/types';
import type { SeoFinding } from '@shared/seo';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@engine/apply';
import { runSeoAudit } from '@engine/seo-audit';
import { workspaceStarters, type WorkspaceScope, type WorkspaceStarterInput } from '../../src/renderer/src/lib/chatSuggestions';

const biz = () => createStarterState('business', 'Studio', false);
const none: WorkspaceScope = { component: null, selection: null, selectionLabel: null };

const run = (state: ProjectState, scope: Partial<WorkspaceScope>, over: Partial<WorkspaceStarterInput> = {}) =>
  workspaceStarters({ state, assetUsage: assetUsages(state), scope: { ...none, ...scope }, ask: false, toSelection: false, developerMode: false, ...over });
const texts = (list: ReturnType<typeof run>) => (list ?? []).map((s) => s.text);

/** The words of every page of the site, so a starter can be checked for naming none of them. */
const pageTitles = (state: ProjectState) => Object.values(state.pages).map((p) => `“${p.title}”`);

function expectWorkspace(state: ProjectState, list: ReturnType<typeof run>, ask: boolean) {
  expect(list).not.toBeNull();
  expect(list!.length).toBeGreaterThanOrEqual(2);
  expect(list!.length).toBeLessThanOrEqual(3);
  expect(new Set(texts(list)).size).toBe(list!.length);
  for (const s of list!) {
    expect(s.kind).toBe(ask ? 'ask' : 'workspace');
    for (const title of pageTitles(state)) expect(s.text).not.toContain(title);
  }
}

describe('workspace starters', () => {
  it('leave a plain canvas page to the page’s own starters', () => {
    expect(run(biz(), {})).toBeNull();
    expect(run(biz(), {}, { ask: true })).toBeNull();
  });

  it('offer none in the writer with no post open', () => {
    expect(run(biz(), { empty: true })).toEqual([]);
    expect(run(biz(), { empty: true }, { ask: true })).toEqual([]);
  });

  describe('the SEO view’s Overview', () => {
    const seo = { view: 'overview' as const };

    it('starts from the audit’s findings in Edit, and offers site-wide search and AI questions in Ask', () => {
      const state = biz();
      const findings = runSeoAudit(state);
      const edit = run(state, { empty: true, seo }, { seoFindings: findings });
      expectWorkspace(state, edit, false);
      expect(texts(edit)).toContain('Audit the site’s SEO and AI readiness and fix what you can');
      const ask = run(state, { empty: true, seo }, { ask: true, seoFindings: findings });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('Which SEO findings should I fix first, and why?');
    });

    it('leads with the site’s pages’ missing descriptions when the audit finds them', () => {
      const state = biz();
      const home = state.site.homePageId;
      const missing: SeoFinding = { code: 'SEO_DESCRIPTION_MISSING', severity: 'warning', message: '', pillar: 'content', explanation: '', aiFixable: true, owner: { kind: 'page', id: home }, destination: { kind: 'pageSeo', pageId: home, field: 'description' } };
      expect(texts(run(state, { empty: true, seo }, { seoFindings: [missing] }))[0]).toBe('Write the missing meta descriptions for the site’s pages');
      expect(texts(run(state, { empty: true, seo }, { ask: true, seoFindings: [missing] }))).toContain('Which pages are missing a search title or meta description?');
    });

    it('still offers starters with no findings at all', () => {
      expectWorkspace(biz(), run(biz(), { empty: true, seo }, { seoFindings: [] }), false);
      expectWorkspace(biz(), run(biz(), { empty: true, seo }, { ask: true }), true);
    });
  });

  describe('an SEO archive', () => {
    it('names a collection’s index by its heading', () => {
      const state = biz();
      const seo = { view: 'archive' as const, collectionId: 'posts', title: 'Journal' };
      const edit = run(state, { empty: true, seo });
      expectWorkspace(state, edit, false);
      expect(texts(edit)[0]).toBe('Write a better search description for the “Journal” index');
      const ask = run(state, { empty: true, seo }, { ask: true });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('What do search results show for the “Journal” index?');
    });

    it('names a category’s archive, and offers a tag’s no description of its own to change', () => {
      const state = biz();
      const category = run(state, { empty: true, seo: { view: 'archive', collectionId: 'posts', term: { taxonomy: 'categories', id: 'news' }, title: 'News' } });
      expect(texts(category)[0]).toBe('Write a better search description for the “News” archive');
      const tag = run(state, { empty: true, seo: { view: 'archive', collectionId: 'posts', term: { taxonomy: 'tags', id: 'kilns' }, title: 'Kilns' } });
      expectWorkspace(state, tag, false);
      expect(texts(tag).some((t) => /description/.test(t))).toBe(false);
    });
  });

  describe('a post', () => {
    const post = { collectionId: 'posts', entryId: 'e1', title: 'Glazing at home' };

    it('names the post, by its collection’s noun, in Edit and in Ask', () => {
      const state = biz();
      const edit = run(state, { post }, { entryNoun: 'essay' });
      expectWorkspace(state, edit, false);
      expect(texts(edit)[0]).toBe('Proofread the essay “Glazing at home” and fix spelling and grammar');
      const ask = run(state, { post }, { ask: true, entryNoun: 'essay' });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('Summarize the essay “Glazing at home” in a few sentences');
    });

    it('offers no changes to an entry of a synced collection, which changes at its source, but still answers questions', () => {
      const state = biz();
      // Only its settings are read: a collection whose entries come from a source.
      state.collections = { ...state.collections, feed: { settings: { id: 'feed', name: 'Feed', sourceId: 'src_feed' }, entries: {} } as unknown as ProjectState['collections'][string] };
      const synced = { ...post, collectionId: 'feed' };
      expectWorkspace(state, run(state, { post }), false);
      expect(run(state, { post: synced })).toEqual([]);
      expectWorkspace(state, run(state, { post: synced }, { ask: true }), true);
    });
  });

  describe('a collection layout', () => {
    it('names an entry layout and an index layout apart', () => {
      const state = biz();
      const entry = run(state, { template: { collectionId: 'posts', name: 'Team' } });
      expectWorkspace(state, entry, false);
      expect(texts(entry)[0]).toBe('Make the title stand out more in the “Team” entry layout');
      const index = run(state, { template: { collectionId: 'posts', archive: true, name: 'Team' } });
      expectWorkspace(state, index, false);
      expect(texts(index)[0]).toBe('Add more space between the entries in the “Team” index layout');
      const ask = run(state, { template: { collectionId: 'posts', archive: true, name: 'Team' } }, { ask: true });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('Which fields does the “Team” index layout show?');
    });
  });

  describe('a component edited everywhere', () => {
    // Only a code component is told apart, by its kind; any other id stands for a managed design.
    const managed = (_state: ProjectState) => ({ id: 'design_split_hero' });

    it('names the component in Edit and in Ask', () => {
      const state = biz();
      const def = managed(state);
      const component = { id: def.id, name: 'Split hero' };
      const edit = run(state, { component });
      expectWorkspace(state, edit, false);
      expect(texts(edit)[0]).toBe('Make the spacing in “Split hero” work better on phones');
      const ask = run(state, { component }, { ask: true });
      expectWorkspace(state, ask, true);
      expect(texts(ask)[0]).toBe('Which properties can I change on “Split hero”, and where?');
    });

    it('keeps to a selected element inside it', () => {
      const state = biz();
      const def = managed(state);
      const selection = { owner: { kind: 'definition', id: def.id }, instancePath: [], nodeId: 'gone' } as unknown as ElementRef;
      const scope = { component: { id: def.id, name: 'Split hero' }, selection, selectionLabel: 'Heading' };
      const edit = run(state, scope, { toSelection: true });
      expectWorkspace(state, edit, false);
      expect(texts(edit).join('\n')).not.toContain('“Split hero”');
      expect(texts(run(state, scope, { ask: true, toSelection: true }))[0]).toBe('Where do I change the heading in the Inspector?');
    });

    it('offers a code component’s source changes only with Developer mode on', () => {
      const state = biz();
      const code = { id: 'code_price', name: 'Price card', kind: 'code', owner: 'project' } as unknown as ComponentDefinition;
      state.components.code_price = code;
      const component = { id: 'code_price', name: 'Price card' };
      expect(run(state, { component })).toEqual([]);
      expectWorkspace(state, run(state, { component }, { developerMode: true }), false);
      expectWorkspace(state, run(state, { component }, { ask: true }), true);
    });
  });
});
