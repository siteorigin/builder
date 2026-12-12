import { describe, expect, it } from 'vitest';
import type { KitCoverPage } from '@catalogue/kit-covers';
import { flickPicture, flickScroll } from '../../src/renderer/src/lib/flick-scroll';

const page: KitCoverPage = {
  key: 'home',
  title: 'Home',
  desktop: { source: { pack: 'theme', file: 'home.webp' }, width: 1280, height: 800, alt: '' }
};
const render = { source: { sha256: 'a'.repeat(64) }, width: 2560, height: 8000, alt: '' };
const percent = (transform: string) => Number(/^translateY\(([-.\d]+)%\)$/.exec(transform)?.[1]);

describe('a design card’s flick preview', () => {
  it('uses the matching full desktop render even when the installed cover was drawn at another density', () => {
    expect(flickPicture({ ...page, full: { desktop: render } })).toEqual({ sha256: render.source.sha256, screens: 5 });
  });

  it('leaves the cover alone without a full desktop picture or with barely a screen to show', () => {
    expect(flickPicture(page)).toBeNull();
    expect(flickPicture({ ...page, full: { phone: render } })).toBeNull();
    for (const height of [800, 1600, 1610]) {
      expect(flickPicture({ ...page, full: { desktop: { ...render, height } } })).toBeNull();
    }
  });

  it.each([1.2, 2.89, 4, 4.01, 7.2, 9.88])('browses %s screens in overlapping flicks, holds the footer and sweeps home', (screens) => {
    const { page: frames, thumb, duration } = flickScroll(screens);
    // The picture and thumb move in opposite directions, in units of their own heights.
    const positions = frames.map((f) => (-percent(f.transform) * screens) / 100);
    expect(thumb).toHaveLength(frames.length);
    for (const [i, frame] of frames.entries()) {
      expect(thumb[i].offset).toBe(frame.offset);
      expect(thumb[i].easing).toBe(frame.easing);
      expect(percent(thumb[i].transform) / 100).toBeCloseTo(positions[i]);
      if (i) expect(frame.offset).toBeGreaterThan(frames[i - 1].offset);
    }
    expect(frames[0].offset).toBe(0);
    expect(positions[0]).toBeCloseTo(0);
    const bottom = frames.length - 4;
    for (let i = 1; i <= bottom; i += 2) {
      const distance = positions[i] - positions[i - 1];
      expect(distance).toBeGreaterThan(0);
      expect(distance).toBeLessThan(1);
      expect(positions[i + 1]).toBe(positions[i]);
    }
    expect(positions[bottom]).toBeCloseTo(screens - 1);
    expect((frames[bottom + 1].offset - frames[bottom].offset) * duration).toBeGreaterThan(1000);
    expect(positions.at(-2)).toBeCloseTo(0);
    expect(positions.at(-1)).toBeCloseTo(0);
    expect(frames.at(-1)?.offset).toBe(1);
  });
});
