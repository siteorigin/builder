/**
 * siteorigin://open links in the editor (#4578): a prompt the main process offers again is taken once, and one that
 * can't be asked about now (refused, over an open dialog, while a project is being opened) is set aside with a word
 * and answered so, never kept to come up later. A confirmed link's folder opens on the screen on show.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeepLinkPrompt } from '../../src/shared/deep-link';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const STORE = '../../src/renderer/src/store';
const UI = '../../src/renderer/src/components/ui';
const LINKS = '../../src/renderer/src/lib/deep-links';

interface Links {
  linkPrompt(): DeepLinkPrompt | null;
  watchLinkPrompt(fn: () => void): () => void;
  endLinkPrompt(id: number): void;
  takeLinkPrompt(prompt: DeepLinkPrompt): void;
  registerLinkOpener(opener: { busy: () => boolean; open: (dir: string, page?: string) => void }): () => void;
  openLinked(dir: string, page?: string): void;
}
let links: Links;
let getState: () => { toasts: { text: string; kind: string }[] };
let setState: (patch: Record<string, unknown>) => void;
let openDialogs: unknown[];
const answers = vi.fn(async () => ({ ok: false }));

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', {
    builder: { platform: 'darwin', app: { answerDeepLink: answers }, on: () => () => undefined },
    addEventListener: () => {},
    removeEventListener: () => {}
  });
  ({ getState, setState } = await import(/* @vite-ignore */ STORE));
  ({ openDialogs } = await import(/* @vite-ignore */ UI));
  links = await import(/* @vite-ignore */ LINKS);
});

let nextId = 100;
const folder = (): DeepLinkPrompt => ({ id: ++nextId, kind: 'folder', folder: '/Users/sam/bakery' });
let offOpener: () => void = () => undefined;
const opened: Array<[string, string | undefined]> = [];
let busy = false;

beforeEach(() => {
  setState({ leaving: false, toasts: [] });
  answers.mockClear();
  opened.length = 0;
  busy = false;
  offOpener = links.registerLinkOpener({ busy: () => busy, open: (dir, page) => void opened.push([dir, page]) });
});
afterEach(() => {
  const shown = links.linkPrompt();
  if (shown) links.endLinkPrompt(shown.id);
  offOpener();
  openDialogs.splice(0);
});

describe('a link’s prompt in the editor', () => {
  it('is shown once, however often the main process offers it', () => {
    const seen: Array<DeepLinkPrompt | null> = [];
    const off = links.watchLinkPrompt(() => seen.push(links.linkPrompt()));
    const p = folder();
    links.takeLinkPrompt(p);
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toEqual(p);
    expect(seen).toEqual([p]);
    links.endLinkPrompt(p.id);
    // Offered again after it was answered (a re-offer that crossed the answer): still not shown again.
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toBeNull();
    // Nor once a later one has been and gone.
    const q = folder();
    links.takeLinkPrompt(q);
    links.endLinkPrompt(q.id);
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toBeNull();
    off();
    expect(answers).not.toHaveBeenCalled();
  });

  it('says why a refused link opened nothing, and answers it set aside', () => {
    links.takeLinkPrompt({ id: ++nextId, kind: 'refused', reason: 'The link’s branch is not a branch name Git takes.' });
    expect(links.linkPrompt()).toBeNull();
    expect(getState().toasts.at(-1)).toMatchObject({
      text: 'This siteorigin:// link can’t be opened. The link’s branch is not a branch name Git takes.',
      kind: 'error'
    });
    expect(answers).toHaveBeenCalledWith(nextId, 'dismiss');
  });

  it('says why a refused link opened nothing even over an open dialog', () => {
    openDialogs.push({});
    links.takeLinkPrompt({ id: ++nextId, kind: 'refused', reason: 'The link has "x", which it cannot have.' });
    expect(getState().toasts.at(-1)?.text).toBe('This siteorigin:// link can’t be opened. The link has "x", which it cannot have.');
    expect(answers.mock.calls).toEqual([[nextId, 'dismiss']]);
  });

  it('is set aside while the project is being closed to leave', () => {
    setState({ leaving: true });
    const p = folder();
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toBeNull();
    expect(answers).toHaveBeenCalledWith(p.id, 'dismiss');
  });

  it('is set aside when no screen can open its folder', () => {
    offOpener();
    const p = folder();
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toBeNull();
    expect(answers).toHaveBeenCalledWith(p.id, 'dismiss');
  });

  it('is set aside, never held for later, while a dialog is open', () => {
    openDialogs.push({});
    const p = folder();
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toBeNull();
    expect(getState().toasts.at(-1)?.text).toBe('Close the open dialog first, then open the link again.');
    expect(answers).toHaveBeenCalledWith(p.id, 'dismiss');
  });

  it('is set aside while the screen is opening a project of its own', () => {
    busy = true;
    const p = folder();
    links.takeLinkPrompt(p);
    expect(links.linkPrompt()).toBeNull();
    expect(getState().toasts.at(-1)?.text).toBe('Another project is being opened. Open the link again once it has.');
    expect(answers).toHaveBeenCalledWith(p.id, 'dismiss');
  });

  it('opens a confirmed link’s folder on the screen on show, with its page', () => {
    links.openLinked('/Users/sam/SiteOrigin/bakery', '/about/');
    links.openLinked('/Users/sam/SiteOrigin/mill', undefined);
    expect(opened).toEqual([
      ['/Users/sam/SiteOrigin/bakery', '/about/'],
      ['/Users/sam/SiteOrigin/mill', undefined]
    ]);
    // A screen gone, or busy with an open of its own: the folder is named, to open by hand.
    busy = true;
    links.openLinked('/Users/sam/SiteOrigin/bakery', undefined);
    expect(opened).toHaveLength(2);
    expect(getState().toasts.at(-1)?.text).toContain('/Users/sam/SiteOrigin/bakery is ready');
  });
});
