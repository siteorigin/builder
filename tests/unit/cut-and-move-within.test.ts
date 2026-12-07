import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, InstanceNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import { forwardsKey } from '../../src/main/history-keys';
import { forwardedKeyRuns } from '../../src/renderer/src/lib/history';

// Cut (⌘X and the menus) and Move within… for a single layer (#4170), run against a real project session behind a
// stand-in for the preload bridge, as copy-paste-menus.test.ts runs Copy and Paste.
let session: ProjectSession;
const opening = 'opening#cut-and-move-within';
let pending: Promise<unknown> = Promise.resolve();
const track = <T>(p: Promise<T>) => ((pending = p), p);
type Copy = (pageId: string, nodeId: string | string[], rev: number, key?: string) => Promise<unknown>;
const ownCopy: Copy = (pageId, nodeId, rev, key) =>
  key === opening ? session.copy(pageId, nodeId, rev) : Promise.resolve({ ok: false, message: 'That project is no longer open.' });
const bridge = {
  project: {
    apply: (
      batch: Parameters<ProjectSession['apply']>[0],
      opts: { label?: string; coalesceKey?: string } = {}
    ): Promise<Awaited<ReturnType<ProjectSession['apply']>>> =>
      track(session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' }).then(refresh)),
    undo: () => track(session.undo().then(refresh)),
    copy: ownCopy,
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });

interface EditorState {
  toasts: Array<{ text: string; kind: string }>;
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: { owner: OwnerRef; ids: string[]; anchor: string } | null;
  pageId: string | null;
  mode: 'edit' | 'preview';
  definitionMode: unknown;
}
interface Item {
  label?: string;
  shortcut?: string;
  onSelect?: () => void;
}
type Plan = { group: { ids: string[] }; several: boolean };
const load = (path: string) => import(/* @vite-ignore */ path);
let store: { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };
let clipboard: {
  copySelection: (plan?: unknown) => boolean;
  cutSelection: (plan?: unknown) => boolean;
  cutRefusal: (plan: unknown) => string | null;
  cutOffered: (s?: unknown) => boolean;
  pasteCopy: () => boolean;
  copiedHere: () => { label: string; count: number } | null;
};
let actions: { planLayers: () => Plan | null; selectPage: (id: string) => void };
let menus: { copyPasteItems: (a: { cut?: (() => void) | null; copy: (() => void) | null; paste: (() => void) | null }) => Item[] };
let clipKeys: { clipKeyIsEditors: (chord: 'copy' | 'cut' | 'paste', target: unknown, body: unknown, selection?: unknown) => boolean };
let within: {
  withinPlaces: (
    st: ProjectState,
    tree: NodeTree,
    g: unknown,
    what: string
  ) => { heading: string; label: string; places: Array<{ ops: EditOperation[]; label: string; said: string }> };
};
let editor: { handleShortcut: (key: string, mod: boolean, shift: boolean, askAi?: boolean, repeat?: boolean) => boolean };
const getState = () => store.getState();
const setState = (p: Partial<EditorState>) => store.setState(p);

function refresh<T>(r: T): T {
  setState({
    snapshot: {
      state: session.state,
      revision: session.revision,
      history: session.historyInfo(),
      workspaceKey: opening,
      aiBusy: false,
      dir: 'project'
    } as unknown as ProjectSnapshot
  });
  return r;
}

const dirs: string[] = [];
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-cut-move-within-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, createStarterState('business', 'Studio', false));
  bridge.project.copy = ownCopy;
  vi.resetModules();
  vi.stubGlobal('window', { builder: bridge, addEventListener: () => {}, removeEventListener: () => {}, getSelection: () => null });
  store = await load('../../src/renderer/src/store');
  actions = await load('../../src/renderer/src/lib/actions');
  clipboard = await load('../../src/renderer/src/lib/clipboard');
  menus = await load('../../src/renderer/src/panels/CopyPaste');
  clipKeys = await load('../../src/renderer/src/lib/clip-keys');
  within = await load('../../src/renderer/src/panels/move-within');
  editor = await load('../../src/renderer/src/Editor');
  setState({
    toasts: [],
    selection: null,
    layerSet: null,
    pageId: session.state.site.homePageId,
    definitionMode: null,
    mode: 'edit'
  });
  refresh(null);
});
afterEach(async () => {
  await pending.catch(() => undefined);
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const homeId = () => session.state.site.homePageId;
const home = (): OwnerRef => ({ kind: 'page', id: homeId() });
const roots = () => session.state.pages[homeId()].rootIds;
const ref = (owner: OwnerRef, nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
const componentIdOf = (pageId: string, nodeId: string) =>
  session.state.components[(session.state.pages[pageId].nodes[nodeId] as InstanceNode).definitionId].componentId;
const entries = () => session.historyInfo().entries.filter((e) => e.applied).length;
const lastToast = () => getState().toasts.at(-1);

describe('Cut', () => {
  it('lists Cut with this platform’s key before Copy, only when the menu gives it', () => {
    const list = menus.copyPasteItems({ cut: () => undefined, copy: () => undefined, paste: () => undefined });
    expect(list.map((i) => [i.label, i.shortcut])).toEqual([
      ['Cut', '⌘X'],
      ['Copy', '⌘C'],
      ['Paste', '⌘V']
    ]);
    expect(menus.copyPasteItems({ copy: () => undefined, paste: () => undefined }).map((i) => i.label)).toEqual(['Copy', 'Paste']);
    expect(menus.copyPasteItems({ cut: null, copy: () => undefined, paste: null }).map((i) => i.label)).toEqual(['Copy']);
  });

  it('copies a section and removes it in one change, which one Undo puts back where it was', async () => {
    const at = 2;
    const cut = roots()[at];
    const kind = componentIdOf(homeId(), cut);
    const before = roots().length;
    const n = entries();
    setState({ selection: ref(home(), cut) });
    expect(clipboard.cutSelection()).toBe(true);
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Cut .+\. Paste it on any page with ⌘V\.$/));
    expect(roots()).toHaveLength(before - 1);
    expect(roots()).not.toContain(cut);
    expect(entries()).toBe(n + 1);
    expect(
      session
        .historyInfo()
        .entries.filter((e) => e.applied)
        .at(-1)?.label
    ).toMatch(/^Cut /);
    expect(getState().selection).toBeNull();
    expect(clipboard.copiedHere()).toMatchObject({ count: 1 });
    // Never said as a copy: the notice is the Cut's.
    expect(getState().toasts.some((t) => /^Copied /.test(t.text))).toBe(false);

    await bridge.project.undo();
    expect(roots()).toHaveLength(before);
    expect(roots()[at]).toBe(cut);

    // Cut again, then pasted on another page: it lands there as a copy does.
    refresh(null);
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    await vi.waitFor(() => expect(roots()).not.toContain(cut));
    const other = session.state.site.pageOrder.find((id) => id !== homeId())!;
    actions.selectPage(other);
    const otherBefore = session.state.pages[other].rootIds.length;
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(session.state.pages[other].rootIds).toHaveLength(otherBefore + 1));
    expect(componentIdOf(other, session.state.pages[other].rootIds.at(-1)!)).toBe(kind);
  });

  it('cuts the layers selected together as one change', async () => {
    const [a, b] = [roots()[1], roots()[2]];
    const before = roots().length;
    const n = entries();
    setState({ selection: ref(home(), a), layerSet: { owner: home(), ids: [a, b], anchor: a } });
    expect(actions.planLayers()?.several).toBe(true);
    clipboard.cutSelection();
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/Paste them on any page with ⌘V\.$/));
    expect(roots()).toHaveLength(before - 2);
    expect(entries()).toBe(n + 1);
    expect(clipboard.copiedHere()).toMatchObject({ count: 2 });
    // Both go back in, together, as a copy of both does.
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(before));
  });

  it('pastes what was cut once it has gone when ⌘V follows at once, so the page holds it once', async () => {
    const cut = roots()[1];
    const kind = componentIdOf(homeId(), cut);
    const before = roots().length;
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    // Pressed before the copy has even been taken.
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Cut /));
    await vi.waitFor(() => expect(roots()).toHaveLength(before));
    await pending;
    expect(roots()).not.toContain(cut);
    expect(roots().filter((id) => componentIdOf(homeId(), id) === kind)).toHaveLength(1);
    // Placed as the page is once the section has gone: nothing is selected then, so at its end.
    expect(componentIdOf(homeId(), roots().at(-1)!)).toBe(kind);
  });

  it('pastes nothing when the author has gone to another page while the Cut was on its way', async () => {
    const cut = roots()[1];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    bridge.project.copy = async (...args) => (await held, ownCopy(...args));
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    expect(clipboard.pasteCopy()).toBe(true);
    const other = session.state.site.pageOrder.find((id) => id !== homeId())!;
    const otherBefore = session.state.pages[other].rootIds.length;
    actions.selectPage(other);
    release();
    await vi.waitFor(() => expect(roots()).not.toContain(cut));
    await new Promise((r) => setTimeout(r, 50));
    await pending;
    expect(session.state.pages[other].rootIds).toHaveLength(otherBefore);
  });

  it('pastes nothing when another layer was selected on the same page while the Cut was on its way', async () => {
    const [cut, other] = [roots()[1], roots()[3]];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    bridge.project.copy = async (...args) => (await held, ownCopy(...args));
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    expect(clipboard.pasteCopy()).toBe(true);
    const before = roots().length;
    setState({ selection: ref(home(), other) });
    release();
    await vi.waitFor(() => expect(roots()).not.toContain(cut));
    await new Promise((r) => setTimeout(r, 50));
    await pending;
    expect(roots()).toHaveLength(before - 1);
  });

  it('pastes nothing when the selection was let go by hand while the Cut was on its way', async () => {
    const [cut, other] = [roots()[1], roots()[3]];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    bridge.project.copy = async (...args) => (await held, ownCopy(...args));
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    setState({ selection: ref(home(), other) });
    expect(clipboard.pasteCopy()).toBe(true);
    const before = roots().length;
    // Escape: nothing selected, though the section the Paste was pressed beside is still there.
    setState({ selection: null });
    release();
    await vi.waitFor(() => expect(roots()).not.toContain(cut));
    await new Promise((r) => setTimeout(r, 50));
    await pending;
    expect(roots()).toHaveLength(before - 1);
  });

  it('pastes the layers selected together back when ⌘V follows their Cut at once', async () => {
    const [a, b] = [roots()[1], roots()[2]];
    const before = roots().length;
    setState({ selection: ref(home(), a), layerSet: { owner: home(), ids: [a, b], anchor: a } });
    clipboard.cutSelection();
    expect(clipboard.pasteCopy()).toBe(true);
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Cut /));
    await vi.waitFor(() => expect(roots()).toHaveLength(before));
    expect(roots()).not.toContain(a);
    expect(roots()).not.toContain(b);
  });

  it('cuts again when another Copy came between two Cuts of the same section still on their way', async () => {
    const [a, b] = [roots()[1], roots()[2]];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    bridge.project.copy = async (...args) => (await held, ownCopy(...args));
    setState({ selection: ref(home(), a) });
    clipboard.cutSelection();
    const aLabel = clipboard.copiedHere()!.label;
    setState({ selection: ref(home(), b) });
    clipboard.copySelection();
    expect(clipboard.copiedHere()!.label).not.toBe(aLabel);
    // A again: B is the latest copy now, so this is a Cut of its own, and A is what is held to paste.
    setState({ selection: ref(home(), a) });
    clipboard.cutSelection();
    expect(clipboard.copiedHere()!.label).toBe(aLabel);
    release();
    await vi.waitFor(() => expect(roots()).not.toContain(a));
    await new Promise((r) => setTimeout(r, 50));
    await pending;
    expect(roots()).toContain(b);
    expect(clipboard.copiedHere()).toMatchObject({ label: aLabel, count: 1 });
  });

  it('removes nothing when its copy is refused', async () => {
    const cut = roots()[1];
    const n = entries();
    // Refused with the project as the Cut planned it, so a removal sent after the refusal would land.
    bridge.project.copy = async () => ({ ok: false, message: 'Not copied.' });
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ kind: 'error', text: 'Not copied.' }));
    await new Promise((r) => setTimeout(r, 50));
    await pending;
    expect(roots()).toContain(cut);
    expect(entries()).toBe(n);
    expect(clipboard.copiedHere()).toBeNull();
  });

  it('leaves the layer where it is, copied, when the project changes between the copy and the removal', async () => {
    const cut = roots()[1];
    const n = entries();
    bridge.project.copy = async (pageId, nodeId, rev, key) => {
      const r = await ownCopy(pageId, nodeId, rev, key);
      // Another change lands (the AI, another window) once the copy is taken.
      await session.apply(
        { operations: [{ type: 'node.move', owner: home(), nodeId: roots()[0], parentId: null, index: 3 }] },
        { label: 'Move', source: 'user' }
      );
      return r;
    };
    setState({ selection: ref(home(), cut) });
    clipboard.cutSelection();
    await vi.waitFor(() =>
      expect(lastToast()?.text).toMatch(/^The page changed before .+ could be cut, so nothing was removed\. It is copied/)
    );
    expect(roots()).toContain(cut);
    expect(entries()).toBe(n + 1);
    expect(clipboard.copiedHere()).toMatchObject({ count: 1 });
  });

  it('is refused for a locked section, a part of a placed component and the shared header, and says why', async () => {
    const locked = roots()[1];
    await bridge.project.apply({ operations: [{ type: 'node.setLocked', owner: home(), nodeId: locked, locked: true }] } as never);
    setState({ selection: ref(home(), locked) });
    const lockedPlan = actions.planLayers();
    expect(clipboard.cutRefusal(lockedPlan)).toBeTruthy();
    expect(clipboard.cutSelection()).toBe(true);
    expect(lastToast()?.kind).toBe('error');
    await pending;
    expect(roots()).toContain(locked);

    // A part of the placed section is selected through its placement.
    const placed = roots().find((id) => id !== locked && session.state.pages[homeId()].nodes[id].kind === 'instance')!;
    setState({ selection: ref(home(), placed) });
    const part = { ...actions.planLayers()!, selection: { owner: home(), instancePath: [placed], nodeId: 'n_part' } };
    expect(clipboard.cutRefusal(part)).toMatch(/part of a placed component/);

    const header = session.state.site.shell.header.rootIds[0];
    expect(header).toBeTruthy();
    setState({ selection: ref({ kind: 'shell', id: 'header' }, header) });
    expect(clipboard.cutRefusal(actions.planLayers())).toMatch(/shared header and footer/);
  });

  it('is not the author’s while the project is read-only, only previewed or in Content mode', async () => {
    const cut = roots()[1];
    setState({ selection: ref(home(), cut) });
    expect(clipboard.cutOffered(getState())).toBe(true);
    setState({ snapshot: { ...getState().snapshot!, readOnly: true } as unknown as ProjectSnapshot });
    expect(clipboard.cutOffered(getState())).toBe(false);
    expect(clipboard.cutSelection()).toBe(false);
    refresh(null);
    setState({ mode: 'preview' });
    expect(clipboard.cutOffered(getState())).toBe(false);
    expect(clipboard.cutSelection()).toBe(false);
    setState({ mode: 'edit' });
    const st = session.state;
    setState({
      snapshot: {
        ...getState().snapshot!,
        state: { ...st, manifest: { ...st.manifest, editingMode: 'content' } }
      } as unknown as ProjectSnapshot
    });
    expect(clipboard.cutOffered(getState())).toBe(false);
    refresh(null);
    await pending;
    expect(roots()).toContain(cut);
    expect(clipboard.copiedHere()).toBeNull();
  });
});

