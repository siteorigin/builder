/**
 * Style presets (#5388): named resting styles kept with the site's styles and linked, in order, to elements of pages,
 * the shared header and footer, and collections' layouts. The stylesheet writes each linked preset's rules under the
 * element's own class before its own, so a later preset wins over an earlier one and the element's own styles win over
 * every preset; editing a preset restyles every element linked to it, and the exported site keeps plain CSS.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { ElementNode, OwnerRef, ProjectState, ResponsiveStyles, TextNode } from '@shared/types';
import { treeFor } from '@shared/model';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { EngineError } from '@engine/tree';
import { tokenUsageCounts } from '@engine/tokens';
import { STYLES_DIR, generateProject, generateSiteCss, routeCssFile } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { pageNodeClass } from '@shared/component-names';
import { familyUses } from '@shared/fonts';
import { installedFonts, usedPackFonts } from '@catalogue/fonts';
import { effectiveTokens } from '@engine/effective-tokens';
import { isPresetStyleProp, presetsShown, presetUses } from '@shared/element-presets';
import { ProjectSession } from '../../src/main/project/session';
import { executeTool, type ToolHost } from '@agent/tools';

const CARD = 'sp_cardcard';
const PILL = 'sp_pillpill';

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

/** Applies operations the way the session does: each parsed by its schema first, then applied as one batch. */
function apply(s: ProjectState, ops: unknown[]) {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]);
}
const applied = (s: ProjectState, ops: unknown[]) => apply(s, ops).state;

const rejects = (fn: () => unknown, msg: RegExp) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    expect((e as Error).message).toMatch(msg);
    return;
  }
  throw new Error('expected the operation to be rejected');
};

