/**
 * Site styles → Yours says where a style is used, and agrees with what Remove refuses (#2308). A style named in CSS
 * text (`var(--so-…)`) showed "Not used" and its one-click Remove failed, and links from the dark palette, archive
 * layouts and unplaced components were counted but never named.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InstanceNode, OwnerRef, ProjectState, TokenDef } from '@shared/types';
import { P } from '@catalogue/dsl';
import { tokenVar } from '@shared/styles';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { allTrees } from '@engine/tree';
import { darkBlocksKeep, literalTokenUses, tokenPropUsageCounts, tokenUsageCounts, tokenUsePlaces } from '@engine/tokens';
import { createMirror } from '../../src/renderer/src/lib/project-worker/mirror';
import type { FromWorker, QueryHandler } from '../../src/renderer/src/lib/project-worker/protocol';
import { tokenUsage, tokenUsageQuery, unusedStyles, type TokenUsage } from '../../src/renderer/src/lib/project-worker/queries/token-uses';
import usageAnswer from '../../src/renderer/src/lib/project-worker/queries/token-usage.worker-query';
import { effectiveTokens } from '@engine/effective-tokens';

const TEAL = 'color.custom-teal';
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const tree = (s: ProjectState, owner: OwnerRef) => allTrees(s).find((t) => t.owner.kind === owner.kind && t.owner.id === owner.id)!;
const homeOwner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
/** A colour the theme declares, other than Teal: a replacement the engine would otherwise accept. */
const themeColour = (s: ProjectState): TokenDef =>
  getTheme(s.site.themeId).tokens.find((t) => t.group === 'color' && typeof t.value === 'string')!;

function withTeal(): ProjectState {
  return run(createStarterState('business', 'Test Studio', false), {
    type: 'token.create',
    group: 'color',
    label: 'Teal',
    value: '#008080'
  });
}

/** Sets one node's base colour in a tree, as stored data. */
function colour(s: ProjectState, owner: OwnerRef, value: unknown): ProjectState {
  const next = structuredClone(s);
  const t = tree(next, owner);
  const node = t.tree.nodes[t.tree.rootIds[0]];
  node.styles = { ...node.styles, base: { ...node.styles?.base, color: value as never } };
  return next;
}

/** A collection with an index page laid out by a layout of its own, which places a contact form. */
function withArchive(): ProjectState {
  return run(
    withTeal(),
    {
      type: 'collection.create',
      collectionId: 'notes',
      name: 'Notes',
      kind: 'editorial',
      route: '/notes/',
      pages: { detail: true, archive: true }
    },
    { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' },
    { type: 'node.insert', newNodeId: 'n_archived', owner: { kind: 'archive', id: 'notes' }, parentId: null, componentId: 'contact.form' }
  );
}

describe('where a site style is written as a CSS variable (#2308)', () => {
  it('names the page, and Remove refuses until it changes, whatever replaces it', () => {
    const base = withTeal();
    const other = themeColour(base).id;
    const s = colour(base, homeOwner(base), 'var(--so-color-custom-teal)');
    const home = s.pages[s.site.homePageId].title;
    // No link counts it, so the panel must read the written places to know it is in use.
    expect(tokenUsageCounts(s)[TEAL]).toBeUndefined();
    expect(literalTokenUses(s, TEAL)).toEqual([home]);
    expect(literalTokenUses(s, other)).toEqual([]);
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: TEAL, replacementTokenId: other }])).toThrow(
      `"Teal" is written into ${home}. Change those first.`
    );
    // Written as a link instead, the same replacement goes through.
    const linked = colour(base, homeOwner(base), { token: TEAL });
    expect(applyOperations(linked, [{ type: 'token.remove', tokenId: TEAL, replacementTokenId: other }]).state.tokens.custom).toEqual([]);
  });

  it('names other styles by their names, the site’s own CSS, and a variant of a project component', () => {
    let s = run(withTeal(), { type: 'token.create', group: 'color', label: 'Ocean', value: '#0000ff' });
    const home = homeOwner(s);
    const made = applyOperations(s, [
      { type: 'component.createFromNode', owner: home, nodeId: tree(s, home).tree.rootIds[0], name: 'Band' }
    ]);
    s = structuredClone(made.state);
    s.tokens.custom.find((c) => c.label === 'Ocean')!.value = 'var(--so-color-custom-teal)';
    s.site.globalCss = '.x { border-color: var( --so-color-custom-teal ); }';
    const def = s.components[made.results[0].definitionId as string];
    const nodeId = def.tree!.rootIds[0];
    def.variantAxes = {
      tone: {
        label: 'Tone',
        default: 'plain',
        options: {
          plain: { label: 'Plain' },
          teal: { label: 'Teal', styles: { [nodeId]: { base: { color: 'VAR(--so-color-custom-teal)' } } } }
        }
      }
    } as never;
    expect(literalTokenUses(s, TEAL)).toEqual(['Band', 'the site style "Ocean"', "the site's custom CSS"]);
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: TEAL }])).toThrow(
      '"Teal" is written into Band, the site style "Ocean", the site\'s custom CSS. Change those first.'
    );
    // A longer variable that starts the same, or another style's, is not this style.
    s.site.globalCss = '.x { color: var(--so-color-custom-teal-2); background: var(--so-color-custom-ocean); }';
    expect(literalTokenUses(s, TEAL)).not.toContain("the site's custom CSS");
  });
});

