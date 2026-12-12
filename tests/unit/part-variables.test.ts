import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, PartVariable, SplitHandle } from '@shared/types';
import {
  handleShown,
  handlesOn,
  handlesProblems,
  offeredVariables,
  variantsMatch,
  carriedVariables,
  declaredVariables,
  isVariableKey,
  isVariableStyleKey,
  liveVariables,
  partVariable,
  partVariablesProblems,
  snapVariable,
  variableKey,
  variableValueProblem,
  withoutVariables
} from '@shared/part-variables';
import { unreadVariables } from '../../src/main/codecheck';

const SPLIT: PartVariable = {
  css: '--hero-split',
  kind: 'number',
  label: 'Copy width',
  min: 3,
  max: 9,
  step: 1,
  default: 5,
  presets: [
    { value: 4, label: 'Copy 4 : 8 picture' },
    { value: 6, label: 'Equal' }
  ]
};

/** A hero written in code: its container holds the copy and the picture side by side and declares their split. */
const hero = (over: Partial<ComponentDefinition> = {}): ComponentDefinition =>
  ({
    kind: 'code',
    componentId: 'hero.split',
    parts: {
      root: { nodeId: 'root', label: 'Section' },
      container: { nodeId: 'container', label: 'Container', styleControls: ['maxWidth', 'rowGap'], variables: { copyShare: SPLIT } },
      content: { nodeId: 'content', label: 'Copy', styleControls: ['gap'] },
      figure: { nodeId: 'figure', label: 'Image container', styleControls: ['aspectRatio'] },
      card: { nodeId: 'card', label: 'Card', list: 'items' }
    },
    handles: [
      {
        kind: 'split',
        label: 'Copy and picture',
        part: 'container',
        variable: 'copyShare',
        between: ['content', 'figure'],
        of: 12,
        sizing: 'tracks'
      }
    ],
    ...over
  }) as ComponentDefinition;

/** The hero with one part's variable declaration changed. */
const declaring = (v: unknown, name = 'copyShare'): ComponentDefinition => {
  const def = hero({ handles: undefined });
  def.parts.container = { ...def.parts.container, variables: { [name]: v as PartVariable } };
  return def;
};

