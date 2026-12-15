/**
 * Where a frame inside the editor may go (src/main/app/window.ts): only to the preview the canvas shows. With no project
 * of this computer's open, that is the host's preview in a live session this app is a guest in (#766), for as long as
 * the guest is in it: a canvas would otherwise stay blank, every navigation to the guest's loopback server refused.
 */
import { describe, expect, it } from 'vitest';
import { canvasPreviewUrl, leavesComponentPreview, previewNavigationAllowed, type FrameView } from '../../src/main/player-frames';

const remote = (url: string | null) => ({ previewAccess: url ? { url } : null });

describe('the canvas’s preview', () => {
  it('is the open project’s preview server once it is ready', () => {
    expect(canvasPreviewUrl({ status: { state: 'ready', url: 'http://127.0.0.1:5173' } }, remote(null))).toBe('http://127.0.0.1:5173');
    expect(canvasPreviewUrl({ status: { state: 'starting' } }, remote(null))).toBeNull();
  });

  it('is the host’s preview, on this computer’s loopback server, while this app is a guest with no project open', () => {
    const shell = remote('http://127.0.0.1:4555');
    const url = canvasPreviewUrl(null, shell);
    expect(url).toBe('http://127.0.0.1:4555');
    expect(previewNavigationAllowed('http://127.0.0.1:4555/about/?tab=1', url)).toBe(true);
    // Another port on the same address is another server.
    expect(previewNavigationAllowed('http://127.0.0.1:45550/', url)).toBe(false);
    expect(previewNavigationAllowed('https://example.com/', url)).toBe(false);
    // Left: the same address is refused from then on.
    shell.previewAccess = null;
    expect(previewNavigationAllowed('http://127.0.0.1:4555/', canvasPreviewUrl(null, shell))).toBe(false);
  });

  it('always lets a frame go blank', () => {
    expect(previewNavigationAllowed('about:blank', null)).toBe(true);
  });
});

describe('Component Studio’s frame (#2206)', () => {
  const DEV = 'http://127.0.0.1:5173';
  const AT = `${DEV}/__siteorigin/component/abcdefabcdefabcdef/`;
  const editor: FrameView = { url: 'file:///editor.html', parent: null };
  const framed = (url: string, parent: FrameView = editor): FrameView => ({ url, parent });
  const studio = framed(AT);
  const leaves = (to: string, frame = studio, initiator: FrameView | null = frame, dev: string | null = DEV) =>
    leavesComponentPreview(to, frame, initiator, editor, dev);

  it('never lets its document be replaced, by whatever code asks', () => {
    for (const to of [`${DEV}/`, `${DEV}/api/send`, `${DEV}/robots.txt`, `${AT}?q=1`, 'about:blank', 'https://example.com/'])
      expect(leaves(to), to).toBe(true);
    // A frame the component holds sending it elsewhere, and a navigation no frame owns up to.
    expect(leaves(`${DEV}/`, studio, framed(`${DEV}/inner`, studio))).toBe(true);
    expect(leaves(`${DEV}/`, studio, null)).toBe(true);
  });

  it('lets it load again, and the editor take its frame anywhere', () => {
    expect(leaves(AT)).toBe(false);
    expect(leaves(`${AT}#more`, framed(`${AT}#top`))).toBe(false);
    expect(leaves(`${DEV}/`, studio, editor)).toBe(false);
  });

  it('is only that frame: not a page of the site, a frame inside the preview, or another server’s', () => {
    expect(leaves(`${DEV}/about/`, framed(`${DEV}/`))).toBe(false);
    expect(leaves('https://www.youtube-nocookie.com/embed/x', framed('about:blank', studio))).toBe(false);
    expect(leaves(`${DEV}/`, framed(AT.replace('5173', '5174')))).toBe(false);
    expect(leaves(`${DEV}/`, studio, studio, null)).toBe(false);
  });
});
