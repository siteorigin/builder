/**
 * The canvas's column grid (#4514): by default the columns fill the site's container as the page lays it out at the
 * preview width (its widest content, within its margin to the window's edge), on the site's own grid (#4899): its
 * column count at desktop widths, no more than 8 or 4 at tablet and phone widths, and its gutter between columns.
 * Every size can be set instead,
 * and settings read back from storage keep only what is valid.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  autoColumns,
  COLUMN_GRID_DEFAULTS,
  COLUMN_GRID_LIMITS,
  columnGridLayout,
  gridFill,
  gridNumberInk,
  parseColumnGridSettings,
  onColumnNumber,
  placeColumnGridPopover,
  readGridColor,
  readGridField,
  SITE_GRID_FALLBACK,
  siteColumns,
  siteGridValues,
  type ColumnGridSettings,
  type SiteGrid
} from '../../src/renderer/src/lib/column-grid';
import { VIEWPORT_PRESETS } from '@shared/styles';

const settings = (over: Partial<ColumnGridSettings> = {}): ColumnGridSettings => ({ ...COLUMN_GRID_DEFAULTS, ...over });
/** A site with no grid of its own, as a theme without the grid tokens has. */
const site: SiteGrid = { content: 1200, margin: 40, columns: null, gutter: null };
/** Foundation's defaults at a desktop width: a 40px page margin, and 12 columns 24px apart. */
const foundation: SiteGrid = { content: 1200, margin: 40, columns: 12, gutter: 24 };

