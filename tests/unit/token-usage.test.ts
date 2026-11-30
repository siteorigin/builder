/**
 * Site styles → Yours says where a style is used, and agrees with what Remove refuses (#2308). A style named in CSS
 * text (`var(--so-…)`) showed "Not used" and its one-click Remove failed, and links from the dark palette, archive
 * layouts and unplaced components were counted but never named.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { P } from '@catalogue/dsl';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { allTrees } from '@engine/tree';
import { literalTokenUses, tokenUsageCounts, tokenUsePlaces } from '@engine/tokens';

const TEAL = 'color.custom-teal';
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const tree = (s: ProjectState, owner: OwnerRef) => allTrees(s).find((t) => t.owner.kind === owner.kind && t.owner.id === owner.id)!;
const homeOwner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });

function withTeal(): ProjectState {
  return run(createStarterState('business', 'Test Studio', false), { type: 'token.create', group: 'color', label: 'Teal', value: '#008080' });
}

/** Sets one node's base colour in a tree, as stored data. */
function colour(s: ProjectState, owner: OwnerRef, value: unknown): ProjectState {
  const next = structuredClone(s);
  const t = tree(next, owner);
  const node = t.tree.nodes[t.tree.rootIds[0]];
  node.styles = { ...node.styles, base: { ...node.styles?.base, color: value as never } };
  return next;
}

describe('where a site style is used (#2308)', () => {
  it('names a page that writes the style as a CSS variable, which Remove refuses whatever replaces it', () => {
    const base = withTeal();
    const s = colour(base, homeOwner(base), 'var(--so-color-custom-teal)');
    const home = s.pages[s.site.homePageId].title;
    // No link counts it, so the panel must read the written places to know it is in use.
    expect(tokenUsageCounts(s)[TEAL]).toBeUndefined();
    expect(literalTokenUses(s, TEAL)).toEqual([home]);
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: TEAL, replacementTokenId: 'color.primary' }])).toThrow(`"Teal" is written into ${home}. Change those first.`);
  });

  it('names other styles by their names, and finds the site’s own CSS', () => {
    let s = run(withTeal(), { type: 'token.create', group: 'color', label: 'Ocean', value: '#0000ff' });
    s = structuredClone(s);
    s.tokens.custom.find((c) => c.label === 'Ocean')!.value = 'var(--so-color-custom-teal)';
    s.site.globalCss = '.x { border-color: var( --so-color-custom-teal ); }';
    expect(literalTokenUses(s, TEAL)).toEqual(['the site style "Ocean"', "the site's custom CSS"]);
    expect(() => applyOperations(s, [{ type: 'token.remove', tokenId: TEAL }])).toThrow(/custom CSS/);
  });

  it('names every link it counts: the dark palette, an archive layout, and a component not placed anywhere', () => {
    let s = run(
      withTeal(),
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages: { detail: true, archive: true } },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' },
      { type: 'node.insert', newNodeId: 'n_archived', owner: { kind: 'archive', id: 'notes' }, parentId: null, componentId: 'contact.form' }
    );
    const home = homeOwner(s);
    const placed = tree(s, home).tree.rootIds[0];
    const made = applyOperations(s, [{ type: 'component.createFromNode', owner: home, nodeId: placed, name: 'Teal band' }]);
    const defId = made.results[0].definitionId as string;
    // Taken off the page again: the definition stays in the project, unplaced.
    s = run(made.state, { type: 'node.remove', owner: home, nodeId: made.results[0].nodeId as string });
    s = colour(s, { kind: 'component', id: defId }, { token: TEAL });
    s = colour(s, { kind: 'archive', id: 'notes' }, { token: TEAL });
    s = structuredClone(s);
    s.tokens.darkOverrides = { ...s.tokens.darkOverrides, 'color.primary': { token: TEAL } as never };

    const places = tokenUsePlaces(s).get(TEAL)!;
    expect([...places.components.entries()]).toEqual([[defId, 'Teal band']]);
    expect([...places.shared.values()]).toEqual(['Notes archive layout']);
    expect([...places.dark.entries()]).toEqual([['color.primary', expect.any(String)]]);
    expect([...places.pages.values()]).toEqual([]);
    // Each counted link is one of those named.
    expect(tokenUsageCounts(s)[TEAL]).toBe(3);
  });

  it('files a token property chosen in an archive layout under that layout', () => {
    let s = run(
      withTeal(),
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages: { detail: true, archive: true } },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' },
      { type: 'node.insert', newNodeId: 'n_archived', owner: { kind: 'archive', id: 'notes' }, parentId: null, componentId: 'contact.form' }
    );
    s = structuredClone(s);
    const node = tree(s, { kind: 'archive', id: 'notes' }).tree.nodes.n_archived as InstanceNode;
    // A tint the placement chooses, from a token property its design has.
    const def = s.components[node.definitionId];
    def.properties = { ...def.properties, tint: P.token('Tint', 'color', 'color.primary') };
    node.props.tint = { token: TEAL };
    expect([...tokenUsePlaces(s).get(TEAL)!.shared.values()]).toEqual(['Notes archive layout']);
    expect(tokenUsageCounts(s)[TEAL]).toBe(1);
  });
});

describe('Site styles → Yours (#2308)', () => {
  vi.stubGlobal('window', { builder: {}, platform: 'darwin', addEventListener: () => undefined, removeEventListener: () => undefined, matchMedia: () => ({ matches: false }) });
  /** Renderer code, outside the Node type-check project: loaded by path at run time. */
  const load = async () => ((await import(/* @vite-ignore */ '../../src/renderer/src/panels/CustomTokens')) as { CustomTokens: FunctionComponent<{ state: ProjectState; onEditText: () => void }> }).CustomTokens;
  const badge = (html: string) => /ss-custom-uses">([^<]*)</.exec(html)?.[1];

  it('marks a style written as a CSS variable as in use, not "Not used"', async () => {
    const CustomTokens = await load();
    const base = withTeal();
    expect(badge(renderToStaticMarkup(createElement(CustomTokens, { state: base, onEditText: () => {} })))).toBe('Not used');
    const written = colour(base, homeOwner(base), 'var(--so-color-custom-teal)');
    expect(badge(renderToStaticMarkup(createElement(CustomTokens, { state: written, onEditText: () => {} })))).toBe('Used in CSS');
    // Asked before removing, as a style in use is: the Trash button opens the step that names where it is written.
    expect(renderToStaticMarkup(createElement(CustomTokens, { state: written, onEditText: () => {} }))).toContain('title="Remove Teal…"');
    const both = colour(written, { kind: 'shell', id: 'header' }, { token: TEAL });
    expect(badge(renderToStaticMarkup(createElement(CustomTokens, { state: both, onEditText: () => {} })))).toBe('1 use + CSS');
  });
});
