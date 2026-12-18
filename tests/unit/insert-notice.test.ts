/**
 * Insert's click destination as a line on the page, and its notice after adding (#6828): the place a click would put
 * something becomes the overlay's line-only mark, and an insert counts as landed only on a node it made.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { insertAt } from '@shared/insert-at';
import { insertSpot } from '../../src/renderer/src/lib/insert-drop';
import { addedText, landedAt } from '../../src/renderer/src/lib/insert-notice';

function withSections(n: number): { state: ProjectState; ids: string[]; home: { kind: 'page'; id: string } } {
  let state = createStarterState('business', 'Acme', false);
  const home = { kind: 'page' as const, id: state.site.homePageId };
  state = { ...state, pages: { ...state.pages, [home.id]: { ...state.pages[home.id], tree: { rootIds: [], nodes: {} } } } };
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = applyOperations(state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    state = r.state;
    ids.push(r.results[0].nodeId as string);
  }
  return { state, ids, home };
}
const snap = (state: ProjectState, workspaceKey = 'w1') => ({ state, workspaceKey, revision: 1 }) as unknown as ProjectSnapshot;

describe('insertSpot', () => {
  it('marks the end of the page when nothing is selected', () => {
    const { state, home } = withSections(2);
    expect(insertSpot(state, insertAt(state, home, 'section', null))).toEqual({
      owner: home,
      parentId: null,
      before: null,
      lineOnly: true
    });
  });
  it('marks the gap after the selected section, before the one that follows it', () => {
    const { state, ids, home } = withSections(3);
    const sel: ElementRef = { owner: home, instancePath: [], nodeId: ids[0] };
    expect(insertSpot(state, insertAt(state, home, 'section', sel))).toMatchObject({ parentId: null, before: ids[1], lineOnly: true });
  });
  it('marks the gap after the section that holds the selected element', () => {
    const { state, ids, home } = withSections(2);
    const r = applyOperations(state, [
      { type: 'node.insert', owner: home, parentId: ids[0], slot: 'content', primitive: 'paragraph', text: 'Open daily' }
    ]);
    const inner = r.results[0].nodeId as string;
    const sel: ElementRef = { owner: home, instancePath: [], nodeId: inner };
    expect(insertSpot(r.state, insertAt(r.state, home, 'section', sel))).toMatchObject({ parentId: null, before: ids[1] });
  });
  it('marks the page’s end after the last section, and nothing without a place', () => {
    const { state, ids, home } = withSections(2);
    const sel: ElementRef = { owner: home, instancePath: [], nodeId: ids[1] };
    expect(insertSpot(state, insertAt(state, home, 'section', sel))).toMatchObject({ before: null });
    expect(insertSpot(state, null)).toBeNull();
    expect(insertSpot(state, { owner: home, parentId: 'gone' })).toBeNull();
  });
});

describe('landedAt', () => {
  const { state, ids, home } = withSections(1);
  const r = applyOperations(state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  const made: ElementRef = { owner: home, instancePath: [], nodeId: r.results[0].nodeId as string };
  const old: ElementRef = { owner: home, instancePath: [], nodeId: ids[0] };
  it('is the node the insert made and selected', () => {
    expect(landedAt(old, snap(state), made, snap(r.state))).toBe(made);
  });
  it('is nothing when the selection did not move, moved to a node that was there, or the project changed', () => {
    expect(landedAt(made, snap(state), made, snap(r.state))).toBeNull();
    expect(landedAt(null, snap(state), old, snap(r.state))).toBeNull();
    expect(landedAt(old, snap(state), made, snap(r.state, 'w2'))).toBeNull();
    expect(landedAt(old, snap(state), null, snap(r.state))).toBeNull();
  });
  it('names what was added', () => {
    expect(addedText('Pricing')).toBe('Pricing added');
  });
});
