import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
import { WEBFLOW_LIMITS, WEBFLOW_TOO_LARGE } from '@engine/webflow-paste';
import { ProjectSession } from '../../src/main/project/session';
import { AppClipboard, componentCopy } from '../../src/main/app-clipboard';
import { readWebflowClipboard } from '../../src/main/webflow-clipboard';
import { forwardsKey } from '../../src/main/history-keys';

// ⌘V on the canvas, or on the page in the preview frame, with a section copied in Webflow's Designer on the system
// clipboard (#5387): the editor's own key handling, clipboard and Insert modules, run against a real project session,
// the app's clipboard and the main process's reading of the system clipboard, behind a stand-in for the preload bridge.
// The system clipboard is a stand-in too, holding what Chromium puts there when Designer copies (its web custom data).
const FIXTURES = join(__dirname, 'fixtures/webflow');
const DESIGNER = readFileSync(join(FIXTURES, 'designer-section.json'), 'utf8');
const PICKLED = new Uint8Array(readFileSync(join(FIXTURES, 'designer-section.web-custom-data.bin')));
const CUSTOM = 'electron application/osclipboard;format="org.chromium.web-custom-data"';

/** The system clipboard: one entry, its kinds read as Electron's clipboard reads them. */
let system: Record<string, Uint8Array | string> = {};
const board = {
  read: async () => [
    { types: Object.keys(system), getType: async (type: string) => new Blob([system[type]] as ConstructorParameters<typeof Blob>[0]) }
  ]
};
/** Designer copies the fixture's section, as a browser puts it on the clipboard. */
const copyInWebflow = () => (system = { 'text/plain': 'Gardens that grow with you', [CUSTOM]: PICKLED });

let session: ProjectSession;
const opening = 'opening#webflow-canvas-paste';
const dir = '/sites/gardens';
let app: AppClipboard;
const clipboardReads = vi.fn(() => readWebflowClipboard(board));
const stampReads = vi.fn(() => readWebflowClipboard(board).then((c) => c.stamp));
/** The pictures a paste downloads (#5389): each one is refused unless a test says. */
const downloads = vi.fn();
let pending: Promise<unknown> = Promise.resolve();
const track = <T>(p: Promise<T>) => ((pending = p), p);
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) =>
      track(session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' }).then(refresh)),
    undo: () => track(session.undo().then(refresh)),
    copy: (pageId: string, nodeId: string | string[], rev: number, key?: string) =>
      app.copy(
        () =>
          key === opening ? session.copy(pageId, nodeId, rev) : Promise.resolve({ ok: false, message: 'That project is no longer open.' }),
        (r) => (r.ok ? { kind: 'element', dir, projectId: session.state.manifest.projectId } : null)
      ),
    copyComponent: (definitionId: string, key: string) =>
      app.copy(
        () => (key === opening ? componentCopy(session.state, dir, definitionId) : { ok: false as const, message: 'Closed.' }),
        (r) => (r.ok ? r.copy : null)
      ),
    saveLocalState: async () => {},
    downloadImages: downloads,
    releasePastedImages: async () => {}
  },
  // As main answers them (main/index.ts app:heldCopy, edit:webflowClipboard and edit:webflowStamp).
  app: { heldCopy: () => app.getStamped() },
  edit: { webflowClipboard: clipboardReads, webflowStamp: stampReads },
  ai: { stop: async () => {} },
  platform: 'darwin',
  on: () => () => {}
};
vi.stubGlobal('window', { builder: bridge, addEventListener: () => {}, removeEventListener: () => {} });

interface EditorState {
  toasts: Array<{ text: string; kind: string }>;
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  slotTarget: unknown;
  pageId: string | null;
  mode: 'edit' | 'preview';
  definitionMode: unknown;
  templateMode: unknown;
  modal: unknown;
  runStatus: string | null;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let store: { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };
let clipboard: {
  copySelection: () => boolean;
  copyComponent: (definitionId: string) => boolean;
  pasteFromMenu: () => void;
  restoreHeldCopy: () => void;
};
let editor: { handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean };
let history: {
  forwardedKeyRuns: (c: Record<string, unknown>, key: string, mod: boolean) => boolean;
};
let insert: { webflowPlace: () => { at: unknown } };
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
      dir
    } as unknown as ProjectSnapshot
  });
  return r;
}

