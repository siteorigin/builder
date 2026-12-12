import { describe, expect, it } from 'vitest';
import { STYLE_PROP_MAP } from '@shared/styles';
import { everyCount, everyPlacement } from '../../src/renderer/src/lib/component-reach';
import {
  MEASURED_DEFAULTS,
  MEASURED_NAMES,
  type Measured,
  type MeasuredSample,
  measuredAt,
  measuredDefault,
  measuredText,
  readingShows,
  sampleKey,
  setsMeasured
} from '../../src/renderer/src/lib/measured-default';

const text = (id: string, computed: string | undefined) => measuredText(STYLE_PROP_MAP[id], computed);

describe('measured defaults', () => {
  it('names the first family of a font stack, unquoted', () => {
    expect(text('fontFamily', '"Instrument Serif", Georgia, serif')).toBe('Instrument Serif');
    expect(text('fontFamily', 'Inter')).toBe('Inter');
  });

  it('names a choice the row offers as the row names it', () => {
    expect(text('fontWeight', '700')).toBe('Bold');
    expect(text('textTransform', 'none')).toBe('As typed');
    // The side an alignment lands on is named as the logical choice it is.
    expect(text('textAlign', 'left')).toBe('Left');
    expect(text('textAlign', 'start')).toBe('Left');
    expect(text('textAlign', 'center')).toBe('Center');
    expect(text('textAlign', 'justify')).toBe('Justify');
  });

  it('writes a length as rounded pixels and a keyword capitalised', () => {
    expect(text('fontSize', '32px')).toBe('32px');
    expect(text('lineHeight', '38.400001px')).toBe('38.4px');
    expect(text('letterSpacing', 'normal')).toBe('Normal');
  });

  it('writes a colour as its hex, with its opacity where it has one', () => {
    expect(text('color', 'rgb(17, 24, 39)')).toBe('#111827');
    expect(text('color', 'rgba(17, 24, 39, 0.5)')).toBe('#111827 at 50%');
  });

  it('says nothing for an empty answer', () => {
    expect(text('fontSize', '')).toBeUndefined();
    expect(text('fontSize', undefined)).toBeUndefined();
  });

  it('never measures a size, whose computed value is the box and not the rule', () => {
    expect(MEASURED_DEFAULTS.width).toBeUndefined();
    expect(MEASURED_DEFAULTS.maxWidth).toBeUndefined();
    expect(MEASURED_NAMES).toContain('font-size');
  });
});

describe('measured default for a row', () => {
  const color = STYLE_PROP_MAP.color;
  const at = measuredAt('hero|desktop', 1280);
  const read = (revision: number, value: string): MeasuredSample => ({ key: sampleKey(at, revision), values: { color: value } });

  it('shows a colour as its hex with the computed colour for its swatch', () => {
    const baseline = new Map<string, Measured>();
    const got = measuredDefault(color, { at, current: sampleKey(at, 1), sample: read(1, 'rgb(25, 26, 24)'), theirs: true, baseline });
    expect(got).toEqual({ text: '#191a18', color: 'rgb(25, 26, 24)' });
  });

  it('never takes a reading of an override, once reset, as the theme default', () => {
    const baseline = new Map<string, Measured>();
    // Revision 1: nothing set, the theme's colour is read and kept.
    measuredDefault(color, { at, current: sampleKey(at, 1), sample: read(1, 'rgb(25, 26, 24)'), theirs: true, baseline });
    // Revision 2: a red override, read while it is in place; the reset still names the theme's colour.
    const overridden = read(2, 'rgb(255, 0, 0)');
    expect(measuredDefault(color, { at, current: sampleKey(at, 2), sample: overridden, theirs: false, baseline })?.text).toBe('#191a18');
    // Revision 3: the override reset, its new reading still on the way. The red reading belongs to revision 2.
    expect(measuredDefault(color, { at, current: sampleKey(at, 3), sample: overridden, theirs: true, baseline })?.text).toBe('#191a18');
    // The reading of revision 3 lands.
    const after = read(3, 'rgb(25, 26, 24)');
    expect(measuredDefault(color, { at, current: sampleKey(at, 3), sample: after, theirs: true, baseline })?.text).toBe('#191a18');
  });

  it('says nothing measured where the page could not be read and nothing was kept', () => {
    const baseline = new Map<string, Measured>();
    expect(measuredDefault(color, { at, current: sampleKey(at, 1), sample: null, theirs: true, baseline })).toBeUndefined();
    // An override read before anything was kept is not kept as the default either.
    expect(measuredDefault(color, { at, current: sampleKey(at, 2), sample: read(2, 'red'), theirs: false, baseline })).toBeUndefined();
    expect(baseline.size).toBe(0);
  });

  it('keeps a reading to the preview width it was taken at', () => {
    const baseline = new Map<string, Measured>();
    measuredDefault(color, { at, current: sampleKey(at, 1), sample: read(1, 'rgb(25, 26, 24)'), theirs: true, baseline });
    const narrower = measuredAt('hero|desktop', 1100);
    expect(
      measuredDefault(color, { at: narrower, current: sampleKey(narrower, 1), sample: read(1, 'rgb(25, 26, 24)'), theirs: true, baseline })
    ).toBeUndefined();
  });
});

