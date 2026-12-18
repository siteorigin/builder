/**
 * Component Studio's overview of a component (#3462): where it is used, each placement a way to go there (out of the
 * studio, to the page, the shared footer, a parent design or a layout), what the studio shows on each variant axis, and
 * where the component came from, when the project records it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined, apply: () => new Promise(() => undefined) } },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

interface EditorState {
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  pageId: string | null;
  mode: string;
  leftTab: string | null;
  rightTab: string;
  definitionMode: { definitionId: string; returnPageId: string; studio?: { variants: Record<string, string>; sample: string } } | null;
  templateMode: { collectionId: string; entryId: string | null; archive?: boolean } | null;
  variantStyle: { definitionId: string; axis: string; variant: string } | null;
  variantStyleLeft: { definitionId: string; axis: string; variant: string } | null;
  toasts: Array<{ text: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState> & Record<string, unknown>) => void;
};
interface Place {
  owner: OwnerRef;
  nodeId: string;
  label: string;
  count: number;
  nodeIds: string[];
  unavailable?: string;
}
const overview = (await load('../../src/renderer/src/lib/component-overview')) as {
  overviewPlaces: (state: ProjectState, def: { id: string }, guest?: boolean) => Place[];
  codeParents: (state: ProjectState, def: { id: string }) => ComponentDefinition[];
  componentLineage: (state: ProjectState, def: ComponentDefinition) => string[];
  showOverviewPlace: (definitionId: string, place: { owner: OwnerRef; nodeId: string }, sidebar?: string) => boolean;
};
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  showStudioVariant: (definitionId: string, axis: string, option: string) => void;
};

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops);
const FOOTER: OwnerRef = { kind: 'shell', id: 'footer' };

const CARD: EditOperation = {
  type: 'component.upsert',
  name: 'Offer card',
  insertAs: 'element',
  properties: {},
  variantAxes: { tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain' }, bold: { label: 'Bold' } } } },
  nodes: [{ kind: 'element', id: 'root', tag: 'article', children: [] }]
};

/** A blank site with an Offer card of the project's own, placed on Home, on About and in the shared footer. */
function site() {
  const start = createStarterState('blank', 'Overview', false);
  const made = run(start, CARD, { type: 'page.create', title: 'About' });
  const id = made.results[0].definitionId as string;
  const about: OwnerRef = { kind: 'page', id: made.results[1].pageId as string };
  const home: OwnerRef = { kind: 'page', id: start.site.homePageId };
  const placed = run(
    made.state,
    { type: 'node.insert', owner: home, parentId: null, definitionId: id },
    { type: 'node.insert', owner: about, parentId: null, definitionId: id },
    { type: 'node.insert', owner: FOOTER, parentId: null, definitionId: id }
  );
  const [onHome, onAbout, inFooter] = placed.results.map((r) => r.nodeId as string);
  return { s: placed.state, id, home, about, onHome, onAbout, inFooter };
}

