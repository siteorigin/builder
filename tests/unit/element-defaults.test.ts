/**
 * The site's default styles for its headings, paragraphs, links and buttons (#5386): kept in tokens.json, changed one
 * element at a time, written into theme.css after the theme's base styles, and followed by the headings and paragraphs
 * inserted while their tag has a text style of the site's.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementDefaults, OwnerRef, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { generateProject, themeCss } from '@generator/index';
import { definitionRules, emitRules, generateComponentsCss, generateSiteCss } from '@generator/style-rules';
import { validateOperation } from '@shared/ops';
import { brandParts } from '../../src/main/runtime/component-thumbs';
import { applyStylePreset, captureStylePreset } from '@engine/style-preset';
import { readPresetStyles } from '@shared/style-preset';
import { tokenUsePlaces } from '@engine/tokens';
import { contrastPlace, paletteContrastDiagnostics } from '@pipeline/accessibility';
import { elementContrastPairs } from '@shared/element-defaults';
import type { ContrastPair } from '@shared/contrast';
import { effectiveTokens } from '@engine/effective-tokens';
import { describeOps } from '@agent/report';
import { componentStructure } from '@agent/context';
import { withoutStartStyles } from '@shared/start-styles';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { tokenUsage } from '../../src/renderer/src/lib/project-worker/queries/token-uses';
import { projectDesign } from './fixtures/packs';

const SECTION = 'n_section01';
const THEME_CSS = 'src/lib/siteorigin/styles/theme.css';
/** A page element's own rule, from whichever stylesheet the site writes it in (site.css, or its page's own). */
const pageRule = (st: ProjectState, nodeId: string) => {
  const re = new RegExp(`\\.so-n-${nodeId} \\{[^}]*\\}`);
  for (const [path, text] of generateProject(st))
    if (path.endsWith('.css') && typeof text === 'string' && re.test(text)) return re.exec(text)![0];
  return '';
};

function blank(): { s: ProjectState; owner: OwnerRef } {
  const s = createStarterState('blank', 'Defaults', false, 'foundation');
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  return {
    s: applyOperations(s, [{ type: 'node.insert', newNodeId: SECTION, owner, parentId: null, componentId: 'layout.section' }]).state,
    owner
  };
}
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const set = (tag: string, patch: Record<string, unknown> | null) =>
  ({ type: 'token.setElementDefault', tag, patch }) as unknown as EditOperation;
