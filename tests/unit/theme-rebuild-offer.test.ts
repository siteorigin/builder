// Make it my own in the editor (#3478): where it is offered, why it is held, and the request the chat sends for it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatContext, ProjectSnapshot } from '@shared/api';
import type { ThemePack } from '@catalogue/pack';
import type { ComponentDefinition } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent, listThemes } from '@catalogue/index';
import { declare, realHero } from './fixtures/reviewed-release';
import { definitionHash } from '@shared/definition-hash';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' } });

const load = (path: string) => import(/* @vite-ignore */ path);
type Offer = { problem: string | null } | null;
let lib: {
  rebuildOffer: (s: unknown, def: ComponentDefinition) => Offer;
  rebuildSaid: (s: unknown, def: ComponentDefinition | null) => string | null;
  rebuildRequest: (name: string, change: string) => string;
  rebuildRequestContext: (
    state: unknown,
    def: { id: string; name: string },
    view: { pageId: string | null; viewport: number },
    placement?: { owner: { kind: string; id: string }; nodeId: string }
  ) => ChatContext;
  sendRebuild: (
    def: { id: string; name: string },
    change: string,
    placement?: { owner: { kind: string; id: string }; nodeId: string }
  ) => boolean;
  rebuildChangeOf: (text: string, name: string) => string;
  openRebuild: (def: { id: string }, change?: string, placement?: { owner: { kind: string; id: string }; nodeId: string }) => void;
  openComparison: (from: string, definitionId: string, start?: { owner: { kind: string; id: string }; nodeId: string }) => boolean;
};
let store: { getState: () => Record<string, unknown>; setState: (p: Record<string, unknown>) => void };

const state = createStarterState('business', 'Acme', false);
const theme = (componentId: string) => catalogueComponent(state.site.themeId, componentId)!;

/** The editor over this computer's project, or a guest's view of another's. */
function shown(opts: { role?: 'viewer' | 'collaborator'; ai?: boolean; content?: boolean; readOnly?: boolean } = {}) {
  const st = opts.content ? { ...state, manifest: { ...state.manifest, editingMode: 'content' } } : state;
  const remote = opts.role
    ? { phase: 'admitted', joinId: 'join-1', role: opts.role, projectName: 'Acme', participants: [] }
    : { phase: 'idle', ended: null };
  store.setState({
    remote,
    remoteAi:
      opts.role === 'collaborator' ? { joinId: 'join-1', access: { allowed: true, turnsLeft: null }, turns: [], activeRunId: null } : null,
    settings: { ...(store.getState().settings as object), ai: { enabled: opts.ai !== false } },
    snapshot: {
      state: st,
      revision: 1,
      workspaceKey: opts.role ? 'remote:join-1' : 'w1',
      readOnly: opts.readOnly ? { reason: 'Read-only', canUnlock: true } : null
    } as unknown as ProjectSnapshot
  });
  return store.getState();
}

beforeEach(async () => {
  vi.resetModules();
  store = await load('../../src/renderer/src/store');
  lib = await load('../../src/renderer/src/lib/theme-rebuild');
  // The modules loaded afresh find the theme through their own catalogue.
  (await load('../../src/catalogue/index')).registerPacks(listThemes());
});