describe('where a site style is linked (#2308)', () => {
  it('names every link it counts: the dark palette, an archive layout, and a component not placed anywhere', () => {
    let s = withArchive();
    const home = homeOwner(s);
    const dark = themeColour(s);
    const made = applyOperations(s, [
      { type: 'component.createFromNode', owner: home, nodeId: tree(s, home).tree.rootIds[0], name: 'Teal band' }
    ]);
    const defId = made.results[0].definitionId as string;
    // Taken off the page again: the definition stays in the project, unplaced.
    s = run(made.state, { type: 'node.remove', owner: home, nodeId: made.results[0].nodeId as string });
    expect(
      allTrees(s)
        .flatMap((t) => Object.values(t.tree.nodes))
        .some((n) => n.kind === 'instance' && n.definitionId === defId)
    ).toBe(false);
    s = colour(s, { kind: 'component', id: defId }, { token: TEAL });
    s = colour(s, { kind: 'archive', id: 'notes' }, { token: TEAL });
    s = structuredClone(s);
    s.tokens.darkOverrides = { ...s.tokens.darkOverrides, [dark.id]: { token: TEAL } as never };

    const places = tokenUsePlaces(s).get(TEAL)!;
    expect([...places.components.entries()]).toEqual([[defId, 'Teal band']]);
    expect([...places.shared.entries()]).toEqual([['archive:notes', 'Notes archive layout']]);
    expect([...places.dark.entries()]).toEqual([[dark.id, dark.label]]);
    expect([...places.pages.values()]).toEqual([]);
    expect([...places.styles.values()]).toEqual([]);
    // Each counted link is one of those named.
    expect(tokenUsageCounts(s)[TEAL]).toBe(3);
  });

  it('names a style whose saved value follows it, even one the theme no longer declares', () => {
    const s = structuredClone(withTeal());
    s.tokens.overrides['color.retired'] = { token: TEAL } as never;
    expect(effectiveTokens(s).some((t) => t.id === 'color.retired')).toBe(false);
    expect(tokenUsageCounts(s)[TEAL]).toBe(1);
    expect([...tokenUsePlaces(s).get(TEAL)!.styles.entries()]).toEqual([['color.retired', 'color.retired']]);
  });

  it('files a token property chosen in an archive layout under that layout', () => {
    const s = structuredClone(withArchive());
    const node = tree(s, { kind: 'archive', id: 'notes' }).tree.nodes.n_archived as InstanceNode;
    // A tint the placement chooses, from a token property its design has.
    const def = s.components[node.definitionId];
    def.properties = { ...def.properties, tint: P.token('Tint', 'color', themeColour(s).id) };
    node.props.tint = { token: TEAL };
    // The same value under a key the design has no token property for is not a choice of a style.
    node.props.stray = { token: TEAL };
    expect([...tokenUsePlaces(s).get(TEAL)!.shared.entries()]).toEqual([['archive:notes', 'Notes archive layout']]);
    expect(tokenUsageCounts(s)[TEAL]).toBe(1);
  });
});

