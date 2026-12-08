/**
 * A basic element's starting styles (#4172): what Insert gives an element is how it starts, kept beside its styles, so
 * only what the author changes since counts as a change, and a reset takes it back to how it was inserted. The site
 * renders its styles alone, exactly as before. A new project's starter content starts unchanged too; a theme pattern's
 * elements keep counting their styles, as they always have.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementNode, GraphNode, OwnerRef, ProjectState, ResponsiveStyles } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { pageLayout, pattern } from '@catalogue/content-dsl';
import { applyOperations, captureClipboard } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { tokenUsageCounts } from '@engine/tokens';
import { BASICS, basicSpec } from '@shared/insert-search';
import { insertOps } from '@shared/insert-at';
import { changedStyles, countStyleChanges, styleChanges, withStartStyles } from '@shared/start-styles';
import { restorePacks } from './fixtures/packs';

const SECTION = 'n_section01';

/** A blank site whose Home holds one empty Section, ready to take basic elements in its content. */
function blank(): { s: ProjectState; owner: OwnerRef } {
  const s = createStarterState('blank', 'Test Studio', false, 'foundation');
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  return {
    s: applyOperations(s, [{ type: 'node.insert', newNodeId: SECTION, owner, parentId: null, componentId: 'layout.section' }]).state,
    owner
  };
}

const at = (owner: OwnerRef) => ({ owner, parentId: SECTION, slot: 'content' });
const nodes = (s: ProjectState) => s.pages[s.site.homePageId].nodes;
const node = (s: ProjectState, id: string) => nodes(s)[id];
const changesOf = (n: GraphNode) => countStyleChanges(n.styles, n.startStyles);

/** Insert one of Insert's basic elements by its tile, as the Insert panel does; gives back the new node's ID. */
function insertBasic(s: ProjectState, owner: OwnerRef, id: string) {
  const basic = BASICS.find((b) => b.id === id)!;
  const ops = insertOps(at(owner), basicSpec(basic), 'element', 'n_inserted01');
  return { s: applyOperations(s, ops).state, id: 'n_inserted01', ops };
}

/** The node an Insert made and everything inside it. */
function made(s: ProjectState, id: string): GraphNode[] {
  const n = node(s, id);
  const kids = 'children' in n && Array.isArray(n.children) ? n.children : [];
  return [n, ...kids.flatMap((c) => made(s, c))];
}

const set = (owner: OwnerRef, nodeId: string, property: string, value: unknown, scope: 'base' | 'phone' | 'tablet' | 'desktop' = 'base') =>
  ({ type: 'node.setStyle', owner, nodeId, scope, property, value }) as EditOperation;

