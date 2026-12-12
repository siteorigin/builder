/**
 * Opening a component from the Components tab (#3470): the author's own opens in Component Studio, the shared header
 * and footer are selected where a page shows them, a theme component (installed or only in the catalogue) is shown on
 * its own by its definition ID, and a saved one is only chosen. The preview goes as another card opens, the tab closes
 * or the project changes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ComponentDefinition, ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { headerMenu } from '@engine/tree';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { componentLibrary, type LibraryEntry } from '../../src/renderer/src/lib/component-library';

vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  innerWidth: 1600
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  openComponentStudio: (id: string) => boolean;
  editIndexPage: (id: string) => boolean;
  editingIndexLanguage: (state: unknown) => string | undefined;
  goToShellPart: (part: string, nodeId?: string) => boolean;
  pageOutOfSight: (state: unknown, id: string) => boolean;
  selectPage: (id: string, target?: ElementRef | null) => void;
};
type Subject = { def: ComponentDefinition; installed: boolean };
const open = (await load('../../src/renderer/src/lib/component-open')) as {
  openTarget: (st: ProjectState, entry: LibraryEntry, pageId?: string | null, guest?: boolean) => unknown;
  shellPlacement: (st: ProjectState, definitionId: string, preferred?: string | null) => { part: string; nodeId: string } | undefined;
  previewSubject: (st: ProjectState, id: string) => Subject | null;
  previewVariants: (def: ComponentDefinition, variants: Record<string, string> | undefined) => Record<string, string> | undefined;
  subjectSpec: (subject: Subject, variants?: Record<string, string>) => Record<string, unknown>;
  pickedEntry: <E extends { key: string }>(library: readonly E[], key: string) => E | undefined;
  openComponentEntry: (entry: LibraryEntry) => void;
  componentPreviewShown: (s: unknown) => boolean;
};

const page = (id: string): OwnerRef => ({ kind: 'page', id });

/** A business site with a Promo design of its own placed on Home, and an About page that hides the shared header. */
function site() {
  const s0 = createStarterState('business', 'Acme', false);
  const home = page(s0.site.homePageId);
  let r = applyOperations(s0, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: r.results[0].nodeId as string, name: 'Promo' }]);
  const promo = r.results[0].definitionId as string;
  r = applyOperations(r.state, [{ type: 'page.create', title: 'About' }]);
  const about = r.results[0].pageId as string;
  const state = structuredClone(r.state) as ProjectState;
  state.pages[about].showHeader = false;
  return { state, promo, home: s0.site.homePageId, about };
}

const entry = (st: ProjectState, key: string) => {
  const e = componentLibrary(st).find((x) => x.key === key);
  if (!e) throw new Error(`no entry ${key}`);
  return e;
};

/** A theme component the site has installed (placed by the starter), and one only in the theme's catalogue. */
function themeParts(st: ProjectState) {
  const installed = Object.values(st.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;
  const catalogue = getTheme(st.site.themeId).components.find((d) => d.category !== 'shell' && !Object.hasOwn(st.components, d.id))!;
  return { installed, catalogue };
}

let s: ReturnType<typeof site>;
beforeEach(() => {
  s = site();
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: { state: s.state, revision: 1, workspaceKey: 'w1', readOnly: null } as unknown as ProjectSnapshot,
    pageId: s.home,
    mode: 'edit',
    leftTab: 'components',
    workspace: null,
    post: null,
    selection: null,
    previewReturn: null,
    definitionMode: null,
    templateMode: null,
    modal: null,
    componentsPicked: null,
    componentsStudio: null,
    componentPreview: null
  });
});

