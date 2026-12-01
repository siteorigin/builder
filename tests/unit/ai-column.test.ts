/**
 * The AI assistant has a column of its own at the window's right edge (#2895), apart from the right panel's Inspector,
 * Site styles and Project. In a window with room for both (1440px) they show side by side; without it (1100px) the AI
 * puts the right panel away and gives it back when it is hidden; in the one-panel compact layout the AI is the right
 * side's one panel. Every way into the AI opens the column, with the same context and draft as the tab had.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const ACTIONS = '../../src/renderer/src/lib/actions';

interface Shown {
  leftTab: string | null;
  workspace: string | null;
  dockOpen: boolean;
  aiOpen: boolean;
  dockYielded: boolean;
  rightTab: string;
  selection: { nodeId: string } | null;
  chatMode: string;
  chatContextEnabled: { scope: string };
  chatImages: Record<string, string[]>;
  chatCommand: { kind: string } | null;
  toasts: Array<{ text: string }>;
}
type Patch = Record<string, unknown>;
let handleShortcut: (key: string, mod: boolean, shift: boolean, askAi?: boolean) => boolean;
let getState: () => Shown;
let setState: (patch: Patch) => void;
let aiDockRoom: (before: Patch, p: Patch, room: boolean) => Patch;
let attachToChat: (opening: string, assetId: string) => void;
let restoreLayout: (saved: Patch) => { aiOpen: boolean; aiWidth: number };
let aiOpenAsked: () => boolean;
let subscribe: (f: (s: Shown, prev: Shown) => void) => () => void;
let actions: {
  askAiAbout: (ref: unknown, together?: boolean) => void;
  writePageWithAi: (pageId: string) => void;
  aiConversationCommand: (kind: 'new' | 'manage') => void;
  aiChatMode: (mode: 'ask' | 'site') => void;
};
/** Focus as the shortcut reads it: inside the AI column, or elsewhere. */
let focusInAi = false;
const win = { builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } }, innerWidth: 1440, addEventListener: () => {}, removeEventListener: () => {} };

const state = createStarterState('business', 'Studio', false);
const home = state.site.homePageId;
const nodeId = state.pages[home].rootIds[0];
const ref = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
const asset = { id: 'as_photo', kind: 'image', name: 'Photo', path: 'static/images/photo.png' };
const snapshot = { workspaceKey: 'w1', revision: 1, state: { ...state, assets: { ...state.assets, assets: { [asset.id]: asset } } }, conflicts: [], diagnostics: [], history: { canUndo: false, canRedo: false } };

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', win);
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  let useStore: { subscribe: typeof subscribe };
  ({ getState, setState, aiDockRoom, attachToChat, restoreLayout, aiOpenAsked, useStore } = await import(/* @vite-ignore */ STORE));
  subscribe = useStore.subscribe;
  actions = await import(/* @vite-ignore */ ACTIONS);
  // Where focus is, as the shortcut reads it when pressed (stubbed once the modules have loaded: some read the page as
  // they load).
  vi.stubGlobal('document', { activeElement: { closest: (sel: string) => (focusInAi && sel.includes('#editor-ai') ? {} : null) }, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
});

beforeEach(() => {
  win.innerWidth = 1440;
  focusInAi = false;
  setState({ snapshot, pageId: home, modal: null, leaving: false, mode: 'edit', leftTab: 'pages', workspace: null, dockOpen: true, aiOpen: false, dockYielded: false, rightTab: 'inspect', selection: null, layerSet: null, definitionMode: null, templateMode: null, conversation: { id: 'c_1', messages: [] }, chatImages: {}, chatMode: 'ask', chatCommand: null, toasts: [] });
});

const panels = () => {
  const s = getState();
  return { left: s.leftTab, dock: s.dockOpen, ai: s.aiOpen, yielded: s.dockYielded, tab: s.rightTab };
};

