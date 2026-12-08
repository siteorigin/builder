// Component Studio's board (#3465): every option of one variant axis side by side, each frame the studio's own
// preview request at that option, capped, and choosing one returns to editing it.
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '@shared/types';
import {
  NEW_STUDIO,
  STUDIO_BOARD_MAX,
  STUDIO_GRID_MAX,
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
