import { describe, expect, it } from 'vitest';
import { projectReadWindow, repeatsProjectReadCycle, repeatedProjectReads } from '@agent/read-guard';
import type { CanonicalItem } from '@agent/types';

describe('Project read guard', () => {
  it('compares original receipts across shortened turns without reviving a stale result or an old call ID', () => {
    const originals = new Map<CanonicalItem, string>();
    const history: CanonicalItem[] = [];
    function check(n: number, revision = 1, text = 'current') {
      const id = 'id' + (n % 2);
      const call = { name: 'inspect_element', id, arguments: JSON.stringify({ offset: n % 2 }) };
      history.push(
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', name: call.name, callId: id, content: JSON.stringify({ ok: true, revision, text }) }
      );
      return projectReadWindow(history, originals);
    }
    for (let i = 0; i < 5; i++) {
      check(i);
      const receipt = history.at(-1)!;
      if (receipt.kind === 'tool_result') receipt.content = '{"ok":true,"revision":1,"superseded":"shortened"}';
    }
    expect(repeatsProjectReadCycle(check(5))).toBe(true);
    expect(history[1]).toMatchObject({ content: expect.stringContaining('superseded') });
    expect(repeatsProjectReadCycle(check(6, 1, 'different'))).toBe(false);
    expect(repeatsProjectReadCycle(check(7, 2))).toBe(false);
    history.push({ kind: 'user', text: 'Please check again' });
    expect(repeatsProjectReadCycle(check(8))).toBe(false);
    for (let i = 9; i < 24; i++) check(i);
    expect(originals.size).toBe(9);
  });

  it('distinguishes a repeated inspection from paging through a field', () => {
    const inspect = (n: number, offset: number) => {
      const args = JSON.stringify({ nodeId: 'n_note', prop: 'lead', offset });
      const call = { id: String(n), name: 'inspect_element', arguments: args };
      return [
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', callId: call.id, name: call.name, content: '{"ok":true,"revision":2}' }
      ] satisfies [CanonicalItem, CanonicalItem];
    };
    expect(repeatedProjectReads([...inspect(1, 0), ...inspect(2, 0)])).toBe(2);
    expect(repeatedProjectReads([...inspect(1, 0), ...inspect(2, 117)])).toBe(1);
  });
});