describe('the column grid', () => {
  it('fill the site’s content box, centred within its margin, on its own 12 columns and gutter', () => {
    const g = columnGridLayout(1280, settings(), foundation)!;
    // 1280 less two 40px margins is 1200, the content's widest.
    expect(g.left).toBe(40);
    expect(g.width).toBe(1200);
    // The gutter between columns is the site's grid gutter, not its 40px page margin.
    expect(g.gutter).toBe(24);
    expect(g.columns).toHaveLength(12);
    const col = (1200 - 11 * 24) / 12;
    expect(g.columns[0]).toEqual({ left: 40, width: col });
    expect(g.columns[1].left).toBeCloseTo(40 + col + 24);
    // The last column ends where the content box does.
    const last = g.columns[11];
    expect(last.left + last.width).toBeCloseTo(1240);
  });

  it('centre a content box held at its widest on a wider page', () => {
    const g = columnGridLayout(1600, settings(), site)!;
    expect(g.width).toBe(1200);
    expect(g.left).toBe(200);
  });

  it('take 8 columns on a tablet and 4 on a phone, the margins taking what the content can’t', () => {
    const tablet = columnGridLayout(VIEWPORT_PRESETS.tablet, settings(), { ...site, margin: 30 })!;
    expect(tablet.columns).toHaveLength(8);
    expect(tablet.left).toBe(30);
    expect(tablet.width).toBe(VIEWPORT_PRESETS.tablet - 60);
    const phone = columnGridLayout(VIEWPORT_PRESETS.phone, settings(), { ...site, margin: 20 })!;
    expect(phone.columns).toHaveLength(4);
    expect(phone.width).toBe(350);
    expect([autoColumns(1280), autoColumns(1024), autoColumns(1023), autoColumns(768), autoColumns(767)]).toEqual([12, 12, 8, 8, 4]);
  });

  it('use what is set in place of the site’s sizes', () => {
    const g = columnGridLayout(1280, settings({ columns: 6, gutter: 20, margin: 100, maxWidth: 960 }), site)!;
    expect(g.columns).toHaveLength(6);
    expect(g.width).toBe(960);
    expect(g.left).toBe(160);
    expect(g.gutter).toBe(20);
    expect(g.columns[0].width).toBeCloseTo((960 - 5 * 20) / 6);
    // A margin wider than the max width leaves: the content is narrower than the max width.
    expect(columnGridLayout(1000, settings({ margin: 200, maxWidth: 960 }), site)!.width).toBe(600);
    // No gutter and no margin are sizes too, not the site's.
    const flush = columnGridLayout(1000, settings({ columns: 4, gutter: 0, margin: 0 }), site)!;
    expect(flush.gutter).toBe(0);
    expect(flush.left).toBe(0);
    expect(flush.columns.map((c) => c.left)).toEqual([0, 250, 500, 750]);
  });

  it('line up with a three-card row laid out on the site’s gutter, edge for edge', () => {
    // Three cards filling the content box with the grid gutter between them, as Services grid lays them out.
    const g = columnGridLayout(1280, settings(), foundation)!;
    const card = (1200 - 2 * 24) / 3;
    for (const i of [0, 1, 2]) {
      const first = g.columns[i * 4];
      const last = g.columns[i * 4 + 3];
      expect(first.left).toBeCloseTo(40 + i * (card + 24));
      expect(last.left + last.width).toBeCloseTo(40 + i * (card + 24) + card);
    }
  });

  it('take the site’s count at desktop widths, and no more than a narrower width takes', () => {
    const six = { ...foundation, columns: 6 };
    expect(columnGridLayout(1280, settings(), six)!.columns).toHaveLength(6);
    expect(columnGridLayout(VIEWPORT_PRESETS.tablet, settings(), six)!.columns).toHaveLength(6);
    expect(columnGridLayout(VIEWPORT_PRESETS.phone, settings(), six)!.columns).toHaveLength(4);
    expect(columnGridLayout(VIEWPORT_PRESETS.tablet, settings(), foundation)!.columns).toHaveLength(8);
    // A count that is no whole number in range is no count: the width's own is taken.
    expect([siteColumns(1280, 16), siteColumns(VIEWPORT_PRESETS.tablet, 16), siteColumns(VIEWPORT_PRESETS.phone, 2)]).toEqual([16, 8, 2]);
    expect([siteColumns(1280, 0), siteColumns(1280, 30), siteColumns(1280, 7.5), siteColumns(1280, null)]).toEqual([12, 12, 12, 12]);
    // A count set in the grid's settings is taken whatever the site says.
    expect(columnGridLayout(1280, settings({ columns: 3 }), foundation)!.columns).toHaveLength(3);
  });

  it('take the site’s gutter changed, its margin unchanged', () => {
    const g = columnGridLayout(1280, settings(), { ...foundation, gutter: 40, margin: 20 })!;
    expect(g.gutter).toBe(40);
    expect(g.left).toBe(40);
    expect(columnGridLayout(1240, settings(), { ...foundation, margin: 20 })!.left).toBe(20);
  });

  it('fall back to set sizes where the page has not said, never the margin for the gutter', () => {
    const g = columnGridLayout(1280, settings(), { content: null, margin: null, columns: null, gutter: null })!;
    expect(g.width).toBe(SITE_GRID_FALLBACK.content);
    expect(g.left).toBe((1280 - SITE_GRID_FALLBACK.content) / 2);
    expect(g.gutter).toBe(SITE_GRID_FALLBACK.gutter);
    expect(g.columns).toHaveLength(12);
    // A theme with a page margin but no grid: the columns keep the common gutter, not the 40px margin.
    expect(columnGridLayout(1280, settings(), site)!.gutter).toBe(SITE_GRID_FALLBACK.gutter);
  });

  it('narrow a gutter too wide for its columns, and draw nothing where the margins leave no room', () => {
    const g = columnGridLayout(400, settings({ columns: 12, gutter: 100, margin: 0 }), site)!;
    expect(g.columns).toHaveLength(12);
    expect(g.columns.every((c) => c.width >= 1)).toBe(true);
    expect(g.columns[11].left + g.columns[11].width).toBeCloseTo(400);
    // One column has no gutter.
    expect(columnGridLayout(400, settings({ columns: 1 }), site)!.gutter).toBe(0);
    expect(columnGridLayout(300, settings({ margin: 150 }), site)).toBeNull();
    expect(columnGridLayout(0, settings(), site)).toBeNull();
  });

  it('keep only valid settings read back from storage', () => {
    expect(parseColumnGridSettings(null)).toEqual(COLUMN_GRID_DEFAULTS);
    expect(parseColumnGridSettings('nonsense')).toEqual(COLUMN_GRID_DEFAULTS);
    expect(
      parseColumnGridSettings({
        columns: 99,
        gutter: -5,
        margin: 12.6,
        maxWidth: 'wide',
        color: '#ABCDEF',
        opacity: 0,
        numbers: true,
        snap: true
      })
    ).toEqual({ columns: 24, gutter: 0, margin: 13, maxWidth: null, color: '#abcdef', opacity: 5, numbers: true, snap: true });
    expect(parseColumnGridSettings({ maxWidth: 50 }).maxWidth).toBe(COLUMN_GRID_LIMITS.maxWidth.min);
    expect(parseColumnGridSettings({ maxWidth: 1e9 }).maxWidth).toBe(COLUMN_GRID_LIMITS.maxWidth.max);
    expect(parseColumnGridSettings({ color: 'red', opacity: Number.NaN, numbers: 'yes', snap: 1 })).toMatchObject({
      color: COLUMN_GRID_DEFAULTS.color,
      opacity: COLUMN_GRID_DEFAULTS.opacity,
      numbers: false,
      snap: false
    });
  });
});

