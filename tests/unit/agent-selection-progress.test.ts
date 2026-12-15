import { describe, expect, it } from 'vitest';
import { assignmentKeyFor } from '@agent/orchestrator-prompts';
import type { ProjectState } from '@shared/types';
import type { CanonicalModelRequest } from '@agent/types';
import { call, calls, finish, setup, useTempDirs } from './helpers/agent-harness';

useTempDirs();

function hero(s: ProjectState) {
  const home = s.pages[s.site.homePageId];
  return {
    selection: { owner: { kind: 'page' as const, id: home.id }, nodeId: home.rootIds[0], instancePath: [] },
    selectionLabel: 'Hero'
  };
}

const heading = (id: string, heading: string) => call(id, 'update_selected_props', { props: { heading } });
const lastResult = (r: CanonicalModelRequest) => {
  const last = r.items.at(-1);
  if (last?.kind !== 'tool_result') throw new Error('The next turn must answer the call.');
  return JSON.parse(last.content);
};

describe('Progress after editing the selection', () => {
  it('acknowledges a repeated assignment at this revision once without writing again, then allows other work', async () => {
    const env = await setup([
      () => [call('a', 'update_selected_props', { props: { heading: 'New', eyebrow: 'Updated' } })],
      () => [call('b', 'update_selected_props', { props: { eyebrow: 'Updated', heading: 'New' } })],
      () => [heading('c', 'Final')],
      () => finish('Changed both lines.')
    ]);
    const { result } = await env.run('Change the heading and eyebrow.', hero(env.session.state));
    expect(lastResult(env.adapter.requests[2])).toMatchObject({ ok: true, revision: 1, alreadyApplied: true });
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
    expect(env.session.revision).toBe(2);
  });

  it('does not write the same scalar property twice when only expectedRevision changes', async () => {
    const edit = (id: string) => {
      const { session } = env;
      const { owner, nodeId } = hero(session.state).selection;
      return [
        call(id, 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'instance.setProp', owner, nodeId, prop: 'heading', value: 'Summer' }]
        })
      ];
    };
    const env: Awaited<ReturnType<typeof setup>> = await setup([
      () => edit('first'),
      () => edit('repeat'),
      () => finish('Updated the heading.')
    ]);
    const { result } = await env.run('Change the hero heading to Summer.');
    expect(lastResult(env.adapter.requests[2])).toMatchObject({ ok: true, revision: 1, alreadyApplied: true });
    expect(env.session.revision).toBe(1);
    expect(result).toMatchObject({ status: 'completed', canUndo: true });
  });

  it('keeps stale revisions, inserts, structured values and changed scope out of the repeat shortcut', () => {
    const op = { type: 'instance.setProp', owner: { kind: 'page', id: 'p' }, nodeId: 'hero', prop: 'heading', value: 'Summer' };
    const key = (patch: Record<string, unknown>) =>
      assignmentKeyFor('apply_operations', JSON.stringify({ expectedRevision: 7, operations: [op], ...patch }), 7);
    expect(key({})).toBeTruthy();
    expect(key({ expectedRevision: 6 })).toBeNull();
    expect(key({ operations: [] })).toBeNull();
    expect(key({ operations: [op, { type: 'node.insert' }] })).toBeNull();
    expect(key({ operations: [{ ...op, value: [] }] })).toBeNull();
    expect(key({ scope: { kind: 'page', targetIds: ['p'] } })).not.toEqual(key({}));
  });

  it('stops a selection loop promptly and keeps the checked change undoable', async () => {
    const env = await setup(Array.from({ length: 6 }, (_, i) => () => [heading(String(i), 'Rooms with character')]));
    const { result } = await env.run('Change this heading to Rooms with character.', hero(env.session.state));
    expect(env.adapter.requests).toHaveLength(3);
    expect(env.session.revision).toBe(1);
    expect(result).toMatchObject({ status: 'partial', canUndo: true });
    expect(result?.summary).toMatch(/repeat/i);
  });

  it('applies the same value again after another assignment, including within one reply', async () => {
    const env = await setup([
      () => [
        calls(
          ['a', 'update_selected_props', { props: { heading: 'First' } }],
          ['b', 'update_selected_props', { props: { heading: 'Second' } }]
        )
      ],
      () => [heading('c', 'First')],
      () => finish('Kept the first option.')
    ]);
    const { result } = await env.run('Try both and keep the first.', hero(env.session.state));
    expect(env.session.revision).toBe(3);
    expect(result?.status).toBe('completed');
  });

  it('returns an error for an empty update instead of acknowledging an edit that never happened', async () => {
    const env = await setup([
      () => [call('a', 'update_selected_props', { props: {} })],
      () => [heading('b', 'Rooms with character')],
      () => finish('Updated the heading.')
    ]);
    const { result } = await env.run('Change the heading.', hero(env.session.state));
    expect(lastResult(env.adapter.requests[1])).toMatchObject({ ok: false, error: { recoverable: true } });
    expect(result?.status).toBe('completed');
    expect(env.session.revision).toBe(1);
  });
});