describe('a basic element straight from Insert', () => {
  it('starts with no style changes, every element and column layout of Insert → Elements, its starting values in effect', () => {
    const { s: start, owner } = blank();
    let styled = 0;
    for (const basic of BASICS) {
      const { s, id } = insertBasic(start, owner, basic.id);
      for (const n of made(s, id)) {
        if (n.styles) styled++;
        expect(changesOf(n), `${basic.name}: ${n.name ?? n.kind}`).toBe(0);
        // What it starts with is what it shows: its styles still hold every rule.
        expect(n.startStyles, `${basic.name}: ${n.name ?? n.kind}`).toEqual(n.styles);
      }
      expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    }
    expect(styled).toBeGreaterThan(BASICS.length / 2);
  });

  it('starts a Heading at Heading 2, and a 2 columns layout with its columns, with nothing to reset', () => {
    const { s: start, owner } = blank();
    let { s, id: grid } = insertBasic(start, owner, 'columns-2');
    const layout = node(s, grid) as ElementNode;
    expect(layout.styles).toEqual({
      base: { layout: 'grid', columns: 1, gap: { token: 'space.lg' } },
      tablet: { columns: 2 },
      desktop: { columns: 2 }
    });
    expect(layout.startStyles).toEqual(layout.styles);
    const [first, second] = layout.children;
    expect(node(s, first)).toMatchObject({ name: 'Column 1', styles: { base: { layout: 'stack', gap: { token: 'space.md' } } } });
    expect(node(s, second)).toMatchObject({ name: 'Column 2', styles: { base: { layout: 'stack', gap: { token: 'space.md' } } } });
    for (const cell of [first, second]) {
      expect(node(s, cell).startStyles).toEqual(node(s, cell).styles);
      expect(changesOf(node(s, cell))).toBe(0);
    }
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: first, primitive: 'heading', text: 'Hello' }]);
    s = r.state;
    const heading = node(s, r.results[0].nodeId as string);
    expect(heading.styles).toEqual({ base: { textStyle: { token: 'text.h2' } } });
    expect(changesOf(heading)).toBe(0);
  });

  it('starts an uneven layout with its own column sizes, spans and sticky sidebar as no changes', () => {
    const { s: start, owner } = blank();
    for (const id of ['bento', 'grid-12', 'split-5-7', 'split-7-5', 'sidebar-4-8', 'columns-4', 'card']) {
      const { s, id: grid } = insertBasic(start, owner, id);
      for (const n of made(s, grid)) expect(changesOf(n), `${id}: ${n.name}`).toBe(0);
    }
    const { s, id: grid } = insertBasic(start, owner, 'sidebar-4-8');
    const sidebar = node(s, (node(s, grid) as ElementNode).children[0]);
    expect(sidebar.name).toBe('Sidebar');
    expect(sidebar.startStyles?.desktop).toMatchObject({ position: 'sticky' });
    // The bento's featured tile starts with its span, as no change.
    const { s: bento, id: tiles } = insertBasic(start, owner, 'bento');
    const featured = node(bento, (node(bento, tiles) as ElementNode).children[0]);
    expect(featured.startStyles).toEqual(featured.styles);
    expect(featured.startStyles).toMatchObject({ desktop: { columnSpan: '2' } });
  });

  it('counts only what the author changes, and nothing for a value set back to how it started', () => {
    const { s: start, owner } = blank();
    const r = applyOperations(start, [{ type: 'node.insert', ...at(owner), primitive: 'heading' }]);
    const id = r.results[0].nodeId as string;
    let s = applyOperations(r.state, [set(owner, id, 'color', { token: 'color.brand' })]).state;
    expect(styleChanges(node(s, id).styles, node(s, id).startStyles)).toEqual([{ key: 'base', prop: 'color' }]);
    s = applyOperations(s, [set(owner, id, 'textStyle', { token: 'text.h3' })]).state;
    expect(changesOf(node(s, id))).toBe(2);
    // Back to Heading 2: the text style is as it started, and only the colour is a change.
    s = applyOperations(s, [set(owner, id, 'textStyle', { token: 'text.h2' })]).state;
    expect(changesOf(node(s, id))).toBe(1);
  });

  it('counts a starting rule taken away as a change, which a reset brings back', () => {
    const { s: start, owner } = blank();
    const { s: inserted, id } = insertBasic(start, owner, 'container');
    let s = applyOperations(inserted, [set(owner, id, 'gap', null)]).state;
    expect(node(s, id).styles?.base).not.toHaveProperty('gap');
    expect(changedStyles(node(s, id).styles, node(s, id).startStyles)).toEqual({ base: { gap: null } });
    expect(changesOf(node(s, id))).toBe(1);
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: id }]).state;
    expect(node(s, id).styles?.base).toMatchObject({ gap: { token: 'space.md' } });
    expect(changesOf(node(s, id))).toBe(0);
    // A Heading with its only rule gone has no styles left at all, and its reset still brings that rule back.
    const { s: heading, id: h } = insertBasic(start, owner, 'heading');
    s = applyOperations(heading, [set(owner, h, 'textStyle', null)]).state;
    expect(node(s, h).styles).toBeUndefined();
    expect(changesOf(node(s, h))).toBe(1);
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: h }]).state;
    expect(node(s, h).styles).toEqual({ base: { textStyle: { token: 'text.h2' } } });
  });

  it('resets to how it was inserted: a 2 columns layout keeps its columns, a Container its stacking, an Image its corners', () => {
    const { s: start, owner } = blank();
    const cases: Array<[string, EditOperation[] | ((id: string) => EditOperation[])]> = [
      ['columns-2', (id) => [set(owner, id, 'columns', 4, 'desktop'), set(owner, id, 'gap', { token: 'space.sm' })]],
      ['container', (id) => [set(owner, id, 'layout', 'row'), set(owner, id, 'paddingBlock', null), set(owner, id, 'opacity', 0.5)]],
      ['image', (id) => [set(owner, id, 'radius', null), set(owner, id, 'opacity', 0.5)]],
      ['heading', (id) => [set(owner, id, 'textStyle', { token: 'text.h3' })]]
    ];
    for (const [basic, edits] of cases) {
      const { s: inserted, id } = insertBasic(start, owner, basic);
      const before = structuredClone(node(inserted, id).styles);
      const edited = applyOperations(inserted, typeof edits === 'function' ? edits(id) : edits).state;
      expect(changesOf(node(edited, id)), basic).toBeGreaterThan(0);
      const reset = applyOperations(edited, [{ type: 'node.resetStyles', owner, nodeId: id }]);
      expect(node(reset.state, id).styles, basic).toEqual(before);
      expect(changesOf(node(reset.state, id)), basic).toBe(0);
      // What it was reset to is its own copy: a later edit leaves how it started as it was.
      const again = applyOperations(reset.state, [set(owner, id, 'opacity', 0.3)]).state;
      expect(node(again, id).startStyles, basic).toEqual(before);
      expect(changesOf(node(again, id)), basic).toBe(1);
    }
  });

  it('resets one size, or one state, back to its starting rules there and nowhere else', () => {
    const { s: start, owner } = blank();
    const { s: inserted, id } = insertBasic(start, owner, 'columns-3');
    let s = applyOperations(inserted, [
      set(owner, id, 'columns', 4, 'desktop'),
      // Tablet starts with two columns of its own (#4136); three is a change a Desktop reset must leave alone.
      set(owner, id, 'columns', 3, 'tablet'),
      set(owner, id, 'gap', { token: 'space.sm' }),
      { type: 'node.setStyle', owner, nodeId: id, scope: 'desktop', state: 'hover', property: 'opacity', value: 0.8 }
    ]).state;
    expect(changesOf(node(s, id))).toBe(4);
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: id, scope: 'desktop' }]).state;
    // Desktop is back to its three columns, its hover change gone with it; the changes for all sizes and for Tablet stay.
    expect(node(s, id).styles).toEqual({
      base: { layout: 'grid', columns: 1, gap: { token: 'space.sm' } },
      tablet: { columns: 3 },
      desktop: { columns: 3 }
    });
    expect(changesOf(node(s, id))).toBe(2);
    s = applyOperations(s, [
      { type: 'node.setStyle', owner, nodeId: id, scope: 'base', state: 'hover', property: 'opacity', value: 0.8 },
      { type: 'node.resetStyles', owner, nodeId: id, state: 'hover' }
    ]).state;
    expect(changesOf(node(s, id))).toBe(2);
    expect(node(s, id).styles?.desktop).toEqual({ columns: 3 });
    // A starting rule for a state comes back with that state's reset, and the resting rules are left alone.
    const r = applyOperations(start, [
      { type: 'node.insert', ...at(owner), primitive: 'stack', startStyles: { 'base:hover': { opacity: 0.9 } } }
    ]);
    const stack = r.results[0].nodeId as string;
    s = applyOperations(r.state, [
      { type: 'node.setStyle', owner, nodeId: stack, scope: 'base', state: 'hover', property: 'opacity', value: 0.5 },
      set(owner, stack, 'opacity', 0.7)
    ]).state;
    expect(changesOf(node(s, stack))).toBe(2);
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: stack, state: 'hover' }]).state;
    expect(node(s, stack).styles?.['base:hover']).toEqual({ opacity: 0.9 });
    expect(node(s, stack).styles?.base).toMatchObject({ opacity: 0.7 });
    expect(changesOf(node(s, stack))).toBe(1);
  });

  it('exports the same site as before: what it started with is the editor’s alone', () => {
    const { s: start, owner } = blank();
    const { s } = insertBasic(start, owner, 'columns-2');
    const withStart = applyOperations(s, [{ type: 'node.insert', ...at(owner), primitive: 'badge', text: 'New' }]).state;
    const without = structuredClone(withStart);
    for (const n of Object.values(nodes(without))) delete n.startStyles;
    const files = (st: ProjectState) => Object.fromEntries(generateProject(st));
    expect(files(withStart)).toEqual(files(without));
    expect(JSON.stringify(files(withStart))).not.toContain('startStyles');
  });

  it('keeps how it started through a copy, and a copy’s own changes count as they did', () => {
    const { s: start, owner } = blank();
    const { s: inserted, id } = insertBasic(start, owner, 'columns-2');
    let s = applyOperations(inserted, [set(owner, id, 'columns', 4, 'desktop')]).state;
    const r = applyOperations(s, [{ type: 'node.duplicate', owner, nodeId: id }]);
    s = r.state;
    const copy = r.results[0].nodeId as string;
    expect(copy).not.toBe(id);
    expect(changesOf(node(s, copy))).toBe(1);
    for (const c of (node(s, copy) as ElementNode).children) expect(changesOf(node(s, c))).toBe(0);
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: copy }]).state;
    expect(node(s, copy).styles?.desktop).toEqual({ columns: 2 });
  });

  it('pastes a copy whose starting rule names a site style since removed, with only that rule counted as a change', () => {
    const { s: start, owner } = blank();
    const r = applyOperations(start, [{ type: 'token.create', group: 'space', label: 'Roomy', value: '3rem' }]);
    const roomy = r.results[0].tokenId as string;
    const { s: inserted, id } = insertBasic(r.state, owner, 'stack');
    expect(node(inserted, id).startStyles?.base).toMatchObject({ layout: 'stack', gap: { token: 'space.md' } });
    // It started with a gap of Roomy, since changed to Small: only how it started names Roomy when it is copied.
    let s = structuredClone(inserted);
    nodes(s)[id].startStyles!.base!.gap = { token: roomy };
    // And a text style the other project lacks, written as its bare ID as a theme's layouts write it.
    nodes(s)[id].startStyles!.base!.textStyle = 'text.gone';
    s = applyOperations(s, [set(owner, id, 'gap', { token: 'space.sm' })]).state;
    const clip = captureClipboard(s, s.site.homePageId, id);
    s = applyOperations(s, [{ type: 'token.remove', tokenId: roomy }]).state;
    const pasted = applyOperations(s, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner, parentId: SECTION, slot: 'content' }], {
      clipboards: [clip]
    });
    const copy = node(pasted.state, pasted.results[0].nodeId as string);
    // The rule naming Roomy goes; the rest of how it started stays, so its reset keeps it a stack.
    expect(copy.startStyles?.base).toEqual({ layout: 'stack' });
    expect(styleChanges(copy.styles, copy.startStyles)).toEqual([{ key: 'base', prop: 'gap' }]);
    expect(validateState(pasted.state).filter((d) => d.severity === 'error')).toEqual([]);
    const reset = applyOperations(pasted.state, [{ type: 'node.resetStyles', owner, nodeId: copy.id }]).state;
    expect(node(reset, copy.id).styles).toEqual({ base: { layout: 'stack' } });
  });

  it('starts an element the assistant inserts the same way, and keeps the styles it sets after as its changes', () => {
    const { s: start, owner } = blank();
    const r = applyOperations(start, [{ type: 'node.insert', ...at(owner), primitive: 'grid' }]);
    const id = r.results[0].nodeId as string;
    expect(changesOf(node(r.state, id))).toBe(0);
    const s = applyOperations(r.state, [set(owner, id, 'columns', 2, 'desktop')]).state;
    expect(changesOf(node(s, id))).toBe(1);
  });

  it('takes starting styles only for a basic element, checked as the Inspector checks a style', () => {
    const { s, owner } = blank();
    expect(() =>
      applyOperations(s, [{ type: 'node.insert', ...at(owner), componentId: 'layout.section', startStyles: { base: { gap: '1rem' } } }])
    ).toThrow(/Only a basic element starts with styles/);
    expect(() =>
      applyOperations(s, [{ type: 'node.insert', ...at(owner), primitive: 'grid', startStyles: { base: { columns: 'lots' } } }])
    ).toThrow();
    expect(() =>
      applyOperations(s, [{ type: 'node.insert', ...at(owner), primitive: 'grid', startStyles: { sideways: { columns: 2 } } }])
    ).toThrow(/not a size/);
  });

  it('reports starting styles kept where a reset can’t use them', () => {
    const { s, owner } = blank();
    const broken = structuredClone(s);
    (nodes(broken)[SECTION] as unknown as { startStyles: ResponsiveStyles }).startStyles = { base: { gap: '1rem' } };
    expect(validateState(broken).filter((d) => d.code === 'START_STYLES_INVALID')).toHaveLength(1);
    const { s: inserted, id } = insertBasic(s, owner, 'heading');
    const odd = structuredClone(inserted);
    (nodes(odd)[id] as unknown as { startStyles: unknown }).startStyles = { base: 'h2' };
    expect(validateState(odd).filter((d) => d.code === 'START_STYLES_INVALID')).toHaveLength(1);
    // Nor a size that isn't one, or a background picture the library may take away.
    for (const startStyles of [
      { sideways: { textStyle: { token: 'text.h2' } } },
      { base: { backgroundImage: { layers: [{ type: 'image', assetId: 'as_gone' }] } } }
    ]) {
      const bad = structuredClone(inserted);
      (nodes(bad)[id] as unknown as { startStyles: unknown }).startStyles = startStyles;
      expect(
        validateState(bad).filter((d) => d.code === 'START_STYLES_INVALID'),
        JSON.stringify(startStyles)
      ).toHaveLength(1);
    }
    // Colour and gradient layers alone name no picture (#4602).
    const faded = structuredClone(inserted);
    (nodes(faded)[id] as unknown as { startStyles: unknown }).startStyles = {
      base: { backgroundImage: { layers: [{ type: 'color', color: '#00000080' }] } }
    };
    expect(validateState(faded).filter((d) => d.code === 'START_STYLES_INVALID')).toEqual([]);
  });

  it('never keeps a background picture as how it started: the library replaces and removes those wherever they show', () => {
    const n = withStartStyles({
      id: 'n_band',
      kind: 'element',
      tag: 'div',
      children: [],
      styles: {
        base: { backgroundImage: { layers: [{ type: 'image', assetId: 'as_photo' }] }, paddingBlock: { token: 'space.lg' } },
        phone: { backgroundImage: { layers: [{ type: 'image', assetId: 'as_photo' }] } }
      }
    } as ElementNode);
    expect(n.startStyles).toEqual({ base: { paddingBlock: { token: 'space.lg' } } });
    expect(styleChanges(n.styles, n.startStyles)).toEqual([
      { key: 'base', prop: 'backgroundImage' },
      { key: 'phone', prop: 'backgroundImage' }
    ]);
    // Colour and gradient layers alone (#4602) name no picture: they are kept as any other style, and pass validation.
    const fade = { layers: [{ type: 'gradient', gradient: 'linear-gradient(#000, #fff)' }] };
    const g = withStartStyles({
      id: 'n_fade',
      kind: 'element',
      tag: 'div',
      children: [],
      styles: { base: { backgroundImage: fade } }
    } as ElementNode);
    expect(g.startStyles).toEqual({ base: { backgroundImage: fade } });
    expect(styleChanges(g.styles, g.startStyles)).toEqual([]);
  });

  it('saves a starting rule naming a site style the site has lost, and its reset leaves that rule out for good', () => {
    const { s: start, owner } = blank();
    const { s: inserted, id } = insertBasic(start, owner, 'container');
    const s = structuredClone(inserted);
    nodes(s)[id].startStyles!.base!.gap = { token: 'space.gone' };
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    const reset = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: id }]).state;
    expect(node(reset, id).styles?.base).not.toHaveProperty('gap');
    expect(node(reset, id).styles?.base).toMatchObject({ layout: 'stack' });
    // Gone from how it started too, so nothing is left counting as a change.
    expect(node(reset, id).startStyles?.base).not.toHaveProperty('gap');
    expect(changesOf(node(reset, id))).toBe(0);
    // A text style written as its bare ID, as a theme's own layouts write it, is read the same way.
    const { s: withHeading, id: h } = insertBasic(start, owner, 'heading');
    const bare = structuredClone(withHeading);
    nodes(bare)[h].startStyles = { base: { textStyle: 'text.gone' } };
    let r = applyOperations(bare, [{ type: 'node.resetStyles', owner, nodeId: h }]).state;
    expect(node(r, h).styles).toBeUndefined();
    expect(node(r, h).startStyles).toBeUndefined();
    nodes(bare)[h].startStyles = { base: { textStyle: 'text.h3' } };
    r = applyOperations(bare, [{ type: 'node.resetStyles', owner, nodeId: h }]).state;
    expect(node(r, h).styles).toEqual({ base: { textStyle: 'text.h3' } });
    expect(changesOf(node(r, h))).toBe(0);
  });
});