describe('the column grid’s settings popover (#4895)', () => {
  it('reads each field as it is typed: a whole number in range, an empty size as the site’s, anything else refused', () => {
    expect(readGridField('columns', '8')).toEqual({ value: 8 });
    expect(readGridField('maxWidth', ' 1200 ')).toEqual({ value: 1200 });
    expect(readGridField('gutter', '')).toEqual({ value: null });
    // The prefixes typed on the way to a valid width set nothing, so the grid keeps its last good width meanwhile.
    for (const text of ['1', '12', '120']) expect(readGridField('maxWidth', text), text).toHaveProperty('problem');
    expect(readGridField('columns', '2.5')).toEqual({ problem: 'Use a whole number from 1 to 24.' });
    expect(readGridField('margin', '12px')).toHaveProperty('problem');
    // Opacity always has a value.
    expect(readGridField('opacity', '')).toEqual({ problem: 'Type a number from 5 to 100.' });
    expect(readGridField('opacity', '40')).toEqual({ value: 40 });
    expect(readGridField('gutter', '201')).toHaveProperty('problem');
    expect(parseColumnGridSettings({ snap: false }).snap).toBe(false);
  });

  it('hangs under its anchor and beside the canvas’s middle, never over it', () => {
    const canvas = { left: 0, right: 1600 };
    // Under a toggle right of the middle, its right edge with the toggle’s, it would cover the middle: it moves right.
    expect(placeColumnGridPopover({ left: 900, right: 944, bottom: 46 }, 320, 1600, canvas)).toEqual({ left: 824, top: 52 });
    // Already clear of the middle, it keeps to its anchor.
    expect(placeColumnGridPopover({ left: 1300, right: 1344, bottom: 46 }, 320, 1600, canvas)).toEqual({ left: 1024, top: 52 });
    // No room right of the middle: it goes left of it.
    expect(placeColumnGridPopover({ left: 660, right: 700, bottom: 46 }, 320, 1000, { left: 300, right: 1000 })).toEqual({
      left: 306,
      top: 52
    });
    // Too narrow either side, it stays as near its anchor as the window allows.
    expect(placeColumnGridPopover({ left: 200, right: 240, bottom: 46 }, 320, 400, { left: 0, right: 400 })).toEqual({ left: 8, top: 52 });
    // With no canvas on screen, under its anchor.
    expect(placeColumnGridPopover({ left: 900, right: 944, bottom: 46 }, 320, 1600, null)).toEqual({ left: 624, top: 52 });
    // Clear of the middle on its left, it keeps to its anchor too.
    expect(placeColumnGridPopover({ left: 400, right: 440, bottom: 46 }, 320, 1600, canvas)).toEqual({ left: 120, top: 52 });
  });

  it('hangs beside the page when the window has room right or left of it, so no column is covered', () => {
    const canvas = { left: 300, right: 1300 };
    const page = { left: 336, right: 1284 };
    // Under a toggle over the page: right of the page, over the Inspector.
    expect(placeColumnGridPopover({ left: 877, right: 920, bottom: 46 }, 320, 1680, canvas, page)).toEqual({ left: 1296, top: 52 });
    // Its anchor already clear of the page: it keeps to the anchor.
    expect(placeColumnGridPopover({ left: 1600, right: 1640, bottom: 46 }, 320, 1680, canvas, page)).toEqual({ left: 1320, top: 52 });
    // No room right of a wide page, room left of it: left of the page.
    expect(
      placeColumnGridPopover({ left: 877, right: 920, bottom: 46 }, 320, 1680, { left: 300, right: 1680 }, { left: 400, right: 1600 })
    ).toEqual({ left: 68, top: 52 });
    // No room either side: beside the canvas's middle, as before.
    expect(
      placeColumnGridPopover({ left: 900, right: 944, bottom: 46 }, 320, 1600, { left: 0, right: 1600 }, { left: 100, right: 1500 })
    ).toEqual({
      left: 824,
      top: 52
    });
  });

  it('reads a hex colour with or without its #, and refuses anything else', () => {
    expect(readGridColor('FF4D6D')).toEqual({ value: '#ff4d6d' });
    expect(readGridColor(' #00aaFF ')).toEqual({ value: '#00aaff' });
    expect(readGridColor('F4D')).toHaveProperty('problem');
    expect(readGridColor('red')).toHaveProperty('problem');
    expect(readGridColor('')).toHaveProperty('problem');
  });

  it('gives the site’s own values at the measured width, as whole numbers, or none before the page has measured', () => {
    expect(siteGridValues(null)).toBeNull();
    expect(siteGridValues({ ...foundation, width: 0 })).toBeNull();
    expect(siteGridValues({ ...foundation, width: 1280 })).toEqual({ columns: 12, maxWidth: 1200, margin: 40, gutter: 24 });
    // A tablet width takes no more than 8 of the site's 12; a fractional size is rounded; a size the site has not set
    // is the fallback the grid draws.
    expect(siteGridValues({ content: null, margin: 39.6, columns: 12, gutter: null, width: 800 })).toEqual({
      columns: 8,
      maxWidth: SITE_GRID_FALLBACK.content,
      margin: 40,
      gutter: SITE_GRID_FALLBACK.gutter
    });
  });

  it('writes the column numbers in white, or in a dark ink where white would fall under 4.5:1', () => {
    expect(gridNumberInk('#1766c0')).toBe('#ffffff');
    // The default pink: white is about 3.2:1, the dark ink holds 4.5:1.
    expect(gridNumberInk(COLUMN_GRID_DEFAULTS.color)).toBe('#141b2d');
    expect(gridNumberInk('#ffe066')).toBe('#141b2d');
    // A mid grey where neither preferred ink reaches 4.5:1: the better of white and black.
    expect(gridNumberInk('#777777')).toBe('#000000');
  });

  it('finds a right-click on a column’s number, and only there', () => {
    const rect = (left: number, top: number) => ({ left, top, right: left + 20, bottom: top + 16 });
    const numbers = [rect(100, 60), rect(300, 60)];
    const root = {
      querySelectorAll: (q: string) => {
        expect(q).toBe('[data-testid="column-grid"] .ov-grid-num');
        return numbers.map((r) => ({ getBoundingClientRect: () => r }));
      }
    };
    expect(onColumnNumber(110, 68, root)).toBe(true);
    expect(onColumnNumber(320, 76, root)).toBe(true);
    // Beside a number, or under the row of them, is the page's own right-click.
    expect(onColumnNumber(200, 68, root)).toBe(false);
    expect(onColumnNumber(110, 90, root)).toBe(false);
    expect(onColumnNumber(110, 50, root)).toBe(false);
    expect(onColumnNumber(90, 68, root)).toBe(false);
    expect(onColumnNumber(110, 68, { querySelectorAll: () => [] })).toBe(false);
  });
});

