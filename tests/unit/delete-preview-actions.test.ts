import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

// An element deleted, taken off the canvas before its save lands (#4506): the editor's store and actions run against a
// real project session through a stand-in for the preload bridge, whose saves wait for the test to let them through,
// and the page is told once what became of each deletion, however many tries its save takes.
let session: ProjectSession;
let opening = 'opening#1';
let openings = 0;
const calls: Promise<unknown>[] = [];
const track = <T>(p: Promise<T>) => (calls.push(p), p);
/** Saves wait for this while it is set. */
let gate: Promise<void> | null = null;
/** A save refused rather than made, while set. */
let refuse = false;
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string; coalesceKey?: string } = {}) =>
      track(
        (async () => {
          said.push('apply');
          if (gate) await gate;
          // Refused as stale: the project moved on, which Delete tries again.
          if (refuse) return { ok: false, revision: session.revision, error: { code: 'STALE_REVISION', message: 'Stale.' } };
          const r = await session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' });
          refresh();
          return r;
        })()
      ),
    resync: async () => refresh(null),
    snapshot: async () => current(),
    copy: (pageId: string, nodeId: string | string[], rev: number) => session.copy(pageId, nodeId, rev),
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
  pageId: string | null;
  definitionMode: unknown;
  templateMode: unknown;
  mode: 'edit' | 'preview';
}
interface Shown {
  descs: Array<{ ctx: string; node: string }>;
  empty: Array<{ ctx: string; node: string; label: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  deleteSelection: () => Promise<void>;
  deleteLayers: () => Promise<void>;
};
const clipboard = (await load('../../src/renderer/src/lib/clipboard')) as { cutSelection: () => boolean };
const deletion = (await load('../../src/renderer/src/lib/delete-preview')) as {
  setDeletionSink: (
    s: {
      addresses(state: ProjectState, ref: ElementRef): Array<{ ctx: string; node: string }>;
      show(id: string, show: Shown): boolean;
      handoff(id: string, revision: number): void;
      clear(id: string): void;
    } | null
  ) => void;
};
const { setState, shownUpdate } = (await load('../../src/renderer/src/store')) as {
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
const tick = () => new Promise((r) => setTimeout(r, 0));

/** What the page was told, in order. */
let said: string[] = [];
const dirs: string[] = [];
let owner: OwnerRef;
let a = '';
let b = '';
let stack = '';
const ref = (nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
const children = (id: string, s: ProjectState = session.state) => (s.pages[owner.id].nodes[id] as { children: string[] }).children;

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-delete-preview-'));
  dirs.push(dir);
  // A page with a Stack holding two paragraphs.
  let state = createStarterState('blank', 'Studio', false);
  owner = { kind: 'page', id: state.site.homePageId };
  const step = (ops: Parameters<typeof applyOperations>[1]) => {
    const out = applyOperations(state, ops);
    state = out.state;
    return out.results.map((r) => r.nodeId as string);
  };
  const [section] = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
  [stack] = step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'stack' }]);
  [a, b] = step([
    { type: 'node.insert', owner, parentId: stack, primitive: 'paragraph', text: 'Ada' },
    { type: 'node.insert', owner, parentId: stack, primitive: 'paragraph', text: 'Bo' }
  ]);
  session = await ProjectSession.create(dir, state);
  opening = `opening#${++openings}`;
  gate = null;
  refuse = false;
  said = [];
  deletion.setDeletionSink({
    addresses: (_state, r) => [{ ctx: `page:${r.owner.id}`, node: r.nodeId }],
    show: (id, show) => (
      said.push(`show ${show.descs.map((d) => d.node).join(',')} empty ${show.empty.map((d) => d.label).join(',')}`),
      true
    ),
    handoff: (_id, revision) => said.push(`handoff ${revision}`),
    clear: () => said.push('clear')
  });
  setState({
    mode: 'edit',
    snapshot: null,
    toasts: [],
    selection: null,
    layerSet: null,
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
    deletion.setDeletionSink(null);
    await session.close();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  }
});

describe('an element deleted, off the canvas before its save lands', () => {
  it('is taken off the page as Delete is asked, then handed to the revision its save made', async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    setState({ selection: ref(a) });
    const done = actions.deleteSelection();
    await tick();
    // Off the page before the save is even sent, and while it is on its way.
    expect(said).toEqual([`show ${a} empty `, 'apply']);
    expect(children(stack)).toEqual([a, b]);
    open();
    await done;
    await settle();
    expect(children(stack)).toEqual([b]);
    expect(said).toEqual([`show ${a} empty `, 'apply', `handoff ${session.revision}`]);
  });

  it('is put back once, after every try, when its save is refused', async () => {
    refuse = true;
    setState({ selection: ref(b) });
    await actions.deleteSelection();
    await settle();
    expect(children(stack)).toEqual([a, b]);
    // Shown once, kept through each try, and put back once all of them are refused.
    expect(said.filter((x) => x === 'apply').length).toBeGreaterThan(1);
    expect(said.filter((x) => x !== 'apply')).toEqual([`show ${b} empty `, 'clear']);
    expect(said.at(-1)).toBe('clear');
  });

  it('is taken off the page for a Cut, a container left empty framed as the page will frame it', async () => {
    // The Stack's two paragraphs, cut together.
    setState({ selection: ref(a), layerSet: { owner, ids: [a, b], anchor: a } });
    expect(clipboard.cutSelection()).toBe(true);
    await settle();
    const shown = said.find((s) => s.startsWith('show'));
    expect(shown).toBe(`show ${a},${b} empty Stack`);
    expect(said.at(-1)).toBe(`handoff ${session.revision}`);
    expect(children(stack)).toEqual([]);
  });

  it('is taken off the page for layers deleted together', async () => {
    setState({ selection: ref(a), layerSet: { owner, ids: [a, b], anchor: a } });
    await actions.deleteLayers();
    await settle();
    expect(said).toEqual([`show ${a},${b} empty Stack`, 'apply', `handoff ${session.revision}`]);
    expect(children(stack)).toEqual([]);
  });
});
