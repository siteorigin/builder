import { describe, expect, it } from 'vitest';
import type { WireMessage } from '@agent/student-wire';
import { componentDesignTrace } from '../../scripts/learning/references';

const call = (name: string, id: string, args: Record<string, unknown> = {}): WireMessage => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id, type: 'function', function: { name, arguments: args } }]
});
const result = (id: string, data: Record<string, unknown>): WireMessage => ({
  role: 'tool',
  tool_call_id: id,
  content: JSON.stringify({ ok: true, ...data })
});
const files = ['siteorigin/tokens.json', 'siteorigin/pages/home.json', 'siteorigin/components/proj.cards/component.json'];
const read = call('read_component', 'r', { definitionId: 'proj.cards', structure: true, placement: 'n1' });
const reference = result('r', {
  definitionId: 'proj.cards',
  owner: 'project',
  structure: {
    placement: { nodeId: 'n1', owner: { kind: 'page', id: 'home' }, styleOverrides: { root: { base: { paddingBlock: '3rem' } } } }
  }
});
const ask = call('consult_frontier', 'q', { files });
const answer = result('q', { answer: 'Advice.' });
const create = call('upsert_managed_component', 'new', { name: 'Process' });
const built = result('new', { definitionId: 'proj.process' });
const inspect = call('inspect_component', 'check', { definitionId: 'proj.process' });
const checked = result('check', { definitionId: 'proj.process', cases: ['defaults', 'long text'] });
const trace = (messages: WireMessage[]) =>
  componentDesignTrace({
    messages,
    turns: messages.flatMap((m, i) => (m.role === 'assistant' ? [{ messageIndex: i, requestIndex: i + 1 }] : [])),
    meta: { source: { consultations: [{ parentRequestIndex: 3, toolCallId: 'q' }] } }
  });
describe('observations about first component designs in a batch', () => {
  it('links the specific placement read before the call to the files actually requested, creation and inspection', () => {
    const t = trace([read, reference, ask, answer, create, built, inspect, checked]);
    expect(t).toMatchObject({
      consultedBeforeBuild: true,
      receivedBeforeBuild: true,
      tokensSent: true,
      references: [{ definitionId: 'proj.cards', project: true, placement: 'n1', overrides: true, definitionSent: true, pageSent: true }],
      created: ['proj.process'],
      inspected: ['proj.process']
    });
  });
  it('can link a definition-only structure read to the customised placement in a page the teacher read before advising', () => {
    const reads = call('read_component', 'r', { definitionId: 'proj.cards', structure: true });
    if (reads.role !== 'assistant' || !reads.tool_calls) throw new Error('Missing read');
    reads.tool_calls.push({ id: 'p', type: 'function', function: { name: 'read_page', arguments: { pageId: 'home' } } });
    const definition = result('r', { definitionId: 'proj.cards', owner: 'project', structure: {} });
    const home = {
      id: 'home',
      sections: [{ definitionId: 'proj.cards', id: 'n1', styleOverrides: { root: { base: { padding: '3rem' } } } }]
    };
    const run = (data: Record<string, unknown>) =>
      componentDesignTrace({
        messages: [reads, definition, result('p', data), ask, answer, call('read_page', 'late'), result('late', home), create, built],
        turns: [0, 3, 5, 7].map((messageIndex) => ({ messageIndex, requestIndex: messageIndex + 1 })),
        meta: { source: { consultations: [{ parentRequestIndex: 4, toolCallId: 'q' }] } }
      })?.references[0];
    expect(run(home)).toMatchObject({
      placement: null,
      pageSent: true,
      pagesRead: [{ pageId: 'home', nodeId: 'n1', overrides: true, pageSent: true }]
    });
    expect(run({ ...home, ok: false })).toMatchObject({ pageSent: false, pagesRead: [] });
    expect(run({ ...home, id: 'wrong' })).toMatchObject({ pageSent: false, pagesRead: [] });
    expect(run({ ...home, sections: [{ id: 'n1', definitionId: 'theme.cards' }] })).toMatchObject({ pageSent: false, pagesRead: [] });
  });
  it('links a targeted page read only to its returned page, node and project definition', () => {
    const reads = call('read_component', 'r', { definitionId: 'proj.cards', structure: true });
    if (reads.role !== 'assistant' || !reads.tool_calls) throw new Error('Missing read');
    reads.tool_calls.push({
      id: 'p',
      type: 'function',
      function: { name: 'read_page', arguments: { pageId: 'home', nodeId: 'n1' } }
    });
    const definition = result('r', { definitionId: 'proj.cards', owner: 'project', structure: {} });
    const owner = { kind: 'page', id: 'home' };
    const node = { id: 'n1', definitionId: 'proj.cards', styleOverrides: { root: { base: { paddingBlock: '3.25rem' } } } };
    const run = (data: Record<string, unknown>) =>
      componentDesignTrace({
        messages: [reads, definition, result('p', data), ask, answer, create, built],
        turns: [0, 3, 5].map((messageIndex) => ({ messageIndex, requestIndex: messageIndex + 1 })),
        meta: { source: { consultations: [{ parentRequestIndex: 4, toolCallId: 'q' }] } }
      })?.references[0];
    expect(run({ owner, node })).toMatchObject({
      pageSent: true,
      pagesRead: [{ pageId: 'home', nodeId: 'n1', overrides: true, pageSent: true }]
    });
    for (const other of [
      { owner, node, ok: false },
      { owner, node: { ...node, id: 'n2' } },
      { owner, node: { ...node, definitionId: 'theme.cards' } },
      { owner: { ...owner, kind: 'component' }, node },
      { owner: { ...owner, id: 'about' }, node },
      { id: 'home', sections: [node] }
    ])
      expect(run(other)).toMatchObject({ pageSent: false, pagesRead: [] });
  });
  it('does not give credit for a wrong ID, late read, missing results, failed build or inspection of a different component', () => {
    const different = call('consult_frontier', 'q', {
      files: ['siteorigin/pages/about.json', 'siteorigin/components/proj.other/component.json']
    });
    expect(
      trace([
        read,
        reference,
        different,
        result('q', { ok: false }),
        create,
        built,
        inspect,
        result('check', { definitionId: 'proj.other' })
      ])
    ).toMatchObject({
      consultedBeforeBuild: true,
      receivedBeforeBuild: false,
      tokensSent: false,
      references: [{ definitionSent: false, pageSent: false }],
      inspected: []
    });
    expect(trace([create, result('new', { ok: false }), ask, answer, read, reference])).toMatchObject({
      consultedBeforeBuild: false,
      created: [],
      references: []
    });
    expect(trace([read, result('r', { ok: false }), ask, answer, create, built])).toMatchObject({ references: [] });
    expect(
      trace([
        read,
        reference,
        call('upsert_managed_component', 'edit', { definitionId: 'proj.process' }),
        result('edit', { definitionId: 'proj.process' })
      ])
    ).toBeNull();
  });
  it('recognizes a repaired creation and requires earlier turns, not calls issued together', () => {
    const simultaneous = structuredClone(ask);
    if (simultaneous.role === 'assistant' && create.role === 'assistant') simultaneous.tool_calls!.push(...create.tool_calls!);
    const t = trace([
      read,
      reference,
      simultaneous,
      answer,
      result('new', { ok: false }),
      call('upsert_managed_component', 'fix', { repair: true }),
      result('fix', { definitionId: 'proj.process' }),
      inspect,
      checked
    ]);
    expect(t).toMatchObject({
      consultedBeforeBuild: false,
      receivedBeforeBuild: false,
      created: ['proj.process'],
      inspected: ['proj.process']
    });
  });
});
