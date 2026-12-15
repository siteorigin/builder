/**
 * The AI assistant has a column of its own at the window's right edge (#2895), apart from the right panel's Inspector
 * and Site styles. The right side holds one of them at a time, at every width (#3008): the one brought forward takes the
 * other's place, and the one put away stays away. In the one-panel compact layout it is the window's one panel. Every
 * way into the AI opens the column, with the same context and draft as the tab had.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const ACTIONS = '../../src/renderer/src/lib/actions';
const RAIL = '../../src/renderer/src/lib/right-rail';
const RIGHT_RAIL = '../../src/renderer/src/panels/RightRail';

interface Shown {
  leftTab: string | null;
  workspace: string | null;
  dockOpen: boolean;
  aiOpen: boolean;
  rightTab: string;
  selection: { nodeId: string } | null;
  layerSet: unknown;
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
let oneRightPanel: (before: Patch, p: Patch) => Patch;
let rail: { rightRailIds: (s: unknown) => string[]; rightRailPressed: (s: unknown, id: string) => boolean };
let pressRightRail: (id: 'ai' | 'inspect' | 'styles') => void;
let pressedByKey: (e: { detail: number; isTrusted: boolean; nativeEvent: Event }) => boolean;
let attachToChat: (opening: string, assetId: string) => void;
let restoreLayout: (saved: Patch) => Patch & { aiOpen: boolean; rightWidth: number };
let aiOpenAsked: () => boolean;
let subscribe: (f: (s: Shown, prev: Shown) => void) => () => void;
let actions: {
  askAiAbout: (ref: unknown, together?: boolean) => void;
  writePageWithAi: (pageId: string) => void;
  aiConversationCommand: (kind: 'new' | 'manage') => void;
  aiChatMode: (mode: 'ask' | 'site') => void;
  inspectElement: (ref: unknown) => void;
  openSiteStyles: () => void;
  selectOnPage: (ref: unknown, also?: Patch) => void;
};
let showLayer: (ref: unknown) => void;
let canvasPickPanel: (s: unknown) => Patch | null;
let doubleClickPanel: (s: unknown) => Patch;
/** Focus as the shortcut reads it: inside the AI column, or elsewhere. */
let focusInAi = false;
const win = {
  builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } },
  innerWidth: 1728,
  addEventListener: () => {},
  removeEventListener: () => {}
};

const state = createStarterState('business', 'Studio', false);
const home = state.site.homePageId;
const nodeId = state.pages[home].rootIds[0];
const ref = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
const otherId = state.pages[home].rootIds[1];
const other = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: otherId };
const asset = { id: 'as_photo', kind: 'image', name: 'Photo', path: 'static/images/photo.png' };
const snapshot = {
  workspaceKey: 'w1',
  revision: 1,
  state: { ...state, assets: { ...state.assets, assets: { [asset.id]: asset } } },
  conflicts: [],
  diagnostics: [],
  history: { canUndo: false, canRedo: false }
};

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', win);
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  let useStore: { subscribe: typeof subscribe };
  ({ getState, setState, oneRightPanel, attachToChat, restoreLayout, aiOpenAsked, useStore, showLayer } = await import(
    /* @vite-ignore */ STORE
  ));
  subscribe = useStore.subscribe;
  actions = await import(/* @vite-ignore */ ACTIONS);
  rail = await import(/* @vite-ignore */ RAIL);
  ({ canvasPickPanel, doubleClickPanel } = await import(/* @vite-ignore */ RAIL));
  ({ pressRightRail, pressedByKey } = await import(/* @vite-ignore */ RIGHT_RAIL));
  // Where focus is, as the shortcut reads it when pressed (stubbed once the modules have loaded: some read the page as
  // they load).
  vi.stubGlobal('document', {
    activeElement: { closest: (sel: string) => (focusInAi && sel.includes('#editor-ai') ? {} : null) },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null
  });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
});

beforeEach(() => {
  win.innerWidth = 1728;
  focusInAi = false;
  setState({
    snapshot,
    pageId: home,
    modal: null,
    leaving: false,
    mode: 'edit',
    leftTab: 'pages',
    workspace: null,
    dockOpen: true,
    dockAwaitsPick: false,
    aiOpen: false,
    rightTab: 'inspect',
    selection: null,
    layerSet: null,
    definitionMode: null,
    templateMode: null,
    conversation: { id: 'c_1', messages: [] },
    chatImages: {},
    chatMode: 'ask',
    chatContextEnabled: { page: true, scope: 'selection' },
    chatTargetSite: null,
    chatCommand: null,
    toasts: []
  });
});

