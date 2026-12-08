/**
 * Text columns as style properties (#4526): a box's content flows down columns set per screen size, with a rule between
 * them, and a heading inside can run across all of them. They are apart from a grid's columns of boxes.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ComponentDefinition, ElementNode, ProjectState, TextNode } from '@shared/types';
import {
  MULTICOL_PROPS,
  STYLE_PROP_MAP,
  columnLayoutPart,
  isStateStyleProp,
  partStacksInCode,
  partStyleControls,
  styleSetFor,
  styleToCss,
  validateStyleValue
} from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateSiteCss } from '@generator/index';
import { styleRowGroups } from '../../src/renderer/src/lib/grid-child';

const PROPS = [...MULTICOL_PROPS, 'multicolSpan'];

const home = (s: ProjectState) => s.pages[s.site.homePageId];
function withContent(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  home(s).nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: ['n_heading'] } as ElementNode;
  home(s).nodes.n_heading = { id: 'n_heading', kind: 'text', tag: 'h2', text: 'Across' } as TextNode;
  home(s).rootIds.push('n_box');
  return s;
}
function set(s: ProjectState, property: string, value: unknown, scope = 'base', nodeId = 'n_box', state?: string): ProjectState {
  const v = validateOperation({
    type: 'node.setStyle',
    owner: { kind: 'page', id: s.site.homePageId },
    nodeId,
    scope,
    ...(state ? { state } : {}),
    property,
    value
  });
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}

describe('multi-column styles', () => {
  it('writes longhands, so a count for one size leaves the width set for another', () => {
    expect(styleToCss('columnCount', '3')).toEqual(['column-count: 3']);
    expect(styleToCss('columnWidth', '18rem')).toEqual(['column-width: 18rem']);
    expect(styleToCss('columnRuleStyle', 'solid')).toEqual(['column-rule-style: solid']);
    expect(styleToCss('columnRuleWidth', '1px')).toEqual(['column-rule-width: 1px']);
    expect(styleToCss('columnRuleColor', { token: 'color.border' })).toEqual(['column-rule-color: var(--so-color-border)']);
    expect(styleToCss('multicolSpan', 'all')).toEqual(['column-span: all']);
  });

  it('refuses values CSS would drop, and writes nothing for them from a hand-edited document', () => {
    for (const [prop, value] of [
      ['columnCount', '13'],
      ['columnCount', '2.5'],
      ['columnWidth', '50%'],
      ['columnWidth', 'calc(100% - 2rem)'],
      ['columnWidth', '-4px'],
      ['columnRuleStyle', 'wavy'],
      ['columnRuleWidth', '10%'],
      ['multicolSpan', '2']
    ]) {
      expect(validateStyleValue(prop, value), `${prop} ${value}`).toBeTruthy();
      expect(styleToCss(prop, value), `${prop} ${value}`).toEqual([]);
    }
    const s = withContent();
    home(s).nodes.n_box.styles = { base: { columnWidth: '50%' } };
    expect(validateState(s).filter((d) => d.code === 'STYLE_VALUE_INVALID')).toHaveLength(1);
  });

  it('keeps them to resting styles', () => {
    for (const prop of PROPS) expect(isStateStyleProp(prop, 'hover'), prop).toBe(false);
    expect(() => set(withContent(), 'columnCount', '2', 'base', 'n_box', 'hover')).toThrow();
  });

  it('writes each screen size’s columns, the rule and a spanning heading to the stylesheet', () => {
    let s = set(withContent(), 'columnCount', '3');
    s = set(s, 'columnCount', '1', 'phone');
    s = set(s, 'columnGap', { token: 'space.lg' });
    s = set(s, 'columnRuleStyle', 'solid');
    s = set(s, 'columnRuleColor', { token: 'color.border' });
    s = set(s, 'multicolSpan', 'all', 'base', 'n_heading');
    const css = generateSiteCss(s);
    expect(css).toMatch(/column-count: 3;/);
    expect(css).toMatch(/@media[^{]*max-width[^{]*\{[^@]*column-count: 1;/);
    expect(css).toContain('column-gap: var(--so-space-lg);');
    expect(css).toContain('column-rule-color: var(--so-color-border);');
    expect(css).toContain('column-span: all;');
    expect(css).toContain('column-rule-style: solid;');
    // Unlike a grid of several columns, the value for all sizes is not held back from phones.
    expect(css).not.toMatch(/@media[^{]*min-width[^{]*\{[^@]*column-count: 3;/);
  });

  it('offers them on boxes and rich text, and spanning on any block of text', () => {
    expect(styleSetFor({ kind: 'element' })).toEqual(expect.arrayContaining(PROPS));
    expect(styleSetFor({ kind: 'text' })).toContain('multicolSpan');
    expect(styleSetFor({ kind: 'text' })).not.toContain('columnCount');
    expect(styleSetFor({ kind: 'text', rich: true })).toEqual(expect.arrayContaining([...PROPS, 'columnGap']));
    expect(styleSetFor({ kind: 'image' })).not.toContain('multicolSpan');
  });

  it('offers spanning on a design that is itself text, and columns on a design’s rich text', () => {
    const design = (partId: string, rich: boolean) =>
      ({
        kind: 'managed',
        parts: { [partId]: { nodeId: 't', label: 'Title', styleControls: ['color'] } },
        tree: { rootId: 't', nodes: { t: { id: 't', kind: 'text', tag: 'h2', text: 'x', rich } } }
      }) as unknown as ComponentDefinition;
    expect(partStyleControls(design('root', false), 'root')).toEqual(['color', 'multicolSpan']);
    expect(partStyleControls(design('title', false), 'title')).toEqual(['color']);
    expect(partStyleControls(design('title', true), 'title')).toEqual(['color', 'columnGap', ...MULTICOL_PROPS]);
  });

  it('takes them in custom CSS, so detaching can write them after a columns shorthand', () => {
    for (const decl of ['column-width: 20rem', 'column-span: all', 'column-rule-style: solid'])
      expect(validateStyleValue('customCss', decl), decl).toBeNull();
  });

  it('offers them on the Container of a Section written in code, which its code stacks', () => {
    const section = {
      kind: 'code',
      owner: 'theme',
      componentId: 'layout.section',
      slots: { content: { label: 'Content' } },
      parts: { container: { nodeId: 'container', label: 'Container', styleControls: ['maxWidth', 'layout', 'gap'] } }
    } as unknown as ComponentDefinition;
    expect(partStyleControls(section, 'container')).toEqual(expect.arrayContaining([...MULTICOL_PROPS, 'columnGap']));
    expect(columnLayoutPart(section)?.controls).toEqual(expect.arrayContaining([...MULTICOL_PROPS]));
    expect(partStacksInCode(section, 'container')).toBe(true);
    const other = { ...section, componentId: 'content.text' } as ComponentDefinition;
    expect(partStyleControls(other, 'container')).not.toContain('columnCount');
    expect(partStacksInCode(other, 'container')).toBe(false);
  });

  it('keeps Multi-column closed in a short list until something in it is set', () => {
    const props = ['layout', 'columnCount', 'multicolSpan', 'paddingBlock', 'background'].map((id) => STYLE_PROP_MAP[id]);
    const groups = (set: string[]) => styleRowGroups(props, { relevant: () => true, setAnywhere: (id) => set.includes(id) });
    expect(groups([]).map((g) => g.g)).toEqual(['layout', 'spacing', 'multicol', 'appearance']);
    expect(groups([]).find((g) => g.g === 'multicol')).toMatchObject({ visible: [], hidden: 2 });
    expect(
      groups(['columnCount'])
        .find((g) => g.g === 'multicol')
        ?.visible.map((p) => p.id)
    ).toEqual(['columnCount']);
  });
});
