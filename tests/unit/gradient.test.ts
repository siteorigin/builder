import { describe, expect, it } from 'vitest';
import { between, dialAngle, gradientCss, parseGradient, sortedStops, startGradient, wrapAngle } from '@shared/gradient';
import { isValidGradient } from '@shared/styles';

describe('parseGradient', () => {
  it('reads a linear gradient with its angle and stops', () => {
    const g = parseGradient('linear-gradient(45deg, #ff0000 10%, rgb(0 0 255 / 0.5) 90%)')!;
    expect(g).toMatchObject({ kind: 'linear', repeating: false, angle: 45, corner: null });
    expect(g.stops).toEqual([
      { color: '#ff0000', at: 10 },
      { color: 'rgb(0 0 255 / 0.5)', at: 90 }
    ]);
  });

  it('places stops written without a place where a browser draws them', () => {
    const g = parseGradient('linear-gradient(red, white, blue)')!;
    expect(g.angle).toBe(180);
    expect(g.stops.map((s) => s.at)).toEqual([0, 50, 100]);
    expect(parseGradient('linear-gradient(red, white 80%, green, blue)')!.stops.map((s) => s.at)).toEqual([0, 80, 90, 100]);
    // A stop before an earlier one is drawn at the earlier one's place.
    expect(parseGradient('linear-gradient(red 60%, blue 20%)')!.stops.map((s) => s.at)).toEqual([60, 60]);
  });

  it('reads side directions as angles and keeps a corner as written', () => {
    expect(parseGradient('linear-gradient(to right, red, blue)')!.angle).toBe(90);
    expect(parseGradient('linear-gradient(0.25turn, red, blue)')!.angle).toBe(90);
    const corner = parseGradient('linear-gradient(to top right, red, blue)')!;
    expect(corner.corner).toBe('to top right');
    expect(corner.angle).toBe(45);
    expect(gradientCss(corner)).toBe('linear-gradient(to top right, red 0%, blue 100%)');
    // Changing the angle lets the corner go.
    expect(gradientCss({ ...corner, corner: null, angle: 30 })).toBe('linear-gradient(30deg, red 0%, blue 100%)');
  });

  it('reads a radial gradient with its shape, size and centre', () => {
    const g = parseGradient('repeating-radial-gradient(circle closest-side at 20% top, #000 0%, #fff 25%)')!;
    expect(g).toMatchObject({ kind: 'radial', repeating: true, shape: 'circle', size: 'closest-side', at: { x: 20, y: 0 } });
    expect(gradientCss(g)).toBe('repeating-radial-gradient(circle closest-side at 20% 0%, #000 0%, #fff 25%)');
    expect(parseGradient('radial-gradient(farthest-side ellipse, red, blue)')!.size).toBe('farthest-side');
    expect(parseGradient('radial-gradient(at bottom left, red, blue)')!.at).toEqual({ x: 0, y: 100 });
  });

  it('reads a conic gradient with its start angle, centre and stops in degrees', () => {
    const g = parseGradient('conic-gradient(from 90deg at 25% 75%, red 0deg, blue 0.5turn, red 100%)')!;
    expect(g).toMatchObject({ kind: 'conic', from: 90, at: { x: 25, y: 75 } });
    expect(g.stops.map((s) => s.at)).toEqual([0, 50, 100]);
    expect(gradientCss(g)).toBe('conic-gradient(from 90deg at 25% 75%, red 0%, blue 50%, red 100%)');
  });

  it('splits a stop at two places into two stops', () => {
    expect(parseGradient('linear-gradient(red 0% 40%, blue 40% 100%)')!.stops).toEqual([
      { color: 'red', at: 0 },
      { color: 'red', at: 40 },
      { color: 'blue', at: 40 },
      { color: 'blue', at: 100 }
    ]);
  });

  it('keeps site colours, colour mixes and a colour space as written', () => {
    const text =
      'linear-gradient(90deg in oklch, var(--so-color-brand) 0%, color-mix(in srgb, var(--so-color-text) 50%, transparent) 100%)';
    const g = parseGradient(text)!;
    expect(g.interpolation).toBe('in oklch');
    expect(g.stops[0].color).toBe('var(--so-color-brand)');
    expect(gradientCss(g)).toBe(text);
  });

  it('refuses what it cannot hold exactly', () => {
    for (const text of [
      'linear-gradient(red 10px, blue)', // a place in pixels
      'linear-gradient(red, 30%, blue)', // a colour hint
      'linear-gradient(red calc(10% + 2px), blue)',
      'linear-gradient(red, blue), #fff', // several layers
      'linear-gradient(red, blue), linear-gradient(green, white)',
      'radial-gradient(circle 40px, red, blue)', // a size in lengths
      'radial-gradient(at 10px 20px, red, blue)',
      'linear-gradient(red -10%, blue)', // past the start
      'linear-gradient(red, blue 120%)', // past the end
      'linear-gradient(red)', // one stop
      'linear-gradient(to middle, red, blue)',
      'conic-gradient(from 10%, red, blue)',
      'linear-gradient(red,, blue)',
      '#ff0000',
      'none'
    ])
      expect(parseGradient(text), text).toBeNull();
  });
});

describe('gradientCss', () => {
  it('writes every stop in order, and only the lead that differs from the defaults', () => {
    const g = parseGradient('linear-gradient(red, blue)')!;
    expect(gradientCss(g)).toBe('linear-gradient(red 0%, blue 100%)');
    expect(gradientCss({ ...g, kind: 'radial' })).toBe('radial-gradient(red 0%, blue 100%)');
    expect(gradientCss({ ...g, kind: 'conic', repeating: true })).toBe('repeating-conic-gradient(red 0%, blue 100%)');
    expect(
      gradientCss({
        ...g,
        stops: [
          { color: 'blue', at: 70 },
          { color: 'red', at: 20 }
        ]
      })
    ).toBe('linear-gradient(red 20%, blue 70%)');
    expect(gradientCss({ ...g, angle: 33.3333 })).toBe('linear-gradient(33.33deg, red 0%, blue 100%)');
  });

  it('writes what the style validator takes, for every kind', () => {
    const start = startGradient('#123456');
    for (const kind of ['linear', 'radial', 'conic'] as const)
      for (const repeating of [false, true]) {
        const css = gradientCss({
          ...start,
          kind,
          repeating,
          angle: 45,
          from: 30,
          at: { x: 20, y: 80 },
          shape: 'circle',
          size: 'closest-side'
        });
        expect(isValidGradient(css), css).toBe(true);
        expect(gradientCss(parseGradient(css)!)).toBe(css);
      }
  });
});

describe('gradient geometry', () => {
  it('measures a dial clockwise from straight up', () => {
    expect(dialAngle(0, -1)).toBe(0);
    expect(dialAngle(1, 0)).toBe(90);
    expect(dialAngle(0, 1)).toBe(180);
    expect(dialAngle(-1, 0)).toBe(270);
    expect(wrapAngle(-90)).toBe(270);
    expect(wrapAngle(720)).toBe(0);
  });

  it('finds the stops a new one falls between', () => {
    const stops = [
      { color: 'a', at: 0 },
      { color: 'c', at: 100 },
      { color: 'b', at: 40 }
    ];
    expect(between(stops, 20)).toMatchObject({ before: { color: 'a' }, after: { color: 'b' }, t: 0.5 });
    expect(between(stops, 70)).toMatchObject({ before: { color: 'b' }, after: { color: 'c' }, t: 0.5 });
    expect(sortedStops(stops).map((s) => s.color)).toEqual(['a', 'b', 'c']);
  });
});
