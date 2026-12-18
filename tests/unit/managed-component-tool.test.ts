/**
 * upsert_managed_component (#359): a whole managed component built, rebuilt and placed in one tool call, with a closed,
 * finite schema a grammar-constrained model can be held to, field errors named by their path, and a repair that sends
 * only what was wrong.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from 'svelte/compiler';
import type { ElementNode, InstanceNode, ListItem, ListProp, ObjectProp, ProjectState, RepeatNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent } from '@catalogue/index';
import { validateState } from '@pipeline/validate';
import { drafts } from '@engine/draft';
import { generateComponentsCss, generateManagedComponent, nestedOverrideClass } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { renderedContent } from '@generator/checks';
import { tableOccurrences } from '@generator/table-content';
import { executeTool, FOCUSED_WINDOW_TOKENS, toolsForRun, type ToolHost } from '@agent/tools';
import { newMacroMemory } from '@agent/macros';
import {
  managedComponentSchema,
  MANAGED_COMPONENT_ARGS,
  MANAGED_COMPONENT_FOCUSED_DESCRIPTION,
  MANAGED_COMPONENT_BRIEF
} from '@agent/managed-component';
import { COMPONENT_BLUEPRINTS, blueprintSection, retrieveBlueprints } from '@agent/examples';
import { findForbiddenShapes, OPEN_VALUE_KEY, toStrictSchema } from '@agent/strict-schema';
import { envelopeInstructions, envelopeSchema } from '@agent/constrained';
import { estimateRequestTokens, estimateTokens } from '@agent/budget';
import { ProjectSession } from '../../src/main/project/session';
import { projectDesign } from './fixtures/packs';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A project session behind the tool host, so history and undo are the app's own. */
async function session(starter: 'business' | 'blank' = 'blank') {
  const dir = mkdtempSync(join(tmpdir(), 'so-managed-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState(starter, 'Expo', false));
  let applies = 0;
  const host: ToolHost = {
    state: () => s.state,
    revision: () => s.revision,
    diagnostics: () => validateState(s.state),
    apply: async (operations, expectedRevision, label) => {
      applies++;
      const r = await s.apply({ operations, expectedRevision }, { label });
      return { ok: r.ok, revision: r.revision, results: r.results, error: r.error };
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    macros: newMacroMemory()
  };
  let n = 0;
  const call = async (args: unknown, id = `c${++n}`) => {
    const out = await executeTool('upsert_managed_component', JSON.stringify(args), host, id);
    return { ...out, content: out.content as Record<string, any> };
  };
  return { s, host, call, applies: () => applies, home: s.state.site.homePageId };
}

/** Problems that stop a project from being saved. */
const errors = (st: ProjectState) => validateState(st).filter((d) => d.severity === 'error');

/** A design as the app writes it, compiled for the server and the browser, in the exported site and in the editor. */
function compiles(st: ProjectState, defId: string) {
  const def = st.components[defId];
  for (const instrument of [false, true])
    for (const generate of ['server', 'client'] as const)
      compile(generateManagedComponent(st, def, { instrument }), { filename: defFile(def), generate, runes: true });
}

const tok = (token: string) => ({ token });

/** Plans side by side: a list of plans with a featured badge and a button each, a footnote slot, tone and layout axes. */
function pricing(extra: Record<string, unknown> = {}) {
  return {
    name: 'Pricing table',
    description: 'Plans side by side.',
    category: 'conversion',
    tags: ['pricing'],
    properties: [
      { type: 'string', name: 'heading', label: 'Heading', default: 'Plans' },
      { type: 'richtext', name: 'intro', label: 'Introduction', default: 'Pick the plan that fits.' },
      {
        type: 'enum',
        name: 'level',
        label: 'Heading level',
        options: [
          { value: 'h2', label: 'H2' },
          { value: 'h3', label: 'H3' }
        ],
        default: 'h2'
      },
      {
        type: 'list',
        name: 'plans',
        label: 'Plans',
        itemLabel: 'Plan',
        titleField: 'name',
        fields: [
          { type: 'string', name: 'name', label: 'Name', default: 'Plan' },
          { type: 'string', name: 'price', label: 'Price', default: '$0' },
          { type: 'boolean', name: 'featured', label: 'Featured', default: false },
          { type: 'link', name: 'cta', label: 'Button link' },
          { type: 'string', name: 'ctaLabel', label: 'Button text', default: 'Choose' }
        ],
        default: [
          {
            id: 'basic',
            values: [
              { field: 'name', value: 'Basic' },
              { field: 'price', value: '$9' },
              { field: 'ctaLabel', value: 'Start' }
            ]
          },
          {
            values: [
              { field: 'name', value: 'Pro' },
              { field: 'price', value: '$29' },
              { field: 'featured', value: true },
              { field: 'ctaLabel', value: 'Go pro' }
            ]
          }
        ]
      },
      {
        type: 'object',
        name: 'note',
        label: 'Note',
        fields: [
          { type: 'string', name: 'text', label: 'Text' },
          { type: 'link', name: 'link', label: 'Link' }
        ],
        default: [{ field: 'text', value: 'Prices include tax.' }]
      }
    ],
    nodes: [
      {
        kind: 'element',
        id: 'root',
        tag: 'section',
        children: ['header', 'list', 'footnote'],
        styles: [{ property: 'paddingBlock', value: tok('space.xl') }]
      },
      {
        kind: 'element',
        id: 'header',
        tag: 'header',
        children: ['title', 'intro'],
        styles: [
          { property: 'layout', value: 'stack' },
          { property: 'gap', value: tok('space.sm') }
        ]
      },
      {
        kind: 'text',
        id: 'title',
        tag: { $prop: 'level' },
        text: { $prop: 'heading' },
        styles: [{ property: 'textStyle', value: tok('text.h2') }]
      },
      { kind: 'text', id: 'intro', rich: true, text: { $prop: 'intro' }, when: { $prop: 'intro' } },
      {
        kind: 'element',
        id: 'list',
        tag: 'ul',
        children: ['plans'],
        styles: [
          { property: 'layout', value: 'stack' },
          { property: 'gap', value: tok('space.md') },
          { property: 'layout', value: 'grid', scope: 'desktop' },
          { property: 'columns', value: 3, scope: 'desktop' }
        ]
      },
      { kind: 'repeat', id: 'plans', list: 'plans', children: ['card'] },
      {
        kind: 'element',
        id: 'card',
        tag: 'li',
        children: ['badge', 'name', 'price', 'cta'],
        styles: [
          { property: 'paddingBlock', value: tok('space.lg') },
          { property: 'background', value: tok('color.surface-alt'), state: 'hover' }
        ]
      },
      { kind: 'text', id: 'badge', tag: 'span', text: 'Most popular', when: { ref: { $item: 'featured' }, eq: true } },
      { kind: 'text', id: 'name', tag: 'h3', text: { $item: 'name' } },
      { kind: 'text', id: 'price', tag: 'p', text: { $item: 'price' } },
      { kind: 'link', id: 'cta', link: { $item: 'cta' }, label: { $item: 'ctaLabel' }, appearance: 'secondary' },
      { kind: 'element', id: 'footnote', tag: 'footer', children: ['noteText', 'notes'], collapseEmpty: true },
      { kind: 'text', id: 'noteText', tag: 'p', text: { $prop: 'note', field: 'text' } },
      { kind: 'slot', id: 'notes', slot: 'notes' }
    ],
    parts: [
      { id: 'card', nodeId: 'card', label: 'Plan card' },
      { id: 'title', nodeId: 'title', label: 'Heading', styleControls: ['textStyle', 'color'] }
    ],
    slots: [{ name: 'notes', label: 'Notes', primitives: ['text', 'link'], max: 2 }],
    variantAxes: [
      {
        name: 'tone',
        label: 'Tone',
        options: [
          { id: 'light', label: 'Light' },
          {
            id: 'dark',
            label: 'Dark',
            styles: [
              { nodeId: 'root', property: 'background', value: tok('color.inverse') },
              { nodeId: 'root', property: 'color', value: tok('color.on-inverse') }
            ]
          }
        ]
      },
      {
        name: 'layout',
        label: 'Layout',
        default: 'grid',
        options: [
          { id: 'stack', label: 'Stacked' },
          { id: 'grid', label: 'Grid', styles: [{ nodeId: 'list', property: 'columns', value: 2, scope: 'desktop' }] }
        ]
      }
    ],
    ...extra
  };
}

const fields = (content: Record<string, any>) =>
  (content.error.details.fields as Array<{ field: string; message: string }>).map((f) => f.field);

/**
 * Whether a value is one the strict subset accepts, as a grammar compiled from it would: types, enums, closed
 * objects and their required keys, items, unions and the bounds the subset keeps. References are already resolved.
 */
function accepts(schema: Record<string, any>, v: unknown): boolean {
  if (Array.isArray(schema.anyOf)) return schema.anyOf.some((b: Record<string, any>) => accepts(b, v));
  if (Array.isArray(schema.enum) && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(v))) return false;
  const type = schema.type;
  if (type === 'string')
    return (
      typeof v === 'string' &&
      (schema.minLength === undefined || v.length >= schema.minLength) &&
      (schema.maxLength === undefined || v.length <= schema.maxLength)
    );
  if (type === 'number') return typeof v === 'number';
  if (type === 'integer')
    return (
      Number.isInteger(v) &&
      (schema.minimum === undefined || (v as number) >= schema.minimum) &&
      (schema.maximum === undefined || (v as number) <= schema.maximum)
    );
  if (type === 'boolean') return typeof v === 'boolean';
  if (type === 'null') return v === null;
  if (type === 'array')
    return (
      Array.isArray(v) &&
      (schema.minItems === undefined || v.length >= schema.minItems) &&
      (schema.maxItems === undefined || v.length <= schema.maxItems) &&
      v.every((x) => accepts(schema.items, x))
    );
  if (type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    return (
      Object.keys(o).every((k) => Object.hasOwn(schema.properties, k) && accepts(schema.properties[k], o[k])) &&
      (schema.required ?? []).every((k: string) => Object.hasOwn(o, k))
    );
  }
  return type === undefined && Array.isArray(schema.enum);
}

describe('upsert_managed_component: its schema (#359)', () => {
  it('only offers anchors on nodes that render an element', () => {
    const strict = toStrictSchema(managedComponentSchema());
    for (const node of pricing().nodes) {
      const args = { name: 'Test', nodes: [{ ...node, anchor: 'pricing' }] };
      const rendered = node.kind !== 'slot' && node.kind !== 'repeat';
      expect(accepts(strict, args), node.kind).toBe(rendered);
      expect(MANAGED_COMPONENT_ARGS.safeParse(args).success, node.kind).toBe(rendered);
    }
  });

  it('warns that each required list field needs its own default even when parameters omit descriptions', () => {
    expect(MANAGED_COMPONENT_FOCUSED_DESCRIPTION).toMatch(/required.*field.*default/i);
  });

  it('explains the base grid exception with and without parameter descriptions', () => {
    for (const focused of [true, false]) {
      const schema = JSON.stringify(managedComponentSchema(focused));
      expect(schema).toContain('Base gridTemplate and gridTemplateAreas apply from tablet up');
      expect(schema).not.toContain('(the default) is every size');
    }
    for (const text of [MANAGED_COMPONENT_FOCUSED_DESCRIPTION, MANAGED_COMPONENT_BRIEF])
      expect(text).toContain('Base gridTemplate applies from tablet up');
  });

  it('compiles to the strict subset with no forbidden shape and no value carried as encoded JSON', () => {
    const schema = managedComponentSchema();
    const strict = toStrictSchema(schema);
    expect(findForbiddenShapes(strict)).toEqual([]);
    expect(JSON.stringify(strict)).not.toContain(`"${OPEN_VALUE_KEY}"`);
    // The envelope a constrained run sends, inline and with shared definitions.
    const tool = { name: 'upsert_managed_component', description: '', parameters: schema };
    for (const compact of [false, true]) {
      const env = envelopeSchema([tool], { compact });
      expect(findForbiddenShapes(env)).toEqual([]);
      expect(JSON.stringify(env)).not.toContain(`"${OPEN_VALUE_KEY}"`);
    }
    // Nothing in the signature a small model reads is a json field it would have to escape.
    expect(envelopeInstructions([tool])).not.toMatch(/(?<![\w-])json(?![\w-])|json-object/);
  });

  it('takes real calls in its strict form, as a grammar compiled from it would, and refuses malformed ones', () => {
    const strict = toStrictSchema(managedComponentSchema());
    const chain = Array.from({ length: 300 }, (_, i) => ({ kind: 'element', id: `level${i}`, children: i < 299 ? [`level${i + 1}`] : [] }));
    const calls = [
      pricing({ placeOnPage: { pageId: '/', index: 0 } }),
      { name: 'Deep', nodes: chain },
      { name: 'Quiet', nodes: [{ kind: 'element', id: 'root', appear: 'none' }] },
      {
        name: 'Pricing table',
        repair: true,
        removeNodes: ['badge'],
        removeProperties: ['note'],
        nodes: [{ kind: 'text', id: 'name', tag: 'h3', text: { $item: 'name' } }]
      },
      {
        name: 'Notes',
        properties: [
          { type: 'table', name: 'hours', label: 'Hours', default: { columns: ['Day', 'Open'], rows: [['Mon', '9–5']] } },
          { type: 'choices', name: 'topics', label: 'Topics', default: [{ label: 'Kitchens' }] }
        ],
        nodes: [{ kind: 'element', id: 'root' }]
      },
      ...COMPONENT_BLUEPRINTS.map((b) => b.args)
    ];
    for (const c of calls) expect(accepts(strict, JSON.parse(JSON.stringify(c))), JSON.stringify(c).slice(0, 80)).toBe(true);
    // A node without its kind, a key no shape names, and a value sent as encoded JSON are each refused.
    expect(accepts(strict, { name: 'X', nodes: [{ id: 'root' }] })).toBe(false);
    expect(accepts(strict, { name: 'X', nodes: [{ kind: 'element', id: 'root', colour: 'red' }] })).toBe(false);
    expect(accepts(strict, { name: 'X', properties: { [OPEN_VALUE_KEY]: '[]' }, nodes: [{ kind: 'element', id: 'root' }] })).toBe(false);
  });

  it("keeps a heading's word reveal and an image's settle entrance out of a focused model's schema, and says the scopes in fewer words", () => {
    const design = (node: Record<string, unknown>) => ({
      name: 'Intro',
      nodes: [
        { kind: 'element', id: 'root', children: ['x'] },
        { id: 'x', ...node }
      ]
    });
    const heading = design({ kind: 'text', tag: 'h2', text: 'Hello', appear: 'words' });
    const photo = design({ kind: 'image', image: { assetId: 'a1', alt: 'A kitchen' }, appear: 'settle' });
    const scoped = design({ kind: 'text', text: 'Hi', styles: [{ property: 'color', value: tok('color.text'), scope: 'cq-narrow' }] });
    const full = toStrictSchema(managedComponentSchema());
    const focused = toStrictSchema(managedComponentSchema(true));
    for (const call of [heading, photo, scoped]) expect(accepts(full, call), JSON.stringify(call)).toBe(true);
    expect(accepts(focused, heading)).toBe(false);
    expect(accepts(focused, photo)).toBe(false);
    // A container's entrance and the container scopes stay.
    expect(accepts(focused, scoped)).toBe(true);
    expect(accepts(focused, { name: 'Quiet', nodes: [{ kind: 'element', id: 'root', appear: 'fade' }] })).toBe(true);
    // A large model keeps the whole account of the container scopes; a focused one the words its prompt uses.
    expect(JSON.stringify(managedComponentSchema())).toContain('nearest query container');
    const words = JSON.stringify(managedComponentSchema(true));
    expect(words).not.toContain('nearest query container');
    expect(words).toContain('the width of the column it sits in');
    expect(estimateTokens(words)).toBeLessThan(estimateTokens(JSON.stringify(managedComponentSchema())));
  });

  it('has the same, finite depth for a design of any depth: the nodes are a flat list that name their children', () => {
    const depthOf = (v: unknown): number => (v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v as object).map(depthOf)) : 0);
    const strict = toStrictSchema(managedComponentSchema());
    expect(depthOf(strict)).toBeLessThan(40);
    // The engine's limit: 300 nodes, each inside the one before it.
    const chain = Array.from({ length: 300 }, (_, i) => ({ kind: 'element', id: `level${i}`, children: i < 299 ? [`level${i + 1}`] : [] }));
    expect(MANAGED_COMPONENT_ARGS.safeParse({ name: 'Deep', nodes: chain }).success).toBe(true);
  });

  it('is offered without Developer mode to runs that may change the whole site, and to Create component, never to narrower runs', () => {
    const state = createStarterState('business', 'Test', false);
    const names = (r: { tools: Array<{ name: string }> }) => r.tools.map((t) => t.name);
    const home = state.pages[state.site.homePageId];
    const reads = (r: { tools: Array<{ name: string; parameters: unknown }> }) =>
      JSON.stringify(r.tools.find((t) => t.name === 'read_component')!.parameters);
    // A design built in the editor, for a run that edits one design (Foundation's sections are code).
    const def = projectDesign(state, {
      componentId: 'project.note',
      name: 'Note',
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Note' } },
      build: (b) => b.el('root', 'section', { name: 'Note' }, [b.text('text', 'p', 'A note')])
    });
    for (const capabilities of [
      { toolCalling: 'native' as const, contextWindowTokens: 200_000 },
      { toolCalling: 'native' as const, contextWindowTokens: 32_000 },
      { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_000 },
      { toolCalling: 'constrained-json' as const, contextWindowTokens: 200_000 }
    ]) {
      const base = { state, selection: null, capabilities, codeEnabled: false, definitionOps: true };
      const small = capabilities.toolCalling === 'constrained-json' || capabilities.contextWindowTokens < FOCUSED_WINDOW_TOKENS;
      // A small site run keeps its window for pages unless the request asks for a component. Every site run can read how
      // a design is built (#3447): "a table like the Features section" is a page request.
      expect(names(toolsForRun(base)).includes('upsert_managed_component')).toBe(!small);
      expect(names(toolsForRun({ ...base, componentRequest: true }))).toContain('upsert_managed_component');
      expect(reads(toolsForRun({ ...base, componentRequest: true }))).toContain('"structure"');
      expect(reads(toolsForRun(base))).toContain('"structure"');
      expect(reads(toolsForRun({ ...base, ask: true }))).toContain('"placement"');
      expect(names(toolsForRun({ ...base, task: 'component' }))[0]).toBe('upsert_managed_component');
      expect(names(toolsForRun({ ...base, ask: true }))).not.toContain('upsert_managed_component');
      expect(names(toolsForRun({ ...base, page: { route: home.route } }))).not.toContain('upsert_managed_component');
      expect(names(toolsForRun({ ...base, definition: true, definitionTarget: { definitionId: def.id } }))).not.toContain(
        'upsert_managed_component'
      );
    }
  });

  it('is counted as a constrained model reads it: its signature, not its JSON schema', () => {
    const state = createStarterState('business', 'Test', false);
    const { tools } = toolsForRun({
      state,
      selection: null,
      capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 16_384 },
      codeEnabled: false,
      definitionOps: true,
      componentRequest: true
    });
    expect(estimateRequestTokens('', tools, [], true)).toBe(estimateTokens(envelopeInstructions(tools)));
    // The grammar reads the schemas; the prompt carries only the much shorter signatures.
    expect(estimateRequestTokens('', tools, [], true) * 3).toBeLessThan(estimateRequestTokens('', tools, []));
  });
});

