import { describe, expect, it } from 'vitest';
import { placedItemId } from '../../src/engine/install';
import type { ProjectState } from '../../src/shared/types';
import {
  addLimitNote,
  countLabel,
  countText,
  listEditLabel,
  menuCountText,
  moveAnnouncement,
  moveFocusTarget,
  moveStep,
  removeLimitNote,
  topLevelCountLabel,
  topLevelCountText,
  topLevelFullNote,
  type ListEdit
} from '../../src/renderer/src/lib/list-editor';
import { getTheme } from '../../src/catalogue/index';

describe('list capacity', () => {
  it('shows the maximum next to the count only when the list has one', () => {
    expect(countText(4, 8)).toBe('4 of 8');
    expect(countText(4)).toBe('4');
    expect(countLabel(4, 'Contact method', 8)).toBe('4 of 8 items');
    expect(countLabel(1, 'Card')).toBe('1 card');
    expect(countLabel(1, 'Card', 1)).toBe('1 of 1 card');
    expect(countLabel(3, 'Card')).toBe('3 items');
  });

  it('explains Add only once the maximum is reached', () => {
    expect(addLimitNote(7, 'Contact method', 8)).toBeNull();
    expect(addLimitNote(9, 'Contact method', 8)).not.toBeNull();
    expect(addLimitNote(8, 'Contact method', 8)).toContain('at most 8 items');
    expect(addLimitNote(200, 'Card')).toBeNull();
  });

  it('counts a menu’s top level apart, and says how to add a link once it is full (#1931)', () => {
    expect(topLevelCountText(4, 10)).toBe('4 of 10 top level');
    // The whole count after it says it is the whole, so neither number is left without a word (#5218).
    expect(menuCountText(4, 10, 5, 40)).toBe('4 of 10 top level, 5 of 40 in all');
    expect(menuCountText(4, 10, 5)).toBe('4 of 10 top level, 5 in all');
    expect(topLevelCountLabel(4, 10)).toBe('4 of 10 at the top level');
    expect(topLevelFullNote(9, 10, 'Link', true)).toBeNull();
    expect(topLevelFullNote(10, undefined, 'Link', true)).toBeNull();
    expect(topLevelFullNote(10, 10, 'Link', true)).toBe(
      'The top level holds at most 10 items. Add a link under one of them with its + button, or remove one from the top level.'
    );
    // Over the limit too, and without submenus to take one.
    expect(topLevelFullNote(11, 10, 'Link', true)).toContain('with its + button');
    expect(topLevelFullNote(10, 10, 'Link', false)).toBe('Limit reached: the top level holds at most 10 items. Remove one to add another.');
  });

  it('explains Remove only once the minimum is reached', () => {
    expect(removeLimitNote(2, 'Card', 1)).toBeNull();
    expect(removeLimitNote(0, 'Card', 1)).not.toBeNull();
    expect(removeLimitNote(1, 'Card', 1)).toContain('at least 1 card');
    expect(removeLimitNote(0, 'Card')).toBeNull();
    // A list whose minimum is 0 has no limit to explain, even while empty.
    expect(removeLimitNote(0, 'Card', 0)).toBeNull();
  });

  it('gives one reason for a fixed-size list', () => {
    expect(addLimitNote(2, 'Card', 2, 2)).toBe(removeLimitNote(2, 'Card', 2, 2));
    expect(addLimitNote(2, 'Card', 2, 2)).toBe("This list is fixed at 2 items, so items can't be added or removed.");
    expect(addLimitNote(1, 'Card', 3, 1)).toBeNull();
  });

  it('reads the Contact details limit from its schema', () => {
    const contact = getTheme('foundation').components.find((c) => c.componentId === 'contact.details')!;
    const list = contact.properties.items;
    expect(list.type === 'list' && list.max).toBe(8);
    if (list.type !== 'list') return;
    expect(countText(8, list.max)).toBe('8 of 8');
    expect(addLimitNote(8, list.itemLabel, list.max)).toContain('at most 8 items');
  });
});

describe('focus after a move', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const again = (direction: 'up' | 'down', at: number, list: ReadonlyArray<{ id: string }> = five) =>
    moveFocusTarget(direction, moveStep(list, false, at, direction));
  it('stays on the button while it still works', () => {
    expect(again('up', 2)).toBe('up');
    expect(again('down', 2)).toBe('down');
    expect(again('up', 1)).toBe('up');
    expect(again('down', 3)).toBe('down');
  });
  it('goes to the disclosure at either boundary, in either direction', () => {
    expect(again('up', 0)).toBe('head');
    expect(again('down', 4)).toBe('head');
    expect(again('up', 0, five.slice(0, 2))).toBe('head');
    expect(again('down', 1, five.slice(0, 2))).toBe('head');
  });
  it('goes to the disclosure once a menu link’s submenu ends the list (#4084)', () => {
    const menu = [{ id: 'A' }, { id: 'B' }, { id: 'b1', sub: true }];
    expect(moveFocusTarget('down', moveStep(menu, true, 1, 'down'))).toBe('head');
    expect(moveFocusTarget('up', moveStep(menu, true, 0, 'up'))).toBe('head');
    expect(moveFocusTarget('up', moveStep(menu, true, 1, 'up'))).toBe('up');
    expect(moveFocusTarget('down', moveStep(menu, true, 0, 'down'))).toBe('down');
  });
  it('announces the new position, and the links that went with it', () => {
    expect(moveAnnouncement('Materials & colour', 0, 4)).toBe('Materials & colour moved to position 1 of 4');
    expect(moveAnnouncement('Planning', 2, 4)).toBe('Planning moved to position 3 of 4');
    expect(moveAnnouncement('Services', 1, 9, 1, 'Link')).toBe('Services moved to position 2 of 9, with the link under it');
    expect(moveAnnouncement('Services', 1, 9, 3, 'Link')).toBe('Services moved to position 2 of 9, with the 3 links under it');
  });
});

