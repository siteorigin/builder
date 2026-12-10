/**
 * Organizing AI conversations (#4546): pinned ones stay at the top of their group, archived ones hide until asked for,
 * sections hold the author's order, and moving a conversation by hand (a drop, or Alt+Up and Alt+Down) never breaks the
 * pin order.
 */
import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@shared/api';
import {
  addSection,
  arrange,
  collapseSection,
  cycleFrom,
  EMPTY_ORGANIZATION,
  groupOrder,
  narrowing,
  normalizeOrganization,
  placeConversation,
  pruneOrganization,
  removeSection,
  renameSection,
  sectionOf,
  stepConversation,
  stepSection,
  visibleIds,
  withArchived,
  withPinned,
  type ConversationOrganization
} from '@shared/conversation-organization';

/** Conversations c_a … newest first, as the list comes from main. */
const convs = (...ids: string[]): ConversationSummary[] =>
  ids.map((id, i) => ({
    id: `c_${id}`,
    title: `Thread ${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: new Date(Date.UTC(2026, 11, 8, 12) - i * 60_000).toISOString(),
    prompts: [`Asked in ${id}`],
    replies: [],
    changes: []
  }));

const org = (o: Partial<ConversationOrganization>): ConversationOrganization => ({ ...EMPTY_ORGANIZATION, ...o });
const ids = (rows: { c: ConversationSummary }[]) => rows.map((r) => r.c.id);

describe('normalizeOrganization', () => {
  it('keeps a well-formed organization as it is', () => {
    const o = org({
      sections: [{ id: 's_one', name: 'Homepage', collapsed: true, ids: ['c_a', 'c_b'] }],
      inbox: ['c_c'],
      pinned: ['c_a'],
      archived: ['c_c']
    });
    expect(normalizeOrganization(JSON.parse(JSON.stringify(o)))).toEqual(o);
  });

  it('drops what is malformed and lists each conversation in one group at most', () => {
    expect(
      normalizeOrganization({
        sections: [
          { id: 's_one', name: '  Home   page ', ids: ['c_a', 'c_a', '../etc', 7, 'c_b'], collapsed: 'yes' },
          { id: 's_one', name: 'Duplicate ID', ids: [] },
          { id: 'bad id', name: 'Bad ID', ids: [] },
          { id: 's_two', name: '   ', ids: [] },
          { id: 's_three', name: 'Later', ids: ['c_b', 'c_c'] }
        ],
        inbox: ['c_c', 'c_d'],
        pinned: ['c_a', 'c_a', null],
        archived: 'c_b',
        extra: true
      })
    ).toEqual({
      sections: [
        { id: 's_one', name: 'Home page', ids: ['c_a', 'c_b'] },
        { id: 's_three', name: 'Later', ids: ['c_c'] }
      ],
      inbox: ['c_d'],
      pinned: ['c_a'],
      archived: []
    });
    expect(normalizeOrganization(null)).toEqual(EMPTY_ORGANIZATION);
    expect(normalizeOrganization('nonsense')).toEqual(EMPTY_ORGANIZATION);
  });

  it('prunes conversations that are gone from every list', () => {
    const o = org({
      sections: [{ id: 's_one', name: 'A', ids: ['c_a', 'c_gone'] }],
      inbox: ['c_gone', 'c_b'],
      pinned: ['c_gone'],
      archived: ['c_b']
    });
    expect(pruneOrganization(o, ['c_a', 'c_b'])).toEqual(
      org({ sections: [{ id: 's_one', name: 'A', ids: ['c_a'] }], inbox: ['c_b'], archived: ['c_b'] })
    );
  });
});

describe('arrange', () => {
  const list = convs('a', 'b', 'c', 'd', 'e');

  it('lists the conversations in no section newest first when none has been put in order', () => {
    const [none] = arrange(list, EMPTY_ORGANIZATION);
    expect(none.id).toBeNull();
    expect(ids(none.rows)).toEqual(['c_a', 'c_b', 'c_c', 'c_d', 'c_e']);
  });

  it('puts pinned conversations at the top of their own group, sections first, in the author’s order', () => {
    const o = org({
      sections: [{ id: 's_one', name: 'Homepage', ids: ['c_e', 'c_c', 'c_a'] }],
      inbox: ['c_d', 'c_b'],
      pinned: ['c_a', 'c_b']
    });
    const [section, none] = arrange(list, o);
    expect(section.name).toBe('Homepage');
    expect(ids(section.rows)).toEqual(['c_a', 'c_e', 'c_c']);
    expect(section.rows[0].pinned).toBe(true);
    expect(ids(none.rows)).toEqual(['c_b', 'c_d']);
  });

  it('lists a conversation not yet put in order first among those in no section', () => {
    const o = org({ inbox: ['c_c', 'c_b'] });
    expect(ids(arrange(convs('a', 'b', 'c'), o)[0].rows)).toEqual(['c_a', 'c_c', 'c_b']);
  });

  it('hides archived conversations until Show archived is on', () => {
    const o = org({ archived: ['c_b'] });
    const hidden = arrange(list, o)[0];
    expect(ids(hidden.rows)).not.toContain('c_b');
    expect(hidden.total).toBe(4);
    const shown = arrange(list, o, { showArchived: true })[0];
    expect(shown.rows.find((r) => r.c.id === 'c_b')?.archived).toBe(true);
    expect(shown.total).toBe(5);
  });

  it('narrows every group by the search, Unread and Pinned, and opens folded sections while it does', () => {
    const o = org({ sections: [{ id: 's_one', name: 'Folded', collapsed: true, ids: ['c_a', 'c_b'] }], pinned: ['c_b', 'c_c'] });
    const unread = new Set(['c_b', 'c_d']);
    expect(arrange(list, o)[0].collapsed).toBe(true);
    const groups = arrange(list, o, { unreadOnly: true }, unread);
    expect(groups.map((g) => ids(g.rows))).toEqual([['c_b'], ['c_d']]);
    expect(groups[0].collapsed).toBe(false);
    expect(arrange(list, o, { pinnedOnly: true }, unread).map((g) => ids(g.rows))).toEqual([['c_b'], ['c_c']]);
    const found = arrange(
      list.map((c) => (c.id === 'c_d' ? { ...c, prompts: ['Make the hero calmer'] } : c)),
      o,
      { query: 'calmer' }
    );
    expect(found.map((g) => ids(g.rows))).toEqual([[], ['c_d']]);
    expect(found[1].rows[0].match?.in).toBe('prompt');
  });

  it('cycles through the conversations listed now, skipping folded sections and wrapping at the ends', () => {
    const o = org({
      sections: [
        { id: 's_one', name: 'Folded', collapsed: true, ids: ['c_a'] },
        { id: 's_two', name: 'Open', ids: ['c_b'] }
      ]
    });
    const shown = visibleIds(arrange(list, o));
    expect(shown).toEqual(['c_b', 'c_c', 'c_d', 'c_e']);
    expect(cycleFrom(shown, 'c_b', 1)).toBe('c_c');
    expect(cycleFrom(shown, 'c_e', 1)).toBe('c_b');
    expect(cycleFrom(shown, 'c_b', -1)).toBe('c_e');
    // The open conversation isn't listed (folded away, archived or filtered out): the first, or going back, the last.
    expect(cycleFrom(shown, 'c_a', 1)).toBe('c_b');
    expect(cycleFrom(shown, 'c_a', -1)).toBe('c_e');
    expect(cycleFrom([], 'c_a', 1)).toBeNull();
  });

  it('says when moving by hand waits for the list to stop being narrowed', () => {
    expect(narrowing({})).toBe(false);
    expect(narrowing({ showArchived: true, query: '  ' })).toBe(false);
    expect(narrowing({ query: 'hero' })).toBe(true);
    expect(narrowing({ unreadOnly: true })).toBe(true);
    expect(narrowing({ pinnedOnly: true })).toBe(true);
  });
});

describe('moving a conversation', () => {
  const list = convs('a', 'b', 'c', 'd');

  it('drops one into a section before another conversation there, leaving the group it came from', () => {
    const o = org({ sections: [{ id: 's_one', name: 'One', ids: ['c_c'] }] });
    const moved = placeConversation(o, list, 'c_a', 's_one', 'c_c')!;
    expect(moved.sections[0].ids).toEqual(['c_a', 'c_c']);
    expect(sectionOf(moved, 'c_a')).toBe('s_one');
    expect(ids(arrange(list, moved)[1].rows)).toEqual(['c_b', 'c_d']);
    // Back out to no section, at its end.
    const back = placeConversation(moved, list, 'c_a', null, null)!;
    expect(sectionOf(back, 'c_a')).toBeNull();
    expect(groupOrder(back, list, null)).toEqual(['c_b', 'c_d', 'c_a']);
  });

  it('keeps pin order when a drop crosses the pinned conversations', () => {
    const o = org({ pinned: ['c_c', 'c_d'] });
    expect(groupOrder(o, list, null)).toEqual(['c_c', 'c_d', 'c_a', 'c_b']);
    // An unpinned conversation dropped above a pinned one lands just below the pinned ones.
    const up = placeConversation(o, list, 'c_b', null, 'c_c')!;
    // Stored as it lands, not left for the listing to sort out.
    expect(up.inbox).toEqual(['c_c', 'c_d', 'c_b', 'c_a']);
    expect(groupOrder(up, list, null)).toEqual(['c_c', 'c_d', 'c_b', 'c_a']);
    // A pinned one dropped at the end stays the last of the pinned.
    const down = placeConversation(o, list, 'c_c', null, null)!;
    expect(down.inbox).toEqual(['c_d', 'c_c', 'c_a', 'c_b']);
    // A pinned one dropped among the unpinned at the top is clamped back to where it was: nothing changes.
    expect(placeConversation(o, list, 'c_d', null, 'c_b')).toBeNull();
  });

  it('keeps pin order in a section, as stored', () => {
    const o = org({ sections: [{ id: 's_one', name: 'One', ids: ['c_a', 'c_b'] }], inbox: ['c_d', 'c_c'], pinned: ['c_a'] });
    // An unpinned conversation dropped above the pinned one lands just below it, and leaves the order it was in.
    const moved = placeConversation(o, list, 'c_c', 's_one', 'c_a')!;
    expect(moved.sections[0].ids).toEqual(['c_a', 'c_c', 'c_b']);
    expect(moved.inbox).toEqual(['c_d']);
  });

  it('changes nothing for a drop where it already is, or onto an unknown place', () => {
    const o = org({});
    expect(placeConversation(o, list, 'c_a', null, 'c_a')).toBeNull();
    expect(placeConversation(o, list, 'c_a', null, 'c_b')).toBeNull();
    expect(placeConversation(o, list, 'c_d', null, null)).toBeNull();
    expect(placeConversation(o, list, 'c_a', 's_missing', null)).toBeNull();
    expect(placeConversation(o, list, 'c_zz', null, null)).toBeNull();
  });

  it('steps one place with Alt+Up and Alt+Down, passing only conversations pinned as it is', () => {
    const o = org({ pinned: ['c_a'] });
    const down = stepConversation(o, list, 'c_b', 1)!;
    expect(down.to).toBeNull();
    expect(groupOrder(down.org, list, null)).toEqual(['c_a', 'c_c', 'c_b', 'c_d']);
    const up = stepConversation(down.org, list, 'c_b', -1)!;
    expect(groupOrder(up.org, list, null)).toEqual(['c_a', 'c_b', 'c_c', 'c_d']);
    // Already at the top of the unpinned ones, and there is no group before: it goes no further.
    expect(stepConversation(o, list, 'c_b', -1)).toBeNull();
    expect(stepConversation(o, list, 'c_d', 1)).toBeNull();
  });

  it('steps into the next or previous section at its edge, landing among those pinned as it is', () => {
    const o = org({
      sections: [
        { id: 's_one', name: 'One', ids: ['c_a', 'c_b'] },
        { id: 's_two', name: 'Two', ids: ['c_c'] }
      ],
      pinned: ['c_b', 'c_c']
    });
    // c_a, the last of One, steps down into Two below its pinned c_c.
    const down = stepConversation(o, list, 'c_a', 1)!;
    expect(down.to).toBe('s_two');
    expect(down.org.sections.map((s) => s.ids)).toEqual([['c_b'], ['c_c', 'c_a']]);
    // c_c, the first of Two and pinned, steps up into One as its last pinned conversation.
    const up = stepConversation(o, list, 'c_c', -1)!;
    expect(up.to).toBe('s_one');
    expect(groupOrder(up.org, list, 's_one')).toEqual(['c_b', 'c_c', 'c_a']);
    // From the last section down into the conversations in no section, at their top.
    const out = stepConversation(o, list, 'c_c', 1)!;
    expect(out.to).toBeNull();
    expect(groupOrder(out.org, list, null)).toEqual(['c_c', 'c_d']);
  });

  it('passes over archived conversations that are hidden', () => {
    const o = org({ archived: ['c_b'] });
    const down = stepConversation(o, list, 'c_a', 1, new Set(['c_b']))!;
    expect(groupOrder(down.org, list, null)).toEqual(['c_b', 'c_c', 'c_a', 'c_d']);
  });
});

describe('pins, archive and sections', () => {
  it('pins, archives and undoes each', () => {
    let o = withPinned(EMPTY_ORGANIZATION, 'c_a', true);
    o = withArchived(o, 'c_b', true);
    expect(o).toEqual(org({ pinned: ['c_a'], archived: ['c_b'] }));
    expect(withArchived(withPinned(o, 'c_a', false), 'c_b', false)).toEqual(EMPTY_ORGANIZATION);
  });

  it('adds, renames, folds, reorders and removes sections, whose conversations stay', () => {
    const list = convs('a', 'b');
    let o = addSection(EMPTY_ORGANIZATION, 'One', 's_one');
    o = addSection(o, 'Two', 's_two');
    o = placeConversation(o, list, 'c_b', 's_one', null)!;
    o = renameSection(o, 's_one', 'Homepage');
    o = collapseSection(o, 's_one', true);
    expect(o.sections[0]).toEqual({ id: 's_one', name: 'Homepage', collapsed: true, ids: ['c_b'] });
    expect(collapseSection(o, 's_one', false).sections[0]).toEqual({ id: 's_one', name: 'Homepage', ids: ['c_b'] });
    o = stepSection(o, 's_two', -1)!;
    expect(o.sections.map((s) => s.id)).toEqual(['s_two', 's_one']);
    expect(stepSection(o, 's_two', -1)).toBeNull();
    expect(stepSection(o, 's_one', 1)).toBeNull();
    o = removeSection(o, 's_one');
    expect(o.sections.map((s) => s.id)).toEqual(['s_two']);
    expect(ids(arrange(list, o)[1].rows)).toEqual(['c_a', 'c_b']);
  });
});

describe('families in the list (#5173)', () => {
  /** `child` forked from `parent`, with its parent's own ancestors after it. */
  const forked = (c: ConversationSummary, parent: string, ancestorIds: string[] = []): ConversationSummary => ({
    ...c,
    lineage: { rootId: ancestorIds.at(-1) ?? parent, parentId: parent, parentTitle: 'x', throughMessageId: 'm', turnNumber: 1, ancestorIds }
  });
  const shown = (org: ConversationOrganization, list: ConversationSummary[]) =>
    arrange(list, org).flatMap((g) => g.rows.map((r) => `${'-'.repeat(r.depth ?? 0)}${r.c.id}`));

  it('lists each branch under the conversation it was forked from, so two parents of the same name are told apart', () => {
    // Newest first: Green (from the second Homepage), then Blue (from the first), then the two Homepages.
    const [green, blue, home1, home2] = convs('green', 'blue', 'home1', 'home2');
    const list = [forked(green, 'c_home2'), forked(blue, 'c_home1'), { ...home1, title: 'Homepage' }, { ...home2, title: 'Homepage' }];
    expect(shown(EMPTY_ORGANIZATION, list)).toEqual(['c_home1', '-c_blue', 'c_home2', '-c_green']);
  });

  it('keeps the author’s order among the top rows and among each one’s branches, and pinned ones first', () => {
    const [a, b, c, d, e] = convs('a', 'b', 'c', 'd', 'e');
    // d forked from a; e from d; b from a. The author put them c, e, a, b, d.
    const list = [a, forked(b, 'c_a'), c, forked(d, 'c_a'), forked(e, 'c_d', ['c_a'])];
    const org: ConversationOrganization = { ...EMPTY_ORGANIZATION, inbox: ['c_c', 'c_e', 'c_a', 'c_b', 'c_d'] };
    expect(shown(org, list)).toEqual(['c_c', 'c_a', '-c_b', '-c_d', '--c_e']);
    // A pinned branch leads with the pinned ones, on its own; its own branch hangs under the next ancestor listed with
    // it, in the author's order among that one's branches.
    expect(shown({ ...org, pinned: ['c_d'] }, list)).toEqual(['c_d', 'c_c', 'c_a', '-c_e', '-c_b']);
    // A branch whose parent is filtered out hangs under its next ancestor listed.
    const narrowed = arrange(list, org, { unreadOnly: true }, new Set(['c_a', 'c_e']));
    expect(narrowed.flatMap((g) => g.rows.map((r) => `${'-'.repeat(r.depth ?? 0)}${r.c.id}`))).toEqual(['c_a', '-c_e']);
  });

  it('lists rows of no family, and a lineage that loops, as they were', () => {
    const [a, b] = convs('a', 'b');
    expect(shown(EMPTY_ORGANIZATION, [a, b])).toEqual(['c_a', 'c_b']);
    // Each is listed once, whatever its lineage says.
    expect(shown(EMPTY_ORGANIZATION, [forked(a, 'c_b'), forked(b, 'c_a')])).toEqual(['c_a', '-c_b']);
  });
});

describe('moving a conversation with its family (#5173)', () => {
  const forked = (c: ConversationSummary, parent: string): ConversationSummary => ({
    ...c,
    lineage: { rootId: parent, parentId: parent, parentTitle: 'x', throughMessageId: 'm', turnNumber: 1, ancestorIds: [] }
  });
  const shown = (org: ConversationOrganization | null | undefined, list: ConversationSummary[]) =>
    arrange(list, org!).flatMap((g) => g.rows.map((r) => `${'-'.repeat(r.depth ?? 0)}${r.c.id}`));
  // Parent A with branches B1 and B2, and C of no family, put in the order A, B1, B2, C.
  const [a, b1, b2, c] = convs('a', 'b1', 'b2', 'c');
  const list = [a, forked(b1, 'c_a'), forked(b2, 'c_a'), c];
  const org: ConversationOrganization = { ...EMPTY_ORGANIZATION, inbox: ['c_a', 'c_b1', 'c_b2', 'c_c'] };

  it('moves a conversation past a whole family, and a parent with its branches, so each move shows', () => {
    expect(shown(org, list)).toEqual(['c_a', '-c_b1', '-c_b2', 'c_c']);
    // Up from below the family: above it, not between the parent and its branches.
    expect(shown(stepConversation(org, list, 'c_c', -1)?.org, list)).toEqual(['c_c', 'c_a', '-c_b1', '-c_b2']);
    // The parent down: its branches go with it.
    expect(shown(stepConversation(org, list, 'c_a', 1)?.org, list)).toEqual(['c_c', 'c_a', '-c_b1', '-c_b2']);
  });

  it('moves a branch among its parent’s branches only', () => {
    expect(shown(stepConversation(org, list, 'c_b1', 1)?.org, list)).toEqual(['c_a', '-c_b2', '-c_b1', 'c_c']);
    // First or last under its parent, it goes no further.
    expect(stepConversation(org, list, 'c_b1', -1)).toBeNull();
    expect(stepConversation(org, list, 'c_b2', 1)).toBeNull();
  });

  it('takes a drop only where it would show', () => {
    // Between the parent and its branches, or a branch out from under its parent: refused, not snapped back.
    expect(placeConversation(org, list, 'c_c', null, 'c_b1')).toBeNull();
    expect(placeConversation(org, list, 'c_b1', null, null)).toBeNull();
    // Just above the row after its family, a branch is its parent's last.
    expect(shown(placeConversation(org, list, 'c_b1', null, 'c_c'), list)).toEqual(['c_a', '-c_b2', '-c_b1', 'c_c']);
    // Into its own family: nothing.
    expect(placeConversation(org, list, 'c_a', null, 'c_b2')).toBeNull();
    // Among its parent's branches, and a family dropped as a whole.
    expect(shown(placeConversation(org, list, 'c_b2', null, 'c_b1'), list)).toEqual(['c_a', '-c_b2', '-c_b1', 'c_c']);
    expect(shown(placeConversation(org, list, 'c_a', null, null), list)).toEqual(['c_c', 'c_a', '-c_b1', '-c_b2']);
    // Into a section, a parent takes its branches.
    const sectioned = addSection(org, 'Drafts', 's_d');
    const moved = placeConversation(sectioned, list, 'c_a', 's_d', null);
    expect(moved?.sections[0].ids).toEqual(['c_a', 'c_b1', 'c_b2']);
    expect(shown(moved, list)).toEqual(['c_a', '-c_b1', '-c_b2', 'c_c']);
  });

  it('works a move out among the rows listed, an archived parent hidden, and puts it back where it was', () => {
    // A (archived, not shown), X, B (forked from A), Y: listed X, B, Y.
    const [ra, rx, rb, ry] = convs('a', 'x', 'b', 'y');
    const rows = [ra, rx, forked(rb, 'c_a'), ry];
    const kept: ConversationOrganization = { ...EMPTY_ORGANIZATION, inbox: ['c_a', 'c_x', 'c_b', 'c_y'], archived: ['c_a'] };
    const hidden = new Set(['c_a']);
    const listed = (o: ConversationOrganization | null | undefined) => arrange(rows, o!).flatMap((g) => g.rows.map((r) => r.c.id));
    expect(listed(kept)).toEqual(['c_x', 'c_b', 'c_y']);
    const dropped = placeConversation(kept, rows, 'c_y', null, 'c_x', hidden);
    expect(listed(dropped)).toEqual(['c_y', 'c_x', 'c_b']);
    expect(dropped?.inbox).toEqual(['c_y', 'c_a', 'c_x', 'c_b']);
    const stepped = stepConversation(kept, rows, 'c_b', 1, hidden);
    expect(listed(stepped?.org)).toEqual(['c_x', 'c_y', 'c_b']);
    expect(stepped?.org.inbox).toEqual(['c_a', 'c_x', 'c_y', 'c_b']);
  });

  it('takes a parent’s hidden archived branches with it into another section', () => {
    // P with its archived branch C, then X; the section Drafts, empty.
    const [rp, rc, rx] = convs('p', 'c', 'x');
    const rows = [rp, forked(rc, 'c_p'), rx];
    const kept = addSection({ ...EMPTY_ORGANIZATION, inbox: ['c_p', 'c_c', 'c_x'], archived: ['c_c'] }, 'Drafts', 's_d');
    const hidden = new Set(['c_c']);
    expect(placeConversation(kept, rows, 'c_p', 's_d', null, hidden)?.sections[0].ids).toEqual(['c_p', 'c_c']);
    // Up from the top of the conversations in no section, into the section above.
    expect(stepConversation(kept, rows, 'c_p', -1, hidden)?.org.sections[0].ids).toEqual(['c_p', 'c_c']);
    // Within its own group, a hidden branch stays where it was.
    expect(stepConversation(kept, rows, 'c_p', 1, hidden)?.org.inbox).toEqual(['c_c', 'c_x', 'c_p']);
  });
});