describe('upsert_managed_component: the role Insert gives it (#670)', () => {
  it('keeps the held design when a repair sends its nodes as a JSON string (#2045)', async () => {
    const { s, call } = await session();
    const nodes = [
      { kind: 'element', id: 'root', tag: 'div', children: ['line'] },
      { kind: 'divider', id: 'line' }
    ];
    expect((await call({ name: 'Banner', nodes: JSON.stringify([{ ...nodes[0], children: ['line', 'gone'] }, nodes[1]]) })).ok).toBe(false);
    // Text that is no list is refused without taking the held rows' place.
    const broken = await call({ name: 'Banner', repair: true, nodes: '[' });
    expect(broken.content.error.message).toContain('nodes: expected a list');
    const repaired = await call({ name: 'Banner', repair: true, nodes: JSON.stringify([nodes[0]]) });
    expect(repaired.ok).toBe(true);
    expect(
      Object.values(s.state.components[repaired.content.definitionId].tree!.nodes)
        .map((n) => n.kind)
        .sort()
    ).toEqual(['divider', 'element']);
  });

  it('points a local editor at the missing rebuild controls on the first successful placement', async () => {
    const { call, host, home } = await session();
    Object.assign(host, { basicComponent: true, deviceSections: { canMove: true } });
    const saved = await call({ name: 'Details', nodes: [{ kind: 'element', id: 'root', tag: 'div' }], placeOnPage: { pageId: home } });
    expect(saved.ok).toBe(true);
    expect(saved.content.note).toMatch(/component_details.*definitionId.*omit placeOnPage/);
    expect(saved.content.note).toContain(saved.content.definitionId);
  });

  it('keeps one local design and placement when a revision omits the returned definitionId', async () => {
    const { s, call, host, home, applies } = await session();
    Object.assign(host, { deviceSections: { canMove: true } });
    const first = await call(pricing({ placeOnPage: { pageId: home } }), 'once');
    expect(first.ok).toBe(true);
    const id = first.content.definitionId;
    const revision = s.revision;
    const saved = s.state;
    for (const repeat of [pricing({ repair: false }), pricing({ name: ' PRICING TABLE ', placeOnPage: { pageId: home } })]) {
      const duplicate = await call(repeat);
      expect(duplicate.ok).toBe(false);
      expect(duplicate.content.error.message).toContain(id);
      expect(duplicate.content.error.message).toContain('definitionId');
      expect(s.revision).toBe(revision);
      expect(s.state).toEqual(saved);
    }
    expect((await call(pricing({ placeOnPage: { pageId: home } }), 'once')).ok).toBe(true);
    expect(applies()).toBe(1);
    const updated = await call(pricing({ definitionId: id, description: 'Updated prices.' }));
    expect(updated.ok).toBe(true);
    expect(updated.content.definitionId).toBe(id);
    expect(s.state.pages[home].rootIds).toEqual(saved.pages[home].rootIds);
    expect((await call(pricing({ name: 'Other prices' }))).ok).toBe(true);
    // A fresh request is independent. Names alone never select a pre-existing component.
    host.macros = newMacroMemory();
    const next = await call(pricing());
    expect(next.ok).toBe(true);
    expect(next.content.definitionId).not.toBe(id);
  });

  it('records insertAs, keeps it through a rebuild that leaves it out, and keeps it for a repair', async () => {
    const { s, call } = await session();
    const card = { name: 'Card', nodes: [{ kind: 'element', id: 'root', tag: 'div' }] };
    const made = await call({ ...card, insertAs: 'element' });
    expect(made.ok).toBe(true);
    const { definitionId } = made.content;
    expect(s.state.components[definitionId].insertAs).toBe('element');
    expect((await call({ ...card, definitionId, description: 'A card.' })).ok).toBe(true);
    expect(s.state.components[definitionId].insertAs).toBe('element');
    // A rejected call's insertAs is held with the rest of it, so the repair need not send it again.
    expect((await call({ name: 'Banner', insertAs: 'section', nodes: [{ kind: 'element', id: 'root', children: ['gone'] }] })).ok).toBe(
      false
    );
    const repaired = await call({ name: 'Banner', repair: true, nodes: [{ kind: 'element', id: 'root' }] });
    expect(repaired.ok).toBe(true);
    expect(s.state.components[repaired.content.definitionId].insertAs).toBe('section');
    // A rebuild or a repair that names a role changes it.
    expect((await call({ ...card, definitionId, insertAs: 'section' })).ok).toBe(true);
    expect(s.state.components[definitionId].insertAs).toBe('section');
    expect((await call({ name: 'Strip', insertAs: 'section', nodes: [{ kind: 'element', id: 'root', children: ['gone'] }] })).ok).toBe(
      false
    );
    const changed = await call({ name: 'Strip', repair: true, insertAs: 'element', nodes: [{ kind: 'element', id: 'root' }] });
    expect(s.state.components[changed.content.definitionId].insertAs).toBe('element');
    expect(accepts(toStrictSchema(managedComponentSchema()), { ...card, insertAs: 'element' })).toBe(true);
    expect(accepts(toStrictSchema(managedComponentSchema()), { ...card, insertAs: 'row' })).toBe(false);
  });
});