describe('the AI column beside the right panel', () => {
  it('shows beside the Inspector at 1440px, each opened and closed on its own', () => {
    setState({ aiOpen: true });
    expect(panels()).toEqual({ left: 'pages', dock: true, ai: true, yielded: false, tab: 'inspect' });
    setState({ rightTab: 'styles' });
    expect(panels()).toMatchObject({ dock: true, ai: true, tab: 'styles' });
    setState({ dockOpen: false });
    expect(panels()).toMatchObject({ dock: false, ai: true });
    setState({ dockOpen: true });
    setState({ aiOpen: false });
    expect(panels()).toEqual({ left: 'pages', dock: true, ai: false, yielded: false, tab: 'styles' });
  });

  it('puts the right panel away at 1100px, and gives it back on the view it showed when the AI is hidden', () => {
    win.innerWidth = 1100;
    setState({ rightTab: 'styles' });
    setState({ aiOpen: true });
    expect(panels()).toEqual({ left: 'pages', dock: false, ai: true, yielded: true, tab: 'styles' });
    setState({ aiOpen: false });
    expect(panels()).toEqual({ left: 'pages', dock: true, ai: false, yielded: false, tab: 'styles' });
  });

  it('leaves a right panel the author had closed closed when the AI is hidden at 1100px', () => {
    win.innerWidth = 1100;
    setState({ dockOpen: false });
    setState({ aiOpen: true });
    setState({ aiOpen: false });
    expect(panels()).toMatchObject({ dock: false, ai: false, yielded: false });
  });

  it('hides the AI at 1100px when the right panel is brought forward (its toggle, Inspect), which is then the author’s', () => {
    win.innerWidth = 1100;
    setState({ aiOpen: true });
    setState({ selection: ref, rightTab: 'inspect', dockOpen: true });
    expect(panels()).toMatchObject({ dock: true, ai: false, yielded: false });
    // Brought forward again, the AI puts it away again, and gives it back once more.
    setState({ aiOpen: true });
    expect(panels()).toMatchObject({ dock: false, ai: true, yielded: true });
    // Closed by the author meanwhile (its seam's Enter never applies while yielded; Shift+Cmd/Ctrl+\\ opens it).
    handleShortcut('\\', true, true);
    expect(panels()).toMatchObject({ dock: true, ai: false, yielded: false });
  });

  it('gives back a right panel it put away when the AI is hidden in a window grown since', () => {
    win.innerWidth = 1100;
    setState({ aiOpen: true });
    win.innerWidth = 1440;
    setState({ aiOpen: false });
    expect(panels()).toMatchObject({ dock: true, ai: false, yielded: false });
  });

  it('is the right side’s one panel in the compact layout, taking the sidebar’s room as the right panel does', () => {
    win.innerWidth = 900;
    setState({ leftTab: 'pages', dockOpen: false });
    setState({ aiOpen: true });
    expect(panels()).toMatchObject({ left: null, dock: false, ai: true });
    // The sidebar brought back gives it the room again.
    setState({ leftTab: 'layers' });
    expect(panels()).toMatchObject({ left: 'layers', dock: false, ai: false });
    // And from the right panel: the AI takes its place, and gives it back.
    setState({ dockOpen: true });
    expect(panels()).toMatchObject({ left: null, dock: true, ai: false });
    setState({ aiOpen: true });
    expect(panels()).toMatchObject({ left: null, dock: false, ai: true, yielded: true });
    setState({ aiOpen: false });
    expect(panels()).toMatchObject({ left: null, dock: true, ai: false });
  });

  it('follows the same rule as a pure step', () => {
    const open = { aiOpen: false, dockOpen: true, dockYielded: false };
    expect(aiDockRoom(open, { aiOpen: true }, true)).toEqual({ aiOpen: true });
    expect(aiDockRoom(open, { aiOpen: true }, false)).toEqual({ aiOpen: true, dockOpen: false, dockYielded: true });
    // Asked again while it already shows (both still open, the window just narrowed): the resize puts the dock away, not this.
    expect(aiDockRoom({ aiOpen: true, dockOpen: true, dockYielded: false }, { aiOpen: true }, false)).toEqual({ aiOpen: true });
    expect(aiDockRoom({ aiOpen: true, dockOpen: false, dockYielded: true }, { aiOpen: false }, false)).toEqual({ aiOpen: false, dockOpen: true, dockYielded: false });
    expect(aiDockRoom({ aiOpen: true, dockOpen: false, dockYielded: true }, { aiOpen: false }, true)).toEqual({ aiOpen: false, dockOpen: true, dockYielded: false });
    expect(aiDockRoom({ aiOpen: true, dockOpen: false, dockYielded: true }, { dockOpen: true }, false)).toEqual({ dockOpen: true, dockYielded: false, aiOpen: false });
    // A dock closed by the author with the AI shown is no longer the AI's to give back.
    expect(aiDockRoom({ aiOpen: true, dockOpen: true, dockYielded: true }, { dockOpen: false }, true)).toEqual({ dockOpen: false, dockYielded: false });
  });
});

