/**
 * View as (#5206): the author previews the editor as Content mode's client or a live session's copy editor sees it. The
 * project the editor is shown is the role's, the author's own snapshot is never changed, and every call to the project
 * is held to the role at the transport: edits go to be checked as the role's, Undo and Redo take only the preview's own
 * steps, and what would change the project's setup, publish it or ask the AI waits for the author's own editor.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryInfo, ProjectSnapshot } from '@shared/api';
import type { ApplyResult, EditBatch } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { COPY_ONLY_REASON } from '@shared/remote-snapshot';
import { authorSnapshot, viewedSnapshot, type ViewAs } from '../../src/renderer/src/lib/view-as-snapshot';

type Call = ReturnType<typeof vi.fn>;
const ok = (revision = 2): ApplyResult => ({ ok: true, revision }) as ApplyResult;
const project: Record<string, Call> = {
  apply: vi.fn(async () => ok()),
  undo: vi.fn(async () => ok()),
  redo: vi.fn(async () => ok()),
  undoEntry: vi.fn(async () => ok()),
  saveLocalState: vi.fn(async () => undefined),
  importAssets: vi.fn(async () => ({ imported: [] })),
  restoreVersion: vi.fn(async () => ok()),
  setManifest: vi.fn(async () => ok()),
  export: vi.fn(async () => undefined),
  readSource: vi.fn(async () => 'source'),
  flush: vi.fn(async () => true)
};
const ai = { send: vi.fn(async () => undefined), providers: vi.fn(async () => []) };
const live = { start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) };

// The editor's store reads the preload's API; loaded untyped, as other tests load it, so the node project's type check
// never takes in the renderer's own files.
vi.stubGlobal('window', { builder: { project, ai, live, on: () => () => undefined } });
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('HTMLElement', class {});
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  api: {
    project: Record<string, (...a: unknown[]) => Promise<unknown>>;
    ai: Record<string, (...a: unknown[]) => Promise<unknown>>;
    live: Record<string, (...a: unknown[]) => Promise<unknown>>;
  };
  getState: () => Record<string, unknown> & { snapshot: ProjectSnapshot | null; viewAs: ViewAs | null };
  setState: (s: Record<string, unknown>) => void;
};
const viewAs = (await load('../../src/renderer/src/lib/view-as')) as {
  setViewAs: (role: 'content' | 'copy-editor' | null) => Promise<boolean>;
  viewAsRole: (s: unknown) => string | null;
  viewAsUnavailable: (s: unknown) => string | null;
  ViewAsRefused: new (...a: unknown[]) => Error;
};
const { api, getState, setState } = store;

const KEY = '/Users/ana/Sites/handoff#1';
const entry = (id: string, applied: boolean) => ({ id, label: id, source: 'user', time: '', revision: 1, applied });
function history(entries: HistoryInfo['entries']): HistoryInfo {
  const cursor = entries.filter((e) => e.applied).length;
  return { canUndo: cursor > 0, canRedo: cursor < entries.length, entries };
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
    publishStatus: { kind: 'published' },
    ...over
  } as unknown as ProjectSnapshot;
}
const view = (role: ViewAs['role'], before: string[] = ['before']): ViewAs => ({ opening: KEY, role, before: new Set(before), seq: 7 });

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
    expect(raw.state.manifest.editingMode).not.toBe('content');
    expect(shown.state.pages).toBe(raw.state.pages);
    // The author's own snapshot is what it was made from, and the same preview of it is the same snapshot.
    expect(authorSnapshot(shown)).toBe(raw);
    expect(viewedSnapshot(shown, v)).toBe(shown);
    expect(viewedSnapshot(raw, v)).toBe(shown);
  });

  it('gives a copy editor its grant, read-only otherwise, with the host’s publishing out of sight', () => {
    const raw = snapshot();
    const shown = viewedSnapshot(raw, view('copy-editor'));
    expect(shown.readOnly).toMatchObject({ reason: COPY_ONLY_REASON, canUnlock: false, copyOnly: { paused: false } });
    expect(shown.readOnly?.copyOnly?.props).toEqual(expect.any(Object));
    expect(shown.recentExports).toEqual([]);
    expect(shown.publishStatus).toBeUndefined();
    expect(shown.history.entries).toEqual([]);
    // A project open read-only stays so for every role.
    const locked = snapshot(undefined, { readOnly: { reason: 'Opened read-only', canUnlock: true } });
    expect(viewedSnapshot(locked, view('copy-editor')).readOnly).toEqual(locked.readOnly);
  });

  it('undoes and redoes only the steps made since the preview began', () => {
    const raw = snapshot(undefined, { history: history([entry('before', true), entry('mine', true), entry('later', false)]) });
    const mine = viewedSnapshot(raw, view('content')).history;
    expect(mine).toMatchObject({ canUndo: true, canRedo: true });
    const author = viewedSnapshot(snapshot(), view('content')).history;
    expect(author.canUndo).toBe(false);
    expect(author.undoBlocked).toMatch(/before you started viewing as Content mode/);
  });
});

describe('a preview’s calls to the project', () => {
  beforeEach(async () => {
    for (const f of [...Object.values(project), ...Object.values(ai), ...Object.values(live)]) f.mockClear();
    setState({ screen: 'editor', viewAs: null, snapshot: snapshot(), modal: null });
    await viewAs.setViewAs(null);
  });

  it('leaves the author’s own editor’s calls as they are', async () => {
    const batch: EditBatch = { operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }] } as EditBatch;
    await api.project.apply(batch, { coalesceKey: 'color' });
    expect(project.apply).toHaveBeenCalledWith(batch, { coalesceKey: 'color' });
    await api.project.setManifest({});
    expect(project.setManifest).toHaveBeenCalled();
  });

  it('starts and ends without changing the project, and gives the author’s panels back', async () => {
    setState({ leftTab: 'layers' });
    expect(await viewAs.setViewAs('content')).toBe(true);
    expect(viewAs.viewAsRole(getState())).toBe('content');
    expect(getState().snapshot?.state.manifest.editingMode).toBe('content');
    setState({ leftTab: 'pages' });
    expect(await viewAs.setViewAs(null)).toBe(true);
    expect(viewAs.viewAsRole(getState())).toBeNull();
    expect(getState().snapshot?.state.manifest.editingMode).not.toBe('content');
    expect(getState().leftTab).toBe('layers');
    expect(project.apply).not.toHaveBeenCalled();
    expect(project.setManifest).not.toHaveBeenCalled();
  });

  it('is offered only for a project of the author’s own, open to edit', () => {
    expect(viewAs.viewAsUnavailable(getState())).toBeNull();
    expect(
      viewAs.viewAsUnavailable({ ...getState(), snapshot: snapshot(undefined, { readOnly: { reason: 'x', canUnlock: true } }) })
    ).toMatch(/read-only/);
    expect(
      viewAs.viewAsUnavailable({ ...getState(), snapshot: snapshot(undefined, { aiBusy: true } as Partial<ProjectSnapshot>) })
    ).toMatch(/AI/);
    expect(viewAs.viewAsUnavailable({ ...getState(), snapshot: snapshot(undefined, { workspaceKey: 'remote:join-1' }) })).toMatch(
      /your own/
    );
  });

  it('sends an edit to be checked as the role’s, its History steps apart from the author’s', async () => {
    await viewAs.setViewAs('content');
    const batch = { operations: [{ type: 'node.setContent' }] } as unknown as EditBatch;
    await api.project.apply(batch, { coalesceKey: 'text', steps: ['a'] });
    const opts = project.apply.mock.calls[0][1] as Record<string, unknown>;
    expect(opts.viewAs).toBe('content');
    expect(opts.coalesceKey).toMatch(/^view-as:\d+:text$/);
    expect(opts.steps).toEqual([expect.stringMatching(/^view-as:\d+:a$/)]);
  });

  it('refuses a copy editor’s edit outside its grant before it is sent', async () => {
    await viewAs.setViewAs('copy-editor');
    const r = (await api.project.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }] })) as ApplyResult;
    expect(r.ok).toBe(false);
    expect(project.apply).not.toHaveBeenCalled();
  });

  it('never undoes or redoes a step made before the preview began, however it is asked', async () => {
    await viewAs.setViewAs('content');
    const undone = (await api.project.undo()) as ApplyResult;
    expect(undone.ok).toBe(false);
    expect(undone.ok === false && undone.error.message).toMatch(/before you started viewing as Content mode/);
    // A toast's Undo, made before the preview, names its step: refused too.
    expect(((await api.project.undoEntry('before')) as ApplyResult).ok).toBe(false);
    expect(project.undo).not.toHaveBeenCalled();
    expect(project.undoEntry).not.toHaveBeenCalled();
  });

  it('undoes a step of its own, pinned to it', async () => {
    await viewAs.setViewAs('content');
    const s = getState();
    const author = authorSnapshot(s.snapshot)!;
    setState({
      snapshot: viewedSnapshot({ ...author, revision: 3, history: history([entry('before', true), entry('mine', true)]) }, s.viewAs)
    });
    await api.project.undo();
    expect(project.undo).toHaveBeenCalledWith(undefined, { workspaceKey: KEY, revision: 3, entryId: 'mine' });
  });

  it('keeps where the author left the editor, and holds what would change the project’s setup or publish it', async () => {
    await viewAs.setViewAs('content');
    await expect(api.project.saveLocalState({})).resolves.toBeUndefined();
    expect(project.saveLocalState).not.toHaveBeenCalled();
    await expect(api.project.setManifest({})).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    await expect(api.project.restoreVersion('v1')).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    await expect(api.project.export('/tmp/out')).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    await expect(api.ai.send({})).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    await expect(api.live.start({})).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    expect(project.setManifest).not.toHaveBeenCalled();
    expect(ai.send).not.toHaveBeenCalled();
    // Reading the project, and stopping a session, are the preview's as well.
    await expect(api.project.readSource('src/app.css')).resolves.toBe('source');
    await expect(api.live.stop()).resolves.toBeUndefined();
  });

  it('imports pictures and documents in Content mode’s preview, never fonts, and none in a copy editor’s', async () => {
    await viewAs.setViewAs('content');
    await api.project.importAssets(['/tmp/photo.jpg', '/tmp/menu.pdf']);
    expect(project.importAssets).toHaveBeenCalledTimes(1);
    await expect(api.project.importAssets(['/tmp/brand.woff2'])).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    await expect(api.project.importAssets(undefined, 'font')).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    await viewAs.setViewAs('copy-editor');
    await expect(api.project.importAssets(['/tmp/photo.jpg'])).rejects.toBeInstanceOf(viewAs.ViewAsRefused);
    expect(project.importAssets).toHaveBeenCalledTimes(1);
  });

  it('ends with the opening: another project’s snapshot is the author’s own', async () => {
    await viewAs.setViewAs('copy-editor');
    setState({ snapshot: snapshot(undefined, { workspaceKey: '/Users/ana/Sites/other#1' }) });
    expect(viewAs.viewAsRole(getState())).toBeNull();
    await api.project.setManifest({});
    expect(project.setManifest).toHaveBeenCalled();
  });
});
