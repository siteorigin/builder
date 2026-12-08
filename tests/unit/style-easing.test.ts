/**
 * The Easing style (#4524): a named easing or a curve of the author's own as `cubic-bezier(x1, y1, x2, y2)`, its times
 * kept inside 0 to 1, stored rounded, and written as standard `transition-timing-function`.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, ProjectState, StyleValue } from '@shared/types';
import { STYLE_PROP_MAP, cssNames, parseCustomCss, styleToCss, validateStyleValue } from '@shared/styles';
import {
  EASING_KEYWORDS,
  EASING_PRESETS,
  bezierCss,
  canonicalEasing,
  easingRange,
  describeEasing,
  easingCss,
  easingCurve,
  easingFallbackCss,
  easingPreset,
  easingSamples,
  parseEasing
} from '@shared/easing';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateSiteCss } from '@generator/index';
import { SELECTION_ARGS } from '../../src/agent/selection';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';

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
function set(s: ProjectState, value: unknown, property = 'transitionEasing'): ProjectState {
  const op = { type: 'node.setStyle', owner: owner(s), nodeId: 'n_box', scope: 'base', property, value };
  const v = validateOperation(op);
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}
const styles = (s: ProjectState) => home(s).nodes.n_box.styles;

describe('easing grammar', () => {
  it('takes every named easing, and a curve of four numbers', () => {
    for (const name of Object.keys(EASING_KEYWORDS)) expect(validateStyleValue('transitionEasing', name), name).toBeNull();
    for (const ok of [
      'cubic-bezier(0, 0, 1, 1)',
      'CUBIC-BEZIER(.25,.1,.25,1)',
      'cubic-bezier(0,\n  0, 0.58, 1)',
      'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
      ' cubic-bezier (1, 0, 0, 1) '
    ])
      expect(validateStyleValue('transitionEasing', ok), ok).toBeNull();
  });

  it('refuses anything else, and a stored curve whose times fall outside 0 to 1', () => {
    for (const bad of [
      'steps(4)',
      'bounce',
      'cubic-bezier(0, 0, 1)',
      'cubic-bezier(0, 0, 1, 1, 1)',
      'cubic-bezier(0px, 0, 1, 1)',
      'cubic-bezier(1e0, 0, 1, 1)',
      'cubic-bezier(var(--x), 0, 1, 1)',
      'cubic-bezier(0, 0, 1, 1) linear',
      'cubic-bezier(0, 6, 1, 1)'
    ])
      expect(validateStyleValue('transitionEasing', bad), bad).not.toBeNull();
    expect(validateStyleValue('transitionEasing', 'cubic-bezier(1.2, 0, 0.5, 1)')).toMatch(/times, from 0 to 1/);
    expect(validateStyleValue('transitionEasing', { token: 'space.lg' })).not.toBeNull();
    expect(validateStyleValue('transitionEasing', 3 as StyleValue)).not.toBeNull();
  });

  it('stores a curve rounded, its times brought inside 0 to 1 and its progress kept past either end', () => {
    // The strongest case: both times out of range, both progress values past 0 and 1, and the points out of order.
    expect(canonicalEasing('cubic-bezier(1.2, -0.5, -0.2, 1.5)')).toBe('cubic-bezier(1, -0.5, 0, 1.5)');
    expect(canonicalEasing('cubic-bezier(.333333, -0, 0.5000, 1)')).toBe('cubic-bezier(0.333, 0, 0.5, 1)');
    expect(canonicalEasing(' Ease-Out ')).toBe('ease-out');
    expect(canonicalEasing('nope')).toBeNull();
    expect(parseEasing('cubic-bezier(1.2, 0, 0, 1)')).toMatch(/times/);
    expect(parseEasing('cubic-bezier(1.2, 0, 0, 1)', true)).toEqual({ kind: 'curve', points: [1, 0, 0, 1] });
  });

  it('writes CSS’s own keywords as they are, and the Builder’s names and every curve as cubic-bezier()', () => {
    expect(easingCss('ease-in-out')).toBe('ease-in-out');
    expect(easingCss('smooth')).toBe('cubic-bezier(0.2, 0, 0, 1)');
    expect(easingCss('overshoot')).toBe('cubic-bezier(0.34, 1.56, 0.64, 1)');
    expect(easingCss('cubic-bezier(.16,1,.3,1)')).toBe('cubic-bezier(0.16, 1, 0.3, 1)');
    expect(styleToCss('transitionEasing', 'cubic-bezier(0.16, 1, 0.3, 1)')).toEqual([
      'transition-timing-function: cubic-bezier(0.16, 1, 0.3, 1)'
    ]);
    expect(styleToCss('transitionEasing', 'linear')).toEqual(['transition-timing-function: linear']);
    // A hand-edited curve CSS would drop writes nothing.
    expect(styleToCss('transitionEasing', 'cubic-bezier(1.2, 0, 0, 1)')).toEqual([]);
  });

  it('draws every preset, stores each as written, and names a curve that is none by its CSS', () => {
    for (const p of EASING_PRESETS) {
      expect(canonicalEasing(p.value), p.label).toBe(p.value);
      expect(easingCurve(p.value), p.label).not.toBeNull();
      expect(easingPreset(p.value)?.label).toBe(p.label);
    }
    expect(new Set(EASING_PRESETS.map((p) => p.value)).size).toBe(EASING_PRESETS.length);
    expect(describeEasing('cubic-bezier(.16, 1, .3, 1)')).toBe('Expo out');
    expect(describeEasing('ease')).toBe('Ease');
    expect(describeEasing('cubic-bezier(0.1, 0.2, 0.3, 0.4)')).toBe('cubic-bezier(0.1, 0.2, 0.3, 0.4)');
    expect(easingCurve('ease')).toEqual([0.25, 0.1, 0.25, 1]);
    expect(bezierCss([0.5, 2, -1, -0.25])).toBe('cubic-bezier(0.5, 2, 0, -0.25)');
  });

  it('writes each spring as bounded linear() samples after a cubic-bezier() fallback, deterministically', () => {
    for (const name of ['spring-snappy', 'spring-bouncy']) {
      const samples = easingSamples(name)!;
      expect(samples).toHaveLength(41);
      expect(samples[0]).toBe(0);
      expect(samples.at(-1)).toBe(1);
      // Settled by the end, not snapped to 1 from a bounce.
      expect(Math.abs(samples.at(-2)! - 1)).toBeLessThan(0.02);
      expect(easingSamples(name)).toEqual(samples);
      expect(easingCss(name)).toBe(`linear(${samples.join(', ')})`);
      expect(easingFallbackCss(name)).toMatch(/^cubic-bezier\(/);
      expect(canonicalEasing(` ${name.toUpperCase()} `)).toBe(name);
      expect(styleToCss('transitionEasing', name)).toEqual([
        `transition-timing-function: ${easingFallbackCss(name)}`,
        `transition-timing-function: ${easingCss(name)}`
      ]);
    }
    expect(Math.max(...easingSamples('spring-bouncy')!)).toBeGreaterThan(Math.max(...easingSamples('spring-snappy')!));
    expect(Math.max(...easingSamples('spring-snappy')!)).toBeGreaterThan(1);
    // Written twice but named once, and the generated linear() is a value Custom CSS takes (a detached shorthand replays it).
    expect(cssNames('transitionEasing', 'spring-bouncy')).toEqual(['transition-timing-function']);
    expect(parseCustomCss(`transition-timing-function: ${easingCss('spring-bouncy')}`).error).toBeFalsy();
    expect(easingSamples('ease')).toBeNull();
    expect(easingFallbackCss('smooth')).toBeNull();
    expect(styleToCss('transitionEasing', 'smooth')).toHaveLength(1);
  });

  it('draws a curve in a range that takes in points past 0 and 1', () => {
    expect(easingRange([0.25, 0.1, 0.25, 1], 0)).toEqual({ low: 0, high: 1 });
    expect(easingRange([0.68, -0.6, 0.32, 1.6], 0)).toEqual({ low: -0.6, high: 1.6 });
  });
});

describe('the easing style', () => {
  it('is a Motion control the panel edits with its own curve editor', () => {
    expect(STYLE_PROP_MAP.transitionEasing).toMatchObject({ group: 'motion', kind: 'easing' });
  });

  it('is stored rounded, its times clamped as it is set, and exported as plain transition-timing-function', () => {
    let s = set(withBoxes(), 'common', 'transition');
    s = set(s, 'cubic-bezier(1.2, -0.5, -0.2, 1.5)');
    expect(styles(s)?.base?.transitionEasing).toBe('cubic-bezier(1, -0.5, 0, 1.5)');
    expect(generateSiteCss(s)).toContain('transition-timing-function: cubic-bezier(1, -0.5, 0, 1.5)');
    s = set(s, 'ease-in');
    expect(styles(s)?.base?.transitionEasing).toBe('ease-in');
    expect(generateSiteCss(s)).toContain('transition-timing-function: ease-in');
    s = set(s, null);
    expect(styles(s)?.base?.transitionEasing).toBeUndefined();
    expect(generateSiteCss(s)).not.toContain('transition-timing-function: ease-in');
  });

  it('refuses what is not an easing', () => {
    expect(() => set(withBoxes(), 'steps(4)')).toThrow(/not an easing/);
    expect(() => set(withBoxes(), 'cubic-bezier(0, 9, 1, 1)')).toThrow(/between -5 and 5/);
  });

  it('reports a hand-edited easing the stylesheet writes nothing for', () => {
    const s = withBoxes();
    const invalid = () => validateState(s).filter((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box');
    (home(s).nodes.n_box as ElementNode).styles = { base: { transitionEasing: 'cubic-bezier(1.2, 0, 0, 1)' } };
    expect(invalid()).toHaveLength(1);
    (home(s).nodes.n_box as ElementNode).styles = { base: { transitionEasing: 'cubic-bezier(0.2, 0, 0, 1)' } };
    expect(invalid()).toHaveLength(0);
  });

  it('is pasted onto another box as the stored curve', () => {
    const s = set(withBoxes(), 'cubic-bezier(0.16, 1, 0.3, 1)');
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    copy.sets[0].styles.base!.transitionEasing = 'cubic-bezier(.16,1,.3,1)';
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    expect(plan.operations).toEqual([
      expect.objectContaining({ type: 'node.setStyle', nodeId: 'n_other', property: 'transitionEasing', value: 'cubic-bezier(.16,1,.3,1)' })
    ]);
    const pasted = applyOperations(s, plan.operations).state;
    expect(home(pasted).nodes.n_other.styles?.base?.transitionEasing).toBe('cubic-bezier(0.16, 1, 0.3, 1)');
  });

  it('is pasted with its times clamped, as the edit stores it, when the copied document holds one past 1', () => {
    const s = set(withBoxes(), 'ease');
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    copy.sets[0].styles.base!.transitionEasing = 'cubic-bezier(-0.2, 0, 0.58, 1)';
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    const pasted = applyOperations(s, plan.operations).state;
    expect(home(pasted).nodes.n_other.styles?.base?.transitionEasing).toBe('cubic-bezier(0, 0, 0.58, 1)');
  });

  it('is a value the assistant can set', () => {
    const args = { scope: 'base', styles: [{ property: 'transitionEasing', value: 'cubic-bezier(0.16, 1, 0.3, 1)' }] };
    expect(SELECTION_ARGS.style_selected_element.safeParse(args).success).toBe(true);
  });
});
