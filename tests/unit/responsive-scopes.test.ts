// The one definition of the screen sizes (#5382): the generator's media blocks, the cascade the editor reads back from
// them, style copy and paste and the preview all follow it, so Wide (#5384), added to it, reaches every one.
import { describe, expect, it } from 'vitest';
import {
  BAND_QUERIES,
  BUCKET_ORDER,
  MEDIA_QUERIES,
  RESPONSIVE_SCOPES,
  SCOPE_LABELS,
  SCREEN_SIZES,
  TABLET_AND_UP,
  responsiveScopesAt,
  scopeAppliesAt,
  scopeForWidth,
  screenBucketAppliesAt
} from '@shared/responsive-scopes';
import { MEDIA_QUERIES as STYLES_MEDIA_QUERIES, scopeForWidth as stylesScopeForWidth } from '@shared/styles';
import { RESPONSIVE_SCOPES as TYPES_RESPONSIVE_SCOPES, STYLE_SCOPES, parseStyleScopeKey } from '@shared/types';

describe('the screen sizes', () => {
  it('lists the sizes narrowest first, after All sizes, with their names', () => {
    expect(SCREEN_SIZES).toEqual(['phone', 'tablet', 'desktop', 'wide']);
    expect(RESPONSIVE_SCOPES).toEqual(['base', 'phone', 'tablet', 'desktop', 'wide']);
    expect(TYPES_RESPONSIVE_SCOPES).toBe(RESPONSIVE_SCOPES);
    expect(STYLE_SCOPES).toEqual([...RESPONSIVE_SCOPES, 'cq-narrow', 'cq-medium', 'cq-wide']);
    expect(SCOPE_LABELS).toEqual({ base: 'All sizes', phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop', wide: 'Wide' });
  });

  it('writes each size in its media query, Desktop open-ended under Wide, and each band apart', () => {
    expect(MEDIA_QUERIES).toEqual({
      phone: '(max-width: 767.98px)',
      tablet: '(min-width: 768px) and (max-width: 1023.98px)',
      desktop: '(min-width: 1024px)',
      wide: '(min-width: 1440px)'
    });
    expect(BAND_QUERIES).toEqual({
      phone: '(max-width: 767.98px)',
      tablet: '(min-width: 768px) and (max-width: 1023.98px)',
      desktop: '(min-width: 1024px) and (max-width: 1439.98px)',
      wide: '(min-width: 1440px)'
    });
    expect(STYLES_MEDIA_QUERIES).toBe(MEDIA_QUERIES);
    expect(stylesScopeForWidth).toBe(scopeForWidth);
    expect(TABLET_AND_UP).toEqual({ minWidth: 768, mediaQuery: '(min-width: 768px)', sizes: ['tablet', 'desktop', 'wide'] });
  });

  it('classes a width by the widest breakpoint it reaches, fractional edges included', () => {
    const cases: Array<[number, string]> = [
      [-1, 'phone'],
      [0, 'phone'],
      [390, 'phone'],
      [767.98, 'phone'],
      [767.99, 'phone'],
      [768, 'tablet'],
      [1023.99, 'tablet'],
      [1024, 'desktop'],
      [1280, 'desktop'],
      [1439, 'desktop'],
      [1439.99, 'desktop'],
      [1440, 'wide'],
      [1920, 'wide'],
      [Number.POSITIVE_INFINITY, 'wide'],
      [Number.NaN, 'desktop']
    ];
    for (const [width, size] of cases) {
      expect(scopeForWidth(width), String(width)).toBe(size);
      expect(stylesScopeForWidth(width), String(width)).toBe(size);
    }
  });

  it('applies All sizes everywhere, each size at its own range and Desktop on Wide screens too, tablet and up off phones', () => {
    const matrix = Object.fromEntries(
      (['base', 'tabletAndUp', ...SCREEN_SIZES] as const).map((bucket) => [
        bucket,
        SCREEN_SIZES.filter((size) => screenBucketAppliesAt(bucket, size))
      ])
    );
    expect(matrix).toEqual({
      base: ['phone', 'tablet', 'desktop', 'wide'],
      tabletAndUp: ['tablet', 'desktop', 'wide'],
      phone: ['phone'],
      tablet: ['tablet'],
      desktop: ['desktop', 'wide'],
      wide: ['wide']
    });
    for (const size of SCREEN_SIZES)
      for (const scope of RESPONSIVE_SCOPES) expect(scopeAppliesAt(scope, size)).toBe(matrix[scope].includes(size));
    expect(SCREEN_SIZES.map(responsiveScopesAt)).toEqual([
      ['base', 'phone'],
      ['base', 'tablet'],
      ['base', 'desktop'],
      ['base', 'desktop', 'wide']
    ]);
  });

  it('orders the blocks of one stylesheet: All sizes, tablet and up, each size narrowest first, container widths', () => {
    expect(BUCKET_ORDER).toEqual({ base: 0, tabletAndUp: 1, phone: 2, tablet: 3, desktop: 4, wide: 5, container: 6 });
  });

  it('reads Wide as a scope a style can be written for, at rest and in a state, but not the tablet-and-up block', () => {
    expect(parseStyleScopeKey('wide')).toEqual({ scope: 'wide' });
    expect(parseStyleScopeKey('wide:hover')).toEqual({ scope: 'wide', state: 'hover' });
    expect(parseStyleScopeKey('tabletAndUp')).toBeNull();
  });
});
