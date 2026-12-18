/**
 * 3D transforms, skew, perspective and origins as style properties (#4600): a transform is a stack of layers that keeps
 * hidden ones, written after its self perspective; hover, focus and group states may replace it; origins are two
 * percentages; and a value outside the grammar is refused by the operations and writes nothing from a hand-edited
 * document.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, ProjectState, StyleValue, TransformValue } from '@shared/types';
import { STYLE_PROPS, isStateStyleProp, partStyleControls, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import { isFilterValue } from '@shared/filters';
import {
  describeOrigin,
  describeTransform,
  isExpression,
  isTransformValue,
  transformCss,
  transformError,
  transformLayerSummary,
  transformTexts
} from '@shared/transforms';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { literalTokenUses } from '@engine/tokens';
import { generateSiteCss } from '@generator/index';
import { appearCss } from '@generator/appear';
import { motionCss } from '@generator/motion';
import { SELECTION_ARGS } from '../../src/agent/selection';
import { DEFINITION_ARGS } from '../../src/agent/definition';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { refinementShown } from '../../src/renderer/src/lib/style-source';
import {
  SKEW_SLIDER,
  SLIDER,
  originToSave,
  readAxis,
  readPercent,
  sliderReading,
  sliderText
} from '../../src/renderer/src/lib/transform-fields';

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
  const op = { type: 'node.setStyle', owner: owner(s), nodeId: 'n_box', scope: 'base', ...(state ? { state } : {}), property, value };
  const v = validateOperation(op);
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}
const styles = (s: ProjectState) => home(s).nodes.n_box.styles;

const every: TransformValue = {
  perspective: '800px',
  transforms: [
    { kind: 'move', x: '12px', y: '-10%', z: '0px' },
    { kind: 'move', x: '0', y: '0', z: '2rem' },
    { kind: 'scale', x: '1.1', y: '0.9', z: '1' },
    { kind: 'scale', x: '1', y: '1', z: '2' },
    { kind: 'rotate', x: '0deg', y: '30deg', z: '0deg' },
    { kind: 'rotate', x: '10deg', y: '0', z: '-0.25turn' },
    { kind: 'rotate', x: '0deg', y: '0deg', z: '0deg' },
    { kind: 'skew', x: '10deg', y: '-5deg' }
  ]
};

describe('transform, origin, perspective and backface styles', () => {
  it('are motion controls, and the stack is one hover, focus and group states may change', () => {
    for (const prop of ['transform', 'transformOrigin', 'backfaceVisibility', 'perspective', 'perspectiveOrigin'])
      expect(STYLE_PROPS.find((p) => p.id === prop)?.group, prop).toBe('motion');
    for (const state of ['hover', 'focus', 'groupHover', 'groupFocus'] as const)
      expect(isStateStyleProp('transform', state), state).toBe(true);
    for (const state of ['active', 'selected'] as const) expect(isStateStyleProp('transform', state), state).toBe(false);
    for (const prop of ['transformOrigin', 'backfaceVisibility', 'perspective', 'perspectiveOrigin'])
      expect(isStateStyleProp(prop, 'hover'), prop).toBe(false);
    for (const kind of ['element', 'text', 'image', 'link', 'icon']) {
      expect(styleSetFor({ kind }), kind).toEqual(expect.arrayContaining(['transform', 'transformOrigin', 'backfaceVisibility']));
      // Only a box has children to share a depth.
      expect(styleSetFor({ kind })?.includes('perspective'), kind).toBe(kind === 'element');
    }
  });

  it('write the stack in order after its perspective, in 3D only where it leaves the page', () => {
    expect(styleToCss('transform', every)).toEqual([
      'transform: perspective(800px) translate(12px, -10%) translate3d(0, 0, 2rem) scale(1.1, 0.9) scale3d(1, 1, 2) rotateY(30deg) rotateX(10deg) rotate(-0.25turn) rotate(0deg) skew(10deg, -5deg)'
    ]);
    // Perspective is written first wherever it sits in the stored value.
    expect(transformCss({ transforms: [{ kind: 'rotate', x: '0deg', y: '45deg', z: '0deg' }], perspective: '50rem' })).toBe(
      'perspective(50rem) rotateY(45deg)'
    );
  });

  it('leave hidden layers and a zero perspective out, and write none when nothing shows', () => {
    const hidden: TransformValue = {
      perspective: '0px',
      transforms: [
        { kind: 'rotate', x: '0deg', y: '180deg', z: '0deg', hidden: true },
        { kind: 'skew', x: '5deg', y: '0deg' }
      ]
    };
    expect(styleToCss('transform', hidden)).toEqual(['transform: skew(5deg, 0deg)']);
    expect(styleToCss('transform', { transforms: [{ kind: 'skew', x: '5deg', y: '0deg', hidden: true }] })).toEqual(['transform: none']);
    expect(styleToCss('transform', { transforms: [] })).toEqual(['transform: none']);
    // In the stack's own words (#6844): only the axes that change anything, each named, degrees as ° and a true minus.
    expect(describeTransform(hidden)).toBe('Rotate Y 180° (hidden), Skew X 5°');
    expect(describeTransform(every)).toBe(
      'Perspective 800px, Move X 12px Y \u221210%, Move Z 2rem, Scale X 1.1 Y 0.9, Scale Z 2, Rotate Y 30°, Rotate X 10° Z \u22120.25turn, Rotate (no change), Skew X 10° Y \u22125°'
    );
  });

  it('say what each layer does on its line: only the axes that change anything, each named (#6844)', () => {
    expect(transformLayerSummary({ kind: 'rotate', x: '0deg', y: '6deg', z: '-4deg' })).toBe('Y 6°, Z \u22124°');
    expect(transformLayerSummary({ kind: 'move', x: '0px', y: '-8px', z: '0px' })).toBe('Y \u22128px');
    expect(transformLayerSummary({ kind: 'skew', x: '-7deg', y: '0deg' })).toBe('X \u22127°');
    // A scale's X and Y alike read as one, and one at rest says so.
    expect(transformLayerSummary({ kind: 'scale', x: '1.05', y: '1.05', z: '1' })).toBe('X and Y 1.05');
    expect(transformLayerSummary({ kind: 'scale', x: '1', y: '0.9', z: '1' })).toBe('Y 0.9');
    expect(transformLayerSummary({ kind: 'scale', x: '1', y: '1', z: '1' })).toBe('No change');
    expect(transformLayerSummary({ kind: 'rotate', x: '0deg', y: '0deg', z: '0deg' })).toBe('No change');
    // An expression stays as written; another unit keeps its name.
    expect(transformLayerSummary({ kind: 'move', x: 'calc(2rem + 4px)', y: '0px', z: '0px' })).toBe('X calc(2rem + 4px)');
    expect(transformLayerSummary({ kind: 'rotate', x: '0deg', y: '0deg', z: '-0.25turn' })).toBe('Z \u22120.25turn');
  });

  it('give a skew a slider over the slants people set, and a turn the whole circle (#6844)', () => {
    expect(SKEW_SLIDER.deg).toEqual({ min: -60, max: 60, step: 1 });
    expect(SLIDER.angle.deg).toEqual({ min: -180, max: 180, step: 1 });
    // Every unit a skew can be typed in has a reach of its own.
    for (const unit of Object.keys(SLIDER.angle)) expect(SKEW_SLIDER[unit]).toBeDefined();
  });

  it('keep units and expressions as written', () => {
    const value: TransformValue = {
      perspective: 'var(--depth)',
      transforms: [{ kind: 'move', x: 'calc(1rem + var(--so-space-sm))', y: 'min(10%, 2rem)', z: '0px' }]
    };
    expect(transformError(value)).toBeNull();
    expect(styleToCss('transform', value)).toEqual([
      'transform: perspective(var(--depth)) translate(calc(1rem + var(--so-space-sm)), min(10%, 2rem))'
    ]);
    expect(transformTexts(value)).toEqual(['var(--depth)', 'calc(1rem + var(--so-space-sm))', 'min(10%, 2rem)', '0px']);
    expect(isExpression('calc(1px) rotate(3deg)')).toBe(false);
    expect(isExpression('var(x)')).toBe(false);
    expect(isExpression('calc((1px)')).toBe(false);
    // An expression's units are its axis's: one the function cannot take makes the browser drop the whole stack.
    const move = (z: string, x = '0px') => transformError({ transforms: [{ kind: 'move', x, y: '0px', z }] });
    expect(move('calc(10%)')).toBeTruthy();
    expect(move('calc(2rem + 10px)')).toBeNull();
    expect(move('0px', 'calc(1px /* a note */)')).toBeTruthy();
    expect(move('0px', 'calc(1px /**/ + 2px)')).toBeTruthy();
    expect(move('0px', 'calc(1px + wide)')).toBeTruthy();
    expect(move('0px', 'calc(var(--so-space-lg) * -1)')).toBeNull();
    expect(transformError({ transforms: [{ kind: 'scale', x: 'calc(10px)', y: '1', z: '1' }] })).toBeTruthy();
    expect(transformError({ transforms: [{ kind: 'scale', x: 'calc(1.1 * var(--grow, 1))', y: '1', z: '1' }] })).toBeNull();
    const turn = (z: string) =>
      transformError({ transforms: [{ kind: 'rotate', x: 'max(1deg, 0.1turn)', y: 'clamp(1deg, 2deg, 3deg)', z }] });
    expect(turn('0deg')).toBeNull();
    expect(turn('calc(1px)')).toBeTruthy();
  });

  it('keep a transform stack and a filter list apart, whatever their shape', () => {
    expect(isTransformValue({ transforms: [] })).toBe(true);
    expect(isFilterValue({ layers: [] })).toBe(true);
    expect(isFilterValue({ transforms: [] })).toBe(false);
    expect(isTransformValue({ layers: [] })).toBe(false);
    expect(isTransformValue({ transforms: [], layers: [] })).toBe(false);
    expect(validateStyleValue('filter', { transforms: [] } as unknown as StyleValue)).toBeTruthy();
    expect(validateStyleValue('transform', { layers: [] } as unknown as StyleValue)).toBeTruthy();
  });

  it('write origins, a children perspective and a back face as plain CSS', () => {
    expect(styleToCss('transformOrigin', '0% 100%')).toEqual(['transform-origin: 0% 100%']);
    expect(styleToCss('perspectiveOrigin', '25.5% 40%')).toEqual(['perspective-origin: 25.5% 40%']);
    expect(styleToCss('perspective', '800px')).toEqual(['perspective: 800px']);
    expect(styleToCss('perspective', '0')).toEqual(['perspective: none']);
    expect(styleToCss('perspective', '0px')).toEqual(['perspective: none']);
    expect(styleToCss('perspective', 'none')).toEqual(['perspective: none']);
    expect(styleToCss('backfaceVisibility', 'hidden')).toEqual(['backface-visibility: hidden']);
    expect(describeOrigin('0% 0%')).toBe('Top left');
    expect(describeOrigin('50% 50%')).toBe('Center');
    expect(describeOrigin('100% 50%')).toBe('Right');
    expect(describeOrigin('20% 75%')).toBe('Left 20%, top 75%');
  });

  it.each<[string, unknown]>([
    ['transform', 'rotate(10deg)'],
    ['transform', { transforms: [{ kind: 'spin', x: '1', y: '1', z: '1' }] }],
    ['transform', { transforms: [{ kind: 'move', x: '10px', y: '0' }] }],
    ['transform', { transforms: [{ kind: 'move', x: '10', y: '0', z: '0' }] }],
    ['transform', { transforms: [{ kind: 'move', x: '0', y: '0', z: '10%' }] }],
    ['transform', { transforms: [{ kind: 'scale', x: '110%', y: '1', z: '1' }] }],
    ['transform', { transforms: [{ kind: 'rotate', x: '0', y: '0', z: '10px' }] }],
    ['transform', { transforms: [{ kind: 'skew', x: 'none', y: '0deg' }] }],
    ['transform', { transforms: [{ kind: 'skew', x: '0deg', y: '0deg', z: '0deg' }] }],
    ['transform', { transforms: [{ kind: 'skew', x: 'calc(1deg) rotate(9deg)', y: '0deg' }] }],
    ['transform', { transforms: [{ kind: 'skew', x: '1deg; color: red', y: '0deg' }] }],
    // A hidden layer is checked too: it can be shown again.
    ['transform', { transforms: [{ kind: 'skew', x: 'nonedeg', y: '0deg', hidden: true }] }],
    ['transform', { transforms: [], perspective: '-10px' }],
    ['transform', { transforms: [], perspective: '50%' }],
    ['transform', { transforms: Array.from({ length: 13 }, () => ({ kind: 'skew', x: '1deg', y: '0deg' })) }],
    ['transformOrigin', 'top left'],
    ['transformOrigin', '120% 0%'],
    ['transformOrigin', '10px 0%'],
    ['perspectiveOrigin', 'center'],
    ['perspective', '-100px'],
    ['perspective', '40%'],
    ['backfaceVisibility', 'collapse']
  ])('refuse %s %j and write nothing for it', (property, value) => {
    expect(validateStyleValue(property, value as StyleValue)).toBeTruthy();
    expect(styleToCss(property, value as StyleValue)).toEqual([]);
    expect(() => set(withBoxes(), property, value)).toThrow();
    const s = withBoxes();
    home(s).nodes.n_box.styles = { base: { [property]: value as StyleValue } };
    expect(validateState(s).some((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box')).toBe(true);
  });

  it('store the stack trimmed, dropping a zero perspective, and export it with a hover replacing it for motion only', () => {
    let s = set(withBoxes(), 'transform', {
      perspective: '0',
      transforms: [{ kind: 'rotate', x: ' 0deg', y: '20deg ', z: '0deg', hidden: false }]
    });
    expect(styles(s)?.base).toEqual({ transform: { transforms: [{ kind: 'rotate', x: '0deg', y: '20deg', z: '0deg' }] } });
    s = set(s, 'transform', { perspective: '600px', transforms: [{ kind: 'rotate', x: '0deg', y: '180deg', z: '0deg' }] }, 'hover');
    s = set(s, 'transformOrigin', '0% 50%');
    s = set(s, 'backfaceVisibility', 'hidden');
    const css = generateSiteCss(s);
    for (const decl of [
      'transform: rotateY(20deg)',
      'transform: perspective(600px) rotateY(180deg)',
      'transform-origin: 0% 50%',
      'backface-visibility: hidden'
    ])
      expect(css).toContain(decl);
    // A hover that moves it does so only for visitors who have not asked for reduced motion.
    const motionOk = css.split('(prefers-reduced-motion: no-preference)').slice(1).join('');
    expect(motionOk).toContain('transform: perspective(600px) rotateY(180deg)');
  });

  it('give a box its children perspective and origin', () => {
    let s = set(withBoxes(), 'perspective', '1000px');
    s = set(s, 'perspectiveOrigin', '50% 0%');
    const css = generateSiteCss(s);
    expect(css).toContain('perspective: 1000px');
    expect(css).toContain('perspective-origin: 50% 0%');
  });

  it('count a site style read in a transform axis as a use, and refuse a paste that reads one removed since', () => {
    const value = { transforms: [{ kind: 'move', x: 'var(--so-space-sm)', y: '0px', z: '0px', hidden: true }] };
    const s = set(withBoxes(), 'transform', value);
    expect(literalTokenUses(s, 'space.sm').length).toBeGreaterThan(0);
    const to = { owner: owner(s), instancePath: [], nodeId: 'n_other' };
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    const pasted = applyOperations(s, planStylePaste(s, copy, to, 'every').operations).state;
    expect(home(pasted).nodes.n_other.styles?.base).toEqual(styles(s)?.base);
    // An unknown site variable cannot be saved, even on a hidden axis.
    expect(() =>
      set(s, 'transform', { transforms: [{ kind: 'move', x: 'var(--so-space-gone)', y: '0px', z: '0px', hidden: true }] })
    ).toThrow(/--so-space-gone/);
    // Copy a real site style, then remove the reference and the style from the project.
    const created = applyOperations(s, [{ type: 'token.create', group: 'space', label: 'Inset', value: '1.5rem' }]).state;
    const tokenId = created.tokens.custom[0].id;
    const variable = `--so-${tokenId.replace('.', '-')}`;
    const used = set(created, 'transform', { transforms: [{ kind: 'move', x: `var(${variable})`, y: '0px', z: '0px' }] });
    const stale = captureStyle(used, { owner: owner(used), instancePath: [], nodeId: 'n_box' })!;
    expect(stale.vars).toContain(variable);
    const gone = applyOperations(set(used, 'transform', null), [{ type: 'token.remove', tokenId }]).state;
    const plan = planStylePaste(gone, stale, to, 'every');
    expect(plan.operations).toEqual([]);
    expect(plan.rows.find((row) => row.property === 'transform')?.reason).toContain('has been removed');
  });

  it('are values the assistant tools accept', () => {
    const value = { perspective: '800px', transforms: [{ kind: 'rotate', x: '0deg', y: '30deg', z: '0deg' }] };
    const args = { scope: 'base', styles: [{ property: 'transform', value }] };
    expect(SELECTION_ARGS.style_selected_element.safeParse(args).success).toBe(true);
    expect(DEFINITION_ARGS.style_definition_element.safeParse(args).success).toBe(true);
  });

  it('offer the stack on a part that offers a shift, scale or turn', () => {
    const def = {
      kind: 'design',
      parts: { card: { nodeId: 'n_card', styleControls: ['background', 'translateY', 'scale', 'hidden'] } }
    } as unknown as Parameters<typeof partStyleControls>[0];
    expect(partStyleControls(def, 'card')).toEqual([
      'background',
      'translateY',
      'scale',
      'transform',
      'transformOrigin',
      'backfaceVisibility',
      'hidden'
    ]);
    // A turn alone brings the stack too; an origin the part already offers stays where it is.
    const turned = {
      kind: 'design',
      parts: { card: { nodeId: 'n_card', styleControls: ['rotate', 'transformOrigin'] } }
    } as unknown as Parameters<typeof partStyleControls>[0];
    expect(partStyleControls(turned, 'card')).toEqual(['rotate', 'transform', 'backfaceVisibility', 'transformOrigin']);
    const still = { kind: 'design', parts: { card: { nodeId: 'n_card', styleControls: ['background'] } } } as unknown as Parameters<
      typeof partStyleControls
    >[0];
    expect(partStyleControls(still, 'card')).toEqual(['background']);
    const listed = {
      kind: 'design',
      parts: { card: { nodeId: 'n_card', styleControls: ['scale', 'transform', 'opacity'] } }
    } as unknown as Parameters<typeof partStyleControls>[0];
    expect(partStyleControls(listed, 'card')).toEqual(['scale', 'transform', 'transformOrigin', 'backfaceVisibility', 'opacity']);
  });

  it('show an origin row once something turns, scales or transforms it, and a perspective origin once there is a perspective', () => {
    const offered = () => true;
    const values = (set: Record<string, StyleValue[]>) => (p: string) => set[p] ?? [];
    expect(refinementShown('transformOrigin', values({}), offered)).toBe(false);
    expect(refinementShown('transformOrigin', values({ transform: [{ transforms: [] }] }), offered)).toBe(true);
    expect(refinementShown('perspectiveOrigin', values({}), offered)).toBe(false);
    expect(refinementShown('perspectiveOrigin', values({ perspective: ['800px'] }), offered)).toBe(true);
  });

  it('enter after a stack of its own, adding the lift to it and ending on nothing added', () => {
    const css = appearCss();
    expect(css).toContain('@keyframes so-appear-lift { from { transform: translateY(1.25rem); } to { transform: translateY(0); } }');
    expect(css).toMatch(
      /\[data-appear="lift"\][^{]*\{ animation-name: so-appear-fade, so-appear-lift; animation-composition: replace, add; \}/
    );
    expect(css).toMatch(
      /\[data-appear="scale-subtle"\][^{]*\{ animation-name: so-appear-fade, so-appear-scale; animation-composition: replace, add; \}/
    );
    // As does a code component's reveal, which may arm a box slotted into it.
    const motion = motionCss();
    expect(motion).toContain('@keyframes so-motion-lift { from { transform: translateY(0.75rem); } to { transform: translateY(0); } }');
    expect(motion).toContain('@keyframes so-motion-drop { from { transform: translateY(-0.75rem); } to { transform: translateY(0); } }');
    expect(motion).toContain('@keyframes so-motion-scale { from { transform: scale(0.96); } to { transform: scale(1); } }');
    expect(motion).toMatch(
      /\[data-so-reveal-effect="lift"\]:not\(:focus-within\) \{ animation-name: so-motion-fade, so-motion-lift; animation-composition: replace, add; \}/
    );
    expect(motion).toMatch(
      /\[data-so-reveal-effect="scale"\]:not\(:focus-within\) \{ animation-name: so-motion-fade, so-motion-scale; animation-composition: replace, add; \}/
    );
    // Nothing later sets the composition back for an entrance from above.
    expect(css.match(/animation-composition: [^;]+;/g)).toEqual([
      'animation-composition: replace, add;',
      'animation-composition: replace, add;'
    ]);
  });
});

describe('transform and origin fields', () => {
  it('read a slider from a literal, keeping its unit, and never from an expression or a word', () => {
    expect(sliderReading('2rem', 'length')).toEqual({ n: 2, unit: 'rem' });
    expect(sliderReading('0', 'angle')).toEqual({ n: 0, unit: 'deg' });
    expect(sliderReading('calc(1px + 2px)', 'length')).toBeNull();
    expect(sliderReading('var(--x)', 'factor')).toBeNull();
    expect(sliderReading('none', 'perspective')).toBeNull();
    expect(sliderText('2rem', 'length', 3.5)).toBe('3.5rem');
    expect(sliderText('0.25turn', 'angle', 0.5)).toBe('0.5turn');
    expect(sliderText('0', 'depth', 40)).toBe('40px');
    expect(sliderText('none', 'perspective', 40)).toBeNull();
    expect(sliderText('1', 'factor', 1.234)).toBe('1.23');
  });

  it('read typed axes, giving a bare number its unit but never adding one to a word', () => {
    expect(readAxis('12', 'length')).toBe('12px');
    expect(readAxis('45', 'angle')).toBe('45deg');
    expect(readAxis('1.2', 'factor')).toBe('1.2');
    expect(readAxis('', 'factor')).toBe('1');
    expect(readAxis(' calc(100% - 2rem) ', 'length')).toBe('calc(100% - 2rem)');
    expect(readAxis('none', 'perspective')).toBeNull();
    expect(readAxis('10%', 'depth')).toBeNull();
  });

  it('clear an origin set to the middle, unless something under it sets another point', () => {
    expect(originToSave({ x: 50, y: 50 }, undefined)).toBeNull();
    expect(originToSave({ x: 50, y: 50 }, '50% 50%')).toBeNull();
    expect(originToSave({ x: 50, y: 50 }, '0% 0%')).toBe('50% 50%');
    expect(originToSave({ x: 0, y: 100 }, undefined)).toBe('0% 100%');
    expect(readPercent('12.5 %')).toBe(12.5);
    expect(readPercent('101')).toBeNull();
    expect(readPercent('100.1')).toBeNull();
    expect(validateStyleValue('transformOrigin', '100.1% 0%')).toBeTruthy();
    expect(validateStyleValue('transformOrigin', '12.25% 0%')).toBeTruthy();
  });
});
