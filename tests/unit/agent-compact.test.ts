import { describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import type { CanonicalModelRequest } from '@agent/types';
import { offeredGroups } from '@agent/tool-groups';
import { call, finish, setup, useTempDirs } from './helpers/agent-harness';

useTempDirs();

const compact = { capabilities: { toolSelection: 'compact' as const } };

function hero(s: ProjectState, partId?: string) {
  const home = s.pages[s.site.homePageId];
  const node = home.nodes[home.rootIds[0]];
  if (node.kind !== 'instance') throw new Error('Expected a hero');
  return {
    selection: {
      owner: { kind: 'page' as const, id: home.id },
      instancePath: partId ? [node.id] : [],
      nodeId: partId ? s.components[node.definitionId].parts[partId].nodeId : node.id,
      ...(partId ? { partId } : {})
    },
    selectionLabel: partId ?? 'Hero'
  };
}

function props(s: ProjectState) {
  const home = s.pages[s.site.homePageId];
  const node = home.nodes[home.rootIds[0]];
  if (node.kind !== 'instance') throw new Error('Expected a hero');
  return node.props;
}

const tools = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
const schema = (r: CanonicalModelRequest, name: string) => r.tools.find((t) => t.name === name)?.parameters;
const write = (id: string, field: string, text: string) => call(id, 'set_selected_text', { field, text });

describe('Small model selection tools', () => {
  it('gives a selected heading one text field, conceals sibling copy and makes one undoable edit', async () => {
    const env = await setup([() => [write('a', 'heading', 'Rooms with character')], () => finish('Updated the heading.')], compact);
    const before = structuredClone(props(env.session.state));
    const { result } = await env.run('Change this heading to "Rooms with character".', hero(env.session.state, 'heading'));
    const first = env.adapter.requests[0];
    expect(schema(first, 'set_selected_text')).toMatchObject({
      properties: { field: { enum: ['heading'] }, text: { type: 'string' } },
      required: ['field', 'text'],
      additionalProperties: false
    });
    expect(tools(first)).toContain('set_selected_style');
    expect(tools(first)).not.toContain('style_selected_element');
    expect(tools(first)).not.toContain('update_selected_props');
    expect(tools(first)).not.toContain('apply_operations');
    expect(first.system).not.toMatch(/update_selected_props|edit_selected_list|edit_selected_table|style_selected_element/);
    expect(first.system).toMatch(/set_selected_text/);
    expect(JSON.stringify(first.items)).toContain(before.heading);
    expect(JSON.stringify(first.items)).not.toContain(before.primaryLabel);
    expect(props(env.session.state)).toEqual({ ...before, heading: 'Rooms with character' });
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
    expect(env.session.revision).toBe(1);
  });

  it('can look up images once it asks for the hero’s other fields', async () => {
    const env = await setup(
      [() => [call('a', 'request_tools', { groups: ['selection_fields'] })], () => finish('Here are some ideas.')],
      compact
    );
    await env.run('What can we do with this hero?', hero(env.session.state));
    const menu = offeredGroups(env.adapter.requests[0].tools.find((t) => t.name === 'request_tools'));
    expect(menu).toContain('selection_fields');
    expect(menu).not.toContain('assets');
    expect(tools(env.adapter.requests[1])).toContain('search_assets');
  });

  it('refuses off-part and non-text fields even when native calls ignore their schema', async () => {
    const env = await setup(
      [
        () => [write('a', 'primaryLabel', 'A surprise')],
        () => [write('b', 'headingLevel', 'h3')],
        () => [write('c', 'heading', 'Part only')],
        () => finish('Updated the heading.')
      ],
      compact
    );
    const before = structuredClone(props(env.session.state));
    const { result } = await env.run('Edit only this heading.', hero(env.session.state, 'heading'));
    for (const req of env.adapter.requests.slice(1, 3)) expect(req.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: true });
    expect(result?.status).toBe('completed');
    expect(props(env.session.state)).toEqual({ ...before, heading: 'Part only' });
    expect(env.session.revision).toBe(1);
  });

  it('keeps ordinary text edits flat and offers links and variants only when the run asks', async () => {
    const env = await setup(
      [
        () => [write('a', 'primaryLabel', 'Book now')],
        () => [call('b', 'request_tools', { groups: ['selection_fields'] })],
        () => [call('c', 'update_selected_props', { props: { headingLevel: 'h2' } })],
        () => finish('Updated the button and heading level.')
      ],
      compact
    );
    const before = structuredClone(props(env.session.state));
    const { result } = await env.run('Rename the button and set the title to H2.', hero(env.session.state));
    const [first, , more] = env.adapter.requests;
    expect(schema(first, 'set_selected_text')).toMatchObject({
      properties: { field: { enum: expect.arrayContaining(['heading', 'primaryLabel']) } }
    });
    expect(JSON.stringify(schema(first, 'set_selected_text'))).not.toMatch(/headingLevel|primaryLink/);
    expect(JSON.stringify(schema(first, 'request_tools'))).toContain('selection_fields');
    expect(tools(first)).not.toContain('update_selected_props');
    expect(tools(more)).toContain('update_selected_props');
    expect(JSON.stringify(schema(more, 'request_tools'))).not.toContain('selection_fields');
    expect(JSON.stringify(more.items)).toContain('primaryLink');
    expect(result?.status).toBe('completed');
    expect(props(env.session.state)).toEqual({ ...before, primaryLabel: 'Book now', headingLevel: 'h2' });
  });

  it('changes one repeated title with no item IDs to copy and offers only that item on expansion', async () => {
    const env = await setup(
      [
        () => [write('a', 'items.title', 'Second card')],
        () => [call('b', 'request_tools', { groups: ['selection_fields'] })],
        () => finish('Updated the title.')
      ],
      compact
    );
    const s = env.session.state;
    const home = s.pages[s.site.homePageId];
    const grid = Object.values(home.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.features.grid'
    )!;
    const before = structuredClone(grid.props.items as ListItem[]);
    const { result } = await env.run('Change the card title to "Second card".', {
      selection: {
        owner: { kind: 'page', id: home.id },
        instancePath: [grid.id],
        itemPath: [before[1].id],
        nodeId: s.components[grid.definitionId].parts.cardTitle.nodeId,
        partId: 'cardTitle'
      },
      selectionLabel: 'Card title'
    });
    const [first, , more] = env.adapter.requests;
    expect(schema(first, 'set_selected_text')).toMatchObject({ properties: { field: { enum: ['items.title'] } } });
    expect(JSON.stringify(first.items)).toContain(before[1].title);
    expect(JSON.stringify(first.items)).not.toContain(before[0].title);
    expect(schema(more, 'edit_selected_list')).toMatchObject({
      properties: { action: { enum: ['update'] }, itemId: { enum: [before[1].id] }, fields: { properties: { title: { type: 'string' } } } }
    });
    const list = schema(more, 'edit_selected_list')?.properties as { fields: { properties: object } };
    expect(Object.keys(list.fields.properties)).toEqual(['title']);
    expect(list).not.toHaveProperty('index');
    const after = env.session.state.pages[home.id].nodes[grid.id] as InstanceNode;
    expect(after.props.items).toEqual(before.map((item, i) => (i === 1 ? { ...item, title: 'Second card' } : item)));
    expect(result?.status).toBe('completed');
    expect(env.session.revision).toBe(1);
  });

  it('keeps the words when styling and opens responsive controls on request', async () => {
    const env = await setup(
      [
        () => [call('a', 'set_selected_style', { property: 'color', value: 'red' })],
        () => [call('b', 'request_tools', { groups: ['advanced_styles'] })],
        () => [call('c', 'style_selected_element', { scope: 'phone', styles: [{ property: 'fontSize', value: '36px' }] })],
        () => finish('Changed the color and mobile size.')
      ],
      compact
    );
    const before = structuredClone(props(env.session.state));
    const { result } = await env.run('Make this red and 36px on phones.', hero(env.session.state, 'heading'));
    const [first, , more] = env.adapter.requests;
    expect(JSON.stringify(schema(first, 'request_tools'))).toContain('advanced_styles');
    expect(tools(more)).toContain('style_selected_element');
    expect(props(env.session.state)).toEqual(before);
    const s = env.session.state;
    const home = s.pages[s.site.homePageId];
    expect((home.nodes[home.rootIds[0]] as InstanceNode).overrides).toMatchObject({
      heading: { base: { color: 'red' }, phone: { fontSize: '36px' } }
    });
    expect(result?.status).toBe('completed');
  });

  it('withholds both styles in Content mode and refuses a guessed style call without changing the design', async () => {
    const env = await setup(
      [
        () => [call('a', 'set_selected_style', { property: 'color', value: 'red' })],
        () => [write('b', 'heading', 'Good design')],
        () => finish('Changed only the heading.')
      ],
      {
        ...compact,
        prepare: (s) => {
          s.manifest = { ...s.manifest, editingMode: 'content' };
        }
      }
    );
    const expected = structuredClone(env.session.state);
    props(expected).heading = 'Good design';
    await env.run('Change the heading and make it red.', hero(env.session.state, 'heading'));
    const [first, second] = env.adapter.requests;
    expect(tools(first)).not.toContain('set_selected_style');
    expect(tools(first)).not.toContain('style_selected_element');
    expect(JSON.stringify(schema(first, 'request_tools'))).not.toContain('advanced_styles');
    expect(second.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: true });
    expect(env.session.state).toEqual(expected);
  });

  it('does not offer a text mutation in Ask mode', async () => {
    const env = await setup([() => finish('It is a heading.')], compact);
    await env.run('What is that?', { ...hero(env.session.state, 'heading'), mode: 'ask' });
    expect(tools(env.adapter.requests[0])).not.toContain('set_selected_text');
    expect(JSON.stringify(schema(env.adapter.requests[0], 'request_tools'))).not.toContain('selection_fields');
  });
});
