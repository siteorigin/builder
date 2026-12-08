import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';
import { restorePacks } from './fixtures/packs';
import { registerManaged } from './fixtures/component-contract-designs';

// What the author picks while a change is saved stays picked once it lands (#4647): in a live session a guest's save is
// a round trip through the relay, so an action that selects what it made when its answer comes must not take the
// selection back from what was picked meanwhile. The editor's store and actions run against a real project session
// through a stand-in for the preload bridge, whose saves wait for the test to let them through.
let session: ProjectSession;
let opening = 'opening#1';
let openings = 0;
const calls: Promise<unknown>[] = [];
let gate: Promise<void> | null = null;
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string; coalesceKey?: string } = {}) => {
      const p = (async () => {
        if (gate) await gate;
        const r = await session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' });
        refresh();
        return r;
      })();
      calls.push(p);
      return p;
    },
    resync: async () => refresh(null),
    snapshot: async () => current(),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} }
};
vi.stubGlobal('window', { builder: bridge, addEventListener: () => {}, removeEventListener: () => {}, getSelection: () => null });

interface EditorState {
  toasts: Array<{ text: string }>;
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  slotTarget: unknown;
  pageId: string | null;
  definitionMode: unknown;
  templateMode: unknown;
  modal: unknown;
  mode: 'edit' | 'preview';
}
const load = (path: string) => import(/* @vite-ignore */ path);
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  detachPlacement: (ref?: ElementRef | null) => Promise<void>;
  insertPattern: (packId: string, patternId: string, label: string) => Promise<string | undefined>;
};
const { getState, setState, shownUpdate } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
  shownUpdate: (snap: ProjectSnapshot) => Partial<EditorState>;
};

const current = () =>
  ({
    state: session.state,
    revision: session.revision,
    history: session.historyInfo(),
    workspaceKey: opening,
    aiBusy: false
  }) as unknown as ProjectSnapshot;
function refresh<T>(r?: T): T | undefined {
  setState(shownUpdate(current()));
  return r;
}
async function settle() {
  for (let i = 0; i < 20; i++) {
    await Promise.all(calls.splice(0));
    await new Promise((r) => setTimeout(r, 0));
  }
}

const dirs: string[] = [];
let owner: OwnerRef;
let section = '';
let text = '';
let themeId = '';
const ref = (nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-keeps-pick-'));
  dirs.push(dir);
  // A page with a section placed on it, holding a paragraph.
  let state = createStarterState('blank', 'Studio', false);
  owner = { kind: 'page', id: state.site.homePageId };
  const step = (ops: Parameters<typeof applyOperations>[1]) => {
    const out = applyOperations(state, ops);
    state = out.state;
    return out.results.map((r) => r.nodeId as string);
  };
  [section] = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
  [text] = step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Ada' }]);
  themeId = state.site.themeId;
  session = await ProjectSession.create(dir, state);
  opening = `opening#${++openings}`;
  gate = null;
  setState({
    mode: 'edit',
    snapshot: null,
    toasts: [],
    selection: null,
    layerSet: null,
    slotTarget: null,
    modal: null,
    definitionMode: null,
    templateMode: null,
    pageId: owner.id
  });
  refresh();
});
afterEach(async () => {
  try {
    await settle();
  } finally {
    await session.close();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  }
});

/** Hold saves back until the returned function lets them through. */
function hold(): () => void {
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  return () => {
    gate = null;
    open();
  };
}

describe('a change that selects what it made once it lands', () => {
  it('detaches a placement and selects what replaced it, unless something else was picked while it was saved', async () => {
    // Detaching turns a design's tree into elements, so the Gallery placed is the managed design of its contract
    // (fixtures/component-contract-designs), registered as Foundation's.
    registerManaged('media.gallery');
    onTestFinished(async () => void (await restorePacks()));
    const place = async () => {
      const r = await session.apply(
        { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'media.gallery' }] },
        { label: 'Add', source: 'user' }
      );
      refresh();
      const id = r.results?.[0]?.nodeId as string;
      expect(session.state.pages[owner.id].nodes[id]?.kind).toBe('instance');
      return id;
    };
    const first = await place();
    const start = ref(first);
    const page = () => session.state.pages[owner.id];
    const before = new Set(Object.keys(page().nodes));
    const at = page().rootIds.indexOf(first);
    setState({ selection: start });
    await actions.detachPlacement();
    await settle();
    // What replaced it, where it was, is selected: the placement is gone.
    const replaced = getState().selection;
    expect(replaced).toMatchObject({ owner, instancePath: [] });
    expect(page().nodes[first]).toBeUndefined();
    expect(replaced!.nodeId).toBe(page().rootIds[at]);
    expect(before.has(replaced!.nodeId)).toBe(false);

    // Again, with the author picking the paragraph while the save is on its way.
    const second = await place();
    const open = hold();
    setState({ selection: ref(second) });
    const done = actions.detachPlacement();
    await new Promise((r) => setTimeout(r, 0));
    const picked = ref(text);
    setState({ selection: picked });
    open();
    await done;
    await settle();
    expect(session.state.pages[owner.id].nodes[second]?.kind).not.toBe('instance');
    expect(getState().selection).toBe(picked);
  });

  it('inserts a pattern and selects its first section, unless something else was picked while it was saved', async () => {
    const pattern = findTheme(themeId)?.patterns?.[0];
    expect(pattern, 'the theme has a pattern').toBeTruthy();
    const open = hold();
    const done = actions.insertPattern(themeId, pattern!.id, pattern!.name ?? 'Pattern');
    await new Promise((r) => setTimeout(r, 0));
    const picked = ref(text);
    setState({ selection: picked });
    open();
    await done;
    await settle();
    expect(session.state.pages[owner.id].rootIds.length).toBeGreaterThan(1);
    expect(getState().selection).toBe(picked);
    // Picking nothing meanwhile, the first of its sections is selected.
    const roots = new Set(session.state.pages[owner.id].rootIds);
    setState({ selection: null });
    await actions.insertPattern(themeId, pattern!.id, pattern!.name ?? 'Pattern');
    await settle();
    const added = session.state.pages[owner.id].rootIds.filter((id) => !roots.has(id));
    expect(added.length).toBeGreaterThan(0);
    expect(getState().selection).toMatchObject({ owner, instancePath: [], nodeId: added[0] });
  });
});
