import { describe, expect, it } from 'vitest';
import { PROVIDER_MODELS } from '@agent/models';
import { studentModel, teacherCapabilities, TEACHER_TARGETS } from '@agent/teacher';
import { requestToolsTool } from '@agent/tool-groups';
import type { ToolDefinition } from '@agent/types';
import { EVAL_CASES } from '../../scripts/eval/cases';
import { scriptedRun, ScriptedAdapter, type ReplayProfile } from '../../scripts/eval/harness';

const tool = (name: string): ToolDefinition => ({ name, description: name, parameters: {} });

function replay(profile: ReplayProfile, id: string) {
  const { options, capabilities } = scriptedRun(profile);
  const adapter = options.adapter(
    EVAL_CASES.find((c) => c.id === id)!,
    () => {
      throw new Error('Unexpected project read');
    }
  );
  expect(adapter).toBeInstanceOf(ScriptedAdapter);
  expect(adapter.capabilities()).toEqual(capabilities);
  return async (...tools: ToolDefinition[]) => {
    const request = { model: options.model, system: '', items: [], tools, maxOutputTokens: 1000 };
    for await (const event of adapter.streamTurn(request, new AbortController().signal)) {
      if (event.type !== 'done') throw new Error(`Unexpected event ${event.type}`);
      return event.toolCalls.map((c) => [c.name, JSON.parse(c.arguments)]);
    }
    throw new Error('The script did not answer');
  };
}

describe('offline profile evaluation', () => {
  it.each(TEACHER_TARGETS)('replays %s with the same model ID and capabilities as the teacher target', (profile) => {
    const { options, capabilities } = scriptedRun(profile);
    expect(options.provider).toBe(profile === 'siteorigin' ? 'siteorigin' : 'local');
    expect(options.model).toBe(studentModel(profile));
    expect(capabilities).toEqual(teacherCapabilities(profile));
  });
  it('uses the default frontier profile and rejects unknown targets', () => {
    const { options, capabilities } = scriptedRun('frontier');
    expect(options.model).toBe(PROVIDER_MODELS.openai[0].id);
    expect(capabilities.toolSelection).toBe('progressive');
    expect(() => scriptedRun('unlisted')).toThrow('--scripted-profile');
  });
  it('requests only the groups on the menu and skips an already open group without spending a turn', async () => {
    const brand = replay('frontier', 'brand-retheme');
    const direct = await brand(tool('update_site_brand'), requestToolsTool(['checks']));
    expect(direct).toEqual([['update_site_brand', expect.objectContaining({ siteName: 'Harbour Plumbing' })]]);
    const local = replay('local-2b', 'brand-retheme');
    expect(await local(requestToolsTool(['checks', 'brand']))).toEqual([['request_tools', { groups: ['brand'] }]]);
    expect(await local(tool('update_site_brand'))).toEqual(direct);
    const page = replay('local-0.8b', 'add-services-page-nav');
    expect(await page(requestToolsTool(['assets', 'page_options']))).toEqual([['request_tools', { groups: ['page_options'] }]]);
  });
  it('makes a heading edit with the actual field tool on each menu', async () => {
    const text = 'Calm rooms, clear plans';
    expect(await replay('local-0.8b', 'copy-edit-hero-heading')(tool('set_selected_text'))).toEqual([
      ['set_selected_text', { field: 'heading', text }]
    ]);
    expect(await replay('siteorigin', 'copy-edit-hero-heading')(tool('update_selected_props'))).toEqual([
      ['update_selected_props', { props: { heading: text } }]
    ]);
  });
});