describe('upsert_managed_component: building in one call (#359)', () => {
  it('immediately reports new reusability warnings with their node, just as apply_operations does', async () => {
    const { call } = await session();
    const { nodes } = pricing();
    const literal = [{ ...nodes[0], styles: [{ property: 'paddingBlock', value: '3.25rem' }] }, ...nodes.slice(1)];
    const built = await call(pricing({ nodes: literal }));
    expect(built.ok).toBe(true);
    const { definitionId } = built.content;
    expect(built.content.componentWarnings).toContainEqual(
      expect.objectContaining({
        code: 'COMPONENT_LITERAL_STYLE',
        definitionId,
        nodeId: 'root',
        message: expect.stringContaining('3.25rem')
      })
    );
    const rebuilt = await call(pricing({ definitionId, nodes: literal, description: 'Updated plans' }));
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.content.componentWarnings).toBeUndefined();
    const fixed = await call(pricing({ definitionId }));
    expect(fixed.ok).toBe(true);
    expect(fixed.content.componentWarnings).toBeUndefined();
  });

  it('gives the next placement operation for a new section only when it has not been placed', async () => {
    const { call, home } = await session();
    const built = await call(pricing({ insertAs: 'section' }));
    expect(built.content.note).toMatch(/node\.insert.*definitionId.*structure/);
    expect(built.content.note).toContain(built.content.definitionId);
    const placed = await call(pricing({ name: 'Full grid', insertAs: 'section', placeOnPage: { pageId: home } }));
    expect(placed.ok).toBe(true);
    expect(placed.content.note).not.toContain('node.insert');
  });

  it('reports every part targeting a repeat or a slot at its nodeId, before calling the engine', async () => {
    const { call, applies } = await session();
    const bad = pricing();
    bad.parts[0].nodeId = 'plans';
    bad.parts[1].nodeId = 'notes';
    const out = await call(bad);
    expect(out.ok).toBe(false);
    expect(fields(out.content)).toEqual(['parts[0].nodeId', 'parts[1].nodeId']);
    expect(applies()).toBe(0);
  });

  it('preserves an explicit decorative choice on editable and fixed pictures', async () => {
    const { s, call } = await session();
    const image = { assetId: null, alt: '', decorative: true };
    const design = {
      name: 'Pattern band',
      properties: [{ name: 'texture', type: 'image', label: 'Texture', default: image }],
      nodes: [
        { id: 'root', kind: 'element', children: ['pattern', 'edge'] },
        { id: 'pattern', kind: 'image', image: { $prop: 'texture' } },
        { id: 'edge', kind: 'image', image }
      ]
    };
    for (const focused of [true, false]) expect(accepts(toStrictSchema(managedComponentSchema(focused)), design)).toBe(true);
    const out = await call(design);
    expect(out.ok, JSON.stringify(out.content)).toBe(true);
    const saved = s.state.components[out.content.definitionId];
    expect(saved.properties.texture.default).toEqual(image);
    expect(saved.tree!.nodes.edge).toMatchObject({ image });
    expect(errors(s.state)).toEqual([]);
    expect(
      (
        await call({
          ...design,
          name: 'Invalid texture',
          properties: [{ ...design.properties[0], default: { ...image, decorative: 'yes' } }]
        })
      ).ok
    ).toBe(false);
  });

  it('creates a component with a list, bindings, conditions, parts, a slot and two variant axes, places it, and undoes both in one step', async () => {
    const { s, call, home } = await session();
    const entries = s.historyInfo().entries.length;
    const pageBefore = structuredClone(s.state.pages[home]);
    const out = await call(pricing({ placeOnPage: { pageId: '/', index: 0 } }));
    expect(out.ok).toBe(true);
    const { definitionId, rootNodeId, placed } = out.content;
    expect(rootNodeId).toBe('root');
    expect(placed.pageId).toBe(home);
    const def = s.state.components[definitionId];
    expect(def).toMatchObject({
      kind: 'managed',
      owner: 'project',
      name: 'Pricing table',
      description: 'Plans side by side.',
      category: 'conversion',
      tags: ['pricing']
    });
    expect(Object.keys(def.properties)).toEqual(['heading', 'intro', 'level', 'plans', 'note']);
    // List items as rows: an ID given is kept, and the fields left out start from their defaults.
    const plans = def.properties.plans as unknown as { default: ListItem[] };
    expect(plans.default.map((p) => [p.name, p.price, p.featured])).toEqual([
      ['Basic', '$9', false],
      ['Pro', '$29', true]
    ]);
    expect(plans.default[0].id).toBe('basic');
    expect((def.properties.note as unknown as { default: Record<string, unknown> }).default).toMatchObject({ text: 'Prices include tax.' });
    // The design keeps its IDs; style rows are kept by size and state.
    expect(def.tree!.rootIds).toEqual(['root']);
    expect(def.tree!.nodes.title).toMatchObject({ kind: 'text', tag: { $prop: 'level' }, text: { $prop: 'heading' } });
    expect(def.tree!.nodes.badge).toMatchObject({ when: { ref: { $item: 'featured' }, eq: true } });
    expect(def.tree!.nodes.noteText).toMatchObject({ text: { $prop: 'note', field: 'text' } });
    expect((def.tree!.nodes.plans as RepeatNode).list).toEqual({ $prop: 'plans' });
    expect(def.tree!.nodes.list.styles).toEqual({
      base: { layout: 'stack', gap: tok('space.md') },
      desktop: { layout: 'grid', columns: 3 }
    });
    expect(def.tree!.nodes.card.styles).toEqual({
      base: { paddingBlock: tok('space.lg') },
      'base:hover': { background: tok('color.surface-alt') }
    });
    expect((def.tree!.nodes.footnote as ElementNode).collapseEmpty).toBe(true);
    expect(Object.keys(def.parts)).toEqual(['root', 'card', 'title']);
    expect(def.slots).toEqual({ notes: { label: 'Notes', primitives: ['text', 'link'], max: 2 } });
    expect(def.variantAxes!.tone.options.dark.styles).toEqual({
      root: { base: { background: tok('color.inverse'), color: tok('color.on-inverse') } }
    });
    expect(def.variantAxes!.layout).toMatchObject({
      default: 'grid',
      options: { grid: { styles: { list: { desktop: { columns: 2 } } } } }
    });
    // Placed first on the home page, with its own copies of the default plans.
    const page = s.state.pages[home];
    expect(page.rootIds[0]).toBe(placed.nodeId);
    const node = page.nodes[placed.nodeId] as InstanceNode;
    expect(node).toMatchObject({ kind: 'instance', definitionId });
    expect((node.props.plans as ListItem[]).map((p) => p.name)).toEqual(['Basic', 'Pro']);
    expect(errors(s.state)).toEqual([]);
    compiles(s.state, definitionId);

    expect(s.historyInfo().entries.length).toBe(entries + 1);
    const built = structuredClone(s.state);
    await s.undo();
    expect(s.state.components[definitionId]).toBeUndefined();
    expect(s.state.pages[home]).toEqual(pageBefore);
    await s.redo();
    expect(s.state.components[definitionId]).toEqual(built.components[definitionId]);
    expect(s.state.pages[home]).toEqual(built.pages[home]);
  });

  it('keeps a see-through site color and a backdrop blur in a design, and refuses a strength out of range (#353)', async () => {
    const { s, call } = await session();
    const glass = (alpha: number) => {
      const args = pricing() as { nodes: Array<{ id: string; styles?: unknown[] }> };
      args.nodes
        .find((n) => n.id === 'card')!
        .styles!.push({ property: 'background', value: { token: 'color.surface', alpha } }, { property: 'backdropBlur', value: '12px' });
      return args;
    };
    expect(accepts(toStrictSchema(managedComponentSchema()), JSON.parse(JSON.stringify(glass(0.7))))).toBe(true);
    const out = await call(glass(0.7));
    expect(out.ok).toBe(true);
    expect(s.state.components[out.content.definitionId].tree!.nodes.card.styles?.base).toMatchObject({
      background: { token: 'color.surface', alpha: 0.7 },
      backdropBlur: '12px'
    });
    const bad = await call(glass(1.5));
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad.content)).toContain('from 0 to 1');
    // A link holds its token and strength only: another key is refused by the tool, not dropped.
    const extra = pricing() as { nodes: Array<{ id: string; styles?: unknown[] }> };
    extra.nodes
      .find((n) => n.id === 'card')!
      .styles!.push({ property: 'background', value: { token: 'color.surface', alpha: 0.5, opacity: 0.5 } });
    expect((await call(extra)).ok).toBe(false);
  });

  it('names each problem by its path, in the arguments as sent, and applies nothing', async () => {
    const { s, call, applies } = await session();
    const bad = pricing({ placeOnPage: { pageId: '/nowhere/' } });
    bad.nodes[0].children = ['header', 'list', 'footer'];
    bad.nodes[2] = { kind: 'text', id: 'title', tag: 'h2', text: { $prop: 'headline' } } as never;
    bad.nodes[9] = { kind: 'text', id: 'price', tag: 'p', text: { $item: 'cost' } } as never;
    bad.nodes.push({ kind: 'text', id: 'stray', tag: 'p', text: { $item: 'name' } } as never);
    bad.parts[1].nodeId = 'heading';
    bad.variantAxes[0].options[1].styles![0].nodeId = 'base';
    bad.variantAxes[1].default = 'masonry';
    const before = structuredClone(s.state);
    const out = await call(bad);
    expect(out.ok).toBe(false);
    expect(out.content.error.code).toBe('VALIDATION_FAILED');
    expect(fields(out.content).sort()).toEqual(
      [
        'nodes[0].children[2]',
        'nodes[2].text',
        'nodes[9].text',
        'nodes[11]',
        'nodes[14]',
        'nodes[14].text',
        'parts[1].nodeId',
        'variantAxes[0].options[1].styles[0].nodeId',
        'variantAxes[1].default',
        'placeOnPage.pageId'
      ].sort()
    );
    // The messages name what is wrong in the model's own terms.
    const msg = (f: string) =>
      (out.content.error.details.fields as Array<{ field: string; message: string }>).find((x) => x.field === f)!.message;
    expect(msg('nodes[2].text')).toMatch(/"headline", which is not one of the properties \(heading, intro, level, plans, note\)/);
    expect(msg('nodes[9].text')).toMatch(/"plans" items have no field "cost"/);
    // A node no children list names, because its parent named another ID, is a second root.
    expect(msg('nodes[11]')).toMatch(/"footnote" is inside no other node/);
    expect(msg('nodes[14]')).toMatch(/"stray" is inside no other node/);
    expect(msg('nodes[14].text')).toMatch(/"stray" shows the item field "name" outside any repeat/);
    expect(applies()).toBe(0);
    expect(s.state).toEqual(before);
  });

  it('refuses a name every object already has as a key, by its path, instead of failing on it', async () => {
    const { call, applies } = await session();
    const args = pricing();
    args.nodes.push({ kind: 'divider', id: 'constructor' } as never);
    (args.nodes[11] as { children: string[] }).children.push('constructor');
    args.parts.push({ id: '__proto__', nodeId: 'card', label: 'Card' });
    args.slots[0].name = 'toString';
    (args.properties[3] as { fields: Array<{ name: string }> }).fields[0].name = 'hasOwnProperty';
    args.variantAxes[0].options[1].styles!.push({ nodeId: 'constructor', property: 'color', value: tok('color.brand') } as never);
    args.variantAxes[1].name = 'valueOf';
    args.variantAxes[0].options[0].id = 'prototype';
    const out = await call(args);
    expect(out.ok).toBe(false);
    expect(fields(out.content)).toEqual(
      expect.arrayContaining([
        'nodes[14].id',
        'parts[2].id',
        'slots[0].name',
        'properties[3].fields[0].name',
        'variantAxes[1].name',
        'variantAxes[0].options[0].id'
      ])
    );
    const msg = (f: string) =>
      (out.content.error.details.fields as Array<{ field: string; message: string }>).find((x) => x.field === f)!.message;
    for (const f of ['nodes[14].id', 'parts[2].id', 'variantAxes[1].name', 'variantAxes[0].options[0].id'])
      expect(msg(f)).toMatch(/is a reserved name/);
    expect(applies()).toBe(0);
  });

  it('names a wrong shape by its path, and a property whose default does not fit it', async () => {
    const { call } = await session();
    const shape = pricing();
    delete (shape.nodes[8] as Record<string, unknown>).text;
    // An image whose alt is a number matches none of the image field's shapes: the image's own is named.
    shape.nodes.push({ kind: 'image', id: 'pic', image: { assetId: null, alt: 42 } } as never);
    (shape.nodes[6] as { children: string[] }).children.push('pic');
    const out = await call(shape);
    expect(out.ok).toBe(false);
    expect(fields(out.content)).toEqual(['nodes[8].text', 'nodes[14].image.alt']);

    const typed = pricing();
    (typed.properties[3] as { default: unknown[] }).default = [
      {
        values: [
          { field: 'name', value: 'Basic' },
          { field: 'cost', value: '$9' }
        ]
      }
    ];
    (typed.properties[2] as { default: string }).default = 'h5';
    const second = await call(typed);
    expect(second.ok).toBe(false);
    expect(fields(second.content)).toEqual(expect.arrayContaining(['properties[3].default[0].values[1].field', 'properties[2].default']));
  });

  it('names a problem only the engine finds by the node it is about', async () => {
    const { call } = await session();
    const args = pricing();
    // A list item outside a list: the engine's tag checks find it.
    args.nodes[1] = { ...args.nodes[1], tag: 'li' } as never;
    const out = await call(args);
    expect(out.ok).toBe(false);
    expect(fields(out.content)).toEqual(['nodes[1]']);
  });

  it('builds and places a component with the project copied no more often than the same batch from the editor, and once more', async () => {
    const tool = await session();
    const start = drafts.made;
    const out = await tool.call(pricing({ placeOnPage: { pageId: tool.home } }));
    const made = drafts.made - start;
    expect(out.ok).toBe(true);
    // The same operations from the editor, on a project of its own: the batch applied once.
    const editor = await session();
    const before = drafts.made;
    const ops = out.ops!.map((o) => (o.type === 'node.insert' ? { ...o, owner: { kind: 'page' as const, id: editor.home } } : o));
    expect((await editor.s.apply({ operations: ops }, { label: 'Build' })).ok).toBe(true);
    const manual = drafts.made - before;
    expect(manual).toBe(1);
    expect(made).toBeLessThanOrEqual(manual + 1);
  });

  it('names the root part pointed at another node by its row, and a placement outside the page by placeOnPage', async () => {
    const { s, call, home } = await session();
    const args = pricing();
    args.parts.push({ id: 'root', nodeId: 'header', label: 'Section' });
    expect(fields((await call(args)).content)).toEqual(['parts[2].nodeId']);
    const count = s.state.pages[home].rootIds.length;
    expect(fields((await call(pricing({ placeOnPage: { pageId: home, index: count + 1 } }))).content)).toEqual(['placeOnPage.index']);
    // A list item may be a component's root, but not placed straight on a page: only the two together break it.
    const item = pricing({ placeOnPage: { pageId: home } });
    item.nodes[0] = { ...item.nodes[0], tag: 'li' } as never;
    expect(fields((await call(item)).content)).toEqual(['placeOnPage']);
    const last = await call(pricing({ placeOnPage: { pageId: home, index: count } }));
    expect(last.ok).toBe(true);
    expect(s.state.pages[home].rootIds.at(-1)).toBe(last.content.placed.nodeId);
  });

  it('repairs a CSS layout and edge names with native style rows, never translating a rejected call', async () => {
    const { call, applies } = await session();
    const name = 'Information card';
    const element = { kind: 'element', id: 'root' };
    const rejected = await call({
      name,
      nodes: [
        {
          ...element,
          styles: [
            { property: 'display', value: 'flex' },
            { property: 'flex-direction', value: 'column' },
            { property: 'marginTop', value: '12px' },
            { property: 'padding-bottom', value: '8px' }
          ]
        }
      ]
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.content.error.message).toMatch(
      /display.*layout.*flex-direction.*stack.*marginTop.*marginBlockStart.*padding-bottom.*paddingBlockEnd/
    );
    expect(applies()).toBe(0);
    const corrected = await call({
      name,
      repair: true,
      nodes: [
        {
          ...element,
          styles: [
            { property: 'layout', value: 'stack' },
            { property: 'marginBlockStart', value: '12px' },
            { property: 'paddingBlockEnd', value: '8px' }
          ]
        }
      ]
    });
    expect(corrected.ok).toBe(true);
    expect(applies()).toBe(1);
  });

  it('guides CSS-style names to the managed property on both a node and a public part without accepting either mistake', async () => {
    const { call, applies } = await session();
    for (const text of [MANAGED_COMPONENT_FOCUSED_DESCRIPTION, MANAGED_COMPONENT_BRIEF])
      expect(text).toMatch(/align.*justify.*gridTemplate/);
    const first = await call({
      name: 'Studio stats strip',
      nodes: [{ kind: 'element', id: 'root', styles: [{ property: 'alignItems', value: 'center' }] }],
      parts: [{ id: 'root', nodeId: 'root', label: 'Stats', styleControls: ['alignItems', 'justifyContent'] }]
    });
    expect(first.ok).toBe(false);
    expect(fields(first.content).sort()).toEqual(['nodes[0].styles[0].property', 'parts[0].styleControls']);
    expect(first.content.error.message).toMatch(/alignItems.*"align".*justifyContent.*"justify"/);
    expect(applies()).toBe(0);
    const fixed = await call({
      name: 'Studio stats strip',
      repair: true,
      nodes: [{ kind: 'element', id: 'root', styles: [{ property: 'align', value: 'center' }] }],
      parts: [{ id: 'root', nodeId: 'root', label: 'Stats', styleControls: ['align', 'justify'] }]
    });
    expect(fixed.ok).toBe(true);
    expect(applies()).toBe(1);
  });

  it('repairs a rejected call from only the corrected node, and refuses a repair with nothing to repair', async () => {
    const { s, call, applies } = await session();
    const none = await call({ name: 'Nothing', repair: true, nodes: [{ kind: 'divider', id: 'x' }] });
    expect(none.ok).toBe(false);
    expect(fields(none.content)).toEqual(['repair']);

    const bad = pricing();
    bad.nodes[8] = { kind: 'text', id: 'name', tag: 'h3', text: { $item: 'title' } } as never;
    (bad.properties[2] as { default: string }).default = 'h5';
    const first = await call(bad);
    expect(first.ok).toBe(false);
    expect(fields(first.content).sort()).toEqual(['nodes[8].text', 'properties[2].default']);
    expect(first.content.error.message).toMatch(/repair: true/);

    const level = {
      type: 'enum',
      name: 'level',
      label: 'Heading level',
      options: [
        { value: 'h2', label: 'H2' },
        { value: 'h3', label: 'H3' }
      ],
      default: 'h3'
    };
    const fixed = await call({
      name: 'Pricing table',
      repair: true,
      nodes: [{ kind: 'text', id: 'name', tag: 'h3', text: { $item: 'name' } }],
      properties: [level]
    });
    expect(fixed.ok).toBe(true);
    expect(applies()).toBe(1);
    const def = s.state.components[fixed.content.definitionId];
    expect(def.tree!.nodes.name).toMatchObject({ text: { $item: 'name' } });
    // The property was replaced in its place, by its name; the others are the rejected call's.
    expect(Object.keys(def.properties)).toEqual(['heading', 'intro', 'level', 'plans', 'note']);
    expect(def.properties.level.default).toBe('h3');
    // Everything else came from the rejected call.
    expect(Object.keys(def.tree!.nodes)).toHaveLength(14);
    expect(Object.keys(def.variantAxes!)).toEqual(['tone', 'layout']);
    // Once applied, there is nothing left to repair.
    const again = await call({ name: 'Pricing table', repair: true, nodes: [{ kind: 'divider', id: 'x' }] });
    expect(fields(again.content)).toEqual(['repair']);
  });

  it('repairs only the component it names, and never from a call made before that component changed', async () => {
    const { s, call } = await session();
    const a = await call(pricing({ name: 'Alpha' }));
    const b = await call(pricing({ name: 'Beta' }));
    const [alpha, beta] = [a.content.definitionId, b.content.definitionId];
    const broken = (definitionId: string, name: string) => {
      const args = pricing({ definitionId, name });
      args.nodes[8] = { kind: 'text', id: 'name', tag: 'h3', text: { $item: 'title' } } as never;
      return args;
    };
    expect((await call(broken(alpha, 'Alpha'))).ok).toBe(false);
    expect((await call(broken(beta, 'Beta'))).ok).toBe(false);
    const name = { kind: 'text', id: 'name', tag: 'h4', text: { $item: 'name' } };
    // Beta's rejected call came last; a repair of Alpha still mends Alpha's.
    const repaired = await call({ definitionId: alpha, name: 'Alpha', repair: true, nodes: [name] });
    expect(repaired.ok).toBe(true);
    expect(s.state.components[alpha].tree!.nodes.name).toMatchObject({ tag: 'h4' });
    expect(s.state.components[beta].tree!.nodes.name).toMatchObject({ tag: 'h3', text: { $item: 'name' } });
    // Beta changes after its call was rejected: a repair would put back what that call saw, so it is refused.
    const r = await s.apply(
      { operations: [{ type: 'component.rename', definitionId: beta, name: 'Beta', description: 'Changed since.' }] },
      { label: 'Edit' }
    );
    expect(r.ok).toBe(true);
    const before = structuredClone(s.state.components[beta]);
    const stale = await call({ definitionId: beta, name: 'Beta', repair: true, nodes: [name] });
    expect(fields(stale.content)).toEqual(['repair']);
    expect(stale.content.error.message).toMatch(/changed since that call was rejected/);
    expect(s.state.components[beta]).toEqual(before);
  });

  it('repairs a node given twice, leaves out what removeNodes names, and never takes a malformed flag for a whole new call', async () => {
    const { s, call, applies } = await session();
    const twice = pricing();
    twice.nodes.push({ kind: 'text', id: 'price', tag: 'p', text: 'Twice' } as never);
    expect(fields((await call(twice)).content)).toEqual(['nodes[14].id']);
    // "true" as text: refused, and the rejected call is still there to repair.
    const flag = await call({ name: 'Pricing table', repair: 'true', nodes: [{ kind: 'element', id: 'root', tag: 'section' }] });
    expect(fields(flag.content)).toEqual(['repair']);
    const misuse = await call({ name: 'Pricing table', removeNodes: ['badge'], nodes: [{ kind: 'element', id: 'root' }] });
    expect(fields(misuse.content)).toEqual(['removeNodes']);
    const loose = await call({ name: 'Pricing table', repair: true, removeNodes: 'badge' });
    expect(fields(loose.content)).toEqual(['removeNodes']);
    // Sending "price" once leaves it once; removeNodes takes the badge out of the design, and a property of the same
    // name as a node would stay.
    const card = { kind: 'element', id: 'card', tag: 'li', children: ['name', 'price', 'cta'] };
    const done = await call({
      name: 'Pricing table',
      repair: true,
      removeNodes: ['badge'],
      nodes: [{ kind: 'text', id: 'price', tag: 'p', text: { $item: 'price' } }, card]
    });
    expect(done.ok).toBe(true);
    expect(applies()).toBe(1);
    const nodes = s.state.components[done.content.definitionId].tree!.nodes;
    expect(nodes.badge).toBeUndefined();
    expect(nodes.price).toMatchObject({ text: { $item: 'price' } });
    expect(Object.keys(nodes)).toHaveLength(13);
  });

  it('shows how to drop an undeclared visibility condition without removing the list it controls', async () => {
    const { s, call, applies } = await session();
    const design = pricing();
    const list = design.nodes.find((node) => node.id === 'list')!;
    const hidden = { ...list, unless: { $prop: 'hidePlans' } };
    const first = await call({ ...design, nodes: design.nodes.map((node) => (node === list ? hidden : node)) });
    expect(first.ok).toBe(false);
    expect(first.content.error.message).toContain('unless');
    expect(first.content.error.message).toContain('hidePlans');
    expect(first.content.error.message).toContain('resend the whole node "list" without unless');
    const repeated = await call({ name: design.name, repair: true, nodes: [hidden], removeNodes: ['list'] });
    expect(repeated.ok).toBe(false);
    expect(repeated.content.error.message).toContain('removeNodes');
    expect(applies()).toBe(0);
    const repaired = await call({ name: design.name, repair: true, nodes: [list] });
    expect(repaired.ok).toBe(true);
    expect(applies()).toBe(1);
    expect(s.state.components[repaired.content.definitionId].tree!.nodes.list).toMatchObject({ children: ['plans'] });
  });

  it('repairs a rebuild only by its definitionId, and never reads a list sent as something else as an empty one', async () => {
    const { s, call } = await session();
    const made = await call(pricing({ name: 'Alpha' }));
    const id = made.content.definitionId;
    const before = structuredClone(s.state.components[id]);
    const bad = pricing({ definitionId: id, name: 'Alpha' }) as Record<string, any>;
    bad.properties = { heading: { type: 'string', label: 'Heading' } };
    expect(fields((await call(bad)).content)).toEqual(['properties']);
    const name = { kind: 'text', id: 'name', tag: 'h4', text: { $item: 'name' } };
    // Named only, a repair is for a new component called that: not this rebuild.
    expect(fields((await call({ name: 'Alpha', repair: true, nodes: [name] })).content)).toEqual(['repair']);
    // By its definitionId, the properties sent as a map are still what is wrong, not an empty contract.
    expect(fields((await call({ definitionId: id, name: 'Alpha', repair: true, nodes: [name] })).content)).toEqual(['properties']);
    expect(s.state.components[id]).toEqual(before);
  });

  it('takes back as whole a text, default or item value a read shortened, and nothing that only ends in an ellipsis', async () => {
    const { s, call } = await session();
    const long = 'Every plan includes setup, training and a named contact. '.repeat(6).trim();
    const shown = `${long.slice(0, 219)}…`;
    const args = pricing();
    args.nodes[3] = { kind: 'text', id: 'intro', tag: 'p', text: long } as never;
    (args.properties[0] as { default: string }).default = long;
    (args.properties[3] as { default: Array<{ id?: string; values: unknown[] }> }).default[0].values.push({
      field: 'price',
      value: long
    } as never);
    (args.properties[3] as { default: Array<{ id?: string; values: unknown[] }> }).default[0].values.splice(1, 1);
    const made = await call(args);
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    // The rebuild sends them as read_component shows them: cut to 220 characters, ending in …, with an entrance it read.
    const again = pricing({ definitionId: id });
    again.nodes[0] = { ...again.nodes[0], appear: 'fade' } as never;
    again.nodes[3] = { kind: 'text', id: 'intro', tag: 'p', text: shown } as never;
    (again.properties[0] as { default: string }).default = shown;
    (again.properties[3] as { default: Array<{ id?: string; values: unknown[] }> }).default[0].values.splice(1, 1, {
      field: 'price',
      value: shown
    } as never);
    again.nodes[8] = { kind: 'text', id: 'name', tag: 'h3', text: 'Plans…' } as never;
    expect((await call(again)).ok).toBe(true);
    const def = s.state.components[id];
    expect(def.tree!.nodes.intro).toMatchObject({ text: long });
    expect(def.tree!.nodes.root).toMatchObject({ appear: 'fade' });
    expect(def.properties.heading.default).toBe(long);
    expect((def.properties.plans.default as ListItem[]).find((p) => p.id === 'basic')!.price).toBe(long);
    // An ellipsis the call means is kept as it is.
    expect(def.tree!.nodes.name).toMatchObject({ text: 'Plans…' });
    // A container's entrance turned off (for the site's motion style) is written back as it was read.
    const quiet = pricing({ definitionId: id });
    quiet.nodes[0] = { ...quiet.nodes[0], appear: 'none' } as never;
    expect((await call(quiet)).ok).toBe(true);
    expect(s.state.components[id].tree!.nodes.root).toMatchObject({ appear: 'none' });
  });

  it('keeps a row a repair cannot address, and names a malformed definitionId instead of failing on it', async () => {
    const { s, call } = await session();
    const bad = pricing();
    bad.properties.push({ type: 'string', label: 'Internal note' } as never);
    bad.nodes[8] = { kind: 'text', id: 'name', tag: 'h3', text: { $item: 'title' } } as never;
    const first = await call(bad);
    expect(fields(first.content)).toEqual(expect.arrayContaining(['properties[5].name']));
    const msg = (out: { content: Record<string, any> }, f: string) =>
      (out.content.error.details.fields as Array<{ field: string; message: string }>).find((x) => x.field === f)?.message;
    expect(msg(first, 'properties[5].name')).toMatch(/cannot be repaired by it: send the whole component again/);
    // Mending the node leaves the nameless property where it was, still refused, rather than dropping it unseen.
    const again = await call({
      name: 'Pricing table',
      repair: true,
      nodes: [{ kind: 'text', id: 'name', tag: 'h3', text: { $item: 'name' } }]
    });
    expect(fields(again.content)).toEqual(['properties[5].name']);
    const count = Object.keys(s.state.components).length;
    const odd = await executeTool(
      'upsert_managed_component',
      JSON.stringify({ name: 'Cards', repair: true, definitionId: { toString: null } }),
      { ...{ state: () => s.state, revision: () => s.revision }, macros: newMacroMemory() } as unknown as ToolHost,
      'odd'
    );
    expect(odd.ok).toBe(false);
    expect(
      (odd.content as unknown as { error: { details: { fields: Array<{ field: string }> } } }).error.details.fields.map((f) => f.field)
    ).toEqual(['definitionId']);
    expect(Object.keys(s.state.components)).toHaveLength(count);
  });

  it('names a rebuild its existing placements cannot take by the design, whether or not it asks for another placement', async () => {
    const { call, home } = await session();
    const made = await call(pricing({ placeOnPage: { pageId: home } }));
    for (const placeOnPage of [undefined, { pageId: home }]) {
      const next = pricing({ definitionId: made.content.definitionId, ...(placeOnPage ? { placeOnPage } : {}) });
      next.nodes[0] = { ...next.nodes[0], tag: 'li' } as never;
      const out = await call(next);
      expect(out.ok).toBe(false);
      expect(fields(out.content)).toEqual(['nodes']);
    }
  });

  it('refuses a rebuild a placement cannot take, leaving the page, the design and the history as they were', async () => {
    const { s, call, home } = await session();
    const made = await call(pricing({ placeOnPage: { pageId: home } }));
    const { definitionId, placed } = made.content;
    const owner = { kind: 'page' as const, id: home };
    const filled = await s.apply(
      {
        operations: [
          { type: 'node.insert', owner, parentId: placed.nodeId, slot: 'notes', primitive: 'paragraph', text: 'Prices include tax.' }
        ]
      },
      { label: 'Fill' }
    );
    expect(filled.ok).toBe(true);
    const before = structuredClone(s.state);
    const [revision, entries] = [s.revision, s.historyInfo().entries.length];
    // The slot goes, while it holds this placement's note; and another placement is asked for in the same call.
    const next = pricing({ definitionId, placeOnPage: { pageId: home } });
    next.slots = [];
    next.nodes = next.nodes.filter((n) => n.id !== 'notes');
    next.nodes.find((n) => n.id === 'footnote')!.children = ['noteText'];
    const out = await call(next);
    expect(out.ok).toBe(false);
    expect(s.state).toEqual(before);
    expect([s.revision, s.historyInfo().entries.length]).toEqual([revision, entries]);
  });

  it('keeps through a rebuild what a link written as its address cannot say, while it goes to the same place (#582)', async () => {
    const { s, call } = await session();
    const args = pricing();
    args.nodes = args.nodes.map((n) => ((n as { id: string }).id === 'cta' ? { ...n, link: 'https://shop.example/' } : n)) as never;
    const made = await call(args);
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    // The author opened it in a new tab and marked it paid, in the Inspector.
    // The session holds its project frozen: a hand edit is a changed copy put in its place.
    const changed = structuredClone(s.state);
    // Its clicks are counted too (#3614).
    changed.components[id].tree!.nodes.cta = {
      ...changed.components[id].tree!.nodes.cta,
      link: { type: 'url', target: 'https://shop.example/', newTab: true, rel: ['sponsored'], count: { event: 'Shop' } }
    } as never;
    s.state = changed;
    expect((await call(pricing({ definitionId: id, nodes: args.nodes }))).ok).toBe(true);
    expect(s.state.components[id].tree!.nodes.cta).toMatchObject({
      link: { type: 'url', target: 'https://shop.example/', newTab: true, rel: ['sponsored'], count: { event: 'Shop' } }
    });
    // Somewhere else, it is a new link.
    const moved = args.nodes.map((n) => ((n as { id: string }).id === 'cta' ? { ...n, link: 'https://other.example/' } : n));
    expect((await call(pricing({ definitionId: id, nodes: moved }))).ok).toBe(true);
    expect((s.state.components[id].tree!.nodes.cta as { link: unknown }).link).toEqual({ type: 'url', target: 'https://other.example/' });
  });

  it('keeps a hosted checkout a checkout through a rebuild that sends back its address, with its price (#5508)', async () => {
    const { s, call } = await session();
    const STRIPE = 'https://buy.stripe.com/9AQ5mN1gH2';
    const args = pricing();
    args.nodes = args.nodes.map((n) => ((n as { id: string }).id === 'cta' ? { ...n, link: STRIPE } : n)) as never;
    const made = await call(args);
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    const changed = structuredClone(s.state);
    changed.components[id].tree!.nodes.cta = {
      ...changed.components[id].tree!.nodes.cta,
      link: { type: 'payment', target: STRIPE, price: 'USD 50', newTab: true }
    } as never;
    s.state = changed;
    expect((await call(pricing({ definitionId: id, nodes: args.nodes }))).ok).toBe(true);
    expect((s.state.components[id].tree!.nodes.cta as { link: unknown }).link).toEqual({
      type: 'payment',
      target: STRIPE,
      price: 'USD 50',
      newTab: true
    });
  });

  it("keeps through a rebuild what the tool has no field for: a slot's categories", async () => {
    const { s, call } = await session();
    const args = pricing();
    args.slots = [{ name: 'notes', label: 'Notes', categories: ['media'] } as never];
    const made = await call(args);
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    const again = pricing({ definitionId: id });
    again.slots = [{ name: 'notes', label: 'Small print' }] as never;
    expect((await call(again)).ok).toBe(true);
    expect(s.state.components[id].slots!.notes).toMatchObject({ label: 'Small print', categories: ['media'] });
  });

  it('keeps through a rebuild a property the host offered to a live Copy Editor', async () => {
    const { s, call } = await session();
    const made = await call(pricing());
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    const r = await s.apply(
      {
        operations: [
          {
            type: 'component.setPropSchema',
            definitionId: id,
            prop: 'heading',
            schema: { ...s.state.components[id].properties.heading, copyEditable: true }
          }
        ]
      },
      { label: 'Mark' }
    );
    expect(r.ok).toBe(true);
    expect((await call(pricing({ definitionId: id, description: 'Prices.' }))).ok).toBe(true);
    expect(s.state.components[id].properties.heading).toMatchObject({ copyEditable: true });
  });

  it('keeps through a rebuild which defaults are sample content, on a property and on a list field (#1639)', async () => {
    const { s, call } = await session();
    const made = await call(pricing());
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    const was = s.state.components[id].properties;
    const plans = was.plans as ListProp;
    const note = was.note as ObjectProp;
    const r = await s.apply(
      {
        operations: [
          { type: 'component.setPropSchema', definitionId: id, prop: 'heading', schema: { ...was.heading, sampleDefault: true } },
          {
            type: 'component.setPropSchema',
            definitionId: id,
            prop: 'plans',
            schema: { ...plans, sampleDefault: true, fields: { ...plans.fields, name: { ...plans.fields.name, sampleDefault: true } } }
          },
          {
            type: 'component.setPropSchema',
            definitionId: id,
            prop: 'note',
            schema: { ...note, fields: { ...note.fields, text: { ...note.fields.text, sampleDefault: true } } }
          }
        ]
      },
      { label: 'Mark' }
    );
    expect(r.ok).toBe(true);
    expect((await call(pricing({ definitionId: id, description: 'Prices.' }))).ok).toBe(true);
    // The rebuild really replaced the definition, rather than leaving it as it was.
    expect(s.state.components[id].description).toBe('Prices.');
    const now = s.state.components[id].properties;
    expect(now.heading).toMatchObject({ sampleDefault: true });
    expect(now.note).toMatchObject({ fields: { text: { sampleDefault: true } } });
    expect((now.note as ObjectProp).fields.link.sampleDefault).toBeUndefined();
    expect(now.plans).toMatchObject({ sampleDefault: true, fields: { name: { sampleDefault: true } } });
    expect((now.plans as ListProp).fields.price.sampleDefault).toBeUndefined();
  });

  it('keeps through a rebuild that a table is shown to visitors in full (#3443)', async () => {
    const { s, call } = await session();
    const notes = (extra: Record<string, unknown> = {}) => ({
      name: 'Notes',
      properties: [{ type: 'table', name: 'hours', label: 'Hours', default: { columns: ['Day', 'Open'], rows: [['Mon', '9–5']] } }],
      nodes: [{ kind: 'element', id: 'root' }],
      ...extra
    });
    const made = await call(notes());
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    const r = await s.apply(
      {
        operations: [
          {
            type: 'component.setPropSchema',
            definitionId: id,
            prop: 'hours',
            schema: { ...s.state.components[id].properties.hours, published: true }
          }
        ]
      },
      { label: 'Mark' }
    );
    expect(r.ok).toBe(true);
    expect((await call(notes({ definitionId: id, description: 'Opening hours.' }))).ok).toBe(true);
    expect(s.state.components[id].description).toBe('Opening hours.');
    expect(s.state.components[id].properties.hours).toMatchObject({ type: 'table', published: true });
    // Rebuilt as something other than a table, the mark goes with the table.
    expect(
      (await call(notes({ definitionId: id, properties: [{ type: 'string', name: 'hours', label: 'Hours', default: 'Mon 9–5' }] }))).ok
    ).toBe(true);
    expect(s.state.components[id].properties.hours).toMatchObject({ type: 'string' });
    expect(s.state.components[id].properties.hours).not.toHaveProperty('published');
  });

  it('keeps a table’s default through a rebuild that leaves it out, instead of the starter grid (#3452)', async () => {
    const { s, call } = await session();
    const notes = (extra: Record<string, unknown> = {}) => ({
      name: 'Notes',
      properties: [{ type: 'table', name: 'hours', label: 'Hours', default: { columns: ['Day', 'Open'], rows: [['Mon', '9–5']] } }],
      nodes: [{ kind: 'element', id: 'root' }],
      ...extra
    });
    const made = await call(notes());
    expect(made.ok).toBe(true);
    const id = made.content.definitionId;
    const before = s.state.components[id].properties.hours;
    expect(before.sampleDefault).toBeUndefined();
    expect((await call(notes({ definitionId: id, properties: [{ type: 'table', name: 'hours', label: 'Hours' }] }))).ok).toBe(true);
    // The authored grid, its IDs and its unmarked state all stay.
    expect(s.state.components[id].properties.hours.default).toEqual(before.default);
    expect(s.state.components[id].properties.hours.sampleDefault).toBeUndefined();
  });

  it('rebuilds a placed component whole, keeping its placement values, and places it again', async () => {
    const { s, call, home } = await session();
    const made = await call(pricing({ placeOnPage: { pageId: home } }));
    const { definitionId, placed } = made.content;
    const owner = { kind: 'page' as const, id: home };
    const r = await s.apply(
      { operations: [{ type: 'instance.setProp', owner, nodeId: placed.nodeId, prop: 'heading', value: 'Our prices' }] },
      { label: 'Edit' }
    );
    expect(r.ok).toBe(true);

    const next = pricing({ definitionId, name: 'Price list', placeOnPage: { pageId: home } });
    // The badge goes; the heading becomes a plain h2.
    next.nodes = next.nodes.filter((n) => n.id !== 'badge');
    next.nodes.find((n) => n.id === 'card')!.children = ['name', 'price', 'cta'];
    next.nodes[2] = { kind: 'text', id: 'title', tag: 'h2', text: { $prop: 'heading' } } as never;
    const rebuilt = await call(next);
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.content.definitionId).toBe(definitionId);
    const def = s.state.components[definitionId];
    expect(def.name).toBe('Price list');
    expect(def.tree!.nodes.badge).toBeUndefined();
    const page = s.state.pages[home];
    expect((page.nodes[placed.nodeId] as InstanceNode).props.heading).toBe('Our prices');
    expect(page.rootIds.filter((id) => (page.nodes[id] as InstanceNode).definitionId === definitionId)).toHaveLength(2);
  });

  it('returns the first result for a replayed call and changes nothing more', async () => {
    const { s, call, applies } = await session();
    const first = await call(pricing(), 'same');
    const count = Object.keys(s.state.components).length;
    const again = await call(pricing(), 'same');
    expect(again.content).toEqual(first.content);
    expect(applies()).toBe(1);
    expect(Object.keys(s.state.components)).toHaveLength(count);
    const other = await call(pricing({ name: 'Other' }), 'same');
    expect(other.ok).toBe(false);
  });
});

