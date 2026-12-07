/**
 * The pictures a client review edition could not take, named (#1849): each missing page by its title and address, the
 * width by its name and size, and what kept it from being taken, so the author sees which capture is missing before
 * saving or sharing the edition.
 */
import { describe, expect, it } from 'vitest';
import {
  REVIEW_REASON_WORDS,
  missingPictureWords,
  reviewMissingPictures,
  type ReviewEditionManifest
} from '../../src/shared/review-edition';

type Parts = Pick<ReviewEditionManifest, 'routes' | 'widths' | 'captures'>;

const TALL = 'The page is 17668 px tall at this width, more than the 16384 px a capture can hold.';

function edition(): Parts {
  const routes = [
    { route: '/', title: 'Home' },
    { route: '/about/', title: 'About' },
    { route: '/news/', title: 'News' },
    { route: '/guide/', title: 'Visitor guide' }
  ];
  const widths = [
    { label: 'Desktop', width: 1440 },
    { label: 'Phone', width: 390 }
  ];
  const captures: Parts['captures'] = routes.flatMap((p, i) =>
    widths.map((w) =>
      p.route === '/guide/' && w.width === 390
        ? { route: p.route, width: w.width, status: 'unavailable' as const, reason: 'too-tall' as const, detail: TALL }
        : {
            route: p.route,
            width: w.width,
            status: 'captured' as const,
            file: `images/00${i + 1}-${w.width}.png`,
            height: 900,
            sha256: 'a',
            copy: null
          }
    )
  );
  return { routes, widths, captures };
}

describe('the pictures a review edition is missing (#1849)', () => {
  it('names the one page and width of 8 that could not be pictured, with why', () => {
    expect(reviewMissingPictures(edition())).toEqual([
      { route: '/guide/', title: 'Visitor guide', label: 'Phone', width: 390, reason: 'too-tall', detail: TALL }
    ]);
  });

  it('says it the way the author reads it', () => {
    expect(reviewMissingPictures(edition()).map(missingPictureWords)).toEqual([`Visitor guide (/guide/) at Phone (390 px): ${TALL}`]);
  });

  it('is empty for an edition that holds every picture', () => {
    const m = edition();
    m.captures = m.captures.filter((c) => c.status === 'captured');
    expect(reviewMissingPictures(m)).toEqual([]);
  });

  it('lists every missing picture in the edition’s order, naming an untitled page by its address and a blank detail by its reason', () => {
    const m = edition();
    m.routes[1] = { route: '/about/', title: '' };
    m.captures[2] = { route: '/about/', width: 1440, status: 'unavailable', reason: 'fonts', detail: '  ' };
    const missing = reviewMissingPictures(m);
    expect(missing.map((p) => [p.route, p.width])).toEqual([
      ['/about/', 1440],
      ['/guide/', 390]
    ]);
    expect(missingPictureWords(missing[0])).toBe(`/about/ at Desktop (1440 px): ${REVIEW_REASON_WORDS.fonts}`);
  });
});
