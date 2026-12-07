/**
 * The selected style state (#1973): a rule for a button while its tab is chosen, its toggle is on or its disclosure is
 * open (`aria-selected`, `aria-pressed` or `aria-expanded` is "true"). It is stored beside each size like hover, sets
 * the same appearance properties, is written after hover and before focus and pressing, never behind a hover query,
 * and is measured by inspect_component on the choices a page does not start on.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { ComponentDefinition, ElementNode, LinkNode, ProjectState } from '@shared/types';
import { STYLE_STATES, parseStyleScopeKey } from '@shared/types';
import {
  MEDIA_QUERIES,
  STATE_WORDS,
  flattenStates,
  isStateStyleProp,
  stateStyleError,
  stateStyleProps,
  STATE_STYLE_PROPS
} from '@shared/styles';
import { stateUnder } from '../../src/renderer/src/lib/style-source';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { generateSiteCss } from '@generator/index';
import { pageNodeClass } from '@shared/component-names';
import { inspectionSteps, planComponentInspection, type InspectTarget } from '@agent/component-inspection';

const SELECTORS = '[aria-selected="true"], [aria-pressed="true"], [aria-expanded="true"]';
/** What every selected rule carries to outweigh the theme's own rules for a chosen button. */
const WEIGHT = ':not(:root)'.repeat(6);

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];

function apply(s: ProjectState, ops: unknown[]): ProjectState {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]).state;
}

/** Home with a plain box `n_box` and a button `n_link`. */
function withBoxes(): ProjectState {
  const s = fresh();
  const page = home(s);
  page.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.nodes.n_link = {
    id: 'n_link',
    kind: 'link',
    link: { type: 'url', target: 'https://example.com/' },
    label: 'Talk to us',
    appearance: 'secondary'
  } as LinkNode;
  page.rootIds.push('n_box', 'n_link');
  return s;
}
const set = (s: ProjectState, scope: string, state: string | undefined, property: string, value: unknown, nodeId: string) =>
  apply(s, [
    { type: 'node.setStyle', owner: { kind: 'page', id: s.site.homePageId }, nodeId, scope, ...(state ? { state } : {}), property, value }
  ]);

describe('the selected state in the style map', () => {
  it('is an element’s own state, written after hover, focus and pressing', () => {
    expect(STYLE_STATES).toEqual(['groupHover', 'groupFocus', 'hover', 'focus', 'active', 'selected']);
    expect(parseStyleScopeKey('phone:selected')).toEqual({ scope: 'phone', state: 'selected' });
    expect(parseStyleScopeKey('cq-narrow:selected')).toEqual({ scope: 'cq-narrow', state: 'selected' });
    expect(STATE_WORDS.selected).toBe('while selected');
  });

  it('is stored beside each size and sets what hover sets, and no more', () => {
    let s = withBoxes();
    s = set(s, 'base', 'selected', 'background', '#ff0000', 'n_link');
    s = set(s, 'phone', 'selected', 'color', '#ffffff', 'n_link');
    expect(home(s).nodes.n_link.styles).toEqual({ 'base:selected': { background: '#ff0000' }, 'phone:selected': { color: '#ffffff' } });
    expect(stateStyleProps('selected')).toEqual(STATE_STYLE_PROPS);
    expect(isStateStyleProp('background', 'selected')).toBe(true);
    for (const prop of ['translateY', 'scale', 'paddingBlock', 'layout', 'hidden', 'transition']) {
      expect(isStateStyleProp(prop, 'selected'), prop).toBe(false);
      expect(
        () =>
          set(
            s,
            'base',
            'selected',
            prop,
            prop === 'hidden' ? true : prop === 'layout' ? 'row' : prop === 'transition' ? 'colors' : prop === 'scale' ? 1.1 : '4px',
            'n_link'
          ),
        prop
      ).toThrow(EngineError);
    }
    expect(stateStyleError('translateY', 'selected')).toMatch(/cannot change while selected: a press or selection changes only/);
  });
});