const panels = () => {
  const s = getState();
  return { left: s.leftTab, dock: s.dockOpen, ai: s.aiOpen, tab: s.rightTab };
};
/** The right rail's pressed buttons. */
const pressed = () => rail.rightRailIds(getState()).filter((id) => rail.rightRailPressed(getState(), id));

const WIDTHS = [1100, 1280, 1440, 1600, 1728, 1920, 2560];

describe('one panel on the right (#3008)', () => {
  it.each(WIDTHS)('switches between AI, the Inspector and Site styles from the rail at %ipx, one pressed at a time', (width) => {
    win.innerWidth = width;
    expect(pressed()).toEqual(['inspect']);
    pressRightRail('ai');
    expect(panels()).toEqual({ left: 'pages', dock: false, ai: true, tab: 'inspect' });
    expect(pressed()).toEqual(['ai']);
    pressRightRail('styles');
    expect(panels()).toEqual({ left: 'pages', dock: true, ai: false, tab: 'styles' });
    expect(pressed()).toEqual(['styles']);
    pressRightRail('ai');
    pressRightRail('inspect');
    expect(panels()).toEqual({ left: 'pages', dock: true, ai: false, tab: 'inspect' });
    expect(pressed()).toEqual(['inspect']);
    // The button of the panel on screen hides the right side, and nothing comes back in its place.
    pressRightRail('inspect');
    expect(panels()).toMatchObject({ dock: false, ai: false });
    expect(pressed()).toEqual([]);
    pressRightRail('ai');
    pressRightRail('ai');
    expect(panels()).toMatchObject({ dock: false, ai: false });
    expect(pressed()).toEqual([]);
  });

  it.each(WIDTHS)('brings a panel forward from the other ways in, in place of the one showing, at %ipx', (width) => {
    win.innerWidth = width;
    actions.askAiAbout(ref);
    expect(panels()).toMatchObject({ dock: false, ai: true });
    actions.inspectElement(ref);
    expect(panels()).toMatchObject({ dock: true, ai: false, tab: 'inspect' });
    actions.writePageWithAi(home);
    expect(panels()).toMatchObject({ dock: false, ai: true });
    actions.openSiteStyles();
    expect(panels()).toMatchObject({ dock: true, ai: false, tab: 'styles' });
    attachToChat('w1', asset.id);
    expect(panels()).toMatchObject({ dock: false, ai: true });
    // Shift+Cmd/Ctrl+\ shows the right panel on its view.
    handleShortcut('\\', true, true);
    expect(panels()).toMatchObject({ dock: true, ai: false, tab: 'styles' });
    expect(pressed()).toEqual(['styles']);
  });

  it.each(WIDTHS)('hides the AI with nothing brought back in its place, at %ipx', (width) => {
    win.innerWidth = width;
    setState({ rightTab: 'styles' });
    setState({ aiOpen: true });
    expect(panels()).toEqual({ left: 'pages', dock: false, ai: true, tab: 'styles' });
    setState({ aiOpen: false });
    expect(panels()).toEqual({ left: 'pages', dock: false, ai: false, tab: 'styles' });
  });

  it('tells a key or an assistive technology pressing a rail button from a pointer, for the focus ring (#6141)', () => {
    const device = { sourceCapabilities: { firesTouchEvents: false } } as unknown as Event;
    const noDevice = { sourceCapabilities: null } as unknown as Event;
    // Enter or Space: no click count.
    expect(pressedByKey({ detail: 0, isTrusted: true, nativeEvent: device })).toBe(true);
    // A mouse, pen or touch click: a count and an input device.
    expect(pressedByKey({ detail: 1, isTrusted: true, nativeEvent: device })).toBe(false);
    expect(pressedByKey({ detail: 2, isTrusted: true, nativeEvent: device })).toBe(false);
    // Chromium's accessibility default action: a count of 1 with no input device behind it.
    expect(pressedByKey({ detail: 1, isTrusted: true, nativeEvent: noDevice })).toBe(true);
    // A page's own click with a count is no assistive technology, nor is a browser without the property.
    expect(pressedByKey({ detail: 1, isTrusted: false, nativeEvent: noDevice })).toBe(false);
    expect(pressedByKey({ detail: 1, isTrusted: true, nativeEvent: {} as Event })).toBe(false);
  });

  it('follows the same rule as a pure step', () => {
    const dock = { aiOpen: false, dockOpen: true };
    const ai = { aiOpen: true, dockOpen: false };
    expect(oneRightPanel(dock, { aiOpen: true })).toEqual({ aiOpen: true, dockOpen: false });
    expect(oneRightPanel(ai, { dockOpen: true })).toEqual({ dockOpen: true, aiOpen: false });
    expect(oneRightPanel(ai, { rightTab: 'styles', dockOpen: true })).toEqual({ rightTab: 'styles', dockOpen: true, aiOpen: false });
    // Hiding either brings nothing back.
    expect(oneRightPanel(ai, { aiOpen: false })).toEqual({ aiOpen: false });
    expect(oneRightPanel(dock, { dockOpen: false })).toEqual({ dockOpen: false });
    // Both asked for at once (a project left with the AI showing opens on it): the AI.
    expect(oneRightPanel(dock, { aiOpen: true, dockOpen: true })).toEqual({ aiOpen: true, dockOpen: false });
    // Asked again while it already shows, or nothing about either: nothing changes.
    expect(oneRightPanel(ai, { aiOpen: true })).toEqual({ aiOpen: true });
    expect(oneRightPanel(dock, { dockOpen: true })).toEqual({ dockOpen: true });
    expect(oneRightPanel(dock, { leftTab: 'layers' })).toEqual({ leftTab: 'layers' });
  });

  it.each([1100, 1280, 1440])(
    'keeps a right panel waiting for the first pick until anything shows or hides the right side, at %ipx (#3765)',
    (width) => {
      win.innerWidth = width;
      const waits = () => (getState() as unknown as { dockAwaitsPick: boolean }).dockAwaitsPick;
      const arm = () => {
        setState({ dockOpen: false, dockAwaitsPick: true });
        expect(waits()).toBe(true);
      };
      arm();
      // Armed again while it waits (a project opening after another): the update's own word stands.
      setState({ dockOpen: false, dockAwaitsPick: true });
      expect(waits()).toBe(true);
      // The sidebar, the selection and the right panel's view say nothing of the right side.
      setState({ leftTab: 'layers' });
      setState({ selection: ref, rightTab: 'styles' });
      expect(waits()).toBe(true);
      // Hidden again (its shortcut pressed twice): the author's, and a pick leaves it hidden from now on.
      setState({ dockOpen: false });
      expect(waits()).toBe(false);
      // The AI column brought forward, or put away: the right side is the author's too.
      arm();
      setState({ aiOpen: true });
      expect(waits()).toBe(false);
      setState({ aiOpen: false });
      arm();
      setState({ aiOpen: false });
      expect(waits()).toBe(false);
      expect(panels()).toMatchObject({ dock: false, ai: false });
      // A double-click on another element with nothing to type into brings it forward on the Inspector, and ends the wait.
      arm();
      actions.selectOnPage(other, doubleClickPanel(getState()));
      expect(getState().selection?.nodeId).toBe(otherId);
      expect(panels()).toMatchObject({ dock: true, tab: 'inspect' });
      expect(waits()).toBe(false);
    }
  );

  it('is the right side’s one panel in the compact layout, taking the sidebar’s room as the right panel does', () => {
    win.innerWidth = 900;
    setState({ leftTab: 'pages', dockOpen: false });
    setState({ aiOpen: true });
    expect(panels()).toMatchObject({ left: null, dock: false, ai: true });
    // The sidebar brought back gives it the room again.
    setState({ leftTab: 'layers' });
    expect(panels()).toMatchObject({ left: 'layers', dock: false, ai: false });
    // And from the right panel: the AI takes its place, and hidden, gives nothing back.
    setState({ dockOpen: true });
    expect(panels()).toMatchObject({ left: null, dock: true, ai: false });
    setState({ aiOpen: true });
    expect(panels()).toMatchObject({ left: null, dock: false, ai: true });
    expect(pressed()).toEqual(['ai']);
    setState({ aiOpen: false });
    expect(panels()).toMatchObject({ left: null, dock: false, ai: false });
    expect(pressed()).toEqual([]);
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
      // The right panel brought forward in its place hides the AI as the author's choice too (#3008): the project opens
      // on the right panel next time.
      setState({ dockOpen: true });
      setState({ aiOpen: true });
      // The compact layout's sidebar taking the right side's room puts the AI away for good (#3008): a choice too, so a
      // right panel brought forward after it never leaves an AI saved as showing.
      win.innerWidth = 900;
      setState({ leftTab: 'layers' });
    } finally {
      off1();
      off2();
    }
    expect(seen).toEqual([true, true, true, true]);
  });
});

