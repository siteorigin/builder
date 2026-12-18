/**
 * Insert's click destination as a line on the page, and its notice after adding (#6828): the place a click would put
 * something becomes the overlay's line-only mark, and the notice names only the node its own insert reports selecting.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ElementRef, ProjectState } from '@shared/types';
import { insertAt } from '@shared/insert-at';
import { insertSpot } from '../../src/renderer/src/lib/insert-drop';
import { addedText, landedAt } from '../../src/renderer/src/lib/insert-landed';
import { onPageReport, pageReported } from '../../src/renderer/src/lib/page-reports';

function withSections(n: number): { state: ProjectState; ids: string[]; home: { kind: 'page'; id: string } } {
  let state = createStarterState('business', 'Acme', false);
  const home = { kind: 'page' as const, id: state.site.homePageId };
  state = { ...state, pages: { ...state.pages, [home.id]: { ...state.pages[home.id], rootIds: [], nodes: {} } } };
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = applyOperations(state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    state = r.state;
    ids.push(r.results[0].nodeId as string);
  }
  return { state, ids, home };
}

describe('insertSpot', () => {
  it('marks the end of the page when nothing is selected', () => {
    const { state, home } = withSections(2);
    expect(state.pages[home.id].rootIds).toHaveLength(2);
    expect(insertSpot(state, insertAt(state, home, 'section', null))).toEqual({
      owner: home,
      parentId: null,
      before: null,
      own: 0,
      lineOnly: true
    });
  });
  it('carries the CSS order what is added comes with, which moves it among ordered siblings', () => {
    const { state, home } = withSections(1);
    expect(insertSpot(state, insertAt(state, home, 'section', null), 3)).toMatchObject({ own: 3 });
    expect(insertSpot(state, insertAt(state, home, 'section', null), null)).toMatchObject({ own: null });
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
  const home = { kind: 'page' as const, id: 'p1' };
  const made: ElementRef = { owner: home, instancePath: [], nodeId: 'n_made' };
  const other: ElementRef = { owner: home, instancePath: [], nodeId: 'n_other' };
  it('is the node the insert reported selecting, while it is still selected', () => {
    expect(landedAt(made, made)).toBe(made);
    expect(landedAt(made, { ...made })).toBe(made);
  });
  it('is nothing when the insert reported none, or the selection is another node (another edit’s, or the author’s pick)', () => {
    expect(landedAt(null, made)).toBeNull();
    expect(landedAt(made, other)).toBeNull();
    expect(landedAt(made, null)).toBeNull();
  });
  it('names what was added', () => {
    expect(addedText('Pricing')).toBe('Pricing added');
  });
});

describe('page reports', () => {
  it('reach each listener until it stops listening', () => {
    let heard = 0;
    const stop = onPageReport(() => heard++);
    pageReported();
    pageReported();
    stop();
    pageReported();
    expect(heard).toBe(2);
  });
});