/** A home page with two boxes (`n_a`, `n_b`) and a heading, and the presets Card and Pill, each setting a background. */
function site(): ProjectState {
  const s = createStarterState('business', 'Preset Studio', false);
  const page = home(s);
  page.nodes.n_a = { id: 'n_a', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.nodes.n_b = { id: 'n_b', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.nodes.n_t = { id: 'n_t', kind: 'text', tag: 'h2', text: 'Hello' } as TextNode;
  page.rootIds.push('n_a', 'n_b', 'n_t');
  return applied(s, [
    {
      type: 'stylePreset.create',
      presetId: CARD,
      name: 'Card surface',
      styles: { background: '#fafafa', paddingBlock: '24px', radius: '12px' }
    },
    { type: 'stylePreset.create', presetId: PILL, name: 'Pill badge', styles: { background: '#112233', color: '#ffffff' } }
  ]);
}

const link = (s: ProjectState, nodeId: string, presetIds: string[]) =>
  applied(s, [{ type: 'node.setStylePresets', owner: owner(s), nodeId, presetIds }]);

/** A box of its own in the shared header and footer, and in a collection's entry and index layouts. */
const PLACES: Array<[OwnerRef, string]> = [
  [{ kind: 'shell', id: 'header' }, 'n_head'],
  [{ kind: 'shell', id: 'footer' }, 'n_foot'],
  [{ kind: 'template', id: 'news' }, 'n_entry'],
  [{ kind: 'archive', id: 'news' }, 'n_index']
];
function everywhere(s0: ProjectState): ProjectState {
  const s = structuredClone(
    applied(s0, [
      {
        type: 'collection.create',
        collectionId: 'news',
        kind: 'structured',
        singularName: 'Story',
        hasBody: false,
        pages: { detail: true, archive: true },
        fields: {}
      }
    ])
  );
  // Layouts of its own for the collection's entries and index, empty but for the box.
  const settings = s.collections.news.settings;
  settings.template = { rootIds: [], nodes: {} };
  settings.archiveTemplate = { rootIds: [], nodes: {} };
  for (const [o, id] of PLACES) {
    const tree = treeFor(s, o)!;
    tree.nodes[id] = { id, kind: 'element', tag: 'div', children: [] } as ElementNode;
    tree.rootIds.push(id);
  }
  return s;
}

/** The resting declarations of `prop` for a node, outside every media and container query, in the order the stylesheet writes them. */
function restingValues(css: string, nodeId: string, prop: string): string[] {
  // Drop every at-rule block (sizes, states in queries, reduced motion), which these tests never put a preset's rule in.
  let top = '';
  let depth = 0;
  let inAt = false;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (!depth && c === '@') inAt = true;
    if (c === '{') depth++;
    if (!inAt || depth === 0) top += c;
    if (c === '}') {
      depth--;
      if (!depth && inAt) {
        inAt = false;
        top = top.slice(0, -1);
      }
    }
  }
  const sel = `.${pageNodeClass(nodeId)} {`;
  const out: string[] = [];
  for (let at = top.indexOf(sel); at >= 0; at = top.indexOf(sel, at + 1)) {
    const body = top.slice(at + sel.length, top.indexOf('}', at));
    for (const m of body.matchAll(new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+);`, 'g'))) out.push(m[1].trim());
  }
  return out;
}
/** The value that wins: the last of equally strong declarations. */
const winner = (css: string, nodeId: string, prop: string) => restingValues(css, nodeId, prop).at(-1);

describe('style preset operations', () => {
  it('creates, edits and renames a preset under the same ID, checking each value as an element style', () => {
    let s = site();
    expect(s.tokens.stylePresets?.[CARD]).toEqual({
      name: 'Card surface',
      styles: { background: '#fafafa', paddingBlock: '24px', radius: '12px' }
    });
    const made = apply(s, [{ type: 'stylePreset.create', name: 'Quiet', styles: { color: 'abcdef' } }]);
    const id = made.results[0].presetId as string;
    expect(id).toMatch(/^sp_[a-z0-9]{8}$/);
    // A hex colour typed without its # is stored with one, as node.setStyle stores it.
    expect(made.state.tokens.stylePresets?.[id].styles.color).toBe('#abcdef');
    s = applied(s, [
      { type: 'stylePreset.setStyle', presetId: CARD, property: 'shadow', value: { token: 'shadow.md' } },
      { type: 'stylePreset.setStyle', presetId: CARD, property: 'radius', value: null },
      { type: 'stylePreset.rename', presetId: CARD, name: '  Raised card ' }
    ]);
    expect(s.tokens.stylePresets?.[CARD]).toEqual({
      name: 'Raised card',
      styles: { background: '#fafafa', paddingBlock: '24px', shadow: { token: 'shadow.md' } }
    });
  });

  it('refuses what a preset cannot hold, a value an element could not hold, and a name another preset has', () => {
    const s = site();
    rejects(() => apply(s, [{ type: 'stylePreset.setStyle', presetId: CARD, property: 'layout', value: 'grid' }]), /stays on the element/);
    rejects(() => apply(s, [{ type: 'stylePreset.setStyle', presetId: CARD, property: 'hidden', value: true }]), /stays on the element/);
    rejects(() => apply(s, [{ type: 'stylePreset.create', name: 'Odd', styles: { truncate: 'ellipsis' } }]), /stays on the element/);
    rejects(
      () => apply(s, [{ type: 'stylePreset.setStyle', presetId: CARD, property: 'color', value: { token: 'color.nope' } }]),
      /does not exist/
    );
    // A value no element could hold either, for a style a preset can hold.
    for (const op of [
      { type: 'stylePreset.setStyle', presetId: CARD, property: 'paddingBlock', value: 'banana' },
      { type: 'stylePreset.create', name: 'Odd', styles: { paddingBlock: 'banana' } }
    ])
      expect(() => apply(s, [op])).toThrow(/^(?!.*stays on the element)/);
    expect(s.tokens.stylePresets?.[CARD].styles.paddingBlock).toBe('24px');
    rejects(() => apply(s, [{ type: 'stylePreset.create', name: 'card SURFACE' }]), /already has a style preset called "Card surface"/);
    rejects(() => apply(s, [{ type: 'stylePreset.rename', presetId: PILL, name: 'Card surface' }]), /already has/);
    rejects(
      () => apply(s, [{ type: 'stylePreset.setStyle', presetId: 'sp_missing00', property: 'color', value: '#000' }]),
      /no style preset/
    );
    // A priority would beat the element's own styles, which always win over its presets.
    for (const op of [
      { type: 'stylePreset.setStyle', presetId: CARD, property: 'border', value: '1px solid #ff0000 !important' },
      { type: 'stylePreset.create', name: 'Loud', styles: { shadow: '0 0 4px #000000 ! IMPORTANT' } }
    ] as EditOperation[])
      rejects(() => apply(s, [op]), /can't be !important/);
    // A code component's part variable means something only on that component's part, which no preset is linked to.
    for (const op of [
      { type: 'stylePreset.setStyle', presetId: CARD, property: 'var:copyShare', value: 6 },
      { type: 'stylePreset.create', name: 'Split', styles: { 'var:copyShare': 6 } },
      { type: 'stylePreset.setStyle', presetId: CARD, property: '--hero-split', value: 6 }
    ] as EditOperation[])
      rejects(() => apply(s, [op]), /layout variable a code component's part declares/);
    // A design's site style property is no value a site-wide preset can follow.
    expect(() => apply(s, [{ type: 'stylePreset.setStyle', presetId: CARD, property: 'color', value: { $prop: 'tone' } }])).toThrow();
    expect(isPresetStyleProp('paddingBlock') && isPresetStyleProp('textStyle') && isPresetStyleProp('border')).toBe(true);
    // What New preset leaves beside a drawn underline or truncation (StylePresets.tsx) is otherwise a preset's to hold.
    expect(isPresetStyleProp('whiteSpace') && isPresetStyleProp('textDecorationLine')).toBe(true);
    expect(isPresetStyleProp('backgroundImage') || isPresetStyleProp('underlineReveal') || isPresetStyleProp('customCss')).toBe(false);
  });

  it('attaches, reorders and detaches presets on an element with one ordered list', () => {
    let s = link(site(), 'n_a', [CARD, PILL]);
    expect(home(s).nodes.n_a.stylePresets).toEqual([CARD, PILL]);
    s = link(s, 'n_a', [PILL, CARD]);
    expect(home(s).nodes.n_a.stylePresets).toEqual([PILL, CARD]);
    s = link(s, 'n_a', [CARD]);
    expect(home(s).nodes.n_a.stylePresets).toEqual([CARD]);
    s = link(s, 'n_a', []);
    expect(home(s).nodes.n_a.stylePresets).toBeUndefined();
    rejects(() => link(s, 'n_a', [CARD, CARD]), /linked once/);
    rejects(() => link(s, 'n_a', ['sp_missing00']), /no style preset/);
  });

  it('links presets only to elements of pages, the shared header and footer, and layouts', () => {
    const s = everywhere(site());
    let t = s;
    for (const [o, id] of PLACES) t = applied(t, [{ type: 'node.setStylePresets', owner: o, nodeId: id, presetIds: [PILL, CARD] }]);
    for (const [o, id] of PLACES) expect(treeFor(t, o)!.nodes[id].stylePresets, o.kind).toEqual([PILL, CARD]);
    const placement = Object.values(home(s).nodes).find((n) => n.kind === 'instance')!;
    rejects(() => link(s, placement.id, [CARD]), /component placement takes no style presets/);
    // A component's design is shared by every placement: content linking presets can't become one, nor can its elements link any.
    const linked = link(s, 'n_a', [CARD]);
    rejects(
      () => apply(linked, [{ type: 'component.createFromNode', owner: owner(linked), nodeId: 'n_a', name: 'Card' }]),
      /links the style preset "Card surface", and a component's design takes no style presets/
    );
    const made = apply(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: 'n_b', name: 'Plain box' }]);
    const design = { kind: 'component' as const, id: made.results[0].definitionId as string };
    rejects(
      () =>
        apply(made.state, [
          { type: 'node.setStylePresets', owner: design, nodeId: made.state.components[design.id].tree!.rootIds[0], presetIds: [CARD] }
        ]),
      /not a component's design/
    );
  });

  it('refuses to remove a preset still in use, naming where, and detaches it everywhere when asked', () => {
    let s = everywhere(link(link(site(), 'n_a', [CARD, PILL]), 'n_b', [CARD]));
    for (const [o, id] of PLACES) s = applied(s, [{ type: 'node.setStylePresets', owner: o, nodeId: id, presetIds: [PILL, CARD] }]);
    rejects(() => apply(s, [{ type: 'stylePreset.remove', presetId: CARD }]), /"Card surface" is linked to 6 elements \(.+\(2\), .+\)/);
    const r = apply(s, [{ type: 'stylePreset.remove', presetId: CARD, detach: true }]);
    expect(r.results[0]).toEqual({ detached: 6 });
    s = r.state;
    expect(s.tokens.stylePresets?.[CARD]).toBeUndefined();
    // The other links stay, in their order, wherever they are; an element left with none keeps no list.
    expect(home(s).nodes.n_a.stylePresets).toEqual([PILL]);
    expect(home(s).nodes.n_b.stylePresets).toBeUndefined();
    for (const [o, id] of PLACES) expect(treeFor(s, o)!.nodes[id].stylePresets, o.kind).toEqual([PILL]);
    expect(presetUses(s).get(CARD)).toBeUndefined();
    // An unused preset is removed at once; the last one takes the site's list with it.
    s = applied(link(s, 'n_a', []), [
      ...PLACES.map(([o, id]) => ({ type: 'node.setStylePresets', owner: o, nodeId: id, presetIds: [] })),
      { type: 'stylePreset.remove', presetId: PILL }
    ]);
    expect(s.tokens.stylePresets).toBeUndefined();
  });
});

describe('the stylesheet a linked element gets', () => {
  it('lets a later preset win over an earlier one, element by element, and follows a reorder', () => {
    let s = link(link(site(), 'n_a', [CARD, PILL]), 'n_b', [PILL, CARD]);
    let css = generateSiteCss(s);
    expect(winner(css, 'n_a', 'background')).toBe('#112233');
    expect(winner(css, 'n_b', 'background')).toBe('#fafafa');
    // Each keeps what only one of its presets sets.
    expect(winner(css, 'n_b', 'color')).toBe('#ffffff');
    s = link(s, 'n_a', [PILL, CARD]);
    css = generateSiteCss(s);
    expect(winner(css, 'n_a', 'background')).toBe('#fafafa');
    expect(restingValues(css, 'n_a', 'background')).toEqual(['#112233', '#fafafa']);
  });

  it("writes the element's own styles after its presets, and shows the preset again once its own is cleared", () => {
    let s = link(site(), 'n_a', [CARD, PILL]);
    s = applied(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: 'n_a', scope: 'base', property: 'background', value: '#ff0000' }]);
    expect(winner(generateSiteCss(s), 'n_a', 'background')).toBe('#ff0000');
    // An own value for one side beats the preset's padding for both on that side only, as CSS reads them in order.
    s = applied(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: 'n_a', scope: 'base', property: 'paddingBlockStart', value: '4px' }]);
    const css = generateSiteCss(s);
    expect(restingValues(css, 'n_a', 'padding-block')).toEqual(['24px']);
    expect(restingValues(css, 'n_a', 'padding-block-start')).toEqual(['4px']);
    expect(css.indexOf('padding-block: 24px')).toBeLessThan(css.indexOf('padding-block-start: 4px'));
    // An own rule for one size or a state is written after every resting rule, so it wins there too.
    s = applied(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: 'n_a', scope: 'phone', property: 'color', value: '#00ff00' }]);
    s = applied(s, [
      { type: 'node.setStyle', owner: owner(s), nodeId: 'n_a', scope: 'base', state: 'hover', property: 'background', value: '#0000ff' }
    ]);
    const phone = generateSiteCss(s);
    // The phone rule sits in its size's query, under the element's own class, after the preset's resting colour.
    const query = phone.slice(phone.lastIndexOf('@media', phone.lastIndexOf('color: #00ff00')));
    expect(query).toMatch(new RegExp(`^@media[^{]*\\{\\s*\\.${pageNodeClass('n_a')}\\s*\\{[^}]*color: #00ff00`));
    expect(phone.lastIndexOf('color: #00ff00')).toBeGreaterThan(phone.lastIndexOf('color: #ffffff'));
    // A hover rule of its own is written after every preset's resting rule too.
    expect(phone).toMatch(new RegExp(`\\.${pageNodeClass('n_a')}:where\\(:hover\\)\\s*\\{[^}]*background: #0000ff`));
    expect(phone.indexOf('background: #0000ff')).toBeGreaterThan(phone.lastIndexOf('background: #112233'));
    s = applied(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: 'n_a', scope: 'base', property: 'background', value: null }]);
    expect(winner(generateSiteCss(s), 'n_a', 'background')).toBe('#112233');
  });

  /**
   * What the Home page loads: its route's own stylesheet, where the website writes one (#5314), with an element's preset
   * rules beside its own, and site.css.
   */
  const homeCss = (s: ProjectState, files: Map<string, unknown>) =>
    [routeCssFile({ kind: 'page', id: s.site.homePageId }), `${STYLES_DIR}/site.css`]
      .map((path) => files.get(path))
      .filter((body): body is string => typeof body === 'string')
      .join('\n');

  it('restyles every linked element when the preset changes, with a warm generation cache too', () => {
    let s = link(link(site(), 'n_a', [CARD]), 'n_b', [CARD]);
    const cache = new GenerationCache();
    generateProject(s, {}, cache);
    // Nothing changed: the stylesheet is not made again.
    generateProject(s, {}, cache);
    expect(cache.made).not.toContain('site.css#clean');
    s = applied(s, [{ type: 'stylePreset.setStyle', presetId: CARD, property: 'background', value: '#abcdef' }]);
    const warm = generateProject(s, {}, cache);
    expect(cache.made).toContain('site.css#clean');
    expect([...warm]).toEqual([...generateProject(s)]);
    const css = homeCss(s, warm);
    expect(winner(css, 'n_a', 'background')).toBe('#abcdef');
    expect(winner(css, 'n_b', 'background')).toBe('#abcdef');
    expect(css).not.toContain('#fafafa');
  });

  it('exports plain CSS: no preset name, ID or class anywhere in the website', () => {
    const s = link(link(site(), 'n_a', [CARD, PILL]), 'n_t', [PILL]);
    for (const opts of [{}, { instrument: true }]) {
      const files = generateProject(s, opts);
      for (const [path, body] of files) {
        if (typeof body !== 'string') continue;
        expect(body, path).not.toContain(CARD);
        expect(body, path).not.toContain(PILL);
        expect(body, path).not.toContain('Card surface');
        expect(body, path).not.toContain('Pill badge');
      }
      expect(winner(homeCss(s, files), 'n_t', 'color')).toBe('#ffffff');
      // On the website the element's preset rules go with its own to its page's stylesheet, never apart in site.css,
      // where they would come in another order.
      if (!opts.instrument) expect(winner(String(files.get(`${STYLES_DIR}/site.css`)), 'n_t', 'color')).toBeUndefined();
    }
  });
});

