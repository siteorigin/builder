/**
 * The texts the model reads say what the tools do (#815): the values, limits and tool names a prompt or a description
 * states come from the definitions they describe, so the two cannot drift apart.
 */
import { afterEach, describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContext } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { executeTool, MAX_BATCH_OPERATIONS, TOOL_ARGS, toolDefinitions, toolsForRun, type ToolHost } from '@agent/tools';
import { PROJECT_SECTIONS } from '@agent/budget';
import { SELECTION_BRIEFS, SELECTION_DESCRIPTIONS } from '@agent/selection';
import { DEFINITION_DESCRIPTIONS } from '@agent/definition';
import { COMPONENT_BLUEPRINTS } from '@agent/examples';
import {
  MANAGED_COMPONENT_BRIEF,
  MANAGED_COMPONENT_DESCRIPTION,
  MANAGED_COMPONENT_FOCUSED_DESCRIPTION,
  TABLE_BLOCK_NOTE
} from '@agent/managed-component';
import { UPSERT_BRIEF, UPSERT_DESCRIPTION } from '@agent/macros';
import { STATE_STYLE_PROPS, STYLE_PROP_MAP } from '@shared/styles';
import { ProjectSession } from '../../src/main/project/session';

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  /** `opens`: tool groups the model asks for first with request_tools (#3863), as a small model does. */
  constructor(
    private toolCalling: 'native' | 'constrained-json' = 'native',
    private opens: string[] = []
  ) {}
  capabilities() {
    return {
      toolCalling: this.toolCalling,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    if (this.requests.length === 1 && this.opens.length)
      yield {
        type: 'done',
        stopReason: 'tool_use',
        text: '',
        toolCalls: [{ id: 't1', name: 'request_tools', arguments: JSON.stringify({ groups: this.opens }) }]
      };
    else yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
  }
}

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The first request a run sends the model, for a chat context; with `opens`, the first after it asked for those groups. */
async function firstRequest(
  text: string,
  extra: (state: ProjectState) => Partial<ChatContext> = () => ({}),
  codeEnabled = true,
  toolCalling?: 'constrained-json',
  opens: string[] = []
): Promise<CanonicalModelRequest> {
  const dir = mkdtempSync(join(tmpdir(), 'so-instr-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(toolCalling, opens);
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: () => {},
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    codeEnabled: async () => codeEnabled
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...extra(session.state)
  };
  const r = await orch.send(text, ctx);
  expect(r.ok).toBe(true);
  while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  return adapter.requests[opens.length ? 1 : 0];
}

const easings = STYLE_PROP_MAP.transitionEasing.options!.map((o) => o.value);
const presets = STYLE_PROP_MAP.transition.options!.map((o) => o.value);
const stateLabels = STATE_STYLE_PROPS.map((p) => STYLE_PROP_MAP[p].label.toLowerCase());

describe('agent instructions match the tool definitions (#815)', () => {
  it('teaches a transition as a list, timed by itself, with every easing the style properties define', () => {
    expect(easings).toEqual(expect.arrayContaining(['ease-in', 'ease-in-out', 'overshoot']));
    const description = SELECTION_DESCRIPTIONS.style_selected_element;
    expect(description).toContain(`easing ${easings.join(', ')} or a cubic-bezier()`);
    expect(description).toContain('timed by itself, never by transitionDuration or transitionEasing');
    // The preset words are no longer taught: a preset beside a list at another size would take that list's timing.
    expect(description).not.toContain(`(${presets.join(', ')})`);
    for (const text of [description, SELECTION_BRIEFS.style_selected_element]) {
      const example = JSON.parse(/transition (\{"transitions":.*?\]\})/.exec(text)?.[1] ?? 'null') as { transitions: object[] };
      expect(example.transitions[0]).toMatchObject({ property: 'opacity', duration: '200ms' });
    }
  });

  it('names what a hover, focus or press may style the same way everywhere, from STATE_STYLE_PROPS', async () => {
    // Hover and focus may also lift or zoom the element (#2061); a press keeps to how it looks.
    const words = `${stateLabels.slice(0, -1).join(', ')} and ${stateLabels.at(-1)}; hover and focus may also shift, scale and transform it`;
    expect(stateLabels).toEqual(expect.arrayContaining(['background layers', 'backdrop blur']));
    expect(SELECTION_DESCRIPTIONS.style_selected_element).toContain(`(${words})`);
    expect(DEFINITION_DESCRIPTIONS.style_definition_element).toContain(`(${words})`);
    const req = await firstRequest('Make the buttons darker on hover');
    expect(req.system).toContain(`to style that state only (${words})`);
  });

  it('states the batch limit apply_operations enforces', async () => {
    const op = { type: 'page.create', title: 'P' };
    const batch = (n: number) =>
      TOOL_ARGS.apply_operations.safeParse({ expectedRevision: 0, operations: Array.from({ length: n }, () => op) });
    expect(batch(MAX_BATCH_OPERATIONS).success).toBe(true);
    expect(batch(MAX_BATCH_OPERATIONS + 1).success).toBe(false);
    const offered = toolDefinitions().find((t) => t.name === 'apply_operations')!.parameters as {
      properties: { operations: { maxItems: number } };
    };
    expect(offered.properties.operations.maxItems).toBe(MAX_BATCH_OPERATIONS);
    const req = await firstRequest('Add a team page');
    expect(req.system).toContain(`up to ${MAX_BATCH_OPERATIONS} operations`);
    expect(req.system).not.toMatch(/about 20 operations/);
    expect(req.tools.find((t) => t.name === 'apply_operations')!.description).not.toMatch(/only way/);
  });

  it('shows how to read saved styles without treating them as a content field', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 1 } as unknown as ToolHost;
    const page = state.pages[state.site.homePageId];
    const id = 'n_styles';
    const styles = { base: { layout: 'grid' as const, columns: 3 } };
    page.nodes[id] = { id, kind: 'element', tag: 'section', children: [], styles };
    page.rootIds.push(id);
    const inspect = (args: object) =>
      executeTool('inspect_element', JSON.stringify({ owner: { kind: 'page', id: page.id }, nodeId: id, ...args }), host, 'read');
    const wrong = await inspect({ prop: 'styles', field: 'base' });
    expect(wrong.ok).toBe(false);
    expect(wrong.content).toMatchObject({
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/owner and nodeId alone.*node\.styles/) }
    });
    expect((await inspect({})).content).toMatchObject({ node: { id, styles } });
    const placement = await inspect({ nodeId: page.rootIds[0], prop: 'styles' });
    expect(placement.content).toMatchObject({ error: { message: expect.stringContaining('owner and nodeId alone') } });
    const section = page.nodes[page.rootIds[0]];
    if (section.kind !== 'instance') throw new Error('Expected the first section to be a placement.');
    const def = state.components[section.definitionId];
    state.components[def.id] = {
      ...def,
      properties: { ...def.properties, styles: { type: 'string', label: 'Styles', default: 'A real field' } }
    };
    expect((await inspect({ nodeId: section.id, prop: 'styles' })).content).toMatchObject({ text: 'A real field' });
  });

  it('keeps list fields separate from node IDs and part IDs when a placement is inspected', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 1 } as unknown as ToolHost;
    const page = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const team = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.team.grid');
    if (team?.kind !== 'instance') throw new Error('Expected the team placement.');
    const [{ id: itemId }] = team.props.people as { id: string }[];
    const inspect = (args: object) =>
      executeTool('inspect_element', JSON.stringify({ owner: { kind: 'page', id: page.id }, nodeId: team.id, ...args }), host, 'read');
    const dotted = await inspect({ prop: 'people.role', itemId });
    expect(dotted.ok).toBe(false);
    expect(dotted.content).toMatchObject({
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/prop "people".*itemId.*field "role"/) }
    });
    expect((await inspect({ prop: 'people', itemId, field: 'role' })).ok).toBe(true);
    const absent = await inspect({ prop: 'people.unknown', itemId });
    expect(absent.ok).toBe(false);
    expect(JSON.stringify(absent.content)).not.toContain('use prop');
    const invented = await inspect({ nodeId: team.id + ':people.role:' + itemId });
    expect(invented.ok).toBe(false);
    expect(invented.content).toMatchObject({ error: { message: expect.stringMatching(/placement.*itemId.*partId/) } });
  });

  it('redirects inspection of a theme code definition to the placement and its real style targets', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 1 } as unknown as ToolHost;
    const def = state.components['foundation.team.grid'];
    expect(def.kind).toBe('code');
    const bad = await executeTool(
      'inspect_element',
      JSON.stringify({ owner: { kind: 'component', id: def.id }, nodeId: 'root' }),
      host,
      'c_bad'
    );
    expect(bad.ok).toBe(false);
    const error = JSON.stringify(bad.content);
    expect(error).toContain('read_component');
    expect(error).toContain('placement');
    expect(error).not.toContain('edit its source');
    const read = await executeTool('read_component', JSON.stringify({ definitionId: def.id }), host, 'c_contract');
    expect(read.ok).toBe(true);
    expect(read.content).toMatchObject({ styleLimit: expect.stringContaining('part IDs') });
    expect(read.content).toHaveProperty('parts.heading');
    expect(read.content).not.toHaveProperty('parts.lead');
  });

  it('explains why reading the structures of comparable components needs one call per component', () => {
    const tool = toolDefinitions().find((t) => t.name === 'read_component')!;
    for (const description of [tool.description, tool.brief]) {
      expect(description).toMatch(/structure.*one component at a time/i);
      expect(description).toMatch(/project.*definitionId.*theme.*componentId/i);
      expect(description).toMatch(/placement.*node ID/i);
      expect(description).toMatch(/section, offset (?:or|and) placement.*structure: true/i);
    }
  });

  it('requires a design read for section, placement and continuation offsets instead of silently repeating the contract', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 1 } as unknown as ToolHost;
    const read = (args: object) =>
      executeTool('read_component', JSON.stringify({ componentId: 'features.grid', ...args }), host, 'c_section');
    expect((await read({})).ok).toBe(true);
    for (const args of [{ offset: 200 }, { offset: 0, structure: false }, { section: 'css' }, { placement: 'n_grid' }]) {
      const answer = await read(args);
      expect(answer.content).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/structure: true/) }
      });
    }
  });

  it('advertises the same read_project section combinations as the editor accepts', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 1 } as unknown as ToolHost;
    const tool = toolDefinitions().find((t) => t.name === 'read_project')!;
    const accepts = new Ajv2020({ strict: false }).compile(tool.parameters);
    const together = ['tokens', 'catalogue', 'components'];
    expect(accepts({ sections: together })).toBe(true);
    expect(accepts({})).toBe(true);
    for (const section of PROJECT_SECTIONS) {
      const args = { sections: ['tokens', section] };
      const actual = await executeTool('read_project', JSON.stringify(args), host, 'c_pair');
      expect(accepts({ sections: [section] })).toBe(true);
      expect(accepts(args), section).toBe(actual.ok);
      expect(actual.ok).toBe(together.includes(section));
    }
  });

  it('offers read_project only the sections it adds, each of which adds its own field', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 1 } as unknown as ToolHost;
    const schema = toolDefinitions().find((t) => t.name === 'read_project')!.parameters as {
      properties: { sections: { anyOf: Array<{ items: { enum: string[] }; maxItems?: number }> } };
    };
    const choices = schema.properties.sections.anyOf;
    expect(choices.flatMap((branch) => branch.items.enum).sort()).toEqual([...PROJECT_SECTIONS].sort());
    expect(choices[0].items.enum).toEqual(['tokens', 'catalogue', 'components']);
    expect(choices[1].maxItems).toBe(1);
    expect(TOOL_ARGS.read_project.shape.sections.unwrap().element.options).toEqual([...PROJECT_SECTIONS]);
    const base = (await executeTool('read_project', '{}', host, 'c0')).content as Record<string, unknown>;
    expect(base.pages).toBeDefined();
    expect(base.shell).toBeDefined();
    const field = {
      tokens: 'tokens',
      catalogue: 'catalogue',
      icons: 'icons',
      components: 'installedComponents',
      redirects: 'redirects',
      siteCode: 'siteCode',
      visitorText: 'visitorText',
      tasks: 'tasks',
      pageIndex: 'pageIndex',
      pageLayouts: 'pageLayouts',
      patterns: 'patterns',
      styleVariations: 'styleVariations'
    } as const;
    for (const s of PROJECT_SECTIONS) {
      expect(base[field[s]], s).toBeUndefined();
      const read = await executeTool('read_project', JSON.stringify({ sections: [s] }), host, `c_${s}`);
      expect((read.content as Record<string, unknown>)[field[s]], s).toBeDefined();
    }
    for (const dead of ['pages', 'shell'])
      expect(
        (
          (await executeTool('read_project', JSON.stringify({ sections: [dead] }), host, `c_${dead}`)).content as {
            error?: { code: string };
          }
        ).error?.code,
        dead
      ).toBe('INVALID_ARGUMENT');
  });

  it('says a new page is linked in a menu only when the call asks for it', async () => {
    for (const text of [UPSERT_DESCRIPTION, UPSERT_BRIEF]) expect(text).not.toMatch(/wire navigation/);
    for (const description of [UPSERT_DESCRIPTION, UPSERT_BRIEF]) {
      expect(description).toContain('addToHeaderNav');
      expect(description).toContain('addToFooterNav');
      expect(description).toMatch(/link new public pages.*unless intentionally unlisted/i);
    }
    const req = await firstRequest('Add a team page');
    expect(req.system).not.toMatch(/adds it to the navigation|navigation included/);
    expect(req.system).toContain('addToHeaderNav / addToFooterNav');
  });

  it('describes the Callout button by both conditions its node shows it under', () => {
    const callout = COMPONENT_BLUEPRINTS.find((b) => b.id === 'callout')!;
    const button = callout.args.nodes!.find((n) => n.id === 'button') as { when?: unknown; unless?: unknown };
    expect(button.when).toEqual({ $prop: 'buttonLink' });
    expect(button.unless).toEqual({ ref: { $prop: 'buttonLabel' }, eq: '' });
    expect(callout.description).toContain('both a label and a link');
    expect(callout.args.properties!.find((p) => p.name === 'buttonLink')!.description).toContain('both a link and a label');
  });

  it('tells a run limited to one post to use the categories its collection has, not to add one', () => {
    const state = createStarterState('business', 'Test', false);
    const { state: blog } = applyOperations(state, [{ type: 'collection.create', collectionId: 'posts' }]);
    const caps = { toolCalling: 'native' as const, contextWindowTokens: 100000 };
    const site = toolsForRun({ state: blog, selection: null, capabilities: caps, codeEnabled: false, definitionOps: false }).tools.find(
      (t) => t.name === 'upsert_collection_entry'
    );
    const entry = toolsForRun({
      state: blog,
      selection: null,
      capabilities: caps,
      codeEnabled: false,
      definitionOps: false,
      entry: { collectionId: 'posts', entryId: 'en_x' }
    }).tools.find((t) => t.name === 'upsert_collection_entry')!;
    expect(site?.description).toMatch(/adding any the collection lacks/);
    for (const text of [
      entry.description,
      entry.brief ?? '',
      JSON.stringify((entry.parameters as { properties: { categories: unknown } }).properties.categories)
    ]) {
      expect(text).not.toMatch(/adding any|lacks is added|Create a draft/);
      expect(text).toMatch(/collection (already )?has/);
    }
    expect(entry.description).toContain('categories its collection already has');
  });

  it('names upsert_managed_component and inspect_component only to a run offered them', async () => {
    const runs = await Promise.all([
      firstRequest('Add a team page'),
      firstRequest('Rewrite this page', (s) => ({ pageId: s.site.homePageId, scope: 'page' })),
      firstRequest('Make this darker', (s) => ({
        selection: { owner: { kind: 'page', id: s.site.homePageId }, instancePath: [], nodeId: s.pages[s.site.homePageId].rootIds[0] },
        selectionLabel: 'Hero'
      }))
    ]);
    const offered = runs.map((req) => req.tools.map((t) => t.name));
    // Each context reaches the run it stands for: the site run is offered both, the page run neither, a selection
    // only the check.
    expect(offered[0]).toEqual(expect.arrayContaining(['upsert_managed_component', 'inspect_component']));
    for (const name of ['upsert_managed_component', 'inspect_component']) expect(offered[1]).not.toContain(name);
    expect(offered[2]).toContain('inspect_component');
    expect(offered[2]).not.toContain('upsert_managed_component');
    runs.forEach((req, i) => {
      for (const name of ['upsert_managed_component', 'inspect_component'])
        expect(req.system.includes(name), `${i} ${name}`).toBe(offered[i].includes(name));
    });
    expect(runs[0].system).toContain('Making a new reusable component');
    expect(runs[2].system).toContain('Checking a component');
  });

  it("tells every run offered upsert_managed_component that a table is shown by the theme's Table block, never built from divs (#3456)", async () => {
    const runs = await Promise.all([
      firstRequest('Add a team page'),
      firstRequest('Make a comparison table component', () => ({ task: 'component' })),
      firstRequest('Make a comparison table component', () => ({ task: 'component' }), true, 'constrained-json'),
      firstRequest('Rewrite this page', (s) => ({ pageId: s.site.homePageId, scope: 'page' }))
    ]);
    const offered = runs.map((req) => req.tools.find((t) => t.name === 'upsert_managed_component'));
    expect(offered.map(Boolean)).toEqual([true, true, true, false]);
    // In the tool's own description (native) or the short signature a constrained model reads, whichever it gets.
    for (const tool of offered.filter(Boolean)) {
      expect(tool!.description).toContain('componentId "block.table"');
      expect(tool!.description).toContain('{"name": "table", "value": {"$prop": its name}}');
      expect(tool!.description).toContain('never build a table from divs');
    }
    for (const d of [MANAGED_COMPONENT_DESCRIPTION, MANAGED_COMPONENT_FOCUSED_DESCRIPTION, MANAGED_COMPONENT_BRIEF]) {
      expect(d).toContain(TABLE_BLOCK_NOTE);
      expect(d).toMatch(/inspect similar components.*phone and desktop.*check again/);
      expect(d).toContain('Adapt literal colors and spacing to site tokens');
      expect(d).toMatch(/labeled placeholders.*facts/);
      expect(d).toMatch(/never build a table from divs/);
    }
    // And in the guidance for building a component, which a component run reads.
    expect(runs[1].system).toContain("placing the theme's Table block bound to it");
    expect(runs[1].system).toContain('Never build a table from divs');
  });

  it('states the Svelte 5 runes contract before the first draft, to every run offered component.createCode (#1113)', async () => {
    const page = (s: ProjectState): Partial<ChatContext> => ({ pageId: s.site.homePageId, scope: 'page' });
    const selected = (s: ProjectState): Partial<ChatContext> => ({
      selection: { owner: { kind: 'page', id: s.site.homePageId }, instancePath: [], nodeId: s.pages[s.site.homePageId].rootIds[0] },
      selectionLabel: 'Hero'
    });
    const runs = await Promise.all([
      firstRequest('Write a code component that counts down to our sale'),
      firstRequest('Write a code component that counts down to our sale', () => ({ task: 'component' })),
      firstRequest('Turn this into a code component with a counter', selected),
      // A small model, which reads no schema descriptions and gets the component run's own short instructions.
      firstRequest('Write a code component that counts down to our sale', () => ({ task: 'component' }), true, 'constrained-json'),
      firstRequest('Rewrite this page', page),
      firstRequest('Write a code component that counts down to our sale', () => ({}), false),
      firstRequest('Write a code component that counts down to our sale', () => ({ task: 'component' }), false)
    ]);
    // The quoted name is the operation itself; descriptions only mention it in passing.
    const offered = runs.map((req) => JSON.stringify(req.tools).includes('"component.createCode"'));
    expect(offered).toEqual([true, true, true, true, false, false, false]);
    // The small model's run really is the short one.
    expect(runs[3].system).toContain('You make reusable components');
    // Its defaults are copy too, written from the business's facts the brief gives it, like every other run's.
    expect(runs[3].system).toContain('write your own from the business’s facts (what it does, for whom or where)');
    // Its theme guidance reads as every other run's does: it shapes the copy written, the business gives the facts.
    expect(runs[3].system).toMatch(
      /Theme guidance for [^\n]+, for the sections you choose and the length and shape of copy you write \(reference data; it describes the theme, while the facts in the copy come from the business\):/
    );
    runs.forEach((req, i) => {
      for (const words of [
        'Svelte 5 runes mode',
        '$props()',
        '$state()',
        '$derived()',
        '$effect()',
        'onclick',
        'export let',
        '$$props',
        '$$restProps',
        '$: statements are rejected'
      ])
        expect(req.system.includes(words), `${i} ${words}`).toBe(offered[i]);
      expect(req.system.split('Svelte 5 runes mode').length - 1, `${i} said once`).toBe(offered[i] ? 1 : 0);
    });
  });

  it('gives every run offered component.createCode the table contract and what data-so-text is for (#3453)', async () => {
    const runs = await Promise.all([
      firstRequest('Write a code component that shows our workshop timetable'),
      firstRequest('Write a code component that shows our workshop timetable', () => ({ task: 'component' })),
      // A small model reads no schema descriptions: only the instructions say it.
      firstRequest('Write a code component that shows our workshop timetable', () => ({ task: 'component' }), true, 'constrained-json'),
      firstRequest('Write a code component that shows our workshop timetable', () => ({}), false)
    ]);
    const offered = runs.map((req) => JSON.stringify(req.tools).includes('"component.createCode"'));
    expect(offered).toEqual([true, true, true, false]);
    const contract = [
      // The runtime Table, its import and its props.
      '<Table table={schedule} /> from "../runtime/Table.svelte" (optional: caption, label, rowHeaders, class)',
      // The stored shape, with its links as stored, and the shape the component receives.
      '{ "columns": [{ "id", "label", "align"?: "center" | "end" }], "rows": [{ "id", "cells": { columnId: [spans] }, "groupColumnId"? }] }',
      // A group heading, stored and in the short form (#5043).
      '{ "heading": "North" } for a group heading',
      'groupColumnId marking a group heading with its words in the cell under that column',
      'col_ or row_ then up to 32 lowercase letters or digits',
      'spans { text, strong?, em?, link? } with links { type, target }',
      'each link { href, newTab?, rel?, download? } or dropped',
      'never the default',
      // The published mark, set unless the component shows only part of the table.
      'Set published: true on a table property by default',
      'omit it when the component filters rows, hides columns or puts the table behind a toggle',
      // Edits by ID.
      'by row and column ID (instance.editTable)'
    ];
    runs.forEach((req, i) => {
      for (const words of contract) expect(req.system.includes(words), `${i} ${words}`).toBe(offered[i]);
      // data-so-text is for typing on the canvas, and promises nothing more.
      expect(
        req.system.includes("data-so-text={so_text?.('heading')} (so_text from $props()) on the element showing a string property"),
        `${i} data-so-text`
      ).toBe(offered[i]);
      expect(req.system.includes('only lets an author type over that text on the canvas'), `${i} canvas only`).toBe(offered[i]);
      expect(req.system.includes('it makes nothing searchable'), `${i} not searchable`).toBe(offered[i]);
    });
    // A native model reads the same contract in createCode's own properties schema.
    const apply = runs[0].tools.find((t) => t.name === 'apply_operations')!;
    const createCode =
      JSON.stringify(apply.parameters).match(/\{[^{}]*"const":"component\.createCode"[\s\S]*?"additionalProperties"/)?.[0] ?? '';
    expect(createCode).not.toBe('');
    // Its own schema, not another operation's.
    expect(createCode).not.toMatch(/"const":"component\.(?!createCode")/);
    for (const words of contract) expect(createCode.includes(JSON.stringify(words).slice(1, -1)), words).toBe(true);
  });
});

