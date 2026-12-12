/**
 * The definition tools (#360): a small model editing a component everywhere, or a node selected in it, gets tools built
 * from that design instead of the general operations, and every call still goes through the run's authority.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, ImageNode, InstanceNode, ProjectState } from '@shared/types';
import { IMAGE_APPEAR_PRESETS } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { executeTool, FOCUSED_WINDOW_TOKENS, toolsForRun, type ToolHost } from '@agent/tools';
import { definitionTarget, definitionTools, type DefinitionTarget } from '@agent/definition';
import { authorityFor, checkAuthority, type Authority } from '@agent/scope';
import { offeredOperationTypes } from '@agent/tool-disclosure';
import { findForbiddenShapes, OPEN_VALUE_KEY, toStrictSchema } from '@agent/strict-schema';
import { Ajv } from 'ajv';
import { hasOpenSchema } from '@agent/propschema';
import type { ToolDefinition } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { placeSplitHero } from './fixtures/definition-tools-designs';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const local = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_000 };
const names = (t: ToolDefinition[]) => t.map((x) => x.name);
const tool = (t: ToolDefinition[], name: string) => t.find((x) => x.name === name)!;
type Schema = { enum?: string[]; anyOf?: Schema[]; properties?: Record<string, Schema>; items?: Schema; type?: string | string[] };
const prop = (t: ToolDefinition, ...path: string[]): Schema => path.reduce<Schema>((s, k) => s.properties![k], t.parameters as Schema);
const MICRO = [
  'edit_definition_node',
  'bind_definition_field',
  'manage_component_prop',
  'set_component_placement',
  'style_definition_element',
  'add_definition_variant',
  'insert_definition_node',
  'remove_definition_node'
];

/** A project with the Split hero (a theme's design) copied for editing everywhere, as the editor makes one. */
async function hero(prepare?: (s: ProjectState) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'so-def-'));
  dirs.push(dir);
  const initial = createStarterState('business', 'Test', false);
  placeSplitHero(initial);
  prepare?.(initial);
  const session = await ProjectSession.create(dir, initial);
  const home = session.state.pages[session.state.site.homePageId];
  const r = await session.apply(
    { operations: [{ type: 'component.fork', definitionId: (home.nodes[home.rootIds[0]] as InstanceNode).definitionId }] },
    { label: 'Edit everywhere', source: 'user' }
  );
  const id = (r.results![0] as { definitionId: string }).definitionId;
  return { session, id, owner: { kind: 'component' as const, id } };
}

/** What the orchestrator sends: the editor's selection and component, turned into the run's authority. */
function authorityOf(state: ProjectState, id: string, selection: ElementRef | null): Authority {
  return authorityFor(selection, selection ? 'Selected' : null, { id, name: 'Split hero' }, state);
}

/** A host like the orchestrator's: the run's authority decides, then the session applies. */
function hostFor(session: ProjectSession, authority: Authority): ToolHost {
  const target = definitionTarget(authority);
  return {
    state: () => session.state,
    revision: () => session.revision,
    diagnostics: () => [],
    compileAll: async () => [],
    inspectLayout: async () => null,
    ask: async () => '',
    definitionTarget: () => target,
    apply: async (operations: EditOperation[], expectedRevision: number, label: string) => {
      const denied = checkAuthority(session.state, operations, authority);
      if (denied) return { ok: false, revision: session.revision, error: { code: 'SCOPE_MISMATCH', message: denied, recoverable: true } };
      return session.apply({ operations, expectedRevision }, { label, source: 'ai' });
    }
  };
}

const run = (host: ToolHost, name: string, args: unknown) => executeTool(name, JSON.stringify(args), host, `c_${Math.random()}`);
const errorOf = (o: { content: unknown }) =>
  (o.content as { error: { code: string; message: string; recoverable: boolean; details?: unknown } }).error;

