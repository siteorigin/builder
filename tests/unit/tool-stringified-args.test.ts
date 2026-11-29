import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { decodedArguments, executeTool, type ToolHost } from '@agent/tools';
import { pageCreatesIn } from '@agent/completeness';
import type { EditOperation } from '@shared/ops';

/** A model sometimes sends an array or object argument as a JSON string of it (#2045). */
function recording() {
  const state = createStarterState('business', 'Test Studio', false);
  const applied: EditOperation[][] = [];
  const host = {
    state: () => state,
    revision: () => 0,
    diagnostics: () => [],
    apply: async (ops: EditOperation[]) => (applied.push(ops), { ok: true, revision: 1 })
  } as unknown as ToolHost;
  const run = (name: string, args: unknown) => executeTool(name, JSON.stringify(args), host, 'c1');
  return { state, applied, run };
}

const message = (r: { content: unknown }) => (r.content as { error?: { code: string; message: string } }).error;
const rename = (pageId: string) => ({ type: 'page.update', pageId, title: 'Start' });

describe('JSON-encoded array and object arguments', () => {
  it('reads them for everything else that reads a call, and leaves other text as sent', () => {
    const operations = [{ type: 'page.create', title: 'Offers' }];
    const encoded = { name: 'apply_operations', arguments: JSON.stringify({ operations: JSON.stringify(operations) }) };
    expect(pageCreatesIn(decodedArguments(encoded))).toEqual([{ title: 'Offers' }]);
    // A parameter that takes text keeps the text, even text that reads as JSON.
    const text = JSON.stringify({ question: '["a"]', choices: '["a","b"]' });
    expect(JSON.parse(decodedArguments({ name: 'request_clarification', arguments: text }))).toEqual({ question: '["a"]', choices: ['a', 'b'] });
    // Nothing encoded: the very text the model sent. A null is never dropped as if it were left out.
    for (const raw of ['{ "pageId": "[1]" }', '{"scope":"null","operations":"[1"}', 'not JSON'])
      expect(decodedArguments({ name: raw.includes('scope') ? 'apply_operations' : 'read_page', arguments: raw })).toBe(raw);
  });

  it('reads a record and a one-of-several object, and keeps text beside them', () => {
    const read = (name: string, args: unknown) => JSON.parse(decodedArguments({ name, arguments: JSON.stringify(args) }));
    expect(read('apply_source_patch', { properties: '{"title":{}}', source: '{"a":1}' })).toEqual({ properties: { title: {} }, source: '{"a":1}' });
    expect(read('bind_definition_field', { binding: '{"$prop":"title"}', eq: '{"a":1}' })).toEqual({ binding: { $prop: 'title' }, eq: '{"a":1}' });
    // One level only: a list encoded twice is left for the schema to refuse.
    const twice = JSON.stringify(JSON.stringify([1]));
    expect(read('apply_operations', { operations: twice }).operations).toBe(twice);
  });

  it('never throws on text nested too deeply to write out again', () => {
    const raw = JSON.stringify({ sections: '['.repeat(100_000) + ']'.repeat(100_000) });
    expect(() => decodedArguments({ name: 'read_project', arguments: raw })).not.toThrow();
  });

  it('applies operations and scope sent as JSON strings', async () => {
    const { state, applied, run } = recording();
    const pageId = state.site.homePageId;
    const r = await run('apply_operations', { expectedRevision: 0, scope: JSON.stringify({ kind: 'site' }), operations: JSON.stringify([rename(pageId)]) });
    expect(r.ok).toBe(true);
    expect(applied).toHaveLength(1);
    expect(applied[0][0]).toMatchObject(rename(pageId));
  });

  it('runs the legacy shell check on decoded operations', async () => {
    const { state, applied, run } = recording();
    const r = await run('apply_operations', { expectedRevision: 0, operations: JSON.stringify([{ type: 'page.update', pageId: state.site.homePageId, shell: true }]) });
    expect(message(r)).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('showHeader') });
    expect(applied).toHaveLength(0);
  });

  it.each([
    ['not JSON', '[{"type":', 'received string'],
    ['an object where a list belongs', '{"type":"page.update"}', 'received string'],
    ['a JSON string of a string', '"text"', 'received string']
  ])('still refuses %s', async (_, operations, said) => {
    const { applied, run } = recording();
    const r = await run('apply_operations', { expectedRevision: 0, operations });
    expect(message(r)).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining(said) });
    expect(applied).toHaveLength(0);
  });
});
