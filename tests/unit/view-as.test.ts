/**
 * View as (#5206): the author previews the editor as the client of a locked design (Client) or a live session's copy editor sees it. The
 * project the editor is shown is the role's, the author's own snapshot is never changed, and every call to the project
 * is held to the role at the transport: edits go to be checked as the role's, Undo and Redo take only the steps the
 * preview's own edits made, and what would change the project's setup, publish it or ask the AI waits for the author's
 * own editor.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryInfo, ProjectSnapshot } from '@shared/api';
import type { ApplyResult, EditBatch, EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { COPY_ONLY_REASON } from '@shared/remote-snapshot';
import { authorSnapshot, viewedSnapshot, type ViewAs } from '../../src/renderer/src/lib/view-as-snapshot';
import { HERO, heroDesign } from './fixtures/live-copy-editor-designs';

type Call = ReturnType<typeof vi.fn>;
const ok = (entryId?: string, revision = 2): ApplyResult => ({ ok: true, revision, ...(entryId ? { entryId } : {}) }) as ApplyResult;
const project: Record<string, Call> = {
  apply: vi.fn(async () => ok()),
  undo: vi.fn(async () => ok()),
  redo: vi.fn(async () => ok()),
  undoEntry: vi.fn(async () => ok()),
  saveLocalState: vi.fn(async () => undefined),
  importAssets: vi.fn(async () => ({ ok: true, assetIds: [] })),
  restoreVersion: vi.fn(async () => ok()),
  restoreVersionItem: vi.fn(async () => ({ ok: true })),
  setEditingMode: vi.fn(async () => ({ ok: true })),
  exportStatic: vi.fn(async () => undefined),
  hostingPublish: vi.fn(async () => undefined),
  runCheck: vi.fn(async () => ({ ok: true })),
  locateAsset: vi.fn(async () => undefined),
  reloadFromDisk: vi.fn(async () => undefined),
  readSource: vi.fn(async () => 'source'),
  flush: vi.fn(async () => true)
};
const ai = {
  send: vi.fn(async () => undefined),
  openConversation: vi.fn(async (): Promise<unknown> => undefined),
  newConversation: vi.fn(async (): Promise<unknown> => undefined),
  forkPoints: vi.fn(async (): Promise<unknown> => undefined),
  deleteConversation: vi.fn(async () => undefined),
  providers: vi.fn(async () => []),
  conversations: vi.fn(async () => [])
};
const live = { start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) };
const notes = {
  list: vi.fn(async () => null),
  add: vi.fn(async () => ({ ok: true })),
  resolve: vi.fn(async () => ({ ok: true })),
  delete: vi.fn(async () => ({ ok: true }))
};
const projects = { discardWordPressStart: vi.fn(async () => undefined), recents: vi.fn(async () => []) };

// The editor's store reads the preload's API; loaded untyped, as other tests load it, so the node project's type check
// never takes in the renderer's own files.
vi.stubGlobal('window', {
  builder: { project, ai, live, notes, projects, on: () => () => undefined },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('HTMLElement', class {});
const load = (path: string) => import(/* @vite-ignore */ path);
type Api = Record<string, (...a: unknown[]) => Promise<unknown>>;
const store = (await load('../../src/renderer/src/store')) as {
  api: { project: Api; ai: Api; live: Api; notes: Api; projects: Api };
  getState: () => Record<string, unknown> & { snapshot: ProjectSnapshot | null; viewAs: ViewAs | null };
  setState: (s: Record<string, unknown>) => void;
  projectHistory: (action: 'undo' | 'redo', repeat?: boolean) => void;
};
const viewAs = (await load('../../src/renderer/src/lib/view-as')) as {
  setViewAs: (role: 'content' | 'copy-editor' | null) => Promise<boolean>;
  viewAsRole: (s: unknown) => string | null;
  viewAsUnavailable: (s: unknown) => string | null;
  ViewAsRefused: new (...a: unknown[]) => Error;
  settleViewAs: (s: unknown) => void;
};
const { api, getState, setState } = store;
const refusedAs = (promise: Promise<unknown>) => expect(promise).rejects.toBeInstanceOf(viewAs.ViewAsRefused);

const KEY = '/Users/ana/Sites/handoff#1';
/** A History step, made in the preview named `preview` when it is given (HistoryInfo entries' `preview`). */
const entry = (id: string, applied: boolean, preview?: string) => ({
  id,
  label: id,
  source: 'user',
  time: '',
  revision: 1,
  applied,
  ...(preview ? { preview } : {})
});
function history(entries: HistoryInfo['entries']): HistoryInfo {
  const cursor = entries.filter((e) => e.applied).length;
  return { canUndo: cursor > 0, canRedo: cursor < entries.length, entries };
}

