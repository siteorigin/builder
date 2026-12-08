/**
 * Layered transitions (#4601): `transition` takes a list of per-property layers, each timed itself, written as four
 * matching longhand lists, with hidden layers kept unwritten and times kept in the unit they were typed in. A preset
 * still writes what it wrote, timed by Duration and Easing; reduced motion turns either off.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, ProjectState, StyleValue, TransitionValue } from '@shared/types';
import {
  styleDeclOrder,
  styleFallbackCss,
  styleReducedMotionCss,
  styleToCss,
  validateStyleValue,
  canonicalStyleValue
} from '@shared/styles';
import {
  canonicalTransition,
  describeTransition,
  easingPoints,
  presetTransitionLayers,
  readTransitionTime,
  timeInUnitOf,
  transitionCss,
  transitionError,
  TRANSITION_PROPERTIES
} from '@shared/transitions';
import { easingCss } from '@shared/easing';
import { hoverPresetRules } from '@shared/hover-presets';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateSiteCss } from '@generator/index';
import { SELECTION_ARGS } from '../../src/agent/selection';
import { DEFINITION_ARGS } from '../../src/agent/definition';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { refinementShown } from '../../src/renderer/src/lib/style-source';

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
function set(s: ProjectState, property: string, value: unknown, scope = 'base'): ProjectState {
  const v = validateOperation({ type: 'node.setStyle', owner: owner(s), nodeId: 'n_box', scope, property, value });
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}
const styles = (s: ProjectState) => home(s).nodes.n_box.styles;

const list: TransitionValue = {
  transitions: [
    { property: 'opacity', duration: '200ms' },
    { property: 'box-shadow', duration: '1.2s', delay: '100ms', easing: 'smooth' },
    { property: 'filter', duration: '300ms', easing: 'cubic-bezier(0.1, 0.7, 1, 0.1)', hidden: true },
    { property: 'clip-path', duration: '0.5s', delay: '-0.25s', easing: 'linear' }
  ]
};

describe('transition lists', () => {
  it('write matching longhand lists in order, each layer timed itself, leaving hidden layers out', () => {
    expect(styleToCss('transition', list)).toEqual([
      'transition-property: opacity, box-shadow, clip-path',
      'transition-duration: 200ms, 1.2s, 0.5s',
      'transition-timing-function: ease, cubic-bezier(0.2, 0, 0, 1), linear',
      'transition-delay: 0s, 100ms, -0.25s'
    ]);
  });

  it('write a group as each of its properties with the layer’s timing, and none when nothing shows', () => {
    expect(transitionCss({ transitions: [{ property: 'movement', duration: '300ms', easing: 'ease-out' }] })).toEqual([
      'transition-property: translate, scale, rotate, transform',
      'transition-duration: 300ms, 300ms, 300ms, 300ms',
      'transition-timing-function: ease-out, ease-out, ease-out, ease-out',
      'transition-delay: 0s, 0s, 0s, 0s'
    ]);
    expect(styleToCss('transition', { transitions: [{ property: 'all', duration: '1s', hidden: true }] })).toEqual([
      'transition-property: none'
    ]);
    expect(styleToCss('transition', { transitions: [] })).toEqual(['transition-property: none']);
  });

  it('leave a preset writing what it always has, timed by Duration and its default', () => {
    expect(styleToCss('transition', 'shadow')).toEqual(['transition-property: box-shadow']);
    expect(styleToCss('transition', 'none')).toEqual(['transition-property: none']);
    expect(styleFallbackCss('transition', 'colors')).toEqual(['transition-duration: 200ms']);
    // A list times every layer itself: no default duration beneath it.
    expect(styleFallbackCss('transition', list)).toEqual([]);
  });

  it('keep times in the unit they were typed in, through the operation and the stylesheet', () => {
    const value = {
      transitions: [
        { property: 'gap', duration: '1.2s' },
        { property: 'opacity', duration: '1200ms', delay: '0s' }
      ]
    };
    const s = set(withBoxes(), 'transition', value);
    // A zero delay and the default easing say nothing, so they are not stored.
    expect(styles(s)?.base?.transition).toEqual({
      transitions: [
        { property: 'gap', duration: '1.2s' },
        { property: 'opacity', duration: '1200ms' }
      ]
    });
    expect(generateSiteCss(s)).toContain('transition-duration: 1.2s, 1200ms');
  });

  it('read typed times as written, a bare number as milliseconds, and move a slider’s time in the layer’s own unit', () => {
    expect(readTransitionTime('1.2s', false)).toBe('1.2s');
    expect(readTransitionTime(' 1200 MS ', false)).toBe('1200ms');
    expect(readTransitionTime('250', false)).toBe('250ms');
    expect(readTransitionTime('-100ms', false)).toBeNull();
    expect(readTransitionTime('-100ms', true)).toBe('-100ms');
    expect(readTransitionTime('61s', false)).toBeNull();
    expect(readTransitionTime('fast', false)).toBeNull();
    expect(timeInUnitOf(1500, '1.2s')).toBe('1.5s');
    expect(timeInUnitOf(1500, '200ms')).toBe('1500ms');
  });

  it('come after Duration and Easing in a rule, so a list wins their longhands there', () => {
    expect(styleDeclOrder('transition')).toBeGreaterThan(styleDeclOrder('transitionDuration'));
    expect(styleDeclOrder('transition')).toBeLessThan(styleDeclOrder('customCss'));
    let s = set(withBoxes(), 'transitionDuration', 600);
    s = set(s, 'transition', { transitions: [{ property: 'opacity', duration: '150ms' }] });
    const css = generateSiteCss(s);
    const duration = css.indexOf('transition-duration: 600ms');
    expect(duration).toBeGreaterThan(-1);
    expect(css.indexOf('transition-duration: 150ms', duration)).toBeGreaterThan(duration);
  });

  it('finish at once for visitors who ask for reduced motion, unless nothing animates', () => {
    expect(styleReducedMotionCss('transition', list)).toEqual([
      'transition-duration: 0.01ms !important',
      'transition-delay: 0s !important'
    ]);
    expect(styleReducedMotionCss('transition', { transitions: [] })).toEqual([]);
    expect(styleReducedMotionCss('transition', { transitions: [{ property: 'opacity', duration: '1s', hidden: true }] })).toEqual([]);
    expect(styleReducedMotionCss('transition', 'none')).toEqual([]);
    const css = generateSiteCss(set(withBoxes(), 'transition', list));
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('transition-duration: 0.01ms !important');
    expect(reduced).toContain('transition-delay: 0s !important');
  });

  it('write a spring layer as a cubic-bezier() list, then the linear() list, and still finish at once when reduced', () => {
    const springs = transitionCss({
      transitions: [
        { property: 'opacity', duration: '300ms', easing: 'spring-bouncy' },
        { property: 'movement', duration: '300ms', easing: 'ease' }
      ]
    });
    const timing = springs.filter((d) => d.startsWith('transition-timing-function'));
    expect(timing).toHaveLength(2);
    expect(timing[0]).toMatch(/^transition-timing-function: cubic-bezier\(0\.3, 1\.8, 0\.5, 1\)(, ease){4}$/);
    expect(timing[1]).toMatch(/^transition-timing-function: linear\(0, [^)]*\)(, ease){4}$/);
    expect(
      transitionCss({ transitions: [{ property: 'opacity', duration: '1s', easing: 'ease' }] }).filter((d) => d.includes('timing'))
    ).toHaveLength(1);
    const css = generateSiteCss(
      set(withBoxes(), 'transition', { transitions: [{ property: 'opacity', duration: '300ms', easing: 'spring-snappy' }] })
    );
    expect(css).toContain('linear(0,');
    expect(css).toContain('transition-timing-function: cubic-bezier(0.3, 1.2, 0.5, 1)');
    expect(css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))).toContain('transition-duration: 0.01ms !important');
  });

  it('show a preset as the one layer it is, timed as Duration and Easing time it', () => {
    expect(presetTransitionLayers('colors', 600, 'linear')).toEqual([{ property: 'colors', duration: '600ms', easing: 'linear' }]);
    expect(presetTransitionLayers('transform')).toEqual([{ property: 'movement', duration: '200ms' }]);
    expect(presetTransitionLayers('shadow', undefined, 'ease')).toEqual([{ property: 'box-shadow', duration: '200ms' }]);
    expect(presetTransitionLayers('none', 600)).toEqual([]);
    // Every layer a preset becomes writes the properties the preset did.
    for (const preset of ['colors', 'shadow', 'transform', 'opacity', 'filter', 'common'])
      expect(transitionCss({ transitions: presetTransitionLayers(preset) })[0], preset).toBe(styleToCss('transition', preset)[0]);
  });

  it('describe a list in words for the panel', () => {
    expect(describeTransition(list)).toBe('Opacity 200ms, Shadow 1.2s after 100ms, Filter 300ms (hidden), Clip shape 0.5s after -0.25s');
    expect(describeTransition({ transitions: [] })).toBe('No transition');
  });

  it('offer Duration and Easing only where a preset reads them', () => {
    const offered = () => true;
    expect(refinementShown('transitionDuration', (p) => (p === 'transition' ? ['colors'] : []), offered)).toBe(true);
    expect(refinementShown('transitionDuration', (p) => (p === 'transition' ? [list] : []), offered)).toBe(false);
    expect(
      refinementShown('transitionEasing', (p) => (p === 'transition' ? [list] : p === 'transitionEasing' ? ['linear'] : []), offered)
    ).toBe(true);
  });

  it('draw every easing a layer can name', () => {
    expect(easingPoints('smooth')).toEqual([0.2, 0, 0, 1]);
    expect(easingPoints('cubic-bezier(.3, -0.5, .7, 1.5)')).toEqual([0.3, -0.5, 0.7, 1.5]);
    expect(easingPoints('cubic-bezier(1.2, 0, 0, 1)')).toBeNull();
    expect(canonicalStyleValue({ transitions: [{ property: 'opacity', duration: '1s', easing: 'cubic-bezier(.3,0,.7,1)' }] })).toEqual({
      transitions: [{ property: 'opacity', duration: '1s', easing: 'cubic-bezier(0.3, 0, 0.7, 1)' }]
    });
  });

  it('write a curve back in a spelling the grammar reads again, never in exponent notation', () => {
    const tiny = canonicalTransition({
      transitions: [{ property: 'opacity', duration: '1s', easing: 'cubic-bezier(0.0000001, 0, 0, 1)' }]
    });
    expect(tiny.transitions[0].easing).toBe('cubic-bezier(0, 0, 0, 1)');
    expect(transitionError(tiny)).toBeNull();
    // Rounded as the Easing style rounds a curve (#4524): three decimals.
    expect(easingCss('cubic-bezier(0.1234567, -0.00000002, 1, 4.9999999)')).toBe('cubic-bezier(0.123, 0, 1, 5)');
  });

  it('are values the assistant tools accept', () => {
    const args = { scope: 'base', styles: [{ property: 'transition', value: list }] };
    expect(SELECTION_ARGS.style_selected_element.safeParse(args).success).toBe(true);
    expect(DEFINITION_ARGS.style_definition_element.safeParse(args).success).toBe(true);
  });

  it('paste to another element', () => {
    const s = set(withBoxes(), 'transition', list);
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    const next = applyOperations(s, plan.operations).state;
    expect(home(next).nodes.n_other.styles?.base).toEqual(styles(s)?.base);
  });

  it('come from hover presets, so their timing never mixes with a list or a Duration elsewhere', () => {
    for (const preset of ['lift-card', 'zoom-image', 'underline-link'] as const) {
      const rules = hoverPresetRules(preset);
      expect(
        rules.some((r) => r.property === 'transitionDuration' || r.property === 'transitionEasing'),
        preset
      ).toBe(false);
      const transition = rules.find((r) => r.property === 'transition')!;
      expect(validateStyleValue('transition', transition.value), preset).toBeNull();
      expect(
        styleToCss('transition', transition.value).find((d) => d.startsWith('transition-delay')),
        preset
      ).toMatch(/^transition-delay: 0s(, 0s)*$/);
    }
  });

  it('offer every property the picker lists exactly once', () => {
    const values = TRANSITION_PROPERTIES.map((p) => p.value);
    expect(new Set(values).size).toBe(values.length);
    for (const p of ['all', 'filter', 'clip-path', 'gap', 'backdrop-filter']) expect(values, p).toContain(p);
  });

  it.each<[string, unknown]>([
    ['unknown property', { transitions: [{ property: 'display', duration: '1s' }] }],
    ['a time with no unit', { transitions: [{ property: 'opacity', duration: '200' }] }],
    ['a negative duration', { transitions: [{ property: 'opacity', duration: '-1s' }] }],
    ['a duration past a minute', { transitions: [{ property: 'opacity', duration: '61s' }] }],
    ['a delay past a minute', { transitions: [{ property: 'opacity', duration: '1s', delay: '-61s' }] }],
    ['a curve past its x range', { transitions: [{ property: 'opacity', duration: '1s', easing: 'cubic-bezier(1.5, 0, 0, 1)' }] }],
    ['a steps() easing', { transitions: [{ property: 'opacity', duration: '1s', easing: 'steps(4)' }] }],
    ['another key', { transitions: [{ property: 'opacity', duration: '1s', behavior: 'allow-discrete' }] }],
    // A hidden layer is checked too: it can be shown again.
    ['a hidden layer out of the grammar', { transitions: [{ property: 'opacity', duration: 'slow', hidden: true }] }],
    ['too many layers', { transitions: Array.from({ length: 13 }, () => ({ property: 'opacity', duration: '1s' })) }],
    ['a preset that is not one', 'bounce'],
    ['a token link', { token: 'motion.fast' }]
  ])('refuse %s and write nothing for it', (_, value) => {
    expect(validateStyleValue('transition', value as StyleValue)).toBeTruthy();
    if (typeof value === 'object') expect(styleToCss('transition', value as StyleValue)).toEqual([]);
    expect(() => set(withBoxes(), 'transition', value)).toThrow();
    if (typeof value !== 'object' || 'token' in (value as object)) return;
    const s = withBoxes();
    home(s).nodes.n_box.styles = { base: { transition: value as StyleValue } };
    expect(validateState(s).some((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box')).toBe(true);
  });
});