describe('a project opening', () => {
  it.each([1100, 1728, 2560])('opens on the Inspector, or on the AI alone where the project was left with it, at %ipx (#3008)', (width) => {
    win.innerWidth = width;
    setState({ screen: 'editor', dockOpen: true, aiOpen: false });
    expect(panels()).toMatchObject({ dock: true, ai: false });
    setState({ screen: 'editor', dockOpen: true, aiOpen: true });
    expect(panels()).toMatchObject({ dock: false, ai: true });
    expect(pressed()).toEqual(['ai']);
  });

  it.each([900, 1100, 1280, 1440, 1600, 1728, 2560])('shows the Inspector alone the first time, AI closed, at %ipx (#2964)', (width) => {
    win.innerWidth = width;
    expect(restoreLayout({}).aiOpen).toBe(false);
  });

  it('keeps the author’s own choice, and the right side’s one width, whichever section it reopens on (#3021)', () => {
    expect(restoreLayout({ aiOpen: false }).aiOpen).toBe(false);
    win.innerWidth = 1100;
    for (const aiOpen of [true, false]) {
      const restored = restoreLayout({ aiOpen, rightWidth: 420 });
      expect(restored).toMatchObject({ aiOpen, rightWidth: 420 });
      expect('aiWidth' in restored).toBe(false);
    }
    expect(restoreLayout({ aiOpen: 'yes', rightWidth: 9999 })).toMatchObject({ aiOpen: false, rightWidth: 560 });
    // A new project opens at one default width, on the Inspector; so does one left with the AI and no width saved.
    expect(restoreLayout({})).toMatchObject({ aiOpen: false, rightWidth: 320 });
    expect(restoreLayout({ aiOpen: true })).toMatchObject({ aiOpen: true, rightWidth: 320 });
  });
});

