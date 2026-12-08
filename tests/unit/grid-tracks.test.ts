/**
 * A grid's track sizes as the Style panel's track editor reads and writes them (#4598): what a stored value shows as,
 * what it writes back, Auto-fit's rules and unit-preserving steps.
 */
import { describe, expect, it } from 'vitest';
import {
  autoFitBlocker,
  readTrackList,
  stepTrackSize,
  switchTrackMode,
  trackListError,
  trackListKind,
  writeTrackList,
  type GridTrack
} from '@shared/grid-tracks';
import { STYLE_PROP_MAP, styleToCss, validateStyleValue } from '@shared/styles';

const size = (s: string): GridTrack => ({ kind: 'size', size: s });
const mm = (min: string, max: string): GridTrack => ({ kind: 'minmax', min, max });

describe('reading a stored value as tracks', () => {
  it('reads a list of sizes and minmax() pairs as written', () => {
    expect(readTrackList('16rem 1fr minmax(0px, 2fr) auto', 'columns')).toEqual({
      tracks: [size('16rem'), size('1fr'), mm('0px', '2fr'), size('auto')],
      autoFit: false
    });
    // Each round-trips to the text it was read from.
    for (const v of ['16rem 1fr 14rem', 'minmax(12rem, 1fr) 2fr', 'auto 1fr auto'])
      expect(writeTrackList(readTrackList(v, 'columns')!)).toBe(v);
  });

  it('reads repeat(count, …) as every track it makes, written out only when written', () => {
    const list = readTrackList('2fr repeat(2, 1fr)', 'columns')!;
    expect(list.tracks).toEqual([size('2fr'), size('1fr'), size('1fr')]);
    expect(writeTrackList(list)).toBe('2fr 1fr 1fr');
    // The same CSS either way.
    expect(styleToCss('gridTemplate', '2fr 1fr 1fr')).toEqual(['grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr)']);
  });

  it('reads Auto-fit as one track, and the as-many-as-fit presets as the track they repeat', () => {
    expect(readTrackList('repeat(auto-fit, minmax(18rem, 1fr))', 'columns')).toEqual({ tracks: [mm('18rem', '1fr')], autoFit: true });
    expect(readTrackList('repeat(auto-fit, 16rem)', 'columns')).toEqual({ tracks: [size('16rem')], autoFit: true });
    const preset = readTrackList('auto-fit-sm', 'columns')!;
    expect(preset).toEqual({ tracks: [mm('14rem', '1fr')], autoFit: true });
    // Written back, it is the same CSS the preset writes.
    expect(styleToCss('gridTemplate', writeTrackList(preset))).toEqual(styleToCss('gridTemplate', 'auto-fit-sm'));
  });

  it('reads none as no tracks of its own, which the stylesheet writes over sizes set elsewhere', () => {
    expect(readTrackList('none', 'columns')).toEqual({ tracks: [], autoFit: false });
    expect(readTrackList('none', 'rows')).toEqual({ tracks: [], autoFit: false });
    expect(styleToCss('gridTemplate', 'none')).toEqual(['grid-template-columns: none']);
    expect(styleToCss('gridTemplateRows', 'none')).toEqual(['grid-template-rows: none']);
    expect(readTrackList('none', 'auto')).toBeNull();
  });

  it('reads the medium preset as its own track', () => {
    expect(readTrackList('auto-fit-md', 'columns')).toEqual({ tracks: [mm('20rem', '1fr')], autoFit: true });
  });

  it('leaves what it cannot show as tracks as text', () => {
    for (const v of [
      'repeat(auto-fill, minmax(18rem, 1fr))',
      'nonsense',
      '1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr',
      'repeat(4, 1fr 2fr 1fr 1fr)',
      ''
    ])
      expect(readTrackList(v, 'columns'), v).toBeNull();
    // A repeat that fits as written but is too long written out in full stays text, never a list no edit can save.
    const compact = 'repeat(12, minmax(0px, clamp(8rem, 20vw, 20rem)))';
    expect(validateStyleValue('gridTemplate', compact)).toBeNull();
    expect(readTrackList(compact, 'columns')).toBeNull();
    // So does an Auto-fit value the editor's spacing would push past the length the stylesheet takes.
    const tight = `repeat(auto-fit,minmax(1px,calc(${['10000px', ...Array(43).fill('1px')].join(' + ')})))`;
    expect(tight.length).toBe(300);
    expect(validateStyleValue('gridTemplate', tight)).toBeNull();
    expect(readTrackList(tight, 'columns')).toBeNull();
  });

  it('reads rows without as many as fit, and auto tracks as a plain list', () => {
    expect(readTrackList('auto 1fr repeat(2, 8rem)', 'rows')!.tracks).toEqual([size('auto'), size('1fr'), size('8rem'), size('8rem')]);
    expect(readTrackList('repeat(auto-fit, 16rem)', 'rows')).toBeNull();
    expect(readTrackList('auto-fit-sm', 'rows')).toBeNull();
    expect(readTrackList('repeat(auto-fill, 16rem)', 'rows')).toBeNull();
    expect(readTrackList('minmax(12rem, auto) 8rem', 'auto')!.tracks).toEqual([mm('12rem', 'auto'), size('8rem')]);
    expect(readTrackList('repeat(2, 8rem)', 'auto')).toBeNull();
  });

  it('names the list kind each track property holds', () => {
    expect(trackListKind('gridTemplate')).toBe('columns');
    expect(trackListKind('gridTemplateRows')).toBe('rows');
    expect(trackListKind('gridAutoRows')).toBe('auto');
    expect(trackListKind('gridAutoColumns')).toBe('auto');
    for (const id of ['gridTemplate', 'gridTemplateRows', 'gridAutoRows', 'gridAutoColumns'])
      expect(STYLE_PROP_MAP[id].kind).toBe('tracks');
  });
});