describe('component blueprints (#359)', () => {
  it('retrieve the table blueprint for a table, a comparison, a schedule, hours, specs or a price list, and keep plan cards for pricing alone (#3456)', () => {
    const state = createStarterState('blank', 'Test', false);
    const ids = (request: string) => retrieveBlueprints(state, request).map((b) => b.id);
    // Asked for outright, the table comes first even beside a card keyword ("features").
    expect(ids('a comparison table like the Features section')).toEqual(['table', 'card-grid']);
    expect(ids('Compare our plans')[0]).toBe('table');
    for (const request of [
      'A table of our fees',
      'Our weekly class schedule',
      'Opening hours',
      'Product specs',
      'A price list for the salon',
      'Price-list'
    ])
      expect(ids(request)[0], request).toBe('table');
    expect(ids('A component for opening hours')).toEqual(['table']);
    expect(ids('A pricing section with our plans')).toEqual(['card-grid']);
    // "list" alone is a card word, not half of "price list", nor is a "price" and a "list" apart or in two clauses.
    for (const request of [
      'A list of prices and plans',
      'A price and feature list',
      'A list of price options',
      'Price. List the plans as cards',
      'Three columns of cards'
    ])
      expect(ids(request), request).toEqual(['card-grid']);
    expect(retrieveBlueprints(state, 'A comparison table like the Features section', 1).map((b) => b.id)).toEqual(['table']);
  });

  it('offer the table blueprint only where the theme has a Table block that takes its table (#3456)', () => {
    const state = createStarterState('blank', 'Test', false);
    expect(retrieveBlueprints(state, 'A comparison table').map((b) => b.id)).toContain('table');
    const table = COMPONENT_BLUEPRINTS.find((b) => b.id === 'table')!;
    const block = table.args.nodes!.find((n) => n.kind === 'instance')!;
    // An installed copy without the bound property is the one the engine would place: the blueprint is left out.
    const themed = catalogueComponent(state.site.themeId, 'block.table')!;
    const { table: _t, ...rest } = themed.properties;
    const old = { ...state, components: { ...state.components, [themed.id]: { ...themed, properties: rest } } };
    expect(retrieveBlueprints(old, 'A comparison table').map((b) => b.id)).not.toContain('table');
    // So is one whose "table" is not a table: the binding would be refused.
    const text = {
      ...state,
      components: {
        ...state.components,
        [themed.id]: { ...themed, properties: { ...themed.properties, table: { type: 'string', label: 'Table', default: '' } } }
      }
    } as ProjectState;
    expect(retrieveBlueprints(text, 'A comparison table').map((b) => b.id)).not.toContain('table');
    expect(block).toMatchObject({
      kind: 'instance',
      componentId: 'block.table',
      props: [
        { name: 'table', value: { $prop: 'comparison' } },
        { name: 'rowHeaders', value: true }
      ]
    });
  });

  it('each builds a component that renders, from its arguments as they are', async () => {
    for (const blueprint of COMPONENT_BLUEPRINTS) {
      const { s, call, home } = await session('business');
      const out = await call({ ...blueprint.args, placeOnPage: { pageId: home } });
      expect(out.ok, `${blueprint.id}: ${JSON.stringify(out.content)}`).toBe(true);
      const def = s.state.components[out.content.definitionId];
      // Tokens, a part beyond the root, a variant that restyles, and phone/tablet/desktop rules.
      expect(JSON.stringify(def.tree)).toContain('"token"');
      expect(Object.keys(def.parts).length).toBeGreaterThan(1);
      expect(Object.values(def.variantAxes ?? {}).some((a) => Object.values(a.options).some((o) => o.styles))).toBe(true);
      expect(Object.values(def.tree!.nodes).some((n) => n.styles && Object.keys(n.styles).some((k) => k !== 'base'))).toBe(true);
      expect(errors(s.state)).toEqual([]);
      // Followed as it is, a blueprint leaves nothing to warn about, on its design or its placement: nothing the
      // reusability check would send the model back for, and no button hidden for want of a link. Rows marked as a
      // sample default are the one thing an author is meant to be told about: they are placeholders to replace.
      const mine = (d: { owner?: { kind: string; id: string }; nodeId?: string }) =>
        (d.owner?.kind === 'component' && d.owner.id === def.id) || d.nodeId === out.content.placed.nodeId;
      const warned = validateState(s.state).filter((d) => d.severity === 'warning' && mine(d));
      expect(
        warned.filter((d) => d.code !== 'SAMPLE_DEFAULT').map((d) => d.message),
        blueprint.id
      ).toEqual([]);
      expect(
        warned.filter((d) => d.code === 'SAMPLE_DEFAULT'),
        blueprint.id
      ).toHaveLength(blueprint.id === 'table' ? 1 : 0);
      compiles(s.state, out.content.definitionId);
    }
  });

  it('show the conventions they are there for: a list shown by a repeat, phone to desktop columns, parts and a dark tone', () => {
    const grid = COMPONENT_BLUEPRINTS.find((b) => b.id === 'card-grid')!.args;
    const node = (id: string) => grid.nodes!.find((n) => n.id === id)!;
    expect(node('cards')).toMatchObject({ kind: 'repeat', list: 'cards' });
    expect(node('title')).toMatchObject({ text: { $item: 'title' } });
    expect((node('grid') as { styles: unknown[] }).styles).toEqual(
      expect.arrayContaining([
        { property: 'columns', value: 1 },
        { property: 'columns', value: 2, scope: 'tablet' },
        { property: 'columns', value: 3, scope: 'desktop' }
      ])
    );
    expect(grid.parts!.map((p) => [p.id, p.nodeId])).toEqual([
      ['heading', 'heading'],
      ['card', 'card']
    ]);
    for (const b of COMPONENT_BLUEPRINTS) {
      const inverse = b.args.variantAxes![0].options.find((o) => o.id === 'inverse')!;
      expect(inverse.styles).toEqual(
        expect.arrayContaining([
          { nodeId: 'root', property: 'background', value: tok('color.inverse') },
          { nodeId: 'root', property: 'color', value: tok('color.on-inverse') }
        ])
      );
    }
  });

  it('are retrieved by the words of a request, one or two, or the first when none match', () => {
    const state = createStarterState('blank', 'Test', false);
    expect(retrieveBlueprints(state, 'Create a component with team member cards').map((b) => b.id)).toEqual(['card-grid']);
    expect(retrieveBlueprints(state, 'A newsletter signup banner component').map((b) => b.id)).toEqual(['callout']);
    expect(retrieveBlueprints(state, 'Cards in a grid, and a banner').map((b) => b.id)).toEqual(['card-grid', 'callout']);
    expect(retrieveBlueprints(state, 'A section with a quote').map((b) => b.id)).toEqual(['card-grid']);
    expect(blueprintSection(COMPONENT_BLUEPRINTS[0])).toEqual({
      for: COMPONENT_BLUEPRINTS[0].description,
      upsert_managed_component: COMPONENT_BLUEPRINTS[0].args
    });
  });
});

