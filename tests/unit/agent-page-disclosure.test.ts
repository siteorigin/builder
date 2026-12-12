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
  it('answers a product question before offering project checks or a question back to the author', async () => {
    const env = await setup(
      [
        () => [call('a', 'read_builder_help', { topic: 'leaving_builder' })],
        (req) => [request('b', ...menu(req))],
        () => finish('Your published site stays online.')
      ],
      compact
    );
    await env.run('Can I remove Builder?', { mode: 'ask' });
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