describe('⌘X', () => {
  it('cuts from the editor’s key handler once, and not again while held', async () => {
    const cut = roots()[1];
    setState({ selection: ref(home(), cut) });
    expect(editor.handleShortcut('x', true, false, false, true)).toBe(true);
    // A repeat takes no copy at all.
    expect(clipboard.copiedHere()).toBeNull();
    expect(editor.handleShortcut('x', true, false)).toBe(true);
    await vi.waitFor(() => expect(roots()).not.toContain(cut));
  });

  it('is taken only where Delete is, so a field or another panel keeps its own Cut', () => {
    const body = {};
    const inside = (...selectors: string[]) => ({
      closest: (list: string) => (selectors.some((s) => list.split(', ').includes(s)) ? {} : null)
    });
    for (const control of [body, inside('.layers-tree'), inside('.canvas'), inside('.ov-chip')])
      expect(clipKeys.clipKeyIsEditors('cut', control, body)).toBe(true);
    for (const control of [inside('.pages-list'), inside('.insp-head'), inside('.assets'), inside('.toolbar'), null])
      expect(clipKeys.clipKeyIsEditors('cut', control, body)).toBe(false);
  });

  it('is never taken from the page frame, whose own fields and text keep it, as Delete is not', () => {
    const press = { key: 'x', code: 'KeyX', meta: true, ctrl: false, shift: false, alt: false };
    expect(forwardsKey(press, '', true)).toBe(false);
    expect(forwardsKey({ ...press, meta: false, ctrl: true }, '', false)).toBe(false);
    // Edit with AI given Shift+Cmd/Ctrl+X in Settings still comes from the page.
    expect(forwardsKey({ ...press, shift: true }, 'Mod+Shift+X', true)).toBe(true);
    const at = { editor: true, mode: 'edit' as const, inlineEdit: false, frameText: false, overlay: false, focus: 'canvas' as const };
    expect(forwardedKeyRuns(at, 'x', true)).toBe(false);
    expect(forwardedKeyRuns(at, 'x', true, true)).toBe(true);
    // ⌘C still is, from the page while nothing in it is being typed.
    expect(forwardedKeyRuns(at, 'c', true)).toBe(true);
  });
});