describe('site styles an element started with', () => {
  it('follow a site style replaced everywhere, without counting as uses of it', () => {
    const { s: start, owner } = blank();
    let r = applyOperations(start, [{ type: 'token.create', group: 'space', label: 'Roomy', value: '3rem' }]);
    const roomy = r.results[0].tokenId as string;
    const { s: inserted, id } = insertBasic(r.state, owner, 'container');
    // Its gap moved off Medium by hand: only the starting style still names it.
    let s = applyOperations(inserted, [set(owner, id, 'gap', { token: 'space.sm' })]).state;
    const uses = tokenUsageCounts(s)['space.md'] ?? 0;
    r = applyOperations(s, [{ type: 'token.replace', tokenId: 'space.md', withTokenId: roomy }]);
    s = r.state;
    expect(r.results[0].replaced).toBe(uses);
    expect(node(s, id).startStyles?.base).toMatchObject({ gap: { token: roomy } });
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: id }]).state;
    expect(node(s, id).styles?.base).toMatchObject({ gap: { token: roomy } });
    expect(changesOf(node(s, id))).toBe(0);
  });

  it('keep the value of a site style removed when only they name it, so a reset never names one that is gone', () => {
    const { s: start, owner } = blank();
    let r = applyOperations(start, [{ type: 'token.create', group: 'space', label: 'Roomy', value: '3rem' }]);
    const roomy = r.results[0].tokenId as string;
    const { s: inserted, id } = insertBasic(r.state, owner, 'container');
    // A starting style naming Roomy, as a copy of an element made where Roomy was its gap would hold.
    let s = structuredClone(inserted);
    nodes(s)[id].startStyles!.base!.gap = { token: roomy };
    expect(tokenUsageCounts(s)[roomy] ?? 0).toBe(0);
    s = applyOperations(s, [{ type: 'token.remove', tokenId: roomy }]).state;
    expect(tokenUsageCounts(s)).not.toHaveProperty(roomy);
    expect(JSON.stringify(s.tokens)).not.toContain(roomy);
    expect(node(s, id).startStyles?.base?.gap).toBe('3rem');
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: id }]).state;
    expect(node(s, id).styles?.base?.gap).toBe('3rem');
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('leave an unused site style that refers to one gone free to be removed, their rule naming it going with it', () => {
    const { s: start, owner } = blank();
    const r = applyOperations(start, [{ type: 'token.create', group: 'space', label: 'Broken', value: '3rem' }]);
    const broken = r.results[0].tokenId as string;
    const { s: inserted, id } = insertBasic(r.state, owner, 'container');
    const s = structuredClone(inserted);
    s.tokens.custom.find((t) => t.id === broken)!.value = { token: 'space.gone' } as never;
    nodes(s)[id].startStyles!.base!.gap = { token: broken };
    const removed = applyOperations(s, [{ type: 'token.remove', tokenId: broken }]).state;
    expect(removed.tokens.custom.some((t) => t.id === broken)).toBe(false);
    expect(node(removed, id).startStyles?.base).not.toHaveProperty('gap');
    expect(node(removed, id).startStyles?.base).toMatchObject({ layout: 'stack' });
  });
});

