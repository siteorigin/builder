/**
 * Cursor and pointer events as style properties (#4607): Appearance controls every state may change, refused outside
 * their keywords, and `pointer-events: none` written so Edit keeps the element pickable while Preview and the website
 * let the pointer through.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, ProjectState, StyleState, StyleValue } from '@shared/types';
import { CURSORS, CURSOR_GROUPS, STYLE_PROPS, isStateStyleProp, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateComponentsCss, generateProject, generateSiteCss } from '@generator/index';
import { EDITOR_POINTER_VAR } from '@generator/style-rules';
import { GenerationCache } from '@generator/cache';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { routeCss } from './fixtures/route-css';

const PROPS = ['cursor', 'pointerEvents'];
const STATES: StyleState[] = ['hover', 'focus', 'active', 'selected', 'groupHover', 'groupFocus'];
const EDITOR_NONE = `pointer-events: var(${EDITOR_POINTER_VAR}, none)`;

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

describe('cursor and pointer events styles', () => {
  it('are appearance controls on every kind of element, and every state may change them', () => {
    for (const prop of PROPS) {
      expect(STYLE_PROPS.find((p) => p.id === prop)?.group, prop).toBe('appearance');
      for (const state of STATES) expect(isStateStyleProp(prop, state), `${prop} ${state}`).toBe(true);
      for (const kind of ['element', 'text', 'image', 'link', 'icon']) expect(styleSetFor({ kind }), kind).toContain(prop);
    }
    expect(STYLE_PROPS.find((p) => p.id === 'pointerEvents')?.options?.map((o) => o.value)).toEqual(['auto', 'none']);
  });

  it('offer the standard cursor keywords, each once, in the listed groups', () => {
    const values = CURSORS.map((c) => c.value);
    expect(new Set(values).size).toBe(values.length);
    for (const keyword of [
      'auto',
      'default',
      'pointer',
      'not-allowed',
      'grab',
      'grabbing',
      'zoom-in',
      'zoom-out',
      'text',
      'crosshair',
      'move',
      'help',
      'n-resize',
      's-resize',
      'e-resize',
      'w-resize',
      'ne-resize',
      'nw-resize',
      'se-resize',
      'sw-resize',
      'ew-resize',
      'ns-resize',
      'nesw-resize',
      'nwse-resize',
      'col-resize',
      'row-resize'
    ])
      expect(values).toContain(keyword);
    expect(STYLE_PROPS.find((p) => p.id === 'cursor')?.options?.map((o) => o.value)).toEqual(values);
    // Every group is used, in order, and a group's cursors are listed together.
    expect([...new Set(CURSORS.map((c) => c.group))]).toEqual([...CURSOR_GROUPS]);
    const order = (g: string) => CURSOR_GROUPS.indexOf(g as (typeof CURSOR_GROUPS)[number]);
    expect(CURSORS.map((c) => order(c.group))).toEqual(CURSORS.map((c) => order(c.group)).sort((a, b) => a - b));
    expect(STYLE_PROPS.find((p) => p.id === 'pointerEvents')?.kind).toBe('enum');
  });

  it('write plain CSS for the website', () => {
    expect(styleToCss('cursor', 'grab')).toEqual(['cursor: grab']);
    expect(styleToCss('pointerEvents', 'none')).toEqual(['pointer-events: none']);
    let s = set(withBoxes(), 'cursor', 'pointer');
    s = set(s, 'pointerEvents', 'none');
    s = set(s, 'pointerEvents', 'auto', 'hover');
    s = set(s, 'cursor', 'grabbing', 'active');
    expect(styles(s)).toEqual({
      base: { cursor: 'pointer', pointerEvents: 'none' },
      'base:hover': { pointerEvents: 'auto' },
      'base:active': { cursor: 'grabbing' }
    });
    const css = generateSiteCss(s);
    for (const decl of ['cursor: pointer', 'pointer-events: none', 'pointer-events: auto', 'cursor: grabbing']) expect(css).toContain(decl);
    expect(css).not.toContain(EDITOR_POINTER_VAR);
  });

  it('let Edit keep an element pickable on the canvas, through a variable only the editor sets', () => {
    let s = set(withBoxes(), 'pointerEvents', 'none');
    s = set(s, 'pointerEvents', 'none', 'focus');
    home(s).nodes.n_box.styles!['cq-narrow'] = { pointerEvents: 'none' };
    const dev = generateSiteCss(s, true);
    // At rest, on focus, in a narrow container: each written through the variable.
    expect(dev.split(EDITOR_NONE).length - 1).toBe(3);
    expect(dev).not.toMatch(/pointer-events: none\b/);
    // Auto is written as it is: it already keeps the element pickable.
    expect(generateSiteCss(set(withBoxes(), 'pointerEvents', 'auto'), true)).toContain('pointer-events: auto');
    // The website and the canvas are generated together without taking each other's stylesheet.
    const cache = new GenerationCache();
    const clean = generateProject(s, {}, cache);
    const canvas = generateProject(s, { instrument: true }, cache);
    const site = [...clean].find(([path]) => path.endsWith('/site.css'))!;
    expect(routeCss(clean)).toContain('pointer-events: none');
    expect(routeCss(clean)).not.toContain(EDITOR_POINTER_VAR);
    expect(site[1]).not.toContain(EDITOR_POINTER_VAR);
    expect(canvas.get(site[0])).toContain(EDITOR_NONE);
    const again = generateProject(s, {}, cache);
    expect(again.get(site[0])).toBe(site[1]);
    expect(routeCss(again)).toBe(routeCss(clean));
    expect(generateProject(s, { instrument: true }, cache).get(site[0])).toBe(canvas.get(site[0]));
  });

  it("write a design's own pointer-events through the editor's variable only on the canvas", () => {
    const s = set(withBoxes(), 'pointerEvents', 'none');
    const op = validateOperation({ type: 'component.createFromNode', owner: owner(s), nodeId: 'n_box', name: 'Overlay' });
    if (!op.ok) throw new Error(op.message);
    const made = applyOperations(s, [op.op as EditOperation]).state;
    const def = Object.values(made.components).find((d) => d.name === 'Overlay');
    expect(def?.kind).toBe('managed');
    expect(generateComponentsCss(made)).toContain('pointer-events: none');
    expect(generateComponentsCss(made)).not.toContain(EDITOR_POINTER_VAR);
    expect(generateComponentsCss(made, true)).toContain(EDITOR_NONE);
    // As the canvas and the website are generated.
    const file = (files: Map<string, string>) => [...files].find(([path]) => path.endsWith('/components.css'))![1];
    expect(file(generateProject(made, { instrument: true }))).toContain(EDITOR_NONE);
    expect(file(generateProject(made))).not.toContain(EDITOR_POINTER_VAR);
  });

  it.each<[string, unknown]>([
    ['cursor', 'hand'],
    ['cursor', 'url(x.png), auto'],
    ['cursor', 'pointer; color: red'],
    ['cursor', 'pointer !important'],
    ['cursor', 'var(--cursor)'],
    ['pointerEvents', 'visible'],
    ['pointerEvents', 'visiblePainted'],
    ['pointerEvents', 'all']
  ])('refuse %s %j and write nothing for it', (property, value) => {
    expect(validateStyleValue(property, value as StyleValue)).toBeTruthy();
    expect(styleToCss(property, value as StyleValue)).toEqual([]);
    expect(() => set(withBoxes(), property, value)).toThrow();
    const s = withBoxes();
    for (const key of ['base', 'base:hover', 'phone'] as const) {
      home(s).nodes.n_box.styles = { [key]: { [property]: value as StyleValue } };
      expect(
        validateState(s).some((d) => d.code === 'STYLE_VALUE_INVALID' && d.nodeId === 'n_box'),
        key
      ).toBe(true);
    }
  });

  it('paste to another element', () => {
    let s = set(withBoxes(), 'cursor', 'zoom-in');
    s = set(s, 'pointerEvents', 'none', 'hover');
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_box' })!;
    const plan = planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_other' }, 'every');
    const next = applyOperations(s, plan.operations).state;
    expect(home(next).nodes.n_other.styles).toEqual(styles(s));
  });
});