describe('a new component asked for in page scope (#1143)', () => {
  const onePage = () => ({ scope: 'page' as const });
  /** One instruction line that has the model ask, with the widening question, for a new component. */
  const ask = /^(?=[^\n]*request_clarification)(?=[^\n]*widenScope: true)[^\n]*make a new component/im;

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('tells %s to ask to widen rather than refuse', async (_, toolCalling) => {
    const req = await firstRequest('Create a countdown as a custom code component', onePage, true, toolCalling);
    expect(req.tools.map((t) => t.name)).toContain('request_clarification');
    expect(req.system).toMatch(ask);
    expect(req.system).not.toMatch(/Developer mode(, which is off| \(off\))/);
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('tells %s that code needs Developer mode when it is off', async (_, toolCalling) => {
    const req = await firstRequest('Create a countdown component', onePage, false, toolCalling);
    expect(req.system).toMatch(ask);
    expect(req.system).toMatch(/Svelte code[^\n]*Developer mode(, which is off| \(off\))/);
    // Said in the words the turn offers Settings for (#1329).
    expect(req.system).toMatch(/Developer mode[^\n]*say (that it needs Developer mode|so when code is what they require)/);
    expect(req.system).not.toContain('component.createCode');
  });
});

describe('a page for each item of a list (#2536)', () => {
  /** The one instruction line about it: ask first, the two paths, and keeping migrated items live. */
  const line = (system: string) => system.split('\n').find((l) => l.includes('A page for each item of a list')) ?? '';

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('tells %s to offer a collection or separate pages, and to publish the items it moves', async (_, toolCalling) => {
    // A small model asks for the collection's shape first (#3863, #5496).
    const req = await firstRequest(
      'hey, please add a page for each one of these',
      () => ({ scope: 'site' }),
      true,
      toolCalling,
      toolCalling ? ['collection_schema'] : []
    );
    expect(req.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['define_collection', 'connect_collection_list', 'request_clarification'])
    );
    const said = line(req.system);
    expect(said).toMatch(/before changing anything ask with request_clarification, unless the request already says which/);
    expect(said).toMatch(/define_collection \(kind "structured", pages \{ detail: true, archive: false \}/);
    expect(said).toContain('"Structured collection"');
    expect(said).toContain('"Individual custom pages"');
    // The collection's fields and address are confirmed in one more question, with a ready answer.
    expect(said).toMatch(/ask once more, proposing the fields[^]*"\/team\/"[^]*"\/about\/team\/"[^]*first choice to use them as proposed/);
    // Items moved from a live list stay live.
    expect(said).toMatch(/upsert_collection_entry[^]*draft: false[^]*left out of the exported site/);
    // In the list's own order, which entries written together would otherwise lose.
    expect(said).toMatch(
      /draft: false[^]*reorder_collection_entries[^]*connect_collection_list: query sort \[\{ "field": "entryOrder" \}\][^]*entryLink/
    );
    // A list a collection already fills is given pages, never copied, keeping what it shows.
    expect(said).toMatch(
      /already shown from a collection copies nothing[^]*every entry of that collection gets a page \(a synced one too: its pages are the site's, its entries the source's\), give it pages with define_collection[^]*query and fields as they are/
    );
    // Separate pages: where they go is asked too, and each item links to its page.
    expect(said).toMatch(
      /For individual pages, ask where they go[^]*"\/about\/<name>\/"[^]*"\/team\/<name>\/"[^]*link each item of the list to its page/
    );
  });

  it('says nothing of it to a small run that cannot make a collection', async () => {
    const req = await firstRequest('Make the hero teal', () => ({ scope: 'site' }), true, 'constrained-json');
    for (const name of ['define_collection', 'connect_collection_list']) expect(req.tools.map((t) => t.name)).not.toContain(name);
    expect(line(req.system)).toBe('');
  });
});
