import { describe, expect, it } from 'vitest';
import { modelProfile } from '@agent/models';
import { siteTheme } from '@catalogue/index';
import { builderHelp, inlineBuilderHelp } from '@agent/builder-help';
import { offeredGroups, type ToolGroup } from '@agent/tool-groups';
import { asksToManagePages, MUTATING_TOOLS, toolDefinitions, toolsForRun } from '@agent/tools';
import type { CanonicalModelRequest, ModelCapabilities, ToolDefinition } from '@agent/types';
import type { ProjectState } from '@shared/types';
import { call, calls, finish, setup, useTempDirs } from './helpers/agent-harness';

useTempDirs();

const capabilities: Partial<ModelCapabilities> = { toolSelection: 'progressive', contextWindowTokens: 400_000 };
const frontier = { capabilities, codeEnabled: true };
const group = (id: string, ...groups: ToolGroup[]) => call(id, 'request_tools', { groups });
const names = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
const menu = (r: CanonicalModelRequest) => offeredGroups(r.tools.find((t) => t.name === 'request_tools'));
function operations(tools: ToolDefinition[]) {
  type Branch = { properties: { type: { const: string } } };
  const params = tools.find((t) => t.name === 'apply_operations')?.parameters;
  if (!params) return [];
  const { items } = (params.properties as { operations: { items: Branch & { oneOf?: Branch[]; anyOf?: Branch[] } } }).operations;
  return (items.oneOf ?? items.anyOf ?? [items]).map((b) => b.properties.type.const).sort();
}
function selection(state: ProjectState, part?: string) {
  const home = state.pages[state.site.homePageId];
  const n = home.nodes[home.rootIds[0]];
  if (n.kind !== 'instance') throw new Error('Expected hero');
  return {
    selection: {
      owner: { kind: 'page' as const, id: home.id },
      nodeId: part ? state.components[n.definitionId].parts[part].nodeId : n.id,
      instancePath: part ? [n.id] : [],
      ...(part ? { partId: part } : {})
    },
    selectionLabel: part ?? 'Split hero'
  };
}

