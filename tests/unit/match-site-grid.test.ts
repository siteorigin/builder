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
import { STYLES_DIR, generateComponentsCss, generateProject, generateSiteCss } from '@generator/index';
import { generateTokensCss } from '@generator/tokens';
import {
  STYLE_PROP_MAP,
  VIEWPORT_PRESETS,
  gridTemplateShares,
  gridCapCss,
  gridItemsSelector,
  GRID_CAP_THROUGH_CODE_CSS,
  flattenStyles,
  parseGridTemplate,
  styleToCss,
  validateStyleValue,
  wideOnlyStyle
} from '@shared/styles';
import { readTrackList } from '@shared/grid-tracks';
import { GRID_COLUMNS, GRID_GUTTER, SITE_GRID_PRESET, siteGridColumnsAt } from '@shared/site-grid';
import { siteColumns } from '../../src/renderer/src/lib/column-grid';

const SIZES = ['phone', 'tablet', 'desktop'] as const;
const COUNT = 'var(--so-grid-columns-at-width, var(--so-grid-columns, 12))';
const TRACKS = `repeat(${COUNT}, minmax(0, 1fr))`;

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

  it('writes the site’s columns and its grid gutter between them', () => {
    expect(styleToCss('gridTemplate', 'site')).toEqual([
      `grid-template-columns: ${TRACKS}`,
      'column-gap: var(--so-grid-gutter, var(--so-space-lg))'
    ]);
  });

  it('folds a custom grid-column under a stronger start into the line it leaves', () => {
    const fold = (styles: ResponsiveStyles[]) => flattenStyles(styles.map((st, i) => ({ styles: st, strength: i + 1 })));
    expect(fold([{ base: { customCss: 'grid-column: --edge' } }, { base: { columnStart: '2' } }]).desktop).toEqual({
      columnStart: '2',
      customCss: 'grid-column-end: --edge'
    });
    expect(fold([{ base: { customCss: 'grid-column: +2 / 5' } }, { base: { columnStart: '8' } }]).desktop?.customCss).toBe(
      'grid-column-end: 5'
    );
    // A shorthand the browser drops whole is not split into a longhand it would keep.
    expect(fold([{ base: { customCss: 'grid-column: span / +5' } }, { base: { columnStart: '3' } }]).desktop?.customCss).not.toBe(
      'grid-column-end: +5'
    );
    for (const start of ['2 foo', 'foo 2', 'span foo', 'span 2 foo', '01', '--7', '-1', 'foo', 'auto'])
      expect(fold([{ base: { customCss: `grid-column: ${start} / -1` } }, { base: { columnStart: '2' } }]).desktop?.customCss, start).toBe(
        'grid-column-end: -1'
      );
    // Nothing of one the browser drops, so the stronger start stays held to the grid.
    expect(fold([{ base: { customCss: 'grid-column: span' } }, { base: { columnStart: '8' } }]).desktop).toEqual({ columnStart: '8' });
    // A keyword alone sets both lines: the end is kept, the start is the stronger one's.
    expect(fold([{ base: { customCss: 'grid-column: initial' } }, { base: { columnStart: '8' } }]).desktop?.customCss).toBe(
      'grid-column-end: initial'
    );
    expect(fold([{ base: { customCss: 'grid-column: inherit / 5' } }, { base: { columnStart: '3' } }]).desktop?.customCss).not.toBe(
      'grid-column-end: 5'
    );
  });

  it('names a grid’s items through the boxes that lay out as none', () => {
    expect(gridItemsSelector('.g')).toBe('.g > *, .g > picture > img');
    // A converted component's stylesheet takes each one whole as global.
    expect(gridItemsSelector('.g', (s) => `:global(${s})`)).toBe(':global(.g > *), :global(.g > picture > img)');
  });

  it('passes the hold through the canvas’s code wrappers, and writes nothing of them for the website', () => {
    const state = withColumns('4');
    // In components.css, which the page canvas and a component previewed alone both load.
    expect(generateComponentsCss(state, true)).toContain(GRID_CAP_THROUGH_CODE_CSS);
    expect(generateComponentsCss(state)).not.toContain('data-so-code');
  });

  it('holds the grid’s items to the site’s count, and any other columns to none', () => {
    expect(gridCapCss('gridTemplate', 'site')).toBe(`--_so-grid-cap: ${COUNT}`);
    expect(gridCapCss('gridTemplate', '1fr 2fr')).toBe('--_so-grid-cap: initial');
    expect(gridCapCss('columns', 3)).toBe('--_so-grid-cap: initial');
    // Nothing for another property, or a value the stylesheet does not write.
    expect(gridCapCss('gap', '8px')).toBeNull();
    expect(gridCapCss('gridTemplate', 'nonsense(')).toBeNull();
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
      '@media (min-width: 768px) and (max-width: 1023.98px) {\n\t:where(:root) {\n\t\t--so-grid-columns-at-width: var(--so-grid-columns-tablet);\n\t}\n}'
    );
    expect(css).toContain(
      '@media (max-width: 767.98px) {\n\t:where(:root) {\n\t\t--so-grid-columns-at-width: var(--so-grid-columns-phone);\n\t}\n}'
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

  type Box = { id: string; styles: ResponsiveStyles; children?: Box[]; code?: boolean };
  /**
   * A page of the boxes, styled as the site's stylesheets write a page's own elements, the outer one 1000px wide; on the
   * editor's canvas (`instrument`) a `code` box sits in the wrapper the canvas gives a code component.
   */
  function pageOf(state: ProjectState, root: Box, instrument = false) {
    const home = state.pages[state.site.homePageId];
    const add = (b: Box): string => {
      home.nodes[`n_${b.id}`] = {
        id: `n_${b.id}`,
        kind: 'element',
        tag: 'div',
        children: (b.children ?? []).map((c) => `n_${c.id}`),
        styles: b.styles
      };
      const box = `<div id="${b.id}" class="so-n-n_${b.id}">${(b.children ?? []).map(add).join('')}</div>`;
      return b.code && instrument ? `<div style="display: contents" data-so-code="true">${box}</div>` : box;
    };
    const markup = add(root);
    home.rootIds.push(`n_${root.id}`);
    return `<style>${generateTokensCss(state)}\n${generateComponentsCss(state, instrument)}\n${generateSiteCss(state, instrument)}\n#${root.id} { width: 1000px; }</style>${markup}`;
  }

  /**
   * At each size: each named box's grid (its column count and gap) and where it sits in the grid around it, as
   * `first-last` lines read from the tracks laid out, implicit ones too, so a column the grid adds shows.
   */
  const MEASURE = `(ids) => Object.fromEntries(ids.map((id) => {
    const el = document.getElementById(id);
    const own = getComputedStyle(el);
    // The grid it is an item of, past any box that lays out as none (a code component's wrapper on the canvas).
    let grid = el.parentElement;
    while (getComputedStyle(grid).display === 'contents') grid = grid.parentElement;
    const g = getComputedStyle(grid);
    const widths = g.gridTemplateColumns === 'none' ? [] : g.gridTemplateColumns.split(' ').map(parseFloat);
    // The gap as laid out: a computed column-gap with a percentage in it is the expression, not its length.
    const usedGap = (box, widths) => widths.length > 1 ? (box.clientWidth - widths.reduce((a, b) => a + b, 0)) / (widths.length - 1) : 0;
    const gap = usedGap(grid, widths);
    const starts = [], ends = [];
    let x = 0;
    for (const w of widths) { starts.push(x); ends.push(x + w); x += w + gap; }
    const left = grid.getBoundingClientRect().left;
    const r = el.getBoundingClientRect();
    const first = starts.findIndex((at) => Math.abs(at - (r.left - left)) < 1);
    const last = ends.findIndex((at) => Math.abs(at - (r.right - left)) < 1);
    const mine = own.gridTemplateColumns === 'none' ? [] : own.gridTemplateColumns.split(' ').map(parseFloat);
    return [id, { columns: mine.length, gap: Math.round(usedGap(el, mine) * 100) / 100, at: first < 0 || last < 0 ? '?' : (first + 1) + '-' + (last + 2) }];
  }))`;
  async function laidOut(html: string, ids: string[]) {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      const out: Array<Record<string, { columns: number; gap: number; at: string }>> = [];
      for (const size of SIZES) {
        await page.setViewportSize({ width: VIEWPORT_PRESETS[size], height: 800 });
        out.push(await page.evaluate(`(${MEASURE})(${JSON.stringify(ids)})`));
      }
      return out;
    } finally {
      await page.close();
    }
  }

  it('follows the site’s count and gutter, up to 8 columns on a tablet, and stacks on a phone', async () => {
    const html = pageOf(apply(withColumns('16'), [{ type: 'token.set', tokenId: GRID_GUTTER, value: '20px' }]), {
      id: 'grid',
      styles: { base: { layout: 'grid', columns: 1, gridTemplate: 'site', gap: '8px' } },
      children: [{ id: 'a', styles: {} }]
    });
    const [phone, tablet, desktop] = (await laidOut(html, ['grid'])).map((m) => m.grid);
    expect(phone).toMatchObject({ columns: 1 });
    expect(tablet).toMatchObject({ columns: 8, gap: 20 });
    expect(desktop).toMatchObject({ columns: 16, gap: 20 });
  });

  it('keeps an item’s start and span inside a site with fewer columns than it asks for', async () => {
    const html = pageOf(withColumns('4'), {
      id: 'grid',
      styles: { base: { layout: 'grid', gridTemplate: 'site' } },
      children: [
        { id: 'a', styles: { base: { columnStart: '3', columnSpan: '4' } } },
        { id: 'b', styles: { base: { columnStart: '6', columnSpan: '6' } } },
        { id: 'c', styles: { base: { columnSpan: '6' } } }
      ]
    });
    for (const at of (await laidOut(html, ['grid', 'a', 'b', 'c'])).slice(1)) {
      // Four columns and no more: the first runs from line 3 to the last, the second takes the last column, the
      // third all four.
      expect(at.grid.columns).toBe(4);
      expect([at.a.at, at.b.at, at.c.at]).toEqual(['3-5', '4-5', '1-5']);
    }
  });

  it('holds a grid of its own placed in one to the site’s columns, and lets its items go where they ask', async () => {
    const html = pageOf(withColumns('4'), {
      id: 'grid',
      styles: { base: { layout: 'grid', gridTemplate: 'site' } },
      children: [
        {
          id: 'inner',
          styles: { base: { layout: 'grid', columns: 6, columnStart: '3', columnSpan: '4' } },
          children: [{ id: 'cell', styles: { base: { columnStart: '2', columnSpan: '5' } } }]
        }
      ]
    });
    const desktop = (await laidOut(html, ['grid', 'inner', 'cell']))[2];
    expect(desktop.grid.columns).toBe(4);
    expect(desktop.inner).toMatchObject({ columns: 6, at: '3-5' });
    expect(desktop.cell.at).toBe('2-7');
  });

  it('places a grid that matches the site’s as its own grid asks, and lets columns of a size’s own release its items', async () => {
    const html = pageOf(withColumns('4'), {
      id: 'outer',
      styles: { base: { layout: 'grid', columns: 12 } },
      children: [
        {
          id: 'grid',
          styles: {
            base: { layout: 'grid', gridTemplate: 'site', columnStart: '6', columnSpan: '6' },
            desktop: { gridTemplate: '1fr 1fr 1fr 1fr 1fr 1fr' }
          },
          children: [{ id: 'a', styles: { base: { columnStart: '2', columnSpan: '5' } } }]
        }
      ]
    });
    const [, tablet, desktop] = await laidOut(html, ['grid', 'a']);
    // Its own place in the twelve columns around it is not the site's to hold.
    expect(desktop.grid).toMatchObject({ columns: 6, at: '6-12' });
    expect(tablet.grid).toMatchObject({ columns: 4, at: '6-12' });
    // Desktop's own six columns take the site's count away: the item spans the five it asks for.
    expect(desktop.a.at).toBe('2-7');
    expect(tablet.a.at).toBe('2-5');
  });

  it('holds the items to the site’s columns where a container width matches them, and lets them go where it sets its own', async () => {
    const html = pageOf(withColumns('4'), {
      id: 'outer',
      styles: { base: { containerType: 'inline-size' } },
      children: [
        {
          id: 'grid',
          styles: { base: { layout: 'grid', columns: 6 }, 'cq-wide': { gridTemplate: 'site' } },
          children: [{ id: 'a', styles: { base: { columnStart: '3', columnSpan: '4' } } }]
        }
      ]
    });
    // The outer box is 1000px wide: the container's wide range, at every screen size.
    const desktop = (await laidOut(html, ['grid', 'a']))[2];
    expect(desktop.grid.columns).toBe(4);
    expect(desktop.a.at).toBe('3-5');
  });

  it('holds a code component to the site’s columns through its wrapper on the canvas', async () => {
    const grid = (id: string): Box => ({
      id: 'outer',
      styles: {},
      children: [
        {
          id: 'grid',
          styles: { base: { layout: 'grid', gridTemplate: 'site' } },
          children: [{ id, code: true, styles: { base: { columnStart: '6', columnSpan: '2' } } }]
        }
      ]
    });
    const canvas = (await laidOut(pageOf(withColumns('4'), grid('a'), true), ['grid', 'a']))[2];
    const site = (await laidOut(pageOf(withColumns('4'), grid('b')), ['grid', 'b']))[2];
    expect([canvas.grid.columns, canvas.a.at]).toEqual([4, '4-5']);
    expect(site.b.at).toBe(canvas.a.at);
  });

  it('holds a start folded over a weaker custom grid-column to the site’s columns (detach)', async () => {
    const item = flattenStyles([
      { styles: { base: { customCss: 'grid-column: 2 / 5' } }, strength: 1 },
      { styles: { base: { columnStart: '6' } }, strength: 2 }
    ]);
    const html = pageOf(withColumns('4'), {
      id: 'outer',
      styles: {},
      children: [{ id: 'grid', styles: { base: { layout: 'grid', gridTemplate: 'site' } }, children: [{ id: 'a', styles: item }] }]
    });
    const desktop = (await laidOut(html, ['grid', 'a']))[2];
    // The start holds at the last column; the custom CSS keeps its end line.
    expect([desktop.grid.columns, desktop.a.at]).toEqual([4, '4-5']);
  });

  it('lets an item span as it asks in a grid with columns of its own', async () => {
    const html = pageOf(withColumns('4'), {
      id: 'grid',
      styles: { base: { layout: 'grid', columns: 12 } },
      children: [
        { id: 'a', styles: { base: { columnStart: '3', columnSpan: '4' } } },
        { id: 'b', styles: { base: { columnStart: '6', columnSpan: '6' } } }
      ]
    });
    const desktop = (await laidOut(html, ['grid', 'a', 'b']))[2];
    expect(desktop.grid.columns).toBe(12);
    expect([desktop.a.at, desktop.b.at]).toEqual(['3-7', '6-12']);
  });
});