const open = (state: ProjectState, definitionId: string, returnPageId: string) =>
  store.setState({
    snapshot: { state, revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot,
    pageId: returnPageId,
    definitionMode: { definitionId, returnPageId, studio: { variants: {}, sample: 'defaults' } },
    selection: null,
    mode: 'edit'
  });

describe('where a component is used, in Component Studio’s overview', () => {
  beforeEach(() =>
    store.setState({
      snapshot: null,
      selection: null,
      templateMode: null,
      definitionMode: null,
      variantStyle: null,
      mode: 'edit',
      toasts: [],
      modal: null
    })
  );

  it('lists a component used on two pages and in the shared footer, one row each, in site order', () => {
    const c = site();
    expect(overview.overviewPlaces(c.s, { id: c.id }).map((p) => [p.owner, p.nodeId, p.label, p.count, p.unavailable])).toEqual([
      [FOOTER, c.inFooter, 'Shared footer', 1, undefined],
      [c.home, c.onHome, 'Home', 1, undefined],
      [c.about, c.onAbout, 'About', 1, undefined]
    ]);
    // Pages follow the site's order, not the order the placements were made in.
    const reordered = structuredClone(c.s);
    reordered.site.pageOrder = [c.about.id, ...reordered.site.pageOrder.filter((id) => id !== c.about.id)];
    expect(overview.overviewPlaces(reordered, { id: c.id }).map((p) => p.label)).toEqual(['Shared footer', 'About', 'Home']);
  });

  it('names a parent design, and counts several placements in one place, going to the first there', () => {
    const c = site();
    const wrap = run(c.s, { ...CARD, name: 'Offer wrap', variantAxes: undefined } as EditOperation);
    const wrapId = wrap.results[0].definitionId as string;
    const more = run(
      wrap.state,
      { type: 'node.insert', owner: { kind: 'component', id: wrapId }, parentId: 'root', definitionId: c.id },
      { type: 'node.insert', owner: c.about, parentId: null, index: 0, definitionId: c.id }
    );
    const [inWrap, first] = more.results.map((r) => r.nodeId as string);
    expect(overview.overviewPlaces(more.state, { id: c.id }).map((p) => [p.owner, p.nodeId, p.label, p.count])).toEqual([
      [FOOTER, c.inFooter, 'Shared footer', 1],
      [c.home, c.onHome, 'Home', 1],
      [c.about, first, 'About, 2 placements', 2],
      [{ kind: 'component', id: wrapId }, inWrap, 'Inside Offer wrap', 1]
    ]);
    // Each of a place's placements, in the order they appear there, so its link can go to each in turn.
    const about = overview.overviewPlaces(more.state, { id: c.id }).find((p) => p.count === 2)!;
    expect(about.nodeIds).toEqual([first, c.onAbout]);
  });

  it('lists the code components whose source places it apart, since they have no node for it', () => {
    const c = site();
    const coder = {
      ...c.s.components[c.id],
      id: 'c_coder',
      name: 'Coder',
      kind: 'code' as const,
      owner: 'project' as const,
      tree: undefined,
      dependencies: [c.id]
    };
    const s = { ...c.s, components: { ...c.s.components, [coder.id]: coder } };
    expect(overview.codeParents(s, { id: c.id }).map((d) => d.id)).toEqual(['c_coder']);
    expect(overview.codeParents(c.s, { id: c.id })).toEqual([]);
    // Code converted from its own generated file only takes its styles: no placement.
    const converted = { ...coder, id: 'c_converted', generatedFrom: c.id };
    expect(
      overview.codeParents({ ...s, components: { ...s.components, [converted.id]: converted } }, { id: c.id }).map((d) => d.id)
    ).toEqual(['c_coder']);
  });

  it('keeps a row for each placement in the shared footer, which may be in another language’s version', () => {
    const c = site();
    const more = run(c.s, { type: 'node.insert', owner: FOOTER, parentId: null, definitionId: c.id });
    const second = more.results[0].nodeId as string;
    expect(
      overview
        .overviewPlaces(more.state, { id: c.id })
        .filter((p) => p.owner.kind === 'shell')
        .map((p) => [p.nodeId, p.label, p.count])
    ).toEqual([
      [c.inFooter, 'Shared footer, after Footer, 1 of 2', 1],
      [second, `Shared footer, after Offer card, 2 of 2`, 1]
    ]);
  });

  it('marks a placement in an archive layout no page shows as one it can’t go to', () => {
    const c = site();
    let s = run(
      c.s,
      {
        type: 'collection.create',
        collectionId: 'notes',
        name: 'Notes',
        kind: 'editorial',
        route: '/notes/',
        pages: { detail: true, archive: true }
      },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    ).state;
    s = run(s, { type: 'node.insert', owner: { kind: 'archive', id: 'notes' }, parentId: null, definitionId: c.id }).state;
    expect(overview.overviewPlaces(s, { id: c.id }).at(-1)).toMatchObject({ label: 'Notes archive layout' });
    expect(overview.overviewPlaces(s, { id: c.id }).at(-1)?.unavailable).toBeUndefined();
    const off = structuredClone(s);
    off.collections.notes.settings.pages = { detail: true, archive: false };
    expect(overview.overviewPlaces(off, { id: c.id }).at(-1)?.unavailable).toBe('Archive pages are off, so no page shows this layout.');
  });

  it('goes from the studio to a placement on a page, selected there', () => {
    const c = site();
    open(c.s, c.id, c.home.id);
    expect(overview.showOverviewPlace(c.id, { owner: c.about, nodeId: c.onAbout })).toBe(true);
    const now = store.getState();
    expect(now.definitionMode).toBeNull();
    expect(now.pageId).toBe(c.about.id);
    expect(now.selection).toEqual({ owner: c.about, instancePath: [], nodeId: c.onAbout });
  });

  it('goes to the shared footer on the page the studio returns to', () => {
    const c = site();
    open(c.s, c.id, c.about.id);
    // The page shown behind the studio is not the one it returns to: the return page is preferred.
    store.setState({ pageId: c.home.id });
    expect(overview.showOverviewPlace(c.id, { owner: FOOTER, nodeId: c.inFooter })).toBe(true);
    expect(store.getState().definitionMode).toBeNull();
    expect(store.getState().pageId).toBe(c.about.id);
    expect(store.getState().selection).toEqual({ owner: FOOTER, instancePath: [], nodeId: c.inFooter });
  });

  it('opens a parent design in the studio with the placement inside it selected', () => {
    const c = site();
    const wrap = run(c.s, { ...CARD, name: 'Offer wrap', variantAxes: undefined } as EditOperation);
    const wrapId = wrap.results[0].definitionId as string;
    const inside = run(wrap.state, { type: 'node.insert', owner: { kind: 'component', id: wrapId }, parentId: 'root', definitionId: c.id });
    const nodeId = inside.results[0].nodeId as string;
    open(inside.state, c.id, c.about.id);
    expect(overview.showOverviewPlace(c.id, { owner: { kind: 'component', id: wrapId }, nodeId })).toBe(true);
    expect(store.getState().definitionMode).toMatchObject({
      definitionId: wrapId,
      returnPageId: c.about.id,
      studio: { variants: {}, sample: 'defaults' }
    });
    expect(store.getState().selection).toEqual({ owner: { kind: 'component', id: wrapId }, instancePath: [], nodeId });
  });

  it('says a placement removed since the list was shown has gone, and stays in the studio', () => {
    const c = site();
    const s = run(c.s, { type: 'node.remove', owner: c.about, nodeId: c.onAbout }).state;
    open(s, c.id, c.home.id);
    expect(overview.showOverviewPlace(c.id, { owner: c.about, nodeId: c.onAbout })).toBe(false);
    expect(store.getState().definitionMode?.definitionId).toBe(c.id);
    expect(store.getState().toasts.at(-1)?.text).toBe('That placement has been removed since the list was shown.');
  });

  it('never goes to another component placed at the same node since the list was shown', () => {
    const c = site();
    const other = run(c.s, { ...CARD, name: 'Other card' } as EditOperation);
    const s = structuredClone(other.state);
    (s.pages[c.about.id].nodes[c.onAbout] as { definitionId: string }).definitionId = other.results[0].definitionId as string;
    open(s, c.id, c.home.id);
    expect(overview.showOverviewPlace(c.id, { owner: c.about, nodeId: c.onAbout })).toBe(false);
    expect(store.getState().definitionMode?.definitionId).toBe(c.id);
    expect(store.getState().selection).toBeNull();
    expect(store.getState().toasts.at(-1)?.text).toBe('That placement has been removed since the list was shown.');
  });
});

describe('where a component is used, for a live session’s guest in the Components tab (#3472)', () => {
  beforeEach(() =>
    store.setState({
      snapshot: null,
      selection: null,
      templateMode: null,
      definitionMode: null,
      variantStyle: null,
      mode: 'edit',
      toasts: [],
      modal: null,
      leftTab: 'components',
      rightTab: 'inspect'
    })
  );

  /** The host's project as a guest is shown it, on `pageId`, with the Components tab open. */
  const asGuest = (state: ProjectState, pageId: string, patch: Record<string, unknown> = {}) =>
    store.setState({
      snapshot: { state, revision: 1, workspaceKey: 'remote:join-1' } as unknown as ProjectSnapshot,
      pageId,
      definitionMode: null,
      templateMode: null,
      selection: null,
      mode: 'edit',
      leftTab: 'components',
      ...patch
    });

  /** The overview's site, with the Offer card also inside an Offer wrap design and in the Notes archive layout. */
  function everywhere() {
    const c = site();
    const wrap = run(c.s, { ...CARD, name: 'Offer wrap', variantAxes: undefined } as EditOperation);
    const wrapId = wrap.results[0].definitionId as string;
    let s = run(wrap.state, { type: 'node.insert', owner: { kind: 'component', id: wrapId }, parentId: 'root', definitionId: c.id }).state;
    s = run(
      s,
      {
        type: 'collection.create',
        collectionId: 'notes',
        name: 'Notes',
        kind: 'editorial',
        route: '/notes/',
        pages: { detail: true, archive: true }
      },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    ).state;
    const archived = run(s, { type: 'node.insert', owner: { kind: 'archive', id: 'notes' }, parentId: null, definitionId: c.id });
    return { ...c, s: archived.state, wrapId, inArchive: archived.results[0].nodeId as string };
  }
  const LAYOUT = 'Collection layouts are the host’s to open in a live session.';
  const DESIGN = 'Component designs are the host’s to open in a live session.';
  const NO_PAGE = 'No page shows this placement, so it can’t be viewed in a live session.';

  it('lists every place for a guest, and says why it can’t go to a layout or another design', () => {
    const c = everywhere();
    const rows = (guest: boolean, s = c.s) => overview.overviewPlaces(s, { id: c.id }, guest).map((p) => [p.label, p.unavailable]);
    // The host goes everywhere the studio goes.
    expect(rows(false)).toEqual([
      ['Shared footer', undefined],
      ['Home', undefined],
      ['About', undefined],
      ['Notes archive layout', undefined],
      ['Inside Offer wrap', undefined]
    ]);
    expect(rows(true)).toEqual([
      ['Shared footer', undefined],
      ['Home', undefined],
      ['About', undefined],
      ['Notes archive layout', LAYOUT],
      ['Inside Offer wrap', DESIGN]
    ]);
    // A footer no page shows is out of a guest's reach: only a collection's layout could show it.
    const noFooter = structuredClone(c.s);
    for (const p of Object.values(noFooter.pages)) p.showFooter = false;
    expect(rows(true, noFooter)[0]).toEqual(['Shared footer', NO_PAGE]);
    expect(rows(false, noFooter)[0]).toEqual(['Shared footer', undefined]);
  });

  it('asks of a placement in the French footer whether a French page shows it, not whether any page shows the footer', () => {
    const c = everywhere();
    // About is in French, and the Offer card is the French footer's: only About shows it, while Home shows the footer.
    const fr = structuredClone(c.s);
    fr.pages[c.about.id].language = 'fr';
    fr.site.shell.footer.nodes[c.inFooter].language = 'fr';
    const shown = overview.overviewPlaces(fr, { id: c.id }, true)[0];
    expect([shown.owner, shown.unavailable]).toEqual([FOOTER, undefined]);
    // About's footer turned off: Home still shows the footer, but not the French one.
    const off = structuredClone(fr);
    off.pages[c.about.id].showFooter = false;
    expect(overview.overviewPlaces(off, { id: c.id }, true)[0]).toMatchObject({ owner: FOOTER, unavailable: NO_PAGE });
    asGuest(off, c.home.id, { mode: 'preview' });
    expect(overview.showOverviewPlace(c.id, { owner: FOOTER, nodeId: c.inFooter }, 'components')).toBe(false);
    expect(store.getState().toasts.at(-1)?.text).toBe(NO_PAGE);
    expect([store.getState().pageId, store.getState().selection]).toEqual([c.home.id, null]);
    // With About's French footer on, the guest goes to it on About.
    asGuest(fr, c.home.id);
    expect(overview.showOverviewPlace(c.id, { owner: FOOTER, nodeId: c.inFooter }, 'components')).toBe(true);
    expect([store.getState().pageId, store.getState().selection]).toEqual([
      c.about.id,
      { owner: FOOTER, instancePath: [], nodeId: c.inFooter }
    ]);
  });

  it('takes a guest to a placement on a page, out of Preview, with the Components tab left open', () => {
    const c = everywhere();
    asGuest(c.s, c.home.id, { mode: 'preview' });
    expect(overview.showOverviewPlace(c.id, { owner: c.about, nodeId: c.onAbout }, 'components')).toBe(true);
    const now = store.getState();
    expect(now.pageId).toBe(c.about.id);
    expect(now.selection).toEqual({ owner: c.about, instancePath: [], nodeId: c.onAbout });
    expect(now.mode).toBe('edit');
    expect(now.leftTab).toBe('components');
    expect(now.rightTab).toBe('inspect');
    expect(now.definitionMode).toBeNull();
  });

  it('refuses a guest a layout, another design or a footer no page shows now, whatever the list said, and nothing moves', () => {
    const c = everywhere();
    const stays = () => {
      const now = store.getState();
      expect([now.pageId, now.selection, now.mode, now.leftTab, now.definitionMode, now.templateMode]).toEqual([
        c.home.id,
        null,
        'preview',
        'components',
        null,
        null
      ]);
    };
    asGuest(c.s, c.home.id, { mode: 'preview' });
    expect(overview.showOverviewPlace(c.id, { owner: { kind: 'archive', id: 'notes' }, nodeId: c.inArchive }, 'components')).toBe(false);
    expect(store.getState().toasts.at(-1)?.text).toBe(LAYOUT);
    stays();
    const inWrap = Object.keys(c.s.components[c.wrapId].tree!.nodes).find((id) => id !== 'root')!;
    expect(overview.showOverviewPlace(c.id, { owner: { kind: 'component', id: c.wrapId }, nodeId: inWrap }, 'components')).toBe(false);
    expect(store.getState().toasts.at(-1)?.text).toBe(DESIGN);
    stays();
    // The footer row was listed while a page showed it; the host has turned the footer off on every page since.
    const noFooter = structuredClone(c.s);
    for (const p of Object.values(noFooter.pages)) p.showFooter = false;
    asGuest(noFooter, c.home.id, { mode: 'preview' });
    expect(overview.showOverviewPlace(c.id, { owner: FOOTER, nodeId: c.inFooter }, 'components')).toBe(false);
    expect(store.getState().toasts.at(-1)?.text).toBe(NO_PAGE);
    stays();
    // The host's own copy of the same project goes to the layout.
    store.setState({ snapshot: { state: c.s, revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot });
    expect(overview.showOverviewPlace(c.id, { owner: { kind: 'archive', id: 'notes' }, nodeId: c.inArchive }, 'components')).toBe(true);
    expect(store.getState().selection).toMatchObject({ owner: { kind: 'archive', id: 'notes' }, nodeId: c.inArchive });
  });
});

describe('a variant chosen in the overview', () => {
  it('switches what the studio previews, and lets go of a look being styled on that axis only', () => {
    const c = site();
    open(c.s, c.id, c.home.id);
    store.setState({
      definitionMode: { ...store.getState().definitionMode!, studio: { variants: { size: 'large' }, sample: 'defaults' } }
    });
    const styling = { definitionId: c.id, axis: 'tone', variant: 'plain' };
    store.setState({ variantStyle: styling, variantStyleLeft: null });
    // The look being styled chosen again, or another axis changed, keeps it.
    actions.showStudioVariant(c.id, 'tone', 'plain');
    expect(store.getState().variantStyle).toEqual(styling);
    actions.showStudioVariant(c.id, 'size', 'small');
    expect(store.getState().variantStyle).toEqual(styling);
    expect(store.getState().variantStyleLeft).toBeNull();
    actions.showStudioVariant(c.id, 'tone', 'bold');
    // The other axis's choice stays.
    expect(store.getState().definitionMode?.studio?.variants).toEqual({ size: 'small', tone: 'bold' });
    expect(store.getState().variantStyle).toBeNull();
    // What it let go of is kept, so the Inspector can offer to style it again (#6873).
    expect(store.getState().variantStyleLeft).toEqual(styling);
    // Another component's choice never reaches the studio open.
    actions.showStudioVariant('other', 'tone', 'plain');
    expect(store.getState().definitionMode?.studio?.variants).toEqual({ size: 'small', tone: 'bold' });
  });
});

describe('where a component came from', () => {
  const s = createStarterState('business', 'Lineage', false);
  const theme = Object.values(s.components).find((d) => d.owner === 'theme')!;
  const def = (provenance: ComponentDefinition['provenance']): ComponentDefinition => ({
    ...theme,
    id: 'mine',
    owner: 'project',
    name: 'Mine',
    provenance
  });
  const withMine = (d: ComponentDefinition, extra: ComponentDefinition[] = []): ProjectState => ({
    ...s,
    components: { ...s.components, [d.id]: d, ...Object.fromEntries(extra.map((e) => [e.id, e])) }
  });

  it('names a copy of a theme component, of the project’s own, and of one gone since', () => {
    const copy = def({ forkedFrom: theme.id, createdBy: 'user' });
    expect(overview.componentLineage(withMine(copy), copy)).toEqual([`Copy of the theme’s ${theme.name}`]);
    const original = { ...theme, id: 'orig', owner: 'project' as const, name: 'Pricing' };
    const ofMine = def({ forkedFrom: 'orig' });
    expect(overview.componentLineage(withMine(ofMine, [original]), ofMine)).toEqual(['Copy of Pricing']);
    const orphan = def({ forkedFrom: 'gone' });
    expect(overview.componentLineage(withMine(orphan), orphan)).toEqual(['Copy of a component no longer in this project']);
  });

  it('says an import, and that the AI made it, and nothing for one simply made here', () => {
    const imported = def({ importedFrom: 'c_elsewhere', createdBy: 'ai' });
    expect(overview.componentLineage(withMine(imported), imported)).toEqual([
      'Imported from another project, a component file or your personal library',
      'Made with AI'
    ]);
    // Each is said on its own.
    const userImport = def({ importedFrom: 'c_elsewhere', createdBy: 'user' });
    expect(overview.componentLineage(withMine(userImport), userImport)).toEqual([
      'Imported from another project, a component file or your personal library'
    ]);
    const aiMade = def({ createdBy: 'ai' });
    expect(overview.componentLineage(withMine(aiMade), aiMade)).toEqual(['Made with AI']);
    const aiCopy = def({ forkedFrom: theme.id, importedFrom: 'ignored', createdBy: 'ai' });
    expect(overview.componentLineage(withMine(aiCopy), aiCopy)).toEqual([`Copy of the theme’s ${theme.name}`, 'Made with AI']);
    const made = def({ createdBy: 'user' });
    expect(overview.componentLineage(withMine(made), made)).toEqual([]);
    expect(overview.componentLineage(withMine(def(undefined)), def(undefined))).toEqual([]);
  });
});
