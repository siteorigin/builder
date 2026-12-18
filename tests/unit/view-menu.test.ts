import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { BuilderApi, Conversation, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import {
  isEditorViewMenuSnapshot,
  sameEditorViewMenuSnapshot,
  type EditorViewMenuSnapshot,
  type ViewMenuAction
} from '../../src/shared/view-menu';

const makeConversation = (id: string, title = 'Run'): Conversation => ({ id, title, createdAt: '2026-01-01T00:00:00.000Z', messages: [] });
const openConversation = vi.fn<(id: string) => Promise<Conversation>>(async (id) => makeConversation(id));
vi.stubGlobal('window', {
  builder: {
    platform: 'darwin',
    project: { saveLocalState: async () => undefined },
    ai: { openConversation }
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});

const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => Record<string, any>;
  setState: (p: Record<string, any>) => void;
  useStore: { subscribe: (l: (s: Record<string, any>, prev: Record<string, any>) => void) => () => void };
};
const viewMenu = (await load('../../src/renderer/src/lib/view-menu')) as {
  cancelPendingAiFocus: () => void;
  editorViewMenuSnapshot: (s: Record<string, any>) => EditorViewMenuSnapshot | null;
  runViewMenuAction: (action: ViewMenuAction, target: string) => boolean;
  openAiPanel: (from: 'menu' | 'rail', byKey?: boolean) => void;
};
const { openMenus } = (await load('../../src/renderer/src/components/ui')) as { openMenus: { count: number } };
const { inlineEdit } = (await load('../../src/renderer/src/panels/canvas/inline-edit-state')) as { inlineEdit: { active: boolean } };
const transportMod = (await load('../../src/renderer/src/lib/transport')) as {
  DEVICE_CHANNELS: ReadonlySet<string>;
  createTransport: (local: () => BuilderApi) => { api: BuilderApi; use: (remote: Record<string, unknown> | null) => void };
};

describe('View menu snapshot validation (#2889)', () => {
  it('accepts valid snapshots and rejects missing, wrong-type, inherited or array payloads', () => {
    const valid = { target: '/site#1', sidebar: true, rightPanel: false, ai: false, mode: 'edit' } as const;
    expect(isEditorViewMenuSnapshot(valid)).toBe(true);
    expect(isEditorViewMenuSnapshot({ ...valid, mode: 'preview' })).toBe(true);
    expect(isEditorViewMenuSnapshot({ ...valid, mode: 'other' })).toBe(true);
    expect(isEditorViewMenuSnapshot(null)).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, target: '' })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, target: 42 })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, sidebar: 'yes' })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, rightPanel: 1 })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, ai: null })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, mode: 'seo' })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, findBlocked: true })).toBe(true);
    expect(isEditorViewMenuSnapshot({ ...valid, findBlocked: false })).toBe(true);
    expect(isEditorViewMenuSnapshot({ ...valid, findBlocked: 'yes' })).toBe(false);
    expect(isEditorViewMenuSnapshot({ ...valid, commandMenuBlocked: true })).toBe(true);
    expect(isEditorViewMenuSnapshot({ ...valid, commandMenuBlocked: 1 })).toBe(false);
    for (const key of ['target', 'sidebar', 'rightPanel', 'ai', 'mode'] as const) {
      const missing = { ...valid } as Record<string, unknown>;
      delete missing[key];
      expect(isEditorViewMenuSnapshot(missing), `missing ${key}`).toBe(false);
    }
    const arr = Object.assign([], valid);
    expect(isEditorViewMenuSnapshot(arr)).toBe(false);
    const inherited = Object.create(valid);
    expect(isEditorViewMenuSnapshot(inherited)).toBe(false);
  });

  it('compares snapshots field by field', () => {
    const a = { target: '/site#1', sidebar: true, rightPanel: true, ai: false, mode: 'edit' as const };
    expect(sameEditorViewMenuSnapshot(null, null)).toBe(true);
    expect(sameEditorViewMenuSnapshot(a, null)).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a })).toBe(true);
    expect(sameEditorViewMenuSnapshot(a, { ...a, target: '/site#2' })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, sidebar: false })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, rightPanel: false })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, ai: true })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, mode: 'preview' })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, findBlocked: true })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, findBlocked: false })).toBe(true);
    expect(sameEditorViewMenuSnapshot(a, { ...a, commandMenuBlocked: true })).toBe(false);
    expect(sameEditorViewMenuSnapshot(a, { ...a, commandMenuBlocked: false })).toBe(true);
  });
});

