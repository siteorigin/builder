/**
 * The Style provenance popover's trace (#4605): every stored rule behind a property, rivals and spacing sides included,
 * in cascade order, with the one in effect marked and why each other takes no part or loses.
 */
import { describe, expect, it } from 'vitest';
import type { ResponsiveStyles, StyleScope, StyleState } from '@shared/types';
import type { StyleLayer } from '@shared/styles';
import { styleProvenance, type ProvenanceEntry } from '../../src/renderer/src/lib/style-provenance';
import { lossText, provenanceItems } from '../../src/renderer/src/panels/StyleProvenance';

const OWN = Number.MAX_SAFE_INTEGER;
const trace = (
  prop: string,
  layers: StyleLayer[],
  {
    scope = 'base',
    state = null,
    preview = 'desktop',
    own = layers.length - 1
  }: {
    scope?: StyleScope;
    state?: StyleState | null;
    preview?: 'phone' | 'tablet' | 'desktop';
    own?: number;
  } = {}
) => styleProvenance({ prop, layers, ownLayer: own, scope, state, preview });
/** Each entry as "layer scope[:state] prop", with what it is: wins, current, or its loss. */
const summary = (entries: ProvenanceEntry[]) =>
  entries.map((e) => {
    const what = e.wins ? 'wins' : e.winsSide ? 'wins side' : e.loss?.kind === 'beaten' ? `beaten:${e.loss.how}` : (e.loss?.kind ?? '?');
    return `${e.layer} ${e.scope}${e.state ? `:${e.state}` : ''} ${e.prop} ${what}${e.current ? ' current' : ''}`;
  });
const WORDS = {
  prop: 'padding',
  propName: (p: string) => ({ paddingBlock: 'Vertical padding', paddingBlockStart: 'Padding top', gridTemplate: 'Grid template' })[p] ?? p,
  value: (_p: string, v: unknown) => String(v),
  layerName: (i: number) => ['Component design', 'Look: Large', 'This element'][i] ?? 'Layer'
};