describe('Native student component tools', () => {
  const options = {
    capabilities: { toolCalling: 'native', toolSelection: 'compact', prompt: 'minimal', contextWindowTokens: 262_144 }
  } as const;
  const create = 'upsert_managed_component';
  const params = (req: CanonicalModelRequest) => req.tools.find((tool) => tool.name === create)!.parameters.properties;
  const design = {
    name: 'Studio notice',
    nodes: [
      { kind: 'element', id: 'box', tag: 'div', children: ['title', 'notes'] },
      { kind: 'text', id: 'title', tag: 'h2', text: 'Studio opening times' },
      { kind: 'slot', id: 'notes', slot: 'notes' }
    ],
    slots: [{ name: 'notes', label: 'Notes', primitives: ['text', 'link'], max: 2 }]
  };

  it.each([true, false])(
    'keeps whole-component creation small and makes each additional operation reachable (Developer mode %s)',
    async (codeEnabled) => {
      const env = await setup(
        [
          () => [group('a', 'advanced_styles')],
          () => [group('b', 'structure', 'components')],
          () => [group('c', 'checks', 'assets', ...(codeEnabled ? ['component_source' as const] : []))],
          () => finish('Here are some ideas.')
        ],
        { ...options, codeEnabled }
      );
      await env.run('What would a new component look like?', { task: 'component' });
      const [first, style, structure, last] = env.adapter.requests;
      expect(JSON.stringify(first.tools).length).toBeLessThan(24000);
      expect(names(first)).toEqual(expect.arrayContaining([create, 'inspect_component', 'read_component', 'request_tools']));
      expect(names(first)).not.toContain('apply_operations');
      expect(names(first)).not.toContain('read_source');
      expect(names(first)).not.toContain('read_page');
      expect(names(first)).not.toContain('read_project');
      expect(menu(first)).toEqual(
        expect.arrayContaining(['component_details', 'components', 'checks', 'assets', 'advanced_styles', 'structure'])
      );
      expect(menu(first).includes('component_source')).toBe(codeEnabled);
      expect(menu(first)).not.toContain('shop');
      expect(menu(first)).not.toContain('page_options');
      expect(params(first)).toHaveProperty('parts');
      expect(params(first)).not.toHaveProperty('definitionId');
      expect(params(first)).not.toHaveProperty('slots');
      expect(operations(style.tools)).toContain('node.setStyle');
      expect(operations(style.tools)).not.toContain('node.insert');
      expect(operations(structure.tools)).toContain('node.insert');
      expect(operations(structure.tools)).toContain('component.setVariant');
      expect(operations(structure.tools).includes('component.createCode')).toBe(codeEnabled);
      expect(names(last).includes('read_source')).toBe(codeEnabled);
      expect(names(last)).toEqual(expect.arrayContaining(['validate_project', 'search_assets', 'read_project', 'read_page']));
      expect(menu(last)).not.toContain('checks');
      expect(menu(last)).toContain('component_details');
    }
  );

  it('opens nested design fields separately from component creation on a site', async () => {
    const env = await setup(
      [() => [group('a', 'components')], () => [group('b', 'component_details')], () => finish('Here are the choices.')],
      options
    );
    await env.run('Which designs are available?', { scope: 'site' });
    const [first, basic, full] = env.adapter.requests;
    expect(menu(first)).not.toContain('component_details');
    expect(names(first)).not.toContain(create);
    expect(menu(basic)).toContain('component_details');
    expect(params(basic)).not.toHaveProperty('variantAxes');
    const component = basic.tools.find((t) => t.name === create)!;
    for (const text of [component.description, component.brief]) {
      expect(text).toMatch(/layout.+stack.+row.+grid/);
      expect(text).toContain('marginBlockStart');
      expect(text).toContain('defaults');
    }
    expect(component.description).toContain('rejected component call');
    expect(params(full)).toHaveProperty('variantAxes');
    expect(params(full)).toHaveProperty('definitionId');
    expect(menu(full)).not.toContain('component_details');
    expect(names(full)).not.toContain('read_source');
  });

  it('only applies a slotted design after its group opens, even on a repair in the turn that requests it', async () => {
    const env = await setup(
      [
        () => [call('guess', create, design)],
        () => [calls(['more', 'request_tools', { groups: ['component_details'] }], ['retry', create, { name: design.name, repair: true }])],
        () => [call('ready', create, design)],
        () => finish('Added the notice.')
      ],
      options
    );
    const { result } = await env.run('Create a notice with room for notes.', { task: 'component' });
    const [first, hidden, opened, done] = env.adapter.requests;
    for (const request of [hidden, opened]) {
      expect(request.items.at(-1)).toMatchObject({
        kind: 'tool_result',
        isError: true,
        content: expect.stringContaining('component_details')
      });
    }
    expect(params(first)).not.toHaveProperty('slots');
    expect(params(hidden)).not.toHaveProperty('slots');
    expect(params(opened)).toHaveProperty('slots');
    expect(done.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: false });
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
    expect(Object.values(env.session.state.components).filter((d) => d.name === design.name)).toHaveLength(1);
    expect(env.session.revision).toBe(1);
  });
});

