import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, ElementNode, InstanceNode, ProjectState } from '@shared/types';
import { newId } from '@shared/ids';
import { PROJECT_DEFINITION_ID, projectDefinitionId } from '@shared/component-ids';
import { customizeServices } from '../driver/custom-fixture.ts';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { componentStructure, STRUCTURE_CHARS } from '@agent/context';
import { declaredVars, splitComponentSource, textPage } from '@agent/theme-design-reference';
import { applyContextBudget } from '@agent/budget';
import type { CanonicalItem } from '@agent/types';
import { executeTool, searchProjectComponents, serializeResult } from '@agent/tools';
import type { ToolSuccessResult } from '@agent/result';
import { ProjectSession } from '../../src/main/project/session';
import { servicesGrid } from './fixtures/new-component-designs';
import { componentRequest, componentRequestContext, newComponentPlace, startBlankOps } from '../../src/renderer/src/lib/new-component';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function blankSession() {
  const dir = mkdtempSync(join(tmpdir(), 'so-new-component-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('blank', 'Expo', false));
  return { s, owner: { kind: 'page' as const, id: s.state.site.homePageId } };
}

/** What the Create component dialog's Start blank sends: the component and its placement, in one change. */
const startBlank = (owner: { kind: 'page'; id: string }, name: string, definitionId = projectDefinitionId(name), nodeId = newId('n')) => ({
  definitionId,
  nodeId,
  operations: [
    { type: 'component.create' as const, definitionId, name, description: 'Plans side by side.' },
    { type: 'node.insert' as const, newNodeId: nodeId, owner, parentId: null, definitionId }
  ]
});

describe('component.create (#172)', () => {
  it('makes an empty managed component and places it in one change, which one undo takes back', async () => {
    const { s, owner } = await blankSession();
    const before = structuredClone(s.state.pages[owner.id]);
    const blank = startBlank(owner, '  Pricing card ');
    const r = await s.apply({ operations: blank.operations }, { label: 'Create component Pricing card' });
    expect(r.ok).toBe(true);
    const def = s.state.components[blank.definitionId];
    expect(r.results![0]).toEqual({ definitionId: blank.definitionId, rootNodeId: def.tree!.rootIds[0] });
    expect(def).toMatchObject({
      kind: 'managed',
      owner: 'project',
      name: 'Pricing card',
      description: 'Plans side by side.',
      category: 'custom',
      properties: {}
    });
    // One container, its root, which the design is built inside and which placements style as the root part.
    const root = def.tree!.nodes[def.tree!.rootIds[0]] as ElementNode;
    expect(def.tree!.rootIds).toHaveLength(1);
    expect(root).toMatchObject({ kind: 'element', tag: 'div', children: [] });
    expect(def.parts.root.nodeId).toBe(root.id);
    expect(def.parts.root.styleControls?.length).toBeGreaterThan(0);
    const placed = s.state.pages[owner.id].nodes[blank.nodeId] as InstanceNode;
    expect(placed).toMatchObject({ kind: 'instance', definitionId: blank.definitionId });
    expect(s.state.pages[owner.id].rootIds.at(-1)).toBe(blank.nodeId);

    // A component with no properties yet is a valid design, and the site builds with it.
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);
    const files = generateProject(s.state);
    expect(files.has(defFile(s.state.components[blank.definitionId]))).toBe(true);

    expect(s.historyInfo().undoLabel).toBe('Create component Pricing card');
    await s.undo();
    expect(s.state.components[blank.definitionId]).toBeUndefined();
    expect(s.state.pages[owner.id]).toEqual(before);
    await s.redo();
    expect(s.state.components[blank.definitionId]?.name).toBe('Pricing card');
    expect(s.state.pages[owner.id].nodes[blank.nodeId]).toBeDefined();
  });

  it('builds a design inside the new root with the ordinary node and contract operations', () => {
    let st: ProjectState = createStarterState('blank', 'Expo', false);
    const made = applyOperations(st, [{ type: 'component.create', name: 'Note' }]);
    st = made.state;
    const { definitionId, rootNodeId } = made.results[0] as { definitionId: string; rootNodeId: string };
    expect(definitionId).toMatch(PROJECT_DEFINITION_ID);
    const owner = { kind: 'component' as const, id: definitionId };
    const heading = newId('n');
    st = applyOperations(st, [
      { type: 'node.insert', newNodeId: heading, owner, parentId: rootNodeId, primitive: 'heading', text: 'Opening hours' },
      {
        type: 'component.setPropSchema',
        definitionId,
        prop: 'heading',
        schema: { type: 'string', label: 'Heading', default: 'Opening hours' }
      },
      { type: 'node.setBinding', owner, nodeId: heading, field: 'text', binding: { $prop: 'heading' } },
      {
        type: 'component.setPart',
        definitionId,
        partId: 'heading',
        nodeId: heading,
        label: 'Heading',
        styleControls: ['textStyle', 'color']
      }
    ]).state;
    const def = st.components[definitionId];
    expect(def.tree!.nodes[heading]).toMatchObject({ kind: 'text', text: { $prop: 'heading' } });
    expect(def.parts.heading.nodeId).toBe(heading);
    expect(validateState(st).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('refuses a blank name and an ID that is malformed or taken, and keeps nothing when the placement fails', async () => {
    const { s, owner } = await blankSession();
    const entries = s.historyInfo().entries.length;
    const components = Object.keys(s.state.components).sort();
    const refused = async (operations: unknown[], why: RegExp) => {
      const r = await s.apply({ operations: operations as never }, { label: 'Create component' });
      expect(r.ok).toBe(false);
      expect(r.error?.message).toMatch(why);
    };
    await refused([{ type: 'component.create', name: '   ' }], /needs a name/);
    // Only a slug as the editor makes it: two IDs that differ by a doubled hyphen would share one generated file.
    for (const id of [
      'proj.../x',
      'foundation.layout.section',
      'proj.card',
      'proj.card-ABCDE',
      'proj.a--b-abcde',
      'proj.-card-abcde',
      'proj.card--abcde'
    ])
      await refused([{ type: 'component.create', definitionId: id, name: 'Card' }], /not a project component ID/);
    const id = projectDefinitionId('Card');
    await refused(
      [
        { type: 'component.create', definitionId: id, name: 'Card' },
        { type: 'component.create', definitionId: id, name: 'Card again' }
      ],
      /already exists/
    );
    // The placement fails: the component it was made for is not kept either.
    await refused(
      [
        { type: 'component.create', definitionId: id, name: 'Card' },
        { type: 'node.insert', owner, parentId: 'n_gone', definitionId: id }
      ],
      /.+/
    );
    expect(Object.keys(s.state.components).sort()).toEqual(components);
    expect(s.historyInfo().entries.length).toBe(entries);
  });

  it('gives two components of the same name IDs of their own, even when the random part repeats', () => {
    const st = createStarterState('blank', 'Expo', false);
    // The random part of a component ID (five characters) comes out the same the first two times it is drawn.
    const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    let suffixes = 0;
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(bytes: T): T => {
      if (bytes instanceof Uint8Array && bytes.length === 5 && ++suffixes <= 2) return bytes.fill(0) as unknown as T;
      return real(bytes as never) as T;
    });
    try {
      const r = applyOperations(st, [
        { type: 'component.create', name: 'Card' },
        { type: 'component.create', name: 'Card' }
      ]);
      const [a, b] = r.results.map((x) => x.definitionId as string);
      expect(a).toBe('proj.card-00000');
      expect(b).not.toBe(a);
      expect([r.state.components[a].name, r.state.components[b].name]).toEqual(['Card', 'Card']);
      // The first is still the design it was: the second never took its place.
      expect(r.state.components[a].tree!.rootIds[0]).toBe(r.results[0].rootNodeId);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('read_component with structure (#172)', () => {
  const host = (s: ProjectState) => ({ state: () => s, revision: () => 1 }) as unknown as Parameters<typeof executeTool>[2];
  const read = async (s: ProjectState, args: Record<string, unknown>) =>
    (await executeTool('read_component', JSON.stringify(args), host(s), 'c1')).content as ToolSuccessResult;

  it('shows a theme design as stored: its nodes, bindings to properties and list items, parts, screen-size rules and every token it uses', async () => {
    const s = createStarterState('blank', 'Expo', false);
    // Foundation's own grid is code: a managed design of the theme's, installed in the project, is read by its ID.
    const grid = servicesGrid();
    s.components[grid.id] = grid;
    const out = await read(s, { componentId: 'features.grid', structure: true });
    // The contract comes with it.
    expect(Object.keys(out.properties)).toEqual(expect.arrayContaining(['heading', 'items']));
    const st = out.structure;
    expect(st.rootIds).toEqual(grid.tree!.rootIds);
    expect(st.next).toBeNull();
    const byId = Object.fromEntries(st.nodes.map((n: { id: string }) => [n.id, n]));
    // Document order: the root first, then what it holds.
    expect(st.nodes[0].id).toBe(grid.tree!.rootIds[0]);
    expect(st.nodes.map((n: { id: string }) => n.id).sort()).toEqual(Object.keys(grid.tree!.nodes).sort());
    expect(byId.heading.text).toEqual({ $prop: 'heading' });
    expect(byId.cards).toMatchObject({ kind: 'repeat' });
    expect(JSON.stringify(byId['card-title'])).toContain('"$item"');
    expect(byId['card-title'].parts).toEqual(['cardTitle']);
    // A rule for one screen size, and the variant rules by node.
    expect(byId.grid.styles.desktop).toBeDefined();
    expect(st.variantStyles.layout['two-columns'].grid.desktop.columns).toBe(2);
    expect(st.variantStyles.tone.default).toBeUndefined();
    // A token only the dark option uses is listed with the rest.
    expect(st.tokensUsed).toEqual(expect.arrayContaining(['color.on-inverse', 'color.surface-alt', 'space.section']));
    expect(st.propertyDefaults.heading).toBe(grid.properties.heading.default);
  });

  it('reads a project design by its definition ID, and says a code component has no tree', async () => {
    let s = createStarterState('blank', 'Expo', false);
    const made = applyOperations(s, [{ type: 'component.create', name: 'Note' }]);
    s = made.state;
    const id = made.results[0].definitionId as string;
    const out = await read(s, { definitionId: id, structure: true });
    expect(out.structure.nodes).toHaveLength(1);
    expect(out.structure.nodes[0].parts).toEqual(['root']);
    const code = { ...structuredClone(s.components[id]), kind: 'code', tree: undefined, source: '<p>Hi</p>' } as ComponentDefinition;
    expect(componentStructure(s, code)).toMatchObject({ kind: 'code', note: expect.stringContaining('Svelte source') });
    // Without structure, the contract alone, as before.
    expect((await read(s, { definitionId: id })).structure).toBeUndefined();
  });

  it('fits every theme design in the result limit, and reads a long one a part at a time', async () => {
    const s = createStarterState('blank', 'Expo', false);
    for (const c of getTheme('foundation').components) {
      const first = await read(s, { componentId: c.componentId, structure: true });
      expect(serializeResult(first).length, c.componentId).toBeLessThan(24000);
      expect(JSON.parse(serializeResult(first)).truncated, c.componentId).toBeUndefined();
    }
    // A long design: more nodes than one read holds, and a contract long enough to leave its first part less room.
    const long = servicesGrid();
    long.id = 'proj.long-abcde';
    long.owner = 'project';
    for (let p = 0; p < 4; p++)
      long.properties[`choice${p}`] = {
        type: 'enum',
        label: `Choice ${p}`,
        default: 'v0',
        options: Array.from({ length: 40 }, (_, k) => ({ value: `v${k}-${'x'.repeat(50)}`, label: `Option ${k}` }))
      };
    const root = long.tree!.nodes[long.tree!.rootIds[0]] as ElementNode;
    for (let i = 0; i < 120; i++) {
      const id = `n_filler${i}`;
      long.tree!.nodes[id] = {
        id,
        kind: 'text',
        tag: 'p',
        text: `Filler paragraph number ${i} with some words to take up room in the read.`,
        styles: { base: { textStyle: { token: 'text.body' } } }
      };
      root.children.push(id);
    }
    s.components[long.id] = long;
    const seen: string[] = [];
    let offset = 0;
    for (let reads = 0; reads < 20; reads++) {
      const out = await read(s, { definitionId: long.id, structure: true, ...(offset ? { offset } : {}) });
      // Every part fits a tool result whole, so its next is never cut off.
      expect(JSON.parse(serializeResult(out)).truncated).toBeUndefined();
      const part = out.structure;
      expect(JSON.stringify(part.nodes).length).toBeLessThanOrEqual(STRUCTURE_CHARS + 400);
      // Later parts carry only the nodes: the contract and the whole-design summaries came with the first.
      if (offset) expect(out.properties).toBeUndefined();
      seen.push(...part.nodes.map((n: { id: string }) => n.id));
      if (part.next === null) break;
      expect(part.next).toBeGreaterThan(offset);
      offset = part.next;
    }
    expect(offset).toBeGreaterThan(0);
    expect(seen.sort()).toEqual(Object.keys(long.tree!.nodes).sort());
  });

  it('reads the design alone when its contract and its first node would not fit one result together', async () => {
    const s = createStarterState('blank', 'Expo', false);
    const big = servicesGrid();
    big.id = 'proj.big-abcde';
    big.owner = 'project';
    for (let p = 0; p < 10; p++)
      big.properties[`choice${p}`] = {
        type: 'enum',
        label: `Choice ${p}`,
        default: 'v0',
        options: Array.from({ length: 40 }, (_, k) => ({ value: `v${k}-${'x'.repeat(50)}`, label: `Option ${k}` }))
      };
    // A root holding hundreds of elements: one long node record before any other.
    const root = big.tree!.nodes[big.tree!.rootIds[0]] as ElementNode;
    for (let i = 0; i < 450; i++) {
      const id = `n_many${i}`;
      big.tree!.nodes[id] = { id, kind: 'divider' };
      root.children.push(id);
    }
    s.components[big.id] = big;
    const first = await read(s, { definitionId: big.id, structure: true });
    expect(JSON.parse(serializeResult(first)).truncated).toBeUndefined();
    expect(first.properties).toBeUndefined();
    expect(first.note).toMatch(/without structure/);
    expect(first.structure.next).toBeGreaterThan(0);
  });

  it('lists the first hundred children of a container of thousands, so every read stays whole and goes on', async () => {
    const s = createStarterState('blank', 'Expo', false);
    const wide = servicesGrid();
    wide.id = 'proj.wide-abcde';
    wide.owner = 'project';
    const root = wide.tree!.nodes[wide.tree!.rootIds[0]] as ElementNode;
    for (let i = 0; i < 2000; i++) {
      const id = `n_wide${i}`;
      wide.tree!.nodes[id] = { id, kind: 'divider' };
      root.children.push(id);
    }
    s.components[wide.id] = wide;
    const seen: string[] = [];
    let offset = 0;
    for (let reads = 0; reads < 40; reads++) {
      const out = await read(s, { definitionId: wide.id, structure: true, ...(offset ? { offset } : {}) });
      expect(JSON.parse(serializeResult(out)).truncated).toBeUndefined();
      if (!offset) {
        const shown = out.structure.nodes[0].children as string[];
        expect(shown).toHaveLength(101);
        expect(shown.slice(0, 100)).toEqual(root.children.slice(0, 100));
        expect(shown.at(-1)).toBe(`…and ${root.children.length - 100} more`);
      }
      seen.push(...out.structure.nodes.map((n: { id: string }) => n.id));
      if (out.structure.next === null) break;
      offset = out.structure.next;
    }
    expect(seen.length).toBe(Object.keys(wide.tree!.nodes).length);
  });
});

describe('the tokens a design uses (#172)', () => {
  it('lists the tokens of its styles and token properties, never a property that only happens to be called token', () => {
    let s = createStarterState('blank', 'Expo', false);
    const r = applyOperations(s, [
      { type: 'component.create', name: 'Inner' },
      { type: 'component.create', name: 'Outer' }
    ]);
    s = r.state;
    const inner = s.components[r.results[0].definitionId as string];
    const outer = s.components[r.results[1].definitionId as string];
    inner.properties.token = { type: 'string', label: 'Token', default: '' };
    // A list empty by default, whose token field starts new items on the brand colour.
    outer.properties.items = {
      type: 'list',
      label: 'Items',
      itemLabel: 'Item',
      fields: { tone: { type: 'token', label: 'Tone', tokenGroup: 'color', default: { token: 'color.brand' } } },
      default: []
    } as never;
    const root = outer.tree!.rootIds[0];
    outer.tree!.nodes.n_inner = {
      id: 'n_inner',
      kind: 'instance',
      definitionId: inner.id,
      props: { token: 'Summer offer' },
      overrides: { root: { base: { background: { token: 'color.surface' } } } }
    } as never;
    (outer.tree!.nodes[root] as ElementNode).children.push('n_inner');
    const used = (componentStructure(s, outer) as { tokensUsed: string[] }).tokensUsed;
    expect(used).toEqual(expect.arrayContaining(['color.brand', 'color.surface', 'space.md', 'space.lg']));
    expect(used).not.toContain('Summer offer');
  });
});

describe('search_components finds project components (#172)', () => {
  it('matches any of the words, best first, within the limit', () => {
    let s = createStarterState('blank', 'Expo', false);
    s = applyOperations(s, [
      { type: 'component.create', name: 'Pricing card', description: 'One plan with its price.' },
      { type: 'component.create', name: 'Team member', description: 'A photo, name and role.' },
      { type: 'component.create', name: 'Comparison table', description: 'Plans compared, with pricing per feature.' }
    ]).state;
    const names = (q: string, limit = 8) => searchProjectComponents(s, q, limit).map((d) => d.name);
    // The whole phrase appears in neither, yet both are found: the one named for a word first.
    expect(names('pricing comparison')).toEqual(['Comparison table', 'Pricing card']);
    expect(names('pricing comparison', 1)).toHaveLength(1);
    expect(names('photo')).toEqual(['Team member']);
    expect(names('zzz')).toEqual([]);
  });

  it('prefers an in-use project design to the identically named theme hit and reads its exact placement', async () => {
    let s = createStarterState('business', 'Fixture Custom', false);
    // An unused component on the shelf with the same name would win a per-source limit of one.
    s = applyOperations(s, [{ type: 'component.create', name: 'Services grid' }]).state;
    await customizeServices(
      async () => s,
      async (ops) => {
        s = applyOperations(s, ops).state;
      }
    );
    let consulted = false;
    const host = { state: () => s, revision: () => 3, consultFrontier: vi.fn(), firstConsultAvailable: () => !consulted } as never;
    const home = s.pages[s.site.homePageId];
    const placed = home.nodes[home.rootIds[2]] as InstanceNode;
    const found = await executeTool('search_components', JSON.stringify({ query: 'services grid', limit: 1 }), host, 'find');
    expect(found.content).toMatchObject({
      results: [
        {
          projectComponent: true,
          definitionId: placed.definitionId,
          placement: placed.id,
          styled: true,
          usedOn: { kind: 'page', id: home.id }
        }
      ]
    });
    // A catalogue ID and a project definition ID do not address the same design.
    const mistaken = await executeTool(
      'read_component',
      JSON.stringify({ componentId: placed.definitionId, placement: placed.id, structure: true }),
      host,
      'wrong-key'
    );
    expect(mistaken.ok).toBe(false);
    expect(mistaken.content).toMatchObject({
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('definitionId "' + placed.definitionId + '"') }
    });
    const read = await executeTool(
      'read_component',
      JSON.stringify({ definitionId: placed.definitionId, placement: placed.id, structure: true }),
      host,
      'ref'
    );
    expect(read.content).toMatchObject({
      structure: { placement: { nodeId: placed.id, styleOverrides: { root: { base: { paddingBlock: '3.25rem' } } } } }
    });
    expect(read.content).toMatchObject({
      referenceFiles: [
        'siteorigin/tokens.json',
        'siteorigin/pages/' + home.id + '.json',
        'siteorigin/components/' + placed.definitionId + '/component.json'
      ]
    });
    expect(read.content).toMatchObject({
      designAdvice: expect.stringMatching(/new reusable component.*consult_frontier.*referenceFiles.*before.*build/i)
    });
    expect(JSON.stringify(read.content)).toMatch(/skip.*edits.*specified design/i);
    consulted = true;
    const followUp = await executeTool(
      'read_component',
      JSON.stringify({ definitionId: placed.definitionId, placement: placed.id, structure: true }),
      host,
      'again'
    );
    expect(followUp.content).not.toHaveProperty('designAdvice');
    expect(followUp.content).toHaveProperty('referenceFiles');
    const other = await executeTool(
      'read_component',
      JSON.stringify({ componentId: 'features.grid', placement: placed.id, structure: true }),
      host,
      'theme-placement'
    );
    expect(other.ok).toBe(false);
    expect(other.content).toMatchObject({ error: { message: expect.stringContaining('definitionId "' + placed.definitionId + '"') } });
    expect(JSON.stringify(other.content)).not.toContain('Services grid, not Services grid');
    expect(JSON.stringify(read.content)).toContain('"radius":"27px"');
    expect(JSON.stringify(read.content)).toContain('"tone":"muted"');
    // Editing a layout must never offer placements from the pages behind it.
    const limited = await executeTool(
      'search_components',
      JSON.stringify({ query: 'services grid' }),
      { ...(host as object), layoutLimit: () => ({ owner: { kind: 'template', id: 'journal' } }) } as never,
      'limit'
    );
    expect(JSON.stringify(limited.content)).not.toContain(placed.id);
    // A node ID duplicated in a second tree cannot be resolved by read_component alone.
    const about = s.pages[s.site.pageOrder[1]];
    about.nodes[placed.id] = structuredClone(placed);
    about.rootIds.push(placed.id);
    const ambiguous = await executeTool('search_components', JSON.stringify({ query: 'services grid' }), host, 'ambiguous');
    expect(JSON.stringify(ambiguous.content)).not.toContain(placed.id);
  });

  it('distinguishes catalogue-only designs from attachable files and tells the builder to use componentId', async () => {
    const s = createStarterState('business', 'Studio', false);
    const host = { state: () => s, revision: () => 1, consultFrontier: vi.fn() } as never;
    const args = JSON.stringify({ componentId: 'pricing.plans', structure: true });
    const read = await executeTool('read_component', args, host, 'ref');
    expect(read.content).toMatchObject({ catalogueOnly: expect.stringMatching(/componentId.*pricing.plans.*no project file/i) });
    expect(read.content).not.toHaveProperty('referenceFiles');
    const alone = await executeTool(
      'read_component',
      JSON.stringify({ componentId: 'stats.row', structure: true }),
      { state: () => s, revision: () => 1 } as never,
      'read'
    );
    expect(alone.content).not.toHaveProperty('referenceFiles');
    expect(alone.content).not.toHaveProperty('designAdvice');
    expect(alone.content).not.toHaveProperty('catalogueOnly');
  });

  it('ranks a placed theme section before equal unused hits even at limit one, keeping stronger matches first', async () => {
    const s = createStarterState('business', 'Studio', false);
    const host = { state: () => s, revision: () => 1 } as never;
    const search = async (query: string) =>
      (await executeTool('search_components', JSON.stringify({ query, limit: 1 }), host, 'find')).content;
    const home = s.pages[s.site.homePageId];
    expect(await search('statistics')).toMatchObject({
      results: [{ componentId: 'stats.row', placement: home.rootIds[4], usedOn: { kind: 'page', id: home.id } }]
    });
    expect(await search('pricing table')).toMatchObject({ results: [{ name: expect.stringMatching(/pricing/i) }] });
    expect(await search('no-such-component')).toEqual({ ok: true, revision: 1, results: [] });
  });

  it('returns one list within the limit, theme and project components ranked together', async () => {
    let s = createStarterState('blank', 'Expo', false);
    s = applyOperations(s, [{ type: 'component.create', name: 'Pricing', description: 'Our own plans.' }]).state;
    const search = async (args: Record<string, unknown>) =>
      (
        (await executeTool('search_components', JSON.stringify(args), { state: () => s, revision: () => 1 } as never, 'c1'))
          .content as unknown as { results: Array<{ name: string; projectComponent?: boolean }> }
      ).results;
    expect(await search({ query: 'pricing', limit: 1 })).toHaveLength(1);
    const both = await search({ query: 'pricing', limit: 8 });
    expect(both.length).toBeLessThanOrEqual(8);
    expect(both.some((r) => r.projectComponent && r.name === 'Pricing')).toBe(true);
  });
});

describe('the Create component dialog (#172)', () => {
  it('places a blank component where the next section goes, or at the end of the page a design was opened from', () => {
    const st = createStarterState('business', 'Test Studio', false);
    const home = st.site.homePageId;
    expect(newComponentPlace(st, { pageId: home, definitionMode: null }, 1)).toEqual({ pageId: home, index: 1 });
    expect(newComponentPlace(st, { pageId: home, definitionMode: null })).toEqual({ pageId: home });
    // Editing a design everywhere: never inside it, which would change every placement of it.
    const other = st.site.pageOrder.find((id) => id !== home)!;
    expect(newComponentPlace(st, { pageId: home, definitionMode: { returnPageId: other } }, 2)).toEqual({ pageId: other });
    expect(newComponentPlace(st, { pageId: 'pg_gone', definitionMode: null }, 0)).toBeNull();
    expect(newComponentPlace(st, { pageId: null, definitionMode: null })).toBeNull();
  });

  it('starts blank as one change that makes the component and its placement, which the editor opens by the IDs it named', () => {
    const st = createStarterState('business', 'Test Studio', false);
    const home = st.site.homePageId;
    const plan = startBlankOps({ pageId: home, index: 1 }, ' Price tag ', '  ');
    const r = applyOperations(st, plan.ops);
    expect(r.results[0].definitionId).toBe(plan.definitionId);
    expect(r.state.components[plan.definitionId]).toMatchObject({ name: 'Price tag', description: 'Project component.' });
    expect(r.state.pages[home].rootIds[1]).toBe(plan.nodeId);
    expect((r.state.pages[home].nodes[plan.nodeId] as InstanceNode).definitionId).toBe(plan.definitionId);
    // A full-length name whose "&" spells out past the slug's limit still gives an ID the engine takes.
    const amp = startBlankOps({ pageId: home }, `${'a'.repeat(59)}&`, '');
    expect(amp.definitionId).toMatch(PROJECT_DEFINITION_ID);
    expect(applyOperations(st, amp.ops).state.components[amp.definitionId]).toBeDefined();
    // Two starts never share an ID, even under one name.
    expect(startBlankOps({ pageId: home }, 'Price tag', '').definitionId).not.toBe(plan.definitionId);
  });

  it("asks the AI in the author's words, about the whole site, marked as a new component", () => {
    expect(componentRequest(' Price tag ', 'One plan and its price.')).toBe(
      'Create a component called "Price tag": One plan and its price.'
    );
    expect(componentRequest('Price tag', '')).toBe('Create a component called "Price tag".');
    expect(componentRequest('', 'A quote with a photo')).toBe('Create a component: A quote with a photo');
    expect(componentRequest('The "best" card', '')).toBe('Create a component called "The ”best” card".');
    const st = createStarterState('business', 'Test Studio', false);
    const other = st.site.pageOrder.find((id) => id !== st.site.homePageId)!;
    expect(componentRequestContext(st, { pageId: other }, 1024)).toEqual({
      pageId: other,
      pageTitle: st.pages[other].title,
      selection: null,
      selectionLabel: null,
      viewport: 1024,
      mode: 'edit',
      task: 'component'
    });
    expect(componentRequestContext(st, null, 1280).pageId).toBe(st.site.homePageId);
  });
});

describe('read_component with structure on a theme code section: a read-only design reference (#3447)', () => {
  const host = (s: ProjectState, extra: Record<string, unknown> = {}) =>
    ({ state: () => s, revision: () => 1, ...extra }) as unknown as Parameters<typeof executeTool>[2];
  const run = (s: ProjectState, args: Record<string, unknown>, extra?: Record<string, unknown>) =>
    executeTool('read_component', JSON.stringify(args), host(s, extra), 'c1');
  const read = async (s: ProjectState, args: Record<string, unknown>) => (await run(s, args)).content as ToolSuccessResult;
  const whole = (out: unknown) => {
    const text = serializeResult(out as Parameters<typeof serializeResult>[0]);
    expect(text.length).toBeLessThan(24000);
    expect(JSON.parse(text).truncated).toBeUndefined();
    return text;
  };
  const source = (s: ProjectState, id: string) => s.components[id].source!;
  /** Features grid placed on the home page, with a variant chosen and a part and an item styled of its own. */
  const placedGrid = () => {
    const s = createStarterState('business', 'Expo', false);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, componentId: 'features.grid' }]);
    const st = r.state;
    const node = st.pages[st.site.homePageId].nodes[r.results[0].nodeId as string] as InstanceNode;
    node.variants = { ...node.variants, tone: 'inverse' };
    node.overrides = { heading: { base: { color: { token: 'color.accent' } } } };
    const first = (node.props.items as Array<{ id: string }>)[0].id;
    node.itemOverrides = { card: { list: 'items', items: { [first]: { base: { background: { token: 'color.surface-alt' } } } } } };
    return { s: st, owner, node, first };
  };

  it("gives Features grid's markup, CSS and the site's values of the tokens it uses, with its contract, in one result", async () => {
    const s = createStarterState('business', 'Expo', false);
    const out = await read(s, { componentId: 'features.grid', structure: true });
    const text = whole(out);
    expect(Object.keys(out.properties)).toEqual(expect.arrayContaining(['heading', 'items']));
    const st = out.structure;
    expect(st).toMatchObject({ definitionId: 'foundation.features.grid', kind: 'code', note: expect.stringContaining('read-only') });
    // The markup is the template alone, in full: the script is left out, and so is the style block.
    expect(st.markup).toMatchObject({ offset: 0, next: null });
    expect(st.markup.text).toContain('class="features__inner"');
    expect(st.markup.text).not.toContain('$props()');
    expect(st.markup.text).not.toContain('<style');
    expect(st.css).toMatchObject({ offset: 0, next: null });
    expect(st.css.text).toMatch(/^\.features \{/);
    expect(source(s, 'foundation.features.grid')).toContain(st.css.text.split('\n').slice(0, 3).join('\n\t'));
    // The values are this site's own, so a change to a token shows in the next read.
    expect(st.tokens.text.split('\n')).toContain('--so-color-background: #fbfaf7');
    // Followed through what a value reads: a text style's family names the display font.
    expect(st.tokens.text).toMatch(/^--so-font-display: 'Fraunces Variable'/m);
    // Only what its CSS reads: the header's own variables are not here.
    expect(st.tokens.text).not.toContain('--so-header');
    s.tokens.overrides['color.background'] = '#000011';
    expect((await read(s, { componentId: 'features.grid', structure: true })).structure.tokens.text.split('\n')).toContain(
      '--so-color-background: #000011'
    );
    // Read-only: nothing that would let a run patch it.
    expect(text).not.toMatch(/"hash"|"revision":\s*\d+,\s*"editable"/);
  });

  it("gives all of Header's markup with the first part of its long CSS, and reads on in each on its own", async () => {
    const s = createStarterState('business', 'Expo', false);
    const first = await read(s, { componentId: 'shell.header', structure: true });
    whole(first);
    const st = first.structure;
    // A continuation keeps the required flag but cannot repeat a placement.
    expect(st.note).toContain('structure: true');
    expect(st.note).toContain('omit placement');
    // Its CSS is longer than one part, but the markup comes whole beside it.
    expect(st.markup.next).toBeNull();
    expect(st.markup.text).toContain('<header');
    expect(st.css.next).toBeGreaterThan(0);
    expect(st.css.total).toBeGreaterThan(20000);
    let css = st.css.text as string;
    let next = st.css.next as number | null;
    for (let reads = 0; next !== null && reads < 10; reads++) {
      const part = await read(s, { componentId: 'shell.header', structure: true, section: 'css', offset: next });
      whole(part);
      expect(part.properties).toBeUndefined();
      expect(part.structure.markup).toBeUndefined();
      expect(part.structure.css.offset).toBe(next);
      css += part.structure.css.text;
      next = part.structure.css.next;
    }
    expect(next).toBeNull();
    expect(css.length).toBe(st.css.total);
    expect(css).toBe(splitComponentSource(source(s, 'foundation.shell.header')).css);
    // The markup reads on by its own offset; past the end, an empty part that ends.
    const markup = await read(s, { componentId: 'shell.header', structure: true, section: 'markup', offset: 100 });
    expect(markup.structure.markup.text).toBe(st.markup.text.slice(100));
    expect((await read(s, { componentId: 'shell.header', structure: true, section: 'css', offset: 10 ** 7 })).structure.css).toEqual({
      text: '',
      offset: st.css.total,
      total: st.css.total,
      next: null
    });
  });

  it('fits every Foundation code section in one result, at every part', async () => {
    const s = createStarterState('business', 'Expo', false);
    for (const c of getTheme('foundation').components.filter((x) => x.kind === 'code')) {
      const first = await read(s, { componentId: c.componentId, structure: true });
      whole(first);
      const split = splitComponentSource(c.source!);
      // The markup is the template alone: no script or style block is left in it.
      expect(split.markup, c.componentId).not.toMatch(/<script\b|<style\b|\$props\(\)/);
      for (const section of ['markup', 'css', 'tokens'] as const) {
        let text = first.structure[section].text as string;
        let next = first.structure[section].next as number | null;
        for (let reads = 0; next !== null && reads < 20; reads++) {
          const part = await read(s, { componentId: c.componentId, structure: true, section, offset: next });
          whole(part);
          expect(part.structure[section].offset, c.componentId).toBe(next);
          text += part.structure[section].text;
          next = part.structure[section].next;
        }
        expect(next, c.componentId).toBeNull();
        if (section !== 'tokens') expect(text, `${c.componentId} ${section}`).toBe(split[section]);
      }
    }
  });

  it("includes a named placement's variants and style overrides, and refuses one of another component or none", async () => {
    const { s, owner, node, first } = placedGrid();
    const out = await read(s, { componentId: 'features.grid', structure: true, placement: node.id });
    whole(out);
    expect(out.structure.placement).toMatchObject({
      nodeId: node.id,
      owner,
      variants: expect.objectContaining({ tone: 'inverse' }),
      styleOverrides: { heading: { base: { color: { token: 'color.accent' } } } },
      itemStyleOverrides: { card: { list: 'items', items: { [first]: { base: { background: { token: 'color.surface-alt' } } } } } }
    });
    // Named by its definition ID too.
    expect(
      (await read(s, { definitionId: 'foundation.features.grid', structure: true, placement: node.id })).structure.placement.nodeId
    ).toBe(node.id);
    // The header's placement in the shell.
    const header = Object.values(s.site.shell.header.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.shell.header'
    )!;
    expect((await read(s, { componentId: 'shell.header', structure: true, placement: header.id })).structure.placement.nodeId).toBe(
      header.id
    );
    const refused = async (args: Record<string, unknown>, message: RegExp) => {
      const r = await run(s, args);
      expect(r.ok).toBe(false);
      expect((r.content as { error: { message: string } }).error.message).toMatch(message);
    };
    await refused({ componentId: 'shell.header', structure: true, placement: node.id }, /places Services grid, not Header/);
    await refused({ componentId: 'features.grid', structure: true, placement: 'n_gone' }, /No placement "n_gone"/);
    await refused({ componentId: 'features.grid', placement: node.id }, /go with structure/);
    await refused({ componentId: 'features.grid', structure: true, offset: 40 }, /offset goes with section/);
    await refused(
      { componentId: 'features.grid', structure: true, section: 'css', offset: 40, placement: node.id },
      /leave section and offset out/
    );
    // The same node ID on another page: neither is named for certain.
    const other = s.site.pageOrder.find((id) => id !== s.site.homePageId)!;
    s.pages[other].nodes[node.id] = { ...structuredClone(node), overrides: { heading: { base: { color: { token: 'color.brand' } } } } };
    s.pages[other].rootIds.push(node.id);
    await refused({ componentId: 'features.grid', structure: true, placement: node.id }, /in 2 places/);
  });

  it("reads a placement in a collection's layout alone in a run limited to that layout", async () => {
    const { s, owner, node } = placedGrid();
    const layout = { owner: { kind: 'template', id: 'posts' }, label: 'the Posts layout' };
    const r = await run(s, { componentId: 'features.grid', structure: true, placement: node.id }, { layoutLimit: () => layout });
    expect(r.ok).toBe(false);
    expect((r.content as { error: { message: string } }).error.message).toMatch(/No placement .* in the Posts layout/);
    // Outside the layout's limit, the page's placement is read.
    expect((await read(s, { componentId: 'features.grid', structure: true, placement: node.id })).structure.placement.owner).toEqual(owner);
  });

  it('takes smaller parts for a small window, and reads a section with no style as empty', async () => {
    const s = createStarterState('business', 'Expo', false);
    const roomy = await read(s, { componentId: 'shell.header', structure: true });
    const small = (await run(s, { componentId: 'shell.header', structure: true }, { designScale: () => 1 / 3 }))
      .content as ToolSuccessResult;
    expect(JSON.stringify(small.structure.css.text).length).toBeLessThanOrEqual(7000 / 3 + 2);
    expect(small.structure.css.text.length).toBeLessThan(roomy.structure.css.text.length / 2);
    expect(small.structure.markup.next).toBeGreaterThan(0);
    const price = (await read(s, { componentId: 'shop.price', structure: true })).structure;
    expect(price.markup.text.length).toBeGreaterThan(0);
    expect(price.css).toEqual({ text: '', offset: 0, total: 0, next: null });
    expect(price.tokens).toEqual({ text: '', offset: 0, total: 0, next: null });
  });

  it('pages text by its JSON size, never splitting a surrogate pair, and reads custom properties exactly as written', () => {
    expect(textPage('A😀B', 2, 100)).toEqual({ text: '😀B', offset: 1, total: 4, next: null });
    expect(textPage('😀😀😀', 0, 3)).toMatchObject({ text: '😀', next: 2 });
    // A quote takes two characters of JSON.
    expect(textPage('"'.repeat(3), 0, 4)).toMatchObject({ text: '"'.repeat(2), next: 2 });
    const css = `/* a; b { */ :root { --a: "A;B", serif; --b: url("data:x{y}"); --c: 'A  B', sans-serif; --e: "A\\"B;", serif; --f/**/: url(data:x{y;z}); --g: green }\n@media screen { :root[data-x="1"] { --d: var(--a) } }`;
    expect(declaredVars(css)).toEqual([
      { name: '--a', value: '"A;B", serif', where: [':root'] },
      { name: '--b', value: 'url("data:x{y}")', where: [':root'] },
      { name: '--c', value: "'A  B', sans-serif", where: [':root'] },
      { name: '--e', value: '"A\\"B;", serif', where: [':root'] },
      { name: '--f', value: 'url(data:x{y;z})', where: [':root'] },
      { name: '--g', value: 'green', where: [':root'] },
      { name: '--d', value: 'var(--a)', where: ['@media screen', ':root[data-x="1"]'] }
    ]);
  });

  it('keeps each part of a design and each placement as its own read in a long conversation', () => {
    const pad = 'x'.repeat(6000);
    const read = (callId: string, args: Record<string, unknown>): CanonicalItem[] => [
      { kind: 'assistant', text: '', toolCalls: [{ id: callId, name: 'read_component', arguments: JSON.stringify(args) }] },
      {
        kind: 'tool_result',
        callId,
        name: 'read_component',
        content: JSON.stringify({ revision: 1, definitionId: 'foundation.features.grid', pad })
      }
    ];
    const g = { componentId: 'features.grid', structure: true };
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'go' },
      ...read('a', { componentId: 'features.grid' }),
      ...read('b', g),
      ...read('c', { ...g, section: 'markup', offset: 100 }),
      ...read('d', { ...g, section: 'css', offset: 100 }),
      ...read('e', { ...g, section: 'css', offset: 200 }),
      ...read('f', { ...g, placement: 'n_one' }),
      ...read('g', { ...g, placement: 'n_two' }),
      ...read('h', { definitionId: 'foundation.features.grid', structure: true, section: 'css', offset: 100 }),
      ...read('i', { componentId: 'features.grid' }),
      ...read('j', { componentId: 'features.grid' })
    ];
    applyContextBudget(items, {
      system: 'sys',
      tools: [],
      capabilities: { contextWindowTokens: 12_000, maxOutputTokens: 500 },
      isMutation: () => false
    });
    const results = items.filter((i) => i.kind === 'tool_result') as Array<{ content: string }>;
    const superseded = results.map((r) => !r.content.includes(pad));
    // A read given up says how to read it again: by the ID it was read with, and which part.
    expect(results[0].content).toContain('read_component componentId features.grid.');
    expect(results[3].content).toContain('read_component componentId features.grid with structure (css from 100)');
    // Only a read of the same part, by catalogue or definition ID alike, stands in for an earlier one (the last two
    // turns are kept as they are).
    expect(superseded).toEqual([true, false, false, true, false, false, false, false, false, false]);
  });

  it("never shows a project's own code: its source stays behind Developer mode, a copy of a theme section's included", async () => {
    const { s, node } = placedGrid();
    const marker = 'PROJECT_ONLY_MARKER_3447';
    const fork = {
      ...structuredClone(s.components['foundation.features.grid']),
      id: 'proj.grid-abcde',
      owner: 'project',
      source: source(s, 'foundation.features.grid').replace('features__inner', `${marker} features__inner`)
    } as ComponentDefinition;
    s.components[fork.id] = fork;
    node.definitionId = fork.id;
    for (const args of [
      { definitionId: fork.id, structure: true },
      { definitionId: fork.id, structure: true, placement: node.id }
    ]) {
      const out = await read(s, args);
      expect(JSON.stringify(out)).not.toContain(marker);
      expect(out.structure).toMatchObject({ kind: 'code', note: expect.stringContaining('Developer mode') });
      expect(out.structure.markup).toBeUndefined();
    }
    expect((await read(s, { definitionId: fork.id, structure: true, placement: node.id })).structure.placement.styleOverrides).toEqual(
      node.overrides
    );
    const r = await run(s, { definitionId: fork.id, structure: true, section: 'markup' });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(marker);
    // The fork shares the theme's componentId: that names the theme's own section, whose placements the fork's are not.
    const theme = await read(s, { componentId: 'features.grid', structure: true });
    expect(theme.structure.definitionId).toBe('foundation.features.grid');
    expect(JSON.stringify(theme)).not.toContain(marker);
    expect((await run(s, { componentId: 'features.grid', structure: true, placement: node.id })).ok).toBe(false);
  });

  it("shows a section of another installed theme from that theme's own release", async () => {
    const s = createStarterState('business', 'Expo', false);
    const alt = getTheme('foundation-alt').components.find((c) => c.id === 'foundation-alt.hero.centered')!;
    expect(alt.kind).toBe('code');
    s.components[alt.id] = structuredClone(alt);
    const out = await read(s, { definitionId: alt.id, structure: true });
    expect(out.structure.markup.text.length).toBeGreaterThan(0);
    expect(out.structure.markup.text).toBe(splitComponentSource(alt.source!).markup.slice(0, out.structure.markup.text.length));
    expect(out.structure.css.text).toBe(splitComponentSource(alt.source!).css.slice(0, out.structure.css.text.length));
  });

  it("shows a theme section's release, never what a project changed in its installed copy", async () => {
    const s = createStarterState('business', 'Expo', false);
    const marker = 'EDITED_INSTALLED_MARKER_3447';
    const release = s.components['foundation.features.grid'];
    const installed = {
      ...structuredClone(release),
      source: release
        .source!.replace('features__inner', `${marker} features__inner`)
        .replace('.features {', `.features { --x-${marker}: 1;`)
    };
    s.components[installed.id] = installed;
    for (const args of [
      { componentId: 'features.grid', structure: true },
      { definitionId: installed.id, structure: true },
      { definitionId: installed.id, structure: true, section: 'markup', offset: 1 },
      { definitionId: installed.id, structure: true, section: 'css', offset: 0 }
    ]) {
      const out = await read(s, args);
      expect(JSON.stringify(out)).not.toContain(marker);
    }
    const out = await read(s, { componentId: 'features.grid', structure: true });
    expect(out.structure.markup.text).toContain('features__inner');
    expect(out.structure.note).toMatch(/differs from the theme's release/);
  });
});
