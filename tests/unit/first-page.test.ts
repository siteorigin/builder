/**
 * The canvas outlines a project's first page while the preview starts and the page loads, continuing the outline the
 * window showed from the click on the project's card, and hands over to a card for any wait with something to say.
 */
import { describe, expect, it } from 'vitest';
import { outlinesFirstPage, showsKeptPage, type FirstPageWait } from '../../src/renderer/src/lib/first-page';
import type { KeptFrame, KeptPageInfo } from '../../src/shared/kept-page';

const wait = (over: Partial<FirstPageWait>): FirstPageWait => ({
  pending: true,
  runtime: 'starting',
  slow: false,
  frameShown: false,
  frameReady: false,
  onPage: true,
  ...over
});

describe('the outline over a project’s first page', () => {
  it('holds from the preview not started yet, through a fast start, to the page ready', () => {
    expect(outlinesFirstPage(wait({ runtime: 'idle' }))).toBe(true);
    expect(outlinesFirstPage(wait({ runtime: 'starting' }))).toBe(true);
    expect(outlinesFirstPage(wait({ runtime: 'ready', frameShown: true }))).toBe(true);
    expect(outlinesFirstPage(wait({ runtime: 'ready', frameShown: true, frameReady: true }))).toBe(false);
  });

  it('gives way to the card for a start that runs long, setting up the tools, a stop and a preview that cannot run', () => {
    expect(outlinesFirstPage(wait({ runtime: 'starting', slow: true }))).toBe(false);
    // A preview that never begins hands back to its paused card, with Start preview, as a long start does.
    expect(outlinesFirstPage(wait({ runtime: 'idle', slow: true }))).toBe(false);
    expect(outlinesFirstPage(wait({ runtime: 'preparing' }))).toBe(false);
    expect(outlinesFirstPage(wait({ runtime: 'error' }))).toBe(false);
    expect(outlinesFirstPage(wait({ runtime: 'unavailable' }))).toBe(false);
  });

  it('is not drawn over a ready server with no page to load', () => {
    expect(outlinesFirstPage(wait({ runtime: 'ready', frameShown: false }))).toBe(false);
  });

  it('ends once the first page has shown, has failed or is being retried, and when the author moves to Preview, a layout or Studio', () => {
    for (const runtime of ['idle', 'starting', 'ready'] as const) {
      expect(outlinesFirstPage(wait({ runtime, frameShown: true, pending: false }))).toBe(false);
      expect(outlinesFirstPage(wait({ runtime, frameShown: true, onPage: false }))).toBe(false);
    }
  });
});