describe('styleProvenance', () => {
  it('ranks an element override over its look over its design, and a size over All sizes within a layer', () => {
    const design: ResponsiveStyles = { base: { opacity: 0.5 }, phone: { opacity: 0.4 } };
    const look: ResponsiveStyles = { base: { opacity: 0.6 } };
    const own: ResponsiveStyles = { base: { opacity: 0.8 }, desktop: { opacity: 0.9 } };
    const entries = trace('opacity', [
      { styles: design, strength: 1 },
      { styles: look, strength: 2 },
      { styles: own, strength: OWN }
    ]);
    expect(summary(entries)).toEqual([
      '2 desktop opacity wins',
      '2 base opacity beaten:narrower current',
      '1 base opacity beaten:stronger',
      '0 phone opacity size',
      '0 base opacity beaten:stronger'
    ]);
    const narrower = entries[1];
    expect(narrower.loss?.kind === 'beaten' && lossText(narrower.loss, narrower, WORDS)).toBe('Overridden by the narrower Desktop rule');
    const stronger = entries[2];
    expect(stronger.loss?.kind === 'beaten' && lossText(stronger.loss, stronger, WORDS)).toBe(
      'Overridden by this element, which is stronger'
    );
    expect(lossText(entries[3].loss!, entries[3], WORDS)).toBe('Applies only to phone screens');
  });

  it('reads a size being edited there, and the previewed size under All sizes', () => {
    const own: ResponsiveStyles = { base: { opacity: 0.8 }, phone: { opacity: 0.3 } };
    const layers = [{ styles: own, strength: OWN }];
    expect(summary(trace('opacity', layers, { scope: 'phone' }))).toEqual([
      '0 phone opacity wins current',
      '0 base opacity beaten:narrower'
    ]);
    expect(summary(trace('opacity', layers, { preview: 'tablet' }))).toEqual(['0 phone opacity size', '0 base opacity wins current']);
  });

  it('puts a state rule over resting ones in its state, and names it for its state otherwise', () => {
    const own: ResponsiveStyles = { base: { opacity: 0.8 }, 'base:hover': { opacity: 1 } } as ResponsiveStyles;
    const layers = [{ styles: own, strength: OWN }];
    expect(summary(trace('opacity', layers))).toEqual(['0 base:hover opacity state', '0 base opacity wins current']);
    const inHover = trace('opacity', layers, { state: 'hover' });
    expect(summary(inHover)).toEqual(['0 base:hover opacity wins current', '0 base opacity beaten:state']);
    expect(lossText(inHover[0 + 1].loss!, inHover[1], WORDS)).toBe('Overridden by the hover rule');
    expect(lossText(trace('opacity', layers)[0].loss!, inHover[0], WORDS)).toBe('Applies only on hover');
  });

  it('lets a stronger resting rule beat a weaker layer’s hover rule, and a selected rule beat every resting one', () => {
    const design = { 'base:hover': { opacity: 1 }, 'base:selected': { opacity: 0.2 } } as ResponsiveStyles;
    const own: ResponsiveStyles = { base: { opacity: 0.5 } };
    const layers = [
      { styles: design, strength: 1 },
      { styles: own, strength: OWN }
    ];
    expect(summary(trace('opacity', layers, { state: 'hover' }))).toEqual([
      '0 base:selected opacity state',
      '1 base opacity wins',
      '0 base:hover opacity beaten:stronger'
    ]);
    expect(summary(trace('opacity', layers, { state: 'selected' }))[0]).toBe('0 base:selected opacity wins');
  });

  it('names container width rules where they apply, and makes them win in the width being edited', () => {
    const own = { base: { opacity: 0.5 }, desktop: { opacity: 0.6 }, 'cq-narrow': { opacity: 0.2 } } as ResponsiveStyles;
    const layers = [{ styles: own, strength: OWN }];
    const atRest = trace('opacity', layers);
    expect(summary(atRest)).toEqual(['0 cq-narrow opacity range', '0 desktop opacity wins', '0 base opacity beaten:narrower current']);
    expect(lossText(atRest[0].loss!, atRest[0], WORDS)).toBe('Applies only where the container is under 480px wide');
    expect(summary(trace('opacity', layers, { scope: 'cq-narrow' }))).toEqual([
      '0 cq-narrow opacity wins current',
      '0 desktop opacity beaten:narrower',
      '0 base opacity beaten:narrower'
    ]);
  });

  it('lists a rival writing the same CSS, and a column count that column sizes replace', () => {
    const own: ResponsiveStyles = { base: { columns: 3, gridTemplate: '2fr 1fr' }, desktop: { columns: 4 } };
    const entries = trace('columns', [{ styles: own, strength: OWN }]);
    expect(summary(entries)).toEqual(['0 desktop columns unwritten', '0 base gridTemplate wins', '0 base columns beaten:rival current']);
    expect(lossText(entries[0].loss!, entries[0], WORDS)).toBe('Never written: Grid template for all sizes replaces it');
    expect(lossText(entries[2].loss!, entries[2], WORDS)).toBe('Overridden by Grid template, which sets the same CSS');
  });

  it('keeps multi-column values for all sizes off phones where the stylesheet does', () => {
    const own: ResponsiveStyles = { base: { columns: 3 } };
    const entries = trace('columns', [{ styles: own, strength: OWN, wideColumns: true }], { preview: 'phone' });
    expect(summary(entries)).toEqual(['0 base columns phones current']);
  });

  it('names a side of a spacing pair that wins on its side, and the pair a side loses to', () => {
    const own: ResponsiveStyles = { base: { paddingBlock: 'md', paddingBlockStart: 'xl' } };
    const pair = trace('paddingBlock', [{ styles: own, strength: OWN }]);
    expect(summary(pair)).toEqual(['0 base paddingBlockStart wins side', '0 base paddingBlock wins current']);
    expect(pair[1].losesSides).toEqual(['paddingBlockStart']);
    // From the side's own row, the pair is what it beats.
    const side = trace('paddingBlockStart', [
      { styles: { base: { paddingBlock: 'md' }, desktop: { paddingBlockStart: 'xl' } }, strength: OWN }
    ]);
    expect(summary(side)).toEqual(['0 desktop paddingBlockStart wins', '0 base paddingBlock beaten:side']);
    expect(lossText(side[1].loss!, side[1], { ...WORDS, prop: 'paddingBlockStart' })).toBe('Overridden by Padding top on this side');
  });
});

describe('provenanceItems', () => {
  const layers = [
    { styles: { base: { opacity: 0.5 } }, strength: 1 },
    { styles: { base: { opacity: 0.8 }, phone: { opacity: 0.3 } }, strength: OWN }
  ];
  const entries = trace('opacity', layers, { own: 1 });
  it('groups the rules under their layers, marks the one in effect, and makes only editable rules actions', () => {
    const gone: string[] = [];
    const items = provenanceItems({
      entries,
      words: { ...WORDS, prop: 'opacity', layerName: (i) => ['Theme default', 'This element'][i] },
      layers: [{ name: 'Theme default' }, { name: 'This element' }],
      editable: (e) => e.layer === 1,
      go: (e) => gone.push(e.key),
      computed: '0.8'
    });
    expect(items.map((i) => i.heading ?? `${i.label}${i.badge ? ` [${i.badge}]` : ''}${i.disabled ? ' (fact)' : ''}`)).toEqual([
      'This element',
      'Phone',
      'All sizes [In effect] (fact)',
      'Theme default',
      'All sizes (fact)',
      'In the browser',
      'Computed value'
    ]);
    // The size being edited is a fact; another size of this element is a way there.
    items[1].onSelect?.();
    expect(gone).toEqual([entries[0].key]);
    expect(items[2].description).toBe('Being edited');
    expect(items[4].description).toBe('Overridden by this element, which is stronger');
    expect(items[6]).toMatchObject({ info: true, hint: '0.8' });
  });

  it('says when nothing stored sets the property, and when the browser could not be asked', () => {
    const items = provenanceItems({ entries: [], words: WORDS, layers: [], editable: () => true, go: () => {}, computed: null });
    expect(items.map((i) => i.heading ?? i.label)).toEqual([
      'In the browser',
      'Nothing here sets it: the theme’s styles or the browser’s default apply',
      'Computed value'
    ]);
    expect(items[2].hint).toBe('Not measured');
  });
});
