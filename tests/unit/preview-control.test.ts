/**
 * The assistant's set_preview in the editor (#1405): the toolbar's width, colors and mode change as the toolbar changes
 * them, held to what the toolbar allows, and the answer says what the controls show afterwards.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { PreviewControlRequest, PreviewControlResult } from '@shared/preview-control';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { splitHero } from './fixtures/definition-tools-designs';

const sent: Array<[string, PreviewControlResult]> = [];
const saved: unknown[] = [];
vi.stubGlobal('window', {
  builder: {
    project: { saveLocalState: async (s: unknown) => void saved.push(s) },
    previewControlResult: (id: string, r: PreviewControlResult) => void sent.push([id, r]),
    platform: 'darwin'
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const { applyPreviewControl, runPreviewControl } = (await load('../../src/renderer/src/lib/preview-control')) as {
  applyPreviewControl: (req: Omit<PreviewControlRequest, 'requestId' | 'deadline' | 'workspaceKey'>) => PreviewControlResult;
  runPreviewControl: (req: PreviewControlRequest) => void;
};

function open(dark: boolean) {
  const state = structuredClone(createStarterState('business', 'Studio', false)) as ProjectState;
  if (dark) state.tokens.colorSchemeMode = 'system';
  else delete state.tokens.colorSchemeMode;
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: { state, revision: 1, workspaceKey: 'w1' } as unknown as ProjectSnapshot,
    pageId: state.site.homePageId,
    sitePreviewAt: null,
    openingIndex: null,
    viewport: 1280,
    previewScheme: 'system',
    mode: 'edit',
    leftTab: 'pages',
    post: null,
    postView: 'write',
    selection: null,
    definitionMode: null
  });
}

beforeEach(() => {
  sent.length = 0;
  saved.length = 0;
});

describe('applyPreviewControl', () => {
  it('switches to the phone preset in dark colors and Preview, as the toolbar would', () => {
    open(true);
    const r = applyPreviewControl({ viewport: 'phone', scheme: 'dark', mode: 'preview' });
    expect(r).toEqual({
      now: { width: 390, preset: 'phone', scheme: 'dark', mode: 'preview', darkPalette: true },
      changed: ['viewport', 'scheme', 'mode'],
      refused: []
    });
    expect(store.getState().viewport).toBe(390);
    // The width is remembered for the project, as the toolbar's choice is.
    expect(saved).toContainEqual({ viewport: 390 });
  });

  it('takes a width the width field would, and says a setting already as asked changed nothing', () => {
    open(false);
    expect(applyPreviewControl({ width: 600, mode: 'edit' })).toMatchObject({
      now: { width: 600, preset: null, mode: 'edit' },
      changed: ['width'],
      refused: []
    });
    expect(applyPreviewControl({ width: 100 })).toMatchObject({ changed: [], refused: [{ setting: 'width' }] });
    expect(store.getState().viewport).toBe(600);
  });

  it('names Wide desktop by its width, asked for by name or in pixels, and no width beside it (#4730)', () => {
    open(false);
    expect(applyPreviewControl({ viewport: 'wide' })).toMatchObject({ now: { width: 1920, preset: 'wide' }, changed: ['viewport'] });
    expect(store.getState().viewport).toBe(1920);
    expect(applyPreviewControl({ width: 1921 })).toMatchObject({ now: { width: 1921, preset: null }, changed: ['width'] });
    expect(applyPreviewControl({ width: 1920 })).toMatchObject({ now: { width: 1920, preset: 'wide' }, changed: ['width'] });
    // Desktop is still its own preset beside it.
    expect(applyPreviewControl({ viewport: 'desktop' })).toMatchObject({ now: { width: 1280, preset: 'desktop' } });
  });

  it('refuses dark colors on a site with one palette, and still changes the width asked with them', () => {
    open(false);
    const r = applyPreviewControl({ viewport: 'tablet', scheme: 'dark' });
    expect(r).toMatchObject({
      now: { width: 834, scheme: 'system', darkPalette: false },
      changed: ['viewport'],
      refused: [{ setting: 'scheme' }]
    });
    expect(store.getState().previewScheme).toBe('system');
    // The toolbar has no palette choice there at all.
    for (const scheme of ['light', 'system'] as const)
      expect(applyPreviewControl({ scheme })).toMatchObject({ changed: [], refused: [{ setting: 'scheme' }] });
  });

  it('says what the canvas shows: one palette, whatever was chosen while the site had two', () => {
    open(false);
    store.setState({ previewScheme: 'dark' });
    expect(applyPreviewControl({ viewport: 'phone' })).toMatchObject({ now: { scheme: 'system' } });
  });

  it('keeps the width and Preview for the post writer, which covers the canvas', () => {
    open(true);
    store.setState({ leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_1' }, postView: 'write' });
    const r = applyPreviewControl({ viewport: 'phone', mode: 'preview', scheme: 'dark' });
    expect(r).toMatchObject({ changed: ['scheme'], refused: [{ setting: 'viewport' }, { setting: 'mode' }] });
    expect(store.getState()).toMatchObject({ viewport: 1280, mode: 'edit' });
  });

  it('changes nothing the SEO view covers', () => {
    open(true);
    store.setState({ leftTab: 'seo' });
    const r = applyPreviewControl({ viewport: 'phone', scheme: 'dark', mode: 'preview' });
    expect(r).toMatchObject({ changed: [], refused: [{ setting: 'viewport' }, { setting: 'scheme' }, { setting: 'mode' }] });
    expect(store.getState()).toMatchObject({ viewport: 1280, previewScheme: 'system', mode: 'edit' });
  });

  it('answers with an error when no project is open, and always answers the request', () => {
    store.setState({ screen: 'welcome', snapshot: null });
    runPreviewControl({ requestId: 'r1', viewport: 'phone', deadline: Date.now() + 10_000, workspaceKey: 'w1' });
    expect(sent).toEqual([['r1', { error: 'No project is open in the editor.' }]]);
  });

  it('applies nothing the main process stopped waiting for', () => {
    open(true);
    runPreviewControl({ requestId: 'r2', viewport: 'phone', deadline: Date.now() - 1, workspaceKey: 'w1' });
    expect(sent).toEqual([['r2', { error: 'The editor answered too late.' }]]);
    expect(store.getState().viewport).toBe(1280);
  });

  it('changes nothing in a project opened after its run’s, while the editor loaded (#5167)', () => {
    open(true);
    runPreviewControl({ requestId: 'r3', viewport: 'phone', deadline: Date.now() + 10_000, workspaceKey: 'w0' });
    expect(sent).toEqual([['r3', { error: 'Another project is open now, so the preview was not changed.' }]]);
    expect(store.getState().viewport).toBe(1280);
    // The run's own opening, whichever it is, is changed as asked.
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: 'w2' } });
    runPreviewControl({ requestId: 'r4', viewport: 'phone', deadline: Date.now() + 10_000, workspaceKey: 'w1' });
    expect(sent.at(-1)).toEqual(['r4', { error: 'Another project is open now, so the preview was not changed.' }]);
    runPreviewControl({ requestId: 'r5', viewport: 'phone', deadline: Date.now() + 10_000, workspaceKey: 'w2' });
    expect(sent.at(-1)).toEqual(['r5', expect.objectContaining({ changed: expect.arrayContaining([expect.anything()]) })]);
    expect(store.getState().viewport).not.toBe(1280);
  });
});

describe('The page the canvas shows (#2747)', () => {
  /** A project with Sofia's page two levels down, under Team, and Home on screen. */
  function nested() {
    open(false);
    const snap = store.getState().snapshot as ProjectSnapshot;
    const home = snap.state.pages[snap.state.site.homePageId];
    const team = { ...structuredClone(home), id: 'pg_team', title: 'Team', route: '/team/' };
    const sofia = { ...structuredClone(home), id: 'pg_sofia', title: 'Sofia Rossi', route: '/team/sofia/' };
    snap.state.pages.pg_team = team;
    snap.state.pages.pg_sofia = sofia;
    snap.state.site.pageOrder = [...snap.state.site.pageOrder, 'pg_team', 'pg_sofia'];
    return { home, snap };
  }

  it('opens a nested page as Pages does, asking Pages to unfold the pages it is under', () => {
    nested();
    const r = applyPreviewControl({ pageId: 'pg_sofia' });
    expect(r).toMatchObject({
      now: { page: { id: 'pg_sofia', title: 'Sofia Rossi', route: '/team/sofia/' } },
      changed: ['page'],
      refused: []
    });
    expect(store.getState()).toMatchObject({ pageId: 'pg_sofia', pageReveal: { opening: 'w1', pageId: 'pg_sofia' } });
  });

  it('keeps a listing chosen across a snapshot refresh, but lets an explicit choice of the page beneath it win', () => {
    const { home, snap } = nested();
    const openingIndex = { route: '/people/' };
    store.setState({ mode: 'preview', sitePreviewAt: '/services/', openingIndex });
    // The project reports the same editing page again while it finishes publishing a new collection.
    store.setState({ snapshot: { ...snap }, pageId: home.id, definitionMode: null });
    expect(store.getState().openingIndex).toBe(openingIndex);
    expect(applyPreviewControl({ pageId: home.id })).toMatchObject({ changed: ['page'] });
    expect(store.getState()).toMatchObject({ openingIndex: null, sitePreviewAt: null, pageId: home.id });
  });

  it('keeps an explicit Chat scope through arrival, and resets it when switching collection pages', () => {
    open(false);
    store.setState({ mode: 'preview', openingIndex: { route: '/services/' } });
    store.setState({ chatTargetSite: 'layout:archive:services' });
    store.setState({ sitePreviewAt: '/services/', openingIndex: null });
    expect(store.getState().chatTargetSite).toBe('layout:archive:services');
    store.setState({ openingIndex: { route: '/people/' } });
    expect(store.getState().chatTargetSite).toBeNull();
  });

  it('puts away the SEO view and Component Studio for the page, and applies the width asked with it there', () => {
    nested();
    store.setState({ leftTab: 'seo', definitionMode: { definitionId: 'x' } });
    const r = applyPreviewControl({ pageId: 'pg_sofia', viewport: 'phone' });
    expect(r).toMatchObject({ changed: ['page', 'viewport'], refused: [] });
    expect(store.getState()).toMatchObject({ pageId: 'pg_sofia', leftTab: 'pages', definitionMode: null, viewport: 390 });
  });

  it('keeps the page shown, and everything asked with it, when the one asked for has gone', () => {
    const { home } = nested();
    const r = applyPreviewControl({ pageId: 'pg_gone', viewport: 'phone', mode: 'preview' });
    expect(r).toEqual({ error: expect.stringContaining('no longer in the site') });
    expect(store.getState()).toMatchObject({ pageId: home.id, viewport: 1280, mode: 'edit' });
  });

  it('lists nothing changed for the page already shown, and still unfolds its row', () => {
    nested();
    const selection = { owner: { kind: 'page', id: 'pg_sofia' }, nodeId: 'n_kept' };
    store.setState({ pageId: 'pg_sofia', pageReveal: null, selection });
    expect(applyPreviewControl({ pageId: 'pg_sofia' })).toMatchObject({ now: { page: { id: 'pg_sofia' } }, changed: [], refused: [] });
    // What the author had selected there stays selected.
    expect(store.getState()).toMatchObject({ pageReveal: { opening: 'w1', pageId: 'pg_sofia' }, selection });
  });

  it('opens the page again over Component Studio, even when it is the page shown', () => {
    nested();
    store.setState({ pageId: 'pg_sofia', definitionMode: { definitionId: 'x' } });
    expect(applyPreviewControl({ pageId: 'pg_sofia' })).toMatchObject({ changed: ['page'] });
    expect(store.getState()).toMatchObject({ pageId: 'pg_sofia', definitionMode: null });
  });
});

