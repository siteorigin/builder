import { describe, expect, it } from 'vitest';
import { offeredGroups } from '@agent/tool-groups';
import { upsertToolSchema } from '@agent/macros';
import type { CanonicalModelRequest } from '@agent/types';
import { call, finish, pageAtRoute, setup, useTempDirs } from './helpers/agent-harness';
import { finishHint } from '@agent/constrained';
import { MUTATING_TOOLS } from '@agent/tools';

useTempDirs();

const compact = { capabilities: { toolSelection: 'compact', toolCalling: 'constrained-json', contextWindowTokens: 32_768 } } as const;
const name = 'upsert_page_with_sections';
const menu = (req: CanonicalModelRequest) => offeredGroups(req.tools.find((t) => t.name === 'request_tools'));
type Section = { properties: { componentId: { enum: string[] }; props: { properties: Record<string, unknown> } } };
const fields = (req: CanonicalModelRequest) =>
  req.tools.find((t) => t.name === name)!.parameters.properties as {
    sections: { items: { oneOf: Section[] } };
  };
const request = (id: string, ...groups: string[]) => call(id, 'request_tools', { groups });
const services = {
  slug: 'services',
  title: 'Services',
  sections: [
    { componentId: 'intro.page', props: { heading: 'What we do', lead: 'Three clear services.' } },
    { componentId: 'cta.banner', props: { heading: 'Contact us', primaryLabel: 'Call us', primaryLink: '/contact/' } }
  ]
};

