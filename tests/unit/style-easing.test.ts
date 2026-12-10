/**
 * The Easing style (#4524): a named easing or a curve of the author’s own as `cubic-bezier(x1, y1, x2, y2)`, its times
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
  easingError,
  easingRange,
  describeEasing,
  easingCss,
  easingCurve,
  easingFallbackCss,
  easingPreset,
  easingSamples,
  easingSpring,
  parseEasing,
  sampleSpring,
  springError,
  springResidual,
  SPRING_LIMITS,
  SPRING_SETTLE
} from '@shared/easing';
import { transitionCss, transitionError } from '@shared/transitions';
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
/** A spring's progress at time t, unclamped, from the closed form, for checking the module's own against. */
function easingSamplesRaw(zeta: number, omega: number, t: number): number {
  const a = zeta * omega;
  const k = zeta * zeta - 1;
  const w = omega * Math.sqrt(Math.abs(k));
  if (w * t < 1e-9) return 1 - Math.exp(-a * t) * (1 + a * t);
  return k < 0
    ? 1 - Math.exp(-a * t) * (Math.cos(w * t) + (a / w) * Math.sin(w * t))
    : 1 - Math.exp(-a * t) * (Math.cosh(w * t) + (a / w) * Math.sinh(w * t));
}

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

  it('takes a spring of the author’s own as spring(damping, frequency), stored rounded', () => {
    expect(parseEasing('spring(0.5, 12)')).toEqual({ kind: 'spring', spring: { zeta: 0.5, omega: 12 } });
    expect(canonicalEasing(' SPRING( .3 ,17.0001 ) ')).toBe('spring(0.3, 17)');
    expect(canonicalEasing('spring(0.56789, 20)')).toBe('spring(0.568, 20)');
    expect(validateStyleValue('transitionEasing', 'spring(1, 12)')).toBeNull();
    expect(describeEasing('spring(0.5,12)')).toBe('spring(0.5, 12)');
    // The named springs are still named, and read as the spring each one is.
    expect(easingSpring('spring-bouncy')).toEqual({ zeta: 0.3, omega: 17 });
    expect(easingSpring('spring(0.6, 15)')).toEqual({ zeta: 0.6, omega: 15 });
    expect(easingSpring('ease')).toBeNull();
    for (const bad of ['spring(0.5)', 'spring(0.5, 12, 1)', 'spring(0.5px, 12)', 'spring(, 12)', 'spring(1e0, 12)', 'spring 0.5 12'])
      expect(validateStyleValue('transitionEasing', bad), bad).not.toBeNull();
    expect(easingError('spring(0.5)')).toMatch(/two numbers/);
    expect(easingError('spring(0.5, 12.)')).toMatch(/two numbers/);
    // The same limit on length as any easing: 120 characters, counted once trimmed.
    const padded = (n: number) => `spring(0.5,${' '.repeat(n - 'spring(0.5,12)'.length)}12)`;
    expect(padded(120)).toHaveLength(120);
    expect(easingError(padded(120))).toBeNull();
    expect(easingError(padded(121))).toMatch(/too long/);
  });

  it('refuses a spring out of range, at both ends of each number', () => {
    const { zeta, omega } = SPRING_LIMITS;
    for (const bad of [
      `spring(${zeta.min - 0.01}, 20)`,
      `spring(${zeta.max + 0.01}, 40)`,
      `spring(0.5, ${omega.min - 0.01})`,
      `spring(0.5, ${omega.max + 1})`,
      'spring(-0.5, 12)'
    ])
      expect(easingError(bad), bad).toMatch(/damping must be from 0.1 to 2, and its frequency from 4 to 40/);
    // The ends themselves are taken where the spring settles there.
    expect(easingError(`spring(${zeta.max}, ${omega.max})`)).toBeNull();
    expect(easingError(`spring(0.5, ${omega.max})`)).toBeNull();
    // The lowest frequency is in range, so it is refused only for not settling.
    expect(easingError(`spring(0.5, ${omega.min})`)).toMatch(/still moving/);
    // Rounded first, so what passes is what is stored: 2.0004 rounds to 2.
    expect(canonicalEasing('spring(2.0004, 40)')).toBe('spring(2, 40)');
  });

  it('refuses a spring still moving as its run ends, which would snap to rest', () => {
    // Too little damping: still bouncing at the end.
    expect(easingError('spring(0.1, 10)')).toMatch(/still moving as its run ends/);
    // Within 1% of rest at the very end, but 1.6% out just before it: the last step would jump.
    expect(springResidual({ zeta: 0.205, omega: 20.37 }, 1)).toBeLessThan(SPRING_SETTLE);
    expect(easingError('spring(0.205, 20.37)')).toMatch(/still moving/);
    // Passing through rest as the run ends, mid-swing, with a 12% swing still to come.
    expect(springResidual({ zeta: 0.13, omega: 14.39 }, 1)).toBeGreaterThan(0.1);
    expect(easingError('spring(0.13, 14.39)')).toMatch(/still moving/);
    expect(springResidual({ zeta: 0.1, omega: 10 })).toBeGreaterThan(SPRING_SETTLE);
    // Heavily damped and slow: still creeping in at the end, short of rest.
    expect(easingError('spring(2, 10)')).toMatch(/still moving.*Raise its frequency, or lower its damping\./);
    expect(easingError('spring(1, 4)')).toMatch(/Raise its frequency, or lower its damping\./);
    expect(easingError('spring(0.1, 10)')).toMatch(/Raise its damping or its frequency/);
    // One that does not settle is drawn as it is, ending where it has got to, not pulled to 1.
    expect(sampleSpring({ zeta: 0.1, omega: 10 }).at(-1)).toBe(1.337);
    expect(springResidual({ zeta: 2, omega: 10 })).toBeGreaterThan(0.05);
    // Lightly damped and fast, but at rest by the end and never swinging far after it.
    expect(springError({ zeta: 0.15, omega: 40 })).toBeNull();
    // A spring that happens to pass through 1 as the run ends, mid-swing, is still refused: it swings on past it.
    // Both named springs settle.
    for (const name of ['spring-snappy', 'spring-bouncy']) expect(springError(easingSpring(name)!), name).toBeNull();
  });

  it('measures how far a spring swings from a time on exactly, at its first turning point after it', () => {
    // ζ 0.3, ω 17: swings at w = 17·√0.91 rad per run, its turning points nπ/w; the first after the end is n = 6.
    const w = 17 * Math.sqrt(1 - 0.09);
    const turn = (6 * Math.PI) / w;
    expect(turn).toBeGreaterThan(1);
    expect((5 * Math.PI) / w).toBeLessThan(1);
    const atEnd = Math.abs(1 - easingSamplesRaw(0.3, 17, 1));
    expect(springResidual({ zeta: 0.3, omega: 17 }, 1)).toBeCloseTo(Math.max(atEnd, Math.exp(-0.3 * 17 * turn)), 12);
    // Passing through rest at the end, its first turn after it is what counts: n = 5 for ζ 0.13, ω 14.39.
    const w2 = 14.39 * Math.sqrt(1 - 0.13 ** 2);
    expect(Math.ceil(w2 / Math.PI)).toBe(5);
    expect(springResidual({ zeta: 0.13, omega: 14.39 }, 1)).toBeCloseTo(Math.exp((-0.13 * 14.39 * 5 * Math.PI) / w2), 12);
    // Over critical damping it creeps in, so the time checked from is furthest out, and far past the run it stays finite.
    expect(springResidual({ zeta: 2, omega: 10 })).toBeCloseTo(1 - easingSamplesRaw(2, 10, 0.95), 12);
    expect(Number.isFinite(springResidual({ zeta: 2, omega: 40 }, 11))).toBe(true);
    // And never less than any later point sampled densely, from the end or from the 95% it is checked from.
    for (const from of [0.95, 1])
      for (const [zeta, omega] of [
        [0.3, 17],
        [0.15, 40],
        [0.5, 12],
        [0.9, 8],
        [0.13, 14.39]
      ]) {
        let far = 0;
        for (let t = from; t <= 4; t += 0.0005) far = Math.max(far, Math.abs(1 - easingSamplesRaw(zeta, omega, t)));
        expect(springResidual({ zeta, omega }, from), `${zeta}, ${omega} from ${from}`).toBeGreaterThanOrEqual(far - 1e-12);
        expect(springResidual({ zeta, omega }, from)).toBeLessThanOrEqual(far + 1e-3);
      }
  });

  it('moves smoothly through critical damping, with no division by zero beside it', () => {
    const near = ['spring(0.999, 12)', 'spring(1, 12)', 'spring(1.001, 12)'].map((v) => easingSamples(v)!);
    for (const samples of near) {
      expect(samples.every(Number.isFinite)).toBe(true);
      // At or near critical damping a spring never passes rest.
      expect(Math.max(...samples)).toBeLessThanOrEqual(1);
    }
    for (let i = 0; i < near[0].length; i++) {
      expect(Math.abs(near[0][i] - near[1][i])).toBeLessThanOrEqual(0.002);
      expect(Math.abs(near[2][i] - near[1][i])).toBeLessThanOrEqual(0.002);
    }
    // Each matches the closed form, rounded, on both sides of the near-critical cutoff, up to where the end is faded.
    for (const [zeta, samples] of [
      [0.999, near[0]],
      [1, near[1]],
      [1.001, near[2]]
    ] as const)
      for (let i = 1; i < 38; i++) expect(samples[i], `${zeta} at ${i}`).toBe(Math.round(easingSamplesRaw(zeta, 12, i / 40) * 1000) / 1000);
    // The values themselves either side of exactly 1, far closer than the samples are rounded.
    for (const zeta of [1 - 1e-9, 1 + 1e-9, 1 - 1e-13])
      for (const t of [0.1, 0.5, 1]) expect(easingSamplesRaw(zeta, 12, t)).toBeCloseTo(easingSamplesRaw(1, 12, t), 6);
    expect(easingCurve('spring(1, 12)')![1]).toBe(1);
  });

  it('samples a spring of the author’s own deterministically and writes it as linear() after a fallback that overshoots as far', () => {
    const value = 'spring(0.4, 14)';
    const samples = easingSamples(value)!;
    expect(samples).toHaveLength(41);
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(1);
    expect(easingSamples('spring(0.40, 14.000)')).toEqual(samples);
    expect(samples.slice(0, 6)).toEqual([0, 0.055, 0.197, 0.389, 0.599, 0.8]);
    // Faded to rest over the last stretch: still short of 1 just before the end, and arriving without a jump.
    expect(samples.slice(-3)).toEqual([0.996, 0.998, 1]);
    expect(easingCss(value)).toBe(`linear(${samples.join(', ')})`);
    const fallback = easingFallbackCss(value)!;
    expect(fallback).toMatch(/^cubic-bezier\(([\d.]+), [\d.]+, \1, 1\)$/);
    expect(easingFallbackCss(value)).toBe(fallback);
    // Its curve peaks where the spring's samples do.
    const [, y1] = easingCurve(value)!;
    const s = y1 / (3 * y1 - 2);
    const peak = 3 * s * (1 - s) ** 2 * y1 + 3 * s * s * (1 - s) + s ** 3;
    expect(peak).toBeCloseTo(Math.max(...samples), 2);
    // It reaches halfway when the spring first does.
    const [x] = easingCurve(value)!;
    const u = (() => {
      let lo = 0;
      let hi = s;
      for (let i = 0; i < 60; i++) {
        const m = (lo + hi) / 2;
        if (3 * m * (1 - m) ** 2 * y1 + 3 * m * m * (1 - m) + m ** 3 < 0.5) lo = m;
        else hi = m;
      }
      return lo;
    })();
    const halfTime = 3 * u * (1 - u) * x + u ** 3;
    expect(Math.abs(easingSamplesRaw(0.4, 14, halfTime) - 0.5)).toBeLessThan(0.01);
    // A spring that never overshoots stands in as a curve that never does, and a faster one as a faster curve.
    expect(easingCurve('spring(1.5, 30)')![1]).toBe(1);
    expect(easingCurve('spring(1, 40)')![0]).toBeLessThan(easingCurve('spring(1, 8)')![0] / 3);
    // A fast spring is sampled more finely, so a swing is never cut short between two samples.
    expect(easingSamples('spring(0.13, 40)')).toHaveLength(101);
    expect(easingSamples('spring(0.5, 20)')).toHaveLength(51);
    // The fallback written is the curve fitted: read back from its CSS, it reaches halfway when the spring does.
    const written = /^cubic-bezier\(([^)]*)\)$/.exec(fallback)![1].split(', ').map(Number);
    expect(written).toEqual(easingCurve(value));
    expect(written[0]).toBeGreaterThan(0);
    expect(written[1]).toBeGreaterThan(1);
    expect(easingSamples('spring(0.75, 14)')).toHaveLength(41);
    // The named springs keep their own stand-ins, and the bouncy one its settled tail.
    expect(easingSamples('spring-bouncy')!.slice(-3)).toEqual([1.007, 1.004, 1]);
    expect(easingFallbackCss('spring-snappy')).toBe('cubic-bezier(0.3, 1.2, 0.5, 1)');
    expect(styleToCss('transitionEasing', value)).toEqual([
      `transition-timing-function: ${fallback}`,
      `transition-timing-function: ${easingCss(value)}`
    ]);
    expect(parseCustomCss(`transition-timing-function: ${easingCss(value)}`).error).toBeFalsy();
    // One the stylesheet cannot write writes nothing.
    expect(styleToCss('transitionEasing', 'spring(0.1, 10)')).toEqual([]);
  });

  it('writes a spring of the author’s own in a transition list, after a fallback list', () => {
    const value = {
      transitions: [
        { property: 'opacity', duration: '200ms', easing: 'spring(0.4, 14)' },
        { property: 'transform', duration: '300ms', easing: 'ease-out' }
      ]
    };
    expect(transitionError(value)).toBeNull();
    expect(transitionCss(value)).toEqual([
      'transition-property: opacity, transform',
      'transition-duration: 200ms, 300ms',
      `transition-timing-function: ${easingFallbackCss('spring(0.4, 14)')}, ease-out`,
      `transition-timing-function: ${easingCss('spring(0.4, 14)')}, ease-out`,
      'transition-delay: 0s, 0s'
    ]);
    // Stored as the canonical spring, whatever was typed.
    expect(transitionCss({ transitions: [{ property: 'opacity', duration: '200ms', easing: ' SPRING(.40, 14.0001) ' }] })).toContain(
      `transition-timing-function: ${easingCss('spring(0.4, 14)')}`
    );
    expect(transitionError({ transitions: [{ property: 'opacity', duration: '200ms', easing: 'spring(0.1, 10)' }] })).toMatch(
      /"easing": spring\(0\.1, 10\) is still moving/
    );
    expect(transitionError({ transitions: [{ property: 'opacity', duration: '200ms', easing: 'bounce' }] })).toMatch(
      /spring\(damping, frequency\)/
    );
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

  it('stores a spring rounded and exports it as linear() after its fallback', () => {
    let s = set(withBoxes(), 'common', 'transition');
    s = set(s, ' Spring(0.40, 14.0004) ');
    expect(styles(s)?.base?.transitionEasing).toBe('spring(0.4, 14)');
    const css = generateSiteCss(s);
    // The fallback first, so a browser with linear() keeps the spring that follows it.
    const fallbackAt = css.indexOf(`transition-timing-function: ${easingFallbackCss('spring(0.4, 14)')}`);
    expect(fallbackAt).toBeGreaterThan(-1);
    expect(css.indexOf(`transition-timing-function: ${easingCss('spring(0.4, 14)')}`)).toBeGreaterThan(fallbackAt);
  });

  it('refuses what is not an easing', () => {
    expect(() => set(withBoxes(), 'spring(0.1, 10)')).toThrow(/still moving/);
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
