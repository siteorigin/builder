/**
 * View as (#5206) in the main process: an edit the author makes while viewing the editor as another role is held to
 * that role's rules as well as the project's own (BuilderApi.project.apply's `viewAs`), checked where every edit is,
 * so no path in the editor can make one the role could not. Nothing of the project's own settings changes.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { viewAsGuard } from '../../src/main/controller/view-as-guard';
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
