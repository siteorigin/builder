/**
 * Done editing after Edit everywhere (issue #4158): the placement it was entered from is selected again, while it
 * still exists on the page; otherwise nothing is selected, as before.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ElementRef, InstanceNode } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';

const setup = async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  // Loaded by a computed path: the renderer's DOM types stay out of the Node project's type check.
  const load = (path: string) => import(/* @vite-ignore */ path);
  const { doneEditing } = (await load('../../src/renderer/src/panels/inspector/reveal')) as { doneEditing: () => void };
  const { getState, setState } = (await load('../../src/renderer/src/store')) as {
    getState: () => { definitionMode: unknown; selection: ElementRef | null };
    setState: (s: Record<string, unknown>) => void;
  };
  const state = createStarterState('business', 'Studio', false);
  const page = state.pages[state.site.homePageId];
  const node = Object.values(page.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
  const ref: ElementRef = { owner: { kind: 'page', id: page.id }, instancePath: [], nodeId: node.id };
  const enter = (returnSelection?: ElementRef, drop = false) => {
    const st = drop
      ? { ...state, pages: { ...state.pages, [page.id]: { ...page, nodes: { ...page.nodes, [node.id]: undefined } } } }
      : state;
    setState({
      snapshot: { state: st, revision: 1, workspaceKey: 'w' } as unknown as ProjectSnapshot,
      pageId: page.id,
      mode: 'edit',
      definitionMode: { definitionId: node.definitionId, returnPageId: page.id, returnSelection },
      selection: { ...ref, instancePath: [node.id], nodeId: 'root' }
    });
  };
  const { leaveStudioToEdit } = (await load('../../src/renderer/src/lib/actions')) as { leaveStudioToEdit: () => void };
  const enterStudio = (returnSelection: ElementRef) => {
    enter(returnSelection);
    setState({ definitionMode: { ...(getState().definitionMode as object), studio: { variants: {}, sample: 'defaults' } } });
  };
  return { doneEditing, getState, ref, enter, enterStudio, leaveStudioToEdit };
};

describe('Done editing returns to the placement', () => {
  it('selects the placement Edit everywhere was entered from', async () => {
    const { doneEditing, getState, ref, enter } = await setup();
    enter(ref);
    doneEditing();
    expect(getState().definitionMode).toBeNull();
    expect(getState().selection).toEqual(ref);
  });

  it('selects nothing when the placement is gone, or none was recorded', async () => {
    const { doneEditing, getState, ref, enter } = await setup();
    enter(ref, true);
    doneEditing();
    expect(getState().selection).toBeNull();
    enter(undefined);
    doneEditing();
    expect(getState().selection).toBeNull();
  });

  it('selects the placement again after Done in Component Studio', async () => {
    const { leaveStudioToEdit, getState, ref, enterStudio } = await setup();
    enterStudio(ref);
    leaveStudioToEdit();
    expect(getState().definitionMode).toBeNull();
    expect(getState().selection).toEqual(ref);
  });
});
