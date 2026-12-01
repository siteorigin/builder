// The right panel opens on the Inspector (#2895): the AI has a column of its own, and the Project tab went to Site
// settings (#2897), so the panel's views are the Inspector and Site styles, and a window with no saved view opens on the
// Inspector.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' } });

type RightTab = 'inspect' | 'styles';
const load = (path: string) => import(/* @vite-ignore */ path);
let store: { RIGHT_TABS: readonly RightTab[]; restoreRightTab: (saved: unknown) => RightTab; getState: () => { rightTab: RightTab } };
beforeAll(async () => {
  store = await load('../../src/renderer/src/store');
});

describe('right panel views', () => {
  it('run Inspector and Site styles, without the AI or the Project tab', () => {
    expect(store.RIGHT_TABS).toEqual(['inspect', 'styles']);
  });

  it('build the dock tabs in that order, so the arrow keys follow it', () => {
    const editor = readFileSync('src/renderer/src/Editor.tsx', 'utf8');
    // A remote shell shows fewer views (#766), by the guest's role (#769), and Content mode drops Site styles (#2403):
    // both filtered out of RIGHT_TABS so the order is kept.
    expect(editor).toContain(
      "const rightTabs = remoteShell ? RIGHT_TABS.filter((t) => remoteTabs.has(t)) : contentOn ? RIGHT_TABS.filter((t) => t !== 'styles') : RIGHT_TABS;",
    );
    expect(editor).toContain('options={rightTabs.map((value) => ({ value, ...dockViews[value] }))}');
  });

  it('open on the Inspector before a project says otherwise, with the AI column hidden', () => {
    expect(store.getState().rightTab).toBe('inspect');
    expect((store.getState() as unknown as { aiOpen: boolean }).aiOpen).toBe(false);
  });

  it('open on the Inspector with no saved view, or one this version does not have (the old AI and Project tabs included)', () => {
    expect(store.restoreRightTab('project')).toBe('inspect');
    expect(store.restoreRightTab(undefined)).toBe('inspect');
    expect(store.restoreRightTab(null)).toBe('inspect');
    expect(store.restoreRightTab('outline')).toBe('inspect');
    expect(store.restoreRightTab('chat')).toBe('inspect');
    expect(store.restoreRightTab(3)).toBe('inspect');
  });

  it('keep a saved view', () => {
    for (const tab of store.RIGHT_TABS) expect(store.restoreRightTab(tab)).toBe(tab);
  });
});

describe('the AI toggle icon', () => {
  const layout = readFileSync('src/renderer/src/styles/layout.css', 'utf8');
  const tokens = readFileSync('src/renderer/src/styles/tokens.css', 'utf8');

  it('takes the accent, on the toolbar and in the column head', () => {
    expect(layout).toMatch(/\.ai-toggle svg \{ color: var\(--accent-text\); \}/);
    expect(layout).toMatch(/\.ai-column-title svg \{[^}]*color: var\(--accent-text\)/);
    // A narrow dock drops its tabs' icons.
    expect(layout).toContain('.dock-tab > svg { display: none; }');
  });

  it('leaves the dock tabs plain until selected', () => {
    for (const tab of ['inspect', 'styles', 'project', 'chat']) expect(layout).not.toContain(`#dock-tab-${tab}`);
    expect(layout).toMatch(/\.dock-tab \{[^}]*color: var\(--text-2\)/);
  });

  it('has an accent in both themes', () => {
    const darkAt = tokens.indexOf("[data-appearance='dark']");
    const light = tokens.slice(tokens.indexOf(':root {'), darkAt);
    const dark = tokens.slice(darkAt);
    expect(light).toMatch(/--accent-text: #[0-9a-f]{6};/);
    expect(dark).toMatch(/--accent-text: #[0-9a-f]{6};/);
  });
});