/** The editor's modules, loaded afresh: an editor window loaded again (restoreHeldCopy) starts from them. */
async function loadEditor() {
  const packs = listThemes();
  vi.resetModules();
  (await load('../../src/catalogue/index')).registerPacks(packs);
  store = await load('../../src/renderer/src/store');
  clipboard = await load('../../src/renderer/src/lib/clipboard');
  editor = await load('../../src/renderer/src/Editor');
  history = await load('../../src/renderer/src/lib/history');
  insert = await load('../../src/renderer/src/lib/webflow-paste');
}

const dirs: string[] = [];
beforeEach(async () => {
  const d = mkdtempSync(join(tmpdir(), 'so-webflow-canvas-paste-'));
  dirs.push(d);
  session = await ProjectSession.create(d, createStarterState('business', 'Gardens', false));
  system = { 'text/plain': 'Nothing of Webflow’s' };
  app = new AppClipboard(() => readWebflowClipboard(board).then((c) => c.stamp));
  clipboardReads.mockClear();
  stampReads.mockClear();
  downloads.mockReset();
  downloads.mockImplementation(async (_batch: string, urls: string[]) => urls.map((url) => ({ url, problem: 'Not found' })));
  await loadEditor();
  setState({
    toasts: [],
    selection: null,
    layerSet: null,
    slotTarget: null,
    pageId: session.state.site.homePageId,
    definitionMode: null,
    templateMode: null,
    modal: null,
    runStatus: null,
    mode: 'edit'
  });
  refresh(null);
});
afterEach(async () => {
  await pending;
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const homeId = () => session.state.site.homePageId;
const home: () => OwnerRef = () => ({ kind: 'page', id: homeId() });
const ref = (nodeId: string): ElementRef => ({ owner: home(), instancePath: [], nodeId });
const roots = () => session.state.pages[homeId()].rootIds;
const entries = () => session.historyInfo().entries.filter((e) => e.applied);
const lastToast = () => getState().toasts.at(-1);
/** Every text on Home, in no particular order. */
const texts = () =>
  Object.values(session.state.pages[homeId()].nodes).flatMap((n) => (n.kind === 'text' && typeof n.text === 'string' ? [n.text] : []));
/** The words the Designer fixture's heading holds, once its section has been pasted. */
const pastedWebflow = () => texts().some((t) => t.includes('Gardens that grow with you'));
/** ⌘V, as the editor's key handler hands it on from the canvas and from the preview frame. */
const pressPaste = () => editor.handleShortcut('v', true, false);

/** Select the first section on Home and Copy it in the editor, then wait for the app to hold it. */
async function copySection(): Promise<string> {
  const first = roots()[0];
  setState({ selection: ref(first) });
  expect(clipboard.copySelection()).toBe(true);
  await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Copied /));
  return first;
}

/** The section pasted from Webflow: added after the selection as one step, with its own entry and its Undo. */
async function expectWebflowPasted(before: number) {
  await vi.waitFor(() => expect(pastedWebflow()).toBe(true));
  await pending;
  expect(entries()).toHaveLength(before + 1);
  expect(entries().at(-1)?.label).toMatch(/^Insert Webflow section/);
  await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Added Webflow section/));
}