describe('View menu transport routing (#2889)', () => {
  it('keeps menu:view-command on DEVICE_CHANNELS so guest sessions still receive View clicks, and forwards menuViewState', () => {
    expect(transportMod.DEVICE_CHANNELS.has('menu:view-command')).toBe(true);
    const listeners = new Map<string, Set<(p: unknown) => void>>();
    const menuViewState = vi.fn();
    const local = {
      platform: 'darwin',
      on: (channel: string, cb: (p: unknown) => void) => {
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set);
        set.add(cb);
        return () => set.delete(cb);
      },
      menuViewState
    } as unknown as BuilderApi;
    const t = transportMod.createTransport(() => local);
    const received: unknown[] = [];
    const off = t.api.on('menu:view-command', (cmd) => received.push(cmd));
    t.use({});
    for (const cb of listeners.get('menu:view-command') ?? []) cb({ action: 'sidebar', target: 'remote:j1' });
    expect(received).toEqual([{ action: 'sidebar', target: 'remote:j1' }]);
    const snap: EditorViewMenuSnapshot = { target: 'remote:j1', sidebar: true, rightPanel: true, ai: false, mode: 'edit' };
    t.api.menuViewState(snap);
    expect(menuViewState).toHaveBeenCalledWith(snap);
    off();
  });
});