/** A blank site with the copy editor's split hero placed once on Home: its heading is copy, its button label is not. */
function copySite() {
  const start = createStarterState('blank', 'Preview', false);
  heroDesign(start);
  const owner: OwnerRef = { kind: 'page', id: start.site.homePageId };
  const r = applyOperations(start, [{ type: 'node.insert', owner, parentId: null, definitionId: HERO }]);
  const hero = r.results[0].nodeId as string;
  const words: EditOperation = { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Fresh bread daily' };
  const button: EditOperation = { type: 'instance.setProp', owner, nodeId: hero, prop: 'primaryLabel', value: 'Order' };
  return { state: r.state, hero, words, button };
}

function snapshot(
  state: ProjectState = createStarterState('business', 'Handoff', false),
  over: Partial<ProjectSnapshot> = {}
): ProjectSnapshot {
  return {
    workspaceKey: KEY,
    revision: 1,
    state,
    history: history([entry('before', true)]),
    recentExports: [{ dir: '/tmp/out' }],
    exportedForms: { contact: '["contact"]' },
    publishStatus: { kind: 'published' },
    conflicts: [{ path: 'site.json' }],
    ...over
  } as unknown as ProjectSnapshot;
}
const view = (role: ViewAs['role']): ViewAs => ({ opening: KEY, role, id: 'preview-1' });
const inContentMode = (s: ProjectState): ProjectState => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });

/** The author's own History changed to `entries` while the preview shown stays on, as a snapshot from main lands. */
function historyNow(entries: HistoryInfo['entries'], revision = 3) {
  const s = getState();
  const author = authorSnapshot(s.snapshot)!;
  setState({ snapshot: viewedSnapshot({ ...author, revision, history: history(entries) }, s.viewAs) });
}

describe('the project a preview shows', () => {
  it('is the author’s own while no preview is on, or one is on for another opening', () => {
    const raw = snapshot();
    expect(viewedSnapshot(raw, null)).toBe(raw);
    expect(viewedSnapshot(raw, { ...view('content'), opening: '/Users/ana/Sites/other#1' })).toBe(raw);
  });

  it('protects the design in Content mode’s, in the editor’s copy only', () => {
    const raw = snapshot();
    const v = view('content');
    const shown = viewedSnapshot(raw, v);
    expect(shown.state.manifest.editingMode).toBe('content');
    expect(raw.state.manifest.editingMode).toBeUndefined();
    expect(shown.state.pages).toBe(raw.state.pages);
    // The author's own snapshot is what it was made from, and the same preview of it is the same snapshot.
    expect(authorSnapshot(shown)).toBe(raw);
    expect(viewedSnapshot(shown, v)).toBe(shown);
    expect(viewedSnapshot(raw, v)).toBe(shown);
    // A project already in Content mode is shown as it is.
    const locked = snapshot(inContentMode(createStarterState('business', 'Handoff', false)));
    expect(viewedSnapshot(locked, v).state).toBe(locked.state);
  });

  it('gives a copy editor its grant and nothing of the host’s, read-only otherwise', () => {
    const { state, hero } = copySite();
    const raw = snapshot(inContentMode(state));
    const shown = viewedSnapshot(raw, view('copy-editor'));
    expect(shown.readOnly).toMatchObject({ reason: COPY_ONLY_REASON, canUnlock: false, copyOnly: { paused: false } });
    expect(shown.readOnly?.copyOnly?.props[HERO]).toContain('heading');
    expect(shown.readOnly?.copyOnly?.props[HERO]).not.toContain('primaryLabel');
    expect(shown.state.pages[state.site.homePageId].nodes[hero]).toBeDefined();
    // The host's own Content mode is not a copy editor's, as a live session never sends it.
    expect(shown.state.manifest.editingMode).toBeUndefined();
    expect(raw.state.manifest.editingMode).toBe('content');
    expect(shown.recentExports).toEqual([]);
    expect(shown.exportedForms).toBeUndefined();
    expect(shown.publishStatus).toBeUndefined();
    expect(shown.conflicts).toEqual([]);
    expect(shown.history.entries).toEqual([]);
    // Paused while the AI makes changes, as a guest's is.
    expect(
      viewedSnapshot(snapshot(state, { aiBusy: true } as Partial<ProjectSnapshot>), view('copy-editor')).readOnly?.copyOnly?.paused
    ).toBe(true);
    // A project open read-only stays so for every role.
    const locked = snapshot(undefined, { readOnly: { reason: 'Opened read-only', canUnlock: true } });
    expect(viewedSnapshot(locked, view('copy-editor')).readOnly).toEqual(locked.readOnly);
  });

  it('undoes and redoes only the steps the preview made', () => {
    const steps = (later?: string, mine = 'preview-1') =>
      snapshot(undefined, {
        history: {
          ...history([entry('before', true), entry('mine', true, mine), entry('later', false, later)]),
          undoLabel: 'mine',
          redoLabel: 'later'
        }
      });
    expect(viewedSnapshot(steps(), view('content')).history).toMatchObject({ canUndo: true, canRedo: false });
    expect(viewedSnapshot(steps(), view('content')).history.redoBlocked).toMatch(/wasn’t made while viewing as Client/);
    expect(viewedSnapshot(steps('preview-1'), view('content')).history).toMatchObject({ canUndo: true, canRedo: true });
    // Another preview's steps, an earlier one of the same role's included, are not this one's.
    const none = viewedSnapshot(steps('preview-0', 'preview-0'), view('content')).history;
    expect(none).toMatchObject({ canUndo: false, canRedo: false });
    expect(none.undoBlocked).toMatch(/wasn’t made while viewing as Client/);
    // A copy editor sees no History but its own steps' names.
    expect(viewedSnapshot(steps(), view('copy-editor')).history).toMatchObject({ canUndo: true, undoLabel: 'mine', entries: [] });
    expect(viewedSnapshot(steps(), view('copy-editor')).history.redoLabel).toBeUndefined();
  });
});