describe("a table shown by the theme's Table block (#3456)", () => {
  const blueprint = () => structuredClone(COMPONENT_BLUEPRINTS.find((b) => b.id === 'table')!.args) as Record<string, any>;
  const TABLE = 'foundation.block.table';

  it('fits the schema a full and a small model are held to, the block placed by componentId', () => {
    for (const focused of [false, true]) {
      const strict = toStrictSchema(managedComponentSchema(focused));
      expect(accepts(strict, JSON.parse(JSON.stringify({ ...blueprint(), placeOnPage: { pageId: '/' } }))), String(focused)).toBe(true);
      const marked = (mark: unknown) => {
        const args = blueprint();
        args.properties[2].sampleDefault = mark;
        return args;
      };
      expect(accepts(strict, marked(false)), String(focused)).toBe(true);
      expect(accepts(strict, marked('true')), String(focused)).toBe(false);
    }
  });

  it('installs and binds the block in a fresh project in one step, its rows shown as page content by row and column ID', async () => {
    const { s, host, call, home } = await session();
    expect(s.state.components[TABLE]).toBeUndefined();
    const before = s.historyInfo().entries.length;
    const out = await call({ ...blueprint(), placeOnPage: { pageId: home } });
    expect(out.ok, JSON.stringify(out.content)).toBe(true);
    expect(out.content.repairHint).toBeUndefined();
    expect(s.historyInfo().entries.length).toBe(before + 1);
    const def = s.state.components[out.content.definitionId];
    expect(def.properties.comparison).toMatchObject({ type: 'table', sampleDefault: true });
    expect(def.tree!.nodes.table).toMatchObject({ kind: 'instance', definitionId: TABLE, props: { table: { $prop: 'comparison' } } });
    expect(s.state.components[TABLE]).toBeDefined();
    expect(s.state.themeLock.components[TABLE]).toBeDefined();
    expect(errors(s.state)).toEqual([]);
    compiles(s.state, def.id);
    const nodeId = out.content.placed.nodeId as string;
    const [shown] = tableOccurrences(s.state).filter((o) => o.nodeId === nodeId);
    expect(shown).toMatchObject({ owner: { kind: 'page', id: home }, prop: 'comparison' });
    expect(shown.value.columns.map((c) => c.label)).toEqual(['Feature', 'Basic', 'Plus']);
    expect(shown.value.rows.map((r) => shown.value.columns.map((c) => r.cells[c.id]?.[0]?.text))).toEqual([
      ['Projects', '3', 'Unlimited'],
      ['Storage', '10 GB', '100 GB'],
      ['Support', 'Email', 'Priority email and phone']
    ]);
    expect(def.tree!.nodes.table).toMatchObject({ props: { rowHeaders: true } });
    expect(shown.rendersAt.map((r) => [r.at.instancePath, r.definitionId, r.prop])).toEqual([[[nodeId], TABLE, 'table']]);
    // One cell of the placement, edited by its row and column ID, and nothing else.
    const [row] = shown.value.rows;
    const col = shown.value.columns[2].id;
    const edited = await host.apply(
      [
        {
          type: 'instance.editTable',
          owner: { kind: 'page', id: home },
          nodeId,
          prop: 'comparison',
          action: 'setCell',
          rowId: row.id,
          columnId: col,
          value: '5'
        }
      ],
      s.revision,
      'Edit a cell',
      'edit'
    );
    expect(edited.ok, JSON.stringify(edited.error)).toBe(true);
    const [after] = tableOccurrences(s.state).filter((o) => o.nodeId === nodeId);
    const expected = structuredClone(shown.value);
    expected.rows[0].cells[col] = [{ text: '5' }];
    expect(after.value).toEqual(expected);
    expect(s.state.components[def.id].properties.comparison).toEqual(def.properties.comparison);
    // The build was one step: undone, the design, the block and its lock entry go together.
    await s.undo();
    expect(s.state.components[def.id]).toBeDefined();
    await s.undo();
    expect(s.state.components[def.id]).toBeUndefined();
    expect(s.state.components[TABLE]).toBeUndefined();
    expect(s.state.themeLock.components[TABLE]).toBeUndefined();
  });

  it('builds a table property nothing shows, with a hint to bind the block rather than a refusal, and drops the hint once it is bound', async () => {
    const { s, call } = await session();
    const args = blueprint();
    const unbound = {
      ...args,
      nodes: args.nodes
        .filter((n: { id: string }) => n.id !== 'table')
        .map((n: { id: string; children?: string[] }) => (n.id === 'inner' ? { ...n, children: ['heading', 'intro'] } : n))
    };
    const made = await call(unbound);
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    expect(made.content.repairHint).toMatch(/"comparison"/);
    expect(made.content.repairHint).toMatch(/componentId "block\.table"/);
    expect(s.state.components[made.content.definitionId].properties.comparison).toBeDefined();
    const bound = await call({ ...args, definitionId: made.content.definitionId });
    expect(bound.ok, JSON.stringify(bound.content)).toBe(true);
    expect(bound.content.repairHint).toBeUndefined();
    // With a second table beside it, only the one nothing shows is named.
    const second = { type: 'table', name: 'extras', label: 'Extras', default: { columns: ['Extra', 'Price'], rows: [['Setup', '$50']] } };
    const two = await call({ ...args, definitionId: made.content.definitionId, properties: [...args.properties, second] });
    expect(two.ok, JSON.stringify(two.content)).toBe(true);
    expect(two.content.repairHint).toMatch(/"extras"/);
    expect(two.content.repairHint).not.toMatch(/"comparison"/);
    expect(two.content.repairHint).toContain('{"name": "table", "value": {"$prop": name}}');
  });
});

