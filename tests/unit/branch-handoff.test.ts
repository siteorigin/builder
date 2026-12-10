/**
 * Handing a design branch's work on (#5178): which conversation Hand off to parent opens (the parent, or a new one once
 * it is deleted), and how it and Combine variations name branches in a message box, each once, after the author's words.
 */
import { describe, expect, it } from 'vitest';
import { MAX_MENTIONS, mentionToken, messageMentions } from '@shared/chat-mentions';
import { conversationChip, handoffTarget, withChips } from '../../src/renderer/src/lib/branch-handoff';

const chip = (id: string, title: string) => conversationChip({ id, title });

describe('withChips', () => {
  it('names each branch after what the author wrote, keeping their words', () => {
    const next = withChips('Bring the hero over from  ', [chip('c_dark', 'Editorial Dark')])!;
    expect(next).toBe(`Bring the hero over from ${mentionToken(chip('c_dark', 'Editorial Dark'))} `);
    expect(messageMentions(next)).toEqual([{ kind: 'conversation', conversationId: 'c_dark', label: 'Editorial Dark' }]);
    // An empty box holds the chips alone.
    expect(withChips('', [chip('c_a', 'A'), chip('c_b', 'B')])).toBe(
      `${mentionToken(chip('c_a', 'A'))} ${mentionToken(chip('c_b', 'B'))} `
    );
  });

  it('never names a branch twice, whatever it was called when it was named', () => {
    const had = `Merge ${mentionToken(chip('c_a', 'Old name'))} and`;
    const next = withChips(had, [chip('c_a', 'A'), chip('c_b', 'B'), chip('c_b', 'B')])!;
    expect(messageMentions(next).map((m) => (m.kind === 'conversation' ? m.conversationId : ''))).toEqual(['c_a', 'c_b']);
    expect(next.startsWith(had)).toBe(true);
    // Nothing new to name leaves the draft as it was.
    expect(withChips(next, [chip('c_b', 'B')])).toBe(next);
  });

  it('adds none rather than some when the message would name more than it holds', () => {
    const full = Array.from({ length: MAX_MENTIONS - 1 }, (_, i) => mentionToken(chip(`c_${i}`, `B${i}`))).join(' ');
    expect(withChips(full, [chip('c_x', 'X')])).not.toBeNull();
    expect(withChips(full, [chip('c_x', 'X'), chip('c_y', 'Y')])).toBeNull();
  });
});

describe('handoffTarget', () => {
  const fork = (parentId: string, parentDeleted?: true) => ({ lineage: { parentId, ...(parentDeleted ? { parentDeleted } : {}) } });

  it('opens the parent while the project still has it', () => {
    expect(handoffTarget(fork('c_root'), [{ id: 'c_root' }, { id: 'c_fork' }])).toEqual({ kind: 'parent', id: 'c_root' });
    // Before the list is read, the parent is taken to be there.
    expect(handoffTarget(fork('c_root'), null)).toEqual({ kind: 'parent', id: 'c_root' });
  });

  it('starts a new conversation once the parent is deleted', () => {
    expect(handoffTarget(fork('c_root', true), [{ id: 'c_root' }])).toEqual({ kind: 'new' });
    expect(handoffTarget(fork('c_root'), [{ id: 'c_fork' }])).toEqual({ kind: 'new' });
  });

  it('has nowhere to hand a conversation that was never forked', () => {
    expect(handoffTarget({}, [])).toBeNull();
    expect(handoffTarget({ lineage: null }, [])).toBeNull();
  });
});