describe('token usage, worked out by the project worker (#4301)', () => {
  const OCEAN = 'color.custom-ocean';
  /** The worker's answer for `state`, as the editor receives it: cloned on its way, and how many parts it took. */
  function answer(state: ProjectState): { value: TokenUsage; parts: number } {
    const sent: FromWorker[] = [];
    const tasks: Array<() => void> = [];
    // Each step of the work reads the clock once: a part ends after every step.
    let clock = 0;
    const mirror = createMirror(
      [usageAnswer] as QueryHandler[],
      {
        post: (m) => void sent.push(structuredClone(m)),
        install: () => undefined,
        later: (fn) => void tasks.push(fn),
        now: () => (clock += 100)
      },
      1
    );
    const stamp = { opening: 'w1', seq: 1, revision: 1, packs: 1 };
    mirror.receive({ kind: 'seed', stamp, state: structuredClone(state), packs: [] });
    mirror.receive({ kind: 'query', id: 1, stamp, query: tokenUsageQuery.id, input: undefined });
    let parts = 0;
    while (tasks.length) (parts++, tasks.shift()!());
    const [m] = sent;
    if (m?.kind !== 'answer') throw new Error(`No answer: ${JSON.stringify(m)}`);
    return { value: m.value as TokenUsage, parts };
  }

  /** A project that uses Teal every way Site styles counts and names one, and Ocean in a project component's design. */
  function usingTeal(): ProjectState {
    const base = run(withArchive(), { type: 'token.create', group: 'color', label: 'Ocean', value: '#0000ff' });
    const home = homeOwner(base);
    const made = applyOperations(base, [
      { type: 'component.createFromNode', owner: home, nodeId: tree(base, home).tree.rootIds[0], name: 'Ocean band' }
    ]);
    const defId = made.results[0].definitionId as string;
    let s = colour(made.state, { kind: 'component', id: defId }, { token: OCEAN });
    s = structuredClone(colour(s, { kind: 'archive', id: 'notes' }, { token: TEAL }));
    // A tint the archive's contact form chooses, from a token property its design has.
    const node = tree(s, { kind: 'archive', id: 'notes' }).tree.nodes.n_archived as InstanceNode;
    const def = s.components[node.definitionId];
    def.properties = { ...def.properties, tint: P.token('Tint', 'color', themeColour(s).id) };
    node.props.tint = { token: TEAL };
    s.tokens.overrides['color.retired'] = { token: TEAL } as never;
    // Another value in the dark palette, while the archive sets Teal directly: its value cannot be kept on removal. A
    // theme colour follows Teal in the dark palette too.
    s.tokens.darkOverrides = { ...s.tokens.darkOverrides, [TEAL]: '#00ffff', [themeColour(s).id]: { token: TEAL } as never };
    s.site.globalCss = '.x { color: var(--so-color-custom-teal); }';
    return s;
  }

  it('names the places Site styles names, and counts the uses Yours counts, for each style', () => {
    const s = usingTeal();
    const { value } = answer(s);
    expect(value).toEqual(tokenUsage(s));
    expect(value.places).toEqual(tokenUsePlaces(s));
    const teal = value.places.get(TEAL)!;
    expect([...teal.shared.keys()]).toEqual(['archive:notes']);
    expect([...teal.styles.keys()]).toEqual(['color.retired']);
    expect([...teal.dark.keys()]).toEqual([themeColour(s).id]);
    expect([...value.places.get(OCEAN)!.components.values()]).toEqual(['Ocean band']);
    expect(value.counts).toEqual(tokenUsageCounts(s));
    expect(value.counts[TEAL]).toBe(4);
    expect(value.counts[OCEAN]).toBe(1);
    expect(value.props).toEqual(tokenPropUsageCounts(s));
    expect(value.props[TEAL]).toBe(1);
    expect(value.written).toEqual({ [TEAL]: ["the site's custom CSS"], [OCEAN]: [] });
    // Ocean is set directly too, but looks the same in both palettes.
    expect(value.darkBlocked).toEqual([TEAL]);
    expect(s.tokens.custom.map((c) => darkBlocksKeep(s, c))).toEqual([true, false]);
  });

  it('blocks keeping a colour’s value only while a style sets it directly and the dark palette differs', () => {
    const s = usingTeal();
    const same = structuredClone(s);
    same.tokens.darkOverrides = { ...same.tokens.darkOverrides, [TEAL]: '#008080' };
    expect(answer(same).value.darkBlocked).toEqual([]);
    // Used only through a style that follows it and a token property, never set directly: still in use, not blocked.
    const followed = structuredClone(s);
    const archive = tree(followed, { kind: 'archive', id: 'notes' }).tree;
    delete archive.nodes[archive.rootIds[0]].styles!.base!.color;
    expect(answer(followed).value.counts[TEAL]).toBe(3);
    expect(darkBlocksKeep(followed, followed.tokens.custom[0])).toBe(false);
    expect(answer(followed).value.darkBlocked).toEqual([]);
  });

  it('is worked out in parts, so a change or a cancel is taken between its walks', () => {
    expect(answer(usingTeal()).parts).toBeGreaterThan(1);
  });
});