describe('what opening a card does (#3470)', () => {
  it('opens the author’s own in Component Studio, a theme component in its preview, and a saved one nowhere', () => {
    const { installed, catalogue } = themeParts(s.state);
    expect(open.openTarget(s.state, entry(s.state, `def:${s.promo}`))).toEqual({ kind: 'studio', definitionId: s.promo });
    expect(open.openTarget(s.state, entry(s.state, `def:${installed.id}`))).toEqual({ kind: 'theme', id: installed.id });
    expect(open.openTarget(s.state, entry(s.state, `theme:${catalogue.id}`))).toEqual({ kind: 'theme', id: catalogue.id });
    const saved = componentLibrary(s.state, {
      saved: [
        {
          id: 'sc_1',
          digest: 'a'.repeat(24),
          name: 'Zebra',
          role: 'section',
          kind: 'managed',
          code: false,
          savedAt: '2026-11-01T00:00:00.000Z'
        }
      ]
    }).find((e) => e.source === 'saved')!;
    expect(open.openTarget(s.state, saved)).toEqual({ kind: 'none' });
  });

  it('selects the shared header where a page shows it, the page on screen first, and opens it nowhere else', () => {
    const header = s.state.site.shell.header;
    const headerDef = (header.nodes[header.rootIds[0]] as { definitionId: string }).definitionId;
    const e = entry(s.state, `def:${headerDef}`);
    expect(e.source).toBe('shell');
    expect(open.openTarget(s.state, e, s.home)).toEqual({ kind: 'shell', part: 'header', nodeId: header.rootIds[0] });
    // About hides the header: another page shows it, and the placement is the same.
    expect(open.shellPlacement(s.state, headerDef, s.about)).toEqual({ part: 'header', nodeId: header.rootIds[0] });
    // No page shows it: that is said, as the other ways to it say it.
    const hidden = structuredClone(s.state);
    for (const p of Object.values(hidden.pages)) p.showHeader = false;
    expect(open.shellPlacement(hidden, headerDef, s.home)).toBeUndefined();
    expect(open.openTarget(hidden, entry(hidden, `def:${headerDef}`), s.home)).toEqual({ kind: 'unshown' });
  });
});

describe('what opening a card does for a live session’s guest (#3472)', () => {
  it('goes to the shared header on the host’s pages, and only chooses the rest', () => {
    const { installed, catalogue } = themeParts(s.state);
    const header = s.state.site.shell.header;
    const headerDef = (header.nodes[header.rootIds[0]] as { definitionId: string }).definitionId;
    expect(open.openTarget(s.state, entry(s.state, `def:${headerDef}`), s.home, true)).toEqual({
      kind: 'shell',
      part: 'header',
      nodeId: header.rootIds[0]
    });
    expect(open.openTarget(s.state, entry(s.state, `def:${s.promo}`), s.home, true)).toEqual({ kind: 'none' });
    expect(open.openTarget(s.state, entry(s.state, `def:${installed.id}`), s.home, true)).toEqual({ kind: 'none' });
    expect(open.openTarget(s.state, entry(s.state, `theme:${catalogue.id}`), s.home, true)).toEqual({ kind: 'none' });
  });

  it('opens neither Component Studio nor a theme component’s preview over the host’s project, and leaves the selection', () => {
    const { installed } = themeParts(s.state);
    const sel = { owner: page(s.home), instancePath: [], nodeId: s.state.pages[s.home].rootIds[0] };
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: 'remote:j1' }, selection: sel });
    open.openComponentEntry(entry(s.state, `def:${s.promo}`));
    expect(store.getState().componentsPicked).toEqual({ opening: 'remote:j1', key: `def:${s.promo}` });
    expect(store.getState().definitionMode).toBeNull();
    expect(store.getState().componentsStudio).toBeNull();
    expect(store.getState().selection).toEqual(sel);
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    expect(store.getState().componentsPicked).toEqual({ opening: 'remote:j1', key: `def:${installed.id}` });
    expect(store.getState().componentPreview).toBeNull();
    expect(store.getState().selection).toEqual(sel);
  });
});

