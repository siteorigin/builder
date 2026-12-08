/**
 * Match site grid (#4902): a Grid or a Section's Container set to the Column sizes preset `site` lays its columns out
 * on the site's own grid (`grid.columns`, `grid.gutter`), as the canvas's column grid draws it at every width, and an
 * item's start and span stay inside however few columns the site has. Plain CSS custom properties, nothing at runtime.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState, ResponsiveStyles } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject, generateSiteCss } from '@generator/index';
import { generateTokensCss } from '@generator/tokens';
import {
  STYLE_PROP_MAP,
  VIEWPORT_PRESETS,
  gridTemplateShares,
  parseGridTemplate,
  styleFallbackCss,
  styleToCss,
  validateStyleValue,
  wideOnlyStyle
} from '@shared/styles';
import { readTrackList } from '@shared/grid-tracks';
import { GRID_COLUMNS, GRID_GUTTER, SITE_GRID_PRESET, siteGridColumnsAt } from '@shared/site-grid';
import { siteColumns } from '../../src/renderer/src/lib/column-grid';

const SIZES = ['phone', 'tablet', 'desktop'] as const;
const TRACKS = 'repeat(var(--so-grid-columns-at-width, var(--so-grid-columns, 12)), minmax(0, 1fr))';

const site = () => createStarterState('blank', 'Grid Studio', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const withColumns = (count: string, s = site()) => apply(s, [{ type: 'token.set', tokenId: GRID_COLUMNS, value: count }]);

describe('the Match site grid preset', () => {
  it('is a Column sizes preset, for columns only', () => {
    expect(STYLE_PROP_MAP.gridTemplate.options?.[0]).toEqual({ value: 'site', label: 'Match site grid' });
    expect(validateStyleValue('gridTemplate', 'site')).toBeNull();
    expect(validateStyleValue('gridTemplate', ' site ')).toBeNull();
    expect(validateStyleValue('gridTemplateRows', 'site')).not.toBeNull();
    expect(parseGridTemplate('site')).toEqual({ css: TRACKS, fr: [] });
  });

  it('writes the site’s columns, its grid gutter between them, and the count its items keep inside', () => {
    expect(styleToCss('gridTemplate', 'site')).toEqual([
      `grid-template-columns: ${TRACKS}`,
      'column-gap: var(--so-grid-gutter, var(--so-space-lg))',
      '--_so-grid-cap: var(--so-grid-columns-at-width, var(--so-grid-columns, 12))'
    ]);
    // A grid with columns of its own starts the count again beneath its rules, so its items go where they ask.
    expect(styleFallbackCss('gridTemplate', '1fr 2fr')).toEqual(['--_so-grid-cap: initial']);
    expect(styleFallbackCss('columns', 3)).toEqual(['--_so-grid-cap: initial']);
    expect(styleFallbackCss('gridTemplate', 'site')).toEqual(['--_so-grid-cap: initial']);
  });

  it('applies from tablet up when set for all sizes, so phones keep their own columns', () => {
    expect(wideOnlyStyle('gridTemplate', SITE_GRID_PRESET)).toBe(true);
  });

  it('has no fr shares to drag, and no tracks of its own to edit', () => {
    expect(gridTemplateShares('site')).toBeNull();
    expect(readTrackList('site', 'columns')).toBeNull();
  });

  it('lays out as many columns at each width as the canvas’s column grid draws', () => {
    for (const own of [1, 4, 6, 8, 12, 16, 24])
      for (const size of SIZES) expect(siteGridColumnsAt(size, own), `${own} at ${size}`).toBe(siteColumns(VIEWPORT_PRESETS[size], own));
  });
});

describe('tokens.css', () => {
  /** The root's declarations, and the rules after it that set the count at the width shown. */
  const tokens = (s: ProjectState) => {
    const css = generateTokensCss(s);
    const root = /:root \{([^}]*)\}/.exec(css)?.[1] ?? '';
    return {
      root: new Map([...root.matchAll(/^\s*(--[\w-]+):\s*(.*);$/gm)].map((m) => [m[1], m[2]])),
      css
    };
  };

  it('works out the count on a tablet and a phone, so no repeat() count needs math', () => {
    const at = (count: string) => {
      const { root } = tokens(withColumns(count));
      return [root.get('--so-grid-columns'), root.get('--so-grid-columns-tablet'), root.get('--so-grid-columns-phone')];
    };
    expect(at('16')).toEqual(['16', '8', '4']);
    expect(at('6')).toEqual(['6', '6', '4']);
    expect(at('3')).toEqual(['3', '3', '3']);
  });

  it('uses each narrow size’s count under that size’s media query, and the site’s own on a desktop', () => {
    const { css } = tokens(site());
    expect(css).toContain(
      '@media (min-width: 768px) and (max-width: 1023.98px) {\n\t:root {\n\t\t--so-grid-columns-at-width: var(--so-grid-columns-tablet);\n\t}\n}'
    );
    expect(css).toContain(
      '@media (max-width: 767.98px) {\n\t:root {\n\t\t--so-grid-columns-at-width: var(--so-grid-columns-phone);\n\t}\n}'
    );
    expect(css).not.toMatch(/min-width: 1024px[^}]*grid-columns-at-width/);
  });

  it('is the only stylesheet a change to the site’s grid rewrites', () => {
    const page = (s: ProjectState) => {
      const home = s.pages[s.site.homePageId];
      home.nodes.n_grid = {
        id: 'n_grid',
        kind: 'element',
        tag: 'div',
        children: [],
        styles: { base: { layout: 'grid', gridTemplate: 'site' } }
      };
      home.rootIds.push('n_grid');
      return s;
    };
    const before = generateProject(page(site()));
    const after = generateProject(
      apply(page(site()), [
        { type: 'token.set', tokenId: GRID_COLUMNS, value: '6' },
        { type: 'token.set', tokenId: GRID_GUTTER, value: '40px' }
      ])
    );
    const changed = [...after.keys()].filter((k) => k.endsWith('.css') && after.get(k) !== before.get(k));
    expect(changed).toEqual([`${STYLES_DIR}/tokens.css`]);
  });
});

