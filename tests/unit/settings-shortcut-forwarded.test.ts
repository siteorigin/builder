import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type EditorModule = typeof import('../../src/renderer/src/Editor');
type StoreModule = typeof import('../../src/renderer/src/store');
let handleShortcut: EditorModule['handleShortcut'];
let getState: StoreModule['getState'];
let setState: StoreModule['setState'];

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });
  ({ handleShortcut } = await import('../../src/renderer/src/Editor'));
  ({ getState, setState } = await import('../../src/renderer/src/store'));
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
});