describe('Frontier tool disclosure', () => {
  it('uses progressive tools on both frontier providers', () => {
    for (const provider of ['openai', 'anthropic'] as const)
      expect(modelProfile(provider)).toEqual({ prompt: 'full', toolSelection: 'progressive' });
  });

  it('starts a heading edit with its own tools, keeps the full styles one request away and avoids unrelated instructions', async () => {
    const env = await setup(
      [
        () => [group('a', 'advanced_styles')],
        () => [call('b', 'update_selected_props', { props: { heading: 'Simply beautiful' } })],
        () => finish('Changed the heading.')
      ],
      frontier
    );
    const { result } = await env.run('Change this to "Simply beautiful".', selection(env.session.state, 'heading'));
    const [first, more] = env.adapter.requests;
    expect(names(first)).toEqual(
      expect.arrayContaining(['update_selected_props', 'style_selected_element', 'request_wider_scope', 'request_tools'])
    );
    expect(names(first)).toHaveLength(new Set(names(first)).size);
    expect(names(first).length).toBeLessThanOrEqual(7);
    expect(names(first).join(' ')).not.toMatch(/apply_operations|step_history|read_source|audit_|inspect_layout|upsert_/);
    expect(menu(first)).toContain('advanced_styles');
    expect(menu(first)).not.toContain('structure');
    expect(menu(first)).toContain('selection_fields');
    expect(menu(first)).not.toContain('site_settings');
    expect(first.system).not.toMatch(/update_site_brand|edit_selected_list|node\.insert|component\.createCode|upsert_page_with_sections/);
    expect(first.system.length).toBeLessThan(3600);
    expect(first.system).toContain('Label missing facts on the page');
    expect(first.system).toContain('only for pages and widths verified after the last relevant edit');
    expect(first.system).toContain('report remaining warnings accurately');
    expect(first.system).toContain('These edits stay in the project. Never claim they are live on the web.');
    expect(first.system).toContain('Omit internal IDs, token keys and tool names unless asked.');
    expect(JSON.stringify(first.tools).length).toBeLessThan(17500);
    expect(menu(more)).not.toContain('advanced_styles');
    expect(operations(more.tools)).toEqual(['node.resetStyles', 'node.setHoverPreset', 'node.setStyle']);
    expect(JSON.stringify(more.tools.find((t) => t.name === 'style_selected_element')?.parameters)).toContain('backdropBlur');
    expect(result?.status).toBe('completed');
  });

  it('keeps edits to a single bound word field inside its part even with the whole menu open', async () => {
    const env = await setup([(req) => [group('more', ...menu(req))], () => finish('Here are some ideas.')], frontier);
    await env.run('What would you improve?', selection(env.session.state, 'heading'));
    const more = env.adapter.requests[1];
    expect(names(more)).not.toContain('apply_source_patch');
    expect(operations(more.tools)).toEqual([
      'instance.resetProp',
      'instance.setProp',
      'node.resetStyles',
      'node.setHoverPreset',
      'node.setStyle'
    ]);
  });

  it('keeps existing source separate from creating and designing a component', async () => {
    for (const codeEnabled of [false, true]) {
      const env = await setup(
        [
          () => [group('new', 'components')],
          (req) => (menu(req).includes('component_source') ? [group('existing', 'component_source')] : finish('Here are my ideas.')),
          () => finish('Here are my ideas.')
        ],
        { ...frontier, codeEnabled }
      );
      await env.run('What would fit here?', { scope: 'site' });
      const [, create, edit] = env.adapter.requests;
      expect(names(create)).toContain('upsert_managed_component');
      expect(names(create)).not.toContain('read_source');
      expect(names(create)).not.toContain('apply_source_patch');
      expect(menu(create).includes('component_source')).toBe(codeEnabled);
      if (codeEnabled) {
        expect(names(edit)).toEqual(expect.arrayContaining(['read_source', 'apply_source_patch']));
        expect(menu(edit)).not.toContain('component_source');
      } else expect(edit).toBeUndefined();
    }
  });

  it('checks new pages on both phone and desktop after the last edit, before and after disclosing the checks', async () => {
    const env = await setup([() => [group('verify', 'checks')], () => finish('Ready.')], frontier);
    await env.run('Create a page.', { scope: 'site' });
    const [first, opened] = env.adapter.requests;
    expect(names(first)).not.toContain('inspect_layout');
    expect(first.system).toMatch(/new page.*request the checks group.*phone and desktop/);
    expect(names(opened)).toContain('inspect_layout');
    expect(opened.system).toMatch(/inspect_layout.*last layout edit.*phone and desktop/);
    for (const request of [first, opened]) expect(request.system).toContain('every requested width');
  });

  it('makes all authorized site tools and operations reachable, including with Developer mode off', async () => {
    for (const codeEnabled of [false, true]) {
      const env = await setup(
        [
          (req) => [group('more', ...menu(req))],
          // A site without a collection can name new entries and layouts once it has the tool to define one.
          (req) => [group('new-collections', ...menu(req))],
          () => finish('Here are some suggestions.')
        ],
        {
          ...frontier,
          codeEnabled
        }
      );
      await env.run('What would you improve?', { scope: 'site' });
      const [first, withSchema, more] = env.adapter.requests;
      expect(menu(withSchema).sort()).toEqual(['collection_entries', 'collection_layouts']);
      expect(names(first)).toEqual(
        expect.arrayContaining([
          'read_project',
          'read_page',
          'read_component',
          'apply_operations',
          'upsert_page_with_sections',
          'request_tools'
        ])
      );
      expect(names(first).join(' ')).not.toMatch(
        /audit_|define_collection|upsert_managed_component|edit_collection_layout|update_site_brand|step_history|apply_source_patch/
      );
      expect(first.system.length).toBeLessThan(6000);
      expect(operations(first.tools)).toContain('instance.setProp');
      expect(operations(first.tools)).not.toContain('node.insert');
      expect(menu(first)).toEqual(
        expect.arrayContaining([
          'brand',
          'components',
          'structure',
          'advanced_styles',
          'page_manage',
          'seo',
          'site_settings',
          'assets',
          'section_details'
        ])
      );
      const reference = toolsForRun({
        state: env.session.state,
        selection: null,
        capabilities: { toolCalling: 'native', contextWindowTokens: 400_000 },
        codeEnabled,
        definitionOps: true
      });
      expect(names(more)).toEqual(expect.arrayContaining(reference.tools.map((t) => t.name)));
      expect(operations(more.tools)).toEqual(operations(toolDefinitions({ codeEnabled, definitionOps: true })));
      expect(names(more).includes('apply_source_patch')).toBe(codeEnabled);
      expect(menu(more)).toEqual([]);
      expect(more.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: false });
    }
  });

  it('separates a page action from a change on that page', () => {
    for (const text of ['Rename the Services page', 'Reorder pages', 'Set About as the homepage', 'Switch the home page to About'])
      expect(asksToManagePages(text), text).toBe(true);
    for (const text of [
      'Make the heading bigger on the home page',
      'Delete this image from the page',
      'Fix copy for the Services page',
      'Set the home page title',
      'Set the heading on the home page to Welcome'
    ])
      expect(asksToManagePages(text), text).toBe(false);
  });

  it('keeps page management and bulk replacement out of an edit to the home page search description', async () => {
    const env = await setup([() => [group('more', 'find_replace', 'page_manage')], () => finish('Here are some suggestions.')], frontier);
    await env.run('Improve the home page search title and search description.', { scope: 'site' });
    const [first, more] = env.adapter.requests;
    expect(names(first)).toContain('update_page_seo');
    expect(names(first).join(' ')).not.toMatch(/replace_site_text|search_site_content|manage_pages|delete_page/);
    expect(operations(first.tools).join(' ')).not.toMatch(/page\.setHome|page\.reorder/);
    expect(menu(first)).toEqual(expect.arrayContaining(['find_replace', 'page_manage']));
    expect(names(more)).toEqual(expect.arrayContaining(['replace_site_text', 'search_site_content']));
    expect(operations(more.tools)).toEqual(expect.arrayContaining(['page.setHome', 'page.reorder']));
  });

  it('still opens the requested groups for a homepage switch and a separate search for words', async () => {
    const env = await setup([() => finish('Here are the choices.')], frontier);
    await env.run('Make About the home page. Search for “limited offer” and change the search title.', { scope: 'site' });
    const [first] = env.adapter.requests;
    expect(names(first)).toEqual(expect.arrayContaining(['search_site_content', 'update_page_seo']));
    expect(operations(first.tools)).toEqual(expect.arrayContaining(['page.setHome', 'page.reorder']));
  });

  it('never opens unrelated operations when a single domain is requested, even for a request in another language', async () => {
    const env = await setup(
      [() => [group('a', 'advanced_styles')], () => [group('b', 'structure')], () => finish('Voici mes suggestions.')],
      frontier
    );
    await env.run('Que changeriez-vous ici ?', { scope: 'page' });
    const [first, style, tree] = env.adapter.requests;
    expect(operations(first.tools)).not.toContain('node.setStyle');
    expect(operations(style.tools)).toContain('node.setStyle');
    expect(operations(style.tools)).not.toContain('node.insert');
    expect(operations(tree.tools)).toEqual(expect.arrayContaining(['node.insert', 'node.setStyle']));
    for (const r of env.adapter.requests) {
      expect(operations(r.tools).join(' ')).not.toMatch(/site\.update|component\.createCode|asset\.remove|page\.create/);
      expect(names(r)).not.toContain('update_site_brand');
      expect(menu(r)).not.toContain('site_settings');
    }
  });

  it('rejects a guessed operation until the next step after disclosure, then applies the identical batch', async () => {
    const batch = (s: ProjectState) => ({
      expectedRevision: 0,
      scope: { kind: 'site', targetIds: [] },
      operations: [
        {
          type: 'node.rename',
          owner: { kind: 'page', id: s.site.homePageId },
          nodeId: s.pages[s.site.homePageId].rootIds[0],
          name: 'Introduction'
        }
      ]
    });
    const env = await setup(
      [
        () => [calls(['a', 'request_tools', { groups: ['structure'] }], ['b', 'apply_operations', batch(env.session.state)])],
        () => [call('c', 'apply_operations', batch(env.session.state))],
        () => finish('Renamed the first layer.')
      ],
      frontier
    );
    const { result } = await env.run('Use Introduction as its label.', { scope: 'site' });
    const last = env.adapter.requests[1].items.at(-1);
    expect(last).toMatchObject({ kind: 'tool_result', isError: true });
    if (last?.kind === 'tool_result') expect(last.content).toMatch(/request_tools.*structure/);
    expect(env.session.revision).toBe(1);
    expect(result?.status).toBe('completed');
  });

  it('keeps editor instructions on demand and answers about the actual project theme', async () => {
    const env = await setup(
      [
        () => [call('a', 'read_builder_help', { topic: 'themes_and_styles' })],
        () => [call('b', 'read_builder_help', { topic: 'responsive_preview' })],
        () => finish('Open Site styles for the shared colors. Choose Phone to edit the small-screen value.')
      ],
      frontier
    );
    await env.run('How do I change shared colors and check the phone layout?', { mode: 'ask' });
    const state = env.session.state;
    const [first, theme, phone] = env.adapter.requests;
    const help = first.tools.find((t) => t.name === 'read_builder_help')!;
    const topics = (help.parameters.properties as { topic: { enum: string[] } }).topic.enum;
    const lookup = [
      'assistant_scope',
      'ai_models',
      'page_navigation',
      'themes_and_styles',
      'reusable_components',
      'responsive_preview',
      'version_history',
      'chats_and_branches',
      'design_variations'
    ] as const;
    expect(topics).toEqual(expect.arrayContaining([...lookup]));
    const answer = (req: CanonicalModelRequest) => {
      const item = req.items.at(-1);
      if (item?.kind !== 'tool_result' || item.isError) throw new Error('Expected an answer from SiteOrigin Studio');
      return JSON.parse(item.content).answer as string;
    };
    expect(answer(theme)).toContain(siteTheme(state).name);
    expect(answer(theme)).toContain('Change theme');
    expect(answer(phone)).toContain('All sizes');
    expect(answer(phone)).not.toContain('Change theme');
    expect(builderHelp(state, 'ai_models')).toContain('On this computer only');
    expect(builderHelp(state, 'ai_models')).toContain('pauses if the model unloads');
    for (const topic of lookup) {
      const text = builderHelp(state, topic);
      expect(text.length).toBeLessThan(650);
      expect(first.system).not.toContain(text);
      expect(inlineBuilderHelp(state, false)).not.toContain(text);
    }
    expect(env.session.revision).toBe(0);
  });

  it('answers how to try a design with the visible branch controls, without editing or requiring a restore', async () => {
    const env = await setup(
      [
        () => [call('a', 'read_builder_help', { topic: 'chats_and_branches' })],
        () => [call('b', 'read_builder_help', { topic: 'design_variations' })],
        () => finish('Choose Branch and then Compare designs. Click the parent name after From to go back.')
      ],
      frontier
    );
    await env.run('Does New make a copy? How do I try a second design and get back?', { mode: 'ask' });
    const replies = env.adapter.requests.slice(1).map((request) => {
      const result = request.items.at(-1);
      if (result?.kind !== 'tool_result' || result.isError) throw new Error('Expected SiteOrigin Studio help');
      return JSON.parse(result.content).answer as string;
    });
    expect(replies).toHaveLength(2);
    for (const text of replies) {
      expect(text).toMatch(/New .*same design/);
      expect(text).toContain('Branch');
      expect(text).toContain('From');
      expect(text).not.toContain('Fork from here');
    }
    for (const name of ['/new', '/branch', '/chats', 'Draft', 'Hand off']) expect(replies[0]).toContain(name);
    for (const name of ['/compare', 'Compare designs', 'Choose changes', 'Promote', 'Escape']) expect(replies[1]).toContain(name);
    expect(replies[1]).toContain('Compare all directions sends one request per untried card');
    expect(replies[1]).toContain('without new requests');
    expect(replies[1]).toContain('Choose changes for the design on the canvas');
    expect(replies[1]).toContain('In More actions, Promote applies the whole design to the original');
    expect(builderHelp(env.session.state, 'assistant_scope')).toContain('Chat guide');
    expect(builderHelp(env.session.state, 'version_history')).toContain('Open original chat');
    expect(env.session.revision).toBe(0);
  });

  it('can disclose audits in Ask mode without ever offering mutations', async () => {
    const env = await setup([(req) => [group('a', ...menu(req))], () => finish('Here are my suggestions.')], frontier);
    await env.run('What should I check?', { mode: 'ask' });
    const [first, more] = env.adapter.requests;
    expect(names(first)).not.toContain('audit_seo');
    expect(names(first)).not.toContain('audit_performance');
    expect(names(more)).toEqual(expect.arrayContaining(['audit_seo', 'audit_performance', 'inspect_layout', 'validate_project']));
    for (const req of [first, more]) expect(names(req).filter((n) => MUTATING_TOOLS.has(n as never))).toEqual([]);
    expect(first.system).toMatch(/read.only/i);
    expect(first.system).toContain('Omit internal IDs, token keys and tool names unless asked.');
    for (const step of [first, more]) expect(step.system).not.toMatch(/after structural edits|successful edit|after layout edits/);
  });

  it.each([
    ['progressive', 'full'],
    ['progressive', 'minimal'],
    ['compact', 'full']
  ] as const)('looks up one SiteOrigin Studio topic on demand for %s questions with a %s prompt', async (toolSelection, prompt) => {
    const env = await setup(
      [
        () => [call('read', 'read_builder_help', { topic: 'sharing' })],
        () => [call('next', 'read_builder_help', { topic: 'exports' })],
        () => finish('A review sheet is a read-only set of pictures.')
      ],
      { capabilities: { ...capabilities, toolSelection, prompt } }
    );
    await env.run('How do review sheets work? Can I share a site without drafts?', { mode: 'ask' });
    const [first, sharing, exported] = env.adapter.requests;
    expect(names(first)).toContain('read_builder_help');
    expect(first.system).toContain('read_builder_help');
    expect(first.system).not.toMatch(/static, read-only set|Published content only|collection-scoped visitor search/);
    const answer = (req: CanonicalModelRequest) => {
      const last = req.items.at(-1);
      expect(last).toMatchObject({ kind: 'tool_result', isError: false });
      return last?.kind === 'tool_result' ? last.content : '';
    };
    expect(answer(sharing)).toMatch(/static, read-only set/);
    expect(answer(sharing)).not.toContain('Published content only');
    expect(answer(exported)).toMatch(/Published content only/);
    expect(answer(exported)).not.toContain('static, read-only set');
    expect(env.session.revision).toBe(0);
  });
});
