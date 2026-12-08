// Component Studio's board (#3465): every option of one variant axis side by side, each frame the studio's own
// preview request at that option, capped, and choosing one returns to editing it.
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '@shared/types';
import {
  NEW_STUDIO,
  STUDIO_BOARD_MAX,
  STUDIO_GRID_MAX,
  STUDIO_BOARD_GROW_MAX,
  STUDIO_BOARD_GROW_FLOOR,
  studioBoardFrameHeight,
  studioBoardMeasured,
  type StudioBoardMeasure,
  STUDIO_BOARD_GROW_STEPS,
  STUDIO_BOARD_GROW_TIMES,
  studioSurround,
  boardSurround,
  studioBoard,
  studioBoardAcross,
  studioBoardChoice,
  studioSpec,
  type StudioView
} from '@shared/studio';
import { previewSurround } from '@shared/component-preview';
import { servicesGrid } from './fixtures/component-studio-designs';

/** The services grid with a Tone axis of `n` options (the first the default) and a second, Size, axis. */
function withOptions(n: number): ComponentDefinition {
  const def = servicesGrid();
  const options = Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${i}`, { label: `Option ${i}` }]));
  return {
    ...def,
    variantAxes: {
      tone: { label: 'Tone', default: 'o0', options },
      size: { label: 'Size', default: 'md', options: { md: { label: 'Medium' }, lg: { label: 'Large' } } }
    }
  };
}

describe('Component Studio: the board of a variant axis', () => {
  it('is closed until an axis is named, and once that axis is gone', () => {
    const def = withOptions(3);
    expect(studioBoard(def, NEW_STUDIO)).toBeNull();
    expect(studioBoard(def, { ...NEW_STUDIO, board: 'gone' })).toBeNull();
  });

  it('shows each option in its own frame, sharing everything else the studio shows', () => {
    const def = withOptions(3);
    const view = { ...NEW_STUDIO, sample: 'long' as const, variants: { size: 'lg', tone: 'o2' }, board: 'tone' };
    const board = studioBoard(def, view)!;
    expect(board.axis).toBe('tone');
    expect(board.label).toBe('Tone');
    expect(board.hidden).toBe(0);
    expect(board.frames.map((f) => [f.option, f.label, f.current])).toEqual([
      ['o0', 'Option 0', false],
      ['o1', 'Option 1', false],
      ['o2', 'Option 2', true]
    ]);
    // The frames differ in the board's option alone: the other axis and the sample content go with every one.
    const sample = studioSpec(def, view).props;
    expect(sample).toBeDefined();
    for (const f of board.frames) {
      expect(f.spec.definitionId).toBe(def.id);
      expect(f.spec.props).toEqual(sample);
      expect(f.spec.variants?.size).toBe('lg');
    }
    // Every frame is the studio's own request at its option, whatever else the view holds.
    board.frames.forEach((f) => expect(f.spec).toStrictEqual(studioSpec(def, { ...view, variants: { ...view.variants, tone: f.option } })));
    // The default option is left out of the request, as the studio's own preview leaves it out.
    expect(board.frames[0].spec.variants).toEqual({ size: 'lg' });
    expect(board.frames[1].spec.variants).toEqual({ size: 'lg', tone: 'o1' });
  });

  it('caps the frames and counts the options left out', () => {
    const def = withOptions(STUDIO_BOARD_MAX + 3);
    const board = studioBoard(def, { ...NEW_STUDIO, board: 'tone' })!;
    expect(STUDIO_BOARD_MAX).toBe(6);
    expect(board.frames).toHaveLength(STUDIO_BOARD_MAX);
    expect(board.hidden).toBe(3);
    expect(board.frames.map((f) => f.option)).toEqual(Array.from({ length: STUDIO_BOARD_MAX }, (_, i) => `o${i}`));
    expect([board.page, board.pages, board.from, board.to, board.total, board.pinned]).toEqual([0, 2, 1, 6, 9, false]);
  });

  it('opens on the run of options holding the one the canvas shows, and pages through the rest', () => {
    const def = withOptions(STUDIO_BOARD_MAX + 3);
    const view = { ...NEW_STUDIO, board: 'tone', variants: { tone: 'o8' } };
    const opened = studioBoard(def, view)!;
    expect(opened.frames.map((f) => f.option)).toEqual(['o6', 'o7', 'o8']);
    expect([opened.page, opened.from, opened.to, opened.hidden, opened.pinned]).toEqual([1, 7, 9, 6, false]);
    // Another run keeps the option on the canvas, after its own options.
    const first = studioBoard(def, { ...view, boardPage: 0 })!;
    expect(first.frames.map((f) => f.option)).toEqual(['o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o8']);
    expect(first.frames.map((f) => f.current)).toEqual([false, false, false, false, false, false, true]);
    expect([first.page, first.from, first.to, first.hidden, first.pinned]).toEqual([0, 1, 6, 2, true]);
    // A run past the end is the last one.
    expect(studioBoard(def, { ...view, boardPage: 9 })!.page).toBe(1);
  });

  it('gives each frame its own option while a look on that axis is styled, and keeps a look styled on another', () => {
    const def = withOptions(3);
    const board = studioBoard(def, { ...NEW_STUDIO, board: 'tone' }, { definitionId: def.id, axis: 'tone', variant: 'o1' })!;
    expect(board.frames.map((f) => f.spec.variants?.tone ?? 'o0')).toEqual(['o0', 'o1', 'o2']);
    // The look styled is the one the studio shows, so its frame is the current one.
    expect(board.frames.map((f) => f.current)).toEqual([false, true, false]);
    const other = studioBoard(def, { ...NEW_STUDIO, board: 'tone' }, { definitionId: def.id, axis: 'size', variant: 'lg' })!;
    expect(other.frames.every((f) => f.spec.variants?.size === 'lg')).toBe(true);
  });

  it('returns to editing the chosen option, with the board closed', () => {
    const view = { ...NEW_STUDIO, variants: { size: 'lg' }, board: 'tone' };
    expect(studioBoardChoice(view, 'tone', 'o2')).toStrictEqual({ variants: { size: 'lg', tone: 'o2' }, board: undefined });
    expect(studioBoardChoice({ ...view, variants: { tone: 'o2' } }, 'tone', 'o0')).toStrictEqual({
      variants: { tone: 'o0' },
      board: undefined
    });
  });
});

/**
 * The services grid with a Tone axis of `tones` options, a Size axis of `sizes` and a Shape axis of two (the first of
 * each the default).
 */
function withAxes(tones: number, sizes: number): ComponentDefinition {
  const def = servicesGrid();
  const opts = (prefix: string, n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}`, { label: `${prefix.toUpperCase()} ${i}` }]));
  return {
    ...def,
    variantAxes: {
      tone: { label: 'Tone', default: 't0', options: opts('t', tones) },
      size: { label: 'Size', default: 's0', options: opts('s', sizes) },
      shape: { label: 'Shape', default: 'h0', options: opts('h', 2) }
    }
  };
}

