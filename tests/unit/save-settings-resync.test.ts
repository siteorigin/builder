/**
 * A settings change main could not write may still be held in its memory: the composer then names main's provider,
 * model and local server, so its next message is not refused for naming a server main no longer sends to (#2251).
 */
import { describe, expect, it, vi } from 'vitest';

const shownLocal = { baseURL: 'http://127.0.0.1:8080/v1', allowRemote: true, toolMode: 'auto', contextWindow: null, modelsByServer: {} };
const held = {
  gitSnapshots: true,
  ai: {
    provider: 'local',
    models: { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-5', local: 'qwen' },
    routing: 'automatic',
    frontier: 'anthropic',
    local: { ...shownLocal, baseURL: 'http://10.0.0.5:8080/v1', allowRemote: false }
  }
};
vi.stubGlobal('window', {
  builder: {
    platform: 'test',
    app: { setSettings: async () => Promise.reject(new Error('disk full')), getSettings: async () => held },
    ai: { providers: async () => [] }
  }
});

const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  saveSettings: (patch: object) => Promise<unknown>;
  getState: () => {
    settings: { gitSnapshots: boolean; ai: { provider: string; routing: string; frontier: string | null; local: typeof shownLocal } };
  };
  setState: (s: object) => void;
};

describe('a settings save that fails', () => {
  it('takes the local server main holds, along with the provider and model', async () => {
    store.setState({
      settings: {
        gitSnapshots: false,
        ai: {
          provider: 'openai',
          models: { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-5', local: '' },
          routing: 'fixed',
          frontier: null,
          local: shownLocal
        }
      }
    });
    await expect(store.saveSettings({ ai: { local: { baseURL: 'http://10.0.0.5:8080/v1' } } })).rejects.toThrow('disk full');
    const { ai } = store.getState().settings;
    expect(ai.provider).toBe('local');
    expect(ai).toMatchObject({ models: held.ai.models });
    expect(ai.local.baseURL).toBe('http://10.0.0.5:8080/v1');
    // Whether a request may go to a paid frontier model is what main holds too (#3866).
    expect(ai).toMatchObject({ routing: 'automatic', frontier: 'anthropic' });
    // So is where main saves the next version (#4218).
    expect(store.getState().settings.gitSnapshots).toBe(true);
    // The rest still shows what Settings showed.
    expect(ai.local.allowRemote).toBe(true);
  });

  it('shows where main saves the next version when the Git snapshots change itself could not be written', async () => {
    for (const next of [false, true]) {
      held.gitSnapshots = next;
      store.setState({ settings: { ...store.getState().settings, gitSnapshots: !next } });
      await expect(store.saveSettings({ gitSnapshots: next })).rejects.toThrow('disk full');
      expect(store.getState().settings.gitSnapshots).toBe(next);
    }
  });
});