describe('choosing the definition tools', () => {
  it('keeps the full component contract on a whole design, with only local additions on an inner selection', async () => {
    const { session, id, owner } = await hero();
    const state = session.state;
    const menu = (nodeId?: string) => {
      const target = { definitionId: id, nodeId };
      const run = toolsForRun({
        state,
        definition: true,
        definitionTarget: target,
        definitionOps: true,
        selection: nodeId ? { owner, nodeId } : null,
        codeEnabled: true,
        capabilities: { toolCalling: 'native', toolSelection: 'progressive', contextWindowTokens: 400_000 },
        openGroup: () => true
      });
      return offeredOperationTypes(run.tools.find((t) => t.name === 'apply_operations'));
    };
    const whole = menu();
    const part = menu('content');
    for (const op of ['component.setPropDefault', 'component.removeSlot', 'component.orderProperties', 'component.setState']) {
      expect(whole).toContain(op);
      expect(part).not.toContain(op);
    }
    for (const ops of [whole, part]) {
      expect(ops).toContain('component.setPart');
      expect(ops).toContain('component.setPropSchema');
      expect(ops.join(' ')).not.toMatch(/component\.(?:fork|convertToCode|makeUnique|createCode)|page\.create/);
    }
  });

  it('checks only the design being edited and omits page SEO and unrelated source patches', async () => {
    const { session, id } = await hero();
    const state = session.state;
    const target = definitionTarget(authorityOf(state, id, null));
    for (const toolSelection of ['progressive', 'compact'] as const) {
      const tools = (checks: boolean) =>
        toolsForRun({
          state,
          selection: null,
          definition: true,
          definitionTarget: target,
          definitionOps: true,
          codeEnabled: true,
          capabilities: { toolCalling: 'native', toolSelection, contextWindowTokens: 400_000 },
          openGroup: (g) => checks || g === 'seo' || g === 'component_source'
        }).tools;
      expect(names(tools(false))).not.toContain('inspect_component');
      const opened = tools(true);
      expect(names(opened).join(' ')).not.toMatch(/read_source|apply_source_patch|update_page_seo/);
      const check = opened.find((t) => t.name === 'inspect_component');
      expect(check).toBeDefined();
      expect(prop(check!, 'definitionId').enum).toEqual([id]);
      expect(Object.keys(prop(check!).properties!).sort()).toEqual(['definitionId', 'offset', 'scheme']);
    }
    const host = { ...hostFor(session, authorityOf(state, id, null)), inspectionDefinition: () => id };
    const outside = await run(host, 'inspect_component', { componentId: 'features.grid' });
    expect(errorOf(outside).code).toBe('SCOPE_MISMATCH');
  });

  it('starts native students with component content and brings in just the requested design tools', async () => {
    const { session, id } = await hero();
    const state = session.state;
    const tools = (...open: string[]) =>
      names(
        toolsForRun({
          state,
          selection: null,
          definition: true,
          definitionTarget: definitionTarget(authorityOf(state, id, null)),
          definitionOps: true,
          codeEnabled: true,
          capabilities: { toolCalling: 'native', toolSelection: 'compact', contextWindowTokens: 262144 },
          openGroup: (g) => open.includes(g)
        }).tools
      );
    const first = tools();
    expect(first.sort()).toEqual(['edit_definition_node', 'read_component', 'request_clarification']);
    const added = (group: string) =>
      tools(group)
        .filter((t) => !first.includes(t))
        .sort();
    expect(added('assets')).toEqual(['search_assets']);
    expect(added('checks')).toEqual(['inspect_component']);
    expect(added('advanced_styles')).toEqual(['style_definition_element']);
    expect(added('structure')).toEqual(['insert_definition_node', 'remove_definition_node']);
    expect(added('components')).toEqual([
      'add_definition_variant',
      'bind_definition_field',
      'manage_component_prop',
      'manage_component_state',
      'set_component_placement'
    ]);
    expect(tools('assets', 'checks', 'advanced_styles', 'structure', 'components')).toEqual(expect.arrayContaining(MICRO));
  });

  it('keeps a small model focused on a component edited everywhere, or a node selected in it', async () => {
    const { session, id, owner } = await hero();
    const state = session.state;
    const base = { state, codeEnabled: false, definitionOps: true, definition: true };
    const whole = definitionTarget(authorityOf(state, id, null));
    const inner = definitionTarget(authorityOf(state, id, { owner, instancePath: [], nodeId: 'content' }));
    for (const capabilities of [
      local,
      { toolCalling: 'native' as const, contextWindowTokens: 63_999 },
      { toolCalling: 'constrained-json' as const, contextWindowTokens: 500_000 }
    ]) {
      for (const target of [whole, inner]) {
        const r = toolsForRun({
          ...base,
          selection: target === inner ? { owner, nodeId: 'content' } : null,
          capabilities,
          definitionTarget: target
        });
        expect(r).toMatchObject({ mode: 'definition', focused: true });
        expect(names(r.tools)).toEqual(
          expect.arrayContaining([...MICRO.filter((n) => n !== 'set_component_placement'), 'read_component', 'request_clarification'])
        );
        // Where Insert puts it is the whole design's (#1980).
        expect(names(r.tools).includes('set_component_placement')).toBe(target === whole);
        // Declaring UI state is the whole design's; a node with no button to wire gets no state tool (#377).
        expect(names(r.tools).includes('manage_component_state')).toBe(target === whole);
        expect(names(r.tools)).not.toContain('apply_operations');
        for (const t of r.tools) {
          expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
          expect(JSON.stringify(toStrictSchema(t.parameters)), t.name).not.toContain(OPEN_VALUE_KEY);
        }
        // The definition tools are closed as written, with no open object anywhere.
        for (const t of r.tools.filter((x) => MICRO.includes(x.name))) {
          expect(findForbiddenShapes(t.parameters), t.name).toEqual([]);
          expect(hasOpenSchema(t.parameters), t.name).toBe(false);
        }
      }
    }
    // The preview stays offered, for Component Studio's bar in words no keyword list covers (#1980); Undo still waits to be asked for.
    const editor = { preview: true, history: true, asked: { preview: false, history: false } };
    const withEditor = names(toolsForRun({ ...base, selection: null, capabilities: local, definitionTarget: whole, editor }).tools);
    expect(withEditor).toContain('set_preview');
    expect(withEditor).not.toContain('step_history');
    // So does a question about it, which reads and asks with no definition tools.
    expect(
      names(toolsForRun({ ...base, selection: null, capabilities: local, definitionTarget: whole, ask: true, editor }).tools)
    ).toContain('set_preview');
    // A small model's page question still waits for the words.
    expect(names(toolsForRun({ ...base, definition: false, selection: null, capabilities: local, ask: true, editor }).tools)).not.toContain(
      'set_preview'
    );
    // The read is of this design alone.
    expect(
      prop(
        tool(toolsForRun({ ...base, selection: null, capabilities: local, definitionTarget: whole }).tools, 'read_component'),
        'definitionId'
      ).enum
    ).toEqual([id]);
    // A model whose window cannot hold the general tools beside the request is narrowed to them too.
    expect(
      toolsForRun({
        ...base,
        selection: null,
        capabilities: { toolCalling: 'native', contextWindowTokens: 400_000 },
        focused: true,
        definitionTarget: whole
      })
    ).toMatchObject({ mode: 'definition', focused: true });
    // A model with room to spare keeps the general tools, and so does a small one the author let change more.
    expect(
      toolsForRun({
        ...base,
        selection: null,
        capabilities: { toolCalling: 'native', contextWindowTokens: FOCUSED_WINDOW_TOKENS },
        definitionTarget: whole
      })
    ).toMatchObject({ mode: 'general', focused: false });
    const widened = toolsForRun({ ...base, selection: null, capabilities: local, definitionTarget: null });
    expect(widened).toMatchObject({ mode: 'general', focused: false });
    expect(names(widened.tools)).toContain('apply_operations');
    // The grammar a constrained model is held to is a small fraction of the general one it replaces.
    const wire = (t: ToolDefinition[]) => t.reduce((n, x) => n + JSON.stringify(toStrictSchema(x.parameters)).length, 0);
    const focused = toolsForRun({ ...base, selection: null, capabilities: local, definitionTarget: whole });
    expect(wire(focused.tools) * 3).toBeLessThan(wire(widened.tools));
  });

  it('adds a site style property and makes a style follow it, which the style tool offers once it exists (#1801)', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    const followed = (state: ProjectState) =>
      (
        prop(tool(definitionTools(state, { definitionId: id })!, 'style_definition_element'), 'styles').items!.properties!.value.anyOf ?? []
      ).find((v) => v.properties?.$prop)?.properties!.$prop.enum;
    const before = followed(session.state) ?? [];
    expect(
      errorOf(await run(host, 'manage_component_prop', { change: { action: 'add', prop: 'accent', label: 'Accent', type: 'token' } }))
        .message
    ).toMatch(/needs the tokenGroup/);
    expect(
      (
        await run(host, 'manage_component_prop', {
          change: { action: 'add', prop: 'accent', label: 'Accent', type: 'token', tokenGroup: 'color', default: 'color.accent' }
        })
      ).ok
    ).toBe(true);
    expect(session.state.components[id].properties.accent).toMatchObject({
      type: 'token',
      tokenGroup: 'color',
      default: { token: 'color.accent' }
    });
    expect(followed(session.state)).toEqual([...before, 'accent']);
    expect(
      (
        await run(host, 'style_definition_element', {
          nodeId: 'heading',
          scope: 'base',
          styles: [{ property: 'color', value: { $prop: 'accent' } }]
        })
      ).ok
    ).toBe(true);
    expect(session.state.components[id].tree!.nodes.heading.styles?.base?.color).toEqual({ $prop: 'accent' });
  });

  it("builds each schema from the design's own nodes, properties, parts and variant axes", async () => {
    const { session, id, owner } = await hero();
    const state = session.state;
    const def = state.components[id];
    const whole = definitionTools(state, { definitionId: id })!;
    expect(prop(tool(whole, 'bind_definition_field'), 'binding').anyOf![0].properties!.$prop.enum).toEqual(Object.keys(def.properties));
    expect(prop(tool(whole, 'style_definition_element'), 'partId').enum).toEqual(Object.keys(def.parts));
    const variants = prop(tool(whole, 'style_definition_element'), 'variant').anyOf!;
    expect(variants.map((v) => [v.properties!.axis.enum, v.properties!.option.enum])).toEqual([
      [['tone'], ['default', 'muted', 'inverse']],
      [['layout'], ['default', 'media-start']]
    ]);
    // The whole component may change, remove or reorder its properties, and set where Insert puts it; a new axis may be added.
    expect(prop(tool(whole, 'manage_component_prop'), 'change').anyOf!.map((b) => b.properties!.action.enum![0])).toEqual([
      'add',
      'set_default',
      'remove',
      'order'
    ]);
    expect(prop(tool(whole, 'manage_component_prop'), 'change').anyOf![3].properties!.order.items!.enum).toEqual(
      Object.keys(def.properties)
    );
    expect(names(whole)).toContain('set_component_placement');
    expect(prop(tool(whole, 'add_definition_variant'), 'axis').enum).toBeUndefined();
    // A node selected in the design offers only it and what is inside it, and only additions to the contract.
    const inner = definitionTools(state, { definitionId: id, nodeId: 'content' })!;
    expect(prop(tool(inner, 'bind_definition_field'), 'nodeId').enum).toEqual([
      'content',
      'eyebrow',
      'heading',
      'lead',
      'actions',
      'primary',
      'secondary'
    ]);
    expect(prop(tool(inner, 'edit_definition_node'), 'nodeId').enum).not.toContain('media');
    expect(prop(tool(inner, 'style_definition_element'), 'partId').enum).toEqual(['eyebrow', 'heading', 'lead', 'actions']);
    expect(prop(tool(inner, 'manage_component_prop'), 'change').properties!.action.enum).toEqual(['add']);
    expect(names(inner)).not.toContain('set_component_placement');
    expect(prop(tool(inner, 'add_definition_variant'), 'axis').enum).toEqual(['tone', 'layout']);
    // Only nodes that are not parts yet can be exposed, and the content fields are those of the nodes here (a container
    // can be made an interaction group, and its entrance sequenced).
    expect(Object.keys(prop(tool(inner, 'edit_definition_node'), 'content').properties!)).toEqual([
      'interactionGroup',
      'appear',
      'appearFrom',
      'appearDelay',
      'text',
      'tag',
      'link',
      'label',
      'appearance'
    ]);
    expect(Object.keys(prop(tool(inner, 'edit_definition_node'), 'exposeAsPart').properties!)).toEqual(['partId', 'label']);
    // A selected node that is already a part offers its content but nothing to expose (its level is a property's,
    // so not its tag), and cannot remove the root.
    const leaf = definitionTools(state, { definitionId: id, nodeId: 'heading' })!;
    expect(Object.keys(prop(tool(leaf, 'edit_definition_node'), 'content').properties!)).toEqual(['text', 'link', 'appear', 'appearDelay']);
    expect(tool(leaf, 'edit_definition_node').parameters).not.toHaveProperty('properties.exposeAsPart');
    expect(names(leaf)).not.toContain('insert_definition_node');
    expect(prop(tool(whole, 'remove_definition_node'), 'nodeId').enum).not.toContain(def.tree!.rootIds[0]);
    expect(prop(tool(whole, 'insert_definition_node'), 'parentId').enum).toEqual(expect.arrayContaining(['root', 'content', 'actions']));
    expect(prop(tool(whole, 'insert_definition_node'), 'parentId').enum).not.toContain('heading');
    // A design that changed is offered as it is now: a property added in one step can be bound in the next.
    const host = hostFor(session, authorityOf(state, id, null));
    expect(
      (
        await run(host, 'manage_component_prop', {
          change: { action: 'add', prop: 'badge', label: 'Badge', type: 'string', default: 'New' }
        })
      ).ok
    ).toBe(true);
    expect(
      prop(tool(definitionTools(session.state, { definitionId: id })!, 'bind_definition_field'), 'binding').anyOf![0].properties!.$prop.enum
    ).toContain('badge');
    expect(definitionTools(session.state, { definitionId: id, nodeId: 'gone' })).toBeNull();
    expect(definitionTools(session.state, { definitionId: 'proj.gone' })).toBeNull();
    // A run whose selected node is gone (it removed it, say) may change nothing more: it keeps the small reads.
    const gone = toolsForRun({
      state: session.state,
      selection: null,
      capabilities: local,
      codeEnabled: false,
      definitionOps: true,
      definition: true,
      definitionTarget: { definitionId: id, nodeId: 'gone' }
    });
    expect(gone).toMatchObject({ mode: 'definition', focused: true });
    expect(names(gone.tools)).toEqual(['read_component', 'search_assets', 'request_clarification']);
    void owner;
  });

  it('sets and clears the settle-in and reveal entrances of an image in the design (#3493, #3501)', async () => {
    const { session, id } = await hero();
    const image = Object.values(session.state.components[id].tree!.nodes).find((n) => n.kind === 'image')!;
    expect(
      prop(tool(definitionTools(session.state, { definitionId: id, nodeId: image.id })!, 'edit_definition_node'), 'content', 'appear').enum
    ).toEqual(['', ...IMAGE_APPEAR_PRESETS]);
    const host = hostFor(session, authorityOf(session.state, id, null));
    const nodeNow = () => session.state.components[id].tree!.nodes[image.id] as ImageNode;
    expect((await run(host, 'edit_definition_node', { nodeId: image.id, content: { appear: 'settle' } })).ok).toBe(true);
    expect(nodeNow().appear).toBe('settle');
    expect((await run(host, 'edit_definition_node', { nodeId: image.id, content: { appear: 'reveal-left-settle' } })).ok).toBe(true);
    expect(nodeNow().appear).toBe('reveal-left-settle');
    expect(errorOf(await run(host, 'edit_definition_node', { nodeId: image.id, content: { appear: 'lift' } })).code).toBeTruthy();
    expect((await run(host, 'edit_definition_node', { nodeId: image.id, content: { appear: '' } })).ok).toBe(true);
    expect(Object.hasOwn(nodeNow(), 'appear')).toBe(false);
  });

  it('sequences an existing design’s parts: a lift from above and a wait, where each part takes them (#3509)', async () => {
    const { session, id } = await hero();
    const nodes = () => session.state.components[id].tree!.nodes;
    const tools = definitionTools(session.state, { definitionId: id, nodeId: 'content' })!;
    expect(prop(tool(tools, 'edit_definition_node'), 'content', 'appearFrom').enum).toEqual(['', 'below', 'above']);
    expect(prop(tool(tools, 'edit_definition_node'), 'content', 'appearDelay').enum).toEqual(['', '0', '1', '2', '3']);
    const { owner } = { owner: { kind: 'component' as const, id } };
    const host = hostFor(session, authorityOf(session.state, id, { owner, instancePath: [], nodeId: 'content' }));
    const before = JSON.stringify(nodes().actions);
    expect(
      (await run(host, 'edit_definition_node', { nodeId: 'content', content: { appear: 'lift', appearFrom: 'above', appearDelay: '2' } }))
        .ok
    ).toBe(true);
    expect(nodes().content).toMatchObject({ appear: 'lift', appearFrom: 'above', appearDelay: 2 });
    // The heading waits a step; a paragraph has no entrance to delay, and nothing is applied for it.
    expect((await run(host, 'edit_definition_node', { nodeId: 'heading', content: { appearDelay: '1' } })).ok).toBe(true);
    expect(nodes().heading).toMatchObject({ appearDelay: 1 });
    const refused = errorOf(await run(host, 'edit_definition_node', { nodeId: 'lead', content: { appearDelay: '1' } }));
    expect(JSON.stringify(refused.details)).toContain('content.appearDelay');
    expect(Object.hasOwn(nodes().lead, 'appearDelay')).toBe(false);
    // "" clears each, and nothing else in the design moved.
    expect((await run(host, 'edit_definition_node', { nodeId: 'content', content: { appearFrom: '', appearDelay: '' } })).ok).toBe(true);
    expect(Object.hasOwn(nodes().content, 'appearFrom') || Object.hasOwn(nodes().content, 'appearDelay')).toBe(false);
    expect(nodes().content).toMatchObject({ appear: 'lift' });
    expect(JSON.stringify(nodes().actions)).toBe(before);
  });

  it('offers a part picked inside a placement in the design its own styles alone', async () => {
    const { session, id, owner } = await hero();
    const inserted = await session.apply(
      { operations: [{ type: 'node.insert', owner, parentId: 'content', componentId: 'content.text' }] },
      { label: 'Insert', source: 'user' }
    );
    expect(inserted.ok).toBe(true);
    const nested = (inserted.results![0] as { nodeId: string }).nodeId;
    const nestedDef = session.state.components[(session.state.components[id].tree!.nodes[nested] as InstanceNode).definitionId];
    // Foundation's Text section is code: a part of it other than its root, by the node its code hooks.
    const partId = Object.keys(nestedDef.parts).find((p) => p !== 'root' && nestedDef.parts[p].nodeId !== nestedDef.parts.root.nodeId)!;
    const pick: ElementRef = { owner, instancePath: [nested], nodeId: nestedDef.parts[partId].nodeId, partId };
    const authority = authorityOf(session.state, id, pick);
    expect(authority).toMatchObject({ kind: 'selection', part: { partId } });
    const r = toolsForRun({
      state: session.state,
      selection: null,
      capabilities: local,
      codeEnabled: false,
      definitionOps: true,
      definition: true,
      definitionTarget: definitionTarget(authority)
    });
    expect(r.mode).toBe('definition');
    expect(names(r.tools)).toEqual(['style_definition_element', 'read_component', 'search_assets', 'request_clarification']);
    expect(prop(tool(r.tools, 'style_definition_element'), 'partId').enum).toEqual([partId]);
    const host = hostFor(session, authority);
    const styled = await run(host, 'style_definition_element', {
      scope: 'base',
      styles: [{ property: 'color', value: { token: 'color.brand' } }]
    });
    expect(styled.ok).toBe(true);
    expect(styled.ops).toEqual([
      { type: 'node.setStyle', owner, nodeId: nested, partId, scope: 'base', property: 'color', value: { token: 'color.brand' } }
    ]);
    // Nothing else of the design, nor of the placement.
    expect(
      errorOf(await run(host, 'manage_component_prop', { change: { action: 'add', prop: 'extra', label: 'Extra', type: 'string' } }))
        .message
    ).toMatch(/only the selected part/);
    expect(
      errorOf(await run(host, 'style_definition_element', { partId: 'root', scope: 'base', styles: [{ property: 'color', value: null }] }))
        .message
    ).toMatch(/only the selected part/);
    expect(
      errorOf(
        await run(host, 'style_definition_element', { nodeId: 'content', scope: 'base', styles: [{ property: 'color', value: null }] })
      ).message
    ).toMatch(/only the selected part/);
    // One item of a part shown per item: a design styles every item alike, so nothing is offered.
    const item = authorityOf(session.state, id, { ...pick, itemPath: ['i_1'] });
    expect(item).toMatchObject({ part: { partId, itemId: 'i_1' } });
    expect(
      names(
        toolsForRun({
          state: session.state,
          selection: null,
          capabilities: local,
          codeEnabled: false,
          definitionOps: true,
          definition: true,
          definitionTarget: definitionTarget(item)
        }).tools
      )
    ).toEqual(['read_component', 'search_assets', 'request_clarification']);
    expect(
      errorOf(
        await run(hostFor(session, item), 'style_definition_element', { scope: 'base', styles: [{ property: 'color', value: null }] })
      ).message
    ).toMatch(/one item of it/);
    // Deeper inside the placement: nothing to change without the author's approval.
    const deeper = authorityOf(session.state, id, { ...pick, instancePath: [nested, 'n_x'] });
    expect(
      names(
        toolsForRun({
          state: session.state,
          selection: null,
          capabilities: local,
          codeEnabled: false,
          definitionOps: true,
          definition: true,
          definitionTarget: definitionTarget(deeper)
        }).tools
      )
    ).toEqual(['read_component', 'search_assets', 'request_clarification']);
  });
});