describe('the theme component shown', () => {
  it('is the installed copy once there is one, else the catalogue’s, under the same ID; never one of the project’s own', () => {
    const { installed, catalogue } = themeParts(s.state);
    expect(open.previewSubject(s.state, installed.id)).toEqual({ def: s.state.components[installed.id], installed: true });
    expect(open.previewSubject(s.state, catalogue.id)?.installed).toBe(false);
    expect(open.subjectSpec(open.previewSubject(s.state, catalogue.id)!)).toEqual({ componentId: catalogue.componentId });
    expect(open.subjectSpec(open.previewSubject(s.state, installed.id)!)).toEqual({ definitionId: installed.id });
    // With the options chosen that it still offers.
    const [axis, a] = Object.entries(catalogue.variantAxes ?? {}).find(([, x]) => Object.keys(x.options).length > 1) ?? [];
    expect(axis, 'the theme has a component with variants').toBeTruthy();
    const other = Object.keys(a!.options).find((o) => o !== a!.default)!;
    expect(open.subjectSpec(open.previewSubject(s.state, catalogue.id)!, { [axis!]: other, gone: 'x' })).toEqual({
      componentId: catalogue.componentId,
      variants: { [axis!]: other }
    });
    expect(open.previewSubject(s.state, s.promo)).toBeNull();
    expect(open.previewSubject(s.state, 'nope')).toBeNull();
  });

  it('keeps only the variant options the component still offers, and none that are its defaults', () => {
    const def = {
      variantAxes: { tone: { label: 'Tone', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } } }
    } as unknown as ComponentDefinition;
    expect(open.previewVariants(def, { tone: 'dark' })).toEqual({ tone: 'dark' });
    expect(open.previewVariants(def, { tone: 'light' })).toBeUndefined();
    expect(open.previewVariants(def, { tone: 'gone', size: 'big' })).toBeUndefined();
    expect(open.previewVariants(def, { tone: 'dark', size: 'big' })).toEqual({ tone: 'dark' });
    expect(open.previewVariants(def, undefined)).toBeUndefined();
  });

  it('finds a catalogue card’s entry under its installed key once the project has it, and back once that is undone', () => {
    const list = [{ key: 'saved:x' }, { key: 'def:a' }, { key: 'theme:b' }];
    expect(open.pickedEntry(list, 'theme:a')).toEqual({ key: 'def:a' });
    expect(open.pickedEntry(list, 'theme:b')).toEqual({ key: 'theme:b' });
    expect(open.pickedEntry(list, 'def:b')).toEqual({ key: 'theme:b' });
    expect(open.pickedEntry(list, 'def:c')).toBeUndefined();
    expect(open.pickedEntry(list, 'saved:y')).toBeUndefined();
  });
});

