/** A failed change the turn then made after all reads as tried again, and a failed step says what kind of problem it was (#6941). */
import { describe, expect, it } from 'vitest';
import type { ProjectSession } from '../../src/main/project/session';
import type { ChatActivity } from '@shared/api';
import { plainFailure, repeatedFailureSummary } from '@agent/orchestrator';
import { draftKeyFor, repairsDraft, retryKeyFor, sendsSections } from '@agent/orchestrator-prompts';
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
    expect(failed).toMatchObject({ status: 'error', retriedBy: made.id, detail: plainFailure('STALE_REVISION', true, true) });
    expect(made).toMatchObject({ status: 'done' });
    expect(made.retriedBy).toBeUndefined();
  });

  it('reads as tried again when a value refused as unusable is corrected for the same target', async () => {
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
    expect(failed.detail).toBe(plainFailure('INVALID_ARGUMENT', true, true));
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

  it('leaves out the value a style sets, and keeps every other value a call sends, which can name a target', () => {
    const style = (value: unknown) =>
      retryKeyFor('style_selected_element', JSON.stringify({ scope: 'base', styles: [{ property: 'color', value }] }));
    expect(style('#zzz')).toBe(style('#123456'));
    expect(
      retryKeyFor('style_selected_element', JSON.stringify({ scope: 'base', styles: [{ property: 'background', value: '#000' }] }))
    ).not.toBe(style('#000'));
    // A selected style's own value, and a table cell's, are corrected on what the call names beside them.
    const size = (property: string, value: string) => retryKeyFor('set_selected_style', JSON.stringify({ property, value }));
    expect(size('fontSize', '200vw')).toBe(size('fontSize', '20px'));
    expect(size('fontSize', '20px')).not.toBe(size('lineHeight', '20px'));
    const table = (action: string, value: string) =>
      retryKeyFor('edit_selected_table', JSON.stringify({ prop: 'table', action, columnId: 'c1', value }));
    expect(table('setCell', '[Book](/nowhere/)')).toBe(table('setCell', 'Book now'));
    expect(table('insertColumn', 'Price')).not.toBe(table('insertColumn', 'Notes'));
    // What a value names stays: a list sent with item A is not one sent with item B, nor a picture another picture.
    const items = (id: string) =>
      retryKeyFor(
        'apply_operations',
        JSON.stringify({ operations: [{ type: 'instance.setProp', nodeId: 'n1', prop: 'items', value: [{ id, title: 'T' }] }] })
      );
    expect(items('a')).toBe(
      retryKeyFor(
        'apply_operations',
        JSON.stringify({ operations: [{ type: 'instance.setProp', nodeId: 'n1', prop: 'items', value: [{ id: 'a', title: 'U' }] }] })
      )
    );
    expect(items('a')).not.toBe(items('b'));
    const picture = (assetId: string) =>
      retryKeyFor(
        'apply_operations',
        JSON.stringify({ operations: [{ type: 'node.setContent', nodeId: 'n1', value: { assetId, alt: 'x' } }] })
      );
    expect(picture('a1')).not.toBe(picture('a2'));
    // A field's value can hold rows, links and references: a row's title is not its caption.
    const entry = (cells: unknown) =>
      retryKeyFor(
        'upsert_collection_entry',
        JSON.stringify({ collectionId: 'work', entryId: 'e1', values: [{ field: 'details', value: [{ id: 'r1', cells }] }] })
      );
    expect(entry([{ field: 'title', text: 'One' }])).not.toBe(entry([{ field: 'caption', text: 'One' }]));
    expect(entry([{ field: 'title', text: 'One' }])).toBe(entry([{ field: 'title', text: 'One' }]));
    expect(
      retryKeyFor('apply_operations', JSON.stringify({ operations: [{ type: 'token.set', tokenId: 'x', value: { token: 'a', mix: 1 } }] }))
    ).not.toBe(retryKeyFor('apply_operations', JSON.stringify({ operations: [{ type: 'token.set', tokenId: 'x', value: '#000' }] })));
  });

  it('leaves out only the call’s own freshness, not a field of the same name inside what it sends', () => {
    const patch = (name: string) =>
      retryKeyFor('apply_source_patch', JSON.stringify({ definitionId: 'd1', expectedHash: 'h1', edits: [{ [name]: 1 }] }));
    expect(patch('expectedRevision')).not.toBe(patch('expectedHash'));
    const nested = (hash: string) =>
      retryKeyFor('apply_source_patch', JSON.stringify({ definitionId: 'd1', edits: [{ expectedHash: hash }] }));
    expect(nested('h1')).not.toBe(nested('h2'));
    expect(retryKeyFor('apply_source_patch', JSON.stringify({ definitionId: 'd1', expectedHash: 'h1' }))).toBe(
      retryKeyFor('apply_source_patch', JSON.stringify({ definitionId: 'd1', expectedHash: 'h2' }))
    );
    expect(retryKeyFor('apply_source_patch', JSON.stringify({ definitionId: 'd1', expectedPropertiesHash: 'p1' }))).toBe(
      retryKeyFor('apply_source_patch', JSON.stringify({ definitionId: 'd1', expectedPropertiesHash: 'p2' }))
    );
  });

  it('files a page upsert under its page, for a repair to finish', () => {
    expect(draftKeyFor('upsert_page_with_sections', '{"slug":"services"}')).toBe(
      draftKeyFor('upsert_page_with_sections', '{"slug":"/services/","repair":true}')
    );
    expect(draftKeyFor('upsert_page_with_sections', '{"slug":"about"}')).not.toBe(
      draftKeyFor('upsert_page_with_sections', '{"slug":"services"}')
    );
    expect(repairsDraft('upsert_page_with_sections', '{"slug":"services","repair":true}')).toBe(true);
    expect(repairsDraft('upsert_page_with_sections', '{"slug":"services"}')).toBe(false);
    expect(repairsDraft('upsert_page_with_sections', '{"slug":"services","repair":"yes"}')).toBe(false);
    expect(draftKeyFor('apply_operations', '{"slug":"services"}')).toBeNull();
    expect(sendsSections('{"slug":"services","sections":[{"componentId":"hero.split"}]}')).toBe(true);
    expect(sendsSections('{"slug":"services","language":"xx"}')).toBe(false);
  });

  it('never matches a History step or a restore', () => {
    expect(retryKeyFor('step_history', '{"direction":"undo"}')).toBeNull();
    expect(retryKeyFor('restore_version', '{"id":"v1"}')).toBeNull();
  });
});

