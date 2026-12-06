/**
 * Local settings still as a first run left them (#3769): Settings calls a server that doesn't answer there Not set up,
 * not Not answering, since nobody has set one up yet.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCAL_SETTINGS, localUntouched } from '@shared/local';

describe('local settings a first run left untouched (#3769)', () => {
  it('are the defaults, however the default address is written', () => {
    expect(localUntouched(DEFAULT_LOCAL_SETTINGS)).toBe(true);
    expect(localUntouched({ ...DEFAULT_LOCAL_SETTINGS, baseURL: 'http://127.0.0.1:8080/v1/' })).toBe(true);
  });

  it('are not once anything about the server was chosen', () => {
    const d = DEFAULT_LOCAL_SETTINGS;
    expect(localUntouched({ ...d, baseURL: 'http://127.0.0.1:11434/v1' })).toBe(false);
    expect(localUntouched({ ...d, toolMode: 'native' })).toBe(false);
    expect(localUntouched({ ...d, allowRemote: true })).toBe(false);
    expect(localUntouched({ ...d, contextWindow: 8192 })).toBe(false);
    expect(localUntouched({ ...d, modelsByServer: { 'http://127.0.0.1:8080/v1': 'qwen' } })).toBe(false);
    // A model chosen on another server says nothing about this one.
    expect(localUntouched({ ...d, modelsByServer: { 'http://127.0.0.1:11434/v1': 'qwen' } })).toBe(true);
  });
});