describe('opening and letting go', () => {
  it('shows a theme component, then opens the author’s own in Component Studio and lets the preview go', () => {
    const { catalogue } = themeParts(s.state);
    open.openComponentEntry(entry(s.state, `theme:${catalogue.id}`));
    expect(store.getState().componentPreview).toEqual({ opening: 'w1', id: catalogue.id });
    expect(store.getState().componentsPicked).toEqual({ opening: 'w1', key: `theme:${catalogue.id}` });
    expect(open.componentPreviewShown(store.getState())).toBe(true);
    open.openComponentEntry(entry(s.state, `def:${s.promo}`));
    expect(store.getState().componentPreview).toBeNull();
    expect(store.getState().definitionMode?.definitionId).toBe(s.promo);
    expect(store.getState().componentsPicked).toEqual({ opening: 'w1', key: `def:${s.promo}` });
    expect(store.getState().componentsStudio).toEqual({ opening: 'w1', definitionId: s.promo, key: `def:${s.promo}` });
    expect(store.getState().leftTab).toBe('components');
  });

  it('lets the preview go, and forgets the card, when Component Studio opens another way (the command menu)', () => {
    const { installed } = themeParts(s.state);
    open.openComponentEntry(entry(s.state, `def:${s.promo}`));
    expect(store.getState().componentsStudio?.definitionId).toBe(s.promo);
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    expect(store.getState().componentPreview?.id).toBe(installed.id);
    expect(actions.openComponentStudio(s.promo)).toBe(true);
    expect(store.getState().componentPreview).toBeNull();
    expect(store.getState().componentsStudio).toBeNull();
  });

  it('keeps an index visible for its own translated header and goes to a page for a different header', () => {
    const { state } = applyOperations(s.state, [
      { type: 'collection.create', collectionId: 'news', route: '/news/', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' }
    ]);
    store.setState({ snapshot: { ...store.getState().snapshot, state } });
    expect(actions.editIndexPage('news')).toBe(true);
    const language = actions.editingIndexLanguage(store.getState());
    expect(language).toBe('fr');
    const translated = headerMenu(state, language)!.node.id;
    const original = headerMenu(state)!.node.id;
    expect(translated).not.toBe(original);
    expect(actions.goToShellPart('header', translated)).toBe(true);
    expect(store.getState().templateMode?.collectionId).toBe('news');
    expect(actions.goToShellPart('header', original)).toBe(true);
    expect(store.getState().templateMode).toBeNull();
    expect(store.getState().pageId).toBe(s.home);
  });

  it('a page choice uncovers the canvas even when Components stays open over the same page', () => {
    const { installed } = themeParts(s.state);
    const card = entry(s.state, `def:${installed.id}`);
    open.openComponentEntry(card);
    expect(actions.pageOutOfSight(store.getState(), s.home)).toBe(true);
    actions.selectPage(s.home);
    expect(store.getState().componentPreview).toBeNull();
    expect(store.getState().leftTab).toBe('components');
    actions.selectPage(s.about);
    open.openComponentEntry(card);
    const ref = { owner: page(s.home), nodeId: s.state.pages[s.home].rootIds[0], instancePath: [] };
    actions.selectPage(s.home, ref);
    expect(store.getState().componentPreview).toBeNull();
    expect(store.getState().pageId).toBe(s.home);
    expect(store.getState().selection).toEqual(ref);
    expect(store.getState().componentsPicked?.key).toBe(card.key);
  });

  it('keeps the options chosen when the same card opens again, and replaces them for another', () => {
    const { installed, catalogue } = themeParts(s.state);
    store.setState({ componentPreview: { opening: 'w1', id: installed.id, variants: { tone: 'dark' } } });
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    expect(store.getState().componentPreview).toEqual({ opening: 'w1', id: installed.id, variants: { tone: 'dark' } });
    open.openComponentEntry(entry(s.state, `theme:${catalogue.id}`));
    expect(store.getState().componentPreview).toEqual({ opening: 'w1', id: catalogue.id });
  });

  it('lets the preview go as the tab closes or another project opens', () => {
    const { installed } = themeParts(s.state);
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    store.setState({ leftTab: 'layers' });
    expect(store.getState().componentPreview).toBeNull();
    store.setState({ leftTab: 'components' });
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: 'w2' } });
    expect(store.getState().componentPreview).toBeNull();
    // Hiding the sidebar closes the tab too.
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: 'w1' } });
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    store.setState({ leftTab: null });
    expect(store.getState().componentPreview).toBeNull();
    // And closing the project.
    const snap = store.getState().snapshot;
    store.setState({ leftTab: 'components' });
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    store.setState({ snapshot: null });
    expect(store.getState().componentPreview).toBeNull();
    store.setState({ snapshot: snap });
    // Reopening the tab does not bring a preview let go of back.
    expect(open.componentPreviewShown(store.getState())).toBe(false);
  });

  it('is not shown in a project other than the one it was opened in, even before the store lets it go', () => {
    expect(
      open.componentPreviewShown({ componentPreview: { opening: 'w1', id: 'x' }, leftTab: 'components', snapshot: { workspaceKey: 'w2' } })
    ).toBe(false);
    expect(
      open.componentPreviewShown({ componentPreview: { opening: 'w1', id: 'x' }, leftTab: 'insert', snapshot: { workspaceKey: 'w1' } })
    ).toBe(false);
  });

  it('a saved card is only chosen, and lets a preview go', () => {
    const { installed } = themeParts(s.state);
    const sel = { owner: page(s.home), instancePath: [], nodeId: s.state.pages[s.home].rootIds[0] };
    store.setState({ selection: sel });
    open.openComponentEntry(entry(s.state, `def:${installed.id}`));
    const saved = componentLibrary(s.state, {
      saved: [
        {
          id: 'sc_1',
          digest: 'a'.repeat(24),
          name: 'Zebra',
          role: 'section',
          kind: 'managed',
          code: false,
          savedAt: '2026-11-01T00:00:00.000Z'
        }
      ]
    }).find((e) => e.source === 'saved')!;
    open.openComponentEntry(saved);
    expect(store.getState().componentPreview).toBeNull();
    expect(store.getState().componentsPicked).toEqual({ opening: 'w1', key: 'saved:sc_1' });
    expect(store.getState().definitionMode).toBeNull();
    expect(store.getState().selection).toEqual(sel);
  });
});