describe('the page kept from the last opening, in the outline’s place (#1766)', () => {
  const frame: KeptFrame = { pageId: 'home', route: '/', width: 1280, height: 760, scale: 1.5, dpr: 1.5, scheme: 'light' };
  const kept: KeptPageInfo = { ...frame, token: 'a'.repeat(64), pixelWidth: 1920, pixelHeight: 1140 };

  it('is shown for the whole of the wait the outline is, once decoded, and gives way when the page is ready', () => {
    for (const w of [wait({ runtime: 'idle' }), wait({ runtime: 'starting' }), wait({ runtime: 'ready', frameShown: true })])
      expect(showsKeptPage(w, kept, frame, true, '')).toBe(true);
    expect(showsKeptPage(wait({ runtime: 'ready', frameShown: true, frameReady: true }), kept, frame, true, '')).toBe(false);
    // Not decoded yet: the outline until it is.
    expect(showsKeptPage(wait({}), kept, frame, false, '')).toBe(false);
  });

  it('never stands in for a preview that is not coming: a stop, a failure, a long start, a page problem or a retry has its card', () => {
    for (const runtime of ['error', 'unavailable', 'preparing'] as const)
      expect(showsKeptPage(wait({ runtime }), kept, frame, true, '')).toBe(false);
    // A preview stopped, or never begun, hands back to its paused card as a long start does.
    expect(showsKeptPage(wait({ slow: true }), kept, frame, true, '')).toBe(false);
    expect(showsKeptPage(wait({ runtime: 'idle', slow: true }), kept, frame, true, '')).toBe(false);
    expect(showsKeptPage(wait({ pending: false }), kept, frame, true, '')).toBe(false);
    expect(showsKeptPage(wait({ onPage: false }), kept, frame, true, '')).toBe(false);
  });

  it('is not shown with nothing kept, or for a frame it was not taken of', () => {
    expect(showsKeptPage(wait({}), null, frame, true, '')).toBe(false);
    expect(showsKeptPage(wait({}), kept, null, true, '')).toBe(false);
    // Another page, another address, another screen width, a frame of another height (whose screen-tall parts lay out
    // otherwise), another zoom or screen (stretched or squeezed), another scheme.
    for (const now of [
      { pageId: 'about' },
      { route: '/home/' },
      { width: 1024 },
      { height: 700 },
      { scale: 1 },
      { scale: 2 },
      { scale: 1.5, dpr: 1 },
      { scheme: 'dark' as const }
    ])
      expect(showsKeptPage(wait({}), kept, { ...frame, ...now }, true, '')).toBe(false);
    // A picture that is not the size its frame comes to is not drawn either.
    expect(showsKeptPage(wait({}), { ...kept, pixelHeight: 1000 }, frame, true, '')).toBe(false);
  });

  it('is shown only when the element the opening selects again is the one the page had, on its first screen', () => {
    const place = (key: string, fits: boolean): KeptPageInfo => ({ ...kept, place: { key, fits } });
    // Nothing selected then, nothing now; one selected then that showed at the top, the same one now.
    expect(showsKeptPage(wait({}), place('', true), frame, true, '')).toBe(true);
    expect(showsKeptPage(wait({}), place('home/hero', true), frame, true, 'home/hero')).toBe(true);
    // Below the first screen: bringing it into view would move the page away from the picture.
    expect(showsKeptPage(wait({}), place('home/footer', false), frame, true, 'home/footer')).toBe(false);
    // Another element, or one where the record knows of none.
    expect(showsKeptPage(wait({}), place('home/hero', true), frame, true, 'home/other')).toBe(false);
    expect(showsKeptPage(wait({}), place('home/hero', true), frame, true, '')).toBe(false);
    expect(showsKeptPage(wait({}), kept, frame, true, 'home/hero')).toBe(false);
  });
});

describe('a new project’s page as its starter made it, in the outline’s place (#3832)', () => {
  const frame: KeptFrame = { pageId: 'home', route: '/', width: 1280, height: 760, scale: 2, dpr: 2, scheme: 'light' };
  const picture: KeptPageInfo = { ...frame, token: 'b'.repeat(64), pixelWidth: 2560, pixelHeight: 1520 };

  it('stands in from the editor showing: through the setup of the website tools, the start and the page loading', () => {
    for (const w of [
      wait({ runtime: 'idle' }),
      wait({ runtime: 'preparing' }),
      wait({ runtime: 'starting' }),
      wait({ runtime: 'ready', frameShown: true })
    ]) {
      expect(outlinesFirstPage({ ...w, standIn: true })).toBe(true);
      expect(showsKeptPage({ ...w, standIn: true }, picture, frame, true, '')).toBe(true);
    }
    expect(showsKeptPage(wait({ runtime: 'ready', frameShown: true, frameReady: true, standIn: true }), picture, frame, true, '')).toBe(
      false
    );
  });

  it('gives way to the card for a setup or start that runs long, a stop or a failure, as the outline does', () => {
    for (const w of [
      wait({ runtime: 'preparing', slow: true }),
      wait({ runtime: 'starting', slow: true }),
      wait({ runtime: 'error' }),
      wait({ runtime: 'unavailable' }),
      wait({ runtime: 'preparing', onPage: false }),
      wait({ runtime: 'preparing', pending: false })
    ]) {
      expect(outlinesFirstPage({ ...w, standIn: true })).toBe(false);
      expect(showsKeptPage({ ...w, standIn: true }, picture, frame, true, '')).toBe(false);
    }
  });

  it('is not shown for a frame it was not taken of, or with an element selected', () => {
    expect(showsKeptPage(wait({ runtime: 'preparing', standIn: true }), picture, { ...frame, width: 1000 }, true, '')).toBe(false);
    expect(showsKeptPage(wait({ runtime: 'preparing', standIn: true }), picture, frame, true, 'node:hero')).toBe(false);
  });

  it('leaves every other project’s setup to its card', () => {
    expect(outlinesFirstPage(wait({ runtime: 'preparing' }))).toBe(false);
    expect(outlinesFirstPage(wait({ runtime: 'preparing', standIn: false }))).toBe(false);
  });
});