describe("Component Studio's preview bar (#1980)", () => {
  /** The Split hero open in Component Studio, with a yes/no, a choice and an item UI state declared. */
  function studio() {
    open(true);
    const s = store.getState().snapshot.state as ProjectState;
    const def = splitHero();
    def.properties.slides = {
      type: 'list',
      label: 'Slides',
      itemLabel: 'Slide',
      fields: { title: { type: 'string', label: 'Title', default: '' } },
      default: [
        { id: 'i1', title: 'One' },
        { id: 'i2', title: 'Two' }
      ]
    } as never;
    def.state = {
      open: { type: 'boolean', label: 'Open', initial: false },
      tab: {
        type: 'enum',
        label: 'Tab',
        options: [
          { value: 'first', label: 'First' },
          { value: 'second', label: 'Second' }
        ],
        initial: 'first'
      },
      slide: { type: 'item', label: 'Slide', list: 'slides', initial: 0 }
    } as never;
    s.components[def.id] = def;
    store.setState({
      definitionMode: { definitionId: def.id, returnPageId: s.site.homePageId, studio: { variants: {}, sample: 'defaults' } }
    });
    return def;
  }
  const view = () => store.getState().definitionMode.studio;

  it('switches the sample, variant options and UI states, and says what the bar shows', () => {
    const def = studio();
    const r = applyPreviewControl({
      studio: {
        definitionId: def.id,
        sample: 'long',
        variants: [{ axis: 'tone', option: 'inverse' }],
        states: [
          { name: 'open', value: true },
          { name: 'tab', value: 'second' }
        ]
      }
    });
    expect(r).toMatchObject({
      changed: ['studio'],
      refused: [],
      now: {
        studio: {
          component: 'Split hero',
          content: 'long',
          variants: { tone: 'inverse', layout: 'default' },
          states: { open: true, tab: 'second', slide: 0 }
        }
      }
    });
    expect(view()).toMatchObject({ sample: 'long', variants: { tone: 'inverse' }, states: { open: true, tab: 'second' } });
    // Already as asked: nothing changed. null puts a state back where visitors start.
    expect(applyPreviewControl({ studio: { sample: 'long' } })).toMatchObject({ changed: [], refused: [] });
    expect(applyPreviewControl({ studio: { states: [{ name: 'open', value: null }] } })).toMatchObject({
      changed: ['studio'],
      now: { studio: { states: { open: false } } }
    });
  });

  it('shows a sample in place of a placement, and lets go of the look styled on an axis it moves', () => {
    const def = studio();
    store.setState({
      definitionMode: {
        ...store.getState().definitionMode,
        studio: { variants: {}, sample: 'defaults', placement: { owner: { kind: 'page', id: 'p' }, nodeId: 'n' } }
      },
      variantStyle: { definitionId: def.id, axis: 'tone', variant: 'muted' }
    });
    expect(applyPreviewControl({ studio: { sample: 'empty' } })).toMatchObject({
      changed: ['studio'],
      now: { studio: { content: 'empty' } }
    });
    expect(view().placement).toBeUndefined();
    // Styling Muted while the bar shows Dark on its axis: another axis keeps it, another tone option lets it go, as the bar does.
    store.setState({ definitionMode: { ...store.getState().definitionMode, studio: { ...view(), variants: { tone: 'inverse' } } } });
    applyPreviewControl({ studio: { variants: [{ axis: 'layout', option: 'media-start' }] } });
    expect(store.getState().variantStyle).toMatchObject({ axis: 'tone', variant: 'muted' });
    expect(view().variants).toEqual({ tone: 'inverse', layout: 'media-start' });
    applyPreviewControl({ studio: { variants: [{ axis: 'tone', option: 'default' }] } });
    expect(store.getState().variantStyle).toBeNull();
    expect(view().variants).toEqual({ tone: 'default', layout: 'media-start' });
  });

  it('takes an item state at a position the content shows, and refuses the whole bar change for one bad part', () => {
    const def = studio();
    expect(applyPreviewControl({ studio: { states: [{ name: 'slide', value: 1 }] } })).toMatchObject({
      changed: ['studio'],
      now: { studio: { states: { slide: 1 } } }
    });
    // A position among the items the sample asked for with it shows: Long copy has four slides to the design's two.
    expect(applyPreviewControl({ studio: { states: [{ name: 'slide', value: 3 }] } })).toMatchObject({
      changed: [],
      refused: [{ setting: 'studio', reason: expect.stringMatching(/position: 0, 1\.$/) }]
    });
    expect(applyPreviewControl({ studio: { sample: 'long', states: [{ name: 'slide', value: 3 }] } })).toMatchObject({
      changed: ['studio'],
      now: { studio: { content: 'long', states: { slide: 3 } } }
    });
    // Back on the starting content, the slide previewed now is still offered, as the bar offers it.
    expect(applyPreviewControl({ studio: { sample: 'defaults', states: [{ name: 'slide', value: 3 }] } })).toMatchObject({
      changed: ['studio'],
      refused: []
    });
    store.setState({
      definitionMode: { ...store.getState().definitionMode, studio: { variants: {}, sample: 'defaults', states: { slide: 1 } } }
    });
    const before = structuredClone(view());
    for (const studio of [
      { sample: 'long' as const, variants: [{ axis: 'size', option: 'big' }] },
      { variants: [{ axis: 'tone', option: 'neon' }] },
      { states: [{ name: 'slide', value: 9 }] },
      { states: [{ name: 'open', value: 'yes' }] },
      { states: [{ name: 'tab', value: 'third' }] },
      { states: [{ name: 'nothing', value: true }] }
    ]) {
      const r = applyPreviewControl({ studio });
      expect(r, JSON.stringify(studio)).toMatchObject({ changed: [], refused: [{ setting: 'studio' }] });
    }
    expect(view()).toEqual(before);
    expect(def.id).toBeTruthy();
  });

  it("refuses with no studio open or another component's studio, and sets the bar in Preview too", () => {
    open(true);
    expect(applyPreviewControl({ viewport: 'phone', studio: { sample: 'long' } })).toMatchObject({
      changed: ['viewport'],
      refused: [{ setting: 'studio', reason: expect.stringMatching(/not open/) }]
    });
    const def = studio();
    expect(applyPreviewControl({ studio: { definitionId: 'proj.other', sample: 'long' } })).toMatchObject({
      changed: [],
      refused: [{ setting: 'studio', reason: expect.stringMatching(/now shows Split hero/) }]
    });
    // A workspace in front of the canvas keeps the bar as it is.
    store.setState({ leftTab: 'seo' });
    expect(applyPreviewControl({ studio: { sample: 'long' } })).toMatchObject({
      changed: [],
      refused: [{ setting: 'studio', reason: expect.stringMatching(/SEO view/) }]
    });
    store.setState({ leftTab: 'pages' });
    expect(view().sample).toBe('defaults');
    // Preview keeps the studio (#2206): its bar changes with it, and the component is what is previewed.
    const r = applyPreviewControl({ mode: 'preview', studio: { definitionId: def.id, sample: 'long' } });
    expect(r).toMatchObject({
      changed: ['studio', 'mode'],
      refused: [],
      now: { mode: 'preview', studio: { component: 'Split hero', content: 'long' } }
    });
    expect(
      applyPreviewControl({
        studio: { sample: 'empty', variants: [{ axis: 'tone', option: 'inverse' }], states: [{ name: 'open', value: true }] }
      })
    ).toMatchObject({
      changed: ['studio'],
      refused: [],
      now: { mode: 'preview', studio: { content: 'empty', variants: { tone: 'inverse' }, states: { open: true } } }
    });
  });

  it('offers the samples the bar offers: one that differs from the starting content, or the one it shows', () => {
    const def = studio();
    // A design with no fields: no sample differs from its starting content.
    def.properties = {};
    def.state = undefined as never;
    store.setState({ definitionMode: { ...store.getState().definitionMode, studio: { variants: {}, sample: 'long' } } });
    expect(applyPreviewControl({ studio: { sample: 'long' } })).toMatchObject({ changed: [], refused: [] });
    expect(applyPreviewControl({ studio: { sample: 'empty' } })).toMatchObject({
      changed: [],
      refused: [{ setting: 'studio', reason: expect.stringMatching(/no sample "empty"/) }]
    });
  });
});
