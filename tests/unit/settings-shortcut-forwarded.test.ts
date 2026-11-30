import { forwardedKeyRuns } from '../../src/renderer/src/lib/history';
import { forwardsKey } from '../../src/main/history-keys';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let getState: () => { modal: unknown };
let setState: (patch: Record<string, unknown>) => void;

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState } = await import(/* @vite-ignore */ STORE));
});

describe('Cmd/Ctrl+, forwarded from the preview frame (#2240)', () => {
  beforeEach(() => setState({ modal: null, leaving: false }));

  it('opens Settings and is consumed', () => {
    expect(handleShortcut(',', true, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'settings' });
  });

  it('leaves another open dialog alone', () => {
    setState({ modal: { kind: 'export' } });
    expect(handleShortcut(',', true, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'export' });
  });

  it('ignores the key without the modifier', () => {
    handleShortcut(',', false, false);
    expect(getState().modal).toBeNull();
  });

  it('is passed on by the main process and run from the canvas, in Edit and in Preview', () => {
    const press = (over = {}) => ({ key: ',', code: 'Comma', meta: false, ctrl: false, shift: false, alt: false, ...over });
    expect(forwardsKey(press({ meta: true }), 'Mod+J', true)).toBe(true);
    expect(forwardsKey(press({ ctrl: true }), 'Mod+J', false)).toBe(true);
    expect(forwardsKey(press(), 'Mod+J', true)).toBe(false);
    expect(forwardsKey(press({ meta: true, alt: true }), 'Mod+J', true)).toBe(false);
    expect(forwardsKey(press({ meta: true, shift: true }), 'Mod+J', true)).toBe(false);
    const ctx = { editor: true, mode: 'edit', inlineEdit: false, frameText: true, overlay: false, focus: 'canvas' } as const;
    expect(forwardedKeyRuns(ctx, ',', true)).toBe(true);
    expect(forwardedKeyRuns({ ...ctx, mode: 'preview' }, ',', true)).toBe(true);
  });
});
