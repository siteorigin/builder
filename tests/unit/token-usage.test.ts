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
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { allTrees } from '@engine/tree';
import { darkBlocksKeep, literalTokenUses, tokenPropUsageCounts, tokenUsageCounts, tokenUsePlaces } from '@engine/tokens';
import { createMirror } from '../../src/renderer/src/lib/project-worker/mirror';
import type { FromWorker, QueryHandler } from '../../src/renderer/src/lib/project-worker/protocol';
import { tokenUsageQuery, tokenUsePlacesQuery } from '../../src/renderer/src/lib/project-worker/queries/token-uses';
import placesAnswer from '../../src/renderer/src/lib/project-worker/queries/token-use-places.worker-query';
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
  /** The worker's answer to `query` for `state`, as the editor receives it: cloned on its way. */
  function answer(state: ProjectState, query: string): unknown {
    const sent: FromWorker[] = [];
    const tasks: Array<() => void> = [];
    const mirror = createMirror([placesAnswer, usageAnswer] as QueryHandler[], {
      post: (m) => void sent.push(structuredClone(m)),
      install: () => undefined,
      later: (fn) => void tasks.push(fn),
      now: () => 0
    });
    const stamp = { opening: 'w1', seq: 1, revision: 1, packs: 1 };
    mirror.receive({ kind: 'seed', stamp, state: structuredClone(state), packs: [] });
    mirror.receive({ kind: 'query', id: 1, stamp, query, input: undefined });
    while (tasks.length) tasks.shift()!();
    const [m] = sent;
    if (m?.kind !== 'answer') throw new Error(`No answer: ${JSON.stringify(m)}`);
    return m.value;
  }

  /** A project that uses Teal every way Site styles counts and names one. */
  function usingTeal(): ProjectState {
    const base = withArchive();
    const s = structuredClone(colour(base, homeOwner(base), { token: TEAL }));
    const node = tree(s, { kind: 'archive', id: 'notes' }).tree.nodes.n_archived as InstanceNode;
    const def = s.components[node.definitionId];
    def.properties = { ...def.properties, tint: P.token('Tint', 'color', themeColour(s).id) };
    node.props.tint = { token: TEAL };
    s.tokens.overrides['color.retired'] = { token: TEAL } as never;
    // Another value in the dark palette, while the home page sets Teal directly: its value cannot be kept on removal.
    s.tokens.darkOverrides = { ...s.tokens.darkOverrides, [TEAL]: '#00ffff' };
    s.site.globalCss = '.x { color: var(--so-color-custom-teal); }';
    return s;
  }

  it('names the same places Site styles names, and counts the same uses Yours counts', () => {
    const s = usingTeal();
    const places = answer(s, tokenUsePlacesQuery.id) as ReturnType<typeof tokenUsePlaces>;
    expect(places).toEqual(tokenUsePlaces(s));
    expect([...places.get(TEAL)!.pages.keys()]).toEqual([s.site.homePageId]);
    expect([...places.get(TEAL)!.shared.keys()]).toEqual(['archive:notes']);
    expect([...places.get(TEAL)!.styles.keys()]).toEqual(['color.retired']);

    const usage = answer(s, tokenUsageQuery.id);
    expect(usage).toEqual({
      counts: tokenUsageCounts(s),
      props: tokenPropUsageCounts(s),
      written: { [TEAL]: literalTokenUses(s, TEAL) },
      darkBlocked: [TEAL]
    });
    expect(tokenUsageCounts(s)[TEAL]).toBe(3);
    expect(tokenPropUsageCounts(s)[TEAL]).toBe(1);
    expect(literalTokenUses(s, TEAL)).toEqual(["the site's custom CSS"]);
    expect(darkBlocksKeep(s, s.tokens.custom[0])).toBe(true);
  });

  it('blocks keeping a colour’s value only while it is used directly and the dark palette differs', () => {
    const s = usingTeal();
    const same = structuredClone(s);
    same.tokens.darkOverrides = { ...same.tokens.darkOverrides, [TEAL]: '#008080' };
    expect((answer(same, tokenUsageQuery.id) as { darkBlocked: string[] }).darkBlocked).toEqual([]);
    expect((answer(withTeal(), tokenUsageQuery.id) as { darkBlocked: string[] }).darkBlocked).toEqual([]);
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
