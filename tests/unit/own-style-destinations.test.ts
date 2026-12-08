/**
 * Where an entry of Site styles' Elements with their own styles leads (#4083): the element where it is, with the part,
 * or the one item's part, chosen in the Inspector and the size its values are set for, where they can be reset.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refLabel } from '@shared/model';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import type { OwnStyleEntry } from '@engine/own-styles';
import { ownStyleChanges } from '@engine/own-styles';
import { DEF, project } from './fixtures/own-styles';

/** The events the jump sends the Inspector. */
const dispatched: Array<{ type: string; detail: unknown }> = [];
vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined, apply: () => new Promise(() => undefined) } },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: (e: { type: string; init?: { detail?: unknown } }) => (dispatched.push({ type: e.type, detail: e.init?.detail }), true)
});
// The Inspector is never drawn here: nothing waits a frame to land on its Style section.
vi.stubGlobal('requestAnimationFrame', () => 0);
vi.stubGlobal(
  'CustomEvent',
  class {
    constructor(
      public type: string,
      public init?: unknown
    ) {}
  }
);

interface EditorState {
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  styleScope: string;
  definitionMode: { definitionId: string } | null;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState> & Record<string, unknown>) => void;
};
const { openOwnStyles, entryTitle } = (await load('../../src/renderer/src/panels/OwnStyleList')) as {
  openOwnStyles: (e: OwnStyleEntry) => void;
  entryTitle: (e: OwnStyleEntry) => string;
};
const { reachByItem, itemReachKey, ITEM_REACH_EVENT } = (await load('../../src/renderer/src/lib/item-reach')) as {
  reachByItem: Map<string, string>;
  ITEM_REACH_EVENT: string;
  itemReachKey: (owner: OwnerRef, placement: string, itemId: string) => string;
};

const open = (state: ProjectState) =>
  store.setState({ snapshot: { state, revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot });
const entry = (s: ProjectState, test: (e: OwnStyleEntry) => boolean) => ownStyleChanges(s, refLabel).find(test)!;

describe('an element with its own styles, opened from Site styles', () => {
  beforeEach(() =>
    store.setState({ snapshot: null, selection: null, definitionMode: null, mode: 'edit', toasts: [], modal: null, styleScope: 'base' })
  );

  it('selects a basic element where it is', () => {
    const { s, home } = project();
    open(s);
    openOwnStyles(entry(s, (e) => e.nodeId === 'n_text'));
    expect(store.getState().selection).toEqual({ owner: home, instancePath: [], nodeId: 'n_text' });
  });

  it('chooses the part its values are on, at the size they are set for', () => {
    const { s, home } = project();
    open(s);
    const heading = entry(s, (e) => e.partId === 'heading');
    expect(entryTitle(heading)).toBe('Heading in Pricing');
    openOwnStyles(heading);
    expect(store.getState().selection).toEqual({ owner: home, instancePath: ['n_cards'], nodeId: 'heading', partId: 'heading' });
    expect(store.getState().styleScope).toBe('tablet');
  });

  it('chooses one item’s part on its own, so its Style is that item’s alone', () => {
    const { s, home } = project();
    open(s);
    const card = entry(s, (e) => e.itemId === 'i2');
    expect(entryTitle(card)).toBe('Card (item 2) in Pricing');
    openOwnStyles(card);
    expect(store.getState().selection).toEqual({
      owner: home,
      instancePath: ['n_cards'],
      nodeId: 'card',
      partId: 'card',
      itemPath: ['i2']
    });
    expect(reachByItem.get(itemReachKey(home, 'n_cards', 'i2'))).toBe('item');
    // An Inspector already showing that card for every card is asked to style it alone.
    expect(dispatched).toContainEqual({ type: ITEM_REACH_EVENT, detail: { key: itemReachKey(home, 'n_cards', 'i2') } });
  });

  it('selects the placement itself for its own values', () => {
    const { s, home } = project();
    open(s);
    openOwnStyles(entry(s, (e) => e.nodeId === 'n_cards' && e.partId === 'root'));
    expect(store.getState().selection).toEqual({ owner: home, instancePath: [], nodeId: 'n_cards' });
  });

  it('opens a code placement’s part in a design on the placement, which a design styles as a whole', () => {
    const { s } = project();
    const design: OwnerRef = { kind: 'component', id: DEF };
    const tree = s.components[DEF].tree!;
    s.components['project.code'] = {
      ...structuredClone(s.components[DEF]),
      id: 'project.code',
      componentId: 'project.code',
      kind: 'code',
      tree: undefined
    } as never;
    tree.nodes.n_inner = {
      id: 'n_inner',
      kind: 'instance',
      definitionId: 'project.code',
      props: {},
      overrides: { root: { base: { opacity: 0.5 } }, heading: { base: { color: '#050505' } } }
    } as never;
    (tree.nodes.root as { children: string[] }).children.push('n_inner');
    open(s);
    expect(
      ownStyleChanges(s, refLabel)
        .filter((e) => e.nodeId === 'n_inner')
        .map((e) => e.partId)
    ).toEqual(['root', 'heading']);
    openOwnStyles(entry(s, (e) => e.nodeId === 'n_inner' && e.partId === 'heading'));
    expect(store.getState().selection).toEqual({ owner: design, instancePath: [], nodeId: 'n_inner' });
  });

  it('opens a project design’s element in its component', () => {
    const { s } = project();
    open(s);
    openOwnStyles(entry(s, (e) => e.owner.kind === 'component'));
    expect(store.getState().definitionMode?.definitionId).toBe(DEF);
    expect(store.getState().selection).toEqual({ owner: { kind: 'component', id: DEF }, instancePath: [], nodeId: 'heading' });
  });
});