describe('the column grid’s colour', () => {
  it('tints each column with the colour at the opacity set', () => {
    expect(gridFill('#ff4d6d', 0.12)).toBe('rgb(255 77 109 / 0.12)');
    expect(gridFill('#000000', 1)).toBe('rgb(0 0 0 / 1)');
    expect(gridFill('#0a0b0c', 1 / 3)).toBe('rgb(10 11 12 / 0.333)');
  });
});

describe('the column grid’s settings on this computer', () => {
  const kept = new Map<string, string>();
  // Loaded by its path, as the renderer's modules are in the other tests: this test's type check is Node's.
  let store: {
    getState: () => { columnGrid: ColumnGridSettings; columnGridShown: boolean };
    setColumnGrid: (change: Partial<ColumnGridSettings>) => void;
  };
  beforeAll(async () => {
    // The renderer's store reads the preload bridge, and its saved settings, as it loads.
    vi.stubGlobal('window', {
      builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } },
      addEventListener: () => {},
      removeEventListener: () => {}
    });
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k)
    });
    kept.set('siteorigin.columnGrid', JSON.stringify({ columns: 6, color: 'not a colour' }));
    const load = (path: string) => import(/* @vite-ignore */ path);
    store = await load('../../src/renderer/src/store');
  });

  it('start from what was kept, valid parts only, with the grid itself off', () => {
    expect(store.getState().columnGrid).toEqual({ ...COLUMN_GRID_DEFAULTS, columns: 6 });
    expect(store.getState().columnGridShown).toBe(false);
  });

  it('are kept as they change, cleaned of anything out of range', () => {
    store.setColumnGrid({ gutter: 16, opacity: 400, numbers: true, snap: true });
    const now = { ...COLUMN_GRID_DEFAULTS, columns: 6, gutter: 16, opacity: 100, numbers: true, snap: true };
    expect(store.getState().columnGrid).toEqual(now);
    expect(JSON.parse(kept.get('siteorigin.columnGrid')!)).toEqual(now);
    // Emptied back to the site's own.
    store.setColumnGrid({ columns: null, gutter: null });
    expect(store.getState().columnGrid).toMatchObject({ columns: null, gutter: null });
    expect(JSON.parse(kept.get('siteorigin.columnGrid')!)).toMatchObject({ columns: null, gutter: null });
  });
});