describe('what the Inspector shows beneath an element’s own styles', () => {
  it('gives each size the presets’ winning values, leaving out a side or corner a covering style written after it beats', () => {
    const tokens = {
      stylePresets: {
        sp_sidesone: { name: 'Sides', styles: { paddingBlockStart: '30px', radiusStartStart: '4px', color: '#111111' } },
        sp_wholeone: { name: 'Whole', styles: { radius: '20px', color: '#222222' } }
      }
    };
    // A later preset's Corner radius beats an earlier one's corner; its colour wins over the earlier one's.
    expect(presetsShown(tokens, { stylePresets: ['sp_sidesone', 'sp_wholeone'] })?.phone).toEqual({
      paddingBlockStart: '30px',
      radius: '20px',
      color: '#222222'
    });
    // The other way round, the corner is written after the Corner radius and wins where it is.
    expect(presetsShown(tokens, { stylePresets: ['sp_wholeone', 'sp_sidesone'] })?.base).toEqual({
      radius: '20px',
      paddingBlockStart: '30px',
      radiusStartStart: '4px',
      color: '#111111'
    });
    // The element's own Vertical padding beats a preset's top padding, at every size or at the size it sets it for.
    const own = (styles: ResponsiveStyles) => presetsShown(tokens, { stylePresets: ['sp_sidesone'], styles });
    expect(own({ base: { paddingBlock: '8px' } })?.tablet).toEqual({ radiusStartStart: '4px', color: '#111111' });
    expect(own({ base: { paddingBlock: '8px' } })?.desktop).toEqual({ radiusStartStart: '4px', color: '#111111' });
    const phoneOnly = own({ phone: { paddingBlock: '8px' } });
    expect(phoneOnly?.phone).not.toHaveProperty('paddingBlockStart');
    expect(phoneOnly?.desktop).toHaveProperty('paddingBlockStart', '30px');
    // One set for Tablet alone leaves the preset's side at the other sizes.
    const tabletOnly = own({ tablet: { paddingBlock: '8px' } });
    expect(tabletOnly?.tablet).not.toHaveProperty('paddingBlockStart');
    expect(tabletOnly?.desktop).toHaveProperty('paddingBlockStart', '30px');
    expect(tabletOnly?.base).toHaveProperty('paddingBlockStart', '30px');
    const desktopOnly = own({ desktop: { paddingBlock: '8px' } });
    expect(desktopOnly?.desktop).not.toHaveProperty('paddingBlockStart');
    expect(desktopOnly?.tablet).toHaveProperty('paddingBlockStart', '30px');
    // A later Border beats an earlier side's border; the element's own text style beats a preset's size, and its own
    // truncation a preset's wrapping.
    const more = {
      stylePresets: {
        sp_edgedone: { name: 'Edged', styles: { borderBlockStart: '4px solid #ff0000', fontSize: '20px', whiteSpace: 'nowrap' } },
        sp_boxedone: { name: 'Boxed', styles: { border: '1px solid #000000' } }
      }
    };
    expect(presetsShown(more, { stylePresets: ['sp_edgedone', 'sp_boxedone'] })?.base).toEqual({
      border: '1px solid #000000',
      fontSize: '20px',
      whiteSpace: 'nowrap'
    });
    expect(
      presetsShown(more, { stylePresets: ['sp_edgedone'], styles: { base: { textStyle: 'text.body', truncate: 'ellipsis' } } })?.base
    ).toEqual({ borderBlockStart: '4px solid #ff0000' });
    // Within one preset, a side is written after its Border and wins there.
    const both = {
      stylePresets: { sp_bothone0: { name: 'Both', styles: { border: '1px solid #000000', borderBlockStart: '4px solid #ff0000' } } }
    };
    expect(presetsShown(both, { stylePresets: ['sp_bothone0'] })?.base).toEqual({
      border: '1px solid #000000',
      borderBlockStart: '4px solid #ff0000'
    });
    expect(presetsShown(tokens, { stylePresets: ['sp_missing00'] })).toBeUndefined();
  });
});

