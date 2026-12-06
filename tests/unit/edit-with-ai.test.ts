// Edit with AI (#1585): choosing it for an element opens the chat as an edit scoped to that element, whatever mode
// the chat was in; opening the chat with nothing in particular leaves the author's mode and choices alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef } from '@shared/types';
import type { ChatEditScope, ChatMode, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';

const saved: unknown[] = [];
vi.stubGlobal('window', { builder: { project: { saveLocalState: async (s: unknown) => void saved.push(s) }, platform: 'darwin' } });

interface EditorState {
  snapshot: ProjectSnapshot | null;
  pageId: string | null;
  selection: ElementRef | null;
  layerSet?: { owner: { kind: string; id: string }; ids: string[]; anchor: string } | null;
  rightTab: string;
  dockOpen: boolean;
  aiOpen: boolean;
  chatMode: ChatMode;
  chatContextEnabled: { page: boolean; scope: ChatEditScope };
  conversation: { id: string } | null;
  runStatus: unknown;
  modal: unknown;
  mode: string;
  remote?: unknown;
  toasts?: Array<{ text: string; kind: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let actions: {
  askAiAbout: (ref: ElementRef | null, together?: boolean) => void;
  openSeoChat: (h: { mode: 'edit'; scope: 'page'; pageId: string; text: string }) => Promise<boolean>;
};
let store: { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };

const state = createStarterState('business', 'Studio', false);
const about = state.site.pageOrder.find((id) => state.pages[id].title === 'About')!;
const headerRef: ElementRef = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: state.site.shell.header.rootIds[0] };
const pageRef: ElementRef = { owner: { kind: 'page', id: about }, instancePath: [], nodeId: state.pages[about].rootIds[0] };

beforeEach(async () => {
  vi.useFakeTimers();
  saved.length = 0;
  vi.resetModules();
  actions = await load('../../src/renderer/src/lib/actions');
  store = await load('../../src/renderer/src/store');
  store.setState({
    snapshot: { state, revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot,
    pageId: about,
    selection: headerRef,
    rightTab: 'inspect',
    dockOpen: false,
    aiOpen: false,
    chatMode: 'ask',
    chatContextEnabled: { page: true, scope: 'page' }
  });
});

// The message box is focused a moment later; there is no document here, so that moment never comes.
afterEach(() => void vi.useRealTimers());

describe('Edit with AI', () => {
  it.each([
    ['on the page', pageRef],
    ['in the shared header', headerRef]
  ])('opens the chat to edit the element chosen %s, from Ask mode, and keeps Edit for the next opening', (_where, ref) => {
    store.setState({ selection: null });
    actions.askAiAbout(ref);
    const s = store.getState();
    expect([s.aiOpen, s.rightTab]).toEqual([true, 'inspect']);
    expect(s.selection).toEqual(ref);
    expect(s.chatContextEnabled).toEqual({ page: true, scope: 'selection' });
    expect(s.chatMode).toBe('edit');
    expect(saved).toEqual([{ chatMode: 'edit' }]);
  });

  it.each<ChatMode>(['ask', 'edit'])('leaves %s mode, the scope and the selection alone when no element is chosen', (mode) => {
    store.setState({ chatMode: mode });
    actions.askAiAbout(null);
    const s = store.getState();
    expect([s.aiOpen, s.rightTab]).toEqual([true, 'inspect']);
    expect(s.selection).toEqual(headerRef);
    expect(s.chatContextEnabled).toEqual({ page: true, scope: 'page' });
    expect(s.chatMode).toBe(mode);
    expect(saved).toEqual([]);
  });

  // The pages list's Edit with AI… (#2056) hands the page to the chat as an edit of that page alone.
  it('opens the page chosen from the pages list as an edit of that page, with nothing selected', async () => {
    const home = state.site.homePageId;
    store.setState({
      conversation: { id: 'c1' },
      runStatus: null,
      modal: null,
      mode: 'edit',
      chatMode: 'ask',
      selection: headerRef,
      pageId: home,
      chatContextEnabled: { page: true, scope: 'site' }
    });
    expect(await actions.openSeoChat({ mode: 'edit', scope: 'page', pageId: about, text: '' })).toBe(true);
    const s = store.getState();
    expect([s.aiOpen, s.rightTab, s.chatMode, s.pageId, s.selection]).toEqual([true, 'inspect', 'edit', about, null]);
    expect(s.chatContextEnabled).toEqual({ page: true, scope: 'page' });
  });

  // A live session's guest whose role has no AI view (#2778): the shortcut, a menu or the chip says why, and nothing
  // changes, rather than opening a view the dock doesn't have. A collaborator has one, and is taken there.
  describe('for a guest in another computer’s live session', () => {
    const admitted = (role: string) => {
      const remote = { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] };
      const readOnly =
        role === 'copy-editor'
          ? { reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused: false } }
          : role === 'viewer'
            ? { reason: 'Viewing', canUnlock: false }
            : null;
      store.setState({
        remote,
        toasts: [],
        selection: headerRef,
        snapshot: { state, revision: 1, workspaceKey: 'remote:join-1', readOnly } as unknown as ProjectSnapshot
      });
    };

    it.each([
      ['copy-editor', /copy editor’s role/],
      ['viewer', /viewer’s role/]
    ])('says AI isn’t part of a %s’s role, and leaves the dock and selection alone', (role, said) => {
      admitted(role);
      actions.askAiAbout(pageRef, true);
      const s = store.getState();
      expect([s.aiOpen, s.rightTab, s.selection, s.chatMode]).toEqual([false, 'inspect', headerRef, 'ask']);
      expect(saved).toEqual([]);
      expect(s.toasts?.map((t) => t.text)).toEqual([expect.stringMatching(said)]);
      // The shortcut with nothing selected (or the selection out of sight) is told the same.
      actions.askAiAbout(null, true);
      const after = store.getState();
      expect([after.aiOpen, after.rightTab, after.selection]).toEqual([false, 'inspect', headerRef]);
      expect(after.toasts?.map((t) => t.text)).toEqual([expect.stringMatching(said), expect.stringMatching(said)]);
    });

    it('opens a collaborator’s AI view', () => {
      admitted('collaborator');
      actions.askAiAbout(pageRef, true);
      const s = store.getState();
      expect([s.aiOpen, s.rightTab, s.selection]).toEqual([true, 'inspect', pageRef]);
      expect(s.toasts).toEqual([]);
    });
  });

  // Several sections selected together in Layers (#2064): asked from what stands for all of them, the chat is about all
  // of them, which stay selected; a menu that names one element is about that one alone.
  describe('with layers selected together', () => {
    const [first, second] = state.pages[about].rootIds;
    const owner = { kind: 'page', id: about };
    const second_: ElementRef = { owner: { kind: 'page', id: about }, instancePath: [], nodeId: second };
    const set = { owner, ids: [first, second], anchor: first };

    it('keeps them selected when asked about all of them', () => {
      store.setState({ selection: second_, layerSet: set });
      // The same element, as another surface names it.
      actions.askAiAbout(structuredClone(second_), true);
      const s = store.getState();
      expect(s.selection).toEqual(second_);
      expect(s.layerSet).toEqual(set);
      expect([s.chatMode, s.chatContextEnabled.scope]).toEqual(['edit', 'selection']);
    });

    it('lets them go for a menu that names one element', () => {
      store.setState({ selection: second_, layerSet: set });
      actions.askAiAbout(second_);
      expect(store.getState()).toMatchObject({ selection: second_, layerSet: null });
    });

    it('lets them go when the element asked about is not the one they follow', () => {
      store.setState({ selection: second_, layerSet: set });
      actions.askAiAbout(pageRef, true);
      expect(store.getState()).toMatchObject({ selection: pageRef, layerSet: null });
      // The same node ID in another tree is another element.
      store.setState({ selection: second_, layerSet: set });
      const elsewhere: ElementRef = { ...second_, owner: { kind: 'page', id: 'pg_other' } };
      actions.askAiAbout(elsewhere, true);
      expect(store.getState()).toMatchObject({ selection: elsewhere, layerSet: null });
    });
  });
});