describe('the author’s choice, as subscribers see it', () => {
  it('says whether the update asked for the AI column itself, past an update a subscriber makes meanwhile', () => {
    win.innerWidth = 1100;
    const seen: boolean[] = [];
    // A subscriber that updates the store as the AI column changes, ahead of the one that reads the choice.
    const off1 = subscribe((s, prev) => void (s.aiOpen !== prev.aiOpen && setState({ chatCommand: null })));
    const off2 = subscribe((s, prev) => void (s.aiOpen !== prev.aiOpen && seen.push(aiOpenAsked())));
    try {
      setState({ aiOpen: true });
      // The right panel brought forward hides the AI: no choice about the AI.
      setState({ dockOpen: true });
    } finally {
      off1();
      off2();
    }
    expect(seen).toEqual([true, false]);
  });
});

describe('a project opening', () => {
  it('shows the AI column beside the Inspector where there is room, and the Inspector alone where there is not', () => {
    expect(restoreLayout({}).aiOpen).toBe(true);
    win.innerWidth = 1100;
    expect(restoreLayout({}).aiOpen).toBe(false);
    win.innerWidth = 900;
    expect(restoreLayout({}).aiOpen).toBe(false);
  });

  it('gives the right panel back as a project opens, whatever the last project did with it', () => {
    expect(restoreLayout({})).toMatchObject({ dockOpen: true, dockYielded: false });
  });

  it('keeps the author’s own choice, and the column’s width', () => {
    expect(restoreLayout({ aiOpen: false }).aiOpen).toBe(false);
    win.innerWidth = 1100;
    expect(restoreLayout({ aiOpen: true, aiWidth: 420 })).toMatchObject({ aiOpen: true, aiWidth: 420 });
    expect(restoreLayout({ aiOpen: 'yes', aiWidth: 9999 })).toMatchObject({ aiOpen: false, aiWidth: 560 });
  });
});

describe('Cmd/Ctrl+J', () => {
  it('opens the AI column about what is selected, and hides it from inside the column', () => {
    setState({ selection: ref });
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: true, ai: true });
    expect(getState()).toMatchObject({ chatMode: 'edit', chatContextEnabled: { scope: 'selection' }, selection: { nodeId } });
    // From the canvas or the Inspector, with the column open, it brings the column forward about the selection.
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ ai: true });
    focusInAi = true;
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: true, ai: false });
  });

  it('gives back the right panel it put away at 1100px', () => {
    win.innerWidth = 1100;
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: false, ai: true, yielded: true });
    focusInAi = true;
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: true, ai: false, yielded: false });
  });
});

describe('every way into the AI opens the column', () => {
  it('Write with AI, about the whole page', () => {
    actions.writePageWithAi(home);
    expect(panels()).toMatchObject({ ai: true, tab: 'inspect' });
    expect(getState()).toMatchObject({ chatMode: 'edit', chatContextEnabled: { scope: 'page' }, selection: null });
  });

  it('the Command Menu’s new conversation, question and whole-site edit', () => {
    actions.aiConversationCommand('new');
    expect(panels()).toMatchObject({ ai: true });
    expect(getState().chatCommand).toMatchObject({ kind: 'new' });
    setState({ aiOpen: false });
    actions.aiChatMode('ask');
    expect(panels()).toMatchObject({ ai: true });
    expect(getState().chatMode).toBe('ask');
    setState({ aiOpen: false });
    actions.aiChatMode('site');
    expect(panels()).toMatchObject({ ai: true });
    expect(getState()).toMatchObject({ chatMode: 'edit', chatContextEnabled: { scope: 'site' } });
  });

  it('an image put in the message from Assets', () => {
    attachToChat('w1', asset.id);
    expect(panels()).toMatchObject({ ai: true });
    expect(getState().chatImages).toEqual({ c_1: [asset.id] });
  });

  it('Edit with AI about an element, from its menu', () => {
    actions.askAiAbout(ref);
    expect(panels()).toMatchObject({ ai: true, dock: true });
    expect(getState()).toMatchObject({ chatMode: 'edit', chatContextEnabled: { scope: 'selection' }, selection: { nodeId } });
  });
});