describe('Component Studio: the board as a grid of two axes (#4534)', () => {
  it('shows a frame for each pair of options, row by row, each the studio’s own request at both', () => {
    const def = withAxes(3, 2);
    // A third variant off its default goes with every frame.
    const view: StudioView = {
      ...NEW_STUDIO,
      sample: 'long',
      variants: { tone: 't1', size: 's1', shape: 'h1' },
      board: 'tone',
      boardAcross: 'size'
    };
    const board = studioBoard(def, view)!;
    expect(board.grid).toMatchObject({ axis: 'size', label: 'Size', hiddenRows: 0, hiddenColumns: 0 });
    expect(board.grid!.rows.map((r) => [r.option, r.current])).toEqual([
      ['t0', false],
      ['t1', true],
      ['t2', false]
    ]);
    expect(board.grid!.columns.map((c) => [c.option, c.label, c.current])).toEqual([
      ['s0', 'S 0', false],
      ['s1', 'S 1', true]
    ]);
    expect(board.frames.map((f) => [f.option, f.across, f.current])).toEqual([
      ['t0', 's0', false],
      ['t0', 's1', false],
      ['t1', 's0', false],
      ['t1', 's1', true],
      ['t2', 's0', false],
      ['t2', 's1', false]
    ]);
    board.frames.forEach((f) =>
      expect(f.spec).toStrictEqual(studioSpec(def, { ...view, variants: { tone: f.option, size: f.across!, shape: 'h1' } }))
    );
    expect(board.frames.every((f) => f.spec.variants?.shape === 'h1')).toBe(true);
    expect([board.hidden, board.total, board.pages, board.pinned]).toEqual([0, 6, 1, false]);
  });

  it('bounds each axis, keeping the options the studio shows and counting what it leaves out', () => {
    const def = withAxes(7, 5);
    const view: StudioView = { ...NEW_STUDIO, variants: { tone: 't6', size: 's0' }, board: 'tone', boardAcross: 'size' };
    expect(STUDIO_GRID_MAX).toBe(3);
    // Both options shown are past the bound, the one across from the look styled on it.
    const board = studioBoard(def, view, { definitionId: def.id, axis: 'size', variant: 's4' })!;
    expect(board.grid!.rows.map((r) => r.option)).toEqual(['t0', 't1', 't6']);
    expect(board.grid!.columns.map((c) => c.option)).toEqual(['s0', 's1', 's4']);
    expect(board.frames).toHaveLength(STUDIO_GRID_MAX * STUDIO_GRID_MAX);
    expect([board.grid!.hiddenRows, board.grid!.hiddenColumns, board.hidden, board.total]).toEqual([4, 2, 35 - 9, 35]);
    expect(board.frames.filter((f) => f.current).map((f) => [f.option, f.across])).toEqual([['t6', 's4']]);
    // Within the bound, the axis's first options in its order.
    const first = studioBoard(def, { ...view, variants: { tone: 't1', size: 's2' } })!;
    expect(first.grid!.rows.map((r) => r.option)).toEqual(['t0', 't1', 't2']);
    expect(first.grid!.columns.map((c) => c.option)).toEqual(['s0', 's1', 's2']);
    // One axis past the bound and the other within it: only that one is cut, and the pairs it leaves out counted.
    const tall = studioBoard(withAxes(7, 2), { ...view, variants: { tone: 't5' }, boardPage: 1 })!;
    expect(tall.grid!.rows.map((r) => r.option)).toEqual(['t0', 't1', 't5']);
    expect(tall.grid!.columns.map((c) => c.option)).toEqual(['s0', 's1']);
    expect([tall.grid!.hiddenRows, tall.grid!.hiddenColumns, tall.hidden, tall.total, tall.pages]).toEqual([4, 0, 8, 14, 1]);
  });

  it('compares in rows while the axis across is unset, gone, the board’s own, or has one option', () => {
    const def = withAxes(3, 2);
    const view: StudioView = { ...NEW_STUDIO, board: 'tone' };
    for (const boardAcross of [undefined, 'gone', 'tone']) {
      expect(studioBoardAcross(def, { ...view, boardAcross })).toBeNull();
      expect(studioBoard(def, { ...view, boardAcross })!.grid).toBeUndefined();
    }
    expect(studioBoardAcross(withAxes(3, 1), { ...view, boardAcross: 'size' })).toBeNull();
    expect(studioBoardAcross(def, { ...view, boardAcross: 'size' })).toBe('size');
    // Either way round.
    expect(studioBoardAcross(def, { ...view, board: 'size', boardAcross: 'tone' })).toBe('tone');
    expect(studioBoard(def, { ...view, board: 'size', boardAcross: 'tone' })!.grid!.rows.map((r) => r.option)).toEqual(['s0', 's1']);
  });

  it('lets a look styled on either axis give way to each frame’s options', () => {
    const def = withAxes(2, 2);
    const view: StudioView = { ...NEW_STUDIO, board: 'tone', boardAcross: 'size' };
    const board = studioBoard(def, view, { definitionId: def.id, axis: 'size', variant: 's1' })!;
    expect(board.frames.map((f) => f.spec.variants?.size ?? 's0')).toEqual(['s0', 's1', 's0', 's1']);
    expect(board.frames.filter((f) => f.current).map((f) => [f.option, f.across])).toEqual([['t0', 's1']]);
    // A look styled on the axis down the side gives way too; one styled on a third axis stays on every frame.
    const down = studioBoard(def, view, { definitionId: def.id, axis: 'tone', variant: 't1' })!;
    expect(down.frames.map((f) => f.spec.variants?.tone ?? 't0')).toEqual(['t0', 't0', 't1', 't1']);
    const third = studioBoard(def, view, { definitionId: def.id, axis: 'shape', variant: 'h1' })!;
    expect(third.frames.every((f) => f.spec.variants?.shape === 'h1')).toBe(true);
  });

  it('returns to editing the chosen pair of options, with the board closed', () => {
    const view: StudioView = { ...NEW_STUDIO, variants: { tone: 't0', shape: 'h1' }, board: 'tone', boardAcross: 'size' };
    expect(studioBoardChoice(view, 'tone', 't2', { axis: 'size', option: 's1' })).toStrictEqual({
      variants: { tone: 't2', shape: 'h1', size: 's1' },
      board: undefined
    });
  });
});

