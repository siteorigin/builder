/**
 * The canvas outlines a project's first page while the preview starts and the page loads, continuing the outline the
 * window showed from the click on the project's card, and hands over to a card for any wait with something to say.
 */
import { describe, expect, it } from 'vitest';
import {
  STARTUP_PHASES,
  outlinesFirstPage,
  showsKeptPage,
  startupProgress,
  type FirstPageWait,
  type StartupProgress
} from '../../src/renderer/src/lib/first-page';
import { PREVIEW_START_STEPS, type PreviewStartMark } from '../../src/shared/preview-start';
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

describe('the progress shown over a project’s first page (#4403)', () => {
  const marks = (...steps: PreviewStartMark['step'][]): PreviewStartMark[] => steps.map((step, i) => ({ step, at: 1000 + i * 100 }));
  const phase = (p: StartupProgress | null) => p?.phase ?? null;

  it('is shown for exactly the wait the outline is, the picture standing in for it included', () => {
    for (const w of [
      wait({ runtime: 'idle' }),
      wait({ runtime: 'starting' }),
      wait({ runtime: 'ready', frameShown: true }),
      wait({ runtime: 'preparing', standIn: true })
    ]) {
      expect(outlinesFirstPage(w)).toBe(true);
      expect(startupProgress(w)).not.toBeNull();
    }
  });

  it('says the preview starting through every step its process reports, in the status bar’s words, each further along', () => {
    // A start not spoken for yet (an early start whose process the opening has not taken over): no steps at all.
    expect(startupProgress(wait({ runtime: 'idle' }))).toMatchObject({ phase: 'starting', label: 'Starting preview' });
    expect(startupProgress(wait({ runtime: 'starting' }))).toMatchObject({ phase: 'starting', label: 'Starting preview' });
    expect(startupProgress(wait({ runtime: 'starting' }), [])).toMatchObject({ phase: 'starting', label: 'Starting preview' });
    // Each step its process reports is its own phase, said as the preview starting: the steps pass too quickly to read
    // and name the preview's machinery (the card lists them, once a start runs long).
    for (const step of PREVIEW_START_STEPS)
      expect(startupProgress(wait({ runtime: 'starting' }), marks('process', step))).toMatchObject({
        phase: step,
        label: 'Starting preview'
      });
    // A start that skips a step (natives, off macOS) passes over its place: the same step is as far along either way.
    const skipped = startupProgress(wait({ runtime: 'starting' }), marks('process', 'loading'));
    const natives = startupProgress(wait({ runtime: 'starting' }), marks('process', 'natives'));
    expect(skipped!.done).toBeGreaterThan(natives!.done);
    expect(skipped!.done).toBe(startupProgress(wait({ runtime: 'starting' }), marks('process', 'natives', 'loading'))!.done);
    // Steps belong to a start: a preview not started yet, or a ready one, never reads them.
    expect(phase(startupProgress(wait({ runtime: 'idle' }), marks('process', 'loading')))).toBe('starting');
    expect(phase(startupProgress(wait({ runtime: 'ready', frameShown: true }), marks('process')))).toBe('opening');
  });

  it('says the page opening as the preview starting while the picture kept of it stands in, as the status bar does (#1766)', () => {
    expect(startupProgress(wait({ runtime: 'ready', frameShown: true }), undefined, true)).toMatchObject({
      phase: 'opening',
      label: 'Starting preview'
    });
    expect(startupProgress(wait({ runtime: 'starting' }), marks('process'), true)).toMatchObject({ label: 'Starting preview' });
  });

  it('says a new project’s website tools are being set up while its starter’s page stands in (#3832)', () => {
    expect(startupProgress(wait({ runtime: 'preparing', standIn: true }))).toMatchObject({
      phase: 'setup',
      label: 'Setting up website tools'
    });
  });

  it('opens the page once the frame has it, until the page is ready', () => {
    expect(startupProgress(wait({ runtime: 'ready', frameShown: true }))).toMatchObject({ phase: 'opening', label: 'Opening page' });
    expect(startupProgress(wait({ runtime: 'ready', frameShown: true, frameReady: true }))).toBeNull();
    // A ready server with no page given to the frame yet is no wait the canvas outlines.
    expect(startupProgress(wait({ runtime: 'ready', frameShown: false }))).toBeNull();
  });

  it('moves only forward through a wait, from the preview not asked for yet to the page opening, short of done', () => {
    // In the order a new project's wait passes through them: the preview not asked for yet, its website tools set up,
    // the start before its process speaks, each step, then the page opening.
    const sequence = [
      startupProgress(wait({ runtime: 'idle' })),
      startupProgress(wait({ runtime: 'preparing', standIn: true })),
      startupProgress(wait({ runtime: 'starting' })),
      ...PREVIEW_START_STEPS.map((_, i) => startupProgress(wait({ runtime: 'starting' }), marks(...PREVIEW_START_STEPS.slice(0, i + 1)))),
      startupProgress(wait({ runtime: 'ready', frameShown: true }))
    ];
    expect(sequence.slice(1).map(phase)).toEqual([...STARTUP_PHASES]);
    const done = sequence.map((p) => p!.done);
    for (let i = 1; i < done.length; i++) expect(done[i]).toBeGreaterThan(done[i - 1]);
    expect(done[0]).toBeGreaterThan(0);
    expect(done.at(-1)).toBeLessThan(1);
  });

  it('gives way to the card for a wait with something to say, and is gone once the wait is no longer pending or on the page', () => {
    for (const w of [
      wait({ runtime: 'starting', slow: true }),
      wait({ runtime: 'idle', slow: true }),
      wait({ runtime: 'preparing', standIn: true, slow: true }),
      wait({ runtime: 'error' }),
      wait({ runtime: 'error', standIn: true }),
      wait({ runtime: 'unavailable' }),
      // Setting up the tools for a project with no picture standing in has its card.
      wait({ runtime: 'preparing' }),
      // A retry, a page problem, the first page already shown, or a project followed from another computer (Canvas
      // `pending`), and Preview, a layout or Studio (`onPage`).
      wait({ runtime: 'ready', frameShown: true, pending: false }),
      wait({ runtime: 'starting', pending: false }),
      wait({ runtime: 'starting', onPage: false }),
      wait({ runtime: 'ready', frameShown: true, onPage: false })
    ])
      expect(startupProgress(w, marks('process'))).toBeNull();
  });
});