describe('UI state in one call (#377)', () => {
  /** A Monthly/Annual tab list, each tab showing its own panel, and a Details button opening a drawer. */
  function planSwitch(extra: Record<string, unknown> = {}) {
    return {
      name: 'Plan switch',
      category: 'conversion',
      properties: [{ type: 'string', name: 'heading', label: 'Heading', default: 'Plans' }],
      state: [
        {
          type: 'enum',
          name: 'plan',
          label: 'Plan',
          options: [
            { value: 'monthly', label: 'Monthly' },
            { value: 'annual', label: 'Annual' }
          ]
        },
        { type: 'boolean', name: 'open', label: 'Details' }
      ],
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['heading', 'tabs', 'monthly', 'annual', 'more', 'drawer'] },
        { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'heading' } },
        { kind: 'element', id: 'tabs', children: ['monthlyTab', 'annualTab'] },
        {
          kind: 'link',
          id: 'monthlyTab',
          link: '',
          label: 'Monthly',
          appearance: 'secondary',
          stateAction: { op: 'set', state: 'plan', value: 'monthly' }
        },
        {
          kind: 'link',
          id: 'annualTab',
          link: '',
          label: 'Annual',
          appearance: 'secondary',
          stateAction: { op: 'set', state: 'plan', value: 'annual' }
        },
        { kind: 'element', id: 'monthly', children: ['monthlyPrice'], when: { ref: { $state: 'plan' }, eq: 'monthly' } },
        { kind: 'text', id: 'monthlyPrice', text: '$10 a month' },
        { kind: 'element', id: 'annual', children: ['annualPrice'], when: { ref: { $state: 'plan' }, eq: 'annual' } },
        { kind: 'text', id: 'annualPrice', text: '$100 a year' },
        { kind: 'link', id: 'more', link: '', label: 'Details', appearance: 'text', stateAction: { op: 'toggle', state: 'open' } },
        { kind: 'element', id: 'drawer', overlay: 'drawer-end', children: ['terms'], when: { $state: 'open' } },
        { kind: 'text', id: 'terms', text: 'Cancel any time.' }
      ],
      ...extra
    };
  }
  const nodeAt = (id: string) => planSwitch().nodes.findIndex((n) => n.id === id);

  it('fits the strict schema a constrained model is held to, a state row, an action and a state condition included', () => {
    const strict = toStrictSchema(managedComponentSchema());
    expect(accepts(strict, JSON.parse(JSON.stringify(planSwitch({ placeOnPage: { pageId: '/' } }))))).toBe(true);
    expect(
      accepts(strict, {
        ...planSwitch(),
        state: [{ type: 'enum', name: 'plan', label: 'Plan', options: [{ value: 'monthly', label: 'Monthly' }] }]
      })
    ).toBe(false);
    expect(accepts(strict, { ...planSwitch(), state: [{ type: 'toggle', name: 'open', label: 'Open' }] })).toBe(false);
  });

  it('builds working tabs and a drawer in one call without Developer mode, placed and undone in one step', async () => {
    const { s, call, home } = await session();
    const out = await call(planSwitch({ placeOnPage: { pageId: '/' } }));
    expect(out.ok, JSON.stringify(out.content)).toBe(true);
    const def = s.state.components[out.content.definitionId];
    expect(def.state).toEqual({
      plan: {
        type: 'enum',
        label: 'Plan',
        options: [
          { value: 'monthly', label: 'Monthly' },
          { value: 'annual', label: 'Annual' }
        ],
        initial: 'monthly'
      },
      open: { type: 'boolean', label: 'Details', initial: false }
    });
    expect(def.tree!.nodes.annualTab).toMatchObject({ kind: 'link', stateAction: { state: 'plan', op: 'set', value: 'annual' } });
    expect(def.tree!.nodes.annual.when).toEqual({ ref: { $state: 'plan' }, eq: 'annual' });
    expect(def.tree!.nodes.drawer).toMatchObject({ overlay: 'drawer-end', when: { $state: 'open' } });
    expect(def.tree!.nodes.more).toMatchObject({ kind: 'link', stateAction: { state: 'open', op: 'toggle' } });
    expect(errors(s.state)).toEqual([]);
    // The generated component holds the state and makes the tab list and the drawer, in the site and the editor.
    const svelte = generateManagedComponent(s.state, def, {});
    expect(svelte).toContain('let so_state_plan = $state("monthly");');
    expect(svelte).toContain('role="tablist"');
    expect(svelte).toContain('<dialog');
    compiles(s.state, def.id);
    expect(s.state.pages[home].nodes[out.content.placed.nodeId]).toMatchObject({ kind: 'instance', definitionId: def.id });
    await s.undo();
    expect(s.state.components[def.id]).toBeUndefined();
    expect(s.state.pages[home].nodes[out.content.placed.nodeId]).toBeUndefined();
  });

  it('names each UI state problem by its path, and applies nothing', async () => {
    const { s, call, applies } = await session();
    const nodes = planSwitch().nodes;
    const withNode = (id: string, patch: Record<string, unknown>) =>
      planSwitch({ nodes: nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
    const fields = async (args: unknown) => {
      const out = await call(args);
      expect(out.ok).toBe(false);
      return out.content.error.details.fields as Array<{ field: string; message: string }>;
    };
    expect(await fields(withNode('annual', { when: { ref: { $state: 'period' }, eq: 'annual' } }))).toEqual([
      {
        field: `nodes[${nodeAt('annual')}].when`,
        message: expect.stringMatching(/reads the UI state "period", which is not one of the state \(plan, open\)/)
      }
    ]);
    expect(await fields(withNode('annual', { when: { ref: { $state: 'plan' }, eq: 'yearly' } }))).toEqual([
      {
        field: `nodes[${nodeAt('annual')}].when.eq`,
        message: expect.stringMatching(/"yearly" is not one of the options of "plan" \(monthly, annual\)/)
      }
    ]);
    expect(await fields(withNode('drawer', { when: { ref: { $state: 'open' }, eq: 'yes' } }))).toEqual([
      { field: `nodes[${nodeAt('drawer')}].when.eq`, message: expect.stringMatching(/"open" is yes\/no: compare it with true or false/) }
    ]);
    expect(await fields(withNode('annualTab', { stateAction: { op: 'set', state: 'plan', value: 'yearly' } }))).toEqual([
      {
        field: `nodes[${nodeAt('annualTab')}].stateAction`,
        message: expect.stringMatching(/"annualTab" sets "plan" to "yearly", which is not one of its options/)
      }
    ]);
    expect(await fields(withNode('annualTab', { stateAction: { op: 'toggle', state: 'plan' } }))).toEqual([
      { field: `nodes[${nodeAt('annualTab')}].stateAction`, message: expect.stringMatching(/toggles the choice "plan"/) }
    ]);
    const states = planSwitch().state;
    expect(await fields(planSwitch({ state: [...states, { type: 'boolean', name: 'plan', label: 'Again' }] }))).toEqual([
      { field: 'state[2].name', message: '"plan" is listed twice' }
    ]);
    expect(await fields(planSwitch({ state: [{ type: 'boolean', name: 'heading', label: 'Heading' }, ...states] }))).toEqual([
      { field: 'state[0].name', message: expect.stringMatching(/"heading" is already a property/) }
    ]);
    expect(await fields(planSwitch({ state: [{ ...states[0], initial: 'yearly' }, states[1]] }))).toEqual([
      { field: 'state[0].initial', message: expect.stringMatching(/starts as "yearly", which is not one of its options/) }
    ]);
    expect(await fields(withNode('annual', { when: undefined, unless: { ref: { $state: 'plan' }, ne: 'yearly' } }))).toEqual([
      { field: `nodes[${nodeAt('annual')}].unless.ne`, message: expect.stringMatching(/"yearly" is not one of the options of "plan"/) }
    ]);
    // A drawer no yes/no state opens is the engine's to refuse, named by its node.
    expect(await fields(withNode('drawer', { when: undefined }))).toEqual([
      { field: `nodes[${nodeAt('drawer')}]`, message: expect.stringMatching(/no yes\/no UI state of the component opens/) }
    ]);
    expect(applies()).toBe(0);
    expect(Object.values(s.state.components).filter((d) => d.owner === 'project')).toEqual([]);
  });

  it('rebuilds with the state it is given: left out, it is refused while the design uses it; an empty list removes it', async () => {
    const { s, call } = await session();
    const made = await call(planSwitch());
    const definitionId = made.content.definitionId as string;
    const plain = planSwitch()
      .nodes.filter(
        (n) =>
          !['tabs', 'monthlyTab', 'annualTab', 'monthly', 'annual', 'more', 'drawer', 'monthlyPrice', 'annualPrice', 'terms'].includes(n.id)
      )
      .map((n) => (n.id === 'root' ? { ...n, children: ['heading'] } : n));
    // Rebuilt with no word about its state, its tabs would vanish unseen: refused, naming the field to send.
    const silent = await call({ name: 'Plan switch', definitionId, properties: planSwitch().properties, nodes: plain });
    expect(silent.ok).toBe(false);
    expect(silent.content.error.details.fields).toEqual([
      { field: 'state', message: expect.stringMatching(/\(plan, open\)\. Send state again with the rebuild; an empty list removes it/) }
    ]);
    // A rebuild that keeps the tabs and drops the drawer describes the state it keeps.
    const kept = await call(
      planSwitch({
        definitionId,
        state: [planSwitch().state[0]],
        nodes: planSwitch()
          .nodes.filter((n) => !['more', 'drawer', 'terms'].includes(n.id))
          .map((n) => (n.id === 'root' ? { ...n, children: ['heading', 'tabs', 'monthly', 'annual'] } : n))
      })
    );
    expect(kept.ok, JSON.stringify(kept.content)).toBe(true);
    expect(Object.keys(s.state.components[definitionId].state!)).toEqual(['plan']);
    // An empty list removes what is left.
    const cleared = await call({ name: 'Plan switch', definitionId, properties: planSwitch().properties, nodes: plain, state: [] });
    expect(cleared.ok, JSON.stringify(cleared.content)).toBe(true);
    expect(s.state.components[definitionId].state).toBeUndefined();
    expect(errors(s.state)).toEqual([]);
  });

  it('reads state a rebuild leaves out but keeps, and a ne comparison, as the engine does', async () => {
    const { s, call } = await session();
    const made = await call(planSwitch());
    const definitionId = made.content.definitionId as string;
    // Down to one button and its drawer, with the plan state given and kept unused; then a rebuild that leaves state out
    // keeps it and may read it again.
    const drawerOnly = planSwitch()
      .nodes.filter((n) => ['root', 'heading', 'more', 'drawer', 'terms'].includes(n.id))
      .map((n) => (n.id === 'root' ? { ...n, children: ['heading', 'more', 'drawer'] } : n));
    expect((await call(planSwitch({ definitionId, nodes: drawerOnly }))).ok).toBe(true);
    const back = planSwitch().nodes.map((n) =>
      n.id === 'annual' ? { ...n, when: undefined, unless: { ref: { $state: 'plan' }, ne: 'annual' } } : n
    );
    const unused = planSwitch({
      definitionId,
      nodes: drawerOnly
        .filter((n) => !['more', 'drawer', 'terms'].includes(n.id))
        .map((n) => (n.id === 'root' ? { ...n, children: ['heading'] } : n))
    });
    expect((await call(unused)).ok).toBe(true);
    const reread = await call({ name: 'Plan switch', definitionId, properties: planSwitch().properties, nodes: back });
    expect(reread.ok, JSON.stringify(reread.content)).toBe(true);
    expect(s.state.components[definitionId].tree!.nodes.annual.unless).toEqual({ ref: { $state: 'plan' }, ne: 'annual' });
    expect(Object.keys(s.state.components[definitionId].state!)).toEqual(['plan', 'open']);
  });
});

