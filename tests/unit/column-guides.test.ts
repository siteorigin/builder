/**
 * The canvas's column guides (#4514): by default the columns fill the site's container as the page lays it out at the
 * preview width (its widest content, its margin to the window's edge as the gutter too), 12, 8 or 4 of them by the
 * width; every size can be set instead, and settings read back from storage keep only what is valid.
 */
import { describe, expect, it } from 'vitest';
import {
  autoColumns,
  COLUMN_GUIDE_DEFAULTS,
  columnGuideLayout,
  parseColumnGuideSettings,
  SITE_CONTAINER_FALLBACK,
  type ColumnGuideSettings
} from '../../src/renderer/src/lib/column-guides';
import { VIEWPORT_PRESETS } from '@shared/styles';

const settings = (over: Partial<ColumnGuideSettings> = {}): ColumnGuideSettings => ({ ...COLUMN_GUIDE_DEFAULTS, ...over });
const site = { content: 1200, gutter: 40 };

describe('the column guides', () => {
  it('fill the site’s content box, centred, with its margin as the gutter, 12 columns on a desktop', () => {
    const g = columnGuideLayout(1280, settings(), site)!;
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
    const g = columnGuideLayout(1600, settings(), site)!;
    expect(g.width).toBe(1200);
    expect(g.left).toBe(200);
  });

  it('take 8 columns on a tablet and 4 on a phone, the margins taking what the content can’t', () => {
    const tablet = columnGuideLayout(VIEWPORT_PRESETS.tablet, settings(), { content: 1200, gutter: 30 })!;
    expect(tablet.columns).toHaveLength(8);
    expect(tablet.left).toBe(30);
    expect(tablet.width).toBe(VIEWPORT_PRESETS.tablet - 60);
    const phone = columnGuideLayout(VIEWPORT_PRESETS.phone, settings(), { content: 1200, gutter: 20 })!;
    expect(phone.columns).toHaveLength(4);
    expect(phone.width).toBe(350);
    expect([autoColumns(1280), autoColumns(1024), autoColumns(1023), autoColumns(768), autoColumns(767)]).toEqual([12, 12, 8, 8, 4]);
  });

  it('use what is set in place of the site’s sizes', () => {
    const g = columnGuideLayout(1280, settings({ columns: 6, gutter: 20, margin: 100, maxWidth: 960 }), site)!;
    expect(g.columns).toHaveLength(6);
    expect(g.width).toBe(960);
    expect(g.left).toBe(160);
    expect(g.gutter).toBe(20);
    expect(g.columns[0].width).toBeCloseTo((960 - 5 * 20) / 6);
    // A margin wider than the max width leaves: the content is narrower than the max width.
    expect(columnGuideLayout(1000, settings({ margin: 200, maxWidth: 960 }), site)!.width).toBe(600);
  });

  it('fall back to set sizes where the page has not said', () => {
    const g = columnGuideLayout(1280, settings(), { content: null, gutter: null })!;
    expect(g.width).toBe(SITE_CONTAINER_FALLBACK.content);
    expect(g.gutter).toBe(SITE_CONTAINER_FALLBACK.gutter);
  });

  it('narrow a gutter too wide for its columns, and draw nothing where the margins leave no room', () => {
    const g = columnGuideLayout(400, settings({ columns: 12, gutter: 100, margin: 0 }), site)!;
    expect(g.columns).toHaveLength(12);
    expect(g.columns.every((c) => c.width >= 1)).toBe(true);
    expect(g.columns[11].left + g.columns[11].width).toBeCloseTo(400);
    // One column has no gutter.
    expect(columnGuideLayout(400, settings({ columns: 1 }), site)!.gutter).toBe(0);
    expect(columnGuideLayout(300, settings({ margin: 150 }), site)).toBeNull();
    expect(columnGuideLayout(0, settings(), site)).toBeNull();
  });

  it('keep only valid settings read back from storage', () => {
    expect(parseColumnGuideSettings(null)).toEqual(COLUMN_GUIDE_DEFAULTS);
    expect(parseColumnGuideSettings('nonsense')).toEqual(COLUMN_GUIDE_DEFAULTS);
    expect(
      parseColumnGuideSettings({ columns: 99, gutter: -5, margin: 12.6, maxWidth: 'wide', color: '#ABCDEF', opacity: 0, numbers: true })
    ).toEqual({ columns: 24, gutter: 0, margin: 13, maxWidth: null, color: '#abcdef', opacity: 5, numbers: true });
    expect(parseColumnGuideSettings({ color: 'red', opacity: Number.NaN, numbers: 'yes' })).toMatchObject({
      color: COLUMN_GUIDE_DEFAULTS.color,
      opacity: COLUMN_GUIDE_DEFAULTS.opacity,
      numbers: false
    });
  });
});