describe('Site styles → Yours (#2308)', () => {
  vi.stubGlobal('window', {
    builder: {},
    platform: 'darwin',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false })
  });
  /** Renderer code, outside the Node type-check project: loaded by path at run time. */
  const PANEL = '../../src/renderer/src/panels/CustomTokens';
  type Row = {
    t: TokenDef;
    fresh: boolean;
    uses: number;
    propUses: number;
    where: string[];
    written: string[];
    tokens: TokenDef[];
    state: ProjectState;
    open: boolean;
    onOpen: () => void;
    onEditText: () => void;
  };
  const load = async () =>
    (await import(/* @vite-ignore */ PANEL)) as {
      CustomTokens: FunctionComponent<{ state: ProjectState; onEditText: () => void }>;
      StyleRow: FunctionComponent<Row>;
    };
  const badge = (html: string) => /ss-custom-uses">([^<]*)</.exec(html)?.[1];
  const list = async (state: ProjectState) =>
    renderToStaticMarkup(createElement((await load()).CustomTokens, { state, onEditText: () => {} }));

  it('marks a style written as a CSS variable as in use, and asks before removing it', async () => {
    const base = withTeal();
    // Not used: no count at all (only styles in use carry one), and Trash removes it at once, opening nothing.
    expect(badge(await list(base))).toBeUndefined();
    expect(await list(base)).toContain('aria-label="Remove Teal"><svg');
    const written = colour(base, homeOwner(base), 'var(--so-color-custom-teal)');
    expect(badge(await list(written))).toBe('Used in CSS');
    // A style in use asks first, which the tooltip says as the button's description; there is no native title.
    expect(await list(written)).toContain('aria-description="Shows where it is used first"');
    expect(await list(written)).not.toContain('title="Remove');
    expect(await list(base)).not.toContain('aria-description');
    expect(await list(written)).toMatch(/aria-label="Remove Teal" aria-expanded="false" aria-controls="[^"]+"/);
    const linked = colour(base, { kind: 'shell', id: 'header' }, { token: TEAL });
    expect(badge(await list(linked))).toBe('1 use');
    const both = colour(written, { kind: 'shell', id: 'header' }, { token: TEAL });
    expect(badge(await list(both))).toBe('1 use + CSS');
  });

  it('says where an open style is written, and which variable', async () => {
    const { StyleRow } = await load();
    const s = withTeal();
    const t = s.tokens.custom[0];
    const html = renderToStaticMarkup(
      createElement(StyleRow, {
        t,
        fresh: false,
        uses: 0,
        propUses: 0,
        where: [],
        written: ['Home', 'the site’s custom CSS'],
        tokens: effectiveTokens(s),
        state: s,
        open: true,
        onOpen: () => {},
        onEditText: () => {}
      })
    );
    expect(html).toContain(
      'Written into <strong>Home, the site’s custom CSS</strong> as <span class="mono">--so-color-custom-teal</span>.'
    );
    expect(html).not.toContain('ss-custom-used-in">Used in');
  });
});

