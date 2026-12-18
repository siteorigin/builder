import { describe, expect, it } from 'vitest';
import { fitNote, frameCrop } from '../../src/shared/picture-fit';

// The image library's preview says what a frame keeps of a picture (#6782), in the words the author reads and a
// screen reader hears as each picture is reached.
const landscape = { width: 1536, height: 1024 };
const portrait = { width: 1024, height: 1280 };
const FOUR_THREE = 4 / 3;

describe('fitNote', () => {
  it('says how much of a centred crop is kept and that both sides go', () => {
    expect(fitNote(landscape, FOUR_THREE, true)).toBe('The frame keeps 89% of its width and cuts off the shaded sides.');
    expect(fitNote(portrait, FOUR_THREE, true)).toBe('The frame keeps 60% of its height and cuts off the shaded top and bottom.');
  });

  it('names the one edge an off-centre focus cuts', () => {
    expect(fitNote(portrait, FOUR_THREE, true, { x: 50, y: 0 })).toBe('The frame keeps the top 60% of it and cuts off the shaded bottom.');
    expect(fitNote(portrait, FOUR_THREE, true, { x: 50, y: 100 })).toBe(
      'The frame keeps the bottom 60% of it and cuts off the shaded top.'
    );
    expect(fitNote(landscape, FOUR_THREE, true, { x: 0, y: 50 })).toBe('The frame keeps the left 89% of it and cuts off the shaded right.');
    expect(fitNote(landscape, FOUR_THREE, true, { x: 100, y: 50 })).toBe(
      'The frame keeps the right 89% of it and cuts off the shaded left.'
    );
  });

  it('says a frame of the picture’s own shape keeps all of it', () => {
    expect(fitNote(landscape, 1.5, true)).toBe('The frame shows all of it.');
  });

  it('promises no crop it cannot work out', () => {
    const unsure = 'Shown whole. How much the page crops it depends on the section’s design.';
    expect(fitNote(landscape, null, true)).toBe(unsure);
    expect(fitNote({ width: 0, height: 0 }, FOUR_THREE, true)).toBe(unsure);
  });

  it('says a post shows the picture whole', () => {
    expect(fitNote(portrait, null, false)).toBe('Shown whole across the post.');
  });
});

describe('frameCrop', () => {
  it('keeps the window the focus places, as fractions of the picture', () => {
    const top = frameCrop(portrait, FOUR_THREE, { x: 50, y: 0 });
    expect(top?.axis).toBe('y');
    expect(top?.keep.y).toBeCloseTo(0);
    expect(top?.keep.h).toBeCloseTo(0.6);
    // A panorama in a 4:3 frame loses a third of its width, whatever a thumbnail would do with it.
    expect(frameCrop({ width: 2000, height: 1000 }, FOUR_THREE)?.keep.w).toBeCloseTo(2 / 3);
  });
});
