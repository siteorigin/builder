import { describe, expect, it } from 'vitest';
import {
  between,
  dialAngle,
  gradientCss,
  isStopColor,
  mixSpace,
  mixStops,
  paintsGradient,
  parseGradient,
  sortedStops,
  startGradient,
  wrapAngle
} from '@shared/gradient';
import { isScrim, isValidGradient } from '@shared/styles';

describe('parseGradient', () => {
  it('reads a linear gradient with its angle and stops', () => {
    const g = parseGradient('linear-gradient(45deg, #ff0000 10%, rgb(0 0 255 / 0.5) 90%)')!;
    expect(g).toMatchObject({ kind: 'linear', repeating: false, angle: 45, corner: null });
    expect(g.stops.map(({ color, at }) => ({ color, at }))).toEqual([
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
    expect(gradientCss(corner)).toBe('linear-gradient(to top right, red, blue)');
    // Changing the angle lets the corner go.
    expect(gradientCss({ ...corner, corner: null, angle: 30 })).toBe('linear-gradient(30deg, red, blue)');
  });

  it('reads a radial gradient with its shape, size and centre', () => {
    const g = parseGradient('repeating-radial-gradient(circle closest-side at 20% top, #000 0%, #fff 25%)')!;
    expect(g).toMatchObject({ kind: 'radial', repeating: true, shape: 'circle', size: 'closest-side', at: { x: 20, y: 0 } });
    expect(gradientCss(g)).toBe('repeating-radial-gradient(circle closest-side at 20% top, #000 0%, #fff 25%)');
    // A centre changed is written as percentages.
    expect(gradientCss({ ...g, at: { x: 0, y: 100 } })).toBe(
      'repeating-radial-gradient(circle closest-side at 0% 100%, #000 0%, #fff 25%)'
    );
    expect(parseGradient('radial-gradient(farthest-side ellipse, red, blue)')!.size).toBe('farthest-side');
    expect(parseGradient('radial-gradient(at bottom left, red, blue)')!.at).toEqual({ x: 0, y: 100 });
  });

  it('reads a conic gradient with its start angle, centre and stops in degrees', () => {
    const g = parseGradient('conic-gradient(from 90deg at 25% 75%, red 0deg, blue 0.5turn, red 100%)')!;
    expect(g).toMatchObject({ kind: 'conic', from: 90, at: { x: 25, y: 75 } });
    expect(g.stops.map((s) => s.at)).toEqual([0, 50, 100]);
    expect(gradientCss(g)).toBe('conic-gradient(from 90deg at 25% 75%, red 0deg, blue 0.5turn, red 100%)');
    // A stop moved is placed as a percentage of the turn.
    expect(gradientCss({ ...g, stops: g.stops.map((s, i) => (i === 1 ? { ...s, at: 40 } : s)) })).toBe(
      'conic-gradient(from 90deg at 25% 75%, red 0deg, blue 40%, red 100%)'
    );
  });

  it('splits a stop at two places into two stops', () => {
    expect(parseGradient('linear-gradient(red 0% 40%, blue 40% 100%)')!.stops.map(({ color, at }) => ({ color, at }))).toEqual([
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
  it('writes what an edit did not touch as it was written', () => {
    const g = parseGradient('linear-gradient(red, blue)')!;
    expect(gradientCss(g)).toBe('linear-gradient(red, blue)');
    expect(gradientCss({ ...g, kind: 'radial' })).toBe('radial-gradient(red, blue)');
    expect(gradientCss({ ...g, kind: 'conic', repeating: true })).toBe('repeating-conic-gradient(red, blue)');
    expect(gradientCss({ ...g, angle: 33.3333 })).toBe('linear-gradient(33.33deg, red, blue)');
    // A recoloured stop keeps every place as it was: a long gradient written without places stays as long.
    const stripes = `linear-gradient(${Array.from({ length: 40 }, (_, i) => (i % 2 ? '#fff' : '#000')).join(', ')})`;
    const recoloured = parseGradient(stripes)!;
    recoloured.stops[0] = { ...recoloured.stops[0], color: '#f00' };
    expect(gradientCss(recoloured)).toBe(stripes.replace('#000', '#f00'));
    // A place is kept exactly as written, never rounded: a repeat stays its length.
    const fine = parseGradient('repeating-linear-gradient(90deg, red 0%, blue 0.104%)')!;
    fine.stops[0] = { ...fine.stops[0], color: 'green' };
    expect(gradientCss(fine)).toBe('repeating-linear-gradient(90deg, green 0%, blue 0.104%)');
    // The lead too: an angle in turns, a side, a colour space.
    expect(gradientCss(parseGradient('linear-gradient(0.123turn in oklch, red, blue)')!)).toBe(
      'linear-gradient(0.123turn in oklch, red, blue)'
    );
  });

  it('places stops a browser would place elsewhere once one moves, and keeps them in order', () => {
    const g = parseGradient('linear-gradient(red, white, blue)')!;
    // White, written without a place, would move to 62.5% with green added: it is written at 50%. Red and blue, at the
    // ends, are drawn there without one.
    expect(gradientCss({ ...g, stops: [...g.stops, { color: 'green', at: 25 }] })).toBe('linear-gradient(red, green 25%, white 50%, blue)');
    // Moving the last stop past the middle one reorders them; the untouched first keeps no place.
    const moved = { ...g, stops: g.stops.map((s, i) => (i === 2 ? { ...s, at: 30 } : s)) };
    expect(gradientCss(moved)).toBe('linear-gradient(red, blue 30%, white 50%)');
    // A stop placed by the browser between two others at a third keeps that place exactly once its neighbour moves.
    const thirds = parseGradient('linear-gradient(red, white, black, blue)')!;
    const shifted = { ...thirds, stops: thirds.stops.map((s, i) => (i === 0 ? { ...s, at: 10 } : s)) };
    expect(gradientCss(shifted)).toBe('linear-gradient(red 10%, white 33.3333%, black 66.6667%, blue)');
    // A stop moved back to where it was is written as it was.
    expect(gradientCss({ ...g, stops: g.stops.map((s) => ({ ...s, at: s.at })) })).toBe('linear-gradient(red, white, blue)');
  });

  it('writes a stop drawn somewhere other than its written place where it is drawn, once another moves', () => {
    // Blue is written at 20% but drawn at 60%, after red: moving red away leaves blue where the bar shows it.
    const g = parseGradient('linear-gradient(red 60%, blue 20%, green 100%)')!;
    expect(g.stops.map((s) => s.at)).toEqual([60, 60, 100]);
    const moved = { ...g, stops: g.stops.map((s, i) => (i === 0 ? { ...s, at: 10 } : s)) };
    expect(gradientCss(moved)).toBe('linear-gradient(red 10%, blue 60%, green 100%)');
    // Written as precisely as it is held, not to two decimals.
    const third = parseGradient('linear-gradient(red 10%, white, blue)')!;
    const nudged = { ...third, stops: third.stops.map((s, i) => (i === 2 ? { ...s, at: 99 + 1 / 3 } : s)) };
    expect(gradientCss(nudged)).toBe('linear-gradient(red 10%, white 55%, blue 99.33%)');
  });

  it('turns a conic gradient’s angles into percentages when it becomes linear or radial', () => {
    const g = parseGradient('conic-gradient(red 90deg, blue 0.5turn)')!;
    expect(gradientCss(g)).toBe('conic-gradient(red 90deg, blue 0.5turn)');
    expect(gradientCss({ ...g, kind: 'linear' })).toBe('linear-gradient(red 25%, blue 50%)');
    expect(gradientCss({ ...g, kind: 'radial' })).toBe('radial-gradient(red 25%, blue 50%)');
  });

  it('keeps a stop written at two places as one entry while its halves stay together', () => {
    const css = 'linear-gradient(45deg, #11223344 0% 50%, #55667788 50% 100%)';
    const g = parseGradient(css)!;
    expect(g.stops).toHaveLength(4);
    expect(gradientCss({ ...g, angle: 90 })).toBe('linear-gradient(90deg, #11223344 0% 50%, #55667788 50% 100%)');
    // A long striped gradient of pairs still fits after its angle changes.
    const stripes = `linear-gradient(${Array.from({ length: 18 }, () => '#12345678 0% 100%').join(', ')})`;
    expect(gradientCss({ ...parseGradient(stripes)!, angle: 90 })).toBe(stripes.replace('(', '(90deg, '));
    // A pair left alone, its other stops removed, is written as two stops.
    const alone = parseGradient('linear-gradient(red 0% 50%, blue 100%)')!;
    expect(gradientCss({ ...alone, stops: alone.stops.slice(0, 2) })).toBe('linear-gradient(red 0%, red 50%)');
    // A half recoloured is a stop of its own.
    const recoloured = { ...g, stops: g.stops.map((s, i) => (i === 1 ? { ...s, color: 'red' } : s)) };
    expect(gradientCss(recoloured)).toBe('linear-gradient(45deg, #11223344 0%, red 50%, #55667788 50% 100%)');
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

describe('paintsGradient', () => {
  it('knows a gradient background or overlay, each saved as its own Undo step', () => {
    expect(paintsGradient('background', 'linear-gradient(red, blue)')).toBe(true);
    expect(paintsGradient('background', 'repeating-conic-gradient(red 0% 25%, blue 25% 50%)')).toBe(true);
    expect(paintsGradient('background', '#ff0000')).toBe(false);
    expect(paintsGradient('background', { token: 'color.brand' })).toBe(false);
    const picture = { type: 'image', assetId: 'a' } as const;
    expect(paintsGradient('backgroundImage', { layers: [{ type: 'gradient', gradient: 'radial-gradient(#0000, #000)' }, picture] })).toBe(
      true
    );
    expect(paintsGradient('backgroundImage', { layers: [{ type: 'color', color: '#0008' }, picture] })).toBe(false);
    expect(paintsGradient('backgroundImage', { layers: [picture] })).toBe(false);
    expect(paintsGradient('color', 'linear-gradient(red, blue)')).toBe(false);
  });
});

describe('one stop colour, and an overlay centred once', () => {
  it('takes one colour for a stop, never a direction with it', () => {
    expect(isStopColor('#1c2742')).toBe(true);
    expect(isStopColor('var(--so-color-background)')).toBe(true);
    expect(isStopColor('90deg, red')).toBe(false);
    expect(isStopColor('red 50%')).toBe(false);
  });

  it('reads a centre given down then across with center first', () => {
    expect(parseGradient('radial-gradient(at center left, red, blue)')!.at).toEqual({ x: 0, y: 50 });
    expect(parseGradient('radial-gradient(at center right, red, blue)')!.at).toEqual({ x: 100, y: 50 });
  });

  it('takes an overlay centred with one `at`, and a conic start of 0', () => {
    expect(isScrim('conic-gradient(at at center, #000c, #000c)')).toBe(false);
    expect(isScrim('radial-gradient(circle at at center, #000c, #0000)')).toBe(false);
    expect(isScrim('radial-gradient(at, #000c, #0000)')).toBe(false);
    expect(isScrim('conic-gradient(at center, #000c, #0000)')).toBe(true);
    expect(isScrim('conic-gradient(from 0 at 20% 30%, #000c, #0000)')).toBe(true);
    expect(isScrim('radial-gradient(at center left, #000c, #0000)')).toBe(true);
  });
});

describe('mixStops', () => {
  it('mixes a stop added between two as a browser paints the gradient there', () => {
    // White fading out stays white, weighed by opacity.
    expect(mixStops({ r: 255, g: 255, b: 255, a: 1 }, { r: 0, g: 0, b: 0, a: 0 }, 0.5, 'srgb')).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
    expect(mixStops({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }, 0.5, 'srgb').r).toBeCloseTo(127.5);
    // Linear light is lighter halfway, and OKLab between the two.
    expect(Math.round(mixStops({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }, 0.5, 'srgb-linear').r)).toBe(188);
    const ok = mixStops({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }, 0.5, 'oklab').r;
    expect(ok).toBeGreaterThan(90);
    expect(ok).toBeLessThan(110);
  });

  it('takes the space a gradient names, or OKLab for colours written the newer way', () => {
    expect(mixSpace({ interpolation: 'in srgb-linear' }, ['black', 'white'])).toBe('srgb-linear');
    expect(mixSpace({ interpolation: 'in oklab' }, ['black', 'white'])).toBe('oklab');
    expect(mixSpace({ interpolation: 'in hsl longer hue' }, ['black', 'white'])).toBe('srgb');
    expect(mixSpace({ interpolation: null }, ['#000', 'rgb(255 255 255)'])).toBe('srgb');
    expect(mixSpace({ interpolation: null }, ['#000', 'oklch(0.9 0.1 200)'])).toBe('oklab');
  });
});