describe('the styles nothing uses, as Project health lists them (#5307)', () => {
  const unused = (s: ProjectState) => unusedStyles(s, tokenUsage(s)).map((t) => t.id);

  it('lists a style of the project’s own that nothing links to or names, and removes it with nothing in its place', () => {
    const s = withTeal();
    expect(unused(s)).toEqual([TEAL]);
    // Remove asks for no replacement and keeps no value: the engine takes it as it is.
    const removed = run(s, { type: 'token.remove', tokenId: TEAL });
    expect(removed.tokens.custom.some((t) => t.id === TEAL)).toBe(false);
    expect(unused(removed)).toEqual([]);
  });

  it('never lists one an element, another style, the dark palette or a component property links to', () => {
    const s = withTeal();
    // An element's colour.
    expect(unused(colour(s, homeOwner(s), { token: TEAL }))).toEqual([]);
    // Another of the project's own styles following it: that one is unused, Teal is not.
    const aliased = run(s, { type: 'token.create', group: 'color', label: 'Ocean', value: { token: TEAL } as never });
    expect(unused(aliased)).toEqual(['color.custom-ocean']);
    // A theme colour's dark value, kept while the dark palette is off too.
    const dark = structuredClone(s);
    dark.tokens.darkOverrides = { ...dark.tokens.darkOverrides, [themeColour(s).id]: { token: TEAL } as never };
    expect(unused(dark)).toEqual([]);
    // Every one of them is what Remove refuses without a replacement.
    for (const used of [colour(s, homeOwner(s), { token: TEAL }), dark])
      expect(() => applyOperations(used, [{ type: 'token.remove', tokenId: TEAL }])).toThrow(/is used/);
  });

  it('never lists one CSS text names, which Remove refuses whatever takes its place', () => {
    const s = structuredClone(withTeal());
    s.site.globalCss = '.x { color: var(--so-color-custom-teal); }';
    expect(unused(s)).toEqual([]);
    // A longer variable that starts the same is another style's.
    s.site.globalCss = '.x { color: var(--so-color-custom-teal-2); }';
    expect(unused(s)).toEqual([TEAL]);
  });

  it('lists one only an entrance’s first frame names, whose value Remove keeps there', () => {
    const s = structuredClone(withTeal());
    const t = tree(s, homeOwner(s));
    const node = t.tree.nodes[t.tree.rootIds[0]];
    node.startStyles = { base: { color: { token: TEAL } as never } };
    expect(unused(s)).toEqual([TEAL]);
    const removed = run(s, { type: 'token.remove', tokenId: TEAL });
    const kept = tree(removed, homeOwner(removed)).tree.nodes[t.tree.rootIds[0]];
    expect(kept.startStyles?.base?.color).toBe('#008080');
  });

  it('never lists a style a <style> of the site’s head code reads, nor removes it', () => {
    const s = structuredClone(withTeal());
    // Inside <style>, `<!--` is no comment to the browser (old pages wrap their CSS in it): the rule still reads it.
    s.site.headCode = '<style><!-- .promo { color: var(--so-color-custom-teal); } --></style>';
    expect(unused(s)).toEqual([]);
    // Read with a CSS comment before its name, as the browser reads it.
    s.site.headCode = '<style>.promo { color: var(/* accent */ --so-color-custom-teal); }</style>';
    expect(unused(s)).toEqual([]);
    s.site.headCode = '<style>.promo { color: var(--so-color-custom-teal /* accent */); }</style>';
    expect(unused(s)).toEqual([]);
    // A `/*` in a string opens no comment: what follows it still reads the style.
    s.site.headCode = `<script>const icons = '/icons/*.svg';</script><style>.promo { color: var(--so-color-custom-teal); }</style>`;
    expect(unused(s)).toEqual([]);
    // Many comments before another style's name take no time to read past.
    s.site.headCode = `<style>.promo { color: var(${'/**/'.repeat(5000)} --so-color-brand); }</style>`;
    const started = performance.now();
    expect(unused(s)).toEqual([TEAL]);
    // Nor many places a search could start from inside one long comment, nor a long run of spaces.
    s.site.headCode = `<style>/* ${'var(/* '.repeat(8000)} */ .a { padding: var(${' '.repeat(100_000)}x); }</style>`;
    expect(unused(s)).toEqual([TEAL]);
    expect(performance.now() - started).toBeLessThan(1000);
    s.site.headCode = '<style>.promo { color: var(--so-color-custom-teal); }</style>';
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: 'color.custom-teal', replacementTokenId: 'color.brand' }])).toThrow(
      /head code/
    );
  });

  it('never lists a style a text style’s own metric reads', () => {
    let s = run(createStarterState('business', 'Test Studio', false), {
      type: 'token.create',
      group: 'space',
      label: 'Display size',
      value: '3rem'
    });
    const size = s.tokens.custom[0].id;
    s = run(s, {
      type: 'token.create',
      group: 'text',
      label: 'Display',
      value: { family: 'serif', size: `var(${tokenVar(size)})`, lineHeight: '1.1', weight: 700, tracking: '0' } as never
    });
    const display = s.tokens.custom[1].id;
    // The text style itself is unused; the size it reads is not, and can't be removed from under it.
    expect(unused(s)).toEqual([display]);
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: size, detach: true }])).toThrow(/is written into/);
  });

  it('never lists a text style an element names by its bare ID, which the site renders as that style', () => {
    const s = structuredClone(
      run(createStarterState('business', 'Test Studio', false), {
        type: 'token.create',
        group: 'text',
        label: 'Display',
        value: { family: 'serif', size: '3rem', lineHeight: '1.1', weight: 700, tracking: '-0.01em' } as never
      })
    );
    const id = s.tokens.custom[0].id;
    expect(unused(s)).toEqual([id]);
    const t = tree(s, homeOwner(s));
    const node = t.tree.nodes[t.tree.rootIds[0]];
    node.styles = { ...node.styles, base: { ...node.styles?.base, textStyle: id as never } };
    expect(unused(s)).toEqual([]);
    // Site styles names where, as it does for a linked use.
    expect([...(tokenUsePlaces(s).get(id)?.pages.keys() ?? [])]).toEqual([s.site.homePageId]);
    // Remove asks for another text style in its place, which takes the element's.
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: id }])).toThrow(/is used/);
    const moved = run(s, { type: 'token.remove', tokenId: id, replacementTokenId: 'text.h2' });
    expect(tree(moved, homeOwner(moved)).tree.nodes[t.tree.rootIds[0]].styles?.base?.textStyle).toEqual({ token: 'text.h2' });
  });

  it('never lists the theme’s own styles, changed or not', () => {
    const s = structuredClone(withTeal());
    const theme = themeColour(s);
    s.tokens.overrides = { ...s.tokens.overrides, [theme.id]: '#123456' };
    expect(unused(s)).toEqual([TEAL]);
  });
});