describe('Cmd/Ctrl+J', () => {
  it('opens the AI column about what is selected, and hides it from inside the column', () => {
    setState({ selection: ref });
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: false, ai: true });
    expect(getState()).toMatchObject({ chatMode: 'edit', chatContextEnabled: { scope: 'selection' }, selection: { nodeId } });
    // From the canvas or the Inspector, with the column open, it brings the column forward about the selection.
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ ai: true });
    focusInAi = true;
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: false, ai: false });
  });

  it('opens the AI column about nothing out of sight while a theme component preview covers the canvas (#5236)', () => {
    setState({ selection: ref, chatMode: 'ask', chatContextEnabled: { page: true, scope: 'page' }, leftTab: 'components' });
    setState({ componentPreview: { opening: 'w1', id: 'theme.hero' } });
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ ai: true });
    // The chat keeps the mode and scope the author chose: nothing scopes it to the section under the preview.
    expect(getState().chatMode).toBe('ask');
    expect(getState().chatContextEnabled.scope).toBe('page');
    setState({ componentPreview: null });
  });

  it.each(WIDTHS)('shows the AI in the right panel’s place at %ipx, and hides it with nothing brought back', (width) => {
    win.innerWidth = width;
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: false, ai: true });
    expect(pressed()).toEqual(['ai']);
    focusInAi = true;
    handleShortcut('j', true, false, true);
    expect(panels()).toMatchObject({ dock: false, ai: false });
    expect(pressed()).toEqual([]);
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
    expect(panels()).toMatchObject({ ai: true, dock: false });
    expect(getState()).toMatchObject({ chatMode: 'edit', chatContextEnabled: { scope: 'selection' }, selection: { nodeId } });
  });
});

