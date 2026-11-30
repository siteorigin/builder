import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { ProjectSession } from '../../src/main/project/session';

/*
 * Locking a section or element from the editor (#2404): the one command its menus offer, and every structural action
 * (delete, duplicate, move, typing on the page) held back from it, with why.
 */

/** Home: a Section holding a Stack (with a paragraph) and a heading, then an empty Section. */
function page(state = createStarterState('blank', 'Locks', false)) {
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  return applyOperations(state, [
    { type: 'node.insert', owner, newNodeId: 'n_section', componentId: 'layout.section' },
    { type: 'node.insert', owner, newNodeId: 'n_stack', parentId: 'n_section', slot: 'content', primitive: 'stack' },
    { type: 'node.insert', owner, newNodeId: 'n_para', parentId: 'n_stack', primitive: 'paragraph', text: 'Legal words' },
    { type: 'node.insert', owner, newNodeId: 'n_head', parentId: 'n_section', slot: 'content', primitive: 'heading', text: 'Beside it' },
    { type: 'node.insert', owner, newNodeId: 'n_other', componentId: 'layout.section' }
  ]).state;
}

let session: ProjectSession;
const opening = 'opening#locks';
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) => session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' }).then(refresh),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });

interface EditorState {
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  pageId: string | null;
  definitionMode: unknown;
  mode: string;
  toasts: Array<{ text: string; kind: string }>;
}
type Lock = { label: string; locked: boolean; run: () => Promise<boolean> } | null;
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  deleteSelection: () => Promise<void>;
  duplicateSelection: () => Promise<void>;
  moveSelection: (dir: -1 | 1) => Promise<void>;
  structuralTarget: (ref: ElementRef | null) => ElementRef | null;
  canInlineEdit: (ref: ElementRef) => boolean;
  deleteLayers: () => Promise<void>;
};
const locks = (await load('../../src/renderer/src/lib/locks')) as { lockCommand: (st: ProjectState, ref: ElementRef | null) => Lock; selectionLock: (st: ProjectState, ref: ElementRef | null) => { own: boolean; node: { id: string } } | null };

function refresh<T>(r: T): T {
  store.setState({ snapshot: { state: session.state, revision: session.revision, history: session.historyInfo(), workspaceKey: opening, aiBusy: false, dir: 'project' } as unknown as ProjectSnapshot });
  return r;
}

const dirs: string[] = [];
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-lock-actions-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, page());
  store.setState({ toasts: [], selection: null, layerSet: null, pageId: session.state.site.homePageId, definitionMode: null, mode: 'edit' });
  refresh(null);
});
afterEach(async () => {
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const home = (): OwnerRef => ({ kind: 'page', id: session.state.site.homePageId });
const at = (nodeId: string): ElementRef => ({ owner: home(), instancePath: [], nodeId });
const nodes = () => session.state.pages[session.state.site.homePageId].nodes;
const st = () => store.getState().snapshot!.state;
const lastToast = () => store.getState().toasts.at(-1)?.text;

describe('locking from the editor (#2404)', () => {
  it('offers Lock, then Unlock, and each is one change Undo takes back', async () => {
    const lock = locks.lockCommand(st(), at('n_stack'))!;
    expect(lock).toMatchObject({ label: 'Lock', locked: false });
    expect(await lock.run()).toBe(true);
    expect(nodes().n_stack.locked).toBe(true);
    expect(session.historyInfo().entries.at(-1)?.label).toMatch(/^Lock Stack/);
    // Inside it, the command unlocks it by name.
    expect(locks.lockCommand(st(), at('n_para'))).toMatchObject({ label: 'Unlock “Stack”', locked: true });
    expect(locks.selectionLock(st(), at('n_para'))).toMatchObject({ own: false, node: { id: 'n_stack' } });
    const unlock = locks.lockCommand(st(), at('n_stack'))!;
    expect(unlock).toMatchObject({ label: 'Unlock', locked: true });
    expect(await unlock.run()).toBe(true);
    expect(nodes().n_stack.locked).toBeUndefined();
  });

  it('offers nothing to lock in a read-only project', async () => {
    store.setState({ snapshot: { ...store.getState().snapshot!, readOnly: { reason: 'Read only' } } as unknown as ProjectSnapshot });
    expect(locks.lockCommand(st(), at('n_stack'))).toBeNull();
  });

  it('holds back delete, duplicate, move and typing on the page for locked content, saying why', async () => {
    await locks.lockCommand(st(), at('n_stack'))!.run();
    for (const id of ['n_stack', 'n_para', 'n_section']) expect(actions.structuralTarget(at(id)), id).toBeNull();
    expect(actions.structuralTarget(at('n_head'))).not.toBeNull();
    expect(actions.canInlineEdit(at('n_para'))).toBe(false);
    expect(actions.canInlineEdit(at('n_head'))).toBe(true);

    store.setState({ selection: at('n_stack') });
    const before = JSON.stringify(nodes());
    await actions.deleteSelection();
    expect(lastToast()).toBe('“Stack” is locked. Unlock it to change it.');
    await actions.deleteLayers();
    await actions.duplicateSelection();
    await actions.moveSelection(1);
    store.setState({ selection: at('n_para') });
    await actions.deleteSelection();
    expect(lastToast()).toBe('This is inside “Stack”, which is locked. Unlock “Stack” to change it.');
    store.setState({ selection: at('n_section') });
    await actions.deleteSelection();
    expect(lastToast()).toBe('This holds “Stack”, which is locked. Unlock “Stack” first.');
    expect(JSON.stringify(nodes())).toBe(before);

    // Unlocked, it is deleted as before.
    await locks.lockCommand(st(), at('n_stack'))!.run();
    store.setState({ selection: at('n_stack') });
    await actions.deleteSelection();
    expect(nodes().n_stack).toBeUndefined();
  });
});
