import { describe, expect, it } from 'vitest';
import { previewBrowserUrl } from '../../src/renderer/src/lib/open-in-browser';

describe('previewBrowserUrl (#3775)', () => {
  it('joins the preview server with the page shown, query and fragment kept', () => {
    expect(previewBrowserUrl('http://127.0.0.1:5173', '/about?x=1#team')).toBe('http://127.0.0.1:5173/about?x=1#team');
    expect(previewBrowserUrl('http://127.0.0.1:5173/', '/')).toBe('http://127.0.0.1:5173/');
  });
  it('falls back to the home page for an empty address and to nothing without a running preview', () => {
    expect(previewBrowserUrl('http://127.0.0.1:5173', '')).toBe('http://127.0.0.1:5173/');
    expect(previewBrowserUrl(null, '/about')).toBeNull();
  });
});
