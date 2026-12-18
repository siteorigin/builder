/**
 * The preview server's full reloads, asked of the editor first (#6937, src/runtime/bridge/reload-hold.js): a page whose
 * address has changed is left as it is while the editor takes the frame to the new one, rather than loaded again at an
 * address the site no longer has. Vite's client reads the payload after the listeners have run: an .html path that is
 * not the page's own is what stops it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ asksToReload: true, sent: [] as Array<{ type: string; payload: unknown }> }));
vi.mock('../../src/runtime/bridge/state.js', () => ({
  get asksToReload() {
    return bridge.asksToReload;
  }
}));
vi.mock('../../src/runtime/bridge/dom.js', () => ({
  send: (type: string, payload: unknown) => void bridge.sent.push({ type, payload })
}));
vi.mock('../../src/runtime/bridge/navigation.js', () => ({ shownPath: () => '/blog/opening-the-kiln/' }));

type Hold = {
  holdReload(payload: unknown): void;
  holdUpdate(payload: unknown): void;
  answerReload(keep: boolean | null): void;
  leavePage(): void;
  missedReload(): boolean;
};
let hold: Hold;
const reload = vi.fn();
/** Where the page is, as Vite's client reads it. */
const PAGE = '/blog/opening-the-kiln/';
/** A full reload from the server; whether Vite's client then reloads the page itself (its own rule, at base "/"). */
const fullReload = (path?: string) => {
  const payload: { type: string; path?: string } = { type: 'full-reload', ...(path ? { path } : {}) };
  hold.holdReload(payload);
  if (!payload.path?.endsWith('.html')) return true;
  return payload.path === PAGE || payload.path === '/index.html' || `${PAGE}index.html` === payload.path;
};
const asks = () => bridge.sent.length;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal('location', { reload });
  reload.mockClear();
  bridge.asksToReload = true;
  bridge.sent.length = 0;
  // @ts-expect-error A plain script of the bridge's, with no types of its own.
  hold = (await import('../../src/runtime/bridge/reload-hold.js')) as Hold;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a full reload of a page the editor shows', () => {
  it('is asked about once, and happens when the editor says so', () => {
    expect(fullReload('*')).toBe(false);
    expect(bridge.sent).toEqual([{ type: 'reloadHeld', payload: { path: PAGE } }]);
    expect(reload).not.toHaveBeenCalled();
    hold.answerReload(false);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
    // An answer to nothing asked, or given twice, does nothing.
    hold.answerReload(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is asked about again when another reload overtook the answer, or the answer was about a page since left', () => {
    fullReload();
    expect(fullReload()).toBe(false);
    expect(asks()).toBe(1);
    // Said before the editor heard of the second change, which may be the address.
    hold.answerReload(false);
    expect(reload).not.toHaveBeenCalled();
    expect(asks()).toBe(2);
    hold.answerReload(null);
    expect(asks()).toBe(3);
    hold.answerReload(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(asks()).toBe(3);
  });

  it('is left out while the editor takes the frame elsewhere, and asked about again at the next', () => {
    fullReload();
    expect(hold.missedReload()).toBe(true);
    hold.answerReload(true);
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    // Out of date from here: the page after it is opened in full.
    expect(hold.missedReload()).toBe(true);
    expect(fullReload()).toBe(false);
    expect(bridge.sent).toHaveLength(2);
    hold.answerReload(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('happens by itself when the editor never answers', () => {
    fullReload();
    vi.advanceTimersByTime(7_900);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reaches a page another frame is taking the place of, nor do updates', () => {
    fullReload();
    hold.leavePage();
    // Asked before the handoff, and answered by nobody since.
    vi.advanceTimersByTime(60_000);
    expect(fullReload()).toBe(false);
    expect(bridge.sent).toHaveLength(1);
    const update = { type: 'update', updates: [{ type: 'js-update', path: '/src/routes/+layout.svelte' }] };
    hold.holdUpdate(update);
    expect(update.updates).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('leaves updates of a page that is not being left alone', () => {
    const update = { type: 'update', updates: [{ type: 'js-update', path: '/src/routes/+layout.svelte' }] };
    hold.holdUpdate(update);
    expect(update.updates).toHaveLength(1);
  });

  it('is Vite’s own in a frame with nobody to ask, and for a single HTML file', () => {
    expect(hold.missedReload()).toBe(false);
    const file = { type: 'full-reload', path: '/about.html' };
    hold.holdReload(file);
    expect(file.path).toBe('/about.html');
    bridge.asksToReload = false;
    expect(fullReload()).toBe(true);
    expect(bridge.sent).toEqual([]);
  });
});
