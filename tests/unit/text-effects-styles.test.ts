/**
 * Text decoration, text shadows, wrapping and truncation as style properties (#4525): text and links offer them,
 * states may change decoration and shadow, a value outside the grammar is refused and writes nothing, and a link cut
 * off with an ellipsis gets a box around its label for the ellipsis to reach.
 */
import { describe, expect, it } from 'vitest';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { LinkNode, ProjectState, StyleState, StyleValue, TextShadowValue } from '@shared/types';
import {
  isStateStyleProp,
  styleFallbackCss,
  styleSetFor,
  styleToCss,
  validateStyleValue,
  cssCovers,
  flattenStyles,
  canonicalStyleValue
} from '@shared/styles';
import { describeTextShadow } from '@shared/text-shadows';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { literalTokenUses } from '@engine/tokens';
import { naturalDisplay } from '@engine/design-styles';
import { generateProject, generateSiteCss } from '@generator/index';
import { SELECTION_ARGS } from '../../src/agent/selection';
import { DEFINITION_ARGS } from '../../src/agent/definition';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';

const EFFECTS = [
  'textDecorationLine',
  'textDecorationStyle',
  'textDecorationThickness',
  'textDecorationColor',
  'textDecorationSkipInk',
  'textShadow'
];
const WRAPPING = ['truncate', 'whiteSpace', 'wordBreak', 'overflowWrap'];
const STATES: StyleState[] = ['hover', 'focus', 'active', 'selected', 'groupHover', 'groupFocus'];

const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const home = (s: ProjectState) => s.pages[s.site.homePageId];
function withNodes(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  home(s).nodes.n_text = { id: 'n_text', kind: 'text', tag: 'p', text: 'A long line' } as never;
  home(s).nodes.n_link = { id: 'n_link', kind: 'link', label: 'Read the whole story', appearance: 'primary' } as unknown as LinkNode;
  home(s).rootIds.push('n_text', 'n_link');
  return s;
}
function set(s: ProjectState, property: string, value: unknown, state?: string, nodeId = 'n_text'): ProjectState {
  const v = validateOperation({
    type: 'node.setStyle',
    owner: owner(s),
    nodeId,
    scope: 'base',
    ...(state ? { state } : {}),
    property,
    value
  });
  if (!v.ok) throw new Error(v.message);
  return applyOperations(s, [v.op as EditOperation]).state;
}

const shadows: TextShadowValue = {
  shadows: [
    { x: '0px', y: '1px', blur: '2px', color: 'var(--so-color-text)' },
    { x: '0px', y: '0px', blur: '12px', color: 'rgb(0 0 0 / 0.4)', hidden: true },
    { x: '-2px', y: '2px', blur: '0', color: 'red' }
  ]
};