describe('Component Studio: the board’s backdrop (#4534)', () => {
  const BAND = {
    vars: { '--band': '#123' },
    text: { color: 'white', 'font-family': 'Georgia' },
    surface: { 'background-color': 'rgb(10, 20, 30)' }
  };
  const taken: StudioView = { ...NEW_STUDIO, board: 'tone', surround: { label: 'Home', scheme: 'light', styles: BAND } };

  it('shows what the studio’s preview shows until a backdrop is chosen', () => {
    const def = withOptions(2);
    expect(boardSurround(taken, 'light')).toEqual(BAND);
    expect(studioBoard(def, taken, undefined, undefined, 'light')!.frames.every((f) => f.spec.surround === BAND)).toBe(true);
    // Surroundings taken in the other palette are not shown, on the board as on the canvas.
    expect(boardSurround(taken, 'dark')).toBeUndefined();
    expect(boardSurround({ ...NEW_STUDIO, board: 'tone' })).toBeUndefined();
    // The site's own surface chosen for the canvas holds on the board too.
    expect(boardSurround({ ...taken, surface: 'site' }, 'light')).toBeUndefined();
  });

  it('replaces a page’s surroundings whole with the backdrop chosen, and drops them for the site’s own', () => {
    const def = withOptions(2);
    const site = studioBoard(def, { ...taken, boardSurface: 'site' }, undefined, undefined, 'light')!;
    site.frames.forEach((f) => expect(f.spec).not.toHaveProperty('surround'));
    for (const surface of ['light', 'dark', 'checker'] as const) {
      const board = studioBoard(def, { ...taken, boardSurface: surface }, undefined, undefined, 'light')!;
      for (const f of board.frames) {
        expect(f.spec.surround).toBeDefined();
        // Nothing of the page's is left over: no custom properties, none of its type, and its own surface replaced.
        expect(f.spec.surround!.vars).toBeUndefined();
        expect(f.spec.surround!.text?.['font-family']).toBeUndefined();
        expect(f.spec.surround!.text?.color).not.toBe('white');
        expect(f.spec.surround!.surface!['background-color']).not.toBe('rgb(10, 20, 30)');
        // The preview takes it as it is: nothing in it is trimmed away.
        expect(previewSurround(f.spec.surround)).toEqual(f.spec.surround);
      }
    }
    const colour = (surface: 'light' | 'dark') => boardSurround({ ...taken, boardSurface: surface })!.surface!;
    expect(colour('light')['background-color']).not.toBe(colour('dark')['background-color']);
    // Light and dark hand down a text colour that reads on them, as a band of that kind does; the checkerboard none.
    const text = (surface: 'light' | 'dark' | 'checker') => boardSurround({ ...taken, boardSurface: surface })!.text;
    expect([text('light')?.['color-scheme'], text('dark')?.['color-scheme'], text('checker')]).toEqual(['light', 'dark', undefined]);
    expect(text('light')!.color).not.toBe(text('dark')!.color);
    // A page's picture or gradient is cleared by a plain backdrop.
    expect([colour('light')['background-image'], colour('dark')['background-image']]).toEqual(['none', 'none']);
    expect(boardSurround({ ...taken, boardSurface: 'checker' })!.surface!['background-image']).toMatch(/conic-gradient/);
    // The canvas's own preview keeps the page's surroundings: the backdrop is the board's alone.
    expect(studioSpec(def, { ...taken, boardSurface: 'dark' }, undefined, undefined, 'light').surround).toEqual(BAND);
  });
});