describe('History and Undo wording for a list edit', () => {
  const owner = { kind: 'page', id: 'home' } as const;
  const cards = [
    { id: 'i1', title: 'Planning & layout', text: 'a' },
    { id: 'i2', title: 'Materials & colour', text: 'b' },
    { id: 'i3', title: '', text: 'c' }
  ];
  const schema = {
    type: 'list',
    label: 'Cards',
    itemLabel: 'Card',
    titleField: 'title',
    fields: { title: { type: 'text', label: 'Title' }, text: { type: 'text', label: 'Description' } },
    default: []
  };
  const state = {
    pages: {
      home: {
        id: 'home',
        title: 'Home',
        nodes: {
          n1: { kind: 'instance', id: 'n1', definitionId: 'services', props: { items: cards } },
          n3: { kind: 'instance', id: 'n3', definitionId: 'fromdefault', props: {} }
        }
      }
    },
    components: {
      services: { id: 'services', name: 'Services', properties: { items: schema } },
      fromdefault: { id: 'fromdefault', name: 'Defaults', properties: { items: { ...schema, default: cards } } },
      host: {
        id: 'host',
        name: 'Host',
        properties: {},
        tree: { nodes: { n2: { kind: 'instance', id: 'n2', definitionId: 'services', props: { items: cards } } } }
      }
    },
    assets: { assets: {} }
  } as unknown as ProjectState;
  const label = (op: ListEdit, everywhere = false) => listEditLabel(state, owner, 'n1', 'items', op, 'Edit Cards', everywhere);

  it('names the row, the list, the section and the page for each kind of edit', () => {
    expect(label({ kind: 'insert' })).toBe('Add card 4 to Cards (Services on Home)');
    expect(label({ kind: 'remove', itemId: 'i1' })).toBe('Remove “Planning & layout” from Cards (Services on Home)');
    expect(label({ kind: 'move', itemId: 'i2', index: 0 })).toBe('Move “Materials & colour” from 2 to 1 in Cards (Services on Home)');
    expect(label({ kind: 'field', itemId: 'i1', field: 'text' })).toBe(
      'Edit Description of “Planning & layout” in Cards (Services on Home)'
    );
  });

  it('names a card added for a page or with its own title, and the places of another move', () => {
    expect(label({ kind: 'insert', item: { title: 'About' } })).toBe('Add “About” to Cards (Services on Home)');
    expect(label({ kind: 'move', itemId: 'i1', index: 2 })).toBe('Move “Planning & layout” from 1 to 3 in Cards (Services on Home)');
    expect(label({ kind: 'move', itemId: 'i1', index: 99 })).toContain('from 1 to 3 in Cards');
  });

  it('names the rows a move took along (#4084)', () => {
    expect(label({ kind: 'move', itemId: 'i1', index: 1, with: ['i2'] })).toBe(
      'Move “Planning & layout” and the card under it from 1 to 2 in Cards (Services on Home)'
    );
    expect(label({ kind: 'move', itemId: 'i1', index: 0, with: ['i2', 'i3'] })).toBe(
      'Move “Planning & layout” and the 2 cards under it in Cards (Services on Home)'
    );
  });

  it('tells an add from a remove, a move and a field edit made close together', () => {
    const labels = [
      label({ kind: 'insert' }),
      label({ kind: 'move', itemId: 'i2', index: 0 }),
      label({ kind: 'insert' }),
      label({ kind: 'remove', itemId: 'i3' })
    ];
    expect(new Set(labels).size).toBe(labels.length - 1);
    expect(labels).not.toContain('Edit Cards');
  });

  it('names a row with no title by its place, and a long title shortened', () => {
    expect(label({ kind: 'remove', itemId: 'i3' })).toContain('“Card 3”');
    cards[0].title = 'A very long title that goes on and on and on';
    expect(label({ kind: 'remove', itemId: 'i1' })).toContain('“A very long title that goes on…”');
    cards[0].title = 'Planning & layout';
  });

  it('names a design, not a page, for an edit made everywhere', () => {
    expect(label({ kind: 'remove', itemId: 'i1' }, true)).toBe('Remove “Planning & layout” from Cards in the Services design');
    // The nested placement sits in a design, whose owner is not a page.
    expect(
      listEditLabel(
        state,
        { kind: 'component', id: 'host' },
        'n2',
        'items',
        { kind: 'field', itemId: 'i2', field: 'title' },
        'Fallback',
        true
      )
    ).toBe('Edit Title of “Materials & colour” in Cards in the Host design');
  });

  it('names a row of a list still on its default items', () => {
    expect(listEditLabel(state, owner, 'n3', 'items', { kind: 'remove', itemId: 'i2' }, 'Fallback')).toBe(
      'Remove “Materials & colour” from Cards (Defaults on Home)'
    );
  });

  it('names a default row an edit still addresses by its default id', () => {
    const copy = placedItemId(owner, 'n1', 'i1');
    cards[0].id = copy;
    expect(label({ kind: 'remove', itemId: 'i1' })).toContain('“Planning & layout”');
    cards[0].id = 'i1';
  });

  it('keeps the generic label when the row is gone or the list is not there', () => {
    expect(listEditLabel(state, owner, 'n1', 'items', { kind: 'remove', itemId: 'gone' }, 'Fallback')).toBe('Fallback');
    expect(listEditLabel(state, owner, 'missing', 'items', { kind: 'insert' }, 'Fallback')).toBe('Fallback');
    expect(listEditLabel(state, owner, 'n1', 'nope', { kind: 'insert' }, 'Fallback')).toBe('Fallback');
  });
});