describe('plainFailure', () => {
  it('says what kind of problem each code was, in words of its own', () => {
    const said = TOOL_ERROR_CODES.map((code) => plainFailure(code, true));
    expect(new Set(said).size).toBe(TOOL_ERROR_CODES.length);
    for (const code of TOOL_ERROR_CODES) {
      expect(plainFailure(code)).not.toBe('This step did not work.');
      expect(plainFailure(code)).not.toMatch(/None of it/);
    }
    expect(plainFailure('INVALID_ARGUMENT')).toBe('The assistant asked for this in a form that could not be used.');
    expect(plainFailure('SCOPE_MISMATCH')).toBe('This went beyond what the request may look at.');
  });

  it('says none of a change landed only for one refused whole', () => {
    expect(plainFailure('VALIDATION_FAILED', true, true)).toBe('The change did not pass the site’s checks. None of it was applied.');
    expect(plainFailure('CONFLICT', true, true)).toMatch(/None of it was applied\.$/);
    // A tool that writes in several steps may have written some before it was refused.
    expect(plainFailure('CONFLICT', true)).not.toMatch(/None of it/);
    // A failed save may have been partly written, and a stale revision says so already.
    expect(plainFailure('SAVE_FAILED', true, true)).not.toMatch(/None of it/);
    expect(plainFailure('CANCELLED', true, true)).toBe('This was canceled.');
    // A read is never a change, all or nothing or not.
    expect(plainFailure('VALIDATION_FAILED', false, true)).toBe('This did not pass the site’s checks.');
    expect(plainFailure('VALIDATION_FAILED', true)).toBe('The change did not pass the site’s checks.');
    expect(plainFailure('STALE_REVISION', true, true)).toBe('The site changed in the meantime, so this was not applied.');
  });

  it('lets a repeated failure point to the steps once a step says what went wrong', () => {
    expect(repeatedFailureSummary(plainFailure('VALIDATION_FAILED', true, true))).toMatch(/details are in the steps/);
    expect(repeatedFailureSummary(undefined)).not.toMatch(/details are in the steps/);
  });
});