const refused = (s: ProjectState, op: EditOperation) => {
  try {
    applyOperations(s, [op]);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

describe('the site defaults for its elements', () => {
  it('keeps each element its own fields, merges changes and drops what goes back to the theme', () => {
    let { s } = blank();
    s = apply(s, [set('h2', { textStyle: { token: 'text.h3' } })]);
    s = apply(s, [set('h2', { color: { token: 'color.brand' } })]);
    expect(s.tokens.elementDefaults).toEqual({ h2: { textStyle: { token: 'text.h3' }, color: { token: 'color.brand' } } });
    s = apply(s, [set('a', { underline: 'hover', focus: 'strong' }), set('button', { focus: 'strong' })]);
    expect(s.tokens.elementDefaults?.a).toEqual({ underline: 'hover', focus: 'strong' });
    // A field set to null goes back to the theme's; an element left with nothing goes, and so does the map.
    s = apply(s, [set('h2', { textStyle: null })]);
    expect(s.tokens.elementDefaults?.h2).toEqual({ color: { token: 'color.brand' } });
    s = apply(s, [set('h2', null), set('a', { underline: null, focus: null })]);
    expect(s.tokens.elementDefaults).toEqual({ button: { focus: 'strong' } });
    s = apply(s, [set('button', null)]);
    expect(s.tokens.elementDefaults).toBeUndefined();
  });

  it('refuses a field the element does not take, a style of the wrong kind or one the site lacks', () => {
    const { s } = blank();
    expect(refused(s, set('h2', { underline: 'always' }))).toMatch(/Heading 2 take text style, color/);
    expect(refused(s, set('button', { color: { token: 'color.brand' } }))).toMatch(/Buttons take focus ring/);
    expect(refused(s, set('p', { textStyle: { token: 'color.brand' } }))).toMatch(/text styles/);
    expect(refused(s, set('p', { color: { token: 'color.nope' } }))).toMatch(/colors/);
    // The schema itself keeps to the elements and fields it knows.
    expect(validateOperation({ type: 'token.setElementDefault', tag: 'div', patch: null }).ok).toBe(false);
    expect(validateOperation({ type: 'token.setElementDefault', tag: 'p', patch: { fontSize: '2rem' } }).ok).toBe(false);
    expect(validateOperation({ type: 'token.setElementDefault', tag: 'a', patch: { underline: 'none' } }).ok).toBe(false);
    expect(validateOperation({ type: 'token.setElementDefault', tag: 'a', patch: { focus: 'none' } }).ok).toBe(false);
  });

  it('is one change, undone in one step, and gone with the site styles put back to the theme', () => {
    const { s } = blank();
    const r = applyOperations(s, [set('p', { textStyle: { token: 'text.lead' }, color: { token: 'color.muted' } })]);
    expect(r.state.tokens.elementDefaults?.p).toBeDefined();
    expect(s.tokens.elementDefaults).toBeUndefined();
    expect(apply(r.state, [{ type: 'token.resetAll' }]).tokens.elementDefaults).toBeUndefined();
  });

  it("writes them into theme.css after the theme's own, under every element's own class, and nothing while there are none", () => {
    let { s } = blank();
    const base = getTheme(s.site.themeId).baseCss;
    expect(generateProject(s).get(THEME_CSS)).toBe(base);
    s = apply(s, [
      set('h2', { textStyle: { token: 'text.h3' }, color: { token: 'color.brand' } }),
      set('h5', { textStyle: { token: 'text.h3' } }),
      set('p', { color: { token: 'color.muted' } }),
      set('a', { color: { token: 'color.accent' }, underline: 'hover', focus: 'strong' }),
      set('button', { focus: 'strong' })
    ]);
    const css = generateProject(s).get(THEME_CSS)!;
    expect(css.startsWith(base)).toBe(true);
    const own = css.slice(base.length);
    // Headings and paragraphs: the bare tag, outside rich text or placed in it; rich text's own headings take the text
    // style, its paragraphs follow at no weight.
    expect(own).toContain(
      'h2:where(:not(.so-rich *), [class]) {\n\tfont-family: var(--so-text-h3-family);\n\tfont-size: var(--so-text-h3-size);'
    );
    // A heading's or paragraph's colour: the one an element around it hands down first, then a dark section's.
    expect(own).toContain('\tcolor: var(--so-own-ink, var(--so-surface-ink, var(--so-color-brand)));\n}');
    // Rich text's own headings only (they have no class): a heading placed in rich text keeps its own class's styles.
    for (const tag of ['h2', 'h5'])
      expect(own).toMatch(
        new RegExp(`\\.so-rich ${tag}:where\\(:not\\(\\[class\\]\\)\\) \\{\\n\\tfont-family: var\\(--so-text-h3-family\\);[^}]*\\}`)
      );
    expect(own).not.toMatch(/\.so-rich h2:where[^{]*\{[^}]*color:/);
    expect(own).toContain(':where(.so-rich) h2 {\n\tcolor: var(--so-own-ink, var(--so-surface-ink, var(--so-color-brand)));\n}');
    expect(own).toContain('p:where(:not(.so-rich *)) {\n\tcolor: var(--so-own-ink, var(--so-surface-ink, var(--so-color-muted)));\n}');
    expect(own).toContain(':where(.so-rich) {\n\tcolor: var(--so-own-ink, var(--so-surface-ink, var(--so-color-muted)));\n}');
    // Links: Builder's text links take the colour; a rich text's keep the colour of their words. Only a link standing
    // on its own loses its underline at rest; one in running text keeps it.
    expect(own).toContain('.so-link {\n\tcolor: var(--so-surface-ink, var(--so-color-accent));\n}');
    expect(own).toContain(
      ".so-link:where(.so-placed-link):where(:not(.so-rich *, p *, span *, :is(span, small, strong, cite) + *, :has(+ :is(span, small, strong, cite)))):where(:not([aria-selected='true'], [aria-pressed='true'])) {\n\ttext-decoration-line: none;\n}"
    );
    expect(own).toContain(
      '.so-link:where(.so-placed-link):where(:not(.so-rich *, p *, span *, :is(span, small, strong, cite) + *, :has(+ :is(span, small, strong, cite)))):where(:hover, :focus-visible) {\n\ttext-decoration-line: underline;\n}'
    );
    expect(own).not.toMatch(/\.so-rich a[^{]*\{[^}]*text-decoration-line: none/);
    expect(own.match(/text-decoration-line:\s*none/gi)).toHaveLength(1);
    // The underline under the pointer and focus comes after the rule taking it away at rest, which it ties.
    expect(own.search(/text-decoration-line:\s*none/)).toBeLessThan(
      own.search(/:where\(:hover, :focus-visible\) \{\n\ttext-decoration-line: underline/)
    );
    expect(own).not.toMatch(/text-decoration\s*:\s*none/i);
    // Focus: only the ring's width, never its colour or style, so no ring is taken away.
    expect(own).toContain(':where(.so-link, .so-rich a, .so-btn, button):focus-visible {\n\toutline-width: 3px;\n}');
    expect(own).not.toMatch(/outline(-style)?:\s*none|outline:\s*0/);
    // A bare anchor (the header's navigation, a logo) keeps the theme's look.
    expect(own).not.toMatch(/(^|\n)a[\s,{:]/);
    // The preview, the export and the component pictures read the one stylesheet.
    expect(themeCss(s)).toBe(css);
    expect(brandParts(s).baseCss).toBe(css);
    expect(generateProject(s, { instrument: true }).get(THEME_CSS)).toBe(css);
  });

  it('writes nothing for a value a hand edit left, or a style the site no longer has', () => {
    const { s } = blank();
    const base = getTheme(s.site.themeId).baseCss;
    const edited = structuredClone(s);
    edited.tokens.elementDefaults = {
      h2: { textStyle: { token: 'text.gone' }, color: 'red; } body { display: none' as never },
      p: { underline: 'always', color: { token: 'color.brand', extra: 1 } as never },
      a: { color: { token: 'color.brand}' } as never, focus: 'none' as never },
      div: { color: { token: 'color.brand' } }
    } as unknown as ElementDefaults;
    expect(generateProject(edited).get(THEME_CSS)).toBe(base);
    // A good field beside bad ones is still written.
    edited.tokens.elementDefaults!.h3 = { color: { token: 'color.brand' } };
    const own = generateProject(edited).get(THEME_CSS)!.slice(base.length);
    expect(own).toContain(
      'h3:where(:not(.so-rich *), [class]) {\n\tcolor: var(--so-own-ink, var(--so-surface-ink, var(--so-color-brand)));\n}'
    );
    expect(own).not.toMatch(/display: none|color\.gone|text-gone|\bdiv\b/);
  });

  it('marks the text links the site places itself, the only ones Links may leave without an underline at rest', () => {
    const { s } = blank();
    const home = s.pages[s.site.homePageId];
    const link = (id: string, appearance: string) => ({
      id,
      kind: 'link',
      link: { type: 'none', target: '' },
      label: 'Read more',
      appearance
    });
    Object.assign(home.nodes, {
      n_more: link('n_more', 'link'),
      n_call: link('n_call', 'primary'),
      n_bare: link('n_bare', ''),
      n_odd: link('n_odd', 'ghost'),
      n_plain: link('n_plain', 'plain')
    });
    home.rootIds.push('n_more', 'n_call', 'n_bare', 'n_odd', 'n_plain');
    const files = [...generateProject(s)].filter(([path, text]) => path.endsWith('.svelte') && typeof text === 'string');
    const tagOf = (id: string) =>
      files.map(([, text]) => new RegExp(`<SoLink[^>]*so-n-${id}[^>]*>`).exec(text as string)?.[0]).find(Boolean);
    expect(tagOf('n_more')).toContain('so-placed-link');
    expect(tagOf('n_call')).toBeDefined();
    expect(tagOf('n_call')).not.toContain('so-placed-link');
    // The runtime draws an appearance it doesn't know, an empty one left by a detached design too, as a text link.
    expect(tagOf('n_bare')).toContain('so-placed-link');
    expect(tagOf('n_odd')).toContain('so-placed-link');
    expect(tagOf('n_plain')).toBeDefined();
    expect(tagOf('n_plain')).not.toContain('so-placed-link');
    // A code component's own links, the runtime's rich text and tables among them, never carry it.
    for (const [path, text] of files) if (!/\/routes\//.test(path)) expect(text, path).not.toContain('so-placed-link');
  });

  it('underlines every text link when Links says always, and hands an element’s own colour down only while a heading or paragraph has one', () => {
    const { s, owner } = blank();
    const always = apply(s, [set('a', { underline: 'always' })]);
    const own = themeCss(always).slice(getTheme(s.site.themeId).baseCss.length);
    expect(own).toContain('.so-link {\n\ttext-decoration-line: underline;\n}');
    expect(own).toContain('.so-rich a {\n\ttext-decoration-line: underline;\n}');
    // A box its author coloured hands its colour to what it holds, so a site colour never overrides it there.
    const boxed = apply(s, [
      { type: 'node.insert', owner, parentId: SECTION, slot: 'content', primitive: 'container', newNodeId: 'n_box' },
      { type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', property: 'color', value: { token: 'color.on-inverse' } }
    ]);
    const box = (st: ProjectState) => pageRule(st, 'n_box');
    expect(box(boxed)).toContain('color: var(--so-color-on-inverse);');
    expect(box(boxed)).not.toContain('--so-own-ink');
    expect(box(apply(boxed, [set('a', { color: { token: 'color.brand' } })]))).not.toContain('--so-own-ink');
    const colored = apply(boxed, [set('h3', { color: { token: 'color.brand' } })]);
    expect(box(colored)).toContain('\tcolor: var(--so-color-on-inverse);\n\t--so-own-ink: currentColor;');
    // A colour its custom CSS gives it hands its colour down too.
    const custom = apply(colored, [
      { type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', property: 'color', value: null },
      { type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', property: 'customCss', value: 'color: white;' }
    ]);
    expect(box(custom)).toMatch(/color: white;\n\t--so-own-ink: currentColor;/);
    // A colour it takes only under the pointer hands that down too, in its own state rule.
    const hovered = apply(boxed, [
      set('h3', { color: { token: 'color.brand' } }),
      { type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', property: 'color', value: null },
      { type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', state: 'hover', property: 'color', value: { token: 'color.accent' } }
    ] as EditOperation[]);
    const hoverRule = [...generateProject(hovered).entries()]
      .filter(([path]) => path.endsWith('.css'))
      .map(([, text]) => /[^{}]*so-n-n_box[^{}]*hover[^{}]*\{[^}]*\}/.exec(String(text))?.[0])
      .find(Boolean);
    expect(hoverRule).toMatch(/color: var\(--so-color-accent\);\s*--so-own-ink: currentColor;/);
    // A colour default linked to a style the site no longer has draws nothing, and so hands nothing down.
    const dangling = structuredClone(boxed);
    dangling.tokens.elementDefaults = { h3: { color: { token: 'color.gone' } } } as unknown as ElementDefaults;
    expect(box(dangling)).not.toContain('--so-own-ink');
  });

  it('writes the colour handoff into code converted from a design, whatever the site’s defaults are then', () => {
    let s = createStarterState('blank', 'Defaults', false, 'foundation');
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const design = projectDesign(s, {
      componentId: 'project.panel',
      name: 'Panel',
      properties: {},
      slots: { content: { label: 'Content' } },
      parts: { root: { nodeId: 'root', label: 'Panel', styleControls: ['background'] } },
      build: (b) => b.el('root', 'div', { name: 'Panel' }, [b.slot('content-slot', 'content', { name: 'Content' })])
    });
    design.tree!.nodes.root.styles = { base: { color: '#ffffff', background: '#111111' } };
    s = apply(s, [{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: design.id } as EditOperation]);
    expect(s.tokens.elementDefaults).toBeUndefined();
    // The design's own rule hands nothing down while the site has no colour defaults ...
    expect(generateProject(s).get('src/lib/siteorigin/styles/components.css')).not.toContain('--so-own-ink');
    // ... but code converted from it keeps its colour for what it holds once the site gives paragraphs one.
    const converted = applyOperations(s, [{ type: 'component.convertToCode', owner, nodeId: s.pages[owner.id].rootIds[0] }]);
    const code = converted.state.components[converted.results[0].definitionId as string];
    expect(code.source).toMatch(/color: #ffffff;\s*--so-own-ink: currentColor;/);
  });

  it('lets a heading or paragraph inserted while its tag has a site text style follow it, and keeps the theme style otherwise', () => {
    const { s: s0, owner } = blank();
    const insert = (s: ProjectState, primitive: 'heading' | 'paragraph' | 'richtext', id: string) =>
      apply(s, [{ type: 'node.insert', owner, parentId: SECTION, slot: 'content', primitive, newNodeId: id }]);
    const node = (s: ProjectState, id: string) => s.pages[s.site.homePageId].nodes[id];
    // No default: the theme's text style, as before.
    let s = insert(insert(insert(s0, 'heading', 'n_h_before'), 'paragraph', 'n_p_before'), 'richtext', 'n_r_before');
    expect(node(s, 'n_h_before').styles?.base?.textStyle).toEqual({ token: 'text.h2' });
    expect(node(s, 'n_p_before').styles?.base?.textStyle).toEqual({ token: 'text.body' });
    expect(node(s, 'n_r_before').styles?.base?.textStyle).toEqual({ token: 'text.body' });
    // A colour of the site's alone leaves the text style as it was.
    s = insert(apply(s, [set('h2', { color: { token: 'color.brand' } })]), 'heading', 'n_h_colour');
    expect(node(s, 'n_h_colour').styles?.base?.textStyle).toEqual({ token: 'text.h2' });
    // A text style of the site's: the new heading and paragraph carry none of their own, nor start with one.
    s = apply(s, [set('h2', { textStyle: { token: 'text.h3' } }), set('p', { textStyle: { token: 'text.lead' } })]);
    s = insert(insert(insert(s, 'heading', 'n_h_after'), 'paragraph', 'n_p_after'), 'richtext', 'n_r_after');
    // Rich text is paragraphs: it follows the paragraph default too.
    for (const id of ['n_h_after', 'n_p_after', 'n_r_after']) {
      expect(node(s, id).styles?.base?.textStyle, id).toBeUndefined();
      expect(node(s, id).startStyles?.base?.textStyle, id).toBeUndefined();
      // Nothing empty is left behind where the text style was.
      expect(node(s, id).styles?.base ?? null, id).toBeNull();
    }
    // Those inserted before keep theirs: the site's default reaches what has no text style of its own.
    expect(node(s, 'n_h_before').styles?.base?.textStyle).toEqual({ token: 'text.h2' });
    const css = generateProject(s).get(THEME_CSS)!;
    expect(css).toContain('h2:where(:not(.so-rich *), [class]) {\n\tfont-family: var(--so-text-h3-family);');
  });

  it('gives a heading with no text style its level’s theme style where the site gives its tag none, under its presets and own styles', () => {
    const { s: s0, owner } = blank();
    const insert = (s: ProjectState, primitive: 'heading' | 'paragraph' | 'richtext', id: string) =>
      apply(s, [{ type: 'node.insert', owner, parentId: SECTION, slot: 'content', primitive, newNodeId: id }]);
    const node = (s: ProjectState, id: string) => s.pages[s.site.homePageId].nodes[id];
    const marked = (s: ProjectState, id: string) => (node(s, id) as TextNode).followsDefault;
    // The rule a node's own class takes a theme heading style from, and where it stands in the stylesheet.
    const fallback = (css: string, id: string) =>
      css.match(new RegExp(`\\.so-n-${id} \\{\\n\\tfont-family: var\\(--so-text-(h\\d)-family\\)`))?.[1];
    const at = (css: string, id: string, decl: string) => css.indexOf(`.so-n-${id} {\n\t${decl}`);
    let s = insert(s0, 'heading', 'n_kept');
    // One whose author took its text style off keeps the theme's look for a bare heading.
    s = apply(s, [{ type: 'node.setStyle', owner, nodeId: 'n_kept', scope: 'base', property: 'textStyle', value: null } as EditOperation]);
    s = apply(s, [
      set('h2', { textStyle: { token: 'text.h3' } }),
      set('h5', { textStyle: { token: 'text.h3' } }),
      set('p', { textStyle: { token: 'text.lead' } })
    ]);
    for (const id of ['n_h', 'n_h5', 'n_up', 'n_sized', 'n_whole', 'n_unmarked', 'n_given']) s = insert(s, 'heading', id);
    s = insert(insert(insert(s, 'paragraph', 'n_p'), 'richtext', 'n_r'), 'paragraph', 'n_pp');
    for (const id of ['n_h', 'n_p', 'n_r']) expect(marked(s, id), id).toBe(true);
    expect(marked(s, 'n_kept')).toBeUndefined();
    // One that starts with a text style of its own after all (a pasted heading, a card's) doesn't follow; a colour of its
    // own leaves it following.
    const started = (id: string, styles: Record<string, unknown>) =>
      ({
        type: 'node.insert',
        owner,
        parentId: SECTION,
        slot: 'content',
        primitive: 'heading',
        newNodeId: id,
        startStyles: { base: styles }
      }) as EditOperation;
    s = apply(s, [started('n_started', { textStyle: { token: 'text.h4' } }), started('n_tinted', { color: { token: 'color.brand' } })]);
    expect(marked(s, 'n_started')).toBeUndefined();
    expect(marked(s, 'n_tinted')).toBe(true);
    s = apply(s, [
      { type: 'node.setContent', owner, nodeId: 'n_h5', field: 'tag', value: 'h5' } as EditOperation,
      { type: 'stylePreset.create', presetId: 'sp_sizedaaa', name: 'Big', styles: { fontSize: '24px' } } as EditOperation,
      {
        type: 'stylePreset.create',
        presetId: 'sp_wholeaaa',
        name: 'Display',
        styles: { textStyle: { token: 'text.display' } }
      } as EditOperation,
      { type: 'node.setStylePresets', owner, nodeId: 'n_sized', presetIds: ['sp_sizedaaa'] } as EditOperation,
      { type: 'node.setStylePresets', owner, nodeId: 'n_whole', presetIds: ['sp_wholeaaa'] } as EditOperation,
      {
        type: 'node.setStyle',
        owner,
        nodeId: 'n_given',
        scope: 'base',
        property: 'textStyle',
        value: { token: 'text.display' }
      } as EditOperation
    ]);
    // A bare heading that never followed a default (one a design built whole has) keeps the theme's bare look.
    delete (node(s, 'n_unmarked') as TextNode).followsDefault;
    let css = generateSiteCss(s);
    for (const id of ['n_h', 'n_h5', 'n_kept']) expect(fallback(css, id), id).toBeUndefined();
    // Heading 2's goes: its headings take the theme's Heading 2, as one inserted now does, and none of them changes.
    s = apply(s, [set('h2', { textStyle: null })]);
    css = generateSiteCss(s);
    expect(fallback(css, 'n_h')).toBe('h2');
    expect(node(s, 'n_h').styles?.base?.textStyle).toBeUndefined();
    expect(fallback(css, 'n_h5')).toBeUndefined();
    // One given a text style of its own shows that alone.
    for (const id of ['n_kept', 'n_unmarked', 'n_given']) expect(fallback(css, id), id).toBeUndefined();
    expect(fallback(css, 'n_tinted')).toBe('h2');
    // A preset's size, or its whole text style, comes after and wins.
    expect(fallback(css, 'n_sized')).toBe('h2');
    expect(at(css, 'n_sized', 'font-family: var(--so-text-h2-family)')).toBeLessThan(at(css, 'n_sized', 'font-size: 24px'));
    expect(at(css, 'n_whole', 'font-family: var(--so-text-h2-family)')).toBeLessThan(
      at(css, 'n_whole', 'font-family: var(--so-text-display-family)')
    );
    // Moved to another level, the theme's for that level; a following paragraph made a heading, too.
    s = apply(s, [
      { type: 'node.setContent', owner, nodeId: 'n_up', field: 'tag', value: 'h1' } as EditOperation,
      { type: 'node.setContent', owner, nodeId: 'n_pp', field: 'tag', value: 'h3' } as EditOperation
    ]);
    css = generateSiteCss(s);
    expect(fallback(css, 'n_up')).toBe('h1');
    expect(fallback(css, 'n_pp')).toBe('h3');
    // Reset all: a level the theme has no style for takes the nearest above it. Paragraphs and rich text without a style
    // of their own take the body text.
    s = apply(s, [{ type: 'token.resetAll' } as EditOperation]);
    css = generateSiteCss(s);
    expect(fallback(css, 'n_h5')).toBe('h4');
    for (const id of ['n_p', 'n_r', 'n_kept']) expect(fallback(css, id), id).toBeUndefined();
    // The site's style for the tag again: they follow it.
    s = apply(s, [set('h2', { textStyle: { token: 'text.h3' } })]);
    expect(fallback(generateSiteCss(s), 'n_h')).toBeUndefined();
  });

  it('gives the theme’s heading style to headings with none in the header, an entry layout and the site’s designs, never a theme’s design', () => {
    const { s: s0 } = blank();
    let s = apply(s0, [
      { type: 'collection.create', collectionId: 'posts' } as unknown as EditOperation,
      { type: 'component.create', definitionId: 'proj.promo-aaaaa', name: 'Promo' } as unknown as EditOperation,
      { type: 'component.create', definitionId: 'proj.theirs-aaaaa', name: 'Theirs' } as unknown as EditOperation,
      set('h2', { textStyle: { token: 'text.h3' } })
    ]);
    const layout = s.collections.posts.settings.template!;
    const into = (owner: OwnerRef, parentId: string | null, id: string) =>
      ({ type: 'node.insert', owner, parentId, primitive: 'heading', newNodeId: id }) as EditOperation;
    s = apply(s, [
      into({ kind: 'shell', id: 'header' } as OwnerRef, null, 'n_top'),
      into({ kind: 'template', id: 'posts' } as OwnerRef, layout.rootIds[0], 'n_entry'),
      into({ kind: 'component', id: 'proj.promo-aaaaa' } as OwnerRef, s.components['proj.promo-aaaaa'].tree!.rootIds[0], 'n_promo'),
      into({ kind: 'component', id: 'proj.theirs-aaaaa' } as OwnerRef, s.components['proj.theirs-aaaaa'].tree!.rootIds[0], 'n_theirs')
    ]);
    s.components['proj.theirs-aaaaa'].owner = 'theme';
    const page = { kind: 'page', id: s.site.homePageId } as OwnerRef;
    const promoDef = s.components['proj.promo-aaaaa'];
    const style = (token: string, css: string, id: string) =>
      new RegExp(`${id} \\{\\n\\tfont-family: var\\(--so-${token}-family\\)`).test(css);
    // Code converted from the design reads the site's style for Heading 2, which the site's rule for the tag sets on the
    // heading, before the theme's: it follows the site as it changes, as its colour does.
    const converted = (s: ProjectState) => emitRules(definitionRules(s, s.components['proj.promo-aaaaa'], true));
    const reads = [
      ':global(.so-proj-promo_aaaaa__n_promo) {',
      '\tfont-family: var(--so-el-h2-font-family, var(--so-text-h2-family));',
      '\tfont-size: var(--so-el-h2-font-size, var(--so-text-h2-size));',
      '\tline-height: var(--so-el-h2-line-height, var(--so-text-h2-line-height));',
      '\tfont-weight: var(--so-el-h2-font-weight, var(--so-text-h2-weight));'
    ].join('\n');
    expect(converted(s)).toContain(reads);
    expect(themeCss(s)).toContain('\t--so-el-h2-font-size: var(--so-text-h3-size,);');
    expect(themeCss(s)).toContain('\t--so-el-h2-text-transform: var(--so-text-h3-transform, none);');
    expect(promoDef.tree!.nodes.n_promo).toMatchObject({ followsDefault: true });
    // Placed on the page and detached, the heading still follows.
    s = apply(s, [
      {
        type: 'node.insert',
        owner: page,
        parentId: SECTION,
        slot: 'content',
        definitionId: 'proj.promo-aaaaa',
        newNodeId: 'n_place'
      } as EditOperation
    ]);
    s = apply(s, [{ type: 'component.detachInstance', owner: page, nodeId: 'n_place' } as unknown as EditOperation]);
    const detached = Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'text' && n.followsDefault && n.detachedFrom);
    expect(detached).toBeDefined();
    s = apply(s, [{ type: 'token.resetAll' } as EditOperation]);
    const site = generateSiteCss(s);
    const designs = generateComponentsCss(s);
    const h2 = (css: string, id: string) => style('text-h2', css, id);
    expect(h2(site, `so-n-${detached!.id}`)).toBe(true);
    expect(converted(s)).toContain(reads);
    expect(themeCss(s)).not.toContain('--so-el-h2-');
    expect(h2(site, 'so-n-n_top')).toBe(true);
    expect(h2(site, 'so-n-n_entry')).toBe(true);
    expect(h2(designs, '__n_promo')).toBe(true);
    // A design the theme owns is the theme's to style.
    expect(h2(designs, '__n_theirs')).toBe(false);
  });

  it('keeps a heading following its tag’s default through a rebuild of its design, which the assistant’s read never shows', () => {
    const { s: s0 } = blank();
    const made = applyOperations(apply(s0, [set('h2', { textStyle: { token: 'text.h3' } })]), [
      {
        type: 'component.upsert',
        name: 'Plain card',
        properties: {},
        nodes: [{ kind: 'element', id: 'root', tag: 'article', children: [] }]
      }
    ] as never);
    const id = made.results[0].definitionId as string;
    const owner = { kind: 'component', id } as OwnerRef;
    let s = apply(made.state, [
      { type: 'node.insert', owner, parentId: 'root', primitive: 'heading', newNodeId: 'n_title' } as EditOperation
    ]);
    expect((s.components[id].tree!.nodes.n_title as TextNode).followsDefault).toBe(true);
    const read = componentStructure(s, s.components[id]) as { nodes: Record<string, unknown>[] };
    expect(read.nodes.find((n) => n.id === 'n_title')).not.toHaveProperty('followsDefault');
    // Nor does its inspection.
    expect(withoutStartStyles(s.components[id].tree!.nodes.n_title)).not.toHaveProperty('followsDefault');
    expect(s.components[id].tree!.nodes.n_title).toHaveProperty('followsDefault', true);
    // Rebuilt from that read, changing something else: the heading it keeps keeps following, a new one doesn't.
    s = apply(s, [
      {
        type: 'component.upsert',
        definitionId: id,
        name: 'Plain card',
        properties: {},
        nodes: [
          { kind: 'element', id: 'root', tag: 'section', children: ['n_title', 'n_more'] },
          { kind: 'text', id: 'n_title', tag: 'h2', text: 'New heading' },
          { kind: 'text', id: 'n_more', tag: 'h2', text: 'More' }
        ]
      } as unknown as EditOperation
    ]);
    const nodes = s.components[id].tree!.nodes;
    expect((nodes.n_title as TextNode).followsDefault).toBe(true);
    expect((nodes.n_more as TextNode).followsDefault).toBeUndefined();
    s = apply(s, [set('h2', { textStyle: null })]);
    const designs = generateComponentsCss(s);
    expect(designs).toMatch(/__n_title \{\n\tfont-family: var\(--so-text-h2-family\)/);
    expect(designs).not.toMatch(/__n_more \{\n\tfont-family: var\(--so-text-h2-family\)/);
  });

  it('keeps the text style of text inserted inside a paragraph, which is a span the tag defaults never reach', () => {
    const { s: s0, owner } = blank();
    let s = apply(s0, [
      set('h2', { textStyle: { token: 'text.h3' } }),
      { type: 'node.insert', owner, parentId: SECTION, slot: 'content', primitive: 'stack', newNodeId: 'n_para' },
      { type: 'node.setContent', owner, nodeId: 'n_para', field: 'tag', value: 'p' }
    ]);
    s = apply(s, [{ type: 'node.insert', owner, parentId: 'n_para', primitive: 'heading', newNodeId: 'n_inline' }]);
    const inline = s.pages[s.site.homePageId].nodes.n_inline;
    expect(inline.kind === 'text' && inline.tag).toBe('span');
    expect(inline.styles?.base?.textStyle).toEqual({ token: 'text.h2' });
  });
});

describe('element defaults through the rest of the editor', () => {
  const site = () => createStarterState('business', 'Defaults', false);
  const withSea = () =>
    apply(site(), [
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a6f82' },
      set('h2', { color: { token: 'color.custom-sea' }, textStyle: { token: 'text.h3' } }),
      set('a', { underline: 'hover', focus: 'strong' })
    ]);

  it('go with saved styles, their own colours with them, and land as one step on another site', () => {
    const styles = captureStylePreset(withSea());
    expect(styles.elementDefaults).toEqual({
      h2: { color: { token: 'color.custom-sea' }, textStyle: { token: 'text.h3' } },
      a: { underline: 'hover', focus: 'strong' }
    });
    expect(styles.custom.map((t) => t.id)).toEqual(['color.custom-sea']);
    expect(styles.themeTokens['text.h3']).toEqual({ group: 'text', label: expect.any(String) });
    expect(readPresetStyles(JSON.parse(JSON.stringify(styles)))).toEqual(styles);
    // A damaged element default refuses the whole saved style.
    expect(readPresetStyles({ ...styles, elementDefaults: { div: { color: { token: 'color.brand' } } } })).toBeNull();
    expect(readPresetStyles({ ...styles, elementDefaults: { a: { underline: 'never' } } })).toBeNull();
    expect(readPresetStyles({ ...styles, elementDefaults: { button: { color: { token: 'color.brand' } } } })).toBeNull();

    const other = site();
    const draft = structuredClone(other);
    const plan = applyStylePreset(draft, styles);
    expect(draft.tokens.elementDefaults).toEqual(styles.elementDefaults);
    expect(plan.settings.filter((x) => x.kind === 'elementDefault').map((x) => (x as { tag: string }).tag)).toEqual(['h2', 'a']);
    const landed = applyOperations(other, [{ type: 'token.applyPreset', styles }]).state;
    expect(landed.tokens.elementDefaults).toEqual(styles.elementDefaults);
    expect(landed.tokens.custom.map((t) => t.id)).toContain('color.custom-sea');
  });

  it('leave out a saved element default whose style did not come in, rather than link it to another', () => {
    const target = site();
    const draft = structuredClone(target);
    const plan = applyStylePreset(draft, {
      overrides: {},
      themeTokens: { 'color.special': { group: 'color', label: 'Special' } },
      custom: [],
      elementDefaults: { h2: { color: { token: 'color.special' } }, p: { color: { token: 'color.brand' } } }
    } as never);
    expect(draft.tokens.elementDefaults).toEqual({ p: { color: { token: 'color.brand' } } });
    expect(plan.skipped.map((x) => x.id)).toContain('h2');
  });

  it('leave out a saved element default whose own style was left out, even where the site has one by that id', () => {
    const draft = structuredClone(site());
    // The site has a text style of its own under the id the saved style's left-out one had.
    draft.tokens.custom.push({
      id: 'text.custom-quote',
      label: 'Pull quote',
      group: 'text',
      value: { family: 'Georgia', size: '22px', lineHeight: '1.3', weight: 400, tracking: '0' }
    } as never);
    const plan = applyStylePreset(draft, {
      overrides: {},
      themeTokens: {},
      custom: [
        { id: 'font.custom-brand', label: 'Brand font', group: 'font', value: 'Nowhere Sans' },
        {
          id: 'text.custom-quote',
          label: 'Quote',
          group: 'text',
          value: { family: { token: 'font.custom-brand' }, size: '20px', lineHeight: '1.4', weight: 400, tracking: '0' }
        }
      ],
      elementDefaults: { h2: { textStyle: { token: 'text.custom-quote' } }, p: { color: { token: 'color.brand' } } }
    } as never);
    expect(draft.tokens.elementDefaults).toEqual({ p: { color: { token: 'color.brand' } } });
    expect(plan.skipped.find((x) => x.id === 'h2')?.reason).toBe('It uses "Quote", which was left out.');
  });

  it('are counted where a style is used, follow a replaced style, and keep a removed one from being detached', () => {
    const s = withSea();
    expect([...(tokenUsePlaces(s).get('color.custom-sea')?.elements.values() ?? [])]).toEqual(['Heading 2']);
    // Site styles' Remove asks for a replacement: an element default can only hold a site style.
    expect(tokenUsage(s).props['color.custom-sea']).toBe(1);
    const replaced = apply(s, [{ type: 'token.replace', tokenId: 'color.custom-sea', withTokenId: 'color.accent' }]);
    expect(replaced.tokens.elementDefaults?.h2?.color).toEqual({ token: 'color.accent' });
    const moved = apply(s, [{ type: 'token.remove', tokenId: 'color.custom-sea', replacementTokenId: 'color.brand' }]);
    expect(moved.tokens.elementDefaults?.h2?.color).toEqual({ token: 'color.brand' });
    expect(refused(s, { type: 'token.remove', tokenId: 'color.custom-sea', detach: true })).toBe(
      '"Sea" is the site\'s default for Heading 2, which can only hold a site style. Choose a replacement style.'
    );
  });

  it('have their colours checked by Project health, which sends the author to Elements', () => {
    const s = site();
    expect(paletteContrastDiagnostics(s).filter((d) => d.site?.includes(':element-'))).toEqual([]);
    const faint = apply(s, [set('p', { color: { token: 'color.background' } })]);
    const found = paletteContrastDiagnostics(faint).find((d) => d.site === contrastPlace('light', 'element-p-text-background'));
    expect(found?.message).toMatch(
      /^Site colors: Paragraph text on the page has a contrast of 1\.00:1, below the 4\.5:1 .* in Site styles, under Elements\.$/
    );
    // It opens at the element, in Elements, in the palette it is about; a theme pair still opens Colors at its colour.
    expect(destinationForDiagnostic(faint, found!)).toEqual({ kind: 'colors', scheme: 'light', element: 'p' });
    const dual = apply(faint, [
      { type: 'token.setColorScheme', mode: 'system' },
      set('p', { color: { token: 'color.text' } }),
      { type: 'token.set', tokenId: 'color.text', value: '#101010', scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.background', value: '#101010', scheme: 'dark' }
    ]);
    const dark = paletteContrastDiagnostics(dual).find((d) => d.site === contrastPlace('dark', 'element-p-text-background'));
    expect(dark?.message).toMatch(/^Dark palette: Paragraph text on the page has a contrast of 1\.00:1/);
    expect(destinationForDiagnostic(dual, dark!)).toEqual({ kind: 'colors', scheme: 'dark', element: 'p' });
  });

  it('are checked on every ground the theme checks its text on, not the page alone', () => {
    // A heading in the alternate sections' own colour reads on the page, and vanishes on an alternate section.
    const s = apply(site(), [
      { type: 'token.set', tokenId: 'color.surface-alt', value: '#707070' },
      set('h2', { color: { token: 'color.surface-alt' } })
    ]);
    const said = paletteContrastDiagnostics(s)
      .filter((d) => d.site?.includes(':element-h2'))
      .map((d) => d.message);
    expect(said.some((m) => /Heading 2 text on alternate sections has a contrast of 1\.00:1/.test(m))).toBe(true);
    expect(said.some((m) => /Heading 2 text on the page/.test(m))).toBe(false);
  });

  it('are checked on the page whatever the theme checks, as the theme measures each ground, and links on flat grounds alone', () => {
    const s = site();
    const tokens = effectiveTokens(s);
    const elementDefaults = { p: { color: { token: 'color.brand' } }, a: { color: { token: 'color.brand' } } } as ElementDefaults;
    const pairs = (theme: ContrastPair[]) => elementContrastPairs({ elementDefaults }, tokens, theme);
    const text = (id: string, use: string, bg: ContrastPair['bg'], more: Partial<ContrastPair> = {}): ContrastPair => ({
      id,
      use,
      fg: 'color.text',
      bg,
      state: 'rest',
      group: 'text',
      ...more
    });
    // Foundation's grounds: a paragraph on the page, cards, alternate sections and callouts; a link not in a callout.
    const foundation = pairs(getTheme(s.site.themeId).contrastPairs ?? []);
    const of = (tag: string) => foundation.filter((p) => p.group === `element-${tag}`).map((p) => [p.use, p.bg]);
    const flat = [
      ['on the page', 'color.background'],
      ['on cards and panels', 'color.surface'],
      ['on alternate sections', 'color.surface-alt']
    ];
    expect(of('p')).toEqual([
      ...flat.map(([where, bg]) => [`Paragraph text ${where}`, bg]),
      ['Paragraph text in callout boxes', { mix: ['color.brand', 6, 'color.surface'] }]
    ]);
    expect(of('a')).toEqual(flat.map(([where, bg]) => [`Link text ${where}`, bg]));
    // A theme that checks its Text on cards alone still has the page checked.
    expect(pairs([text('card-text', 'Text on cards', 'color.surface')]).filter((p) => p.group === 'element-p')).toMatchObject([
      { id: 'element-p-page', use: 'Paragraph text on the page', bg: 'color.background' },
      { id: 'element-p-card-text', use: 'Paragraph text on cards', bg: 'color.surface' }
    ]);
    // Text the theme draws faded, or on a ground that changes from place to place, is measured as the theme measures it.
    const faded = pairs([
      text('faint', 'Text on the page', 'color.background', { opacity: 0.6, min: 3 }),
      text('tinted', 'Text on tinted panels', { mix: ['color.brand', 20, 'color.surface'] }, { varyingGround: true })
    ]).filter((p) => p.group === 'element-p');
    expect(faded).toMatchObject([
      { id: 'element-p-faint', fg: 'color.brand', opacity: 0.6, min: 4.5 },
      { id: 'element-p-tinted', fg: 'color.brand', varyingGround: true }
    ]);
    expect(faded.map((p) => [p.fixable, p.state])).toEqual([
      [false, 'rest'],
      [false, 'rest']
    ]);
  });

  it('keep the words on the shell header’s notice in its own colour while a heading or paragraph has one', () => {
    const { s } = blank();
    const own = (st: ProjectState) => themeCss(st).slice(getTheme(st.site.themeId).baseCss.length);
    expect(own(apply(s, [set('a', { color: { token: 'color.brand' } })]))).not.toContain('so-header__notice');
    for (const tag of ['p', 'h3'])
      expect(own(apply(s, [set(tag, { color: { token: 'color.brand' } })]))).toContain(
        ':where(.so-header__notice) {\n\t--so-own-ink: currentColor;\n}'
      );
  });

  it('are reported in the chat as a change to Site styles’ Elements', () => {
    const before = site();
    const ops: EditOperation[] = [
      set('h2', { color: { token: 'color.brand' } }),
      set('h2', { color: null }),
      set('a', { focus: 'strong' }),
      set('a', null)
    ];
    let state = before;
    const changes = ops.flatMap((op) => {
      const after = apply(state, [op]);
      const c = describeOps([op], state, after, [{}]);
      state = after;
      return c;
    });
    expect(changes.map((c) => c.label)).toEqual([
      "Set the site's default color for Heading 2",
      "Put the color of Heading 2 back to the theme's",
      "Set the site's default focus ring for Links",
      "Put Links back to the theme's look"
    ]);
    for (const c of changes) expect(c.view).toEqual({ kind: 'siteStyles', section: 'tok-elements' });
  });
});