describe('Move within… for one layer', () => {
  const placesFor = (id: string) => {
    setState({ selection: ref(home(), id) });
    const plan = actions.planLayers()!;
    return within.withinPlaces(session.state, session.state.pages[homeId()] as unknown as NodeTree, plan.group, 'Last');
  };

  it('offers the top, every place between and the end, leaving out where it already is', () => {
    const list = roots();
    const last = list.at(-1)!;
    const { places, heading } = placesFor(last);
    expect(heading).toBe('Move Last within the page');
    // Before each other section, the first of them the top; the end is where it is already.
    expect(places).toHaveLength(list.length - 1);
    expect(places.every((p) => p.label.startsWith('Before '))).toBe(true);
    const middle = placesFor(list[2]).places;
    expect(middle.map((p) => p.label).at(-1)).toBe('To the end');
    // Before the section right after it is where it is already: every other place, and the end.
    expect(middle).toHaveLength(list.length - 1);
    expect(middle.some((p) => p.ops.length === 1 && (p.ops[0] as { index: number }).index === 2)).toBe(false);
  });

  it('takes the last section to the top in one change, which one Undo takes back', async () => {
    const list = [...roots()];
    const last = list.at(-1)!;
    const top = placesFor(last).places[0];
    expect(top.said).toMatch(/^before /);
    const n = entries();
    await bridge.project.apply({ operations: top.ops } as never);
    expect(roots()).toEqual([last, ...list.slice(0, -1)]);
    expect(entries()).toBe(n + 1);
    await bridge.project.undo();
    expect(roots()).toEqual(list);
  });

  it('says the end of the page for the last place', () => {
    const end = placesFor(roots()[0]).places.at(-1)!;
    expect(end).toMatchObject({ label: 'To the end', said: 'to the end of the page' });
  });
});