describe('⌘V with a section copied in Webflow’s Designer (#5387)', () => {
  it('adds it from the canvas where Insert puts a section now, as one change with an Undo', async () => {
    copyInWebflow();
    const first = roots()[0];
    setState({ selection: ref(first) });
    const planned = insert.webflowPlace().at;
    const was = [...roots()];
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await expectWebflowPasted(before);
    // In a new section of its own just after the selected one, as Insert's Paste from Webflow puts it.
    expect(planned).toMatchObject({ owner: home(), parentId: null, index: 1 });
    expect(roots()).toEqual([first, expect.any(String), ...was.slice(1)]);
    expect(was).not.toContain(roots()[1]);
    // Read as Insert's Paste from Webflow reads it: its image asked for (#5389), its classes' styles mapped.
    expect(downloads).toHaveBeenCalledWith(expect.any(String), [expect.stringContaining('_garden.jpg')]);
    expect(Object.values(session.state.pages[homeId()].nodes).map((n) => n.styles?.base?.paddingBlockStart)).toContain('96px');
    const count = was.length;
    await bridge.project.undo();
    expect(roots()).toHaveLength(count);
    expect(pastedWebflow()).toBe(false);
  });

  it('adds it from the page in the preview frame, whose ⌘V main hands to the editor', async () => {
    copyInWebflow();
    // The real key press main sees while the frame has focus, passed on to the editor, which runs it from the page.
    expect(forwardsKey({ key: 'v', code: 'KeyV', meta: true, ctrl: false, shift: false, alt: false }, '', true)).toBe(true);
    const page = { editor: true, mode: 'edit', inlineEdit: false, frameText: false, overlay: false, focus: 'canvas' };
    expect(history.forwardedKeyRuns(page, 'v', true)).toBe(true);
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await expectWebflowPasted(before);
  });

  it('leaves ⌘V in text being edited on the page to the browser’s own paste', async () => {
    copyInWebflow();
    // Inline text being edited keeps its keys (the frame's bridge hands on none), and main's press never runs there.
    const editing = { editor: true, mode: 'edit', inlineEdit: true, frameText: false, overlay: false, focus: 'canvas' };
    expect(history.forwardedKeyRuns(editing, 'v', true)).toBe(false);
    // Nor in a field the site's own page has, or in Preview.
    expect(history.forwardedKeyRuns({ ...editing, inlineEdit: false, frameText: true }, 'v', true)).toBe(false);
    expect(history.forwardedKeyRuns({ ...editing, inlineEdit: false, mode: 'preview' }, 'v', true)).toBe(false);
  });

  it('pastes a Copy made here after the Webflow copy, not the older Webflow copy still on the clipboard', async () => {
    copyInWebflow();
    const first = await copySection();
    const count = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(pastedWebflow()).toBe(false);
    expect(entries().at(-1)?.label).toMatch(/^Paste /);
    expect(session.state.pages[homeId()].nodes[roots()[1]]).toMatchObject({ kind: session.state.pages[homeId()].nodes[first].kind });
  });

  it.each([
    ['couldn’t be read', () => stampReads.mockImplementationOnce(() => Promise.reject(new Error('The clipboard is busy.')))],
    [
      'didn’t answer in time',
      () => stampReads.mockImplementationOnce(async () => (await readWebflowClipboard({ read: () => new Promise(() => {}) }, 5)).stamp)
    ]
  ])('pastes a Copy made here while the clipboard %s, not the Webflow copy already there', async (_, unread) => {
    copyInWebflow();
    unread();
    await copySection();
    const count = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(pastedWebflow()).toBe(false);
    expect(entries().at(-1)?.label).toMatch(/^Paste /);
  });

  it('pastes a Webflow copy made after the latest Copy here, in its place', async () => {
    // Another section copied in Webflow before the Copy here: the one copied since is newer.
    system = { 'text/plain': DESIGNER.replace('Gardens that grow with you', 'Gardens copied earlier') };
    await copySection();
    copyInWebflow();
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await expectWebflowPasted(before);
    expect(entries().at(-1)?.label).not.toMatch(/^Paste /);
  });

  it('tells a component copied before the editor loaded again from a Webflow copy made since', async () => {
    const placed = session.state.pages[homeId()].nodes[roots()[0]];
    expect(placed.kind).toBe('instance');
    copyInWebflow();
    expect(clipboard.copyComponent((placed as { definitionId: string }).definitionId)).toBe(true);
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Copied /));
    // Pasted at once, the component is the newer copy.
    const placedBefore = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(placedBefore + 1));
    await pending;
    expect(pastedWebflow()).toBe(false);
    // The editor loads again: the app still holds the component, copied after the Webflow copy.
    await loadEditor();
    setState({ toasts: [], selection: null, pageId: homeId(), mode: 'edit', modal: null, runStatus: null });
    refresh(null);
    clipboard.restoreHeldCopy();
    await new Promise((r) => setTimeout(r, 10));
    const count = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(pastedWebflow()).toBe(false);
    // The paste selects what it added; ⌘V is pressed again from there.
    await vi.waitFor(() => expect(getState().selection?.nodeId).toBe(roots()[count]));
    // Copied in Webflow again since (shared as text this time): that copy is the newer one.
    system = { 'text/plain': DESIGNER.replace('Gardens that grow with you', 'Gardens that grow with you, again') };
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(texts()).toContain('Gardens that grow with you, again'));
    await pending;
    expect(entries()).toHaveLength(before + 1);
  });

  it.each([
    ['with no Copy here', false],
    ['with an older Copy here', true]
  ])('adds nothing once the author has moved on while the clipboard was being read, %s', async (_, held) => {
    if (held) await copySection();
    copyInWebflow();
    let answer: (() => void) | undefined;
    clipboardReads.mockImplementationOnce(
      () => new Promise((done) => (answer = () => done(readWebflowClipboard(board)))) as ReturnType<typeof readWebflowClipboard>
    );
    setState({ selection: ref(roots()[0]) });
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    // Another section is picked before the clipboard has answered.
    setState({ selection: ref(roots()[1]) });
    answer!();
    await new Promise((r) => setTimeout(r, 50));
    await pending;
    expect(entries()).toHaveLength(before);
    expect(pastedWebflow()).toBe(false);
  });

  it('pastes the Copy made here when the clipboard holds nothing of Webflow’s, or can’t be read', async () => {
    await copySection();
    const count = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(entries().at(-1)?.label).toMatch(/^Paste /);
    copyInWebflow();
    clipboardReads.mockImplementationOnce(() => Promise.reject(new Error('The window closed.')));
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 2));
    await pending;
    expect(pastedWebflow()).toBe(false);
  });

  it('downloads a section’s pictures once, saying so, when ⌘V is pressed again while they download', async () => {
    system = {
      'text/plain': JSON.stringify({
        type: '@webflow/XscpData',
        payload: {
          nodes: [
            { _id: 'b', type: 'Block', tag: 'div', children: ['h', 'i'] },
            { _id: 'h', type: 'Heading', tag: 'h2', children: ['t'] },
            { _id: 't', text: true, v: 'Gardens that grow with you' },
            { _id: 'i', type: 'Image', tag: 'img', children: [], data: { attr: { src: 'https://x.test/garden.jpg' } } }
          ],
          styles: []
        }
      })
    };
    let arrive: (() => void) | undefined;
    downloads.mockImplementation(
      (_batch: string, urls: string[]) => new Promise((done) => (arrive = () => done(urls.map((url) => ({ url, problem: 'Not found' })))))
    );
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(arrive).toBeTypeOf('function'));
    expect(lastToast()?.text).toBe('Downloading 1 image');
    expect(pressPaste()).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(downloads).toHaveBeenCalledTimes(1);
    expect(entries()).toHaveLength(before);
    arrive!();
    await vi.waitFor(() => expect(pastedWebflow()).toBe(true));
    await pending;
    expect(entries()).toHaveLength(before + 1);
  });

  it('says what holds it while the project is read-only or the AI is making changes, and adds nothing', async () => {
    copyInWebflow();
    const before = entries().length;
    const snap = getState().snapshot!;
    setState({ snapshot: { ...snap, aiBusy: true } });
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() =>
      expect(lastToast()).toEqual(expect.objectContaining({ text: 'The AI is making changes. You can paste it once it finishes.' }))
    );
    setState({ snapshot: { ...snap, readOnly: { reason: 'This version is open to look at. Restore it to edit it.' } } as ProjectSnapshot });
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(lastToast()?.text).toBe('This version is open to look at. Restore it to edit it.'));
    expect(entries()).toHaveLength(before);
    expect(pastedWebflow()).toBe(false);
  });

  it('says a Webflow copy too large to paste is too large', async () => {
    system = {
      'text/plain': `{"type":"@webflow/XscpData","payload":{"nodes":[],"pad":"${'x'.repeat(WEBFLOW_LIMITS.chars)}"}}`
    };
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(lastToast()).toEqual(expect.objectContaining({ text: WEBFLOW_TOO_LARGE, kind: 'error' })));
    expect(entries()).toHaveLength(before);
    // A Copy made here since is the newer copy, and is pasted.
    await copySection();
    const count = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(lastToast()?.text).not.toBe(WEBFLOW_TOO_LARGE);
  });

  it('leaves ⌘V to the Copy made here in Content mode, where sections are protected, never reading the clipboard', async () => {
    await copySection();
    copyInWebflow();
    const snap = getState().snapshot!;
    setState({
      snapshot: { ...snap, state: { ...snap.state, manifest: { ...snap.state.manifest, editingMode: 'content' } } } as ProjectSnapshot
    });
    clipboardReads.mockClear();
    pressPaste();
    await new Promise((r) => setTimeout(r, 20));
    await pending;
    expect(clipboardReads).not.toHaveBeenCalled();
    expect(pastedWebflow()).toBe(false);
  });

  it('leaves the menus’ Paste to the Copy made here, which they name', async () => {
    await copySection();
    copyInWebflow();
    const count = roots().length;
    clipboard.pasteFromMenu();
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(pastedWebflow()).toBe(false);
    expect(clipboardReads).not.toHaveBeenCalled();
  });
});