describe('text decoration, shadow and wrapping styles', () => {
  it('keep a rich text its wrapping, and trim every part of a shadow', () => {
    expect(styleSetFor({ kind: 'text', rich: true })).toEqual(expect.arrayContaining(['whiteSpace', 'wordBreak', 'overflowWrap']));
    expect(canonicalStyleValue({ shadows: [{ x: ' 1px ', y: ' 2px ', blur: ' 3px ', color: ' red ' }] })).toEqual({
      shadows: [{ x: '1px', y: '2px', blur: '3px', color: 'red' }]
    });
    expect(validateStyleValue('textShadow', { shadows: [{ x: '501px', y: '0', blur: '0', color: 'red', hidden: true }] })).toBeTruthy();
    expect(cssCovers('text-decoration', 'text-decoration-color')).toBe(true);
    expect(cssCovers('text-decoration', 'text-decoration-thickness')).toBe(true);
    // Named like a longhand, but a word-breaking property: never undone by overflow.
    expect(cssCovers('overflow', 'overflow-wrap')).toBe(false);
    expect(cssCovers('overflow', 'overflow-x')).toBe(true);
  });

  it('paste a shadow list whole, and save one for a state', () => {
    const s = set(withNodes(), 'textShadow', shadows, 'hover');
    expect(home(s).nodes.n_text).toMatchObject({ styles: { 'base:hover': { textShadow: shadows } } });
    const resting = set(withNodes(), 'textShadow', shadows);
    const copy = captureStyle(resting, { owner: owner(resting), instancePath: [], nodeId: 'n_text' })!;
    const plan = planStylePaste(resting, copy, { owner: owner(resting), instancePath: [], nodeId: 'n_link' }, 'every');
    expect(plan.operations).toContainEqual(expect.objectContaining({ property: 'textShadow', value: shadows }));
  });

  it('let a stronger layer win over what writes the same CSS when layers are folded into one rule', () => {
    const fold = (under: Record<string, StyleValue>, over: Record<string, StyleValue>) =>
      flattenStyles([
        { styles: { base: under }, strength: 0 },
        { styles: { base: over }, strength: 1 }
      ]).base;
    expect(fold({ whiteSpace: 'normal' }, { truncate: 'ellipsis' })).toEqual({ truncate: 'ellipsis' });
    expect(fold({ textDecorationLine: 'overline' }, { underlineReveal: 'shown' })).toEqual({ underlineReveal: 'shown' });
  });

  it("follow a component's colour property in a decoration", () => {
    expect(styleToCss('textDecorationColor', 'var(--_so-prop-accent)')).toEqual(['text-decoration-color: var(--_so-prop-accent)']);
  });

  it("write a link's decoration again over the theme's own hover", () => {
    let s = set(withNodes(), 'textDecorationColor', 'red', 'hover', 'n_link');
    s = set(s, 'textDecorationThickness', '4px', undefined, 'n_link');
    const css = generateSiteCss(s);
    expect(css).toMatch(/:is\(a, button\)\.so-link:where\(:hover\)[^{]*\{\s*text-decoration-color: red;/);
    expect(css).toMatch(/:is\(a, button\)\.so-plain-link:where\(:hover\)[^{]*\{\s*text-decoration-thickness: 4px;/);
  });

  it('are offered on text and links, with truncation left off rich text', () => {
    for (const node of [{ kind: 'text' }, { kind: 'link' }])
      for (const prop of [...EFFECTS, ...WRAPPING]) expect(styleSetFor(node), `${node.kind} ${prop}`).toContain(prop);
    expect(styleSetFor({ kind: 'text', rich: true })).not.toContain('truncate');
    expect(styleSetFor({ kind: 'text', rich: true })).toContain('textShadow');
    for (const kind of ['element', 'image', 'icon']) expect(styleSetFor({ kind })).not.toContain('textShadow');
  });

  it('let every state change decoration and shadow, and none change wrapping', () => {
    for (const state of STATES) {
      for (const prop of EFFECTS) expect(isStateStyleProp(prop, state), `${prop} ${state}`).toBe(true);
      for (const prop of WRAPPING) expect(isStateStyleProp(prop, state), `${prop} ${state}`).toBe(false);
    }
  });

  it('write standard declarations', () => {
    expect(styleToCss('textDecorationLine', 'underline line-through')).toEqual(['text-decoration-line: underline line-through']);
    expect(styleToCss('textDecorationStyle', 'wavy')).toEqual(['text-decoration-style: wavy']);
    expect(styleToCss('textDecorationThickness', 'from-font')).toEqual(['text-decoration-thickness: from-font']);
    expect(styleToCss('textDecorationThickness', '10%')).toEqual(['text-decoration-thickness: 10%']);
    expect(styleToCss('textDecorationColor', { token: 'color.brand' })).toEqual(['text-decoration-color: var(--so-color-brand)']);
    expect(styleToCss('textDecorationSkipInk', 'none')).toEqual(['text-decoration-skip-ink: none']);
    expect(styleToCss('whiteSpace', 'pre-wrap')).toEqual(['white-space: pre-wrap']);
    expect(styleToCss('wordBreak', 'keep-all')).toEqual(['word-break: keep-all']);
    expect(styleToCss('overflowWrap', 'anywhere')).toEqual(['overflow-wrap: anywhere']);
    expect(styleToCss('truncate', 'ellipsis')).toEqual(['white-space: nowrap', 'overflow: hidden', 'text-overflow: ellipsis']);
    expect(styleToCss('truncate', 'none')).toEqual(['white-space: normal', 'overflow: visible', 'text-overflow: clip']);
    // Beneath every rule that names the element: an inline link gets a box to clip in, and Max width still wins.
    expect(styleFallbackCss('truncate', 'ellipsis')).toEqual(['display: flow-root', 'max-width: 100%']);
    expect(styleFallbackCss('truncate', ' ellipsis ')).toEqual(['display: flow-root', 'max-width: 100%']);
    expect(styleFallbackCss('truncate', 'none')).toEqual([]);
  });

  it('write shadows in order, leaving hidden ones out and writing none when nothing shows', () => {
    expect(styleToCss('textShadow', shadows)).toEqual(['text-shadow: 0px 1px 2px var(--so-color-text), -2px 2px 0 red']);
    expect(styleToCss('textShadow', { shadows: [{ ...shadows.shadows[1] }] })).toEqual(['text-shadow: none']);
    expect(styleToCss('textShadow', { shadows: [] })).toEqual(['text-shadow: none']);
    expect(describeTextShadow(shadows)).toBe('0px 1px 2px var(--so-color-text), 0px 0px 12px rgb(0 0 0 / 0.4) (hidden), -2px 2px 0 red');
    expect(canonicalStyleValue({ shadows: [{ color: ' red ', blur: '1px', y: '0', x: '0', hidden: false }] })).toEqual({
      shadows: [{ x: '0', y: '0', blur: '1px', color: 'red' }]
    });
  });

  it('refuse values outside their grammar, and write nothing for them', () => {
    const bad: Array<[string, unknown]> = [
      ['textDecorationLine', 'blink'],
      ['textDecorationThickness', '-1px'],
      ['textDecorationThickness', '2px 2px'],
      ['textDecorationThickness', '200%'],
      ['textDecorationColor', 'red; color: blue'],
      ['whiteSpace', 'nowrap !important'],
      ['truncate', 'clip'],
      ['textShadow', '0 0 4px red'],
      ['textShadow', { shadows: [{ x: '0', y: '0', blur: '-1px', color: 'red' }] }],
      ['textShadow', { shadows: [{ x: '0', y: '0', blur: '1px', color: 'url(x)' }] }],
      ['textShadow', { shadows: [{ x: '0', y: '0', blur: '1px', color: 'red', spread: '1px' }] }],
      ['textShadow', { shadows: Array.from({ length: 9 }, () => shadows.shadows[0]) }]
    ];
    for (const [prop, value] of bad) {
      expect(validateStyleValue(prop, value as StyleValue), `${prop} ${JSON.stringify(value)}`).toBeTruthy();
      expect(styleToCss(prop, value as StyleValue), `${prop} ${JSON.stringify(value)}`).toEqual([]);
    }
  });

  it('count site colours a shadow or decoration follows, and refuse ones the site lacks', () => {
    const missing = { shadows: [{ x: '0', y: '0', blur: '1px', color: 'var(--so-color-nope)' }] };
    expect(() => set(withNodes(), 'textShadow', missing)).toThrow(/not one of the site's colors/);
    expect(() => set(withNodes(), 'textDecorationColor', 'var(--so-color-nope)')).toThrow(/not one of the site's colors/);
    const hidden = { shadows: [{ x: '0', y: '0', blur: '1px', color: 'var(--so-color-text)', hidden: true }] };
    const s = set(withNodes(), 'textShadow', hidden);
    expect(literalTokenUses(s, 'color.text').length).toBeGreaterThan(literalTokenUses(withNodes(), 'color.text').length);
    const copy = captureStyle(s, { owner: owner(s), instancePath: [], nodeId: 'n_text' })!;
    (copy.sets[0].styles.base!.textShadow as TextShadowValue).shadows = missing.shadows;
    expect(planStylePaste(s, copy, { owner: owner(s), instancePath: [], nodeId: 'n_link' }, 'every').operations).toEqual([]);
  });

  it('are values the assistant tools accept', () => {
    const args = { scope: 'base', styles: [{ property: 'textShadow', value: shadows }] };
    expect(SELECTION_ARGS.style_selected_element.safeParse(args).success).toBe(true);
    expect(DEFINITION_ARGS.style_definition_element.safeParse(args).success).toBe(true);
  });

  it('reach the stylesheet at rest and in a state', () => {
    let s = set(withNodes(), 'textShadow', shadows);
    s = set(s, 'textDecorationLine', 'underline', 'hover');
    const css = generateSiteCss(s);
    expect(css).toMatch(/\{[^}]*text-shadow: 0px 1px 2px var\(--so-color-text\), -2px 2px 0 red;/);
    expect(css).toMatch(/:where\(:hover\)[^{]*\{\s*text-decoration-line: underline;/);
  });

  it('write a line asked for after the drawn underline that would turn it off', () => {
    let s = set(withNodes(), 'textDecorationLine', 'line-through', undefined, 'n_link');
    s = set(s, 'underlineReveal', 'shown', undefined, 'n_link');
    const css = generateSiteCss(s);
    expect(css).toMatch(/text-decoration-line: none;[^}]*text-decoration-line: line-through;/);
  });

  it('know the text-decoration shorthand leaves skipping alone', () => {
    expect(cssCovers('text-decoration', 'text-decoration-line')).toBe(true);
    expect(cssCovers('text-decoration', 'text-decoration-skip-ink')).toBe(false);
  });

  it('generate a project whose hand-edited truncation is not text', () => {
    const s = withNodes();
    home(s).nodes.n_link.styles = { base: { truncate: { toString: null } as unknown as StyleValue } };
    expect(() => generateProject(s)).not.toThrow();
  });

  it("keep a custom shorthand's say over the theme's hover", () => {
    let s = set(withNodes(), 'textDecorationLine', 'underline', undefined, 'n_link');
    s = set(s, 'customCss', 'text-decoration: none', undefined, 'n_link');
    expect(generateSiteCss(s)).toMatch(
      /so-plain-link:where\(:hover\)[^{]*\{[^}]*text-decoration-line: underline;\s*text-decoration: none;/
    );
  });

  it("write a text link's line and style again too, so a copied shorthand does not reset them on hover", () => {
    let s = set(withNodes(), 'customCss', 'text-decoration: underline', undefined, 'n_link');
    s = set(s, 'textDecorationStyle', 'wavy', 'hover', 'n_link');
    expect(generateSiteCss(s)).toMatch(/\.so-link:where\(:hover\)[^{]*\{\s*text-decoration-style: wavy;/);
  });

  it('show a hidden text link that is cut off as a box, not inline', () => {
    const link = { kind: 'link', appearance: 'link', styles: {} } as unknown as LinkNode;
    expect(naturalDisplay(link)).toBe('inline');
    expect(naturalDisplay({ ...link, styles: { base: { truncate: 'ellipsis' } } })).toBe('flow-root');
  });

  it('box the label of links once the site cuts any text off', () => {
    const pageOf = (s: ProjectState) =>
      [...generateProject(s)].find(([path, text]) => path.endsWith('+page.svelte') && text.includes('Read the whole'))![1];
    expect(pageOf(withNodes())).not.toContain('so-link__label');
    expect(pageOf(set(withNodes(), 'truncate', 'ellipsis', undefined, 'n_link'))).toContain(
      'class="so-link__label" style="flex-shrink:999;min-width:0;overflow:inherit;text-overflow:inherit"'
    );
  });
});
