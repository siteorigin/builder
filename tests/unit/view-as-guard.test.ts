/**
 * View as (#5206) in the main process: an edit the author makes while viewing the editor as another role is held to
 * that role's rules as well as the project's own (BuilderApi.project.apply's `viewAs`), checked where every edit is,
 * so no path in the editor can make one the role could not. Nothing of the project's own settings changes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { viewAsGuard } from '../../src/main/controller/view-as-guard';
import { ProjectSession } from '../../src/main/project/session';
import { importChoices } from '../../src/main/import-choices';
import { HERO, heroDesign } from './fixtures/live-copy-editor-designs';

/** A blank site with the copy editor's split hero placed once on Home. */
function project() {
  const start = createStarterState('blank', 'Preview', false);
  heroDesign(start);
  const owner: OwnerRef = { kind: 'page', id: start.site.homePageId };
  const r = applyOperations(start, [{ type: 'node.insert', owner, parentId: null, definitionId: HERO }]);
  return { state: r.state, owner, hero: r.results[0].nodeId as string };
}

/** What the guard says of `ops` at the edit's turn and against the project they would leave, as a commit asks it. */
function held(state: ProjectState, role: 'content' | 'copy-editor' | undefined, ops: EditOperation[]) {
  const guard = viewAsGuard({ state }, ops, role);
  if (!guard) return 'unguarded';
  const turn = guard(null);
  if (turn) return turn;
  return guard(applyOperations(state, ops).state);
}

describe('an edit made while viewing as another role', () => {
  const { state, owner, hero } = project();
  const design: EditOperation = { type: 'token.set', tokenId: 'color.brand', value: '#123456' };
  const words: EditOperation = { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Fresh bread daily' };
  const button: EditOperation = { type: 'instance.setProp', owner, nodeId: hero, prop: 'primaryLabel', value: 'Order' };

  it('is not held to anything more in the author’s own editor', () => {
    expect(viewAsGuard({ state }, [design], undefined)).toBeUndefined();
  });

  it('is held to Content mode’s rules while the project itself is in full editing', () => {
    expect(state.manifest.editingMode).not.toBe('content');
    expect(held(state, 'content', [design])).toMatchObject({ code: 'SCOPE_MISMATCH' });
    expect(held(state, 'content', [words])).toBeNull();
    // The project's own setting is untouched by the check.
    expect(state.manifest.editingMode).not.toBe('content');
  });

  it('is held to a live session copy editor’s grant: the words marked as copy, nothing else', () => {
    expect(held(state, 'copy-editor', [words])).toBeNull();
    expect(held(state, 'copy-editor', [button])).toMatchObject({ code: 'SCOPE_MISMATCH' });
    expect(held(state, 'copy-editor', [design])).toMatchObject({ code: 'SCOPE_MISMATCH' });
  });

  it('checks Content mode’s rules at the edit’s turn, and a copy editor’s against the project the edit would leave', () => {
    const content = viewAsGuard({ state }, [design], 'content')!;
    expect(content(null)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    expect(content(applyOperations(state, [design]).state)).toBeNull();
    const copy = viewAsGuard({ state }, [button], 'copy-editor')!;
    expect(copy(null)).toBeNull();
    expect(copy(applyOperations(state, [button]).state)).toMatchObject({ code: 'SCOPE_MISMATCH' });
  });

  it('names the operation refused in a batch of several', () => {
    expect(held(state, 'copy-editor', [words, button])).toMatchObject({ code: 'SCOPE_MISMATCH', details: { operationIndex: 1 } });
    expect(held(state, 'content', [words, design])).toMatchObject({ code: 'SCOPE_MISMATCH', details: { operationIndex: 1 } });
  });
});

describe('the History steps an edit made in a preview', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  async function open() {
    const dir = mkdtempSync(join(tmpdir(), 'so-view-as-'));
    dirs.push(dir);
    return ProjectSession.create(dir, createStarterState('business', 'Preview', false));
  }
  const brand = (value: string): EditOperation => ({ type: 'token.set', tokenId: 'color.brand', value });

  it('say which preview made them, each of a save’s steps, as soon as History shows them', async () => {
    const s = await open();
    const post: EditOperation[] = [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring', publishedAt: '2027-03-02', body: ['Hi.'] }
    ];
    expect((await s.apply({ operations: post }, { label: 'Author' })).ok).toBe(true);
    const text = (body: string[]): EditOperation => ({ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body });
    // The writer's typing and a command's step, in one save.
    const r = await s.apply(
      { operations: [text(['Hi there.']), text(['Hi **there**.'])], expectedRevision: s.revision },
      { label: 'Writer', steps: ['a', 'b'], preview: 'p1' }
    );
    expect(r.error?.message).toBeUndefined();
    const entries = s.historyInfo().entries;
    expect(entries.map((e) => e.preview)).toEqual([undefined, 'p1', 'p1']);
    expect(entries[2].id).toBe(r.entryId);
    await s.close();
  });

  it('never join a step made outside the preview, or in another one, however alike their keys', async () => {
    const s = await open();
    await s.apply({ operations: [brand('#111111')] }, { label: 'Colour', coalesceKey: 'k' });
    await s.apply({ operations: [brand('#222222')] }, { label: 'Colour', coalesceKey: 'k', preview: 'p1' });
    await s.apply({ operations: [brand('#333333')] }, { label: 'Colour', coalesceKey: 'k', preview: 'p1' });
    await s.apply({ operations: [brand('#444444')] }, { label: 'Colour', coalesceKey: 'k', preview: 'p2' });
    await s.apply({ operations: [brand('#555555')] }, { label: 'Colour', coalesceKey: 'k' });
    expect(
      s
        .historyInfo()
        .entries.slice(-4)
        .map((e) => e.preview)
    ).toEqual([undefined, 'p1', 'p2', undefined]);
    await s.close();
  });
});

describe('the files an author adds in a preview', () => {
  it('keep the preview’s name on their way from the editor, and nothing that is not one', () => {
    const photo = { path: '/tmp/big.png', fingerprint: 'f', webCopy: true };
    expect(importChoices({ opening: 'k', files: [photo, { path: 3 }], preview: 'p1' })).toEqual({
      opening: 'k',
      files: [photo],
      preview: 'p1'
    });
    expect(importChoices({ opening: 'k', files: [], preview: 7 })).toEqual({ opening: 'k', files: [] });
    expect(importChoices({ opening: 'k', files: [], preview: '' })).toEqual({ opening: 'k', files: [] });
    expect(importChoices({ opening: 'k', files: [], preview: 'p1', answering: { runId: 'r', questionId: 'q' } })).toEqual({
      opening: 'k',
      files: [],
      preview: 'p1',
      answering: { runId: 'r', questionId: 'q' }
    });
  });
});