describe('⌘V with an HTML snippet copied as text (#5512)', () => {
  const SNIPPET = `<section>
  <h2>Snippet heading</h2>
  <p onclick="steal()">Pasted words <script>alert(1)</script></p>
  <iframe src="https://evil.example/"></iframe>
</section>`;
  const pastedHtml = () => texts().some((t) => t.includes('Snippet heading'));

  it('adds its elements where Insert puts a section now, as one change with an Undo, saying what it removed', async () => {
    system = { 'text/plain': SNIPPET };
    const first = roots()[0];
    setState({ selection: ref(first) });
    const was = [...roots()];
    const before = entries().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(pastedHtml()).toBe(true));
    await pending;
    expect(entries()).toHaveLength(before + 1);
    expect(entries().at(-1)?.label).toMatch(/^Insert HTML snippet/);
    await vi.waitFor(() => expect(lastToast()?.text).toMatch(/^Added HTML snippet/));
    expect(
      getState()
        .toasts.map((t) => t.text)
        .join(' ')
    ).toContain('Removed 1 script, 1 event handler and 1 frame.');
    expect(roots()).toEqual([first, expect.any(String), ...was.slice(1)]);
    expect(texts()).toContain('Pasted words');
    expect(JSON.stringify(session.state.pages[homeId()])).not.toMatch(/steal|alert|evil\.example/);
    // No picture is fetched for it.
    expect(downloads).not.toHaveBeenCalled();
    await bridge.project.undo();
    expect(roots()).toEqual(was);
    expect(pastedHtml()).toBe(false);
  });

  it('pastes a Copy made here after the snippet was copied, not the older snippet still on the clipboard', async () => {
    system = { 'text/plain': SNIPPET };
    await copySection();
    const count = roots().length;
    expect(pressPaste()).toBe(true);
    await vi.waitFor(() => expect(roots()).toHaveLength(count + 1));
    await pending;
    expect(pastedHtml()).toBe(false);
    expect(entries().at(-1)?.label).toMatch(/^Paste /);
  });

  it('leaves ordinary copied text that only mentions a tag alone', async () => {
    system = { 'text/plain': 'Use <b> for bold and <p> for paragraphs' };
    const before = entries().length;
    pressPaste();
    await new Promise((r) => setTimeout(r, 20));
    await pending;
    expect(entries()).toHaveLength(before);
  });
});
