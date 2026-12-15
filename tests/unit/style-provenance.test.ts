/**
 * The Style provenance popover's trace (#4605): every stored rule behind a property, rivals and spacing sides included,
 * in cascade order, with the one in effect marked and why each other takes no part or loses.
 */
import { describe, expect, it } from 'vitest';
import type { ResponsiveStyles, StyleScope, StyleState } from '@shared/types';
import type { StyleLayer } from '@shared/styles';
import { quietTrace, rivalShown, styleProvenance, type ProvenanceEntry } from '../../src/renderer/src/lib/style-provenance';
import { lossText, provenanceItems } from '../../src/renderer/src/panels/StyleProvenance';

const OWN = Number.MAX_SAFE_INTEGER;
const trace = (
  prop: string,
  layers: StyleLayer[],
  {
    scope = 'base',
    state = null,
    preview = 'desktop',
    own = layers.length - 1,
    measuredRange
  }: {
    scope?: StyleScope;
    state?: StyleState | null;
    preview?: 'phone' | 'tablet' | 'desktop';
    own?: number;
    measuredRange?: 'cq-narrow' | 'cq-medium' | 'cq-wide';
  } = {}
) => styleProvenance({ prop, layers, ownLayer: own, scope, state, preview, measuredRange });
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

describe('styleProvenance, rules that take part together', () => {
  it('ranks by strength, not by where a layer sits in the list', () => {
    const entries = trace(
      'opacity',
      [
        { styles: { base: { opacity: 0.9 } }, strength: 5 },
        { styles: { base: { opacity: 0.2 } }, strength: 1 }
      ],
      { own: -1 }
    );
    expect(summary(entries)).toEqual(['0 base opacity wins', '1 base opacity beaten:stronger']);
  });

  it('reads the previewed size under All sizes, among sizes that each set their own', () => {
    const own: ResponsiveStyles = { tablet: { opacity: 0.3 }, desktop: { opacity: 0.6 } };
    expect(summary(trace('opacity', [{ styles: own, strength: OWN }], { preview: 'tablet' }))).toEqual([
      '0 desktop opacity size',
      '0 tablet opacity wins'
    ]);
  });

  it('keeps another state’s rule out of the state being edited, and gives the selected rule its own reason', () => {
    const own = { base: { opacity: 0.5 }, 'base:hover': { opacity: 0.7 }, 'base:focus': { opacity: 0.9 } } as ResponsiveStyles;
    expect(summary(trace('opacity', [{ styles: own, strength: OWN }], { state: 'hover' }))).toEqual([
      '0 base:focus opacity state',
      '0 base:hover opacity wins current',
      '0 base opacity beaten:state'
    ]);
    const chosen = trace(
      'opacity',
      [{ styles: { base: { opacity: 0.5 }, 'base:selected': { opacity: 0.2 } } as ResponsiveStyles, strength: OWN }],
      {
        state: 'selected'
      }
    );
    expect(lossText(chosen[1].loss!, chosen[1], WORDS)).toBe('Overridden by the selected rule, which outweighs every other state');
    // Between two layers' selected rules, the stronger layer wins.
    const both = trace(
      'opacity',
      [
        { styles: { 'base:selected': { opacity: 0.1 } } as ResponsiveStyles, strength: 1 },
        { styles: { 'base:selected': { opacity: 0.3 } } as ResponsiveStyles, strength: 2 }
      ],
      { state: 'selected', own: -1 }
    );
    expect(summary(both)).toEqual(['1 base:selected opacity wins', '0 base:selected opacity beaten:stronger']);
  });

  it('applies the container width the canvas measures around the element, and only that one', () => {
    const own = { base: { opacity: 0.5 }, 'cq-narrow': { opacity: 0.2 }, 'cq-medium': { opacity: 0.4 } } as ResponsiveStyles;
    const layers = [{ styles: own, strength: OWN }];
    expect(summary(trace('opacity', layers, { measuredRange: 'cq-narrow' }))).toEqual([
      '0 cq-medium opacity range',
      '0 cq-narrow opacity wins',
      '0 base opacity beaten:narrower current'
    ]);
    // Editing one width reads that width, whatever the canvas measures.
    expect(summary(trace('opacity', layers, { scope: 'cq-medium', measuredRange: 'cq-narrow' }))[0]).toBe(
      '0 cq-medium opacity wins current'
    );
  });

  it('orders a size’s own rules as the stylesheet writes them, and names a column count that is never written as such', () => {
    const own: ResponsiveStyles = { base: { gridTemplate: '2fr 1fr' }, desktop: { columns: 4 } };
    // Measured at tablet, the desktop count is never written, rather than kept for desktop screens.
    expect(summary(trace('columns', [{ styles: own, strength: OWN }], { preview: 'tablet' }))).toEqual([
      '0 desktop columns unwritten',
      '0 base gridTemplate wins'
    ]);
    // Inside one size's rule, a grid template is written after a column count.
    const same = trace('columns', [{ styles: { desktop: { columns: 2, gridTemplate: '1fr 2fr' } }, strength: OWN }], { scope: 'desktop' });
    expect(summary(same)).toEqual(['0 desktop gridTemplate wins', '0 desktop columns beaten:rival current']);
  });

  it('keeps a single-column value on phones, and multi-column values only off phones where wideColumns says so', () => {
    expect(
      summary(trace('columns', [{ styles: { base: { columns: 1 } }, strength: OWN, wideColumns: true }], { preview: 'phone' }))
    ).toEqual(['0 base columns wins current']);
    expect(summary(trace('columns', [{ styles: { base: { columns: 3 } }, strength: OWN }], { preview: 'phone' }))).toEqual([
      '0 base columns wins current'
    ]);
  });

  it('counts Custom CSS that sets the same CSS, and a composite like Gap over its parts', () => {
    const custom: ResponsiveStyles = { base: { opacity: 0.5, customCss: 'opacity: 0.2;' } };
    const withCustom = trace('opacity', [{ styles: custom, strength: OWN }]);
    expect(summary(withCustom)).toEqual(['0 base customCss wins', '0 base opacity beaten:rival current']);
    // Custom CSS that sets something else takes no part.
    expect(summary(trace('opacity', [{ styles: { base: { opacity: 0.5, customCss: 'color: red;' } }, strength: OWN }]))).toEqual([
      '0 base opacity wins current'
    ]);
    const gaps = trace('rowGap', [{ styles: { base: { gap: 'md' }, desktop: { rowGap: 'lg' } }, strength: OWN }], { scope: 'tablet' });
    expect(summary(gaps)).toEqual(['0 desktop rowGap size', '0 base gap wins']);
  });

  it('takes a side from a spacing pair only with its strongest rule, and a pair with both sides taken is not in effect', () => {
    const sides = trace('paddingBlock', [
      { styles: { base: { paddingBlockStart: 'sm' } }, strength: 1 },
      { styles: { base: { paddingBlockStart: 'md' } }, strength: 2 },
      { styles: { base: { paddingBlock: 'xs', paddingBlockStart: 'xl' } }, strength: OWN }
    ]);
    expect(summary(sides)).toEqual([
      '2 base paddingBlockStart wins side',
      '2 base paddingBlock wins current',
      '1 base paddingBlockStart beaten:stronger',
      '0 base paddingBlockStart beaten:stronger'
    ]);
    // The weakest side rule names the strongest as what beats it, not the one in between.
    expect(sides[3].loss?.kind === 'beaten' && sides[3].loss.by.key).toBe(sides[0].key);
    const taken = trace('paddingBlock', [
      { styles: { base: { paddingBlock: 'xs', paddingBlockStart: 'sm', paddingBlockEnd: 'md' } }, strength: OWN }
    ]);
    expect(taken.some((e) => e.wins)).toBe(false);
    expect(summary(taken).filter((l) => l.includes('wins side'))).toHaveLength(2);
    expect(summary(taken)).toContain('0 base paddingBlock beaten:side current');
    // A stronger pair beats a weaker side.
    expect(
      summary(
        trace('paddingBlock', [
          { styles: { base: { paddingBlockStart: 'xl' } }, strength: 1 },
          { styles: { base: { paddingBlock: 'xs' } }, strength: OWN }
        ])
      )
    ).toEqual(['1 base paddingBlock wins current', '0 base paddingBlockStart beaten:side']);
  });

  it('names the rule that holds a side, when the strongest side rule loses it to the pair', () => {
    const entries = trace('paddingBlock', [
      { styles: { base: { paddingBlockStart: 'sm' } }, strength: 1 },
      { styles: { base: { paddingBlockStart: 'md' } }, strength: 2 },
      { styles: { base: { paddingBlock: 'xs' } }, strength: OWN }
    ]);
    const pair = entries.find((e) => e.prop === 'paddingBlock')!;
    expect(pair.wins).toBe(true);
    for (const e of entries.filter((x) => x.prop === 'paddingBlockStart'))
      expect(e.loss?.kind === 'beaten' && e.loss.by.key).toBe(pair.key);
  });

  it('lets Custom CSS that sets one part of a composite take only that part', () => {
    const entries = trace('gap', [{ styles: { base: { gap: 'md', customCss: 'row-gap: 24px;' } }, strength: OWN }]);
    expect(summary(entries)).toEqual(['0 base customCss wins side', '0 base gap wins current']);
    expect(entries[1].losesSides).toEqual(['customCss']);
  });

  it('lets separate Custom CSS rules each take the part they set', () => {
    const entries = trace('gap', [
      { styles: { base: { gap: 'md', customCss: 'row-gap: 24px;' }, desktop: { customCss: 'column-gap: 8px;' } }, strength: OWN }
    ]);
    // Between them they set both of Gap's axes, so Gap itself sets nothing the element shows.
    expect(summary(entries)).toEqual(['0 desktop customCss wins side', '0 base customCss wins side', '0 base gap beaten:rival current']);
    // A Custom CSS rule beaten on one property still sets the other it writes.
    const weight = trace(
      'textStyle',
      [
        {
          styles: { base: { textStyle: 'text.body', customCss: 'font-size: 22px; font-weight: 700;' }, desktop: { fontSize: '28px' } },
          strength: OWN
        }
      ],
      { scope: 'desktop' }
    );
    expect(weight.find((e) => e.prop === 'customCss')).toMatchObject({ winsSide: true });
    expect(weight.find((e) => e.prop === 'customCss')?.loss).toBeUndefined();
  });

  it('keeps the trace to the inspected property’s own CSS', () => {
    const own: ResponsiveStyles = {
      base: { gap: 'md', rowGap: 'lg', customCss: 'row-gap: 24px;' },
      desktop: { customCss: 'column-gap: 8px;' }
    };
    expect(summary(trace('rowGap', [{ styles: own, strength: OWN }], { scope: 'desktop' }))).toEqual([
      '0 base customCss wins',
      '0 base rowGap beaten:rival',
      '0 base gap beaten:rival'
    ]);
  });

  it('lists a rule for another size that sets this CSS there, even where the rule in effect here does not write it', () => {
    const own: ResponsiveStyles = { base: { layout: 'grid' }, phone: { layout: 'row', customCss: 'flex-direction: column;' } };
    const entries = summary(trace('layout', [{ styles: own, strength: OWN }], { preview: 'desktop' }));
    expect(entries).toContain('0 phone customCss size');
  });

  it('lets a stronger Layout replace a weaker one whole, flex direction included', () => {
    const own: ResponsiveStyles = { base: { layout: 'row' }, desktop: { layout: 'grid' } };
    expect(summary(trace('layout', [{ styles: own, strength: OWN }], { scope: 'desktop' }))).toEqual([
      '0 desktop layout wins current',
      '0 base layout beaten:narrower'
    ]);
  });

  it('takes Border out of effect once a rule for each of its four sides beats it', () => {
    const side = '2px solid blue';
    const own: ResponsiveStyles = {
      base: { border: '1px solid red' },
      desktop: { borderBlockStart: side, borderBlockEnd: side, borderInlineStart: side, borderInlineEnd: side }
    };
    const entries = trace('border', [{ styles: own, strength: OWN }], { scope: 'desktop' });
    expect(entries.find((e) => e.prop === 'border')?.loss?.kind).toBe('beaten');
    expect(entries.filter((e) => e.winsSide)).toHaveLength(4);
    // Three sides leave Border in effect on the fourth.
    const three = trace(
      'border',
      [{ styles: { ...own, desktop: { borderBlockStart: side, borderBlockEnd: side, borderInlineStart: side } }, strength: OWN }],
      {
        scope: 'desktop'
      }
    );
    expect(three.find((e) => e.prop === 'border')).toMatchObject({
      wins: true,
      losesSides: ['borderBlockStart', 'borderBlockEnd', 'borderInlineStart']
    });
  });

  it('reads Row gap under Gap alone, and names the rule that took the most when a whole property is beaten', () => {
    expect(
      summary(
        trace('rowGap', [{ styles: { base: { gap: 'md' }, desktop: { customCss: 'column-gap: 8px;' } }, strength: OWN }], {
          scope: 'desktop'
        })
      )
    ).toEqual(['0 base gap wins']);
    const split = trace('gap', [
      { styles: { base: { gap: 'md', customCss: 'row-gap: 24px;' }, desktop: { customCss: 'column-gap: 8px;' } }, strength: OWN }
    ]);
    const gap = split.find((e) => e.prop === 'gap')!;
    expect(gap.loss?.kind === 'beaten' && gap.loss.by.scope).toBe('desktop');
  });

  it('resolves Custom CSS one declaration at a time, even when tracing Custom CSS itself', () => {
    const own: ResponsiveStyles = { base: { customCss: 'opacity: 0.4;' }, desktop: { customCss: 'color: red;' } };
    const entries = trace('customCss', [{ styles: own, strength: OWN }], { scope: 'desktop' });
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => !e.loss && e.winsSide)).toBe(true);
    // An outline whose width, style and colour are each set again is not in effect.
    const outline = trace(
      'customCss',
      [
        {
          styles: {
            base: { customCss: 'outline: 1px solid red;' },
            desktop: { customCss: 'outline-width: 2px; outline-style: dashed; outline-color: blue;' }
          },
          strength: OWN
        }
      ],
      { scope: 'desktop' }
    );
    expect(summary(outline)).toEqual(['0 desktop customCss wins current', '0 base customCss beaten:narrower']);
  });

  it('lets a weaker Layout keep the direction it writes once Custom CSS undoes the stronger one', () => {
    const own: ResponsiveStyles = { base: { layout: 'stack' }, desktop: { layout: 'grid', customCss: 'display: flex;' } };
    const entries = trace('layout', [{ styles: own, strength: OWN }], { scope: 'desktop' });
    expect(entries.find((e) => e.prop === 'layout' && e.scope === 'desktop')?.loss?.kind).toBe('beaten');
    // The stack still sets the direction, with Custom CSS taking its display.
    expect(entries.find((e) => e.prop === 'layout' && e.scope === 'base')).toMatchObject({ wins: true, losesSides: ['customCss'] });
    expect(entries.find((e) => e.prop === 'customCss')).toMatchObject({ winsSide: true });
  });

  it('leaves a weaker Layout’s direction out where the display that wins is not a flex box', () => {
    const own: ResponsiveStyles = { base: { layout: 'stack' }, desktop: { layout: 'grid', customCss: 'display: grid;' } };
    const entries = trace('layout', [{ styles: own, strength: OWN }], { scope: 'desktop' });
    expect(entries.find((e) => e.prop === 'customCss')).toMatchObject({ wins: true });
    expect(entries.filter((e) => e.prop === 'layout').every((e) => e.loss?.kind === 'beaten')).toBe(true);
  });

  it('counts Custom CSS that sets every side’s colour against Border', () => {
    const own: ResponsiveStyles = { base: { border: '1px solid red' }, desktop: { customCss: 'border-color: blue;' } };
    const entries = trace('border', [{ styles: own, strength: OWN }], { scope: 'desktop' });
    expect(entries.find((e) => e.prop === 'border')).toMatchObject({ wins: true, losesSides: ['customCss'] });
    expect(entries.find((e) => e.prop === 'customCss')).toMatchObject({ winsSide: true });
    // Every side's colour, not one of them.
    const sides = trace(
      'border',
      [{ styles: { ...own, desktop: { borderBlockStart: '3px solid green', customCss: 'border-color: blue;' } }, strength: OWN }],
      {
        scope: 'desktop'
      }
    );
    expect(sides.find((e) => e.prop === 'border')?.losesSides).toEqual(['customCss', 'borderBlockStart']);
  });

  it('orders rules for other states the same way whatever order they were stored in', () => {
    const a = { base: { opacity: 0.5 }, 'base:hover': { opacity: 0.7 }, 'base:focus': { opacity: 0.9 } } as ResponsiveStyles;
    const b = { 'base:focus': { opacity: 0.9 }, 'base:hover': { opacity: 0.7 }, base: { opacity: 0.5 } } as ResponsiveStyles;
    const order = (styles: ResponsiveStyles) => summary(trace('opacity', [{ styles, strength: OWN }]));
    expect(order(b)).toEqual(order(a));
  });

  it('lists container width rules in the order the stylesheet writes them, strongest first', () => {
    const own = { 'cq-wide': { opacity: 0.6 }, 'cq-narrow': { opacity: 0.2 }, 'cq-medium': { opacity: 0.4 } } as ResponsiveStyles;
    expect(summary(trace('opacity', [{ styles: own, strength: OWN }])).map((l) => l.split(' ')[1])).toEqual([
      'cq-wide',
      'cq-medium',
      'cq-narrow'
    ]);
  });

  it('names group states as rules in plain words', () => {
    const own = { base: { opacity: 0.5 }, 'base:groupHover': { opacity: 1 } } as ResponsiveStyles;
    const entries = trace('opacity', [{ styles: own, strength: OWN }], { state: 'groupHover' });
    expect(lossText(entries[1].loss!, entries[1], WORDS)).toBe('Overridden by the group hover rule');
  });
});