describe('a preview’s calls to the project', () => {
  beforeEach(async () => {
    for (const ns of [project, ai, live, notes, projects]) for (const f of Object.values(ns)) f.mockClear();
    project.apply.mockResolvedValue(ok());
    setState({
      screen: 'editor',
      viewAs: null,
      snapshot: snapshot(),
      modal: null,
      definitionMode: null,
      templateMode: null,
      designVariations: null
    });
    await viewAs.setViewAs(null);
  });

  it('leaves the author’s own editor’s calls as they are', async () => {
    const batch: EditBatch = { operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }] } as EditBatch;
    await api.project.apply(batch, { coalesceKey: 'color' });
    expect(project.apply).toHaveBeenCalledWith(batch, { coalesceKey: 'color' });
    await api.project.setEditingMode(KEY, 'content');
    expect(project.setEditingMode).toHaveBeenCalledWith(KEY, 'content');
  });

  it('starts and ends without changing the project, and gives the author’s panels back', async () => {
    setState({ leftTab: 'assets', rightTab: 'styles', aiOpen: true });
    expect(await viewAs.setViewAs('content')).toBe(true);
    expect(viewAs.viewAsRole(getState())).toBe('content');
    expect(getState().snapshot?.state.manifest.editingMode).toBe('content');
    expect(await viewAs.setViewAs('copy-editor')).toBe(true);
    // A copy editor's panels from the first frame.
    expect(getState()).toMatchObject({ leftTab: 'pages', rightTab: 'inspect' });
    expect(await viewAs.setViewAs(null)).toBe(true);
    expect(viewAs.viewAsRole(getState())).toBeNull();
    expect(getState().snapshot?.state.manifest.editingMode).toBeUndefined();
    expect(getState()).toMatchObject({ leftTab: 'assets', rightTab: 'styles', aiOpen: true });
    expect(project.apply).not.toHaveBeenCalled();
    expect(project.setEditingMode).not.toHaveBeenCalled();
  });

  it('refuses the author’s calls that change the project while main opens another conversation, and waits for pictures on their way in (#5403)', async () => {
    const moves = store as unknown as {
      openConversationAfterEdits: (id: string) => Promise<unknown>;
      SWITCHING: string;
    };
    let imported!: () => void;
    project.importAssets.mockReturnValueOnce(new Promise((r) => (imported = () => r({ ok: true, assetIds: ['a_1'] }))));
    const importing = api.project.importAssets(KEY, []);
    let answer!: (c: unknown) => void;
    ai.openConversation.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const opened = moves.openConversationAfterEdits('c_b');
    await new Promise((r) => setTimeout(r, 50));
    // The picture on its way in lands on the design it was added to before main is asked.
    expect(ai.openConversation).not.toHaveBeenCalled();
    imported();
    expect(await importing).toEqual({ ok: true, assetIds: ['a_1'] });
    await vi.waitFor(() => expect(ai.openConversation).toHaveBeenCalledWith('c_b'));
    // Until main answers, every call that would change the project is refused, and none that reads it.
    await expect(api.project.importAssets(KEY, [])).rejects.toThrow(moves.SWITCHING);
    await expect(api.project.restoreVersion('v1')).rejects.toThrow(moves.SWITCHING);
    // A request would be made on the design shown too; a conversation's list is only read.
    await expect(api.ai.send('Tighten the hero', {}, 'c_a')).rejects.toThrow(moves.SWITCHING);
    expect(project.importAssets).toHaveBeenCalledTimes(1);
    expect(project.restoreVersion).not.toHaveBeenCalled();
    expect(ai.send).not.toHaveBeenCalled();
    expect(await api.project.readSource('src/routes/+page.svelte')).toBe('source');
    await api.ai.conversations();
    expect(ai.conversations).toHaveBeenCalled();
    answer({ id: 'c_b', title: 'B', createdAt: '', messages: [] });
    await opened;
    await api.project.importAssets(KEY, []);
    expect(project.importAssets).toHaveBeenCalledTimes(2);
    await api.ai.send('Tighten the hero', {}, 'c_b');
    expect(ai.send).toHaveBeenCalledTimes(1);
  });

  it('takes only the last role chosen while an edit settles', async () => {
    const first = viewAs.setViewAs('content');
    const second = viewAs.setViewAs(null);
    expect(await second).toBe(true);
    expect(await first).toBe(false);
    expect(viewAs.viewAsRole(getState())).toBeNull();
  });

  it('is offered only for a project of the author’s own, open to edit, with no design open', () => {
    const s = getState();
    expect(viewAs.viewAsUnavailable(s)).toBeNull();
    expect(viewAs.viewAsUnavailable({ ...s, snapshot: snapshot(undefined, { readOnly: { reason: 'x', canUnlock: true } }) })).toMatch(
      /read-only/
    );
    expect(viewAs.viewAsUnavailable({ ...s, snapshot: snapshot(undefined, { aiBusy: true } as Partial<ProjectSnapshot>) })).toMatch(/AI/);
    expect(viewAs.viewAsUnavailable({ ...s, snapshot: snapshot(undefined, { workspaceKey: 'remote:join-1' }) })).toMatch(/your own/);
    expect(viewAs.viewAsUnavailable({ ...s, leaving: true })).toMatch(/your own/);
    expect(viewAs.viewAsUnavailable({ ...s, remote: { phase: 'joining' } })).toMatch(/your own/);
    expect(viewAs.viewAsUnavailable({ ...s, definitionMode: { definitionId: 'x' } })).toMatch(/component or layout/);
    expect(viewAs.viewAsUnavailable({ ...s, mode: 'edit', templateMode: { collectionId: 'posts' } })).toMatch(/component or layout/);
    expect(viewAs.viewAsUnavailable({ ...s, designVariations: { opening: KEY, family: 'f' } })).toMatch(/Design Variations/);
  });

  it('sends an edit to be checked as the role’s, its History steps apart from the author’s and its own', async () => {
    await viewAs.setViewAs('content');
    const firstId = getState().viewAs!.id;
    const batch = { operations: [{ type: 'node.setContent' }] } as unknown as EditBatch;
    await api.project.apply(batch, { coalesceKey: 'text', steps: ['a'] });
    const opts = project.apply.mock.calls[0][1] as Record<string, unknown>;
    expect(opts).toMatchObject({
      viewAs: 'content',
      preview: firstId,
      coalesceKey: `view-as:${firstId}:text`,
      steps: [`view-as:${firstId}:a`]
    });
    // The step main recorded for it is the preview's own as soon as History shows it, before the save's reply.
    historyNow([entry('before', true), entry('mine', true, firstId)]);
    expect(getState().snapshot?.history.canUndo).toBe(true);
    // Another preview names its edits apart, and owns none of the first one's steps.
    await viewAs.setViewAs(null);
    await viewAs.setViewAs('content');
    expect(getState().viewAs!.id).not.toBe(firstId);
    historyNow([entry('before', true), entry('mine', true, firstId)]);
    expect(getState().snapshot?.history.canUndo).toBe(false);
  });

  it('sends a copy editor’s edit within its grant as one step, and refuses one outside it before it is sent', async () => {
    const site = copySite();
    setState({ snapshot: snapshot(site.state) });
    await viewAs.setViewAs('copy-editor');
    await api.project.apply({ operations: [site.words] }, { steps: ['a'] });
    expect(project.apply).toHaveBeenCalledTimes(1);
    expect(project.apply.mock.calls[0][1]).toMatchObject({ viewAs: 'copy-editor' });
    expect(project.apply.mock.calls[0][1]).not.toHaveProperty('steps');
    const r = (await api.project.apply({ operations: [site.button] })) as ApplyResult;
    expect(r.ok).toBe(false);
    expect(project.apply).toHaveBeenCalledTimes(1);
  });

  it('never undoes or redoes a step it did not make, however it is asked', async () => {
    await viewAs.setViewAs('content');
    const undone = (await api.project.undo()) as ApplyResult;
    expect(undone.ok).toBe(false);
    expect(undone.error?.message).toMatch(/wasn’t made while viewing as Client/);
    // A step that came since in another way (a change on disk) is not the preview's either.
    historyNow([entry('before', true), entry('external', true), entry('undone', false)]);
    expect(((await api.project.undo()) as ApplyResult).ok).toBe(false);
    expect(((await api.project.redo()) as ApplyResult).ok).toBe(false);
    // Nor one a waiting press or a toast names, nor one of an earlier preview's.
    expect(((await api.project.undo(undefined, { workspaceKey: KEY, revision: 3, entryId: 'external' })) as ApplyResult).ok).toBe(false);
    historyNow([entry('before', true), entry('external', true), entry('earlier', false, 'preview-0')]);
    expect(((await api.project.redo({ workspaceKey: KEY, revision: 3, entryId: 'earlier' })) as ApplyResult).ok).toBe(false);
    expect(((await api.project.undoEntry('before', KEY)) as ApplyResult).ok).toBe(false);
    expect(project.undo).not.toHaveBeenCalled();
    expect(project.redo).not.toHaveBeenCalled();
    expect(project.undoEntry).not.toHaveBeenCalled();
    // With no step shown, nothing is sent at all.
    historyNow([]);
    expect(await api.project.undo()).toBeUndefined();
    expect(project.undo).not.toHaveBeenCalled();
  });

  it('undoes and redoes a step of its own, pinned to it', async () => {
    await viewAs.setViewAs('content');
    const id = getState().viewAs!.id;
    // Two steps one save made (a writer's), each the preview's own, and the press reaching the earlier one too.
    historyNow([entry('before', true), entry('typed', true, id), entry('mine', true, id)]);
    await api.project.undo();
    expect(project.undo).toHaveBeenCalledWith(undefined, { workspaceKey: KEY, revision: 3, entryId: 'mine' });
    historyNow([entry('before', true), entry('typed', true, id), entry('mine', false, id)], 4);
    await api.project.undo();
    expect(project.undo).toHaveBeenLastCalledWith(undefined, { workspaceKey: KEY, revision: 4, entryId: 'typed' });
    historyNow([entry('before', true), entry('typed', true, id), entry('mine', false, id)], 4);
    await api.project.redo();
    expect(project.redo).toHaveBeenCalledWith({ workspaceKey: KEY, revision: 4, entryId: 'mine' });
    // A press that waited behind another stays pinned as it was asked.
    const waited = { workspaceKey: KEY, revision: 2, entryId: 'mine' };
    await api.project.redo(waited);
    expect(project.redo).toHaveBeenLastCalledWith(waited);
    await api.project.undoEntry('typed', KEY);
    expect(project.undoEntry).toHaveBeenCalledWith('typed', KEY);
  });

  it('takes presses sent together only through the steps it made in a row, and stops before one it did not (#5305)', async () => {
    await viewAs.setViewAs('content');
    const id = getState().viewAs!.id;
    historyNow([
      entry('external', true),
      entry('typed', true, id),
      entry('mine', true, id),
      entry('again', false, id),
      entry('later', false)
    ]);
    const undo = { workspaceKey: KEY, revision: 3, entryId: 'mine', count: 5 };
    await api.project.undo(undefined, undo);
    expect(project.undo).toHaveBeenLastCalledWith(undefined, { ...undo, count: 2 });
    // As the caller asked it: the editor reads how many it sent there.
    expect(undo.count).toBe(5);
    await api.project.redo({ workspaceKey: KEY, revision: 3, entryId: 'again', count: 3 });
    expect(project.redo).toHaveBeenLastCalledWith({ workspaceKey: KEY, revision: 3, entryId: 'again', count: 1 });
    // One it did not make is never the first.
    expect(((await api.project.undo(undefined, { workspaceKey: KEY, revision: 3, entryId: 'external', count: 2 })) as ApplyResult).ok).toBe(
      false
    );
    expect(project.undo).toHaveBeenCalledTimes(1);
  });

  it('takes a copy editor’s presses made while one is on its way together, by History its editor is shown none of (#5305)', async () => {
    const site = copySite();
    setState({ snapshot: snapshot(site.state) });
    await viewAs.setViewAs('copy-editor');
    const id = getState().viewAs!.id;
    const steps = (applied: number) => ['before', 'a', 'b', 'c'].map((e, i) => entry(e, i < applied, i ? id : undefined));
    historyNow(steps(4));
    expect(getState().snapshot?.history.entries).toEqual([]);
    const held = () => {
      let answer!: (r: ApplyResult) => void;
      const promise = new Promise<ApplyResult>((r) => (answer = r));
      return { promise, answer: (r: ApplyResult) => answer(r) };
    };
    const [first, second] = [held(), held()];
    project.undo.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    for (let i = 0; i < 3; i++) store.projectHistory('undo');
    expect(project.undo).toHaveBeenCalledTimes(1);
    historyNow(steps(3), 4);
    first.answer(ok(undefined, 4));
    await new Promise((r) => setTimeout(r, 10));
    expect(project.undo).toHaveBeenCalledTimes(2);
    expect(project.undo).toHaveBeenLastCalledWith(undefined, { workspaceKey: KEY, revision: 4, entryId: 'b', count: 2 });
    historyNow(steps(1), 5);
    second.answer({ ok: true, revision: 5, historySteps: 2 });
    await new Promise((r) => setTimeout(r, 10));
    expect(project.undo).toHaveBeenCalledTimes(2);
  });

  it('keeps where the author left the editor, and holds what would change the project’s setup, publish it or ask the AI', async () => {
    await viewAs.setViewAs('content');
    await expect(api.project.saveLocalState({})).resolves.toBeUndefined();
    expect(project.saveLocalState).not.toHaveBeenCalled();
    await refusedAs(api.project.setEditingMode(KEY, 'full'));
    await refusedAs(api.project.restoreVersion('v1'));
    await refusedAs(api.project.restoreVersionItem('v1', 1, {}, KEY));
    await refusedAs(api.project.exportStatic());
    await refusedAs(api.project.hostingPublish({}));
    await refusedAs(api.project.runCheck(KEY, 'test'));
    await refusedAs(api.project.locateAsset('a1'));
    await refusedAs(api.project.reloadFromDisk());
    await refusedAs(api.ai.send({}));
    await refusedAs(api.ai.openConversation('c1'));
    await refusedAs(api.ai.deleteConversation('c1'));
    await refusedAs(api.live.start({}));
    await refusedAs(api.projects.discardWordPressStart(KEY));
    for (const f of [
      project.setEditingMode,
      project.restoreVersionItem,
      project.runCheck,
      project.locateAsset,
      ai.send,
      ai.openConversation
    ])
      expect(f).not.toHaveBeenCalled();
    // Reading the project and the AI's providers, and stopping a session, are the preview's as well.
    await expect(api.project.readSource('src/app.css')).resolves.toBe('source');
    await expect(api.ai.providers()).resolves.toEqual([]);
    await expect(api.live.stop()).resolves.toBeUndefined();
    await expect(api.projects.recents()).resolves.toEqual([]);
  });

  it('leaves the project’s notes to a client in Content mode, and as they are to a copy editor', async () => {
    await viewAs.setViewAs('content');
    await api.notes.add(KEY, {});
    expect(notes.add).toHaveBeenCalledTimes(1);
    await viewAs.setViewAs('copy-editor');
    await refusedAs(api.notes.add(KEY, {}));
    await refusedAs(api.notes.resolve(KEY, 'n1', true));
    await refusedAs(api.notes.delete(KEY, 'n1'));
    await api.notes.list(KEY);
    expect(notes.list).toHaveBeenCalled();
    expect(notes.add).toHaveBeenCalledTimes(1);
    expect(notes.delete).not.toHaveBeenCalled();
  });

  it('imports pictures and documents in Content mode’s preview, as its own steps, never fonts, and none in a copy editor’s', async () => {
    await viewAs.setViewAs('content');
    const id = getState().viewAs!.id;
    await api.project.importAssets(['/tmp/photo.jpg', '/tmp/menu.pdf']);
    expect(project.importAssets).toHaveBeenLastCalledWith(['/tmp/photo.jpg', '/tmp/menu.pdf'], undefined, {
      opening: KEY,
      files: [],
      preview: id
    });
    const reviewed = { opening: KEY, files: [{ path: '/tmp/big.png', fingerprint: 'f', webCopy: true }] };
    await api.project.importAssets(['/tmp/big.png'], 'image', reviewed);
    expect(project.importAssets).toHaveBeenLastCalledWith(['/tmp/big.png'], 'image', { ...reviewed, preview: id });
    await api.project.importAssets(undefined, 'image');
    expect(project.importAssets).toHaveBeenCalledTimes(3);
    await refusedAs(api.project.importAssets(['/tmp/brand.woff2']));
    await refusedAs(api.project.importAssets(['/tmp/photo.jpg', '/tmp/Brand.OTF']));
    await refusedAs(api.project.importAssets(undefined, 'font'));
    // A chooser of any kind could pick a font.
    await refusedAs(api.project.importAssets());
    await viewAs.setViewAs('copy-editor');
    await refusedAs(api.project.importAssets(['/tmp/photo.jpg']));
    expect(project.importAssets).toHaveBeenCalledTimes(3);
    // The author's own imports are theirs.
    await viewAs.setViewAs(null);
    await api.project.importAssets(['/tmp/photo.jpg']);
    expect(project.importAssets).toHaveBeenLastCalledWith(['/tmp/photo.jpg']);
  });

  it('waits for what the author’s own editor has under way that a preview would hold back, in that opening only', async () => {
    const pending = <T = undefined>() => {
      let settle!: (v: T) => void;
      return { promise: new Promise<T>((r) => (settle = r)), settle: (v?: T) => settle(v as T) };
    };
    /** Whether a preview begins now, said when it doesn't; the author's editor again after one that does. */
    const begins = async () => {
      const began = await viewAs.setViewAs('content');
      if (began) await viewAs.setViewAs(null);
      else expect((getState().toasts as { text: string }[]).at(-1)?.text).toMatch(/under way/);
      return began;
    };
    // An AI request on its way, called at once rather than after a turn, so it goes in the order it was asked.
    const sent = pending();
    ai.send.mockReturnValueOnce(sent.promise);
    const sending = api.ai.send({});
    expect(ai.send).toHaveBeenCalledTimes(1);
    expect(await begins()).toBe(false);
    sent.settle();
    await sending;
    // A conversation's design on its way to the site holds it back, and so does a restore.
    const opened = pending<unknown>();
    ai.openConversation.mockReturnValueOnce(opened.promise);
    const opening = api.ai.openConversation('c1');
    expect(await begins()).toBe(false);
    opened.settle({ id: 'c1' });
    await opening;
    const restored = pending<unknown>();
    project.restoreVersion.mockReturnValueOnce(restored.promise);
    const restoring = api.project.restoreVersion('v1');
    expect(await begins()).toBe(false);
    restored.settle(ok());
    await restoring;
    expect(await begins()).toBe(true);
    // One that fails lets go of it too; a read under way never held it.
    ai.newConversation.mockRejectedValueOnce(new Error('no'));
    await expect(api.ai.newConversation()).rejects.toThrow('no');
    const read = pending<never[]>();
    ai.providers.mockReturnValueOnce(read.promise);
    const reading = api.ai.providers();
    const points = pending<unknown>();
    ai.forkPoints.mockReturnValueOnce(points.promise);
    const pointing = api.ai.forkPoints('c1', KEY);
    expect(await begins()).toBe(true);
    read.settle([]);
    points.settle({ latestMessageId: null, replies: {} });
    await Promise.all([reading, pointing]);
    // Another project's, left under way when it closed, never holds this one's back.
    const other = pending();
    ai.send.mockReturnValueOnce(other.promise);
    setState({ snapshot: snapshot(undefined, { workspaceKey: '/Users/ana/Sites/other#1' }) });
    void api.ai.send({});
    setState({ snapshot: snapshot() });
    expect(await begins()).toBe(true);
    other.settle();
  });

  it('waits for a publish under way in its opening', () => {
    const s = getState();
    const publishing = (opening: string) => ({ id: 'p1', opening, busy: true });
    expect(viewAs.viewAsUnavailable({ ...s, hostingRun: publishing(KEY) })).toMatch(/under way/);
    expect(viewAs.viewAsUnavailable({ ...s, destinationRun: publishing(KEY) })).toMatch(/under way/);
    expect(viewAs.viewAsUnavailable({ ...s, hostingRun: publishing('/Users/ana/Sites/other#1') })).toBeNull();
    expect(viewAs.viewAsUnavailable({ ...s, destinationRun: publishing('/Users/ana/Sites/other#1') })).toBeNull();
    expect(viewAs.viewAsUnavailable({ ...s, hostingRun: { ...publishing(KEY), busy: false } })).toBeNull();
    expect(viewAs.viewAsUnavailable({ ...s, destinationRun: { ...publishing(KEY), busy: false } })).toBeNull();
    // One finished never hides the other under way.
    expect(viewAs.viewAsUnavailable({ ...s, hostingRun: { ...publishing(KEY), busy: false }, destinationRun: publishing(KEY) })).toMatch(
      /under way/
    );
  });

  it('gives the author their own editor back when an AI edit they asked for starts under the preview', async () => {
    /** The preview on, then an AI edit starting under it: one that waited its turn in main, or found after a reload. */
    const startUnder = async () => {
      await viewAs.setViewAs('copy-editor');
      const author = authorSnapshot(getState().snapshot)!;
      setState({ snapshot: viewedSnapshot({ ...author, aiBusy: true } as ProjectSnapshot, getState().viewAs) });
      viewAs.settleViewAs(getState());
      viewAs.settleViewAs(getState());
    };
    await startUnder();
    // A role chosen meanwhile, the one shown or another, never keeps the preview up under the AI.
    expect(await viewAs.setViewAs('copy-editor')).toBe(false);
    expect(await viewAs.setViewAs('content')).toBe(false);
    await vi.waitFor(() => expect(viewAs.viewAsRole(getState())).toBeNull());
    expect((getState().toasts as { text: string }[]).at(-1)?.text).toMatch(/The AI started on your request/);
    expect(getState().snapshot?.aiBusy).toBe(true);
    // Nothing changes in the author's own editor.
    viewAs.settleViewAs(getState());
    expect(viewAs.viewAsRole(getState())).toBeNull();
    // Nor, while the AI makes changes under a preview, is any role chosen, before that exit starts or after another
    // way back has overtaken it: only the way back goes.
    setState({ snapshot: snapshot() });
    await viewAs.setViewAs('copy-editor');
    setState({ snapshot: viewedSnapshot({ ...authorSnapshot(getState().snapshot)!, aiBusy: true } as ProjectSnapshot, getState().viewAs) });
    const back = viewAs.setViewAs(null);
    expect(await viewAs.setViewAs('copy-editor')).toBe(false);
    expect(await back).toBe(true);
    expect(viewAs.viewAsRole(getState())).toBeNull();
  });

  it('waits for AI requests queued to go next, unless the author paused them', async () => {
    const queue = (paused?: string) => ({
      c1: { workspaceKey: KEY, conversationId: 'c1', items: [{ id: 'q1', text: 'Next' }], afterRunId: 'r1', ...(paused ? { paused } : {}) }
    });
    expect(viewAs.viewAsUnavailable({ ...getState(), chatQueue: queue() })).toMatch(/under way/);
    expect(viewAs.viewAsUnavailable({ ...getState(), chatQueue: queue('You stopped the request before it.') })).toBeNull();
    expect(viewAs.viewAsUnavailable({ ...getState(), chatQueue: queue('Waiting for you in another conversation.') })).toBeNull();
    // An empty one sends nothing, and another opening's never sends into this one.
    expect(viewAs.viewAsUnavailable({ ...getState(), chatQueue: { c1: { ...queue().c1, items: [] } } })).toBeNull();
    expect(
      viewAs.viewAsUnavailable({ ...getState(), chatQueue: { c1: { ...queue().c1, workspaceKey: '/Users/ana/Sites/other#1' } } })
    ).toBeNull();
    setState({ chatQueue: queue() });
    expect(await viewAs.setViewAs('copy-editor')).toBe(false);
    setState({ chatQueue: {} });
  });

  it('starts no publish of the site from a preview, however it is asked for', async () => {
    const { publishChanges } = (await load('../../src/renderer/src/lib/publish-changes')) as { publishChanges: () => void };
    // A site bound to a host it publishes to in one click.
    setState({
      snapshot: snapshot(undefined, {
        publishStatus: { kind: 'published', hostTarget: { bindingId: 'b1' } }
      } as unknown as Partial<ProjectSnapshot>)
    });
    for (const role of ['content', 'copy-editor'] as const) {
      await viewAs.setViewAs(role);
      setState({ toasts: [] });
      publishChanges();
      expect(getState().modal).toBeNull();
      expect((getState().toasts as { text: string }[]).at(-1)?.text).toMatch(/Go back to Author view/);
    }
  });

  it('ends with the opening: another project’s snapshot is the author’s own', async () => {
    await viewAs.setViewAs('copy-editor');
    setState({ snapshot: snapshot(undefined, { workspaceKey: '/Users/ana/Sites/other#1' }) });
    expect(viewAs.viewAsRole(getState())).toBeNull();
    await api.project.setEditingMode('/Users/ana/Sites/other#1', 'full');
    expect(project.setEditingMode).toHaveBeenCalled();
  });
});
