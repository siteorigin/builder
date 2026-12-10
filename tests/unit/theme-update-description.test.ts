/**
 * Project health's sentences for what a theme component's update changes (#5358): one for each thing it adds, by the
 * labels the Inspector shows, or what it changes when it adds nothing, worded as docs/ui-copy.md asks.
 */
import { describe, expect, it } from 'vitest';
import type { ThemeUpdateAddition } from '@engine/theme-update-changes';
import { themeUpdateLines } from '../../src/renderer/src/lib/theme-update-description';

const lines = (...adds: ThemeUpdateAddition[]) => themeUpdateLines({ adds, redesigned: true });

describe('what an update changes, in words', () => {
  it('names a new setting and its choices', () => {
    expect(lines({ kind: 'setting', label: 'Action style', options: ['Filled button', 'Outlined button'] })).toEqual([
      'Adds the “Action style” setting, with a choice of Filled button or Outlined button.'
    ]);
    expect(lines({ kind: 'setting', label: 'Eyebrow' })).toEqual(['Adds the “Eyebrow” setting.']);
    expect(lines({ kind: 'setting', label: 'Width', options: ['Full'] })).toEqual([
      'Adds the “Width” setting, with Full as its only choice.'
    ]);
    // Every choice is named, however many there are: none is left to find out after taking it.
    const many = Array.from({ length: 12 }, (_, i) => `Size ${i + 1}`);
    expect(lines({ kind: 'setting', label: 'Layout', options: many })).toEqual([
      `Adds the “Layout” setting, with a choice of ${many.slice(0, -1).join(', ')} or Size 12.`
    ]);
  });

  it('names new choices on a setting, and on a field of its items', () => {
    expect(lines({ kind: 'options', setting: 'Action style', options: ['Text link'] })).toEqual([
      'Adds Text link as a choice for “Action style”.'
    ]);
    expect(lines({ kind: 'options', setting: 'Cards', field: 'Tone', options: ['Loud', 'Quiet'] })).toEqual([
      'Adds Loud and Quiet as choices for “Tone” in “Cards”.'
    ]);
    expect(lines({ kind: 'options', setting: 'Cards', field: 'Size', options: ['XS', 'S', 'M', 'L', 'XL'] })).toEqual([
      'Adds XS, S, M, L and XL as choices for “Size” in “Cards”.'
    ]);
  });

  it('names a new field of each item, or of a setting that holds several', () => {
    expect(lines({ kind: 'field', setting: 'Cards', label: 'Tone', each: true, options: ['Calm', 'Loud'] })).toEqual([
      'Adds the “Tone” setting to each item in “Cards”, with a choice of Calm or Loud.'
    ]);
    expect(lines({ kind: 'field', setting: 'Image details', label: 'Caption', each: false })).toEqual([
      'Adds the “Caption” setting to “Image details”.'
    ]);
    expect(lines({ kind: 'field', setting: 'Image details', label: 'Align', each: false, options: ['Left', 'Right'] })).toEqual([
      'Adds the “Align” setting to “Image details”, with a choice of Left or Right.'
    ]);
  });

  it('names parts, styles, variants and slots', () => {
    expect(
      lines(
        { kind: 'parts', labels: ['Badge'] },
        { kind: 'parts', labels: ['Badge', 'Ribbon'] },
        { kind: 'styles', part: 'Badge', controls: ['Opacity', 'Shadow'] },
        { kind: 'styles', part: 'Card', controls: ['Opacity', 'Shadow', 'Border', 'Radius', 'Blur'] },
        { kind: 'variants', axis: 'Density', options: ['Roomy', 'Tight'], added: true },
        { kind: 'variants', axis: 'Tone', options: ['Dark'], added: false },
        { kind: 'variants', axis: 'Width', options: ['Narrow', 'Wide', 'Full', 'Bleed', 'Inset'], added: false },
        { kind: 'slots', labels: ['Aside'] },
        { kind: 'slots', labels: ['Aside', 'Footer'] }
      )
    ).toEqual([
      'Adds “Badge” as a part you can style.',
      'Adds “Badge” and “Ribbon” as parts you can style.',
      'Adds Opacity and Shadow to the styles for “Badge”.',
      'Adds Opacity, Shadow, Border, Radius and Blur to the styles for “Card”.',
      'Adds “Density” to its variants, with a choice of Roomy or Tight.',
      'Adds Dark to its “Tone” variants.',
      'Adds Narrow, Wide, Full, Bleed and Inset to its “Width” variants.',
      'Adds the “Aside” slot for placed content.',
      'Adds the “Aside” and “Footer” slots for placed content.'
    ]);
  });

  it('says what an update that adds nothing changes, and claims no change to how it looks it cannot see', () => {
    expect(themeUpdateLines({ adds: [], redesigned: true })).toEqual(['Changes how it looks, with nothing new to set.']);
    expect(themeUpdateLines({ adds: [], redesigned: false })).toEqual([
      'Updates it to its theme’s current release, with nothing new to set.'
    ]);
    // What it adds is said whether or not it also looks different.
    expect(themeUpdateLines({ adds: [{ kind: 'slots', labels: ['Aside'] }], redesigned: true })).toEqual([
      'Adds the “Aside” slot for placed content.'
    ]);
  });

  it('never joins facts with a character standing between them', () => {
    const all = lines(
      { kind: 'setting', label: 'Action style', options: ['Filled button', 'Outlined button', 'Text link'] },
      { kind: 'options', setting: 'Cards', field: 'Tone', options: ['Loud'] },
      { kind: 'variants', axis: 'Density', options: ['Roomy', 'Tight', 'Snug'], added: true }
    ).join(' ');
    expect(all).not.toMatch(/[·•|/–—→]/);
  });
});