describe('upsert_managed_component: reusing components the site already has (#1146)', () => {
  /** A badge subcomponent: a label shown in a pill, with a tone axis. */
  const badge = (extra: Record<string, unknown> = {}): Record<string, any> => ({
    name: 'Badge',
    insertAs: 'element',
    properties: [{ type: 'string', name: 'label', label: 'Label', default: 'New' }],
    nodes: [
      { kind: 'element', id: 'pill', tag: 'div', children: ['label'], styles: [{ property: 'paddingInline', value: tok('space.sm') }] },
      { kind: 'text', id: 'label', tag: 'span', text: { $prop: 'label' } }
    ],
    variantAxes: [
      {
        name: 'tone',
        label: 'Tone',
        options: [
          { id: 'plain', label: 'Plain' },
          { id: 'loud', label: 'Loud', styles: [{ nodeId: 'pill', property: 'background', value: tok('color.brand') }] }
        ]
      }
    ],
    ...extra
  });
  /** A card that places the badge, showing its own badgeText property through it. */
  const card = (badgeId: string, extra: Record<string, unknown> = {}): Record<string, any> => ({
    name: 'Offer card',
    insertAs: 'element',
    properties: [
      { type: 'string', name: 'title', label: 'Title', default: 'Spring sale' },
      { type: 'string', name: 'badgeText', label: 'Badge text', default: 'Hot' }
    ],
    nodes: [
      { kind: 'element', id: 'root', tag: 'article', children: ['badge', 'title'] },
      {
        kind: 'instance',
        id: 'badge',
        definitionId: badgeId,
        props: [{ name: 'label', value: { $prop: 'badgeText' } }],
        variants: [{ axis: 'tone', option: 'loud' }],
        styles: [{ property: 'marginBlockEnd', value: tok('space.sm') }]
      },
      { kind: 'text', id: 'title', tag: 'h3', text: { $prop: 'title' } }
    ],
    ...extra
  });
  const texts = (st: ProjectState, pageId: string) =>
    renderedContent(st, st.pages[pageId])
      .filter((c) => c.kind === 'text')
      .map((c) => c.value);

  it('places an existing component in a new design, bound to its properties, and the result renders and validates', async () => {
    const { s, call, home } = await session();
    const b = await call(badge());
    expect(b.ok).toBe(true);
    const made = await call(card(b.content.definitionId, { placeOnPage: { pageId: home } }));
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    const def = s.state.components[made.content.definitionId];
    const inst = def.tree!.nodes.badge as InstanceNode;
    expect(inst).toMatchObject({
      kind: 'instance',
      definitionId: b.content.definitionId,
      props: { label: { $prop: 'badgeText' } },
      variants: { tone: 'loud' },
      overrides: { root: { base: { marginBlockEnd: { token: 'space.sm' } } } }
    });
    expect(errors(s.state)).toEqual([]);
    compiles(s.state, made.content.definitionId);
    expect(texts(s.state, home)).toEqual(expect.arrayContaining(['Hot', 'Spring sale']));
  });

  it('shows a later change to the reused component wherever the new design places it', async () => {
    const { s, call, home } = await session();
    const b = await call(badge());
    const badgeId = b.content.definitionId as string;
    await call(card(badgeId, { placeOnPage: { pageId: home } }));
    expect(texts(s.state, home)).not.toContain('Limited');
    // The badge gains a second line of text and a new style: the card shows both, through the same placement.
    const next = badge({ definitionId: badgeId });
    next.nodes = [
      { ...next.nodes[0], children: ['label', 'note'], styles: [{ property: 'paddingInline', value: tok('space.lg') }] },
      next.nodes[1],
      { kind: 'text', id: 'note', tag: 'span', text: 'Limited' }
    ];
    const rebuilt = await call(next);
    expect(rebuilt.ok, JSON.stringify(rebuilt.content)).toBe(true);
    expect(texts(s.state, home)).toEqual(expect.arrayContaining(['Hot', 'Limited']));
    const cardId = Object.values(s.state.components).find((d) => d.name === 'Offer card')!.id;
    // The card's own code names the badge's, so the badge's new design is what it renders.
    const badgeFile = defFile(s.state.components[badgeId]).split('/').pop()!;
    expect(generateManagedComponent(s.state, s.state.components[cardId], { instrument: false })).toContain(badgeFile);
    expect(s.state.components[badgeId].tree!.nodes.pill.styles?.base?.paddingInline).toEqual({ token: 'space.lg' });
    expect(errors(s.state)).toEqual([]);
  });

  it('refuses a component the site does not have, the component itself, and one that already places it, applying nothing', async () => {
    const { s, call, applies } = await session();
    const b = await call(badge());
    const badgeId = b.content.definitionId as string;
    const c = await call(card(badgeId));
    const cardId = c.content.definitionId as string;
    const before = applies();
    const missing = await call(card('proj.nothing-abcde', { name: 'Other card' }));
    expect(missing.ok).toBe(false);
    expect(fields(missing.content)).toEqual(['nodes[1].definitionId']);
    // The card rebuilt to place itself, and the badge rebuilt to place the card that places it.
    const self = await call(card(cardId, { definitionId: cardId }));
    expect(fields(self.content)).toEqual(['nodes[1].definitionId']);
    expect(JSON.stringify(self.content)).toMatch(/cannot contain itself/);
    const loop = badge({ definitionId: badgeId });
    loop.nodes = [
      { ...loop.nodes[0], children: ['label', 'inner'] },
      loop.nodes[1],
      { kind: 'instance', id: 'inner', definitionId: cardId }
    ];
    const cycle = await call(loop);
    expect(fields(cycle.content)).toEqual(['nodes[2].definitionId']);
    expect(JSON.stringify(cycle.content)).toMatch(/already places it/);
    // The shared header cannot be placed in a component.
    const header = Object.values(s.state.components).find((d) => d.category === 'shell')!;
    const shell = await call(card(header.id, { name: 'Shell card' }));
    expect(fields(shell.content)).toContain('nodes[1].definitionId');
    expect(applies()).toBe(before);
    expect(Object.keys(s.state.components[badgeId].tree!.nodes)).toEqual(['pill', 'label']);
  });

  it('locates JSON text sent for a nested list and lets a repair use the form defaults', async () => {
    const { s, call, applies } = await session('business');
    const form = { kind: 'instance', id: 'form', componentId: 'block.signup' };
    const name = 'Sign up panel';
    const first = await call({
      name,
      nodes: [
        { id: 'root', kind: 'element', tag: 'section', children: ['form'] },
        { ...form, props: [{ name: 'fields', value: '[{"type":"email","name":"email"}]' }] }
      ]
    });
    expect(first.ok).toBe(false);
    expect(applies()).toBe(0);
    expect(fields(first.content)).toEqual(['nodes[1].props[0].value']);
    expect(first.content.error.details.fields[0].message).toMatch(/fields.*list.*omit.*default/i);
    const corrected = await call({ name, repair: true, nodes: [form] });
    expect(corrected.ok, JSON.stringify(corrected.content)).toBe(true);
    expect(errors(s.state)).toEqual([]);
    expect(s.state.components[corrected.content.definitionId].tree!.nodes.form).toMatchObject({
      kind: 'instance',
      definitionId: 'foundation.block.signup'
    });
  });

  it('names a property, an option or a binding the placed component cannot take by its row', async () => {
    const { call, applies } = await session();
    const b = await call(badge());
    const before = applies();
    const bad = card(b.content.definitionId, {
      nodes: [
        { kind: 'element', id: 'root', tag: 'article', children: ['badge', 'title'] },
        {
          kind: 'instance',
          id: 'badge',
          definitionId: b.content.definitionId,
          props: [
            { name: 'colour', value: 'red' },
            { name: 'label', value: { $item: 'name' } }
          ],
          variants: [{ axis: 'tone', option: 'quiet' }]
        },
        { kind: 'text', id: 'title', tag: 'h3', text: { $prop: 'title' } }
      ]
    });
    const r = await call(bad);
    expect(r.ok).toBe(false);
    expect(fields(r.content)).toEqual(['nodes[1].props[0].name', 'nodes[1].props[1].value', 'nodes[1].variants[0]']);
    // A property bound to one of a type the badge's cannot show is named by the engine, by the node.
    const typed = card(b.content.definitionId, {
      properties: [
        { type: 'boolean', name: 'badgeText', label: 'Badge', default: true },
        { type: 'string', name: 'title', label: 'Title' }
      ]
    });
    const t = await call(typed);
    expect(t.ok).toBe(false);
    expect(fields(t.content)).toEqual(['nodes[1]']);
    // A literal the badge's property cannot take is named by the node, as the engine settles it.
    const literal = card(b.content.definitionId);
    literal.nodes[1] = { kind: 'instance', id: 'badge', definitionId: b.content.definitionId, props: [{ name: 'label', value: true }] };
    const l = await call(literal);
    expect(l.ok).toBe(false);
    expect(fields(l.content)).toEqual(['nodes[1]']);
    // An item field inside a repeat of the design's own list is one a placement inside it can show.
    const listed = card(b.content.definitionId, {
      properties: [
        {
          type: 'list',
          name: 'offers',
          label: 'Offers',
          fields: [{ type: 'string', name: 'tag', label: 'Tag' }],
          default: [{ values: [{ field: 'tag', value: 'Sale' }] }]
        }
      ],
      nodes: [
        { kind: 'element', id: 'root', tag: 'ul', children: ['offers'] },
        { kind: 'repeat', id: 'offers', list: 'offers', children: ['item'] },
        { kind: 'element', id: 'item', tag: 'li', children: ['badge'] },
        { kind: 'instance', id: 'badge', definitionId: b.content.definitionId, props: [{ name: 'label', value: { $item: 'tag' } }] }
      ]
    });
    const okList = await call(listed);
    expect(okList.ok, JSON.stringify(okList.content)).toBe(true);
    expect(applies()).toBe(before + 1);
  });

  it('keeps through a rebuild what a placed component holds that the call leaves out, and refuses one whose slot holds content', async () => {
    const { s, call } = await session();
    const b = await call(
      badge({
        slots: [{ name: 'extra', label: 'Extra', primitives: ['text'] }],
        nodes: [
          ...badge().nodes.map((n: Record<string, any>) => (n.id === 'pill' ? { ...n, children: ['label', 'extra'] } : n)),
          { kind: 'slot', id: 'extra', slot: 'extra' }
        ]
      })
    );
    const badgeId = b.content.definitionId as string;
    const c = await call(card(badgeId));
    const cardId = c.content.definitionId as string;
    const owner = { kind: 'component' as const, id: cardId };
    // A style on the badge's inner part, which the tool has no field for, set by hand.
    const r = await s.apply(
      {
        operations: [
          { type: 'component.setPart', definitionId: badgeId, partId: 'label', nodeId: 'label', label: 'Label' },
          {
            type: 'node.setStyle',
            owner,
            nodeId: 'badge',
            partId: 'label',
            scope: 'base',
            property: 'color',
            value: { token: 'color.brand' }
          }
        ]
      },
      { label: 'Style' }
    );
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    // A long label set by hand, which a read shows shortened.
    const long = 'Limited offer '.repeat(20).trim();
    const longCall = card(badgeId, { definitionId: cardId });
    longCall.nodes[1] = { kind: 'instance', id: 'badge', definitionId: badgeId, props: [{ name: 'label', value: long }] };
    expect((await call(longCall)).ok).toBe(true);
    const shortened = `${long.slice(0, 219)}…`;
    const back = card(badgeId, { definitionId: cardId });
    back.nodes[1] = { kind: 'instance', id: 'badge', definitionId: badgeId, props: [{ name: 'label', value: shortened }] };
    const restored = await call(back);
    expect(restored.ok, JSON.stringify(restored.content)).toBe(true);
    expect((s.state.components[cardId].tree!.nodes.badge as InstanceNode).props.label).toBe(long);
    // Sent again by id and definitionId alone: its values, its option and its styles stay.
    const again = card(badgeId, { definitionId: cardId, name: 'Offer tile' });
    again.nodes[1] = { kind: 'instance', id: 'badge', definitionId: badgeId };
    const rebuilt = await call(again);
    expect(rebuilt.ok, JSON.stringify(rebuilt.content)).toBe(true);
    const inst = s.state.components[cardId].tree!.nodes.badge as InstanceNode;
    expect(inst.props.label).toBe(long);
    expect(inst.variants).toEqual({ tone: 'loud' });
    expect(inst.overrides).toEqual({
      root: { base: { marginBlockEnd: { token: 'space.sm' } } },
      label: { base: { color: { token: 'color.brand' } } }
    });
    // Another component at the same node ID is a new placement: none of the badge's values or styles go with it.
    const other = await call(badge({ name: 'Ribbon' }));
    const swapped = card(badgeId, { definitionId: cardId });
    swapped.nodes[1] = { kind: 'instance', id: 'badge', definitionId: other.content.definitionId };
    const sw = await call(swapped);
    expect(sw.ok, JSON.stringify(sw.content)).toBe(true);
    const fresh = s.state.components[cardId].tree!.nodes.badge as InstanceNode;
    // It holds nothing of its own: it shows the new component's defaults, and follows them (#2831).
    expect(fresh.definitionId).toBe(other.content.definitionId);
    expect(fresh.props).toEqual({});
    expect(s.state.components[other.content.definitionId as string].properties.label.default).toBe('New');
    expect(fresh.overrides).toBeUndefined();
    expect(fresh.variants).toBeUndefined();
    const reset = await call(again);
    expect(reset.ok, JSON.stringify(reset.content)).toBe(true);
    // Content placed in its slot lives in the card's design, which a rebuild replaces whole: refused, never dropped.
    const filled = await s.apply(
      { operations: [{ type: 'node.insert', owner, parentId: 'badge', slot: 'extra', primitive: 'paragraph', text: 'Ends Friday' }] },
      { label: 'Fill' }
    );
    expect(filled.ok, JSON.stringify(filled.error)).toBe(true);
    const refused = await call(again);
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused.content)).toMatch(/holds content in the \\"extra\\" slot/);
    expect((s.state.components[cardId].tree!.nodes.badge as InstanceNode).slots?.extra).toHaveLength(1);
  });

  it('fits the strict schema a constrained model is held to', () => {
    const strict = toStrictSchema(managedComponentSchema());
    expect(accepts(strict, JSON.parse(JSON.stringify(card('proj.badge-abcde'))))).toBe(true);
    expect(accepts(strict, { name: 'X', nodes: [{ kind: 'instance', id: 'b', definitionId: 'proj.badge-abcde', children: ['x'] }] })).toBe(
      false
    );
  });
});