describe('what presets reach', () => {
  it('counts, rewrites and keeps the site styles and fonts a preset uses', () => {
    let s = applied(site(), [
      { type: 'token.create', group: 'color', label: 'Teal', value: '#008080' },
      { type: 'stylePreset.setStyle', presetId: PILL, property: 'background', value: { token: 'color.custom-teal' } }
    ]);
    expect(tokenUsageCounts(s)['color.custom-teal']).toBe(1);
    rejects(() => apply(s, [{ type: 'token.remove', tokenId: 'color.custom-teal' }]), /used 1 time/);
    s = applied(s, [{ type: 'token.remove', tokenId: 'color.custom-teal', detach: true }]);
    expect(s.tokens.stylePresets?.[PILL].styles.background).toBe('#008080');
    const family = 'Georgia, serif';
    s = applied(s, [{ type: 'stylePreset.setStyle', presetId: CARD, property: 'fontFamily', value: family }]);
    const stored = s.tokens.stylePresets?.[CARD].styles.fontFamily as string;
    expect(familyUses(s, stored.split(',')[0])).toContainEqual({ kind: 'preset', presetId: CARD });
  });

  it('ships a theme font that only a linked preset names', () => {
    const s = link(site(), 'n_t', [PILL]);
    const used = (st: ProjectState) =>
      usedPackFonts(
        st,
        effectiveTokens(st).map((t) => t.value)
      ).map((f) => f.family);
    const spare = installedFonts(s).find((f) => !used(s).includes(f.family));
    expect(spare, 'a theme font the site does not use yet').toBeDefined();
    const named = applied(s, [
      { type: 'stylePreset.setStyle', presetId: PILL, property: 'fontFamily', value: `'${spare!.family}', serif` }
    ]);
    expect(used(named)).toContain(spare!.family);
  });

  it('reports a link to a preset the site does not have, links where none may be, and what a preset may not hold', () => {
    const s = link(site(), 'n_a', [CARD]);
    const broken = structuredClone(s);
    delete broken.tokens.stylePresets![CARD];
    broken.tokens.stylePresets![PILL].styles.layout = 'grid';
    broken.tokens.stylePresets![PILL].styles.border = '3px solid #ff0000 !important';
    broken.tokens.stylePresets![PILL].styles['var:copyShare'] = 6;
    const found = validateState(broken, { sectionLinks: false });
    expect(found).toContainEqual(expect.objectContaining({ code: 'STYLE_PRESET_LINK', severity: 'error', nodeId: 'n_a' }));
    expect(found).toContainEqual(
      expect.objectContaining({ code: 'STYLE_PRESET_INVALID', message: expect.stringMatching(/Layout stays on the element/) })
    );
    expect(found).toContainEqual(
      expect.objectContaining({ code: 'STYLE_PRESET_INVALID', severity: 'error', message: expect.stringMatching(/can't be !important/) })
    );
    expect(found).toContainEqual(
      expect.objectContaining({ code: 'STYLE_PRESET_INVALID', message: expect.stringMatching(/var:copyShare is a layout variable/) })
    );
    // A link where none may be, to a preset the site has: a placement's.
    const placement = Object.values(home(broken).nodes).find((n) => n.kind === 'instance')!;
    broken.pages[broken.site.homePageId].nodes[placement.id] = { ...placement, stylePresets: [PILL] };
    expect(validateState(broken, { sectionLinks: false })).toContainEqual(
      expect.objectContaining({
        code: 'STYLE_PRESET_LINK',
        nodeId: placement.id,
        message: expect.stringMatching(/placement takes no style presets/)
      })
    );
    // What a preset may not hold never reaches an element linking it.
    broken.pages[broken.site.homePageId].nodes.n_b = { ...home(broken).nodes.n_b, stylePresets: [PILL] };
    const css = generateSiteCss(broken);
    expect(winner(css, 'n_b', 'background')).toBe('#112233');
    expect(restingValues(css, 'n_b', 'display')).toEqual([]);
    expect(css).not.toContain('!important;');
    expect(css).not.toMatch(/3px solid #ff0000/);
    expect(css).not.toMatch(/copyShare|--hero-split/);
    expect(validateState(s, { sectionLinks: false }).filter((d) => d.code.startsWith('STYLE_PRESET'))).toEqual([]);
    expect(presetUses(s).get(CARD)).toEqual([{ owner: owner(s), nodeId: 'n_a' }]);
  });

  it('drops a pasted copy’s link to a preset removed since it was copied', () => {
    let s = link(site(), 'n_a', [CARD, PILL]);
    const copied = apply(s, [{ type: 'node.copy', owner: owner(s), nodeId: 'n_a', toOwner: owner(s) }]);
    const copyId = copied.results[0].nodeId as string;
    expect(home(copied.state).nodes[copyId].stylePresets).toEqual([CARD, PILL]);
    s = applied(s, [{ type: 'stylePreset.remove', presetId: CARD, detach: true }]);
    // The copy kept in a clipboard still names the removed preset: pasting it links what the site still has.
    const clip = structuredClone(home(link(site(), 'n_a', [CARD, PILL])));
    const clipboard = {
      id: 'clip_test',
      pageId: s.site.homePageId,
      tree: { rootIds: ['n_a'], nodes: { n_a: clip.nodes.n_a } },
      components: {},
      pages: {},
      assets: {}
    };
    const pasted = applyOperations(s, [{ type: 'node.paste', clipboardId: 'clip_test', toOwner: owner(s) } as EditOperation], {
      clipboards: [clipboard as never]
    });
    const pastedId = pasted.results[0].nodeId as string;
    expect(home(pasted.state).nodes[pastedId].stylePresets).toEqual([PILL]);
  });

  it('shows the AI the presets it can link with the site styles', async () => {
    const s = site();
    const host = { state: () => s, revision: () => 1 } as unknown as ToolHost;
    const read = (await executeTool('read_project', JSON.stringify({ sections: ['tokens'] }), host, 'r1')).content as {
      stylePresets?: unknown;
    };
    expect(read.stylePresets).toEqual([
      { presetId: CARD, name: 'Card surface', styles: s.tokens.stylePresets![CARD].styles },
      { presetId: PILL, name: 'Pill badge', styles: s.tokens.stylePresets![PILL].styles }
    ]);
    // A site with none says nothing about them.
    const bare = createStarterState('business', 'Bare', false);
    const none = (
      await executeTool('read_project', JSON.stringify({ sections: ['tokens'] }), { ...host, state: () => bare } as ToolHost, 'r2')
    ).content as Record<string, unknown>;
    expect(none).not.toHaveProperty('stylePresets');
  });
});

describe('style presets in a project session', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('saves, reopens, undoes and redoes preset edits and links like any other edit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-presets-'));
    dirs.push(dir);
    const start = createStarterState('business', 'Presets', false);
    const page = home(start);
    page.nodes.n_a = { id: 'n_a', kind: 'element', tag: 'div', children: [] } as ElementNode;
    page.rootIds.push('n_a');
    const s = await ProjectSession.create(dir, start);
    const at = { kind: 'page' as const, id: start.site.homePageId };
    const made = await s.apply(
      {
        operations: [
          { type: 'stylePreset.create', presetId: CARD, name: 'Card surface', styles: { background: '#fafafa' } },
          { type: 'node.setStylePresets', owner: at, nodeId: 'n_a', presetIds: [CARD] }
        ]
      },
      { label: 'Add preset' }
    );
    expect(made.ok).toBe(true);
    const removed = await s.apply(
      { operations: [{ type: 'stylePreset.remove', presetId: CARD, detach: true }] },
      { label: 'Remove preset' }
    );
    expect(removed.ok).toBe(true);
    expect(s.state.pages[at.id].nodes.n_a.stylePresets).toBeUndefined();
    // One step brings back the preset and its link together, and the next takes them away again.
    await s.undo();
    expect(s.state.tokens.stylePresets?.[CARD].name).toBe('Card surface');
    expect(s.state.pages[at.id].nodes.n_a.stylePresets).toEqual([CARD]);
    await s.redo();
    expect(s.state.tokens.stylePresets).toBeUndefined();
    expect(s.state.pages[at.id].nodes.n_a.stylePresets).toBeUndefined();
    await s.undo();
    await s.close();
    const reopened = await ProjectSession.open(dir, 'test');
    expect(reopened.state.tokens.stylePresets?.[CARD].styles).toEqual({ background: '#fafafa' });
    expect(reopened.state.pages[at.id].nodes.n_a.stylePresets).toEqual([CARD]);
    await reopened.close();
  });
});
