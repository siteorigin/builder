import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef } from '@shared/types';
// Like the other editor tests, load the renderer outside the Node type check.
const path = '../../src/renderer/src/lib/insert-focus';
const { focusInserted } = (await import(/* @vite-ignore */ path)) as { focusInserted: (selection: ElementRef) => void };

const ref: ElementRef = { owner: { kind: 'page', id: 'home' }, nodeId: 'testimonials', instancePath: [] };
const dock = { leftTab: null, rightTab: 'inspect', dockOpen: true, modal: null, selection: ref };
const current = vi.fn((): Record<string, unknown> => dock);
const focus = vi.fn((_ms: number | undefined, _wanted: () => boolean) => undefined);
vi.mock('../../src/renderer/src/store', () => ({ getState: () => current() }));
vi.mock('../../src/renderer/src/lib/inspector-focus', () => ({
  focusInspector: (ms: number | undefined, wanted: () => boolean) => focus(ms, wanted)
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('keyboard focus after inserting a section', () => {
  it('keeps the open search and a deliberately hidden Inspector alone', () => {
    current.mockReturnValueOnce({ ...dock, leftTab: 'insert' });
    focusInserted(ref);
    current.mockReturnValueOnce({ ...dock, dockOpen: false });
    focusInserted(ref);
    expect(focus).not.toHaveBeenCalled();
  });

  it('follows the new selection only while the closed Insert panel still has focus on its rail button', () => {
    const matches = vi.fn(() => true);
    vi.stubGlobal('document', { activeElement: { matches } });
    focusInserted(ref);
    const wanted = focus.mock.calls[0][1];
    expect(wanted()).toBe(true);
    current.mockReturnValueOnce({ ...dock, selection: null });
    expect(wanted()).toBe(false);
    current.mockReturnValueOnce({ ...dock, modal: { kind: 'settings' } });
    expect(wanted()).toBe(false);
    matches.mockReturnValue(false);
    expect(wanted()).toBe(false);
  });
});