describe('View menu state derivation and dispatch (#2889)', () => {
  let state: ProjectState;
  /** View > AI Assistant chosen with the AI column hidden, so it opens (#2895: checked, it hides the column). */
  const openAi = (at = 'w1') => {
    store.setState({ aiOpen: false });
    return viewMenu.runViewMenuAction('ai', at);
  };
  let realNodeId: string;
  const target = 'w1';

  const stubDocument = ({ hasComposer = true, initialActive = null as unknown } = {}) => {
    const body = { id: 'body' };
    const composer = hasComposer ? { focus: vi.fn() } : null;
    const chatTab = { focus: vi.fn() };
    const doc = {
      body,
      activeElement: initialActive ?? body,
      querySelector: (sel: string) =>
        sel === '#editor-ai .composer textarea' ? composer : sel === '#editor-ai .ai-column-title' ? chatTab : null,
      getElementById: () => null
    };
    vi.stubGlobal('document', doc);
    return { doc, body, composer, chatTab };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    viewMenu.cancelPendingAiFocus();
    openConversation.mockReset();
    openConversation.mockImplementation(async (id) => makeConversation(id));
    state = structuredClone(createStarterState('business', 'Studio', false)) as ProjectState;
    realNodeId = state.pages[state.site.homePageId].rootIds[0];
    store.setState({
      screen: 'editor',
      leaving: false,
      snapshot: { state, revision: 1, workspaceKey: target, conflicts: [] } as unknown as ProjectSnapshot,
      pageId: state.site.homePageId,
      leftTab: 'pages',
      rightTab: 'inspect',
      dockOpen: true,
      aiOpen: false,
      mode: 'edit',
      selection: { owner: { kind: 'page', id: state.site.homePageId }, instancePath: [], nodeId: realNodeId },
      chatMode: 'ask',
      chatContextEnabled: { page: false, scope: 'page' },
      conversation: makeConversation('conv_other', 'Other'),
      runStatus: null,
      runMode: null,
      runConversationId: null,
      remote: { phase: 'idle' },
      remoteAi: null,
      toasts: [],
      modal: null,
      previewReturn: null,
      definitionMode: null,
      templateMode: null,
      seoSubject: null,
      post: null,
      postView: 'write'
    });
  });

  afterEach(() => {
    viewMenu.cancelPendingAiFocus();
    vi.unstubAllGlobals();
    vi.stubGlobal('window', {
      builder: {
        platform: 'darwin',
        project: { saveLocalState: async () => undefined },
        ai: { openConversation }
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    });
    vi.useRealTimers();
  });

  it('derives the snapshot from the editor store across sidebar, dock, preview, SEO, Welcome and missing snapshot states', () => {
    expect(viewMenu.editorViewMenuSnapshot(store.getState())).toEqual({
      target,
      sidebar: true,
      rightPanel: true,
      ai: false,
      mode: 'edit'
    });
    store.setState({ leftTab: null, mode: 'preview', aiOpen: false, dockOpen: false });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())).toEqual({
      target,
      sidebar: false,
      rightPanel: false,
      ai: false,
      mode: 'preview'
    });
    // The AI column shows beside the right panel, or in its place (#2895).
    store.setState({ dockOpen: true, aiOpen: true, leftTab: 'seo', mode: 'preview' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())).toEqual({
      target,
      sidebar: true,
      rightPanel: store.getState().dockOpen,
      ai: true,
      mode: 'other'
    });
    store.setState({ screen: 'welcome' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())).toBeNull();
    store.setState({ screen: 'editor', snapshot: null });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())).toBeNull();
  });

  it('toggles Sidebar and Right Panel just like the toolbar controls, preserving the right panel tab', () => {
    store.setState({ leftTab: 'layers', rightTab: 'styles' });
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(true);
    expect(store.getState().leftTab).toBeNull();
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(true);
    expect(store.getState().leftTab).toBe('pages');

    // Hiding and showing the sidebar inside a centre workspace keeps the workspace and brings its list back (#2886).
    store.setState({ leftTab: 'seo' });
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(true);
    expect(store.getState()).toMatchObject({ leftTab: null, workspace: 'seo' });
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(true);
    expect(store.getState()).toMatchObject({ leftTab: 'seo', workspace: 'seo' });

    // The right panel stepped aside for the SEO view (#2899): the toggle shows it there, then hides it again.
    expect(store.getState().dockOpen).toBe(false);
    expect(viewMenu.runViewMenuAction('right-panel', target)).toBe(true);
    expect(store.getState().dockOpen).toBe(true);
    expect(store.getState().rightTab).toBe('styles');
    expect(viewMenu.runViewMenuAction('right-panel', target)).toBe(true);
    expect(store.getState().dockOpen).toBe(false);
    expect(store.getState().rightTab).toBe('styles');
  });

  it('opens AI Assistant preserving selection/mode/scope, focuses composer or tab fallback, and opens waiting Edit question threads without stealing moved focus', async () => {
    const beforeSel = store.getState().selection;
    const { composer } = stubDocument({ hasComposer: true });
    store.setState({ dockOpen: false, rightTab: 'inspect' });
    expect(openAi()).toBe(true);
    expect(store.getState()).toMatchObject({
      aiOpen: true,
      rightTab: 'inspect',
      selection: beforeSel,
      chatMode: 'ask',
      chatContextEnabled: { page: false, scope: 'page' }
    });
    expect(openConversation).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(composer!.focus).toHaveBeenCalledTimes(1);

    // Without a composer (e.g. Connect an AI provider), focus falls back to the AI column's heading.
    const { chatTab } = stubDocument({ hasComposer: false });
    expect(openAi()).toBe(true);
    vi.advanceTimersByTime(50);
    expect(chatTab.focus).toHaveBeenCalledWith({ focusVisible: true });

    // A waiting Ask run does not switch conversations (editRunStatus ignores ask runs).
    store.setState({ runStatus: 'awaiting-input', runMode: 'ask', runConversationId: 'conv_ask' });
    expect(openAi()).toBe(true);
    expect(openConversation).not.toHaveBeenCalled();

    // A waiting Edit run opens its conversation and focuses the composer once loaded.
    let resolveConv!: (c: Conversation) => void;
    openConversation.mockImplementationOnce(() => new Promise<Conversation>((r) => (resolveConv = r)));
    const { composer: askComposer } = stubDocument({ hasComposer: true });
    store.setState({ dockOpen: false, rightTab: 'inspect', runStatus: 'awaiting-input', runMode: 'edit', runConversationId: 'conv_run' });
    expect(openAi()).toBe(true);
    // Edits on their way land first (#5403), over the next turns.
    await vi.advanceTimersByTimeAsync(1);
    expect(openConversation).toHaveBeenCalledWith('conv_run');
    expect(askComposer!.focus).not.toHaveBeenCalled();
    resolveConv(makeConversation('conv_run', 'Waiting'));
    await vi.runAllTimersAsync();
    expect(store.getState().conversation?.id).toBe('conv_run');
    expect(askComposer!.focus).toHaveBeenCalledTimes(1);

    // If the user moves focus to another field while openRunThread is pending, focus is not stolen back.
    openConversation.mockImplementationOnce(() => new Promise<Conversation>((r) => (resolveConv = r)));
    const { doc, composer: lateComposer } = stubDocument({ hasComposer: true });
    expect(openAi()).toBe(true);
    doc.activeElement = { id: 'other-field' };
    await vi.advanceTimersByTimeAsync(1);
    expect(openConversation).toHaveBeenCalledTimes(2);
    resolveConv(makeConversation('conv_run', 'Waiting'));
    await vi.runAllTimersAsync();
    expect(lateComposer!.focus).not.toHaveBeenCalled();

    // When opening AI closes the sidebar in a compact window and Editor moves focus to the left rail, AI still takes focus.
    const sidebarControl = { closest: (sel: string) => (sel === '.side-panel' ? {} : null) };
    const railButton = { closest: (sel: string) => (sel === '.rail:not(.rail-right)' ? {} : null) };
    const { doc: compactDoc, composer: compactComposer } = stubDocument({ hasComposer: true, initialActive: sidebarControl });
    store.setState({ leftTab: 'pages', dockOpen: false, rightTab: 'inspect', runStatus: null, runMode: null, runConversationId: null });
    const offCompact = store.useStore.subscribe((next, prev) => {
      if (prev.aiOpen === false && next.aiOpen === true && next.leftTab) {
        store.setState({ leftTab: null });
        compactDoc.activeElement = railButton;
      }
    });
    expect(openAi()).toBe(true);
    offCompact();
    vi.advanceTimersByTime(50);
    expect(compactComposer!.focus).toHaveBeenCalledTimes(1);

    // Cancelling on unmount suppresses pending focus too.
    const { composer: cancelledComposer } = stubDocument({ hasComposer: true });
    store.setState({ runStatus: null, runMode: null, runConversationId: null });
    expect(openAi()).toBe(true);
    viewMenu.cancelPendingAiFocus();
    vi.advanceTimersByTime(50);
    expect(cancelledComposer!.focus).not.toHaveBeenCalled();
  });

  // The rail moves focus in a microtask, before a space in the author's first words can press its button again.
  it.each([false, true])(
    'focuses the AI heading from the rail with focusVisible %s, the ring only for a key press (#6141)',
    async (byKey) => {
      const { chatTab } = stubDocument({ hasComposer: false });
      viewMenu.openAiPanel('rail', byKey);
      await Promise.resolve();
      expect(chatTab.focus.mock.calls).toEqual([[{ focusVisible: byKey }]]);
    }
  );

  it.each([false, true])('puts the caret in the message box from the rail whatever pressed the button (byKey %s, #6141)', async (byKey) => {
    const { composer, chatTab } = stubDocument({ hasComposer: true });
    viewMenu.openAiPanel('rail', byKey);
    await Promise.resolve();
    expect(composer!.focus.mock.calls).toEqual([[]]);
    expect(chatTab.focus).not.toHaveBeenCalled();
  });

  it('hides the AI column when AI Assistant is chosen while it shows, bringing nothing back in its place (#2895, #3008)', () => {
    store.setState({ aiOpen: true, dockOpen: true, rightTab: 'styles' });
    // The right side holds one panel: the AI is the one asked for.
    expect(store.getState()).toMatchObject({ aiOpen: true, dockOpen: false });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.ai).toBe(true);
    expect(viewMenu.runViewMenuAction('ai', target)).toBe(true);
    expect(store.getState()).toMatchObject({ aiOpen: false, dockOpen: false, rightTab: 'styles' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.ai).toBe(false);
    // The right panel's own command brings it back, and the AI chosen again takes its place.
    expect(viewMenu.runViewMenuAction('right-panel', target)).toBe(true);
    expect(store.getState()).toMatchObject({ aiOpen: false, dockOpen: true, rightTab: 'styles' });
    store.setState({ aiOpen: true });
    expect(store.getState()).toMatchObject({ aiOpen: true, dockOpen: false });
  });

  it('blocks AI Assistant for viewer and copy-editor guests with role-specific notices, and allows collaborators even with no turns left', () => {
    const remoteTarget = 'remote:join1';
    store.setState({
      snapshot: { state, revision: 1, workspaceKey: remoteTarget, readOnly: true, conflicts: [] } as unknown as ProjectSnapshot,
      dockOpen: false,
      rightTab: 'inspect',
      remote: { phase: 'admitted', joinId: 'join1', role: 'viewer', hostConnected: true, reconnecting: false, tooLarge: false }
    });
    expect(viewMenu.runViewMenuAction('ai', remoteTarget)).toBe(true);
    expect(store.getState()).toMatchObject({ dockOpen: false, aiOpen: false, rightTab: 'inspect' });
    expect(store.getState().toasts.map((t: { text: string }) => t.text)).toEqual([expect.stringMatching(/viewer/i)]);

    store.setState({
      toasts: [],
      remote: { phase: 'admitted', joinId: 'join1', role: 'copy-editor', hostConnected: true, reconnecting: false, tooLarge: false }
    });
    expect(viewMenu.runViewMenuAction('ai', remoteTarget)).toBe(true);
    expect(store.getState()).toMatchObject({ dockOpen: false, aiOpen: false, rightTab: 'inspect' });
    expect(store.getState().toasts.map((t: { text: string }) => t.text)).toEqual([expect.stringMatching(/copy editor/i)]);

    for (const access of [
      { allowed: true, turnsLeft: 0 },
      { allowed: false, turnsLeft: 0 }
    ]) {
      store.setState({
        dockOpen: false,
        rightTab: 'inspect',
        toasts: [],
        remote: { phase: 'admitted', joinId: 'join1', role: 'collaborator', hostConnected: true, reconnecting: false, tooLarge: false },
        remoteAi: { joinId: 'join1', access, turns: [], activeRunId: null }
      });
      expect(openAi(remoteTarget)).toBe(true);
      expect(store.getState()).toMatchObject({ aiOpen: true, toasts: [] });
    }
  });

  it('matches toolbar Mode parity: preserves selection across Edit/Preview, disables modes while SEO or the post writer covers the canvas, and keeps them on a post preview', () => {
    const initialSel = store.getState().selection;
    // Repeated active mode is a no-op.
    expect(viewMenu.runViewMenuAction('edit', target)).toBe(true);
    expect(store.getState()).toMatchObject({ mode: 'edit', selection: initialSel });

    // Edit -> Preview -> Edit clears and restores selection via setMode.
    expect(viewMenu.runViewMenuAction('preview', target)).toBe(true);
    expect(store.getState()).toMatchObject({ mode: 'preview', selection: null });
    expect(viewMenu.runViewMenuAction('preview', target)).toBe(true);
    expect(store.getState()).toMatchObject({ mode: 'preview', selection: null });
    expect(viewMenu.runViewMenuAction('edit', target)).toBe(true);
    expect(store.getState()).toMatchObject({ mode: 'edit', selection: initialSel });

    // While SEO covers the canvas, mode reports 'other' and Edit/Preview do not apply.
    store.setState({ leftTab: 'seo', mode: 'edit' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.mode).toBe('other');
    expect(viewMenu.runViewMenuAction('edit', target)).toBe(false);
    expect(viewMenu.runViewMenuAction('preview', target)).toBe(false);
    expect(store.getState()).toMatchObject({ leftTab: 'seo', mode: 'edit' });

    // While the post writer covers the canvas, mode reports 'other' and Edit/Preview do not apply; once previewed on the canvas, they apply again.
    const post = { collectionId: 'posts', entryId: 'en_one' };
    store.setState({ leftTab: 'posts', post, postView: 'write', mode: 'edit' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.mode).toBe('other');
    expect(viewMenu.runViewMenuAction('preview', target)).toBe(false);
    expect(store.getState().mode).toBe('edit');

    store.setState({ postView: 'preview', mode: 'preview' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.mode).toBe('preview');
    expect(viewMenu.runViewMenuAction('edit', target)).toBe(true);
    expect(store.getState().mode).toBe('edit');
  });

  it('zooms the canvas as the toolbar’s Zoom menu does, stepping from the scale it draws at, never while it is covered (#4198)', () => {
    store.setState({ zoom: 'fit', fitScale: 63 });
    expect(viewMenu.runViewMenuAction('zoom-in', target)).toBe(true);
    expect(store.getState().zoom).toBe(0.75);
    expect(viewMenu.runViewMenuAction('zoom-out', target)).toBe(true);
    expect(store.getState().zoom).toBe(0.5);
    // Past the last level a step does nothing.
    expect(viewMenu.runViewMenuAction('zoom-out', target)).toBe(true);
    expect(store.getState().zoom).toBe(0.5);
    expect(viewMenu.runViewMenuAction('zoom-100', target)).toBe(true);
    expect(store.getState().zoom).toBe(1);
    expect(viewMenu.runViewMenuAction('zoom-fit', target)).toBe(true);
    expect(store.getState().zoom).toBe('fit');
    store.setState({ viewport: 1280 });
    expect(viewMenu.runViewMenuAction('size-narrower', target)).toBe(true);
    expect(store.getState().viewport).toBe(834);
    expect(viewMenu.runViewMenuAction('size-wider', target)).toBe(true);
    expect(store.getState().viewport).toBe(1280);
    // The SEO view in the canvas's place: as Edit and Preview, nothing.
    store.setState({ leftTab: 'seo' });
    for (const action of ['zoom-in', 'zoom-out', 'zoom-fit', 'zoom-100', 'size-narrower', 'size-wider'] as const)
      expect(viewMenu.runViewMenuAction(action, target), action).toBe(false);
    expect(store.getState().zoom).toBe('fit');
    // Nor for another opening than the one shown.
    store.setState({ leftTab: 'pages' });
    expect(viewMenu.runViewMenuAction('zoom-in', 'other-opening')).toBe(false);
    expect(store.getState().zoom).toBe('fit');
  });

  it('opens Find and replace from Edit, from a covered canvas too, but never over another dialog (#4141)', () => {
    expect(viewMenu.runViewMenuAction('find-replace', target)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'find' });
    // The SEO view in the canvas's place, as the shortcut opens it from there.
    store.setState({ modal: null, leftTab: 'seo' });
    expect(viewMenu.runViewMenuAction('find-replace', target)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'find' });
    const open = { kind: 'settings' as const };
    store.setState({ modal: open });
    expect(viewMenu.runViewMenuAction('find-replace', target)).toBe(false);
    expect(store.getState().modal).toBe(open);
    store.setState({ modal: null });
    expect(viewMenu.runViewMenuAction('find-replace', 'other-opening')).toBe(false);
    expect(store.getState().modal).toBe(null);
    store.setState({ leaving: true });
    expect(viewMenu.runViewMenuAction('find-replace', target)).toBe(false);
    expect(store.getState().modal).toBe(null);
    store.setState({ leaving: false });
  });

  it('says Find and replace is blocked, and refuses it, where its shortcut would not open it (#4141)', () => {
    const blocked = () => viewMenu.editorViewMenuSnapshot(store.getState())!.findBlocked === true;
    const frame = (surface: '.frame-box' | '.cmp-preview-frame') =>
      stubDocument({ initialActive: { tagName: 'IFRAME', closest: (sel: string) => (sel === surface ? {} : null) } });
    const refused = (why: string) => {
      expect(blocked(), why).toBe(true);
      expect(viewMenu.runViewMenuAction('find-replace', target), why).toBe(false);
      expect(store.getState().modal, why).toBe(null);
    };
    expect(blocked()).toBe(false);
    // The page has focus: its Find key reaches the editor, until text is being typed there.
    frame('.frame-box');
    expect(blocked()).toBe(false);
    inlineEdit.active = true;
    refused('typing on the page');
    // Focus elsewhere with that edit still open: the shortcut works from there.
    stubDocument();
    expect(blocked()).toBe(false);
    inlineEdit.active = false;
    frame('.cmp-preview-frame');
    refused('a theme component on its own');
    stubDocument();
    openMenus.count++;
    refused('a menu is open');
    openMenus.count--;
    store.setState({ regionCapture: { conversationId: 'c1', workspaceKey: target } });
    refused('the screenshot selector');
    store.setState({ regionCapture: null });
    // The editor is held while the project is being left.
    store.setState({ leaving: true });
    refused('leaving the project');
    store.setState({ leaving: false });
    expect(blocked()).toBe(false);
  });

  it('opens the Command menu and closes it as Cmd/Ctrl+K does, never over another dialog (#4195)', () => {
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'cmdk' });
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(true);
    expect(store.getState().modal).toBeNull();
    // A dialog asked for and not drawn yet stays: the item never takes its place.
    store.setState({ modal: { kind: 'settings' } });
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(false);
    expect(store.getState().modal).toEqual({ kind: 'settings' });
    // In Preview and over a covered canvas, as the key does.
    store.setState({ modal: null, mode: 'preview' });
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'cmdk' });
    store.setState({ modal: null, mode: 'edit', leftTab: 'seo' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.mode).toBe('other');
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'cmdk' });
    store.setState({ leftTab: 'pages' });
    // A live session's guest, whose editor's opening is the session's.
    const remote = 'remote:join-1';
    store.setState({ modal: null, snapshot: { ...store.getState().snapshot, workspaceKey: remote } });
    expect(viewMenu.runViewMenuAction('command-menu', remote)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'cmdk' });
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: target } });
    // Never for another opening, nor while leaving.
    store.setState({ modal: null });
    expect(viewMenu.runViewMenuAction('command-menu', 'other-opening')).toBe(false);
    store.setState({ leaving: true });
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(false);
    expect(store.getState().modal).toBeNull();
  });

  it('says the Command menu is blocked, and refuses it, where Cmd/Ctrl+K would not open it (#4195)', () => {
    const blocked = () => viewMenu.editorViewMenuSnapshot(store.getState())!.commandMenuBlocked === true;
    const refused = (why: string) => {
      expect(blocked(), why).toBe(true);
      expect(viewMenu.runViewMenuAction('command-menu', target), why).toBe(false);
      expect(store.getState().modal, why).toBe(null);
    };
    stubDocument();
    expect(blocked()).toBe(false);
    // The screenshot selector keeps the keyboard, the key included: the item never opens the menu under it.
    store.setState({ regionCapture: { conversationId: 'c1', workspaceKey: target } });
    refused('the screenshot selector');
    expect(store.getState().regionCapture).not.toBeNull();
    store.setState({ regionCapture: null });
    openMenus.count++;
    refused('a menu is open');
    openMenus.count--;
    // Text being typed on the page keeps the key for Link, and the item still opens the menu, as from anywhere else.
    inlineEdit.active = true;
    expect(blocked()).toBe(false);
    inlineEdit.active = false;
    store.setState({ leaving: true });
    refused('leaving the project');
    store.setState({ leaving: false });
    expect(blocked()).toBe(false);
    expect(viewMenu.runViewMenuAction('command-menu', target)).toBe(true);
    expect(store.getState().modal).toEqual({ kind: 'cmdk' });
  });

  it('ignores commands for a stale target, while leaving, on Welcome, or without a snapshot', () => {
    expect(viewMenu.runViewMenuAction('sidebar', 'other-opening')).toBe(false);
    expect(store.getState().leftTab).toBe('pages');
    store.setState({ leaving: true });
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(false);
    store.setState({ leaving: false, screen: 'welcome' });
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(false);
    store.setState({ screen: 'editor', snapshot: null });
    expect(viewMenu.runViewMenuAction('sidebar', target)).toBe(false);
    expect(store.getState().leftTab).toBe('pages');
  });
});
