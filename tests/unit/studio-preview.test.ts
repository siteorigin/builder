/**
 * Preview inside Component Studio (#2206): the component stays on its own, to be used as a visitor would, and Edit
 * comes back to it as it was left. Preview of anything else (a post from the writer) still leaves the studio.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { splitHero } from './fixtures/definition-tools-designs';

/** Everything written to the project's local state, which the surroundings taken from a page never reach (#4533). */
const savedLocal: unknown[] = [];
vi.stubGlobal('window', {
  builder: {
    project: {
      saveLocalState: async (...args: unknown[]) => {
        savedLocal.push(args);
      }
    },
    platform: 'darwin'
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  openComponentStudio: (id: string, opts?: { keepList?: boolean; fromPage?: boolean }) => boolean;
  setStudioView: (patch: Record<string, unknown>) => void;
  settleStudioSurround: (asked: object, got: object | null) => void;
  setMode: (mode: 'edit' | 'preview') => void;
  leaveStudio: () => void;
  leaveStudioToEdit: () => void;
};

let home: string;
let def: ReturnType<typeof splitHero>;

beforeEach(() => {
  const state = structuredClone(createStarterState('business', 'Studio', false)) as ProjectState;
  def = splitHero();
  def.owner = 'project';
  state.components[def.id] = def;
  home = state.site.homePageId;
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: { state, revision: 1, workspaceKey: 'w1' } as unknown as ProjectSnapshot,
    pageId: home,
    mode: 'edit',
    leftTab: 'pages',
    post: null,
    postView: 'write',
    selection: null,
    previewReturn: null,
    definitionMode: null,
    templateMode: null,
    modal: null
  });
  expect(actions.openComponentStudio(def.id)).toBe(true);
});

const part = (): ElementRef => ({
  owner: { kind: 'component', id: def.id },
  instancePath: [],
  nodeId: (def as { tree: { rootIds: string[] } }).tree.rootIds[0]
});

describe('Preview in Component Studio', () => {
  it('keeps the component open as it was shown, and Edit returns to what was selected', () => {
    actions.setStudioView({ sample: 'long', variants: { tone: 'inverse' }, states: { open: true } });
    const chosen: ElementRef = {
      ...part(),
      nodeId: Object.values(def.parts)
        .map((p) => p.nodeId)
        .find((id) => id !== part().nodeId)!
    };
    store.setState({ selection: chosen });
    const studio = store.getState().definitionMode;
    actions.setMode('preview');
    expect(store.getState()).toMatchObject({ mode: 'preview', selection: null, pageId: home });
    expect(store.getState().definitionMode).toEqual(studio);
    // The preview bar still works while previewing, to try another sample live.
    actions.setStudioView({ sample: 'empty' });
    expect(store.getState().definitionMode.studio.sample).toBe('empty');
    actions.setMode('edit');
    expect(store.getState()).toMatchObject({
      mode: 'edit',
      selection: chosen,
      definitionMode: { definitionId: def.id, studio: { sample: 'empty', variants: { tone: 'inverse' }, states: { open: true } } }
    });
  });

  it('keeps it open from the toolbar, also once the SEO view over it is left', () => {
    actions.setMode('preview');
    expect(store.getState().definitionMode?.studio).toBeTruthy();
    actions.setMode('edit');
    store.setState({ leftTab: 'seo' });
    (store as unknown as { leaveSeoView: () => void }).leaveSeoView();
    actions.setMode('preview');
    expect(store.getState().mode).toBe('preview');
    expect(store.getState().definitionMode?.studio).toBeTruthy();
  });

  it('ends the studio when the Posts workspace is what gets previewed', () => {
    store.setState({ leftTab: 'posts', postView: 'write' });
    actions.setMode('preview');
    expect(store.getState()).toMatchObject({ mode: 'preview', definitionMode: null, pageId: home });
  });

  it('is left, for the page it was opened from, when the site is what gets previewed', () => {
    store.setState({
      pageId: 'elsewhere',
      selection: part(),
      previewReturn: { pageId: home, ref: part(), revision: 1, definitionId: def.id }
    });
    actions.leaveStudio();
    expect(store.getState()).toMatchObject({ definitionMode: null, pageId: home, selection: null, previewReturn: null });
  });

  it('is done from Preview by going back to editing the page', () => {
    actions.setMode('preview');
    actions.leaveStudioToEdit();
    expect(store.getState()).toMatchObject({ mode: 'edit', definitionMode: null, pageId: home, selection: null });
  });
});

