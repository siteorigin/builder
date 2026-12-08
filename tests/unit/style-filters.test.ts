/**
 * CSS filters, blend modes and outlines as style properties (#4522): a filter is a list of layers that keeps hidden
 * ones, every state may change all of them, and a value outside the grammar is refused by the operations and writes
 * nothing from a hand-edited document.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, FilterValue, ProjectState, StyleState, StyleValue } from '@shared/types';
import { STYLE_PROPS, isStateStyleProp, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import { describeFilter } from '@shared/filters';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, captureClipboard } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { literalTokenUses } from '@engine/tokens';
import { generateSiteCss } from '@generator/index';
import { SELECTION_ARGS } from '../../src/agent/selection';
import { DEFINITION_ARGS } from '../../src/agent/definition';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';

const PROPS = ['filter', 'mixBlendMode', 'outlineStyle', 'outlineWidth', 'outlineOffset', 'outlineColor'];
const STATES: StyleState[] = ['hover', 'focus', 'active', 'selected', 'groupHover', 'groupFocus'];

const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const home = (s: ProjectState) => s.pages[s.site.homePageId];
function withBoxes(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  for (const id of ['n_box', 'n_other']) {
    home(s).nodes[id] = { id, kind: 'element', tag: 'div', children: [] } as ElementNode;
    home(s).rootIds.push(id);
  }
  return s;
}
function set(s: ProjectState, property: string, value: unknown, state?: string): ProjectState {
  const op = {
    type: 'node.setStyle',
    owner: owner(s),
    nodeId: 'n_box',
    scope: 'base',
    ...(state ? { state } : {}),
    property,
    value
  };
  const v = validateOperation(op);
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}
const styles = (s: ProjectState) => home(s).nodes.n_box.styles;

const every: FilterValue = {
  layers: [
    { kind: 'blur', amount: '2px' },
    { kind: 'brightness', amount: 1.2 },
    { kind: 'contrast', amount: 0.8 },
    { kind: 'grayscale', amount: 1 },
    { kind: 'saturate', amount: 2 },
    { kind: 'sepia', amount: 0.5 },
    { kind: 'hue-rotate', amount: -90 },
    { kind: 'drop-shadow', x: '0px', y: '4px', blur: '8px', color: 'var(--so-color-text)' }
  ]
};

describe('filter, blend mode and outline styles', () => {
  it('are appearance controls on every kind of element, and every state may change them', () => {
    for (const prop of PROPS) {
      expect(STYLE_PROPS.find((p) => p.id === prop)?.group, prop).toBe('appearance');
      for (const state of STATES) expect(isStateStyleProp(prop, state), `${prop} ${state}`).toBe(true);
      for (const kind of ['element', 'text', 'image', 'link', 'icon']) expect(styleSetFor({ kind }), kind).toContain(prop);
    }
  });

  it('write a filter list in order, leaving hidden layers out and writing none when nothing shows', () => {
    expect(styleToCss('filter', every)).toEqual([
      'filter: blur(2px) brightness(1.2) contrast(0.8) grayscale(1) saturate(2) sepia(0.5) hue-rotate(-90deg) drop-shadow(0px 4px 8px var(--so-color-text))'
    ]);
    const hidden: FilterValue = {
      layers: [
        { kind: 'grayscale', amount: 1, hidden: true },
        { kind: 'blur', amount: '4px' }
      ]
    };
    expect(styleToCss('filter', hidden)).toEqual(['filter: blur(4px)']);
    expect(styleToCss('filter', { layers: [{ kind: 'grayscale', amount: 1, hidden: true }] })).toEqual(['filter: none']);
    expect(styleToCss('filter', { layers: [] })).toEqual(['filter: none']);
    expect(describeFilter(hidden)).toBe('Grayscale 100% (hidden), Blur 4px');
  });

  it('apply visible layers in the order the list has them', () => {
    const order: FilterValue = {
      layers: [
        { kind: 'sepia', amount: 1 },
        { kind: 'blur', amount: '2px' }
      ]
    };
    expect(styleToCss('filter', order)).toEqual(['filter: sepia(1) blur(2px)']);
    expect(styleToCss('mixBlendMode', 'multiply')).toEqual(['mix-blend-mode: multiply']);
    expect(styleToCss('transition', 'filter')).toEqual(['transition-property: filter']);
  });

  it('keep outline colours to ones a browser paints, in any hue unit', () => {
    for (const ok of [
      'hsl(0.5turn 70% 50%)',
      'rgb(255 0 0 / 1e-7)',
      'rgb(0%, 50%, 0%)',
      'rgb(none 255 0 / 0.5)',
      'oklch(0.7 0.1 none)',
      'currentcolor'
    ])
      expect(validateStyleValue('outlineColor', ok), ok).toBeNull();
    for (const bad of ['rgb(0, 50%, 0)', 'rgb(none, 255, 0)']) expect(validateStyleValue('outlineColor', bad), bad).toBeTruthy();
    expect(() => set(withBoxes(), 'outlineColor', 'var(--so-color-nope)')).toThrow(/not one of the site's colors/);
  });

  it('are values the assistant tools accept', () => {
    const value = { layers: [{ kind: 'grayscale', amount: 1 }] };
    const args = { scope: 'base', styles: [{ property: 'filter', value }] };
    expect(SELECTION_ARGS.style_selected_element.safeParse(args).success).toBe(true);
    expect(DEFINITION_ARGS.style_definition_element.safeParse(args).success).toBe(true);
  });

  it('are not pasted where a drop shadow follows a colour the site lacks', () => {
    const s = set(withBoxes(), 'filter', {
      layers: [{ kind: 'drop-shadow', x: '0px', y: '2px', blur: '4px', color: 'var(--so-color-text)' }]
    });
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    (copy.sets[0].styles.base!.filter as FilterValue).layers = [
      { kind: 'drop-shadow', x: '0px', y: '2px', blur: '4px', color: 'var(--so-color-nope)' }
    ];
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    expect(plan.operations).toEqual([]);
  });

  it.each([
    ['filter', { layers: [{ kind: 'drop-shadow', x: '0px', y: '2px', blur: '4px', color: 'var(--so-color-nope)' }] }],
    ['outlineColor', 'var(--so-color-nope)'],
    ['backgroundImage', { layers: [{ type: 'color', color: 'var(--so-color-nope)' }] }]
  ])('never bring back a %s naming a colour the site lacks, by paste or reset', (prop, value) => {
    const s = withBoxes();
    const box = () => home(s).nodes.n_box as ElementNode;
    // Only how it started names the colour: the copy arrives without that rule.
    box().startStyles = { base: { [prop]: value as StyleValue } };
    const reset = applyOperations(s, [{ type: 'node.resetStyles', owner: owner(s), nodeId: 'n_box' }]).state;
    expect(styles(reset)?.base?.[prop]).toBeUndefined();
    const paste = () => {
      const clip = captureClipboard(s, s.site.homePageId, 'n_box');
      return applyOperations(s, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner(s), parentId: null }], { clipboards: [clip] });
    };
    const pasted = paste();
    expect((home(pasted.state).nodes[pasted.results[0].nodeId as string] as ElementNode).startStyles).toBeUndefined();
    // A style it wears naming the colour refuses the paste.
    box().styles = { 'base:hover': { [prop]: value as StyleValue } };
    expect(paste).toThrow(/uses the site color "--so-color-nope"/);
  });

  it('store the list as written, keeping a hidden layer, and export grayscale that a hover turns off', () => {
    let s = set(withBoxes(), 'filter', { layers: [{ kind: 'grayscale', amount: 1, hidden: false }] });
    expect(styles(s)?.base).toEqual({ filter: { layers: [{ kind: 'grayscale', amount: 1 }] } });
    s = set(s, 'filter', { layers: [{ kind: 'grayscale', amount: 1, hidden: true }] }, 'hover');
    expect(styles(s)?.['base:hover']).toEqual({ filter: { layers: [{ kind: 'grayscale', amount: 1, hidden: true }] } });
    for (const state of STATES.filter((x) => !x.startsWith('group'))) s = set(s, 'mixBlendMode', 'multiply', state);
    s = set(s, 'outlineStyle', 'solid', 'focus');
    s = set(s, 'outlineWidth', '2px', 'focus');
    s = set(s, 'outlineOffset', '-2px', 'focus');
    s = set(s, 'outlineColor', { token: 'color.text' }, 'focus');
    const css = generateSiteCss(s);
    for (const decl of [
      'filter: grayscale(1)',
      'filter: none',
      'mix-blend-mode: multiply',
      'outline-style: solid',
      'outline-width: 2px',
      'outline-offset: -2px',
      'outline-color: var(--so-color-text)'
    ])
      expect(css).toContain(decl);
  });

  it.each<[string, unknown]>([
    ['filter', 'grayscale(1)'],
    ['filter', { layers: [{ kind: 'url', amount: 1 }] }],
    ['filter', { layers: [{ kind: 'grayscale', amount: 2 }] }],
    ['filter', { layers: [{ kind: 'brightness', amount: -1 }] }],
    ['filter', { layers: [{ kind: 'blur', amount: '-2px' }] }],
    ['filter', { layers: [{ kind: 'blur', amount: '10%' }] }],
    ['filter', { layers: [{ kind: 'blur', amount: '900px' }] }],
    ['filter', { layers: [{ kind: 'hue-rotate', amount: 720 }] }],
    ['filter', { layers: [{ kind: 'drop-shadow', x: '0', y: '0', blur: '4px', color: 'rgb(1)' }] }],
    ['filter', { layers: [{ kind: 'drop-shadow', x: '0', y: '0', blur: '4px', color: 'red) url(x' }] }],
    // A hidden layer is checked too: it can be shown again.
    ['filter', { layers: [{ kind: 'sepia', amount: 9, hidden: true }] }],
    ['filter', { layers: Array.from({ length: 13 }, () => ({ kind: 'sepia', amount: 1 })) }],
    ['mixBlendMode', 'dissolve'],
    ['outlineStyle', 'wavy'],
    ['outlineWidth', '-1px'],
    ['outlineWidth', '2'],
    ['outlineWidth', '100px'],
    ['outlineOffset', '5%'],
    ['outlineColor', 'rgb(1)'],
    ['outlineColor', 'blurple']
  ])('refuse %s %j and write nothing for it', (property, value) => {
    expect(validateStyleValue(property, value as StyleValue)).toBeTruthy();
    expect(styleToCss(property, value as StyleValue)).toEqual([]);
    expect(() => set(withBoxes(), property, value)).toThrow();
    const s = withBoxes();
    for (const key of ['base', 'base:hover'] as const) {
      home(s).nodes.n_box.styles = { [key]: { [property]: value as StyleValue } };
      expect(
        validateState(s).some((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box'),
        key
      ).toBe(true);
    }
  });

  it('follow a site colour from a drop shadow only while the site has it, and count it as a use', () => {
    const shadow = (color: string) => ({ layers: [{ kind: 'drop-shadow', x: '0px', y: '2px', blur: '4px', color, hidden: true }] });
    expect(() => set(withBoxes(), 'filter', shadow('var(--so-color-nope)'))).toThrow(/not one of the site's colors/);
    const s = set(withBoxes(), 'filter', shadow('var(--so-color-text)'));
    expect(literalTokenUses(s, 'color.text').length).toBeGreaterThan(0);
  });

  it('paste to another element', () => {
    let s = set(withBoxes(), 'filter', every);
    s = set(s, 'outlineColor', { token: 'color.text' });
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    const next = applyOperations(s, plan.operations).state;
    expect(home(next).nodes.n_other.styles?.base).toEqual(styles(s)?.base);
  });
});
