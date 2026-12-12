// The size being styled and the size being previewed (#4139): one screen size styled follows the canvas's width, a
// toolbar preset chooses both at once, and a scope that the canvas cannot show (Desktop alone, a container width) goes
// back to All sizes when the selection, page or component moves on.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef, StyleScope } from '@shared/types';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => {} }, ai: { stop: async () => {} }, platform: 'darwin' } });

// The editor's store is DOM code, outside this test project's types: loaded by a path the type checker does not follow.
interface EditorState {
  mode: 'edit' | 'preview';
  viewport: number;
  styleScope: StyleScope;
  pageId: string | null;
  selection: ElementRef | null;
  showSelection: number;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const { getState, setState, previewSize, scopeAtWidth } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
  previewSize: (size: 'wide' | 'phone' | 'tablet' | 'desktop') => void;
  scopeAtWidth: (scope: StyleScope, width: number) => StyleScope;
};
const ref = (nodeId: string): ElementRef => ({ owner: { kind: 'page', id: 'pg_home' }, instancePath: [], nodeId });

beforeEach(() => {
  setState({ mode: 'edit', pageId: 'pg_home', selection: ref('a') });
  setState({ styleScope: 'base', viewport: 1280 });
});

describe('what is styled at a canvas width', () => {
  it('follows the width from one screen size, and keeps All sizes and the container widths', () => {
    expect(scopeAtWidth('tablet', 900)).toBe('tablet');
    expect(scopeAtWidth('tablet', 700)).toBe('phone');
    expect(scopeAtWidth('tablet', 1100)).toBe('base');
    expect(scopeAtWidth('phone', 900)).toBe('tablet');
    // Desktop alone stays itself in the desktop range, and moves with the width out of it.
    expect(scopeAtWidth('desktop', 1400)).toBe('desktop');
    expect(scopeAtWidth('desktop', 900)).toBe('tablet');
    for (const w of [390, 834, 1280]) {
      expect(scopeAtWidth('base', w)).toBe('base');
      expect(scopeAtWidth('cq-narrow', w)).toBe('cq-narrow');
    }
  });
});

describe('a preview size chosen as a size', () => {
  it('styles Phone and Tablet alone, from All sizes too, and Desktop goes back to All sizes', () => {
    previewSize('tablet');
    expect(getState()).toMatchObject({ viewport: 834, styleScope: 'tablet' });
    previewSize('phone');
    expect(getState()).toMatchObject({ viewport: 390, styleScope: 'phone' });
    previewSize('desktop');
    expect(getState()).toMatchObject({ viewport: 1280, styleScope: 'base' });
  });

  it('keeps Desktop alone on Desktop, and a container width at any size', () => {
    setState({ styleScope: 'desktop' });
    previewSize('desktop');
    expect(getState().styleScope).toBe('desktop');
    setState({ styleScope: 'cq-narrow' });
    previewSize('phone');
    expect(getState()).toMatchObject({ viewport: 390, styleScope: 'cq-narrow' });
  });

  it('styles Wide alone from Wide desktop, as Phone and Tablet style theirs (#5384)', () => {
    // From All sizes at Desktop's width, as from another size.
    previewSize('desktop');
    expect(getState().styleScope).toBe('base');
    previewSize('wide');
    expect(getState()).toMatchObject({ viewport: 1920, styleScope: 'wide' });
    previewSize('tablet');
    previewSize('wide');
    expect(getState()).toMatchObject({ viewport: 1920, styleScope: 'wide' });
    previewSize('phone');
    previewSize('wide');
    expect(getState()).toMatchObject({ viewport: 1920, styleScope: 'wide' });
    // Desktop from there goes back to All sizes, as it does from any other size.
    previewSize('desktop');
    expect(getState()).toMatchObject({ viewport: 1280, styleScope: 'base' });
    setState({ styleScope: 'cq-medium' });
    previewSize('wide');
    expect(getState().styleScope).toBe('cq-medium');
  });

  it('moves from Desktop alone to Wide alone at Wide desktop, and Desktop alone back to its own width', () => {
    previewSize('desktop');
    setState({ styleScope: 'desktop' });
    previewSize('wide');
    expect(getState()).toMatchObject({ viewport: 1920, styleScope: 'wide' });
    previewSize('wide');
    expect(getState()).toMatchObject({ viewport: 1920, styleScope: 'wide' });
    // Desktop alone chosen in the Style section at Wide desktop's width shows Desktop's width: 1920px is in Wide.
    setState({ styleScope: 'base' });
    setState({ styleScope: 'desktop' });
    expect(getState().viewport).toBe(1280);
    // Wide alone chosen at Desktop's width shows Wide desktop's.
    setState({ styleScope: 'wide' });
    expect(getState().viewport).toBe(1920);
  });

  it('chooses the same in Preview, so the order of Preview, a size and Edit never decides what is styled', () => {
    setState({ mode: 'preview' });
    previewSize('phone');
    setState({ mode: 'edit' });
    expect(getState()).toMatchObject({ viewport: 390, styleScope: 'phone' });
  });
});

describe('the selection at a size chosen', () => {
  it('is shown again when a size chosen in Edit reflows the page, never in Preview or at the width already shown', () => {
    const before = getState().showSelection;
    previewSize('phone');
    expect(getState().showSelection).toBe(before + 1);
    previewSize('phone');
    expect(getState().showSelection).toBe(before + 1);
    setState({ mode: 'preview' });
    previewSize('tablet');
    expect(getState().showSelection).toBe(before + 1);
    setState({ mode: 'edit', selection: null });
    previewSize('desktop');
    expect(getState().showSelection).toBe(before + 1);
  });
});

describe('one size styled and the canvas width', () => {
  it('moves the canvas to a size chosen in the Style section, unless it already shows it', () => {
    setState({ styleScope: 'tablet' });
    expect(getState().viewport).toBe(834);
    setState({ viewport: 900 });
    setState({ styleScope: 'phone' });
    expect(getState().viewport).toBe(390);
    setState({ styleScope: 'tablet', viewport: 1000 });
    setState({ styleScope: 'tablet' });
    expect(getState().viewport).toBe(1000);
  });

  it('follows a width set any other way, and never moves All sizes', () => {
    setState({ styleScope: 'tablet' });
    setState({ viewport: 700 });
    expect(getState().styleScope).toBe('phone');
    setState({ viewport: 1100 });
    expect(getState().styleScope).toBe('base');
    setState({ viewport: 390 });
    expect(getState().styleScope).toBe('base');
  });
});

describe('a scope the canvas cannot show', () => {
  it('goes back to All sizes on another selection, or none; Phone and Tablet stay', () => {
    setState({ styleScope: 'desktop' });
    setState({ selection: ref('a') });
    expect(getState().styleScope).toBe('desktop');
    setState({ selection: ref('b') });
    expect(getState().styleScope).toBe('base');

    setState({ styleScope: 'cq-wide' });
    setState({ selection: null });
    expect(getState().styleScope).toBe('base');

    setState({ selection: ref('c') });
    previewSize('tablet');
    setState({ selection: ref('d') });
    expect(getState()).toMatchObject({ viewport: 834, styleScope: 'tablet' });
  });

  it('goes back to All sizes on another page', () => {
    setState({ styleScope: 'cq-medium' });
    setState({ pageId: 'pg_about' });
    expect(getState().styleScope).toBe('base');
  });
});
