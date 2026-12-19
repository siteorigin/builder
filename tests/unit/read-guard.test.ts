import { describe, expect, it } from 'vitest';
import {
  finishNavigation,
  projectReadWindow,
  repeatsProjectReadCycle,
  repeatedProjectReads,
  repeatsValidationTail
} from '@agent/read-guard';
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

  it('recognizes overlapping final checks, keeping fresh pages, different scopes and new findings available', () => {
    const findings = Array.from({ length: 13 }, (_, i) => ({ message: 'Finding ' + i }));
    const page = (offset: number, revision = 1, rows = findings.slice(offset, offset + 4), list = 'warnings'): CanonicalItem[] => {
      const id = 'v' + offset;
      const args = { profile: 'project', list, offset };
      const call = { id, name: 'validate_project', arguments: JSON.stringify(args) };
      const body = { ok: true, revision, profile: 'project', projectTotals: { [list]: findings.length }, [list]: rows };
      return [
        { kind: 'assistant', text: '', toolCalls: [call] },
        { kind: 'tool_result', name: call.name, callId: id, content: JSON.stringify(body) }
      ];
    };
    const end = [...page(9), ...page(10)];
    expect(repeatsValidationTail(end)).toBe(false);
    expect(repeatsValidationTail([...end, ...page(12)])).toBe(true);
    expect(repeatsValidationTail([...end, ...page(13)])).toBe(true);
    expect(repeatsValidationTail([...page(0), ...page(4), ...page(8)])).toBe(false);
    expect(repeatsValidationTail([...page(8), ...page(9), ...page(10)])).toBe(false);
    expect(repeatsValidationTail([...end, ...page(9)])).toBe(false);
    expect(repeatsValidationTail([...end, ...page(12, 2)])).toBe(false);
    expect(repeatsValidationTail([...end, ...page(12, 1, [{ message: 'Updated' }])])).toBe(false);
    expect(repeatsValidationTail([...end, ...page(12, 1, [], 'errors')])).toBe(false);
    expect(repeatsValidationTail([...end, { kind: 'user', text: 'Check again.' }, ...page(12)])).toBe(false);
    const last = page(12);
    if (last[1].kind !== 'tool_result') throw new Error('Missing validation result');
    expect(repeatsValidationTail([...end, last[0], { ...last[1], content: 'truncated' }])).toBe(false);
    expect(repeatsValidationTail([...end, last[0], { ...last[1], isError: true }])).toBe(false);
    expect(repeatsValidationTail([...end, last[0], { ...last[1], callId: 'other' }])).toBe(false);
  });

  it('ends only a run of repeated directions and keeps other reads and new instructions available', () => {
    const turn = (id: string, name: string, view: string, revision = 2): CanonicalItem[] => [
      { kind: 'assistant', text: '', toolCalls: [{ id, name, arguments: JSON.stringify({ view }) }] },
      { kind: 'tool_result', name, callId: id, content: JSON.stringify({ ok: true, revision, opened: { view } }) }
    ];
    const show = (n: number, view = 'outline', revision?: number) => turn(String(n), 'open_in_editor', view, revision);
    const twice = [...show(1), ...show(2)];
    expect(finishNavigation([...twice, ...show(3)], false)).toBe(true);
    expect(finishNavigation([...twice, ...show(3, 'settings')], false)).toBe(false);
    expect(finishNavigation([...twice, ...show(3, 'outline', 3)], false)).toBe(false);
    expect(finishNavigation([...twice, { kind: 'user', text: 'Open it again' }, ...show(3)], true)).toBe(false);
    const fields = Array.from({ length: 5 }, (_, i) => turn('f' + i, 'locate_field', 'item' + i));
    expect(finishNavigation(fields.flat(), false)).toBe(false);
    expect(finishNavigation(fields.slice(0, 4).flat(), true)).toBe(false);
    expect(finishNavigation(fields.flat(), true)).toBe(true);
    expect(finishNavigation([...fields.slice(0, 4).flat(), ...turn('page', 'read_page', 'Home'), ...fields[4]], true)).toBe(false);
  });

  it('counts a batch of control locations once and ignores failed, incomplete or unrelated calls', () => {
    const pair = (i: number) => {
      const toolCalls = ['title', 'description'].map((field) => ({
        name: 'locate_field',
        id: field + i,
        arguments: JSON.stringify({ target: { kind: 'site', field } })
      }));
      const results = toolCalls.map(({ name, id }) => ({
        kind: 'tool_result' as const,
        name,
        callId: id,
        content: JSON.stringify({ ok: true, revision: 2 })
      }));
      return [{ kind: 'assistant' as const, text: '', toolCalls }, ...results];
    };
    const items = [1, 2, 3, 4, 5].flatMap(pair);
    expect(finishNavigation(items.slice(0, -3), true)).toBe(false);
    expect(finishNavigation(items, true)).toBe(true);
    expect(finishNavigation(items.slice(0, -1), true)).toBe(false);
    const last = items.pop()!;
    if (last.kind !== 'tool_result') throw new Error('missing result');
    expect(finishNavigation([...items, { ...last, isError: true }], true)).toBe(false);
    expect(finishNavigation([...items, { ...last, callId: 'other' }], true)).toBe(false);
    expect(finishNavigation([...items, { ...last, content: 'shortened' }], true)).toBe(false);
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
