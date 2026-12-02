/**
 * #3137: an empty ELECTRON_RENDERER_URL (as the live publish check launches the built app with) means no dev server,
 * so the editor window loads the packaged editor instead of the empty string.
 */
import { describe, expect, it } from 'vitest';
import { devServerUrl, editorAddress, PACKAGED_EDITOR_URL } from '../../src/main/editor-address';

describe('the editor address', () => {
  it('loads the packaged editor when ELECTRON_RENDERER_URL is an empty string', () => {
    expect(devServerUrl(false, '')).toBeUndefined();
    expect(editorAddress(devServerUrl(false, ''))).toBe(PACKAGED_EDITOR_URL);
  });

  it('loads the packaged editor when ELECTRON_RENDERER_URL is unset', () => {
    expect(editorAddress(devServerUrl(false, undefined))).toBe('app://editor/index.html');
  });

  it('loads the dev server in an unpackaged build that names one', () => {
    expect(editorAddress(devServerUrl(false, 'http://localhost:5173/'))).toBe('http://localhost:5173/');
  });

  it('never loads a dev server in a packaged build', () => {
    expect(editorAddress(devServerUrl(true, 'http://localhost:5173/'))).toBe(PACKAGED_EDITOR_URL);
  });
});