describe('Page tools for compact models', () => {
  it('gives the native student page settings and source instructions only with their tools', async () => {
    const env = await setup(
      [() => [request('a', 'page_options')], () => [request('b', 'component_source')], () => finish('Here are the choices.')],
      {
        capabilities: { toolSelection: 'compact', toolCalling: 'native', contextWindowTokens: 262_144, prompt: 'minimal' },
        codeEnabled: true
      }
    );
    await env.run('What sections would fit?', { scope: 'site' });
    const [first, options, source] = env.adapter.requests;
    const names = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
    expect(first.system).toContain('page_options');
    expect(first.system).not.toContain('samplePrices');
    expect(first.system).not.toContain('removeOtherSections');
    expect(menu(first)).toContain('component_source');
    expect(names(first)).not.toContain('apply_source_patch');
    expect(options.system).not.toContain('page_options');
    expect(options.system).toContain('samplePrices');
    expect(options.system).toContain('Mark each example visibly as a sample on the page');
    expect(fields(options)).toHaveProperty('samplePrices');
    expect(names(source)).toEqual(expect.arrayContaining(['read_source', 'apply_source_patch']));
    expect(names(source)).not.toContain('upsert_managed_component');
    expect(menu(source)).toContain('components');
  });

  it.each(['native', 'constrained-json'] as const)(
    'starts a %s page with its content, then reveals only the requested domain',
    async (toolCalling) => {
      const env = await setup(
        [
          () => [request('a', 'seo')],
          () => [request('b', 'checks', 'assets')],
          () => [request('c', 'structure')],
          () => [request('d', 'page_manage')],
          () => finish('Voici les options.')
        ],
        { capabilities: { ...compact.capabilities, toolCalling, prompt: toolCalling === 'native' ? 'minimal' : 'full' } }
      );
      await env.run('Présentez ce que nous faisons.', { scope: 'page' });
      const [first, seo, review, structure, settings] = env.adapter.requests;
      const names = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
      expect(names(first)).toContain(name);
      expect(names(first)).toContain('read_page');
      expect(names(first).length).toBeLessThanOrEqual(7);
      expect(menu(first)).toEqual(expect.arrayContaining(['checks', 'assets', 'structure', 'page_manage', 'seo']));
      for (const deferred of ['update_page_seo', 'validate_project', 'inspect_layout', 'search_assets', 'apply_operations'])
        expect(names(first)).not.toContain(deferred);
      expect(names(seo)).toContain('update_page_seo');
      expect(names(seo)).not.toContain('validate_project');
      expect(names(review)).toEqual(expect.arrayContaining(['validate_project', 'inspect_layout', 'search_assets']));
      expect(names(review)).not.toContain('apply_operations');
      const ops = (r: CanonicalModelRequest) => JSON.stringify(r.tools.find((t) => t.name === 'apply_operations')?.parameters);
      expect(ops(structure)).toContain('node.move');
      expect(ops(structure)).not.toContain('page.update');
      expect(ops(settings)).toContain('page.update');
      expect(ops(settings)).not.toContain('page.remove');
      expect(env.session.revision).toBe(0);
    }
  );

  it('keeps site creation, theme discovery and clarification close, without a page’s movement operations', async () => {
    const env = await setup([() => [request('a', 'checks', 'assets')], () => finish('Ready.')], compact);
    await env.run('Compose a page.');
    const [first, more] = env.adapter.requests;
    const names = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
    expect(names(first).sort()).toEqual(
      [name, 'read_project', 'read_page', 'read_component', 'search_components', 'request_clarification', 'request_tools'].sort()
    );
    expect(names(more)).toEqual(expect.arrayContaining(['search_assets', 'inspect_layout', 'validate_project', 'inspect_element']));
    expect(menu(first)).not.toContain('structure');
  });
  it('answers a product question before offering project checks or a question back to the author', async () => {
    const env = await setup(
      [
        () => [call('a', 'read_builder_help', { topic: 'leaving_builder' })],
        (req) => [request('b', ...menu(req))],
        () => finish('Your published site stays online.')
      ],
      compact
    );
    await env.run('Can I remove SiteOrigin Studio?', { mode: 'ask' });
    const [first, answer, more] = env.adapter.requests;
    const names = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
    expect(names(first)).toContain('read_builder_help');
    expect(names(first)).not.toContain('request_clarification');
    expect(names(first)).not.toContain('read_project');
    expect(finishHint(answer.items.at(-1))).toContain('"tool":"finish"');
    expect(names(more)).toEqual(
      expect.arrayContaining(['read_project', 'read_component', 'request_clarification', 'search_assets', 'audit_seo', 'inspect_layout'])
    );
    expect(names(more).filter((n) => MUTATING_TOOLS.has(n as never))).toEqual([]);
    expect(env.session.revision).toBe(0);
  });
  it('starts with relevant sections and reveals fields and the full section grammar independently', async () => {
    const env = await setup(
      [() => [request('a', 'page_options')], () => [request('b', 'section_details')], () => finish('Voici les options.')],
      compact
    );
    await env.run('Comment présenter les services avec un appel à l’action ?');
    const [first, options, more] = env.adapter.requests;
    expect(menu(first)).toEqual(expect.arrayContaining(['section_details', 'page_options']));
    expect(Object.keys(fields(first))).toEqual(['slug', 'title', 'sections']);
    expect(first.system).toContain('section_details');
    expect(first.system).toContain('page_options');
    const choices = fields(first).sections.items.oneOf;
    expect(choices.length).toBeLessThanOrEqual(8);
    expect(choices.map((s) => s.properties.componentId.enum[0])).toContain('hero.split');
    expect(choices.some((s) => s.properties.props.properties.image)).toBe(false);
    expect(choices.find((s) => s.properties.componentId.enum[0] === 'cta.banner')?.properties.props.properties.primaryLink).toMatchObject({
      enum: expect.arrayContaining(['/contact/', '/about/'])
    });
    expect(fields(options)).toHaveProperty('addToHeaderNav');
    expect(fields(options)).toHaveProperty('draft');
    expect(fields(options).sections.items.oneOf).toEqual(choices);
    expect(menu(options)).not.toContain('page_options');
    expect(menu(options)).toContain('section_details');
    expect(fields(more).sections.items.oneOf.length).toBeGreaterThan(choices.length);
    expect(fields(more).sections.items.oneOf.some((s) => s.properties.props.properties.image)).toBe(true);
    expect(fields(more)).toEqual(upsertToolSchema(env.session.state, undefined, true, false, false).properties);
    expect(menu(more)).not.toContain('section_details');
  });

  it('requires disclosure before accepting a guessed page setting', async () => {
    const build = (id: string) => call(id, name, { ...services, draft: true });
    const env = await setup(
      [() => [build('hidden')], () => [request('open', 'page_options')], () => [build('shown')], () => finish('I saved a draft.')],
      compact
    );
    await env.run('Save Services as a new draft.');
    expect(env.adapter.requests[1].items.at(-1)).toMatchObject({
      kind: 'tool_result',
      isError: true,
      content: expect.stringContaining('page_options')
    });
    expect(env.adapter.requests[3]?.items.at(-1)).toMatchObject({ kind: 'tool_result', isError: false });
    expect(pageAtRoute(env.session.state, '/services/')?.draft).toBe(true);
    expect(env.session.revision).toBe(1);
  });

  it('acknowledges an identical confirmed page retry without writing a second time', async () => {
    const env = await setup(
      [() => [call('first', name, services)], () => [call('again', name, services)], () => finish('Services added.')],
      compact
    );
    const { result } = await env.run('Add a Services page.');
    expect(env.adapter.requests[1].items.at(-1)).toMatchObject({ kind: 'tool_result', isError: false });
    expect(env.adapter.requests[2].items.at(-1)).toMatchObject({
      kind: 'tool_result',
      isError: false,
      content: expect.stringContaining('alreadyApplied')
    });
    expect(pageAtRoute(env.session.state, '/services/')?.rootIds).toHaveLength(2);
    expect(env.session.revision).toBe(1);
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
  });
});