describe('part variables: what a part may declare (docs/themes.md)', () => {
  it('takes a code part’s bounded number under a stable ID, written as a CSS custom property of the component’s own', () => {
    expect(partVariablesProblems(hero())).toEqual([]);
    expect(partVariable(hero(), 'container', 'var:copyShare')).toBe(SPLIT);
    expect(partVariable(hero(), 'content', 'var:copyShare')).toBeUndefined();
    // Stored and asked for by its key alone: never its CSS name, nor its bare ID.
    expect(partVariable(hero(), 'container', '--hero-split')).toBeUndefined();
    expect(partVariable(hero(), 'container', 'copyShare')).toBeUndefined();
    expect(partVariable(hero(), 'container', 'var:toString')).toBeUndefined();
    expect(variableKey('copyShare')).toBe('var:copyShare');
    expect(isVariableKey('var:copyShare')).toBe(true);
    for (const key of ['var:CopyShare', 'var:copy-share', 'var:', '--hero-split', 'paddingBlock', `var:${'a'.repeat(49)}`])
      expect(isVariableKey(key), key).toBe(false);
    // Any key meant as a variable, well formed or not, is never a style property.
    for (const key of ['var:copyShare', 'var:Bad', '--hero-split']) expect(isVariableStyleKey(key), key).toBe(true);
    expect(isVariableStyleKey('paddingBlock')).toBe(false);
  });

  it('refuses an ID or a CSS name it cannot take, or one two variables share', () => {
    expect(partVariablesProblems(declaring(SPLIT, 'copy-share'))[0]).toMatch(/“copy-share” is not a variable ID this app takes/);
    expect(partVariablesProblems(declaring(SPLIT, 'CopyShare'))[0]).toMatch(/is not a variable ID/);
    for (const css of ['--so-split', '--_split', '--Hero', 'hero-split', '--h', undefined])
      expect(partVariablesProblems(declaring({ ...SPLIT, css }))[0], String(css)).toMatch(/has the CSS name .*"css" is a custom property/);
    const twice = hero();
    twice.parts.content = { ...twice.parts.content, variables: { copyShare: { ...SPLIT, css: '--hero-copy' } } };
    expect(partVariablesProblems(twice)).toEqual(['part "content" declares the variable copyShare, which part "container" declares too.']);
    const sameCss = hero();
    sameCss.parts.content = { ...sameCss.parts.content, variables: { pictureShare: SPLIT } };
    expect(partVariablesProblems(sameCss)).toEqual([
      'part "content": the variable pictureShare is written as --hero-split, as the variable copyShare is.'
    ]);
  });

  it('refuses a declaration that is not a bounded number with its default and presets on its steps', () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ ...SPLIT, kind: 'length' }, /is of kind "length"; a variable is a "number"/],
      [{ ...SPLIT, label: ' ' }, /has no label/],
      [{ ...SPLIT, min: 9, max: 3 }, /needs a min below its max/],
      [{ ...SPLIT, step: 0 }, /step that is not a positive number/],
      [{ ...SPLIT, default: 10 }, /default that is not one of its values/],
      [{ ...SPLIT, step: 2, default: 4 }, /default that is not one of its values \(from 3 to 9, in steps of 2\)/],
      [{ ...SPLIT, presets: [{ value: 2, label: 'Too narrow' }] }, /a preset, “Too narrow”, that is not one of its values/],
      [{ ...SPLIT, presets: [{ value: 4 }] }, /a preset without a label/],
      [
        {
          ...SPLIT,
          presets: [
            { value: 4, label: 'A' },
            { value: 4, label: 'B' }
          ]
        },
        /two presets for 4/
      ],
      [{ ...SPLIT, unit: 'fr' }, /has "unit", which a variable does not take/]
    ];
    for (const [v, reason] of cases) expect(partVariablesProblems(declaring(v))[0], String(reason)).toMatch(reason);
    expect(partVariablesProblems(hero({ kind: 'managed' }))[0]).toMatch(/only a code component's stylesheet reads/);
  });

  it('takes a value within its bounds and on its steps, and snaps one that is not', () => {
    expect(variableValueProblem(SPLIT, 6)).toBeNull();
    expect(variableValueProblem(SPLIT, 10)).toBe('Copy width takes a number from 3 to 9; 10 is outside that.');
    expect(variableValueProblem(SPLIT, 5.5)).toMatch(/goes in steps of 1 from 3; 5.5 is between two of them/);
    expect(variableValueProblem(SPLIT, '6')).toMatch(/takes a number from 3 to 9/);
    expect(variableValueProblem(SPLIT, Number.NaN)).toMatch(/takes a number/);
    const tenths: PartVariable = { css: '--overlap', kind: 'number', label: 'Overlap', min: 0, max: 1, step: 0.1, default: 0.5 };
    expect(variableValueProblem(tenths, 0.3)).toBeNull();
    expect(snapVariable(tenths, 0.29)).toBe(0.3);
    expect(snapVariable(SPLIT, 12)).toBe(9);
    expect(snapVariable(SPLIT, 0)).toBe(3);
    expect(snapVariable(SPLIT, 6.4)).toBe(6);
    expect(snapVariable({ min: 0, max: 5, step: 2 }, 5)).toBe(4);
    // A value the variable takes snaps to itself, kept to the precision of its steps and of where they start.
    for (const [v, value] of [
      [{ min: 0.125, max: 4, step: 1 }, 1.125],
      [{ min: 0, max: 1, step: 0.333333 }, 0.333333],
      [{ min: 0.05, max: 1, step: 0.1 }, 0.35]
    ] as const) {
      expect(snapVariable(v, value)).toBe(value);
      expect(variableValueProblem({ ...v, css: '--x-y', kind: 'number', label: 'X', default: v.min }, snapVariable(v, value))).toBeNull();
    }
  });

  it('reads no declaration on a component that is not code, or one this app could not use', () => {
    expect(partVariable(hero(), 'container', 'var:copyShare')).toEqual(SPLIT);
    expect(partVariable(hero({ kind: 'managed' }), 'container', 'var:copyShare')).toBeUndefined();
    const broken = hero();
    broken.parts.container = { ...broken.parts.container, variables: { copyShare: { ...SPLIT, max: 2 } } };
    expect(partVariable(broken, 'container', 'var:copyShare')).toBeUndefined();
  });

  it('writes only what the part declares, at rest, with a value it takes, under its CSS name', () => {
    const rs = {
      base: { 'var:copyShare': 6, maxWidth: '1px', '--hero-split': 7, 'var:nope': 2 },
      tablet: { 'var:copyShare': 12 },
      'base:hover': { 'var:copyShare': 6 }
    };
    expect(liveVariables(hero(), 'container', rs as never)).toEqual({
      base: { '--hero-split': 6, maxWidth: '1px' },
      tablet: {},
      'base:hover': {}
    });
    expect(liveVariables(hero(), 'content', rs as never)).toEqual({ base: { maxWidth: '1px' }, tablet: {}, 'base:hover': {} });
    const clean = { base: { maxWidth: '1px' } };
    expect(liveVariables(hero(), 'container', clean as never)).toBe(clean);
    expect(liveVariables(hero(), 'container', null)).toBeUndefined();
    expect(withoutVariables(rs as never)).toEqual({ base: { maxWidth: '1px' }, tablet: {}, 'base:hover': {} });
    expect(withoutVariables(clean as never)).toBe(clean);
    expect(withoutVariables('x' as never)).toBeUndefined();
  });

  it('carries a value to the same part of the same component, declaring the same ID and taking the value, alone', () => {
    const rs = { base: { 'var:copyShare': 6, maxWidth: '1px' }, phone: { 'var:copyShare': 9 } };
    // Another theme's hero.split, its variable written under another CSS name: kept, by its ID.
    const other = hero();
    other.parts.container = { ...other.parts.container, variables: { copyShare: { ...SPLIT, css: '--split', max: 8 } } };
    expect(carriedVariables(hero(), other, 'container', rs as never)).toEqual({
      styles: { base: { 'var:copyShare': 6, maxWidth: '1px' }, phone: {} },
      dropped: ['Copy width']
    });
    // Another component with a variable of that ID means something else: dropped, and said.
    const screenshot = hero({ componentId: 'hero.screenshot' });
    expect(carriedVariables(hero(), screenshot, 'container', rs as never)).toEqual({
      styles: { base: { maxWidth: '1px' }, phone: {} },
      dropped: ['Copy width']
    });
    expect(carriedVariables(hero(), hero(), 'container', rs as never).dropped).toEqual([]);
  });

  it('tells the assistant each part’s variables by key, with their bounds and what they are for', () => {
    const described = hero();
    described.parts.container = {
      ...described.parts.container,
      variables: { copyShare: { ...SPLIT, description: 'Columns the copy takes.' } }
    };
    expect(declaredVariables(described)).toEqual({
      container: {
        'var:copyShare': {
          label: 'Copy width',
          description: 'Columns the copy takes.',
          min: 3,
          max: 9,
          step: 1,
          default: 5,
          presets: SPLIT.presets
        }
      }
    });
    expect(declaredVariables(hero({ kind: 'managed' }))).toBeUndefined();
  });
});