describe('readings that cannot stand for the theme default', () => {
  const color = STYLE_PROP_MAP.color;
  const align = STYLE_PROP_MAP.textAlign;

  it('never counts a reading answered by a page still drawing an earlier revision', () => {
    expect(readingShows(4, 5)).toBe(false);
    expect(readingShows(5, 5)).toBe(true);
    expect(readingShows(6, 5)).toBe(true);
    // A canvas that cannot say what it shows (a live session's guest) is taken at its word.
    expect(readingShows(null, 5)).toBe(true);
  });

  it('keeps a reading to the palette the website was shown in', () => {
    const baseline = new Map<string, Measured>();
    const light = measuredAt('hero|desktop', 1280, 'light');
    measuredDefault(color, {
      at: light,
      current: sampleKey(light, 1),
      sample: { key: sampleKey(light, 1), values: { color: 'rgb(17, 24, 39)' } },
      theirs: true,
      baseline
    });
    // Switched to the dark palette at the same width and revision, before its reading lands: the light one says nothing.
    const dark = measuredAt('hero|desktop', 1280, 'dark');
    const stale = { key: sampleKey(light, 1), values: { color: 'rgb(17, 24, 39)' } };
    expect(measuredDefault(color, { at: dark, current: sampleKey(dark, 1), sample: stale, theirs: true, baseline })).toBeUndefined();
  });

  it('never names an alignment on a right-to-left page, where Left and Right are the other way round', () => {
    const baseline = new Map<string, Measured>();
    const at = measuredAt('hero|desktop', 1280);
    const read = (direction: string): MeasuredSample => ({ key: sampleKey(at, 1), values: { 'text-align': 'start', direction } });
    expect(measuredDefault(align, { at, current: sampleKey(at, 1), sample: read('rtl'), theirs: true, baseline })).toBeUndefined();
    expect(measuredDefault(align, { at, current: sampleKey(at, 1), sample: read('ltr'), theirs: true, baseline })?.text).toBe('Left');
  });

  it('measures every item together only where the item picked has no type or colour of its own', () => {
    expect(setsMeasured(undefined)).toBe(false);
    // Spacing of its own changes nothing a reading of its type or colour says.
    expect(setsMeasured({ base: { paddingTop: '8px' } })).toBe(false);
    expect(setsMeasured({ 'base:hover': { color: '#ff0000' } })).toBe(true);
    expect(setsMeasured({ phone: { fontSize: '20px' } })).toBe(true);
    expect(setsMeasured({ base: { textStyle: { token: 'heading-2' } } })).toBe(true);
  });
});

describe('every placement', () => {
  it('says both for two, and all and the count from three', () => {
    expect(everyPlacement(2)).toBe('both placements');
    expect(everyPlacement(2, true)).toBe('Both placements');
    expect(everyPlacement(3)).toBe('all 3 placements');
    expect(everyPlacement(5, true)).toBe('All 5 placements');
  });

  it('counts the same way where an action leaves placements out', () => {
    expect(everyCount(2)).toBe('both');
    expect(everyCount(3)).toBe('all 3');
  });
});