describe('the stylesheet', () => {
  const cls = (id: string) => `.${pageNodeClass(id)}`;

  it('matches the attribute each state button carries, on the element itself, behind no hover query', () => {
    let s = withBoxes();
    s = set(s, 'base', 'selected', 'background', '#ff0000', 'n_box');
    s = set(s, 'phone', 'selected', 'color', '#00ff00', 'n_box');
    const css = generateSiteCss(s);
    expect(css).toContain(`${cls('n_box')}:where(${SELECTORS})${WEIGHT} {\n\tbackground: #ff0000;`);
    // Every size's rule sits in its own query, and none in a hover query.
    expect(css).toContain(`@media ${MEDIA_QUERIES.phone} {\n\t${cls('n_box')}:where(${SELECTORS})${WEIGHT} {\n\t\tcolor: #00ff00;`);
    expect(css).not.toMatch(/hover: hover\)[^}]*aria-selected/);
  });

  it('writes it after hover, focus and press, so a chosen button keeps its look under the pointer', () => {
    let s = withBoxes();
    s = set(s, 'base', 'selected', 'background', '#000003', 'n_box');
    s = set(s, 'base', 'active', 'background', '#000002', 'n_box');
    s = set(s, 'base', 'focus', 'background', '#000001', 'n_box');
    s = set(s, 'base', 'hover', 'background', '#000000', 'n_box');
    const css = generateSiteCss(s);
    const at = ['#000000', '#000001', '#000002', '#000003'].map((c) => css.indexOf(`background: ${c};`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('paints a button’s selected look through its own colour variables, in a rule heavier than the theme’s for a chosen segment', () => {
    let s = withBoxes();
    s = set(s, 'base', 'selected', 'background', '#123456', 'n_link');
    s = set(s, 'base', 'selected', 'color', '#ffffff', 'n_link');
    const css = generateSiteCss(s);
    const open = css.indexOf(`${cls('n_link')}:where(${SELECTORS})${WEIGHT} {`);
    expect(open).toBeGreaterThan(0);
    const rule = css.slice(open, css.indexOf('}', open));
    for (const d of [
      '--so-btn-bg: #123456;',
      '--so-btn-bg-hover: #123456;',
      'background: var(--so-btn-bg);',
      'color: #ffffff;',
      '--so-btn-fg: #ffffff;'
    ])
      expect(rule).toContain(d);
    // Never the colour itself, which would beat a stronger layer's resting colour.
    expect(rule).not.toContain('background: #123456');
  });
});

describe('a selected rule beats every layer’s resting rules, as the stylesheet writes it', () => {
  const design = { 'base:selected': { color: '#ff0000' } };
  const placement = { base: { color: '#0000ff' } };

  it('is kept when layers are folded into one, where a stronger layer sets the resting value', () => {
    // A wrapper's selected colour, under a placement's resting one: the selected button stays red when they fold.
    expect(
      flattenStates([
        { styles: design, strength: 1 },
        { styles: placement, strength: 3 }
      ])
    ).toEqual({ 'base:selected': { color: '#ff0000' } });
    // A hover, which a stronger layer's resting value does beat, is not.
    expect(
      flattenStates([
        { styles: { 'base:hover': { color: '#ff0000' } }, strength: 1 },
        { styles: placement, strength: 3 }
      ])
    ).toEqual({});
  });

  it('shows through in the Inspector over this element’s own resting value, and a stronger layer’s selected value over a weaker one’s', () => {
    const input = { prop: 'color', scope: 'base' as const, state: 'selected' as const, preview: 'desktop' as const };
    expect(stateUnder({ ...input, styles: placement, inherited: design })).toEqual({ value: '#ff0000', from: 'design' });
    const layers = [
      { styles: design, strength: 1 },
      { styles: { 'base:selected': { color: '#00ff00' } }, strength: 3 },
      { styles: placement, strength: 4 }
    ];
    expect(stateUnder({ ...input, styles: undefined, inherited: undefined, layers })).toEqual({ value: '#00ff00', from: 'design' });
    // The element's own resting value still shows through in states that a resting rule beats.
    expect(stateUnder({ ...input, state: 'hover', styles: placement, inherited: { 'base:hover': { color: '#ff0000' } } })).toEqual({
      value: '#0000ff',
      from: 'default'
    });
  });
});

describe('inspect_component measures the choices a page does not start on', () => {
  const link = (id: string, action: unknown, styles?: unknown) => ({
    id,
    kind: 'link',
    link: { type: 'none', target: '' },
    label: id,
    appearance: 'secondary',
    stateAction: action,
    ...(styles ? { styles } : {})
  });
  const design = (tabStyles?: unknown, variantStyles?: unknown): ComponentDefinition =>
    ({
      schemaVersion: 1,
      id: 'proj_tabs',
      componentId: 'proj_tabs',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Package tabs',
      description: '',
      category: 'content',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'r', label: 'Tabs' } },
      state: {
        plan: {
          type: 'enum',
          label: 'Plan',
          options: [
            { value: 'a', label: 'Solar' },
            { value: 'b', label: 'Battery' },
            { value: 'c', label: 'Backup' }
          ],
          initial: 'a'
        },
        open: { type: 'boolean', label: 'Open', initial: false }
      },
      ...(variantStyles
        ? {
            variantAxes: {
              tone: {
                label: 'Tone',
                default: 'light',
                options: { light: { label: 'Light' }, dark: { label: 'Dark', styles: { ta: variantStyles } } }
              }
            }
          }
        : {}),
      tree: {
        rootIds: ['r'],
        nodes: {
          r: { id: 'r', kind: 'element', tag: 'div', children: ['list', 'pa', 'pb', 'pc', 'more', 'extra'] },
          list: { id: 'list', kind: 'element', tag: 'div', children: ['ta', 'tb', 'tc'] },
          ta: link('ta', { state: 'plan', op: 'set', value: 'a' }, tabStyles),
          tb: link('tb', { state: 'plan', op: 'set', value: 'b' }, tabStyles),
          tc: link('tc', { state: 'plan', op: 'set', value: 'c' }, tabStyles),
          pa: { id: 'pa', kind: 'element', tag: 'div', children: [], when: { ref: { $state: 'plan' }, eq: 'a' } },
          pb: { id: 'pb', kind: 'element', tag: 'div', children: [], when: { ref: { $state: 'plan' }, eq: 'b' } },
          pc: { id: 'pc', kind: 'element', tag: 'div', children: [], when: { ref: { $state: 'plan' }, eq: 'c' } },
          more: link('more', { state: 'open', op: 'toggle' }),
          extra: { id: 'extra', kind: 'element', tag: 'div', children: [], when: { $state: 'open' } }
        }
      }
    }) as unknown as ComponentDefinition;
  const targetOf = (def: ComponentDefinition): InspectTarget => ({
    def,
    select: { definitionId: def.id },
    values: {},
    variants: {},
    notes: []
  });
  const SELECTED = { 'base:selected': { background: '#ff0000' } };

  it('adds one case for each other value of each UI state when the design styles the selected state', () => {
    const cases = planComponentInspection(targetOf(design(SELECTED)));
    expect(cases.map((c) => [c.label, c.states ?? null])).toEqual([
      ['defaults + filled', null],
      ['state plan=b', { plan: 'b' }],
      ['state plan=c', { plan: 'c' }],
      ['state open=on', { open: true }]
    ]);
    // Each starts the preview there, at both widths.
    const steps = inspectionSteps(
      targetOf(design(SELECTED)),
      cases.filter((c) => c.states)
    );
    expect(steps.map((s) => s.spec.states)).toEqual([
      { plan: 'b' },
      { plan: 'b' },
      { plan: 'c' },
      { plan: 'c' },
      { open: true },
      { open: true }
    ]);
  });

  it('measures a variant option’s own selected style in that option, and tells the cases from a variant’s own by their label', () => {
    const cases = planComponentInspection(targetOf(design(undefined, SELECTED)));
    expect(cases.filter((c) => c.states).map((c) => [c.label, c.variants, c.states])).toEqual([
      ['state plan=b', {}, { plan: 'b' }],
      ['state plan=b + tone=dark', { tone: 'dark' }, { plan: 'b' }],
      ['state plan=c', {}, { plan: 'c' }],
      ['state plan=c + tone=dark', { tone: 'dark' }, { plan: 'c' }],
      ['state open=on', {}, { open: true }],
      ['state open=on + tone=dark', { tone: 'dark' }, { open: true }]
    ]);
    expect(new Set(cases.map((c) => c.label)).size).toBe(cases.length);
  });

  it('leaves out an optional tab’s choice, which stops being a tab once the page starts on it', () => {
    const def = design(SELECTED);
    (def.tree!.nodes.tc as unknown as { when: unknown }).when = { $prop: 'showBackup' };
    expect(planComponentInspection(targetOf(def)).flatMap((c) => (c.states?.plan ? [c.states.plan] : []))).toEqual(['b']);
  });

  it('measures each other item of an item state, within a few', () => {
    const def = design(SELECTED);
    def.state = { step: { type: 'item', label: 'Step', list: 'steps', initial: 1 } };
    def.properties = {
      steps: {
        type: 'list',
        label: 'Steps',
        itemLabel: 'Step',
        fields: { title: { type: 'string', label: 'Title', default: 'x' } },
        default: [
          { id: 'a', title: 'A' },
          { id: 'b', title: 'B' },
          { id: 'c', title: 'C' }
        ]
      }
    } as ComponentDefinition['properties'];
    const target = targetOf(def);
    target.values = { steps: def.properties.steps.default };
    expect(planComponentInspection(target).flatMap((c) => (c.states ? [c.states.step] : []))).toEqual([0, 2]);
  });

  it('counts the other items without the one it starts on, and plans a bounded number of state cases', () => {
    const def = design(SELECTED);
    def.state = { step: { type: 'item', label: 'Step', list: 'steps', initial: 0 } };
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, title: `S${i}` }));
    def.properties = {
      steps: {
        type: 'list',
        label: 'Steps',
        itemLabel: 'Step',
        fields: { title: { type: 'string', label: 'Title', default: 'x' } },
        default: items
      }
    } as ComponentDefinition['properties'];
    const target = targetOf(def);
    target.values = { steps: items };
    expect(planComponentInspection(target).flatMap((c) => (c.states ? [c.states.step] : []))).toEqual([1, 2, 3, 4]);
    // Many choices, each in every variant that styles the state, stop at a fixed number.
    const many = design(undefined, SELECTED);
    many.state = {
      plan: {
        type: 'enum',
        label: 'Plan',
        options: Array.from({ length: 12 }, (_, i) => ({ value: `v${i}`, label: `V${i}` })),
        initial: 'v0'
      }
    };
    expect(planComponentInspection(targetOf(many)).filter((c) => c.states)).toHaveLength(16);
  });

  it('finds the style in a variant’s rules too, and adds nothing for a design that never styles the state', () => {
    expect(planComponentInspection(targetOf(design(undefined, SELECTED))).some((c) => c.states)).toBe(true);
    expect(planComponentInspection(targetOf(design({ 'base:hover': { background: '#ff0000' } }))).some((c) => c.states)).toBe(false);
    for (const c of planComponentInspection(targetOf(design()))) expect(c.states).toBeUndefined();
  });
});