describe('handles: a canvas control bound to a part variable', () => {
  const split = (over: Record<string, unknown>) => hero({ handles: [{ ...hero().handles![0], ...over } as never] });

  it('takes a split between two parts side by side, bound to a whole-share variable of the part that holds them', () => {
    expect(handlesProblems(hero())).toEqual([]);
    expect(handlesOn(hero(), 'container')).toHaveLength(1);
    expect(handlesOn(hero(), 'figure')).toHaveLength(1);
    expect(handlesOn(hero(), 'card')).toEqual([]);
    expect(handlesProblems(hero({ handles: undefined }))).toEqual([]);
  });

  it('refuses a split it could not draw or that would fight the parts’ own columns', () => {
    const fighting = hero();
    fighting.parts.figure = { ...fighting.parts.figure, styleControls: ['columnSpan'] };
    const tenths = hero();
    tenths.parts.container = { ...tenths.parts.container, variables: { copyShare: { ...SPLIT, step: 0.5, default: 5 } } };
    const rooted = hero({
      handles: [{ ...hero().handles![0], part: 'root' }]
    });
    rooted.parts.root = { ...rooted.parts.root, variables: { copyShare: SPLIT } };
    rooted.parts.container = { ...rooted.parts.container, variables: undefined };
    const offTop = hero();
    offTop.parts.container = { ...offTop.parts.container, variables: { copyShare: { ...SPLIT, max: 8.5 } } };
    const halves = hero();
    halves.parts.container = {
      ...halves.parts.container,
      variables: { copyShare: { ...SPLIT, min: 3.5, max: 8.5, default: 5.5, presets: undefined } }
    };
    const halfMin = hero();
    halfMin.parts.container = {
      ...halfMin.parts.container,
      variables: { copyShare: { ...SPLIT, min: 3.5, max: 9, default: 5.5, presets: undefined } }
    };
    const fromNothing = hero();
    fromNothing.parts.container = { ...fromNothing.parts.container, variables: { copyShare: { ...SPLIT, min: 0 } } };
    // A hand-edited list of controls that is not a list is not read as one.
    const stringControls = hero();
    stringControls.parts.figure = { ...stringControls.parts.figure, styleControls: 'columnSpan' as never };
    expect(() => handlesProblems(stringControls)).not.toThrow();
    const cases: Array<[ComponentDefinition, RegExp]> = [
      [split({ kind: 'edge' }), /handle 1 is of kind "edge"; a handle is a "split"/],
      [split({ label: '' }), /has no label/],
      [split({ of: 1 }), /divides by 1; "of" is a whole number from 2 to 24/],
      [split({ of: 12.5 }), /"of" is a whole number/],
      [split({ part: 'nope' }), /names the part "nope", which the component does not have/],
      [rooted, /sets its variable on the root part/],
      [split({ variable: 'nope' }), /binds nope, which part "container" does not declare/],
      [split({ variable: '--hero-split' }), /binds --hero-split, which part "container" does not declare/],
      [split({ sizing: undefined }), /sizes by undefined; "sizing" is "tracks" \(a grid's tracks\) or "space"/],
      [split({ sizing: 'fr' }), /sizes by "fr"/],
      [split({ of: 8 }), /from 3 to 9; a split of 8 takes 1 to 7/],
      [tenths, /goes in steps of 0.5 from 3 to 9; a split's shares are whole/],
      [offTop, /goes in steps of 1 from 3 to 8.5; a split's shares are whole/],
      [halves, /goes in steps of 1 from 3.5 to 8.5; a split's shares are whole/],
      [halfMin, /goes in steps of 1 from 3.5 to 9; a split's shares are whole/],
      [fromNothing, /from 0 to 9; a split of 12 takes 1 to 11/],
      [split({ between: ['content'] }), /needs "between": two different parts/],
      [split({ between: ['content', 'content'] }), /needs "between": two different parts/],
      [split({ between: ['content', 'nope'] }), /needs "between": two different parts/],
      [split({ between: ['root', 'figure'] }), /splits the root part/],
      [split({ between: ['content', 'card'] }), /splits part "card", which is repeated for each item of a list/],
      [fighting, /splits part "figure", which declares columnSpan: the two would fight over its columns/],
      [split({ axis: 'y' }), /has "axis", which a split does not take/],
      [
        hero({ handles: [hero().handles![0], hero().handles![0]] }),
        /handle 2 \(Copy and picture\) binds copyShare, which handle 1 binds too/
      ],
      [hero({ kind: 'managed' }), /only a code component declares handles/],
      [hero({ handles: {} as never }), /handles must be a list of at most 8/]
    ];
    for (const [def, reason] of cases) expect(handlesProblems(def)[0], String(reason)).toMatch(reason);
  });
});

describe('variables and handles by layout (#5625)', () => {
  /** The hero with two layouts and two densities, its split and its variable belonging to the options given. */
  const layered = (variable?: unknown, handle?: unknown): ComponentDefinition => {
    const def = hero({
      variantAxes: {
        layout: {
          label: 'Layout',
          default: 'split',
          options: { split: { label: 'Split' }, stack: { label: 'Stack' }, wide: { label: 'Wide' } }
        },
        // Its default is not its first option, so a reading that takes the first is caught.
        density: { label: 'Density', default: 'roomy', options: { tight: { label: 'Tight' }, roomy: { label: 'Roomy' } } }
      }
    });
    def.parts.container = {
      ...def.parts.container,
      variables: { copyShare: { ...SPLIT, ...(variable === undefined ? {} : { variants: variable as never }) } }
    };
    if (handle !== undefined) def.handles = [{ ...def.handles![0], variants: handle as never }];
    return def;
  };

  it('holds where the placement shows one of the options listed on every axis named, its default where it names none', () => {
    const def = layered({ layout: ['split', 'wide'] });
    expect(variantsMatch(def, undefined, { layout: 'stack' })).toBe(true);
    expect(variantsMatch(def, { layout: ['split', 'wide'] }, undefined)).toBe(true);
    expect(variantsMatch(def, { layout: ['split', 'wide'] }, { layout: 'wide' })).toBe(true);
    expect(variantsMatch(def, { layout: ['split', 'wide'] }, { layout: 'stack' })).toBe(false);
    expect(variantsMatch(def, { layout: ['stack'] }, {})).toBe(false);
    expect(variantsMatch(def, { density: ['roomy'] }, {})).toBe(true);
    expect(variantsMatch(def, { density: ['tight'] }, {})).toBe(false);
    // Every axis named, together: the first failing is enough, whichever it is.
    expect(variantsMatch(def, { layout: ['split'], density: ['tight'] }, { layout: 'split' })).toBe(false);
    expect(variantsMatch(def, { layout: ['stack'], density: ['roomy'] }, {})).toBe(false);
    // Named by none at all: every placement.
    expect(variantsMatch(def, {}, { layout: 'stack' })).toBe(true);
    // A default naming none of the axis's options shows its first, as the site does.
    const stray = layered();
    stray.variantAxes!.layout.default = 'splti';
    expect(variantsMatch(stray, { layout: ['split'] }, {})).toBe(true);
    expect(variantsMatch(def, { layout: ['split'], density: ['tight'] }, { layout: 'split', density: 'tight' })).toBe(true);
    // An axis the component doesn't have never holds.
    expect(variantsMatch(def, { tone: ['dark'] }, {})).toBe(false);
  });

  it('holds where the option can’t be known only if every option of its axis is listed', () => {
    const def = layered();
    const bound = { layout: { $prop: 'layout' } as never };
    expect(variantsMatch(def, { layout: ['split', 'wide'] }, bound)).toBe(false);
    expect(variantsMatch(def, { layout: ['split', 'stack', 'wide'] }, bound)).toBe(true);
    // Bound to UI state as much as to a property.
    expect(variantsMatch(def, { layout: ['split', 'wide'] }, { layout: { $state: 'open' } as never })).toBe(false);
    expect(variantsMatch(def, { layout: ['split', 'stack', 'wide'] }, { layout: { $state: 'open' } as never })).toBe(true);
    // A code placement still naming an option the component no longer has is given nothing: the code's own fallback.
    expect(variantsMatch(def, { layout: ['split'] }, { layout: 'gone' })).toBe(false);
    expect(variantsMatch(def, { layout: ['split', 'stack', 'wide'] }, { layout: 'gone' })).toBe(true);
    // A managed design shows the axis default for one.
    expect(variantsMatch({ ...def, kind: 'managed' }, { layout: ['split'] }, { layout: 'gone' })).toBe(true);
  });

  it('offers a variable only where its options hold, and declares it everywhere', () => {
    const def = layered({ layout: ['split'] });
    expect(partVariablesProblems(def)).toEqual([]);
    expect(offeredVariables(def, 'container', { layout: 'split' }).map(([k]) => k)).toEqual(['var:copyShare']);
    expect(offeredVariables(def, 'container', { layout: 'stack' })).toEqual([]);
    expect(offeredVariables(layered(), 'container', { layout: 'stack' }).map(([k]) => k)).toEqual(['var:copyShare']);
    // Still declared: written into the page, carried by a swap, and told to the assistant with its options.
    expect(partVariable(def, 'container', 'var:copyShare')).toBeDefined();
    expect(liveVariables(def, 'container', { base: { 'var:copyShare': 6 } })).toEqual({ base: { '--hero-split': 6 } });
    expect(carriedVariables(def, def, 'container', { base: { 'var:copyShare': 6 } })).toEqual({
      styles: { base: { 'var:copyShare': 6 } },
      dropped: []
    });
    expect(declaredVariables(def)?.container['var:copyShare']).toMatchObject({ variants: { layout: ['split'] } });
  });

  it('draws a handle only where both its own options and its variable’s hold', () => {
    const def = layered({ layout: ['split', 'wide'] }, { density: ['roomy'] });
    expect(handlesProblems(def)).toEqual([]);
    const h = def.handles![0] as SplitHandle;
    expect(handleShown(def, h, {})).toBe(true);
    expect(handleShown(def, h, { layout: 'wide' })).toBe(true);
    expect(handleShown(def, h, { layout: 'stack' })).toBe(false);
    expect(handleShown(def, h, { layout: 'split', density: 'tight' })).toBe(false);
    expect(handleShown(layered(), layered().handles![0], { layout: 'stack' })).toBe(true);
    // Its own condition on more than one axis, each read.
    const both = layered(undefined, { layout: ['split'], density: ['roomy'] });
    expect(handleShown(both, both.handles![0], {})).toBe(true);
    expect(handleShown(both, both.handles![0], { density: 'tight' })).toBe(false);
    expect(handleShown(both, both.handles![0], { layout: 'wide' })).toBe(false);
  });

  it('refuses options the component doesn’t have, on a variable or a handle, and a handle its variable never shares', () => {
    // What the component lacks: refused, yet a project holding one still reads the declaration (Project health reports
    // it), offering it on no placement and writing what placements saved.
    const missing: Array<[unknown, RegExp]> = [
      [{ shape: ['round'] }, /names the variant axis "shape", which the component does not have/],
      [{ layout: ['grid'] }, /names the layout "grid", which the component does not have/],
      [{ layout: ['split'], shape: ['round'] }, /names the variant axis "shape"/],
      [{ layout: ['split', 'grid'] }, /names the layout "grid"/]
    ];
    // Misshapen: no declaration this app reads at all.
    const misshapen: Array<[unknown, RegExp]> = [
      [{ layout: [] }, /lists no options of its "layout" axis/],
      [{ layout: 'split' }, /lists no options of its "layout" axis/],
      [{ layout: ['split', 3] }, /lists no options of its "layout" axis/],
      [{ density: ['roomy'], layout: ['split', 'split'] }, /lists an option of its "layout" axis twice/],
      [['split'], /has "variants" that is not a record of variant axes/]
    ];
    for (const [variants, reason] of [...missing, ...misshapen]) {
      expect(partVariablesProblems(layered(variants))[0], String(reason)).toMatch(reason);
      expect(handlesProblems(layered(undefined, variants))[0], String(reason)).toMatch(reason);
    }
    for (const [variants] of missing) {
      const def = layered(variants);
      expect(partVariable(def, 'container', 'var:copyShare'), JSON.stringify(variants)).toBeDefined();
      expect(offeredVariables(def, 'container', { layout: 'split' })).toEqual([]);
      expect(handleShown(def, def.handles![0], { layout: 'split' })).toBe(false);
      expect(liveVariables(def, 'container', { base: { 'var:copyShare': 6 } })).toEqual({ base: { '--hero-split': 6 } });
    }
    for (const [variants] of misshapen) expect(partVariable(layered(variants), 'container', 'var:copyShare')).toBeUndefined();
    // A split of a part a hand edit damaged is refused, never thrown over.
    const damaged = layered();
    (damaged.parts as Record<string, unknown>).figure = null;
    expect(handlesProblems(damaged)[0]).toMatch(/needs "between": two different parts/);
    // An empty record names no option: every layout, as without one.
    expect(partVariablesProblems(layered({}))).toEqual([]);
    expect(handlesProblems(layered({}, {}))).toEqual([]);
    expect(offeredVariables(layered({}), 'container', { layout: 'stack' })).toHaveLength(1);
    expect(handlesProblems(layered({ layout: ['split'] }, { layout: ['stack', 'wide'] }))[0]).toMatch(
      /belongs to layout options that copyShare does not, so no placement would show it/
    );
    expect(handlesProblems(layered({ layout: ['split'] }, { layout: ['split', 'wide'] }))).toEqual([]);
  });
});

describe('unreadVariables: a declared variable its stylesheet does not set and read', () => {
  const unset = 'part "container" declares a variable written as --hero-split, which its stylesheet never sets';
  const unread = 'part "container" declares a variable written as --hero-split, which its stylesheet never reads with var(--hero-split).';
  it('takes a variable the part’s class sets to its default and a rule reads with var()', () => {
    const both = `<div style="--hero-split: 5"></div>\n<style>\n.hero__inner { --hero-split: 5; grid-template-columns: var( --hero-split , 5); }\n</style>`;
    expect(unreadVariables(both, hero())).toEqual([]);
  });

  it('refuses one only read with a fallback, which a copy of the section inside another would inherit', () => {
    const fallback = `<style>.hero { grid-template-columns: var(--hero-split, 5); }</style>`;
    expect(unreadVariables(fallback, hero())).toEqual([expect.stringContaining(unset)]);
    // Set in the markup's own style attribute, or by a longer name, is not set by the stylesheet.
    expect(
      unreadVariables(`<div style="--hero-split: 5"></div><style>.x { --hero-split-wide: 1; width: var(--hero-split); }</style>`, hero())
    ).toEqual([expect.stringContaining(unset)]);
  });

  it('finds no read in a comment, quoted text or the markup, nor under a longer name', () => {
    const commented = `<div>var(--hero-split)</div>\n<style>/* var(--hero-split) */ .hero { --hero-split: 5; }</style>`;
    expect(unreadVariables(commented, hero())).toEqual([unread]);
    const quoted = `<style>.hero { --hero-split: 5; } .hero::after { content: "var(--hero-split)"; }</style>`;
    expect(unreadVariables(quoted, hero())).toEqual([unread]);
    expect(unreadVariables('<style>.x { --hero-split: 5; width: var(--hero-split-wide); }</style>', hero())).toEqual([unread]);
    // And no declaration inside quoted text.
    expect(unreadVariables(`<style>.x::after { content: "--hero-split: 5"; width: var(--hero-split); }</style>`, hero())).toEqual([
      expect.stringContaining(unset)
    ]);
  });

  it('finds neither in a stylesheet commented out of the markup, a condition, or a function named like var()', () => {
    const both = '.x { --hero-split: 5; width: var(--hero-split); }';
    expect(unreadVariables(`<!-- <style>${both}</style> -->`, hero())).toEqual([expect.stringContaining(unset), unread]);
    expect(unreadVariables(`<style>@supports ( --hero-split: 5) { .x { width: myvar(--hero-split); } }</style>`, hero())).toEqual([
      expect.stringContaining(unset),
      unread
    ]);
    expect(
      unreadVariables(`<style>@supports (--a: 1) { .x {--hero-split:5;width:calc(var(--hero-split) * 1px)} }</style>`, hero())
    ).toEqual([]);
  });
});