describe('rivalShown (#6506)', () => {
  const read = (styles: ResponsiveStyles, preview: 'phone' | 'desktop' = 'desktop') =>
    rivalShown(
      styleProvenance({ prop: 'columns', layers: [{ styles, strength: 1 }], ownLayer: 0, scope: 'base', state: null, preview }),
      'columns'
    );
  const both: ResponsiveStyles = { base: { columns: 1, gridTemplate: '1fr 1fr' } };

  it('names Column sizes for All sizes from tablet up, and nothing where the count shows', () => {
    expect(read(both)).toBe('gridTemplate');
    expect(read(both, 'phone')).toBeUndefined();
    expect(read({ base: { columns: 1 } })).toBeUndefined();
  });
  it('names it where a design also keeps its own count for the size, which those column sizes leave out', () => {
    expect(read({ ...both, desktop: { columns: 2 } })).toBe('gridTemplate');
  });
  it('says nothing where Extra CSS sets the tracks after the column sizes', () => {
    const tracks = 'grid-template-columns: 1fr';
    expect(read({ base: { ...both.base, customCss: tracks } })).toBeUndefined();
    expect(read({ ...both, desktop: { customCss: tracks } })).toBeUndefined();
    expect(read({ base: { ...both.base, customCss: 'column-gap: 0' } })).toBe('gridTemplate');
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
      computed: [{ name: 'opacity', value: '0.8' }]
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
    // Only rows that go somewhere can be chosen.
    expect(items.filter((i) => i.onSelect).map((i) => i.id)).toEqual([entries[0].key]);
    // While the browser is still asked, and with several CSS properties, each by its own name.
    const words = { ...WORDS, prop: 'opacity' };
    const pending = provenanceItems({ entries, words, layers: [], editable: () => false, go: () => {} });
    expect(pending.at(-1)).toMatchObject({ label: 'Computed value', hint: 'Measuring…' });
    const several = provenanceItems({
      entries,
      words,
      layers: [],
      editable: () => false,
      go: () => {},
      computed: [
        { name: 'display', value: 'flex' },
        { name: 'flex-direction', value: 'column' }
      ]
    });
    expect(several.slice(-2).map((i) => [i.label, i.hint])).toEqual([
      ['display', 'flex'],
      ['flex-direction', 'column']
    ]);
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

describe('quietTrace', () => {
  const body = { token: 'text.body' };
  const quiet = (
    prop: string,
    layers: StyleLayer[],
    opts: { scope?: StyleScope; state?: StyleState | null; own?: number; canOpen?: (layer: number) => boolean; textStyleRow?: boolean } = {}
  ) => {
    const { scope = 'base', state = null, own = layers.length - 1, canOpen = () => false, textStyleRow = true } = opts;
    const key = state ? `${scope}:${state}` : scope;
    const unset = (layers[own]?.styles as Record<string, Record<string, unknown>> | undefined)?.[key]?.[prop] === undefined;
    return quietTrace(trace(prop, layers, { scope, state, own }), { prop, ownLayer: own, scope, state, canOpen, textStyleRow, unset });
  };

  it('keeps an untouched part of the Text style set here quiet, as the Text style row names it (#5220)', () => {
    const layers = [{ styles: { base: { textStyle: body } } as ResponsiveStyles, strength: OWN }];
    for (const prop of [
      'fontFamily',
      'fontSize',
      'fontWeight',
      'lineHeight',
      'letterSpacing',
      'textTransform',
      'fontFeatureSettings',
      'fontVariationSettings'
    ])
      expect(quiet(prop, layers), prop).toBe(true);
    expect(quiet('textStyle', layers)).toBe(true);
    // A Text style for the size being edited names its parts there just the same.
    const desktop = [{ styles: { desktop: { textStyle: body } } as ResponsiveStyles, strength: OWN }];
    expect(quiet('fontSize', desktop, { scope: 'desktop' })).toBe(true);
    // In a state, the resting Text style shows through from rest, so the way there is offered.
    expect(quiet('fontSize', layers, { state: 'hover' })).toBe(false);
  });

  it('offers the trace where a Text style part comes from another size, is overridden, or competes', () => {
    const own = { styles: { base: { textStyle: body } } as ResponsiveStyles, strength: OWN };
    // Editing Desktop with the Text style set for All sizes: the way to All sizes is offered.
    expect(quiet('fontSize', [own], { scope: 'desktop' })).toBe(false);
    // A Text size set here beats the Text style: the row's own value and what it overrides are traced.
    const sized = { styles: { base: { textStyle: body, fontSize: '2rem' } } as ResponsiveStyles, strength: OWN };
    expect(quiet('fontSize', [sized])).toBe(false);
    // A Text size for phones competes at the previewed size.
    const phone = { styles: { base: { textStyle: body }, phone: { fontSize: '2rem' } } as ResponsiveStyles, strength: OWN };
    expect(quiet('fontSize', [phone])).toBe(false);
    // A design under the element setting the same part takes part too.
    const design = { styles: { base: { fontFamily: 'serif' } } as ResponsiveStyles, strength: 1 };
    expect(quiet('fontFamily', [design, own])).toBe(false);
    // With no Text style row (an element offered Text size but not Text style), the trace is the only explanation.
    expect(quiet('fontSize', [own], { textStyleRow: false })).toBe(false);
    // A part bound to a component property writes no CSS the trace reads, but it is set here, so it is traced.
    const bound = { styles: { base: { textStyle: body, fontFamily: { $prop: 'bodyFont' } } } as ResponsiveStyles, strength: OWN };
    expect(quiet('fontFamily', [bound])).toBe(false);
    // The Text style of a design layer is not this one's: its way there is offered when it can be opened.
    expect(quiet('fontSize', [own, { styles: {}, strength: OWN }], { canOpen: (l) => l === 0 })).toBe(false);
  });

  it('keeps a single uncontested default from a layer that cannot be opened quiet, and offers one that can be', () => {
    const layers = [
      { styles: { base: { color: 'text' } } as ResponsiveStyles, strength: 1 },
      { styles: {}, strength: OWN }
    ];
    expect(quiet('color', layers)).toBe(true);
    // Editing Desktop, the default for All sizes under it is still the one value there.
    expect(quiet('color', layers, { scope: 'desktop' })).toBe(true);
    expect(quiet('color', layers, { canOpen: (l) => l === 0 })).toBe(false);
    expect(quiet('color', [{ styles: {}, strength: OWN }])).toBe(true);
  });
});
