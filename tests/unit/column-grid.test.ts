/**
 * The canvas's column grid (#4514): by default the columns fill the site's container as the page lays it out at the
 * preview width (its widest content, its margin to the window's edge as the gutter too), 12, 8 or 4 of them by the
 * width; every size can be set instead, and settings read back from storage keep only what is valid.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  autoColumns,
  COLUMN_GRID_DEFAULTS,
  COLUMN_GRID_LIMITS,
  columnGridLayout,
  gridFill,
  parseColumnGridSettings,
  SITE_CONTAINER_FALLBACK,
  type ColumnGridSettings
} from '../../src/renderer/src/lib/column-grid';
import { VIEWPORT_PRESETS } from '@shared/styles';

const settings = (over: Partial<ColumnGridSettings> = {}): ColumnGridSettings => ({ ...COLUMN_GRID_DEFAULTS, ...over });
const site = { content: 1200, gutter: 40 };

describe('the column grid', () => {
  it('fill the site’s content box, centred, with its margin as the gutter, 12 columns on a desktop', () => {
    const g = columnGridLayout(1280, settings(), site)!;
    // 1280 less two 40px margins is 1200, the content's widest.
    expect(g.left).toBe(40);
    expect(g.width).toBe(1200);
    expect(g.gutter).toBe(40);
    expect(g.columns).toHaveLength(12);
    const col = (1200 - 11 * 40) / 12;
    expect(g.columns[0]).toEqual({ left: 40, width: col });
    expect(g.columns[1].left).toBeCloseTo(40 + col + 40);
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
    const tablet = columnGridLayout(VIEWPORT_PRESETS.tablet, settings(), { content: 1200, gutter: 30 })!;
    expect(tablet.columns).toHaveLength(8);
    expect(tablet.left).toBe(30);
    expect(tablet.width).toBe(VIEWPORT_PRESETS.tablet - 60);
    const phone = columnGridLayout(VIEWPORT_PRESETS.phone, settings(), { content: 1200, gutter: 20 })!;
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

  it('fall back to set sizes where the page has not said', () => {
    const g = columnGridLayout(1280, settings(), { content: null, gutter: null })!;
    expect(g.width).toBe(SITE_CONTAINER_FALLBACK.content);
    expect(g.gutter).toBe(SITE_CONTAINER_FALLBACK.gutter);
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
      parseColumnGridSettings({ columns: 99, gutter: -5, margin: 12.6, maxWidth: 'wide', color: '#ABCDEF', opacity: 0, numbers: true, snap: true })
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