describe('Component Studio opened from a placement on a page (#4533)', () => {
  const styles = { surface: { 'background-color': 'rgb(16, 32, 64)', 'background-image': 'none' }, vars: { '--so-color-text': '#fff' } };
  const answer = { label: 'Home', scheme: 'light', styles };
  /** Editing the component everywhere on the page, then the mode band's Open in Component Studio. */
  const openFromPage = () => {
    store.setState({ definitionMode: { definitionId: def.id, returnPageId: home, returnSelection: part() }, selection: null });
    expect(actions.openComponentStudio(def.id, { fromPage: true })).toBe(true);
    return store.getState().definitionMode.studio.surround;
  };

  it('asks the page for the placement’s surroundings, and takes the answer only for the studio that asked', () => {
    const asked = openFromPage();
    expect(asked).toEqual({ capturing: true });
    // A choice made meanwhile keeps the request, and the answer lands beside it.
    actions.setStudioView({ sample: 'long' });
    actions.settleStudioSurround(asked, answer);
    expect(store.getState().definitionMode.studio).toMatchObject({ sample: 'long', surround: answer });
    // A late answer to a request already settled, or to an earlier opening, changes nothing.
    actions.settleStudioSurround(asked, null);
    expect(store.getState().definitionMode.studio.surround).toEqual(answer);
    // Done, and opened from the page again: a request of its own, which the old one's answer never fills.
    store.setState({ definitionMode: null });
    const again = openFromPage();
    expect(again).toEqual({ capturing: true });
    expect(again).not.toBe(asked);
    actions.settleStudioSurround(asked, answer);
    expect(store.getState().definitionMode.studio.surround).toBe(again);
    // No answer: the site's own surface, and the first preview is prepared.
    actions.settleStudioSurround(again, null);
    expect(store.getState().definitionMode.studio.surround).toBeUndefined();
  });

  it('keeps them through a link to the open studio, and the Components list shows the site’s own surface', () => {
    const asked = openFromPage();
    actions.settleStudioSurround(asked, answer);
    actions.setStudioView({ surface: 'site', sample: 'long' });
    actions.openComponentStudio(def.id);
    expect(store.getState().definitionMode.studio).toMatchObject({ surround: answer, surface: 'site', sample: 'long' });
    actions.openComponentStudio(def.id, { keepList: true });
    const studio = store.getState().definitionMode.studio;
    expect(studio.surround).toBeUndefined();
    expect(studio.surface).toBeUndefined();
    // Everything else the studio shows stays as it was.
    expect(studio.sample).toBe('long');
    // Opened from the list on its own: nothing is asked of any page.
    store.setState({ definitionMode: null });
    actions.openComponentStudio(def.id, { keepList: true });
    expect(store.getState().definitionMode.studio.surround).toBeUndefined();
  });

  it('never reaches the project: no change is made and the snapshot is the same', () => {
    savedLocal.splice(0);
    const snapshot = store.getState().snapshot;
    const asked = openFromPage();
    actions.settleStudioSurround(asked, answer);
    actions.setStudioView({ surface: 'site' });
    expect(store.getState().snapshot).toBe(snapshot);
    expect(JSON.stringify(store.getState().snapshot.state)).not.toContain('rgb(16, 32, 64)');
    // Nor the project's local state, written as the studio opens and its view changes.
    expect(JSON.stringify(savedLocal)).not.toContain('rgb(16, 32, 64)');
    expect(JSON.stringify(savedLocal)).not.toContain('capturing');
    expect(JSON.stringify(savedLocal)).not.toContain('surround');
  });
});
