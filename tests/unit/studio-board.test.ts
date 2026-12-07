// Component Studio's board (#3465): every option of one variant axis side by side, each frame the studio's own
// preview request at that option, capped, and choosing one returns to editing it.
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '@shared/types';
import { NEW_STUDIO, STUDIO_BOARD_MAX, studioBoard, studioBoardChoice, studioSpec } from '@shared/studio';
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