describe('Component Studio: a board frame as tall as its component (#4534)', () => {
  it('keeps the board’s page for a component that fits it, and grows to a taller one’s measured height', () => {
    expect(studioBoardFrameHeight(2600, null)).toBe(2600);
    expect(studioBoardFrameHeight(2600, 900)).toBe(2600);
    // A 3000 px component at Fit all on a 2600 px page: its foot is shown, not cut off.
    expect(studioBoardFrameHeight(2600, 3000.4)).toBe(3001);
  });

  it('stops growing at a bound, so a component sized by the page’s height cannot grow its page without end', () => {
    let height = 2600;
    // A 150vh component measures half as tall again as each page it is drawn in.
    for (let i = 0; i < 20; i++) height = studioBoardFrameHeight(2600, height * 1.5);
    expect(STUDIO_BOARD_GROW_MAX).toBe(4);
    expect(height).toBe(STUDIO_BOARD_GROW_FLOOR);
  });

  it('lets a short board’s frames grow to a floor, so a tall fixed component on a short board is not cut off', () => {
    expect(STUDIO_BOARD_GROW_FLOOR).toBe(20000);
    // A 1600 px component on a 350 px page (a short board at 100%).
    expect(studioBoardFrameHeight(350, 1600)).toBe(1600);
    expect(studioBoardFrameHeight(350, 30000)).toBe(20000);
    // A fixed 9000 px component at Fit all on a 1000 px page: all of it.
    expect(studioBoardFrameHeight(1000, 9000)).toBe(9000);
  });

  // A frame measuring a component: on each page it draws, once soon after and once later (IsolatedFrame's reflow),
  // with `late` adding to the component between the two; it stops when its page stays as it was.
  const frame = (base: number, tall: (page: number, round: number) => number, rounds = 60) => {
    let measure = null as StudioBoardMeasure | null;
    const pages: number[] = [];
    for (let round = 0; round < rounds; round++) {
      const page = studioBoardFrameHeight(base, measure?.height);
      if (pages.at(-1) === page && round > 1) break;
      pages.push(page);
      measure = studioBoardMeasured(measure, 'f', tall(page, round), base, page);
    }
    return { pages, measure: measure! };
  };

  it('settles a component whose height follows the page’s at its taller size, and starts again with a new preview', () => {
    // 1400 px tall on a page under 1000 px high, 400 px on a taller one: grown to 1400, it measures 400, and stays.
    const { pages, measure } = frame(800, (page) => (page < 1000 ? 1400 : 400));
    expect(pages).toEqual([800, 1400]);
    // An edit is a new preview: what the last one measured is not kept.
    expect(studioBoardMeasured(measure, 'r2', 500, 800, 800)).toEqual({
      preview: 'r2',
      height: 500,
      report: 500,
      page: 800,
      base: 800,
      steps: 0,
      grown: 0
    });
  });

  it('stops soon for a component sized by the page’s height, rather than growing its page on every measure', () => {
    expect(STUDIO_BOARD_GROW_STEPS).toBe(12);
    // calc(100vh + 1px), calc(100vh + 64px) and 110vh: the first measure and its steps, then the page stays.
    const steps = STUDIO_BOARD_GROW_STEPS;
    expect(frame(1000, (page) => page + 1).pages).toEqual(Array.from({ length: steps + 2 }, (_, i) => 1000 + i));
    expect(frame(1000, (page) => page + 64).pages.at(-1)).toBe(1000 + 64 * (steps + 1));
    expect(frame(1000, (page) => Math.round(page * 1.1)).pages).toHaveLength(steps + 2);
    // min(110vh, 3000px): its steps take it to its own bound, and all of it shows.
    const plateau = frame(1000, (page) => Math.min(Math.round(page * 1.1), 3000)).pages.at(-1)!;
    expect(plateau).toBeGreaterThanOrEqual(3000);
    expect(plateau).toBeLessThan(3300);
    // A fixed 3000 px component grows once and settles.
    expect(frame(1000, () => 3000).pages).toEqual([1000, 3000]);
  });

  it('takes a component partly sized by the page straight to the height where it fits its page', () => {
    // A 90vh hero over a 500 px section: 5000 px tall on a 5000 px page, and whole there.
    expect(frame(1000, (page) => Math.round(page * 0.9) + 500).pages).toEqual([1000, 1400, 5000]);
    // 96vh over 120 px: 3000.
    // (in whole pixels, as rounded here, a little over: room to spare, never short)
    const near = frame(1000, (page) => Math.round(page * 0.96) + 120).pages.at(-1)!;
    expect(near).toBeGreaterThanOrEqual(3000);
    expect(near).toBeLessThan(3150);
    // 50vh over 2000 px: 4000.
    expect(frame(1000, (page) => page / 2 + 2000).pages.at(-1)).toBe(4000);
  });

  it('keeps what it measured through a zoom and back, so a page-sized component does not grow again each time', () => {
    // calc(100vh + 100px) on an 800 px board page, the board zoomed out (1600) and back (800), twice.
    const tall = (page: number) => page + 100;
    let measure = frame(800, tall).measure;
    const settled = (base: number) => {
      for (let round = 0; round < 20; round++) {
        const page = studioBoardFrameHeight(base, measure.height);
        measure = studioBoardMeasured(measure, 'f', tall(page), base, page);
      }
      return studioBoardFrameHeight(base, measure.height);
    };
    settled(1600);
    const back = settled(800);
    settled(1600);
    expect(settled(800) - back).toBeLessThanOrEqual(STUDIO_BOARD_GROW_STEPS * 100);
    expect(measure.grown).toBeLessThanOrEqual(STUDIO_BOARD_GROW_TIMES);
  });

  it('grows freely as the component grows by itself on the same page, so late content is never cut off', () => {
    // Content in 50 px batches, the measure each time on the page it has: past any count of steps, to its whole height.
    let measure = studioBoardMeasured(null, 'f', 1200, 1000, 1000);
    let page = studioBoardFrameHeight(1000, measure.height);
    for (let h = 1250; h <= 1600; h += 50) {
      // Measured once on the page just grown (its first look), and once more on the same page as the batch lands.
      measure = studioBoardMeasured(measure, 'f', h - 50, 1000, page);
      measure = studioBoardMeasured(measure, 'f', h, 1000, page);
      page = studioBoardFrameHeight(1000, measure.height);
    }
    expect(page).toBe(1600);
    // While hovered, a page-sized component measured again and again on the same page grows no further.
    let still = frame(1000, (p) => p + 1).measure;
    const at = studioBoardFrameHeight(1000, still.height);
    for (let i = 0; i < 10; i++) still = studioBoardMeasured(still, 'f', at + 1, 1000, at);
    expect(studioBoardFrameHeight(1000, still.height)).toBe(at);
  });

  it('grows the page a bounded number of times in all, even for growth that looks like its own each time', () => {
    // A page's height fed back late (a step-end transition): the first look on each page sees the old height, the next
    // the pixel more, as if the component grew by itself.
    let measure = studioBoardMeasured(null, 'f', 1001, 1000, 1000);
    let page = studioBoardFrameHeight(1000, measure.height);
    for (let i = 0; i < 500; i++) {
      measure = studioBoardMeasured(measure, 'f', measure.height, 1000, page);
      measure = studioBoardMeasured(measure, 'f', page + 1, 1000, page);
      page = studioBoardFrameHeight(1000, measure.height);
    }
    expect(STUDIO_BOARD_GROW_TIMES).toBe(32);
    expect(measure.grown).toBe(32);
    expect(page).toBe(1001 + 32);
  });

  it('spends no step on measures that leave the page as drawn, so a taller board page still shows them', () => {
    // Late pictures settling inside a 1000 px page, then past it.
    let measure = studioBoardMeasured(null, 'f', 100, 1000, 1000);
    for (const h of [150, 200, 250, 300, 400, 600]) measure = studioBoardMeasured(measure, 'f', h, 1000, 1000);
    expect(measure.steps).toBe(0);
    // Past the bound (a 2500 px board page's is 20000): kept, so a 6000 px board page (bound 24000) shows all of it.
    let past = studioBoardMeasured(null, 'f', 3000, 2500, 2500);
    for (const h of [21000, 22000, 24000]) past = studioBoardMeasured(past, 'f', h, 2500, 20000);
    expect(studioBoardFrameHeight(2500, past.height)).toBe(20000);
    expect(studioBoardFrameHeight(6000, past.height)).toBe(24000);
    // 995 px settling to 1008 on a 1000 px page: grown by the 8 px.
    const first = studioBoardMeasured(studioBoardMeasured(null, 'f', 995, 1000, 1000), 'f', 1008, 1000, 1000);
    expect(studioBoardFrameHeight(1000, first.height)).toBe(1008);
  });
});