describe('a selection made while the AI column shows (#3357)', () => {
  /** A click on the page, as the canvas takes it: the element selected, then what the pick asks of the right side. */
  const canvasClick = (r: unknown) => {
    actions.selectOnPage(r);
    const panel = canvasPickPanel(getState());
    if (panel) setState(panel);
  };
  /** A click on the hover label: one update, the selection with what the pick asks of the right side. */
  const labelClick = (r: unknown) => actions.selectOnPage(r, canvasPickPanel(getState()) ?? {});
  const FROM: Array<[string, Patch, string[]]> = [
    ['the AI column', { aiOpen: true }, ['ai']],
    ['the Inspector', { rightTab: 'inspect', dockOpen: true }, ['inspect']],
    ['Site styles', { rightTab: 'styles', dockOpen: true }, ['inspect']],
    ['a hidden right side', { dockOpen: false }, []]
  ];

  it.each(FROM.flatMap(([from, patch, after]) => [900, 1100, 1728].map((w) => [from, w, patch, after] as const)))(
    'leaves %s showing after picks on the page and on its hover label (Site styles gives way to the Inspector), at %ipx',
    (_from, width, patch, after) => {
      win.innerWidth = width;
      setState(patch);
      // In the compact window the right side's panel already holds the window's one side: the sidebar gave way.
      const sidebar = getState().leftTab;
      expect(sidebar).toBe(width === 900 && after.length ? null : 'pages');
      for (const [click, target] of [
        [canvasClick, ref],
        [labelClick, other],
        [canvasClick, ref]
      ] as const) {
        click(target);
        expect(getState().selection).toEqual(target);
        expect(pressed()).toEqual(after);
      }
      // Nothing was brought forward that would take the sidebar's room, or give it back.
      expect(getState().leftTab).toBe(sidebar);
    }
  );

  it('retargets the AI’s next message at each new selection while a run streams, never recording the AI column as put away', () => {
    // A run is streaming: what it was sent with went with it (Chat's send); a pick aims only the next message.
    setState({
      snapshot: { ...snapshot, aiBusy: true },
      aiOpen: true,
      chatMode: 'edit',
      chatContextEnabled: { page: true, scope: 'page' }
    });
    const changes: boolean[] = [];
    const off = subscribe((s, prev) => void (s.aiOpen !== prev.aiOpen && changes.push(aiOpenAsked())));
    try {
      canvasClick(ref);
      expect(getState()).toMatchObject({
        aiOpen: true,
        dockOpen: false,
        selection: { nodeId },
        chatContextEnabled: { scope: 'selection' }
      });
      setState({ chatContextEnabled: { page: true, scope: 'page' } });
      labelClick(other);
      expect(getState()).toMatchObject({
        aiOpen: true,
        dockOpen: false,
        selection: { nodeId: otherId },
        chatContextEnabled: { scope: 'selection' }
      });
      // A Layers row, as before.
      showLayer(ref);
      expect(getState()).toMatchObject({ aiOpen: true, dockOpen: false, selection: { nodeId } });
    } finally {
      off();
    }
    expect(changes).toEqual([]);
  });

  it('retargets the AI at one layer picked alone from those selected with it, and keeps the choice for the same set again', () => {
    const owner = { kind: 'page', id: home };
    const both = (lead: unknown, anchor: string) => ({ selection: lead, layerSet: { owner, ids: [nodeId, otherId], anchor } });
    setState({ aiOpen: true, chatMode: 'edit', ...both(other, nodeId) });
    setState({ chatContextEnabled: { page: true, scope: 'page' } });
    // The same layers selected again, led by the other: the same target, so the page stays chosen.
    setState(both(ref, otherId));
    expect(getState().chatContextEnabled.scope).toBe('page');
    // One of them picked alone, in Layers or on the page: another target, the AI's next message about it alone.
    showLayer(ref);
    expect(getState()).toMatchObject({ selection: { nodeId }, layerSet: null, chatContextEnabled: { scope: 'selection' } });
  });

  it('brings the Inspector forward in the AI column’s place for a double-click with nothing to type into, a choice of the author’s', () => {
    const asked: boolean[] = [];
    const off = subscribe((s, prev) => void (s.aiOpen !== prev.aiOpen && asked.push(aiOpenAsked())));
    try {
      setState({ aiOpen: true });
      canvasClick(ref);
      expect(pressed()).toEqual(['ai']);
      actions.selectOnPage(ref, doubleClickPanel(getState()));
      expect(pressed()).toEqual(['inspect']);
    } finally {
      off();
    }
    // Shown, then put away for the Inspector the author asked for: the project opens on the Inspector next time.
    expect(asked).toEqual([true, true]);
    // A hidden right side stays hidden, coming back on the Inspector.
    setState({ dockOpen: false, rightTab: 'styles' });
    actions.selectOnPage(other, doubleClickPanel(getState()));
    expect(getState()).toMatchObject({ dockOpen: false, aiOpen: false, rightTab: 'inspect' });
  });

  it('still brings the Inspector forward in the AI column’s place when it is asked for', () => {
    setState({ aiOpen: true });
    canvasClick(ref);
    actions.inspectElement(ref);
    expect(pressed()).toEqual(['inspect']);
    setState({ aiOpen: true });
    pressRightRail('inspect');
    expect(pressed()).toEqual(['inspect']);
    setState({ aiOpen: true });
    handleShortcut('\\', true, true);
    expect(pressed()).toEqual(['inspect']);
  });
});