describe('running the definition tools', () => {
  it('adds a property, binds a heading and a condition to it, exposes a part and styles a variant option', async () => {
    const { session, id, owner } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    const before = structuredClone(session.state.components[id].tree!.nodes.content);
    expect(
      (
        await run(host, 'manage_component_prop', {
          change: { action: 'add', prop: 'showButtons', label: 'Show buttons', type: 'boolean', default: true }
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await run(host, 'manage_component_prop', {
          change: { action: 'add', prop: 'title', label: 'Title', type: 'string', default: 'Hello' }
        })
      ).ok
    ).toBe(true);
    expect((await run(host, 'bind_definition_field', { nodeId: 'actions', field: 'when', binding: { $prop: 'showButtons' } })).ok).toBe(
      true
    );
    expect((await run(host, 'bind_definition_field', { nodeId: 'heading', field: 'text', binding: { $prop: 'title' } })).ok).toBe(true);
    expect((await run(host, 'edit_definition_node', { nodeId: 'content', exposeAsPart: { partId: 'copy', label: 'Copy' } })).ok).toBe(true);
    const styled = await run(host, 'style_definition_element', {
      partId: 'copy',
      variant: { axis: 'tone', option: 'muted' },
      scope: 'phone',
      styles: [{ property: 'gap', value: { token: 'space.lg' } }]
    });
    expect(styled.ok).toBe(true);
    expect(styled.ops).toEqual([
      {
        type: 'node.setStyle',
        owner,
        nodeId: 'content',
        variant: 'muted',
        axis: 'tone',
        scope: 'phone',
        property: 'gap',
        value: { token: 'space.lg' }
      }
    ]);
    const def = session.state.components[id];
    expect(def.properties.showButtons).toMatchObject({ type: 'boolean', label: 'Show buttons', default: true });
    expect(def.tree!.nodes.actions.when).toEqual({ $prop: 'showButtons' });
    expect((def.tree!.nodes.heading as { text?: unknown }).text).toEqual({ $prop: 'title' });
    expect(def.parts.copy).toMatchObject({ nodeId: 'content', label: 'Copy' });
    expect(JSON.stringify(def.variantAxes!.tone.options.muted.styles)).toContain('space.lg');
    // The base style every placement starts from is untouched.
    expect(def.tree!.nodes.content.styles).toEqual(before.styles);
    // A new option, then its content edit and a default for the whole component.
    expect((await run(host, 'add_definition_variant', { axis: 'tone', option: 'bold', label: 'Bold' })).ok).toBe(true);
    expect(session.state.components[id].variantAxes!.tone.options.bold).toMatchObject({ label: 'Bold' });
    expect(session.state.components[id].variantAxes!.tone.default).toBe('default');
    expect((await run(host, 'manage_component_prop', { change: { action: 'set_default', prop: 'title', value: 'Welcome' } })).ok).toBe(
      true
    );
    expect(session.state.components[id].properties.title.default).toBe('Welcome');
    expect((await run(host, 'edit_definition_node', { nodeId: 'lead', content: { tag: 'h3' } })).ok).toBe(true);
    expect((session.state.components[id].tree!.nodes.lead as { tag?: string }).tag).toBe('h3');
  });

  it('reorders bound properties and sets where Insert puts the component, without unbinding anything (#1980)', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    const def = () => session.state.components[id];
    const keys = Object.keys(def().properties);
    const bound = JSON.stringify(def().tree);
    // The heading and lead are bound text: moving them to the top keeps every binding.
    const order = ['heading', 'lead', ...keys.filter((k) => k !== 'heading' && k !== 'lead')];
    expect(keys.slice(0, 2)).not.toEqual(['heading', 'lead']);
    const moved = await run(host, 'manage_component_prop', { change: { action: 'order', order } });
    expect(moved.ok).toBe(true);
    expect(moved.ops).toEqual([{ type: 'component.orderProperties', definitionId: id, order }]);
    expect(Object.keys(def().properties)).toEqual(order);
    expect(JSON.stringify(def().tree)).toBe(bound);
    // A list that leaves one out, names one twice or names one the component lacks changes nothing.
    const revision = session.revision;
    for (const [bad, message] of [
      [order.slice(1), /list every property once: heading is missing/],
      [[...order.slice(0, -1), order[0]], /"heading" is listed twice/],
      [[...order.slice(0, -1), 'nothing'], /has no property "nothing"/]
    ] as Array<[string[], RegExp]>) {
      const r = await run(host, 'manage_component_prop', { change: { action: 'order', order: bad } });
      expect(r.ok).toBe(false);
      expect(errorOf(r).message).toMatch(message);
    }
    expect(session.revision).toBe(revision);
    expect((await run(host, 'set_component_placement', { insertAs: 'element' })).ok).toBe(true);
    expect(def().insertAs).toBe('element');
    expect((await run(host, 'set_component_placement', { insertAs: null })).ok).toBe(true);
    expect(def()).not.toHaveProperty('insertAs');
    // Only this component's: the same edits to another are outside what the run may change.
    const authority = authorityOf(session.state, id, null);
    expect(
      checkAuthority(session.state, [{ type: 'component.orderProperties', definitionId: 'proj.other', order: [] }], authority)
    ).toMatch(/outside/);
    expect(
      checkAuthority(session.state, [{ type: 'component.setInsertAs', definitionId: 'proj.other', insertAs: 'section' }], authority)
    ).toMatch(/outside/);
  });

  it('adds an element to a container, which the next step can bind, and removes one', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    expect(
      (
        await run(host, 'manage_component_prop', {
          change: { action: 'add', prop: 'tagline', label: 'Tagline', type: 'string', default: 'Made by hand' }
        })
      ).ok
    ).toBe(true);
    const added = await run(host, 'insert_definition_node', {
      parentId: 'content',
      primitive: 'paragraph',
      text: 'Made by hand',
      index: 2
    });
    expect(added.ok).toBe(true);
    const nodeId = (added.content as unknown as { nodeId: string }).nodeId;
    expect(session.state.components[id].tree!.nodes[nodeId]).toMatchObject({ kind: 'text', text: 'Made by hand' });
    expect(session.state.components[id].tree!.nodes.content).toMatchObject({ children: expect.arrayContaining([nodeId]) });
    expect((session.state.components[id].tree!.nodes.content as { children: string[] }).children.indexOf(nodeId)).toBe(2);
    expect(prop(tool(definitionTools(session.state, { definitionId: id })!, 'bind_definition_field'), 'nodeId').enum).toContain(nodeId);
    expect((await run(host, 'bind_definition_field', { nodeId, field: 'text', binding: { $prop: 'tagline' } })).ok).toBe(true);
    expect((session.state.components[id].tree!.nodes[nodeId] as { text?: unknown }).text).toEqual({ $prop: 'tagline' });
    // Without an index, at the end.
    const last = (await run(host, 'insert_definition_node', { parentId: 'content', primitive: 'divider' })).content as unknown as {
      nodeId: string;
    };
    expect((session.state.components[id].tree!.nodes.content as { children: string[] }).children.at(-1)).toBe(last.nodeId);
    expect((await run(host, 'remove_definition_node', { nodeId: 'secondary' })).ok).toBe(true);
    expect(session.state.components[id].tree!.nodes.secondary).toBeUndefined();
    const revision = session.revision;
    expect(errorOf(await run(host, 'insert_definition_node', { parentId: 'heading', primitive: 'icon' })).message).toMatch(
      /"heading" holds no children/
    );
    expect(errorOf(await run(host, 'remove_definition_node', { nodeId: 'root' })).message).toMatch(/"root" is the design's root/);
    expect(session.revision).toBe(revision);
    // A slot's outlet shows what each placement put there: neither it nor what holds it is removed without the author.
    expect(
      (
        await session.apply(
          {
            operations: [
              { type: 'component.setSlot', definitionId: id, slot: 'extra', label: 'Extra' },
              { type: 'node.insert', owner: { kind: 'component', id }, parentId: 'actions', primitive: 'slot', bind: 'extra' }
            ]
          },
          { label: 'Slot', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const outlet = Object.values(session.state.components[id].tree!.nodes).find((n) => n.kind === 'slot')!.id;
    const removable = prop(tool(definitionTools(session.state, { definitionId: id })!, 'remove_definition_node'), 'nodeId').enum!;
    for (const holder of [outlet, 'actions', 'content']) expect(removable).not.toContain(holder);
    expect(removable).toContain('lead');
    expect(errorOf(await run(host, 'remove_definition_node', { nodeId: 'actions' })).message).toMatch(/holds a slot's outlet/);
  });

  it('adds a badge, a figure and a decorative divider, and changes the divider’s shape and icon (#356)', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    const insert = prop(tool(definitionTools(session.state, { definitionId: id })!, 'insert_definition_node'));
    expect(insert.properties!.primitive.enum).toEqual(expect.arrayContaining(['badge', 'figure', 'divider']));
    expect(insert.properties!.shape.enum).toEqual(['line', 'angle', 'wave', 'icon']);
    const nodes = () => session.state.components[id].tree!.nodes;
    const added = async (args: Record<string, unknown>) =>
      ((await run(host, 'insert_definition_node', { parentId: 'content', ...args })).content as unknown as { nodeId: string }).nodeId;
    const badge = await added({ primitive: 'badge', text: 'New season', icon: 'leaf' });
    expect(nodes()[badge]).toMatchObject({ kind: 'element', tag: 'span', name: 'Badge' });
    expect((nodes()[badge] as { children: string[] }).children.map((c) => nodes()[c])).toMatchObject([
      { kind: 'icon', icon: 'leaf' },
      { kind: 'text', tag: 'span', text: 'New season' }
    ]);
    const figure = await added({ primitive: 'figure', text: 'Our studio.' });
    expect((nodes()[figure] as { children: string[] }).children.map((c) => nodes()[c])).toMatchObject([
      { kind: 'image' },
      { kind: 'text', tag: 'figcaption', text: 'Our studio.' }
    ]);
    const divider = await added({ primitive: 'divider', shape: 'wave' });
    expect(nodes()[divider]).toMatchObject({ kind: 'divider', shape: 'wave' });
    // Its shape first, then the icon an icon divider shows: offered only once the shape shows one.
    expect(errorOf(await run(host, 'edit_definition_node', { nodeId: divider, content: { icon: 'star' } })).message).toMatch(/has shape/);
    expect((await run(host, 'edit_definition_node', { nodeId: divider, content: { shape: 'icon' } })).ok).toBe(true);
    expect((await run(host, 'edit_definition_node', { nodeId: divider, content: { icon: 'star' } })).ok).toBe(true);
    expect(nodes()[divider]).toMatchObject({ shape: 'icon', icon: 'star' });
    const refused = errorOf(await run(host, 'insert_definition_node', { parentId: 'content', primitive: 'heading', shape: 'wave' }));
    expect(refused.message).toMatch(/Only a divider has a shape/);
  });

  it("keeps an image's picture when only its alt text is sent", async () => {
    const assetId = 'a1';
    const { session, id } = await hero(
      (s) =>
        void (s.assets.assets[assetId] = {
          id: assetId,
          name: 'Room',
          file: 'static/assets/room.jpg',
          mime: 'image/jpeg',
          bytes: 1,
          width: 10,
          height: 10,
          hash: 'x',
          kind: 'image',
          createdAt: ''
        })
    );
    const host = hostFor(session, authorityOf(session.state, id, null));
    const added = await run(host, 'insert_definition_node', { parentId: 'content', primitive: 'image' });
    const nodeId = (added.content as unknown as { nodeId: string }).nodeId;
    expect((await run(host, 'edit_definition_node', { nodeId, content: { image: { assetId, alt: 'A room' } } })).ok).toBe(true);
    expect((await run(host, 'edit_definition_node', { nodeId, content: { image: { alt: 'A calm room' } } })).ok).toBe(true);
    expect((session.state.components[id].tree!.nodes[nodeId] as { image?: unknown }).image).toMatchObject({ assetId, alt: 'A calm room' });
    // The grammar asks only for the alt text, so the merge can be reached.
    const content = prop(tool(definitionTools(session.state, { definitionId: id })!, 'edit_definition_node'), 'content') as {
      properties: Record<string, { required?: string[] }>;
    };
    expect(content.properties.image.required).toEqual(['alt']);
    // An image property starts from a picture by its assetId, and its default can be set the same way.
    expect(
      (
        await run(host, 'manage_component_prop', {
          change: { action: 'add', prop: 'photo', label: 'Photo', type: 'image', default: assetId }
        })
      ).ok
    ).toBe(true);
    expect(session.state.components[id].properties.photo.default).toMatchObject({ assetId });
    expect((await run(host, 'manage_component_prop', { change: { action: 'set_default', prop: 'photo', value: assetId } })).ok).toBe(true);
    // Anything but an ID would read as no picture, so it is refused and the default stays.
    const revision = session.revision;
    expect(
      errorOf(await run(host, 'manage_component_prop', { change: { action: 'set_default', prop: 'photo', value: false } })).message
    ).toMatch(/default is its assetId/);
    expect(
      errorOf(
        await run(host, 'manage_component_prop', { change: { action: 'add', prop: 'banner', label: 'Banner', type: 'image', default: 42 } })
      ).message
    ).toMatch(/default is its assetId/);
    expect(session.revision).toBe(revision);
    expect(session.state.components[id].properties.photo.default).toMatchObject({ assetId });
    // A picture bound to a property is not this node's to keep: its assetId is needed.
    expect(errorOf(await run(host, 'edit_definition_node', { nodeId: 'media', content: { image: { alt: 'x' } } })).message).toMatch(
      /send its assetId/
    );
  });

  it('reports what a call gets wrong, by field, and applies nothing', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    const revision = session.revision;
    const bad: Array<[string, unknown, RegExp]> = [
      [
        'manage_component_prop',
        { change: { action: 'add', prop: 'heading', label: 'Heading', type: 'string' } },
        /already has a property "heading"/
      ],
      [
        'manage_component_prop',
        { change: { action: 'add', prop: 'size', label: 'Size', type: 'string', options: ['a'] } },
        /only an enum property has options/
      ],
      [
        'manage_component_prop',
        { change: { action: 'add', prop: 'photo', label: 'Photo', type: 'image', default: 'x' } },
        /change\.default/
      ],
      ['manage_component_prop', { change: { action: 'add', prop: 'when', label: 'When', type: 'link', default: true } }, /change\.default/],
      ['manage_component_prop', { change: { action: 'remove', prop: 'nope' } }, /has no property "nope"/],
      // A container's one field is whether it is an interaction group: text is not one of them.
      ['edit_definition_node', { nodeId: 'content', content: { text: 'Hi' } }, /this element node has interactionGroup/],
      ['edit_definition_node', { nodeId: 'heading', exposeAsPart: { partId: 'title', label: 'Title' } }, /already the "heading" part/],
      ['edit_definition_node', { nodeId: 'grid' }, /send the content to change/],
      ['bind_definition_field', { nodeId: 'media', field: 'text', binding: { $prop: 'heading' } }, /binds when, unless, image/],
      ['style_definition_element', { nodeId: 'nope', scope: 'base', styles: [{ property: 'gap', value: null }] }, /no node "nope"/],
      [
        'style_definition_element',
        { scope: 'base', variant: { axis: 'tone', option: 'loud' }, styles: [{ property: 'gap', value: null }] },
        /must be one of: default, muted, inverse/
      ],
      [
        'style_definition_element',
        { scope: 'base', state: 'hover', styles: [{ property: 'gap', value: '1rem' }] },
        /styles\[0\]\.property/
      ],
      ['add_definition_variant', { axis: 'tone', option: 'muted', label: 'Muted' }, /already an option of tone/],
      [
        'manage_component_prop',
        { change: { action: 'add', prop: 'size', label: 'Size', type: 'enum', options: ['s', 'm'], default: 'xl' } },
        /change\.default/
      ],
      ['bind_definition_field', { nodeId: 'heading', field: 'text', binding: { $item: 'title' } }, /not inside a repeat/],
      ['style_definition_element', { partId: 'nope', scope: 'base', styles: [{ property: 'gap', value: null }] }, /no part "nope"/]
    ];
    for (const [name, args, message] of bad) {
      const r = await run(host, name, args);
      expect(r.ok, name).toBe(false);
      expect(errorOf(r).message, name).toMatch(message);
    }
    // Each problem is named by the field it is in.
    const fields = (r: { content: unknown }) =>
      (r.content as { error: { details: { fields: Array<{ field: string }> } } }).error.details.fields.map((f) => f.field);
    expect(fields(await run(host, 'edit_definition_node', { nodeId: 'content', content: { text: 'Hi' } }))).toEqual(['content.text']);
    expect(
      fields(await run(host, 'style_definition_element', { scope: 'base', state: 'hover', styles: [{ property: 'gap', value: '1rem' }] }))
    ).toEqual(['styles[0].property']);
    expect(session.revision).toBe(revision);
  });

  it('keeps a node selected in the design to it and what is inside it', async () => {
    const { session, id, owner } = await hero();
    const authority = authorityOf(session.state, id, { owner, instancePath: [], nodeId: 'content' });
    const host = hostFor(session, authority);
    // Additions inside the selection: a property, a binding, a part and a rule for an option it already has.
    expect(
      (await run(host, 'manage_component_prop', { change: { action: 'add', prop: 'showLead', label: 'Show lead', type: 'boolean' } })).ok
    ).toBe(true);
    expect((await run(host, 'bind_definition_field', { nodeId: 'lead', field: 'when', binding: { $prop: 'showLead' }, eq: true })).ok).toBe(
      true
    );
    expect((await run(host, 'edit_definition_node', { nodeId: 'content', exposeAsPart: { partId: 'copy', label: 'Copy' } })).ok).toBe(true);
    expect(
      (
        await run(host, 'style_definition_element', {
          variant: { axis: 'layout', option: 'media-start' },
          scope: 'base',
          styles: [{ property: 'gap', value: { token: 'space.lg' } }]
        })
      ).ok
    ).toBe(true);
    expect(session.state.components[id].variantAxes!.layout.options['media-start'].styles).toMatchObject({
      content: { base: { gap: { token: 'space.lg' } } }
    });
    expect(session.state.components[id].tree!.nodes.lead.when).toEqual({ ref: { $prop: 'showLead' }, eq: true });
    expect(
      (await run(host, 'bind_definition_field', { nodeId: 'eyebrow', field: 'unless', binding: { $prop: 'showLead' }, ne: false })).ok
    ).toBe(true);
    expect(session.state.components[id].tree!.nodes.eyebrow.unless).toEqual({ ref: { $prop: 'showLead' }, ne: false });
    const revision = session.revision;
    // Outside it: a node beside it, a default every placement shows, an existing property, a new axis.
    expect(
      errorOf(await run(host, 'style_definition_element', { nodeId: 'media', scope: 'base', styles: [{ property: 'gap', value: null }] }))
        .message
    ).toMatch(/"media" is outside what this request may change/);
    const scoped: Array<[string, unknown]> = [
      ['edit_definition_node', { nodeId: 'heading', content: { text: 'Hello' } }],
      ['manage_component_prop', { change: { action: 'set_default', prop: 'heading', value: 'Hello' } }],
      ['manage_component_prop', { change: { action: 'remove', prop: 'lead' } }],
      [
        'manage_component_prop',
        { change: { action: 'order', order: [...Object.keys(session.state.components[id].properties)].reverse() } }
      ],
      ['set_component_placement', { insertAs: 'element' }],
      ['add_definition_variant', { axis: 'size', option: 'large', label: 'Large' }]
    ];
    for (const [name, args] of scoped) {
      const r = await run(host, name, args);
      expect(r.ok, name).toBe(false);
      expect(errorOf(r).code, name).toBe('SCOPE_MISMATCH');
    }
    expect(session.revision).toBe(revision);
  });

  it('refuses a call once the design it addresses is gone', async () => {
    const { session, id } = await hero();
    const host = {
      ...hostFor(session, authorityOf(session.state, id, null)),
      definitionTarget: (): DefinitionTarget => ({ definitionId: 'proj.gone' })
    };
    expect(
      errorOf(await run(host, 'manage_component_prop', { change: { action: 'add', prop: 'x', label: 'X', type: 'string' } })).message
    ).toMatch(/no longer in the site/);
    expect(
      errorOf(
        await run({ ...host, definitionTarget: undefined }, 'manage_component_prop', {
          change: { action: 'add', prop: 'x', label: 'X', type: 'string' }
        })
      ).message
    ).toMatch(/no longer in the site/);
    // A live design whose selected node is gone: nothing is limited to it, not even an addition to the contract.
    const gone = { ...host, definitionTarget: (): DefinitionTarget => ({ definitionId: id, nodeId: 'n_gone' }) };
    const revision = session.revision;
    expect(
      errorOf(await run(gone, 'manage_component_prop', { change: { action: 'add', prop: 'x', label: 'X', type: 'string' } })).message
    ).toMatch(/no longer in the site/);
    expect(session.revision).toBe(revision);
  });
});

describe('UI state with the definition tools (#377)', () => {
  it('builds a toggle step by step: a yes/no state, a button that toggles it, a part shown while it is on, then removes it', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    const def = () => session.state.components[id];
    // Offered from the start, so the first state can be added; reading state is offered once there is some.
    let tools = definitionTools(session.state, { definitionId: id })!;
    expect(JSON.stringify(prop(tool(tools, 'manage_component_state'), 'change'))).not.toContain('on_click');
    expect(JSON.stringify(prop(tool(tools, 'bind_definition_field'), 'binding'))).not.toContain('$state');
    const add = await run(host, 'manage_component_state', { change: { action: 'add', state: 'open', label: 'Details', type: 'boolean' } });
    expect(add.ok, JSON.stringify(add.content)).toBe(true);
    expect(def().state).toEqual({ open: { type: 'boolean', label: 'Details', initial: false } });
    tools = definitionTools(session.state, { definitionId: id })!;
    expect(prop(tool(tools, 'bind_definition_field'), 'binding').anyOf!.some((b) => b.properties?.$state?.enum?.join() === 'open')).toBe(
      true
    );
    const branches = prop(tool(tools, 'manage_component_state'), 'change').anyOf!;
    expect(branches.map((b) => b.properties!.action.enum![0])).toEqual(['add', 'remove', 'on_click']);
    expect(branches[2].properties!.nodeId.enum).toEqual(['primary', 'secondary']);

    // The calls a constrained model sends fit the schema it is held to.
    const fits = (name: string, args: unknown) => new Ajv({ strict: false }).validate(toStrictSchema(tool(tools, name).parameters), args);
    expect(fits('manage_component_state', { change: { action: 'on_click', nodeId: 'secondary', op: 'toggle', state: 'open' } })).toBe(true);
    expect(
      fits('manage_component_state', { change: { action: 'on_click', nodeId: 'secondary', op: 'set', state: 'open', value: true } })
    ).toBe(true);
    expect(fits('bind_definition_field', { nodeId: 'lead', field: 'when', binding: { $state: 'open' } })).toBe(true);
    expect(fits('bind_definition_field', { nodeId: 'lead', field: 'when', binding: { $state: 'gone' } })).toBe(false);
    expect(
      (await run(host, 'manage_component_state', { change: { action: 'on_click', nodeId: 'secondary', op: 'toggle', state: 'open' } })).ok
    ).toBe(true);
    expect(def().tree!.nodes.secondary).toMatchObject({ stateAction: { state: 'open', op: 'toggle' } });
    expect((await run(host, 'bind_definition_field', { nodeId: 'lead', field: 'when', binding: { $state: 'open' } })).ok).toBe(true);
    expect(def().tree!.nodes.lead.when).toEqual({ $state: 'open' });
    // Still used: the engine says by what, and nothing changes.
    const busy = await run(host, 'manage_component_state', { change: { action: 'remove', state: 'open' } });
    expect(busy.ok).toBe(false);
    expect(JSON.stringify(busy.content)).toMatch(/still used by/);
    expect((await run(host, 'manage_component_state', { change: { action: 'on_click', nodeId: 'secondary', op: 'none' } })).ok).toBe(true);
    expect((await run(host, 'bind_definition_field', { nodeId: 'lead', field: 'when', binding: null })).ok).toBe(true);
    expect((await run(host, 'manage_component_state', { change: { action: 'remove', state: 'open' } })).ok).toBe(true);
    expect(def().state).toBeUndefined();
  });

  it('names what a state call gets wrong, and applies nothing', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    expect(
      (
        await run(host, 'manage_component_state', {
          change: { action: 'add', state: 'plan', label: 'Plan', type: 'enum', options: ['monthly', 'annual'] }
        })
      ).ok
    ).toBe(true);
    const revision = session.revision;
    const fieldOf = async (name: string, args: unknown) => {
      const out = await run(host, name, args);
      expect(out.ok).toBe(false);
      return (out.content as { error: { message: string } }).error.message;
    };
    expect(await fieldOf('manage_component_state', { change: { action: 'add', state: 'plan', label: 'Again', type: 'boolean' } })).toMatch(
      /change\.state.*already has the UI state "plan"/
    );
    expect(await fieldOf('manage_component_state', { change: { action: 'add', state: 'tab', label: 'Tab', type: 'enum' } })).toMatch(
      /change\.options.*needs its option values/
    );
    expect(
      await fieldOf('manage_component_state', { change: { action: 'on_click', nodeId: 'primary', op: 'set', state: 'plan' } })
    ).toMatch(/change\.value.*needs the value/);
    expect(
      await fieldOf('manage_component_state', {
        change: { action: 'on_click', nodeId: 'primary', op: 'set', state: 'plan', value: 'weekly' }
      })
    ).toMatch(/not one of its options/);
    expect(await fieldOf('manage_component_state', { change: { action: 'on_click', nodeId: 'lead', op: 'next', state: 'plan' } })).toMatch(
      /"lead" is not a button/
    );
    expect(await fieldOf('bind_definition_field', { nodeId: 'lead', field: 'text', binding: { $state: 'plan' } })).toMatch(
      /bind it to when or unless/
    );
    expect(await fieldOf('bind_definition_field', { nodeId: 'lead', field: 'when', binding: { $state: 'period' } })).toMatch(
      /has no UI state "period"/
    );
    expect(session.revision).toBe(revision);
    // A step that goes round keeps going round.
    expect(
      (
        await run(host, 'manage_component_state', {
          change: { action: 'on_click', nodeId: 'primary', op: 'next', state: 'plan', wrap: true }
        })
      ).ok
    ).toBe(true);
    expect(session.state.components[id].tree!.nodes.primary).toMatchObject({ stateAction: { state: 'plan', op: 'next', wrap: true } });
  });

  it('offers only clearing a button’s action when it names state the design no longer has', async () => {
    const { session, id } = await hero();
    const host = hostFor(session, authorityOf(session.state, id, null));
    expect(
      (await run(host, 'manage_component_state', { change: { action: 'add', state: 'open', label: 'Open', type: 'boolean' } })).ok
    ).toBe(true);
    expect(
      (await run(host, 'manage_component_state', { change: { action: 'on_click', nodeId: 'secondary', op: 'toggle', state: 'open' } })).ok
    ).toBe(true);
    // A hand edit took the declaration away, leaving the button's action naming nothing.
    // The session holds its project frozen: a hand edit is a changed copy put in its place.
    const changed = structuredClone(session.state);
    delete changed.components[id].state;
    session.state = changed;
    const branches = prop(tool(definitionTools(session.state, { definitionId: id })!, 'manage_component_state'), 'change').anyOf!;
    expect(branches.map((b) => [b.properties!.action.enum![0], b.properties!.op?.enum])).toEqual([
      ['add', undefined],
      ['on_click', ['none']]
    ]);
    expect(branches[1].properties!.nodeId.enum).toEqual(['secondary']);
    expect((await run(host, 'manage_component_state', { change: { action: 'on_click', nodeId: 'secondary', op: 'none' } })).ok).toBe(true);
    expect((session.state.components[id].tree!.nodes.secondary as { stateAction?: unknown }).stateAction).toBeUndefined();
  });

  it('lets a run on a node selected in the design wire its own buttons to the states it has, but never declare or remove one', async () => {
    const { session, id, owner } = await hero();
    const whole = hostFor(session, authorityOf(session.state, id, null));
    expect(
      (
        await run(whole, 'manage_component_state', {
          change: { action: 'add', state: 'plan', label: 'Plan', type: 'enum', options: ['monthly', 'annual'] }
        })
      ).ok
    ).toBe(true);
    const selected = authorityOf(session.state, id, { owner, instancePath: [], nodeId: 'actions' });
    const host = hostFor(session, selected);
    expect(
      (
        await run(host, 'manage_component_state', {
          change: { action: 'on_click', nodeId: 'primary', op: 'set', state: 'plan', value: 'annual' }
        })
      ).ok
    ).toBe(true);
    expect(session.state.components[id].tree!.nodes.primary).toMatchObject({ stateAction: { state: 'plan', op: 'set', value: 'annual' } });
    // Any state at all stops every placement being detached or converted to code: declaring one is the whole design's.
    const tools = definitionTools(session.state, definitionTarget(selected)!)!;
    expect(prop(tool(tools, 'manage_component_state'), 'change', 'action').enum).toEqual(['on_click']);
    const revision = session.revision;
    const add = await run(host, 'manage_component_state', { change: { action: 'add', state: 'open', label: 'Open', type: 'boolean' } });
    expect(add.ok).toBe(false);
    expect(session.revision).toBe(revision);
    for (const op of [
      { type: 'component.setState', definitionId: id, state: 'open', schema: { type: 'boolean' } },
      { type: 'component.setState', definitionId: id, state: 'plan', schema: { type: 'enum', options: ['monthly', 'weekly'] } },
      { type: 'component.removeState', definitionId: id, state: 'plan' }
    ] as EditOperation[])
      expect(checkAuthority(session.state, [op], selected), op.type).toBeTruthy();
  });
});