describe('upsert_managed_component: placing and styling a theme block the project has not installed (#3446)', () => {
  const BLOCK = 'foundation.block.stat';
  /** A results band around Foundation's stat block, named by its componentId: the block spaced, its value and label styled. */
  const band = (stat: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Record<string, any> => ({
    name: 'Results band',
    insertAs: 'section',
    properties: [{ type: 'string', name: 'heading', label: 'Heading', default: 'Results' }],
    nodes: [
      { kind: 'element', id: 'root', tag: 'section', children: ['title', 'stat'] },
      { kind: 'text', id: 'title', tag: 'h2', text: { $prop: 'heading' } },
      {
        kind: 'instance',
        id: 'stat',
        componentId: 'block.stat',
        props: [{ name: 'value', value: '12' }],
        styles: [
          { property: 'marginBlockStart', value: tok('space.md') },
          { part: 'value', property: 'color', value: tok('color.brand') },
          { part: 'label', property: 'color', value: tok('color.brand'), scope: 'desktop' }
        ],
        ...stat
      }
    ],
    ...extra
  });
  const owned = (st: ProjectState, defId: string, part: string) => nestedOverrideClass(st.components[defId], 'stat', part);

  it('installs the block in the same change, styles its parts, saves, renders, and undoes the design and the install in one step', async () => {
    const { s, call, home } = await session();
    expect(s.state.components[BLOCK]).toBeUndefined();
    expect(s.state.themeLock.components[BLOCK]).toBeUndefined();
    const entries = s.historyInfo().entries.length;
    const pageBefore = structuredClone(s.state.pages[home]);
    const out = await call(band({}, { placeOnPage: { pageId: home } }));
    expect(out.ok, JSON.stringify(out.content)).toBe(true);
    const { definitionId, placed } = out.content;
    // The block came in with the design, from the site's theme, recorded in the theme lock.
    expect(s.state.components[BLOCK]).toMatchObject({ componentId: 'block.stat', owner: 'theme' });
    expect(s.state.themeLock.components[BLOCK]).toMatchObject({ componentId: 'block.stat' });
    const inst = s.state.components[definitionId].tree!.nodes.stat as InstanceNode;
    expect(inst).toMatchObject({ kind: 'instance', definitionId: BLOCK, props: { value: '12' } });
    // A row with no part styles the placement as a whole; the others style the parts they name.
    expect(inst.overrides).toEqual({
      root: { base: { marginBlockStart: tok('space.md') } },
      value: { base: { color: tok('color.brand') } },
      label: { desktop: { color: tok('color.brand') } }
    });
    expect(s.state.pages[home].nodes[placed.nodeId]).toMatchObject({ kind: 'instance', definitionId });
    expect(errors(s.state)).toEqual([]);
    compiles(s.state, definitionId);
    // The part styles reach the block's elements: a rule for each class the design hands its value and label parts.
    const css = generateComponentsCss(s.state);
    const code = generateManagedComponent(s.state, s.state.components[definitionId], { instrument: false });
    for (const part of ['value', 'label']) {
      expect(css).toContain(owned(s.state, definitionId, part));
      expect(code).toContain(owned(s.state, definitionId, part));
    }
    // The label's rule is the desktop's alone: the base styles never name its class.
    const base = css.slice(0, css.indexOf('@media'));
    expect(base).not.toContain(owned(s.state, definitionId, 'label'));

    expect(s.historyInfo().entries.length).toBe(entries + 1);
    const built = structuredClone(s.state);
    await s.undo();
    expect(s.state.components[definitionId]).toBeUndefined();
    expect(s.state.components[BLOCK]).toBeUndefined();
    expect(s.state.themeLock.components[BLOCK]).toBeUndefined();
    expect(s.state.pages[home]).toEqual(pageBefore);
    await s.redo();
    expect(s.state.components[BLOCK]).toEqual(built.components[BLOCK]);
    expect(s.state.themeLock.components[BLOCK]).toEqual(built.themeLock.components[BLOCK]);
    expect(s.state.components[definitionId]).toEqual(built.components[definitionId]);
    expect(s.state.pages[home]).toEqual(built.pages[home]);
  });

  it('names a part, a component or a style the block cannot take by its row, installing nothing', async () => {
    const { s, call, applies } = await session();
    const before = applies();
    const part = await call(
      band({
        styles: [
          { property: 'color', value: tok('color.brand') },
          { part: 'heading', property: 'color', value: tok('color.brand') }
        ]
      })
    );
    expect(part.ok).toBe(false);
    expect(fields(part.content)).toEqual(['nodes[2].styles[1].part']);
    expect(JSON.stringify(part.content)).toMatch(/has no part \\"heading\\"/);
    const bound = await call(band({ styles: [{ part: 'value', property: 'color', value: { $prop: 'heading' } }] }));
    expect(fields(bound.content)).toEqual(['nodes[2].styles[0].value']);
    const unknown = await call(band({ componentId: 'block.nothing' }));
    expect(fields(unknown.content)).toEqual(['nodes[2].componentId']);
    for (const ref of [{ definitionId: BLOCK }, { componentId: undefined }]) {
      const r = await call(band(ref));
      expect(fields(r.content)).toEqual(['nodes[2]']);
      expect(JSON.stringify(r.content)).toMatch(/by its definitionId .* or by its componentId/);
    }
    // Two rules for the same size of one part, named by the second's own row.
    const twice = await call(
      band({
        styles: [
          { part: 'value', property: 'color', value: tok('color.brand') },
          { part: 'label', property: 'color', value: tok('color.text') },
          { part: 'value', property: 'color', value: tok('color.text') }
        ]
      })
    );
    expect(fields(twice.content)).toEqual(['nodes[2].styles[2]']);
    // A token the site does not have is the engine's to find, once the block is installed on the trial copy.
    const token = await call(band({ styles: [{ part: 'value', property: 'color', value: tok('color.nothing') }] }));
    expect(token.ok).toBe(false);
    expect(fields(token.content)).toEqual(['nodes[2]']);
    expect(JSON.stringify(token.content)).toMatch(/color\.nothing/);
    expect(applies()).toBe(before);
    expect(s.state.components[BLOCK]).toBeUndefined();
    expect(s.state.themeLock.components[BLOCK]).toBeUndefined();
    // Repaired by the node alone, it applies.
    const fixed = await call({ name: 'Results band', repair: true, nodes: [band().nodes[2]] });
    expect(fixed.ok, JSON.stringify(fixed.content)).toBe(true);
    expect(s.state.components[BLOCK]).toBeDefined();
  });

  it('keeps the styles a rebuild leaves out, by componentId or definitionId, and fits the strict schema', async () => {
    const { s, call } = await session();
    const made = await call(band());
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    const definitionId = made.content.definitionId as string;
    // Sent again by its definitionId now that the site has it, with one rule changed and the others left out.
    // An explicit root part is the placement as a whole, as a row with no part is.
    const again = await call(
      band(
        {
          componentId: undefined,
          definitionId: BLOCK,
          props: undefined,
          styles: [
            { part: 'value', property: 'color', value: tok('color.text') },
            { part: 'root', property: 'paddingBlock', value: tok('space.sm') }
          ]
        },
        { definitionId }
      )
    );
    expect(again.ok, JSON.stringify(again.content)).toBe(true);
    const inst = s.state.components[definitionId].tree!.nodes.stat as InstanceNode;
    expect(inst.props.value).toBe('12');
    expect(inst.overrides).toEqual({
      root: { base: { marginBlockStart: tok('space.md'), paddingBlock: tok('space.sm') } },
      value: { base: { color: tok('color.text') } },
      label: { desktop: { color: tok('color.brand') } }
    });
    const rootBound = await call(band({ styles: [{ part: 'root', property: 'color', value: { $prop: 'heading' } }] }, { definitionId }));
    expect(fields(rootBound.content)).toEqual(['nodes[2].styles[0].value']);
    // By its componentId again: the same placement, so it keeps what it holds.
    const byTheme = await call(band({ props: undefined, styles: undefined }, { definitionId }));
    expect(byTheme.ok, JSON.stringify(byTheme.content)).toBe(true);
    expect((s.state.components[definitionId].tree!.nodes.stat as InstanceNode).overrides).toEqual(inst.overrides);
    expect(errors(s.state)).toEqual([]);
    const strict = toStrictSchema(managedComponentSchema());
    expect(accepts(strict, JSON.parse(JSON.stringify(band())))).toBe(true);
    expect(accepts(strict, JSON.parse(JSON.stringify(band({ componentId: undefined, definitionId: BLOCK }))))).toBe(true);
  });

  it("keeps part styles out of a focused model's schema, which places a theme block by componentId styled as a whole (#3456)", () => {
    const focused = toStrictSchema(managedComponentSchema(true));
    const whole = (ref: Record<string, unknown>) => band({ ...ref, styles: [{ property: 'marginBlockStart', value: tok('space.md') }] });
    expect(accepts(focused, JSON.parse(JSON.stringify(whole({ componentId: undefined, definitionId: BLOCK }))))).toBe(true);
    expect(accepts(focused, JSON.parse(JSON.stringify(whole({}))))).toBe(true);
    expect(accepts(focused, JSON.parse(JSON.stringify(band())))).toBe(false);
    const partStyled = band({
      componentId: undefined,
      definitionId: BLOCK,
      styles: [{ part: 'value', property: 'color', value: tok('color.text') }]
    });
    expect(accepts(focused, JSON.parse(JSON.stringify(partStyled)))).toBe(false);
    expect(MANAGED_COMPONENT_FOCUSED_DESCRIPTION).not.toContain('a style row may name one of its parts');
    expect(MANAGED_COMPONENT_FOCUSED_DESCRIPTION).toContain('componentId "block.table"');
  });
});