describe('Component Studio: the Dark backdrop is a dark band as a page gives one (#4534)', () => {
  it('hands down the same kind of surroundings as a dark band taken from a page: its surface, and the ink it sets', () => {
    // A dark band taken from a page (#4533) carries its surface and the text colour its children inherit; the canvas
    // shows them, so an option that keeps a light surface of its own and inherits its ink reads light on light there too.
    const band = { text: { color: 'rgb(245, 245, 245)', 'color-scheme': 'dark' }, surface: { 'background-color': 'rgb(20, 20, 24)' } };
    const fromPage: StudioView = { ...NEW_STUDIO, board: 'tone', surround: { label: 'Home', scheme: 'light', styles: band } };
    const onPage = studioSurround(fromPage, 'light')!;
    const dark = boardSurround({ ...fromPage, boardSurface: 'dark' }, 'light')!;
    expect(Object.keys(dark).sort()).toEqual(Object.keys(onPage).sort());
    expect(Object.keys(dark.text!).sort()).toEqual(Object.keys(onPage.text!).sort());
    expect(dark.text!['color-scheme']).toBe(onPage.text!['color-scheme']);
    // Light ink on the dark surface, as the band's.
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    expect(dark.text!.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(Math.min(...channels(dark.text!.color))).toBeGreaterThan(0xd0);
    expect(Math.max(...channels(dark.surface!['background-color']))).toBeLessThan(0x30);
  });
});