describe('Make it my own in the editor (#3478)', () => {
  it('is offered on a theme section the AI can rebuild, where this computer’s AI is offered', () => {
    const hero = theme('hero.centered');
    expect(lib.rebuildOffer(shown(), hero)).toEqual({ problem: null });
    expect(lib.rebuildSaid(shown(), hero)).toBe('');
  });

  it('follows another theme’s own review of its section, and the release loaded for it (#6330)', async () => {
    const catalogue = (await load('../../src/catalogue/index')) as { registerPacks: (packs: ThemePack[], kept?: ThemePack[]) => void };
    /** Broadsheet as installed: Foundation's split hero with Broadsheet's own in its place. */
    const broadsheet = (version: string, change: (c: ComponentDefinition) => ComponentDefinition): ThemePack => {
      const own = { pack: 'broadsheet', packVersion: version, componentId: 'hero.split' };
      const hero = change(realHero('broadsheet', { ...theme('hero.split'), id: 'broadsheet.hero.split', provenance: own }));
      return {
        ...listThemes()[0],
        id: 'broadsheet',
        name: 'Broadsheet',
        version,
        digest: definitionHash(hero),
        source: 'user',
        components: [hero]
      };
    };
    const reviewed = broadsheet('1.0.0', (c) => declare(c, 'reviewed'));
    const hero = reviewed.components[0];
    // Before the theme is here, after it is, and once an update changes the section: the one definition, asked again.
    expect(lib.rebuildSaid(shown(), hero)).toContain('hasn’t been checked');
    catalogue.registerPacks([...listThemes(), reviewed]);
    expect(lib.rebuildSaid(shown(), hero)).toBe('');
    const edited = { ...hero, source: `${hero.source}\n` };
    expect(lib.rebuildSaid(shown(), edited)).toContain('differs from the one in its theme’s release');
    const update = broadsheet('2.0.0', (c) => ({ ...c, source: `${c.source}\n`, rebuildReview: hero.rebuildReview }));
    catalogue.registerPacks([...listThemes(), update]);
    expect(lib.rebuildSaid(shown(), hero)).toContain('differs from the one in its theme’s release');
    expect(lib.rebuildSaid(shown(), update.components[0])).toContain('hasn’t been checked');
    // Kept for the project that is on it, the older release still says what it said.
    catalogue.registerPacks([...listThemes(), update], [reviewed]);
    expect(lib.rebuildSaid(shown(), hero)).toBe('');
  });

  it('is not shown where the AI isn’t, nor for what isn’t a theme’s code', () => {
    const hero = theme('hero.centered');
    expect(lib.rebuildOffer(shown({ ai: false }), hero)).toBeNull();
    expect(lib.rebuildOffer(shown({ role: 'viewer' }), hero)).toBeNull();
    // A collaborator's chat sends the host's AI words alone, so a rebuild handed to it would wait for good.
    expect(lib.rebuildOffer(shown({ role: 'collaborator' }), hero)).toBeNull();
    // A theme's managed design, and a project's code component: each is duplicated instead, never rebuilt.
    expect(lib.rebuildSaid(shown(), { ...hero, kind: 'managed' } as ComponentDefinition)).toBeNull();
    expect(lib.rebuildSaid(shown(), { ...hero, owner: 'project' } as ComponentDefinition)).toBeNull();
    expect(lib.rebuildSaid(shown(), null)).toBeNull();
  });

  it('is shown held, with why, for a section a design of its own can’t reproduce, a read-only project, and content mode', () => {
    expect(lib.rebuildOffer(shown(), theme('logos.strip'))?.problem).toMatch(/^“.+” scrolls its logos in a ticker/);
    expect(lib.rebuildSaid(shown(), theme('shell.header'))).toContain('shared header');
    expect(lib.rebuildOffer(shown({ readOnly: true }), theme('hero.centered'))?.problem).toContain('read-only');
    expect(lib.rebuildOffer(shown({ content: true }), theme('hero.centered'))?.problem).toContain('Content mode');
  });

  it('asks the chat in the author’s words, about the whole site and the one section, with nothing selected', () => {
    const hero = theme('hero.centered');
    expect(lib.rebuildRequest(hero.name, '')).toBe(`Make “${hero.name}” my own, matching it as it is.`);
    expect(lib.rebuildRequest(hero.name, '  A dark background\nand stacked buttons ')).toBe(
      `Make “${hero.name}” my own: A dark background and stacked buttons`
    );
    const home = state.site.homePageId;
    expect(lib.rebuildRequestContext(state, hero, { pageId: 'pg_gone', viewport: 1280 })).toEqual({
      pageId: home,
      pageTitle: state.pages[home].title,
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      mode: 'edit',
      task: 'rebuild',
      rebuild: { definitionId: hero.id, name: hero.name }
    });
    // On a page of the site other than Home, it is sent about that page.
    const other = Object.keys(state.pages).find((id) => id !== home)!;
    expect(lib.rebuildRequestContext(state, hero, { pageId: other, viewport: 390 })).toEqual({
      pageId: other,
      pageTitle: state.pages[other].title,
      selection: null,
      selectionLabel: null,
      viewport: 390,
      mode: 'edit',
      task: 'rebuild',
      rebuild: { definitionId: hero.id, name: hero.name }
    });
    shown();
    store.setState({ modal: { kind: 'rebuild-component', definitionId: hero.id, workspaceKey: 'w1' }, pageId: home, viewport: 390 });
    expect(lib.sendRebuild(hero, 'Make it dark')).toBe(true);
    const s = store.getState() as {
      modal: unknown;
      aiOpen: boolean;
      chatRequest: { text: string; context: ChatContext; workspaceKey: string };
    };
    expect(s.modal).toBeNull();
    expect(s.aiOpen).toBe(true);
    expect(s.chatRequest).toMatchObject({
      text: `Make “${hero.name}” my own: Make it dark`,
      workspaceKey: 'w1',
      context: { task: 'rebuild', rebuild: { definitionId: hero.id }, viewport: 390, pageId: home }
    });
  });

  it('reads back the change a request asked for, and opens its dialog again with it', () => {
    const hero = theme('hero.centered');
    expect(lib.rebuildChangeOf(lib.rebuildRequest(hero.name, 'A dark background'), hero.name)).toBe('A dark background');
    expect(lib.rebuildChangeOf(lib.rebuildRequest(hero.name, ''), hero.name)).toBe('');
    expect(lib.rebuildChangeOf('Something else entirely', hero.name)).toBe('');
    shown();
    lib.openRebuild(hero, 'A dark background');
    expect(store.getState().modal).toEqual({
      kind: 'rebuild-component',
      definitionId: hero.id,
      workspaceKey: 'w1',
      change: 'A dark background'
    });
    lib.openRebuild(hero);
    expect(store.getState().modal).toEqual({ kind: 'rebuild-component', definitionId: hero.id, workspaceKey: 'w1' });
  });

  it('puts Edit and try again back in its own dialog, never in the chat box', async () => {
    const hero = theme('hero.centered');
    shown();
    // What the author is writing in the box stays there.
    const draft = { c1: 'Half a thought' };
    store.setState({ conversation: { id: 'c1', messages: [] }, chatDrafts: draft });
    const putBack = (await load('../../src/renderer/src/panels/chat/putBack')) as {
      putBackRequest: (id: string, request: { text: string; context: ChatContext }, confirmBody: string) => Promise<boolean>;
    };
    const context = lib.rebuildRequestContext(state, hero, { pageId: null, viewport: 1280 });
    expect(await putBack.putBackRequest('c1', { text: lib.rebuildRequest(hero.name, 'A dark background'), context }, 'Replace?')).toBe(
      true
    );
    expect(store.getState().modal).toEqual({
      kind: 'rebuild-component',
      definitionId: hero.id,
      workspaceKey: 'w1',
      change: 'A dark background'
    });
    expect(store.getState().chatDrafts).toBe(draft);
  });

  it('remembers the placement it was asked from, for Switch placements, through Edit and try again (#3479)', async () => {
    const hero = theme('hero.centered');
    const home = state.site.homePageId;
    const placement = { owner: { kind: 'page', id: home }, nodeId: state.pages[home].rootIds[0] };
    shown();
    lib.openRebuild(hero, '', placement);
    expect(store.getState().modal).toEqual({ kind: 'rebuild-component', definitionId: hero.id, workspaceKey: 'w1', placement });
    expect(lib.sendRebuild(hero, 'Make it dark', placement)).toBe(true);
    const sent = (store.getState() as { chatRequest: { text: string; context: ChatContext } }).chatRequest;
    expect(sent.context.rebuild).toEqual({ definitionId: hero.id, name: hero.name, placement });
    // Still nothing selected: the run is about the component, never the placement.
    expect(sent.context.selection).toBeNull();
    store.setState({ conversation: { id: 'c1', messages: [] }, chatDrafts: {} });
    const putBack = (await load('../../src/renderer/src/panels/chat/putBack')) as {
      putBackRequest: (id: string, request: { text: string; context: ChatContext }, confirmBody: string) => Promise<boolean>;
    };
    expect(await putBack.putBackRequest('c1', sent, 'Replace?')).toBe(true);
    expect(store.getState().modal).toEqual({
      kind: 'rebuild-component',
      definitionId: hero.id,
      workspaceKey: 'w1',
      change: 'Make it dark',
      placement
    });
    // One that isn't a placement (a hand-edited conversation) is left out.
    expect(
      await putBack.putBackRequest(
        'c1',
        {
          ...sent,
          context: {
            ...sent.context,
            rebuild: { definitionId: hero.id, name: hero.name, placement: { owner: 'home', nodeId: 3 } }
          } as unknown as ChatContext
        },
        'Replace?'
      )
    ).toBe(true);
    expect(store.getState().modal).toEqual({
      kind: 'rebuild-component',
      definitionId: hero.id,
      workspaceKey: 'w1',
      change: 'Make it dark'
    });
  });

  it('opens Compare with from the request’s card while both are still here', () => {
    const hero = theme('hero.centered');
    const made = {
      ...hero,
      id: 'proj.my-hero',
      owner: 'project',
      kind: 'managed',
      provenance: { createdBy: 'ai', forkedFrom: hero.id }
    } as unknown as ComponentDefinition;
    store.setState({
      snapshot: {
        state: { ...state, components: { ...state.components, [made.id]: made } },
        revision: 1,
        workspaceKey: 'w1',
        readOnly: null
      } as unknown as ProjectSnapshot,
      leftTab: 'pages',
      componentPreview: null
    });
    expect(lib.openComparison(hero.id, made.id)).toBe(true);
    expect(store.getState()).toMatchObject({ leftTab: 'components', componentPreview: { opening: 'w1', id: hero.id, compare: made.id } });
    // With the placement its request was asked from, which the preview's Switch placements chooses first (#3479).
    const start = { owner: { kind: 'page', id: state.site.homePageId }, nodeId: 'n_start' };
    expect(lib.openComparison(hero.id, made.id, start)).toBe(true);
    expect(store.getState().componentPreview).toEqual({ opening: 'w1', id: hero.id, compare: made.id, start });
    // The design gone, or the original no longer in the theme: nothing opens.
    store.setState({ leftTab: 'pages', componentPreview: null });
    expect(lib.openComparison(hero.id, 'proj.gone')).toBe(false);
    expect(lib.openComparison('theme.gone', made.id)).toBe(false);
    // Nor one no longer recorded as made from it (replaced from a component file, say).
    const unlinked = { ...made, provenance: { createdBy: 'ai' } } as unknown as ComponentDefinition;
    store.setState({
      snapshot: {
        state: { ...state, components: { ...state.components, [made.id]: unlinked } },
        revision: 2,
        workspaceKey: 'w1',
        readOnly: null
      } as unknown as ProjectSnapshot
    });
    expect(lib.openComparison(hero.id, made.id)).toBe(false);
    expect(store.getState()).toMatchObject({ leftTab: 'pages', componentPreview: null });
  });

  it('shows a design compared with the original with the options the original shows, its defaults included', async () => {
    const open = (await load('../../src/renderer/src/lib/component-open')) as {
      comparedVariants: (def: unknown, other: unknown, variants?: Record<string, string>) => Record<string, string> | undefined;
    };
    const axis = (fallback: string, options: string[]) => ({
      label: 'Tone',
      default: fallback,
      options: Object.fromEntries(options.map((o) => [o, { label: o }]))
    });
    const original = { variantAxes: { tone: axis('default', ['default', 'inverse']), size: axis('md', ['md', 'lg']) } };
    // Its own default differs: it is shown with the original's.
    const flipped = { variantAxes: { tone: axis('inverse', ['default', 'inverse']) } };
    expect(open.comparedVariants(original, flipped, undefined)).toEqual({ tone: 'default' });
    expect(open.comparedVariants(original, flipped, { tone: 'inverse' })).toBeUndefined();
    // An option it doesn't have, or an axis the original doesn't, is left to its own.
    expect(
      open.comparedVariants(original, { variantAxes: { tone: axis('default', ['default']) } }, { tone: 'inverse', size: 'lg' })
    ).toBeUndefined();
    expect(
      open.comparedVariants(
        original,
        { variantAxes: { size: axis('md', ['md', 'lg']), extra: axis('a', ['a', 'b']) } },
        { size: 'lg', extra: 'b' }
      )
    ).toEqual({ size: 'lg' });
  });
});
