/**
 * Handing a design branch's work on (#5178): Hand off to parent opens the conversation a fork was forked from with the
 * fork named in its message box (`@Child`), ready for the author to say what to bring back; a parent deleted since
 * gives way to a new conversation for it. Combine variations names the branches chosen on the Design Variations stage
 * in the open conversation's message box. Each only writes the draft: the author says what to do with the branches and
 * sends it themselves. Plain functions here; the actions themselves are lib/actions handOffToParent and
 * combineVariations.
 */
import type { ChatMention, ConversationLineage } from '@shared/api';
import { MAX_MENTIONS, mentionToken, messageMentions, sameMention } from '@shared/chat-mentions';

/** A conversation as a chip names it: by its ID, with the name it shows. */
export const conversationChip = (c: { id: string; title: string }): Extract<ChatMention, { kind: 'conversation' }> => ({
  kind: 'conversation',
  conversationId: c.id,
  label: c.title
});

/**
 * `draft` with a chip for each of `mentions` it does not name yet, after what the author had written and in the order
 * given, so a chip already there is never named twice and the words stay as they were. Null when that would name more
 * items than a message holds (MAX_MENTIONS): nothing is added then, rather than some of them.
 */
export function withChips(draft: string, mentions: readonly ChatMention[]): string | null {
  const named = messageMentions(draft);
  const added: ChatMention[] = [];
  for (const m of mentions) if (![...named, ...added].some((x) => sameMention(x, m))) added.push(m);
  if (!added.length) return draft;
  if (named.length + added.length > MAX_MENTIONS) return null;
  const head = draft.replace(/\s+$/, '');
  return `${head}${head ? ' ' : ''}${added.map(mentionToken).join(' ')} `;
}

/** What a fork's Hand off to parent opens: its parent while the project still has it, else a new conversation. */
export type HandoffTarget = { kind: 'parent'; id: string } | { kind: 'new' };

/**
 * Where conversation `child`'s work is handed: its parent, unless the list says it was deleted (`parentDeleted`, or
 * not listed once the list is read). Null for a conversation that was never forked.
 */
export function handoffTarget(
  child: { lineage?: (Pick<ConversationLineage, 'parentId'> & { parentDeleted?: true }) | null },
  list: readonly { id: string }[] | null
): HandoffTarget | null {
  const l = child.lineage;
  if (!l || typeof l.parentId !== 'string') return null;
  if (l.parentDeleted || (list && !list.some((c) => c.id === l.parentId))) return { kind: 'new' };
  return { kind: 'parent', id: l.parentId };
}
