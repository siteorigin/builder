// The preview's preset widths by name (#4730): Wide desktop at 1920px beside Desktop, Tablet and Phone, known by name
// wherever a width is recognised as a preset rather than said in pixels, and in Wide, the size from 1440px (#5384).
import { describe, expect, it, vi } from 'vitest';
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES, presetForWidth, scopeForWidth } from '@shared/styles';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => {} }, ai: { stop: async () => {} }, platform: 'darwin' } });

// The editor's notes are DOM code, outside this test project's types: loaded by a path the type checker does not follow.
const load = (path: string) => import(/* @vite-ignore */ path);
const { noteWidthLabel } = (await load('../../src/renderer/src/lib/notes')) as { noteWidthLabel: (width: number) => string };

describe('the preview width presets', () => {
  it('names Wide desktop at 1920px, in Wide, and keeps Desktop the 1280px it was', () => {
    expect(VIEWPORT_PRESETS).toEqual({ wide: 1920, desktop: 1280, tablet: 834, phone: 390 });
    expect(VIEWPORT_PRESET_NAMES.wide).toBe('Wide desktop');
    expect(scopeForWidth(VIEWPORT_PRESETS.wide)).toBe('wide');
    expect(scopeForWidth(VIEWPORT_PRESETS.desktop)).toBe('desktop');
  });

  it('finds the preset a width is, and none for a width beside one', () => {
    expect([1920, 1280, 834, 390].map(presetForWidth)).toEqual(['wide', 'desktop', 'tablet', 'phone']);
    for (const width of [1919, 1921, 1440, 1500, 1024, 0]) expect(presetForWidth(width), String(width)).toBeNull();
  });

  it('says a note written at Wide desktop by its name, and any other width in pixels', () => {
    expect(noteWidthLabel(1920)).toBe('Wide desktop, 1920 px');
    expect(noteWidthLabel(1280)).toBe('Desktop, 1280 px');
    expect(noteWidthLabel(390)).toBe('Phone, 390 px');
    expect(noteWidthLabel(1921)).toBe('1921 px');
  });
});