const installed = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

describe.skipIf(!installed)('a matched grid in the browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** A page whose grid holds two items, styled as the site's stylesheets write them. */
  function pageOf(state: ProjectState, grid: ResponsiveStyles, first: ResponsiveStyles, second: ResponsiveStyles = {}) {
    const home = state.pages[state.site.homePageId];
    home.nodes.n_grid = { id: 'n_grid', kind: 'element', tag: 'div', children: ['n_a', 'n_b'], styles: grid };
    home.nodes.n_a = { id: 'n_a', kind: 'element', tag: 'div', children: [], styles: first };
    home.nodes.n_b = { id: 'n_b', kind: 'element', tag: 'div', children: [], styles: second };
    home.rootIds.push('n_grid');
    return `<style>${generateTokensCss(state)}\n${generateSiteCss(state)}</style>
      <div id="grid" class="so-n-n_grid" style="width: 1000px"><div id="a" class="so-n-n_a"></div><div id="b" class="so-n-n_b"></div></div>`;
  }

  /** At each size: the grid's column count and gap, and where each item starts and ends, by line. */
  async function laidOut(html: string) {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      const out: Array<{ columns: number; gap: string; a: string; b: string }> = [];
      for (const size of SIZES) {
        await page.setViewportSize({ width: VIEWPORT_PRESETS[size], height: 800 });
        out.push(
          await page.evaluate(() => {
            const grid = document.getElementById('grid')!;
            const g = getComputedStyle(grid);
            // Each line's x, from the tracks laid out (implicit ones too), so a column the grid adds shows.
            const widths = g.gridTemplateColumns.split(' ').map(parseFloat);
            const gap = parseFloat(g.columnGap) || 0;
            const xs = [0];
            widths.forEach((w, i) => xs.push(xs[i] + w + (i < widths.length - 1 ? gap : 0)));
            const left = grid.getBoundingClientRect().left;
            const line = (x: number, end: boolean) => {
              // An item's right edge is the line less the gap after it.
              const i = xs.findIndex((at, n) => Math.abs((end && n < widths.length ? at - gap : at) - x) < 1);
              return i < 0 ? -1 : i + 1;
            };
            const lines = (id: string) => {
              const r = document.getElementById(id)!.getBoundingClientRect();
              return `${line(r.left - left, false)}-${line(r.right - left, true)}`;
            };
            return { columns: widths.length, gap: g.columnGap, a: lines('a'), b: lines('b') };
          })
        );
      }
      return out;
    } finally {
      await page.close();
    }
  }

  it('follows the site’s count and gutter, up to 8 columns on a tablet, and stacks on a phone', async () => {
    const html = pageOf(
      apply(withColumns('16'), [{ type: 'token.set', tokenId: GRID_GUTTER, value: '20px' }]),
      { base: { layout: 'grid', columns: 1, gridTemplate: 'site', gap: '8px' } },
      {}
    );
    const [phone, tablet, desktop] = await laidOut(html);
    expect(phone).toMatchObject({ columns: 1, gap: '8px' });
    expect(tablet).toMatchObject({ columns: 8, gap: '20px' });
    expect(desktop).toMatchObject({ columns: 16, gap: '20px' });
  });

  it('keeps an item’s start and span inside a site with fewer columns than it asks for', async () => {
    const html = pageOf(
      withColumns('4'),
      { base: { layout: 'grid', gridTemplate: 'site' } },
      { base: { columnStart: '3', columnSpan: '4' } },
      { base: { columnStart: '6', columnSpan: '6' } }
    );
    for (const at of (await laidOut(html)).slice(1)) {
      // Four columns and no more: the first runs from line 3 to the last, the second takes the last column.
      expect(at.columns).toBe(4);
      expect(at.a).toBe('3-5');
      expect(at.b).toBe('4-5');
    }
  });

  it('lets an item span as it asks in a grid with columns of its own', async () => {
    const html = pageOf(
      withColumns('4'),
      { base: { layout: 'grid', columns: 12 } },
      { base: { columnStart: '3', columnSpan: '4' } },
      { base: { columnStart: '6', columnSpan: '6' } }
    );
    const [, , desktop] = await laidOut(html);
    expect(desktop).toMatchObject({ columns: 12, a: '3-7', b: '6-12' });
  });
});