describe('Auto-fit', () => {
  it('wraps one track whose size or minimum is a length above zero', () => {
    expect(autoFitBlocker({ tracks: [size('16rem')], autoFit: false })).toBeNull();
    expect(autoFitBlocker({ tracks: [mm('12rem', '1fr')], autoFit: false })).toBeNull();
    expect(writeTrackList({ tracks: [mm('12rem', '1fr')], autoFit: true })).toBe('repeat(auto-fit, minmax(12rem, 1fr))');
  });

  it('says why it cannot wrap more than one track, a track with no length to fit by, or custom text', () => {
    expect(autoFitBlocker({ tracks: [size('1fr'), size('1fr')], autoFit: false })).toMatch(/one track/);
    for (const t of [size('1fr'), size('auto'), size('0px'), mm('0px', '1fr'), size('clamp(8rem, 20vw, 20rem)')])
      expect(autoFitBlocker({ tracks: [t], autoFit: false }), JSON.stringify(t)).toMatch(/length above 0/);
    expect(autoFitBlocker(null)).toMatch(/custom/);
  });

  it('switches Default and Min/Max inside Auto-fit, never nesting repeat() in minmax()', () => {
    const on = switchTrackMode(size('18rem'), 'minmax', true);
    expect(on).toEqual(mm('18rem', '1fr'));
    expect(writeTrackList({ tracks: [on], autoFit: true })).toBe('repeat(auto-fit, minmax(18rem, 1fr))');
    const back = switchTrackMode(on, 'size', true);
    expect(writeTrackList({ tracks: [back], autoFit: true })).toBe('repeat(auto-fit, 18rem)');
    for (const t of [on, back]) expect(trackListError(writeTrackList({ tracks: [t], autoFit: true }), 'columns')).toBeNull();
  });

  it('refuses a minimum of 0 under Auto-fit', () => {
    expect(trackListError(writeTrackList({ tracks: [mm('0px', '1fr')], autoFit: true }), 'columns')).toMatch(/greater than 0/);
  });
});

describe('Default and Min/Max', () => {
  it('starts Min/Max at 0px, not a bare 0, with the size as its maximum', () => {
    expect(switchTrackMode(size('1fr'), 'minmax', false)).toEqual(mm('0px', '1fr'));
    expect(switchTrackMode(mm('0px', '2fr'), 'size', false)).toEqual(size('2fr'));
    expect(writeTrackList({ tracks: [mm('0px', '1fr')], autoFit: false })).toBe('minmax(0px, 1fr)');
  });
});

describe('stepping a size', () => {
  it('keeps its unit', () => {
    expect(stepTrackSize('16rem', 1)).toBe('16.1rem');
    expect(stepTrackSize('16rem', -1, true)).toBe('15rem');
    expect(stepTrackSize('240px', 1)).toBe('241px');
    expect(stepTrackSize('240px', 1, true)).toBe('250px');
    expect(stepTrackSize('1fr', 1)).toBe('1.1fr');
    expect(stepTrackSize('50%', -1)).toBe('49%');
    expect(stepTrackSize('0', 1)).toBe('1px');
  });

  it('stops lengths at 0 and fr shares above it', () => {
    expect(stepTrackSize('0.5px', -1)).toBe('0px');
    expect(stepTrackSize('0.1fr', -1)).toBe('0.1fr');
    expect(stepTrackSize('0.5fr', -1, true)).toBe('0.1fr');
    // A share already under the floor is never raised by a step down.
    expect(stepTrackSize('.05fr', -1)).toBe('0.05fr');
    expect(stepTrackSize('2em', -1)).toBe('1.9em');
    expect(stepTrackSize('0.05rem', -1)).toBe('0rem');
  });

  it('steps a signed length and keeps the unit as typed', () => {
    expect(stepTrackSize('+12px', 1)).toBe('13px');
    expect(stepTrackSize('16REM', 1)).toBe('16.1REM');
  });

  it('does not step a keyword, math or a unit a track does not take', () => {
    for (const v of ['auto', 'min-content', 'clamp(8rem, 20vw, 20rem)', '12', '3deg']) expect(stepTrackSize(v, 1), v).toBeNull();
  });
});

describe('the new track properties', () => {
  it('writes Row sizes as grid-template-rows, with fr shares as written', () => {
    expect(styleToCss('gridTemplateRows', 'auto 1fr repeat(2, 8rem)')).toEqual(['grid-template-rows: auto 1fr repeat(2, 8rem)']);
    expect(validateStyleValue('gridTemplateRows', 'repeat(auto-fit, 12rem)')).toMatch(/only sizes columns/);
    expect(styleToCss('gridTemplateRows', 'repeat(auto-fit, 12rem)')).toEqual([]);
  });

  it('writes Row heights and Extra column widths as lists used in turn', () => {
    expect(styleToCss('gridAutoRows', 'minmax(12rem, auto) 8rem')).toEqual(['grid-auto-rows: minmax(12rem, auto) 8rem']);
    expect(styleToCss('gridAutoColumns', '1fr minmax(0px, 2fr)')).toEqual(['grid-auto-columns: 1fr minmax(0px, 2fr)']);
    expect(validateStyleValue('gridAutoColumns', 'repeat(2, 1fr)')).toMatch(/not a list of column sizes/);
    expect(styleToCss('gridAutoColumns', 'repeat(2, 1fr)')).toEqual([]);
    const thirteen = Array(13).fill('1fr').join(' ');
    expect(validateStyleValue('gridAutoRows', thirteen)).toMatch(/not a list of row sizes/);
  });
});
