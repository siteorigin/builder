import { describe, expect, it } from 'vitest';
import { compatibilitySummary, toolContractDigest } from '../../scripts/learning/compatibility';
import type { WireMessage, WireTool } from '@agent/student-wire';
import { helpToolDefinitions } from '@agent/help-tools';
import { BUILDER_TOPICS } from '@agent/builder-help';

const call = (name: string, args: Record<string, unknown>): WireMessage => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ type: 'function', id: 'call', function: { name, arguments: args } }]
});
function track(messages: WireMessage[], masked: number[] = []) {
  return {
    meta: { runId: 'run', conversationId: 'chat' },
    messages,
    toolSets: [[]] as WireTool[][],
    turns: messages.map((_, i) => ({
      messageIndex: i,
      requestIndex: i + 1,
      tools: 0,
      lossWeight: masked.includes(i) ? (0 as const) : (1 as const)
    }))
  };
}
describe('batch compatibility with the current editor', () => {
  it('checks discovery calls against the real Welcome schemas and never accepts them as editor calls', () => {
    const row = track([
      call('search_designs', { query: 'journal' }),
      call('read_design', { themeId: 'a', kitId: 'b' }),
      call('recommend_designs', { designs: [] }),
      call('read_design', { themeId: 'a', kitId: 'b', unknown: true })
    ]);
    const welcome = { ...row, meta: { ...row.meta, toolMode: 'welcome' } };
    expect(compatibilitySummary([welcome])).toMatchObject({
      compatibleCalls: 2,
      issues: [{ reason: 'invalid_arguments' }, { reason: 'ignored_field' }]
    });
    expect(compatibilitySummary([row]).compatibleCalls).toBe(0);
  });
  it('rejects editor tools even when they have valid arguments in a Welcome run', () => {
    const row = track([call('read_page', { pageId: 'home' })]);
    expect(compatibilitySummary([{ ...row, meta: { ...row.meta, toolMode: 'welcome' } }]).issues).toMatchObject([
      { reason: 'unknown_tool' }
    ]);
  });
  it('offers recent projects again while flagging former Help tools and checking their arguments', () => {
    const row = track([
      call('read_builder_help', { section: 'start' }),
      call('read_builder_help', { topic: 'pages' }),
      call('search_builder_help', { query: 'themes' }),
      call('find_projects', {}),
      call('find_projects', { query: 'Known', open: true }),
      call('find_projects', { open: 'yes' })
    ]);
    expect(compatibilitySummary([{ ...row, meta: { ...row.meta, toolMode: 'welcome' } }])).toMatchObject({
      compatibleCalls: 2,
      issues: [
        { requestIndex: 1, reason: 'unavailable_in_finder' },
        { requestIndex: 2, reason: 'invalid_arguments' },
        { requestIndex: 3, reason: 'unavailable_in_finder' },
        { requestIndex: 6, reason: 'invalid_arguments' }
      ]
    });
  });
  it('checks manual sections only on the turns where the editor offered them alongside project topics', () => {
    const available = helpToolDefinitions({ names: BUILDER_TOPICS, answer: () => '' });
    const row = track([
      call('read_builder_help', { section: 's-1' }),
      call('read_builder_help', { section: 's-1', part: 2 }),
      call('read_builder_help', { topic: 'page_navigation' }),
      call('read_builder_help', { section: 's-1', topic: 'page_navigation' }),
      call('read_builder_help', { section: 's-1', part: 0 }),
      call('read_builder_help', { section: 's-1', extra: 1 }),
      call('read_builder_help', { topic: 'page_navigation', part: 2 }),
      call('read_builder_help', { topic: 'not_a_topic' }),
      call('read_builder_help', { section: 's-1' }),
      call('read_builder_help', { section: 's-1' })
    ]);
    const topicOnly: WireTool = {
      type: 'function',
      function: {
        name: 'read_builder_help',
        description: '',
        parameters: { type: 'object', properties: { topic: { type: 'string' } } }
      }
    };
    row.toolSets = [
      available.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })),
      [topicOnly],
      []
    ];
    row.turns[8].tools = 1;
    row.turns[9].tools = 2;
    for (const toolMode of ['ask', 'site']) {
      const report = compatibilitySummary([{ ...row, meta: { ...row.meta, toolMode } }]);
      expect(report.compatibleCalls).toBe(3);
      expect(report.issues.map((r) => r.requestIndex)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    }
  });
  it('checks only supervised calls and accepts a successful recovery, including decoded containers', () => {
    const t = track(
      [
        call('missing', {}),
        call('read_page', { pageId: 'home' }),
        call('request_tools', { groups: '["components"]' }),
        { role: 'assistant', content: 'Done.' }
      ],
      [0]
    );
    const before = structuredClone(t);
    expect(compatibilitySummary([t])).toMatchObject({
      trajectories: 1,
      compatibleTrajectories: 1,
      turns: 3,
      calls: 2,
      compatibleCalls: 2,
      issues: []
    });
    expect(t).toEqual(before);
    expect(toolContractDigest()).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
  it('identifies removed tools, obsolete groups, malformed operations and fields silently stripped, without echoing argument values', () => {
    const t = track([
      call('constructor', {}),
      call('request_tools', { groups: ['obsolete'] }),
      call('apply_operations', { expectedRevision: 1, operations: [{ type: 'node.oldAction' }] }),
      call('read_page', { pageId: 'home', removed: 'test-value' })
    ]);
    const report = compatibilitySummary([t]);
    expect(report).toMatchObject({ trajectories: 1, compatibleTrajectories: 0, turns: 4, calls: 4, compatibleCalls: 0 });
    expect(report.issues.map((i) => i.reason)).toEqual(['unknown_tool', 'unknown_group', 'invalid_arguments', 'ignored_field']);
    expect(report.issues.at(-1)).toMatchObject({ requestIndex: 4, tool: 'read_page', path: 'removed' });
    expect(JSON.stringify(report)).not.toContain('test-value');
  });
});
