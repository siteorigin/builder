/**
 * The Clip shape style (#4523): a `clip-path` basic shape in percentages of the element's box, offered on images and
 * boxes at rest, stored as its canonical CSS, written as plain `clip-path`, and edited by dragging handles whose
 * geometry follows the element's own proportions.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, ProjectState, StyleState, StyleValue } from '@shared/types';
import { STYLE_PROP_MAP, isStateStyleProp, partStyleControls, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import {
  CLIP_PRESETS,
  MAX_POLYGON_POINTS,
  canonicalClipPath,
  clipPathCss,
  describeClipPath,
  parseClipPath,
  type ClipShape
} from '@shared/clip-path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateSiteCss } from '@generator/index';
import { SELECTION_ARGS } from '../../src/agent/selection';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { stylePreviewDecls, type StylePick } from '../../src/renderer/src/lib/style-preview';
import {
  addPolygonPoint,
  circleRadius,
  clipHandles,
  moveClipHandle,
  nudgeClipHandle,
  removePolygonPoint
} from '../../src/renderer/src/lib/clip-handles';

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
function set(s: ProjectState, value: unknown, extra: { scope?: string; state?: string } = {}): ProjectState {
  const op = {
    type: 'node.setStyle',
    owner: owner(s),
    nodeId: 'n_box',
    scope: extra.scope ?? 'base',
    ...(extra.state ? { state: extra.state } : {}),
    property: 'clipPath',
    value
  };
  const v = validateOperation(op);
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}
const styles = (s: ProjectState) => home(s).nodes.n_box.styles;
const shape = (text: string) => {
  const parsed = parseClipPath(text);
  if (typeof parsed === 'string') throw new Error(parsed);
  return parsed;
};

describe('clip shape grammar', () => {
  it.each([
    ['none', 'none'],
    ['NONE', 'none'],
    ['inset(10%)', 'inset(10% 10% 10% 10%)'],
    ['inset(0 5%)', 'inset(0% 5% 0% 5%)'],
    ['inset(1% 2% 3%)', 'inset(1% 2% 3% 2%)'],
    ['inset(0% round 50% 50% 0 0)', 'inset(0% 0% 0% 0% round 50% 50% 0% 0%)'],
    ['inset(5% round 8%)', 'inset(5% 5% 5% 5% round 8%)'],
    ['inset(5% round 8% 4%)', 'inset(5% 5% 5% 5% round 8% 4% 8% 4%)'],
    ['inset(5% round 0)', 'inset(5% 5% 5% 5%)'],
    ['circle()', 'circle(closest-side at 50% 50%)'],
    ['circle(40%)', 'circle(40% at 50% 50%)'],
    ['Circle( 40.50%  at 20% 30% )', 'circle(40.5% at 20% 30%)'],
    ['ellipse()', 'ellipse(50% 50% at 50% 50%)'],
    ['ellipse(at 50% 50%)', 'ellipse(50% 50% at 50% 50%)'],
    ['circle(at 20% 30%)', 'circle(closest-side at 20% 30%)'],
    ['inset(10%\n\t5%)', 'inset(10% 5% 10% 5%)'],
    ['ellipse(50% 35% at 50% 0)', 'ellipse(50% 35% at 50% 0%)'],
    ['polygon(50% 0, 100% 100%,0% 100%)', 'polygon(50% 0%, 100% 100%, 0% 100%)']
  ])('reads %s as %s', (text, canonical) => {
    expect(validateStyleValue('clipPath', text)).toBeNull();
    expect(canonicalClipPath(text)).toBe(canonical);
    // The canonical text reads back as itself.
    expect(canonicalClipPath(canonical)).toBe(canonical);
  });

  it.each([
    'circle(50px at 50% 50%)',
    'circle(farthest-side)',
    'circle(0%)',
    'circle(50% at center)',
    'ellipse(50%)',
    // Fitted to the nearest sides away from the middle, which is not half the box.
    'ellipse(at 20% 30%)',
    // A fitted circle centered on an edge has no size.
    'circle(closest-side at 50% 0%)',
    'circle(at 100% 50%)',
    'inset(0% 60% 0% 40%)',
    'ellipse(0% 10%)',
    'inset(60% 0% 40% 0%)',
    'inset(-5%)',
    'inset(5% round 60%)',
    'inset(5% round 10% / 5%)',
    'inset(5% 5% 5% 5% 5%)',
    'inset(10.125%)',
    'polygon(0% 0%, 100% 0%)',
    'polygon(evenodd, 0% 0%, 100% 0%, 50% 100%)',
    'polygon(0% 0%, 100% 0%, 150% 100%)',
    `polygon(${Array.from({ length: MAX_POLYGON_POINTS + 1 }, (_, i) => `${i}% ${i}%`).join(', ')})`,
    'url(#mask)',
    'path("M0 0")',
    'circle(50% at 50% 50%) border-box',
    'inset(calc(10% + 2px))',
    'var(--so-color-text)'
  ])('refuses %s and writes nothing for it', (text) => {
    expect(validateStyleValue('clipPath', text)).toBeTruthy();
    expect(styleToCss('clipPath', text)).toEqual([]);
  });

  it('refuses a site style link and anything that is not text', () => {
    expect(validateStyleValue('clipPath', { token: 'radius.md' })).toMatch(/must be text/);
    expect(validateStyleValue('clipPath', 5)).toMatch(/must be text/);
    expect(validateStyleValue('clipPath', false)).toMatch(/must be text/);
    expect(styleToCss('clipPath', { token: 'radius.md' })).toEqual([]);
  });

  it('takes every preset as it is written, and names each by its shape', () => {
    expect(CLIP_PRESETS.map((p) => p.label)).toEqual([
      'Circle',
      'Ellipse',
      'Rounded inset',
      'Arch',
      'Diagonal',
      'Triangle',
      'Diamond',
      'Hexagon'
    ]);
    for (const p of CLIP_PRESETS) expect(canonicalClipPath(p.value), p.label).toBe(p.value);
    expect(describeClipPath('none')).toBe('None');
    expect(describeClipPath('inset(10%)')).toBe('Inset');
    expect(describeClipPath('inset(0% round 50% 50% 0% 0%)')).toBe('Inset, Arch');
    expect(describeClipPath('circle(closest-side at 50% 50%)')).toBe('Circle');
    expect(describeClipPath('ellipse(20% 30% at 50% 50%)')).toBe('Ellipse');
    expect(describeClipPath('polygon(50% 0%, 100% 100%, 0% 100%)')).toBe('Polygon, Triangle');
    expect(describeClipPath('blob')).toBe('Unreadable shape');
  });

  it('writes the longest polygon in full', () => {
    const points = Array.from({ length: MAX_POLYGON_POINTS }, () => '99.99% 99.99%').join(', ');
    const css = canonicalClipPath(`polygon(${points})`);
    expect(css).not.toBeNull();
    expect(css!.length).toBeLessThanOrEqual(400);
    expect(parseClipPath(css)).toMatchObject({ kind: 'polygon', points: { length: MAX_POLYGON_POINTS } });
  });
});

describe('the clip shape style', () => {
  it('is an appearance control on images and boxes only, and never on an interactive state', () => {
    expect(STYLE_PROP_MAP.clipPath.group).toBe('appearance');
    for (const kind of ['element', 'image']) expect(styleSetFor({ kind }), kind).toContain('clipPath');
    for (const kind of ['text', 'link', 'icon']) expect(styleSetFor({ kind }), kind).not.toContain('clipPath');
    const states: StyleState[] = ['hover', 'focus', 'active', 'selected', 'groupHover', 'groupFocus'];
    for (const state of states) expect(isStateStyleProp('clipPath', state), state).toBe(false);
    // The other appearance controls are untouched.
    expect(isStateStyleProp('filter', 'hover')).toBe(true);
  });

  it('is offered on a design’s own image or box whatever its list names, and never on its text', () => {
    const def = {
      parts: {
        photo: { nodeId: 'n_img', styleControls: ['shadow', 'opacity', 'aspectRatio'] },
        panel: { nodeId: 'n_box', styleControls: ['background', 'opacity'] },
        title: { nodeId: 'n_text', styleControls: ['color', 'opacity'] }
      },
      tree: {
        rootIds: ['n_box'],
        nodes: { n_img: { kind: 'image' }, n_box: { kind: 'element' }, n_text: { kind: 'text' } }
      }
    } as unknown as Parameters<typeof partStyleControls>[0];
    expect(partStyleControls(def, 'photo')).toEqual(['shadow', 'opacity', 'clipPath', 'aspectRatio', 'objectPosition', 'parallax']);
    expect(partStyleControls(def, 'panel')).toEqual(['background', 'backgroundImage', 'parallax', 'backgroundClip', 'opacity', 'clipPath']);
    expect(partStyleControls(def, 'title')).toEqual(['color', 'opacity']);
  });

  it('is stored as its canonical CSS and exported as plain clip-path', () => {
    let s = set(withBoxes(), 'Ellipse(50% 35%)');
    expect(styles(s)?.base).toEqual({ clipPath: 'ellipse(50% 35% at 50% 50%)' });
    s = set(s, 'none', { scope: 'phone' });
    expect(styles(s)?.phone).toEqual({ clipPath: 'none' });
    const css = generateSiteCss(s);
    expect(css).toContain('clip-path: ellipse(50% 35% at 50% 50%)');
    expect(css).toContain('clip-path: none');
  });

  it('is removed with null, leaving no clip-path behind', () => {
    let s = set(withBoxes(), 'circle(40% at 50% 50%)');
    expect(generateSiteCss(s)).toContain('clip-path: circle(40% at 50% 50%)');
    s = set(s, null);
    expect(styles(s)?.base?.clipPath).toBeUndefined();
    expect(generateSiteCss(s)).not.toContain('clip-path: circle(40%');
  });

  it('refuses a shape outside the grammar and one set for a state', () => {
    expect(() => set(withBoxes(), 'circle(50px)')).toThrow(/percentage/);
    expect(() => set(withBoxes(), 'circle(40% at 50% 50%)', { state: 'hover' })).toThrow();
  });

  it('reports a hand-edited shape the stylesheet writes nothing for', () => {
    const s = withBoxes();
    (home(s).nodes.n_box as ElementNode).styles = { base: { clipPath: 'circle(50px)' } };
    expect(validateState(s).filter((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box')).toHaveLength(1);
    (home(s).nodes.n_box as ElementNode).styles = { base: { clipPath: { token: 'radius.md' } as StyleValue } };
    expect(validateState(s).filter((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box')).toHaveLength(1);
    (home(s).nodes.n_box as ElementNode).styles = { base: { clipPath: 'circle(40% at 50% 50%)' } };
    expect(validateState(s).filter((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box')).toHaveLength(0);
  });

  it('is pasted onto another box as the canonical shape', () => {
    const s = set(withBoxes(), 'circle(40% at 50% 50%)');
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    copy.sets[0].styles.base!.clipPath = 'circle(40%)';
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    expect(plan.operations).toEqual([
      expect.objectContaining({ type: 'node.setStyle', nodeId: 'n_other', property: 'clipPath', value: 'circle(40%)' })
    ]);
    const pasted = applyOperations(s, plan.operations).state;
    expect(home(pasted).nodes.n_other.styles?.base?.clipPath).toBe('circle(40% at 50% 50%)');
  });

  it('is a value the assistant can set', () => {
    const args = { scope: 'base', styles: [{ property: 'clipPath', value: 'inset(0% round 50% 50% 0% 0%)' }] };
    expect(SELECTION_ARGS.style_selected_element.safeParse(args).success).toBe(true);
  });

  it('shows on the canvas while it is dragged, before its save', () => {
    const s = withBoxes();
    const pick = (value: StyleValue): StylePick => ({
      state: s,
      owner: owner(s),
      nodeId: 'n_box',
      scope: 'base',
      property: 'clipPath',
      value,
      size: 'desktop'
    });
    expect(stylePreviewDecls(pick('circle(40% at 50% 50%)'))).toEqual([['clip-path', 'circle(40% at 50% 50%)']]);
    expect(stylePreviewDecls(pick('circle(40px)'))).toBeNull();
  });
});

describe('clip shape handles', () => {
  it('measure a circle against the box’s own proportions', () => {
    const wide = 2;
    // A radius of 50% on a 2:1 box is half the diagonal over √2: √(4+1)/√2 × 0.5 of the height.
    const c = shape('circle(50% at 50% 50%)') as Extract<ClipShape, { kind: 'circle' }>;
    expect(circleRadius(c, wide)).toBeCloseTo((Math.hypot(2, 1) / Math.SQRT2) * 0.5);
    // The largest circle that fits a 2:1 box around its center reaches its top and bottom.
    const fit = shape('circle(closest-side at 50% 50%)') as Extract<ClipShape, { kind: 'circle' }>;
    expect(circleRadius(fit, wide)).toBeCloseTo(0.5);
    const r = clipHandles(fit, wide).find((h) => h.id === 'r')!;
    expect(r.x).toBeCloseTo(75);
    // Dragging the radius to the box's right edge makes a radius that reaches it: half the width, 1 of 2 across.
    const dragged = moveClipHandle(fit, 'r', 100, 50, wide);
    expect(clipPathCss(dragged)).toBe(`circle(${Math.round((1 / (Math.hypot(2, 1) / Math.SQRT2)) * 1000) / 10}% at 50% 50%)`);
    expect(circleRadius(dragged as Extract<ClipShape, { kind: 'circle' }>, wide)).toBeCloseTo(1, 2);
  });

  it('keep a fitted circle’s size as its center moves, so it never shrinks to nothing at an edge', () => {
    const fit = shape('circle(closest-side at 50% 50%)');
    const moved = moveClipHandle(fit, 'center', 50, 0, 2);
    expect(clipPathCss(moved)).toBe(`circle(${Math.round((0.5 / (Math.hypot(2, 1) / Math.SQRT2)) * 1000) / 10}% at 50% 0%)`);
    expect(validateStyleValue('clipPath', clipPathCss(moved))).toBeNull();
    // A circle of a set size keeps it.
    expect(clipPathCss(moveClipHandle(shape('circle(40% at 50% 50%)'), 'center', 10, 20, 2))).toBe('circle(40% at 10% 20%)');
  });

  it('keep an inset’s edges apart and inside the box', () => {
    const inset = shape('inset(10% 10% 10% 10%)');
    expect(clipPathCss(moveClipHandle(inset, 'top', 50, 95, 1))).toBe('inset(89% 10% 10% 10%)');
    expect(clipPathCss(moveClipHandle(inset, 'left', -20, 50, 1))).toBe('inset(10% 10% 10% 0%)');
    expect(clipPathCss(moveClipHandle(inset, 'right', 70, 50, 1))).toBe('inset(10% 30% 10% 10%)');
    expect(clipPathCss(nudgeClipHandle(inset, 'bottom', 0, -10, 1))).toBe('inset(10% 10% 20% 10%)');
    expect(clipPathCss(moveClipHandle(inset, 'bottom', 50, 50, 1))).toBe('inset(10% 10% 50% 10%)');
    // Every shape a drag makes is one the grammar takes, even from an inset already thinner than the gap a drag keeps.
    expect(validateStyleValue('clipPath', clipPathCss(moveClipHandle(inset, 'top', 50, 100, 1)))).toBeNull();
    const thin = shape('inset(99.5% 0% 0% 0%)');
    for (const id of ['top', 'right', 'bottom', 'left'])
      for (const [x, y] of [
        [0, 0],
        [100, 100]
      ])
        expect(validateStyleValue('clipPath', clipPathCss(moveClipHandle(thin, id, x, y, 1))), id).toBeNull();
  });

  it('move an ellipse’s center and each radius on its own', () => {
    const e = shape('ellipse(30% 20% at 50% 50%)');
    expect(clipPathCss(moveClipHandle(e, 'center', 25, 75, 1.5))).toBe('ellipse(30% 20% at 25% 75%)');
    expect(clipPathCss(moveClipHandle(e, 'rx', 90, 10, 1.5))).toBe('ellipse(40% 20% at 50% 50%)');
    expect(clipPathCss(moveClipHandle(e, 'ry', 0, 50, 1.5))).toBe('ellipse(30% 1% at 50% 50%)');
  });

  it('move, add and remove a polygon’s points, keeping three at least', () => {
    const tri = shape('polygon(50% 0%, 100% 100%, 0% 100%)') as Extract<ClipShape, { kind: 'polygon' }>;
    expect(clipPathCss(moveClipHandle(tri, 'p0', 40.04, -5, 1))).toBe('polygon(40% 0%, 100% 100%, 0% 100%)');
    const four = addPolygonPoint(tri, 0);
    expect(clipPathCss(four)).toBe('polygon(50% 0%, 75% 50%, 100% 100%, 0% 100%)');
    expect(clipPathCss(removePolygonPoint(four as typeof tri, 1))).toBe(clipPathCss(tri));
    expect(removePolygonPoint(tri, 0)).toBe(tri);
    expect(clipHandles(four, 1).map((h) => h.name)).toEqual(['Point 1', 'Point 2', 'Point 3', 'Point 4']);
  });
});