describe('a page width replacing a site style an element started with', () => {
  it('leaves that starting rule its value, since padding of a page width would push the page sideways', () => {
    const { s: start, owner } = blank();
    let r = applyOperations(start, [{ type: 'token.create', group: 'container', label: 'Roomy gutter', value: '3rem' }]);
    const gutter = r.results[0].tokenId as string;
    const { s: inserted, id } = insertBasic(r.state, owner, 'container');
    let s = structuredClone(inserted);
    nodes(s)[id].startStyles!.base!.paddingInline = { token: gutter };
    r = applyOperations(s, [{ type: 'token.remove', tokenId: gutter, replacementTokenId: 'container.content' }]);
    s = r.state;
    expect(node(s, id).startStyles?.base?.paddingInline).toBe('3rem');
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    s = applyOperations(s, [{ type: 'node.resetStyles', owner, nodeId: id }]).state;
    expect(node(s, id).styles?.base?.paddingInline).toBe('3rem');
  });
});

describe('content from a theme', () => {
  let original: ThemePack[];
  beforeAll(() => {
    original = listThemes();
    const foundation = getTheme('foundation');
    registerPacks(
      original.map((p) =>
        p.id === foundation.id
          ? {
              ...p,
              patterns: [
                ...(p.patterns ?? []),
                pattern({ id: 'loose-heading', name: 'A heading', description: 'One heading.', category: 'text' }, (b) => [
                  b.text('h', 'h2', 'Hello', { styles: { textStyle: { token: 'text.h2' }, color: { token: 'color.brand' } } })
                ])
              ],
              pageLayouts: [
                ...(p.pageLayouts ?? []),
                pageLayout({ id: 'loose-page', name: 'Loose', description: 'A heading.', category: 'other' }, (b) => [
                  b.el('band', 'div', { styles: { layout: 'stack', gap: { token: 'space.lg' } } }, [
                    b.text('h', 'h1', 'Hello', { styles: { textStyle: { token: 'text.h1' } } })
                  ])
                ])
              ]
            }
          : p
      )
    );
  });
  afterAll(async () => {
    await restorePacks();
  });

  it('starts a new project’s starter content with no changes', () => {
    const s = createStarterState('journal', 'Test Journal', false, 'foundation');
    const layout = Object.values(s.collections).flatMap((c) => Object.values(c.settings.template?.nodes ?? {}));
    const styled = layout.filter((n) => n.kind !== 'instance' && n.styles);
    expect(styled.length).toBeGreaterThan(0);
    for (const n of styled) expect(changesOf(n), n.name ?? n.kind).toBe(0);
    for (const p of Object.values(s.pages))
      for (const n of Object.values(p.nodes)) if (n.kind !== 'instance') expect(changesOf(n), n.name ?? n.kind).toBe(0);
  });

  it('starts a new collection’s layout, and a new page from a layout, with no changes', () => {
    const s = createStarterState('blank', 'Test Studio', false, 'foundation');
    let r = applyOperations(s, [{ type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial' }]);
    const template = Object.values(r.state.collections.notes.settings.template?.nodes ?? {}).filter(
      (n) => n.kind !== 'instance' && n.styles
    );
    expect(template.length).toBeGreaterThan(0);
    for (const n of template) expect(changesOf(n)).toBe(0);
    r = applyOperations(r.state, [{ type: 'page.create', title: 'Loose', route: '/loose/', layoutId: 'loose-page' }]);
    const page = r.state.pages[r.results[0].pageId as string];
    const band = page.nodes[page.rootIds[0]] as ElementNode;
    expect(band.styles).toEqual({ base: { layout: 'stack', gap: { token: 'space.lg' } } });
    expect(changesOf(band)).toBe(0);
    const heading = page.nodes[band.children[0]];
    expect(heading.styles).toEqual({ base: { textStyle: { token: 'text.h1' } } });
    expect(changesOf(heading)).toBe(0);
  });

  it('starts a new record layout as it is finished, its tighter band on a phone and its fields included, with no changes', () => {
    const s = createStarterState('blank', 'Test Studio', false, 'foundation');
    const r = applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'team',
        kind: 'structured',
        singularName: 'Team member',
        route: '/team/',
        pages: { detail: true, archive: false },
        fields: { role: { type: 'string', label: 'Role' }, website: { type: 'link', label: 'Website' } }
      }
    ]);
    const layout = Object.values(r.state.collections.team.settings.template?.nodes ?? {});
    const styled = layout.filter((n) => n.kind !== 'instance' && n.styles);
    // The band the name and facts sit in gets a smaller padding on a phone once the layout is put together.
    expect(styled.some((n) => n.styles?.phone?.paddingBlock)).toBe(true);
    for (const n of styled) expect(changesOf(n), n.name ?? n.kind).toBe(0);
    for (const n of styled) expect(n.startStyles, n.name ?? n.kind).toEqual(n.styles);
  });

  it('places a pattern’s elements with their styles as changes, as before', () => {
    const { s, owner } = blank();
    const r = applyOperations(s, [{ type: 'pattern.insert', owner, parentId: null, patternId: 'loose-heading' }]);
    const heading = node(r.state, r.results[0].nodeId as string);
    expect(heading.startStyles).toBeUndefined();
    expect(changesOf(heading)).toBe(2);
    // Its reset clears them, as it always has.
    const reset = applyOperations(r.state, [{ type: 'node.resetStyles', owner, nodeId: heading.id }]).state;
    expect(node(reset, heading.id).styles).toBeUndefined();
  });
});
