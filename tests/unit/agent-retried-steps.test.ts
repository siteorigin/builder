/** A failed change the turn then made after all reads as tried again, and a failed step says what kind of problem it was (#6941). */
import { describe, expect, it } from 'vitest';
import type { ProjectSession } from '../../src/main/project/session';
import type { ChatActivity } from '@shared/api';
import { plainFailure, repeatedFailureSummary } from '@agent/orchestrator';
import { retryKeyFor } from '@agent/orchestrator-prompts';
import { TOOL_ERROR_CODES } from '@shared/ops';
import { setup, call, finish, useTempDirs } from './helpers/agent-harness';

useTempDirs();

type Env = Awaited<ReturnType<typeof setup>>;

/** One style change to a node of the home page, at the revision given. */
const restyle = (id: string, session: ProjectSession, revision: number, styles: Array<{ node?: number; value: unknown }>) => {
  const pageId = session.state.site.homePageId;
  const roots = session.state.pages[pageId].rootIds;
  return call(id, 'apply_operations', {
    expectedRevision: revision,
    operations: styles.map((s) => ({
      type: 'node.setStyle',
      owner: { kind: 'page', id: pageId },
      nodeId: roots[s.node ?? 0],
      scope: 'base',
      property: 'paddingBlock',
      value: s.value
    }))
  });
};

/** The turn's steps as the last message the run sent shows them. */
const steps = (env: Env): ChatActivity[] =>
  [...env.events]
    .reverse()
    .find((e) => e.message?.result)
    ?.message?.activities?.filter((a) => a.tool === 'apply_operations') ?? [];

/** A run whose first style change is refused and whose second is the one given. */
async function refusedThen(first: (s: ProjectSession) => ReturnType<typeof call>, second: (s: ProjectSession) => ReturnType<typeof call>) {
  let session!: ProjectSession;
  const env = await setup([() => [first(session)], () => [second(session)], () => finish('Done.')]);
  session = env.session;
  const { result } = await env.run('Give the first section more room');
  return { env, result, steps: steps(env) };
}

describe('a failed change the turn made after all (#6941)', () => {
  it('reads as tried again when the same change to the same target lands after a stale revision', async () => {
    const {
      result,
      steps: [failed, made]
    } = await refusedThen(
      (s) => restyle('s1', s, s.revision + 5, [{ value: { token: 'space.lg' } }]),
      (s) => restyle('s2', s, s.revision, [{ value: { token: 'space.lg' } }])
    );
    expect(result?.status).toBe('completed');
    expect(failed).toMatchObject({ status: 'error', retriedBy: made.id });
    expect(made).toMatchObject({ status: 'done' });
    expect(made.retriedBy).toBeUndefined();
  });

  it('reads as tried again when a refused value is corrected for the same target', async () => {
    const {
      result,
      steps: [failed, made]
    } = await refusedThen(
      (s) => restyle('s1', s, s.revision, [{ value: 'not a length at all' }]),
      (s) => restyle('s2', s, s.revision, [{ value: '24px' }])
    );
    expect(result?.status).toBe('completed');
    expect(failed.status).toBe('error');
    // A change refused before it ran says what kind of problem it was, and that none of it landed.
    expect(failed.detail).toMatch(/None of it was applied\.$/);
    expect(failed.detail).not.toMatch(/paddingBlock|node\.setStyle/);
    expect(failed.retriedBy).toBe(made.id);
  });

  it('stays a failure when the later change of the same name is to another target', async () => {
    const {
      steps: [failed, made]
    } = await refusedThen(
      (s) => restyle('s1', s, s.revision + 5, [{ value: { token: 'space.lg' }, node: 0 }]),
      (s) => restyle('s2', s, s.revision, [{ value: { token: 'space.lg' }, node: 1 }])
    );
    expect(made.status).toBe('done');
    expect(failed.status).toBe('error');
    expect(failed.retriedBy).toBeUndefined();
  });

  it('stays a failure when only part of a refused batch is made again', async () => {
    const both = [
      { value: { token: 'space.lg' }, node: 0 },
      { value: { token: 'space.lg' }, node: 1 }
    ];
    const {
      steps: [failed, made]
    } = await refusedThen(
      (s) => restyle('s1', s, s.revision + 5, both),
      (s) => restyle('s2', s, s.revision, both.slice(0, 1))
    );
    expect(made.status).toBe('done');
    expect(failed.retriedBy).toBeUndefined();
  });
});

describe('retryKeyFor', () => {
  const tokenSet = (value: unknown, revision = 3) =>
    retryKeyFor(
      'apply_operations',
      JSON.stringify({ expectedRevision: revision, operations: [{ type: 'token.set', tokenId: 'text.body', value }] })
    );

  it('leaves out the read revision and what a value is set to', () => {
    expect(tokenSet('#000', 3)).toBe(tokenSet('#111', 4));
    expect(tokenSet({ token: 'color.accent' })).toBe(tokenSet('#111'));
    expect(tokenSet({ weight: 1000 })).toBe(tokenSet({ weight: 700 }));
  });

  it('keeps what an object value changes, and every target', () => {
    expect(tokenSet({ weight: 700 })).not.toBe(tokenSet({ size: '1.25rem' }));
    expect(
      retryKeyFor('apply_operations', JSON.stringify({ operations: [{ type: 'token.set', tokenId: 'text.lead', value: 1 }] }))
    ).not.toBe(tokenSet(1));
  });

  it('never matches a History step or a restore', () => {
    expect(retryKeyFor('step_history', '{"direction":"undo"}')).toBeNull();
    expect(retryKeyFor('restore_version', '{"id":"v1"}')).toBeNull();
  });
});

describe('plainFailure', () => {
  it('says something of its own for every code, and that none of a refused change landed', () => {
    for (const code of TOOL_ERROR_CODES) {
      expect(plainFailure(code)).not.toBe('This step did not work.');
      expect(plainFailure(code)).not.toMatch(/None of it/);
    }
    expect(plainFailure('VALIDATION_FAILED', true)).toBe('The change did not pass the site’s checks. None of it was applied.');
    expect(plainFailure('CONFLICT', true)).toMatch(/None of it was applied\.$/);
    // A failed save may have been partly written, and a stale revision says so already.
    expect(plainFailure('SAVE_FAILED', true)).not.toMatch(/None of it/);
    expect(plainFailure('STALE_REVISION', true)).toBe('The site changed in the meantime, so this was not applied.');
  });

  it('lets a repeated failure point to the steps once a step says what went wrong', () => {
    expect(repeatedFailureSummary(plainFailure('VALIDATION_FAILED', true))).toMatch(/details are in the steps/);
    expect(repeatedFailureSummary(undefined)).not.toMatch(/details are in the steps/);
  });
});
