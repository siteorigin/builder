/**
 * An element deleted, taken off the canvas before its save (#4506), the editor's side: what the page is asked to take
 * off, read from the project before the save, and the one answer each deletion gives the page however many tries its
 * save takes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deletionShow, setDeletionSink, showDeletion, type DeletionShow } from '../../src/renderer/src/lib/delete-preview';
import type { OwnerRef, ProjectState } from '@shared/types';

const page: OwnerRef = { kind: 'page', id: 'p' };
const stack = { base: { layout: 'stack' } };
const state = () =>
  ({
    pages: {
      p: {
        id: 'p',
        rootIds: ['s', 'h'],
        nodes: {
          s: { id: 's', kind: 'element', tag: 'section', children: ['box', 'named', 'plain', 'track', 'two'] },
          box: { id: 'box', kind: 'element', tag: 'div', styles: stack, children: ['only'] },
          only: { id: 'only', kind: 'text', tag: 'p', text: 'Only' },
          named: { id: 'named', kind: 'element', tag: 'div', name: ' Column 1 ', styles: stack, children: ['n1'] },
          n1: { id: 'n1', kind: 'text', tag: 'p', text: 'One' },
          plain: { id: 'plain', kind: 'element', tag: 'div', children: ['p1'] },
          p1: { id: 'p1', kind: 'text', tag: 'p', text: 'One' },
          track: { id: 'track', kind: 'element', tag: 'ul', carousel: true, styles: { base: { layout: 'row' } }, children: ['t1'] },
          t1: { id: 't1', kind: 'element', tag: 'li', children: [] },
          two: { id: 'two', kind: 'element', tag: 'div', styles: stack, children: ['w1', 'w2'] },
          w1: { id: 'w1', kind: 'text', tag: 'p', text: 'One' },
          w2: { id: 'w2', kind: 'text', tag: 'p', text: 'Two' },
          h: { id: 'h', kind: 'instance', definitionId: 'hero', props: {} }
        }
      }
    },
    components: {
      hero: {
        id: 'hero',
        kind: 'managed',
        name: 'Hero',
        properties: {},
        tree: { rootIds: ['hr'], nodes: { hr: { id: 'hr', kind: 'element', tag: 'section', children: [] } } }
      }
    }
  }) as unknown as ProjectState;

describe('what the page takes off for a deletion', () => {
  it('names each element as the page finds it in every row, a placement by the root its design renders', () => {
    expect(deletionShow(state(), page, ['w1'])).toEqual({ descs: [{ ctx: 'page:p', node: 'w1' }], empty: [] });
    expect(deletionShow(state(), page, ['h'])?.descs).toEqual([{ ctx: 'page:p|h', node: 'hr' }]);
    // Nothing for a node the project does not hold, or nothing at all.
    expect(deletionShow(state(), page, ['w1', 'gone'])).toBeNull();
    expect(deletionShow(state(), page, [])).toBeNull();
    expect(deletionShow(state(), { kind: 'page', id: 'nope' }, ['w1'])).toBeNull();
  });

  it('frames a container it leaves empty as the page names it, and only one laid out as a container', () => {
    expect(deletionShow(state(), page, ['only'])?.empty).toEqual([{ ctx: 'page:p', node: 'box', label: 'Stack' }]);
    expect(deletionShow(state(), page, ['n1'])?.empty).toEqual([{ ctx: 'page:p', node: 'named', label: 'Column 1' }]);
    // Something left in it, no layout of its own, a carousel's track: no frame.
    expect(deletionShow(state(), page, ['w1'])?.empty).toEqual([]);
    expect(deletionShow(state(), page, ['p1'])?.empty).toEqual([]);
    expect(deletionShow(state(), page, ['t1'])?.empty).toEqual([]);
    // Every element of it going together empties it; one that goes itself is not framed.
    expect(deletionShow(state(), page, ['w1', 'w2'])?.empty).toEqual([{ ctx: 'page:p', node: 'two', label: 'Stack' }]);
    expect(deletionShow(state(), page, ['two', 'w1', 'w2'])?.empty).toEqual([]);
  });
});

describe('a deletion shown while it saves', () => {
  afterEach(() => setDeletionSink(null));
  const sinkWith = (canShow = true) => {
    const sink = { show: vi.fn((_id: string, _show: DeletionShow) => canShow), handoff: vi.fn(), clear: vi.fn() };
    setDeletionSink(sink);
    return sink;
  };

  it('hands the page the revision a save made, once, however many times it is answered', () => {
    const sink = sinkWith();
    const done = showDeletion(state(), page, ['w1']);
    expect(sink.show).toHaveBeenCalledWith(expect.any(String), { descs: [{ ctx: 'page:p', node: 'w1' }], empty: [] });
    const id = sink.show.mock.calls[0][0];
    done({ ok: true, revision: 7 });
    done(null);
    expect(sink.handoff).toHaveBeenCalledExactlyOnceWith(id, 7);
    expect(sink.clear).not.toHaveBeenCalled();
  });

  it('has the page put the elements back when the save is refused or fails', () => {
    const sink = sinkWith();
    showDeletion(state(), page, ['w1'])({ ok: false, revision: 3 });
    showDeletion(state(), page, ['w2'])(null);
    expect(sink.clear).toHaveBeenCalledTimes(2);
    expect(sink.handoff).not.toHaveBeenCalled();
  });

  it('says nothing more to a page that could not show it, nor without a canvas', () => {
    const sink = sinkWith(false);
    showDeletion(state(), page, ['w1'])({ ok: true, revision: 2 });
    expect(sink.handoff).not.toHaveBeenCalled();
    setDeletionSink(null);
    expect(() => showDeletion(state(), page, ['w1'])({ ok: true, revision: 2 })).not.toThrow();
    // Nothing the page can find: nothing is sent.
    const other = sinkWith();
    showDeletion(state(), page, ['gone'])(null);
    expect(other.show).not.toHaveBeenCalled();
    expect(other.clear).not.toHaveBeenCalled();
  });
});
