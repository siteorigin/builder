// New project's sheets of a site kit (catalogue/kit-sheets.ts): which sections each page shows, the looks the pack build
// draws again in every style variation, and which thumbnail a sheet shows in the style chosen (#4053).
import { describe, expect, it } from 'vitest';
import type { ComponentPreviews } from '@catalogue/pack';
import type { PackTree } from '@catalogue/content';
import { getTheme } from '@catalogue/index';
import { KIT_SHEET_PAGES, kitSheetCases, kitSheetPages, sheetPreviewFile, sheetSections } from '@catalogue/kit-sheets';
import { missingPreviews } from '../../scripts/packs/locked-releases';

const foundation = () => getTheme('foundation');
const key = (c: { componentId: string; axis?: string; option?: string }) => [c.componentId, c.axis, c.option].filter(Boolean).join(' ');

describe('a kit’s sheets', () => {
  it('show its first pages, each by the sections it places in order, the shared header and footer left out', () => {
    const pack = foundation();
    const kit = pack.siteKits![0];
    const pages = kitSheetPages(pack, kit);
    expect(pages.map((p) => p.name)).toEqual(kit.pages.slice(0, KIT_SHEET_PAGES).map((p) => p.title));
    for (const p of pages) {
      expect(p.sections.length, p.name).toBeGreaterThan(0);
      for (const s of p.sections) expect(s.componentId.startsWith('shell.'), key(s)).toBe(false);
    }
  });

  it('picture a section by the first option it sets, on that option’s own axis, and by its defaults for a default option', () => {
    const pack = foundation();
    const media = pack.components.find((c) => c.componentId === 'content.media')!;
    const layout = media.variantAxes!.layout;
    const other = Object.keys(layout.options).find((o) => o !== layout.default)!;
    const tree: PackTree = {
      rootIds: ['a', 'b', 'e', 'f', 'c', 'd'],
      nodes: {
        a: { id: 'a', kind: 'instance', componentId: 'content.media', props: {}, variants: { layout: layout.default } },
        b: { id: 'b', kind: 'instance', componentId: 'content.media', props: {}, variants: { layout: other, tone: 'muted' } },
        // The first option set is the one pictured, even when it is the default and a later one is not.
        e: { id: 'e', kind: 'instance', componentId: 'content.media', props: {}, variants: { layout: layout.default, tone: 'muted' } },
        // An option bound to a property is known only once placed.
        f: { id: 'f', kind: 'instance', componentId: 'content.media', props: {}, variants: { layout: { $prop: 'side' } } },
        c: { id: 'c', kind: 'instance', componentId: 'shell.header', props: {} },
        d: { id: 'd', kind: 'text', text: 'Loose text' }
      }
    } as unknown as PackTree;
    expect(sheetSections(pack, tree)).toEqual([
      { componentId: 'content.media' },
      { componentId: 'content.media', axis: 'layout', option: other },
      { componentId: 'content.media' },
      { componentId: 'content.media' }
    ]);
  });

  it('are drawn once per look in each style variation, and a release missing one is missing a thumbnail', () => {
    const pack = foundation();
    const cases = kitSheetCases(pack);
    const keys = cases.map(key);
    expect(new Set(keys).size).toBe(keys.length);
    // Every look every kit's sheets show is among them.
    for (const kit of pack.siteKits!) for (const p of kitSheetPages(pack, kit)) for (const s of p.sections) expect(keys).toContain(key(s));
    expect(keys).toContain('cta.banner tone inverse');
    // The committed release carries every one of them in every style, and leaving one out is caught.
    expect(missingPreviews(pack)).toEqual([]);
    const variations = pack.styleVariations!.map((v) => v.id);
    expect(variations.length).toBeGreaterThan(0);
    // Each style's in turn, so a check of any one style alone would pass the others by.
    for (const v of variations) {
      const banner = structuredClone(pack.previews!['cta.banner']);
      delete banner.variations![v].variants;
      expect(missingPreviews({ ...pack, previews: { ...pack.previews, 'cta.banner': banner } })).toEqual([
        `cta.banner tone=inverse in ${v}`
      ]);
    }
  });
});

describe('the thumbnail a sheet shows in a style', () => {
  const previews: ComponentPreviews = {
    default: 'previews/cta.banner.webp',
    variants: { tone: { inverse: 'previews/cta.banner--tone-inverse.webp' }, size: { inverse: 'previews/cta.banner--size-inverse.webp' } },
    variations: {
      night: { default: 'previews/night_cta.banner.webp', variants: { tone: { inverse: 'previews/night_cta.banner--tone-inverse.webp' } } },
      bare: { variants: { size: { inverse: 'previews/bare_cta.banner--size-inverse.webp' } } }
    }
  };

  it('is the one drawn in that style, on the section’s own axis', () => {
    expect(sheetPreviewFile(previews, {}, 'night')).toBe('previews/night_cta.banner.webp');
    expect(sheetPreviewFile(previews, { axis: 'tone', option: 'inverse' }, 'night')).toBe('previews/night_cta.banner--tone-inverse.webp');
    expect(sheetPreviewFile(previews, { axis: 'size', option: 'inverse' }, 'bare')).toBe('previews/bare_cta.banner--size-inverse.webp');
  });

  it('is the theme’s own without a style, or where the style has none of that look', () => {
    expect(sheetPreviewFile(previews, {})).toBe('previews/cta.banner.webp');
    expect(sheetPreviewFile(previews, { axis: 'size', option: 'inverse' })).toBe('previews/cta.banner--size-inverse.webp');
    // An option of one axis never stands in for the same name on another.
    expect(sheetPreviewFile(previews, { axis: 'size', option: 'inverse' }, 'night')).toBe('previews/cta.banner--size-inverse.webp');
    expect(sheetPreviewFile(previews, {}, 'bare')).toBe('previews/cta.banner.webp');
    expect(sheetPreviewFile(previews, { axis: 'tone', option: 'muted' }, 'night')).toBe('previews/night_cta.banner.webp');
    expect(sheetPreviewFile(previews, {}, 'ghost')).toBe('previews/cta.banner.webp');
    expect(sheetPreviewFile(previews, { axis: 'tone', option: 'muted' }, 'bare')).toBe('previews/cta.banner.webp');
    // A style or option named like an Object property is looked up as any other.
    expect(sheetPreviewFile(previews, {}, 'constructor')).toBe('previews/cta.banner.webp');
    expect(sheetPreviewFile(previews, { axis: 'tone', option: 'constructor' }, 'night')).toBe('previews/night_cta.banner.webp');
    expect(sheetPreviewFile(undefined, {}, 'night')).toBeUndefined();
  });
});
