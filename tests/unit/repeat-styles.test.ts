/**
 * A repeat renders its items with no element of its own (a bare {#each}), so styles on it would paint nothing (#3091):
 * nothing stores them, validation reports any a hand edit leaves, and the layouts that start with a list put their
 * spacing on the element around it.
 */
import { describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState, RepeatNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { validateState } from '@pipeline/validate';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refused = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    return (e as Error).message;
  }
  throw new Error('the change was not refused');
};
const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

/** A business starter with a collection loop of its posts on Home. */
function looped() {
  const s = run(createStarterState('business', 'Test Studio', false), {
    type: 'collection.create',
    collectionId: 'posts'
  } as EditOperation);
  const r = applyOperations(s, [
    { type: 'node.insert', owner: home(s), parentId: null, primitive: 'repeat', query: { collectionId: 'posts' } }
  ]);
  return { s: r.state, loop: r.results[0].nodeId as string };
}

describe('styles on a repeat (#3091)', () => {
  it('a new collection loop stores no styles', () => {
    const { s, loop } = looped();
    expect((s.pages[s.site.homePageId].nodes[loop] as RepeatNode).styles).toBeUndefined();
    expect(errors(s)).toEqual([]);
  });

  it('refuses a style set on a repeat, and still lets one be cleared', () => {
    const { s, loop } = looped();
    expect(
      refused(s, { type: 'node.setStyle', owner: home(s), nodeId: loop, scope: 'base', property: 'layout', value: 'grid' } as EditOperation)
    ).toMatch(/render no element of their own/);
    expect(
      refused(s, { type: 'node.setStyle', owner: home(s), nodeId: loop, scope: 'desktop', property: 'columns', value: 3 } as EditOperation)
    ).toMatch(/render no element of their own/);
    // A hand-edited document can still be cleaned up.
    const damaged = structuredClone(s);
    (damaged.pages[s.site.homePageId].nodes[loop] as RepeatNode).styles = { base: { layout: 'grid', columns: 3 } };
    const cleared = run(damaged, {
      type: 'node.setStyle',
      owner: home(s),
      nodeId: loop,
      scope: 'base',
      property: 'columns',
      value: null
    } as EditOperation);
    expect((cleared.pages[s.site.homePageId].nodes[loop] as RepeatNode).styles).toEqual({ base: { layout: 'grid' } });
    // Or all at once, as the Inspector's Clear does.
    const reset = run(damaged, { type: 'node.resetStyles', owner: home(s), nodeId: loop } as EditOperation);
    expect(reset.pages[s.site.homePageId].nodes[loop]).not.toHaveProperty('styles');
    expect(errors(reset)).toEqual([]);
  });

  it('validation reports styles a hand edit leaves on a repeat', () => {
    const { s, loop } = looped();
    (s.pages[s.site.homePageId].nodes[loop] as RepeatNode).styles = { base: { layout: 'grid', columns: 3 } };
    expect(errors(s).map((d) => [d.code, d.nodeId])).toEqual([['REPEAT_STYLES', loop]]);
  });

  it("refuses a collection's index layout given whole with styles on its list", () => {
    const s = run(createStarterState('business', 'Test Studio', false), {
      type: 'collection.create',
      collectionId: 'posts'
    } as EditOperation);
    const archiveTemplate = {
      rootIds: ['entries'],
      nodes: {
        entries: { id: 'entries', kind: 'element', tag: 'section', children: ['loop'] },
        loop: {
          id: 'loop',
          kind: 'repeat',
          list: { $archive: true },
          children: ['card'],
          styles: { base: { layout: 'grid', columns: 3 } }
        },
        card: { id: 'card', kind: 'element', tag: 'article', children: [] }
      }
    };
    expect(refused(s, { type: 'collection.update', collectionId: 'posts', archiveTemplate } as EditOperation)).toMatch(
      /renders no element of its own/
    );
    // On the section around the list, the same grid is taken.
    const { styles, ...loop } = archiveTemplate.nodes.loop;
    const t = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      archiveTemplate: {
        ...archiveTemplate,
        nodes: { ...archiveTemplate.nodes, entries: { ...archiveTemplate.nodes.entries, styles }, loop }
      }
    } as EditOperation);
    expect(t.collections.posts.settings.archiveTemplate!.nodes.entries.styles).toEqual(styles);
    expect(errors(t)).toEqual([]);
  });

  it("a collection's starter index layout spaces its entries from the section around the loop", () => {
    const s = run(
      createStarterState('business', 'Test Studio', false),
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation
    );
    const layout = s.collections.posts.settings.archiveTemplate!;
    const loop = Object.values(layout.nodes).find((n) => n.kind === 'repeat')!;
    expect(loop.styles).toBeUndefined();
    const section = layout.nodes[layout.rootIds[0]];
    // The section holds a row (held to the page width, #4229) around the loop, which that row lays out.
    const row = layout.nodes[section.kind === 'element' ? section.children[0] : ''];
    expect(row.kind === 'element' && row.children).toEqual([loop.id]);
    // The default ready-made layout, Featured first, starts as a grid of its three columns (#3095).
    expect(row.styles?.base).toMatchObject({ layout: 'grid', columns: 3, gap: { token: 'space.xl' } });
    expect(errors(s)).toEqual([]);
  });
});
