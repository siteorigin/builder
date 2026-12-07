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

  it('are switched by the right rail, with no tabs of their own and no close button on the AI column (#2965)', () => {
    const editor = readFileSync('src/renderer/src/Editor.tsx', 'utf8');
    expect(editor).toContain('<RightRail />');
    expect(editor).not.toContain('dock-tabs');
    expect(editor).not.toContain('aria-label="Hide AI"');
    // Each view keeps its panel's id, which the Inspector's focus and its fields are found by.
    expect(editor).toContain('id={`dock-panel-${v}`}');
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

describe('the AI icon', () => {
  const layout = readFileSync('src/renderer/src/styles/layout.css', 'utf8');
  const tokens = readFileSync('src/renderer/src/styles/tokens.css', 'utf8');

  it('takes the accent on the right rail, and the column head names the AI in words alone', () => {
    expect(layout).toMatch(/\.rail-ai svg \{\s*color: var\(--accent-text\);\s*\}/);
    expect(layout).not.toContain('.ai-toggle');
    // The column's one head is the same for every view: no second sparkle beside the AI's name.
    expect(layout).not.toMatch(/\.ai-column-title svg/);
    // The right rail's AI button carries the run's mark in its corner (#2965).
    expect(layout).toMatch(/\.rail-ai \.ai-run-mark \{[^}]*position: absolute/);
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
