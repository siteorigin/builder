/**
 * The state the main process's modules share (src/main/app/state.ts): each value is read as a live import, so what a
 * setter is given is what every reader sees next.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: false } }));

describe('the main process’s shared state', () => {
  it('reads as what each setter was last given', async () => {
    const state: Record<string, unknown> = await import('../../src/main/app/state');
    const setters = Object.keys(state).filter((k) => /^set[A-Z]/.test(k));
    for (const name of ['setWin', 'setQuitState', 'setQuitAccepted', 'setInstallingUpdate', 'setAiFeaturesOn'])
      expect(setters).toContain(name);
    for (const setter of setters) {
      const value = setter[3].toLowerCase() + setter.slice(4);
      for (const next of [{}, {}, null]) {
        (state[setter] as (next: unknown) => void)(next);
        expect(state[value], setter).toBe(next);
      }
    }
  });
});
