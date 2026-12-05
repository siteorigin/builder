/**
 * The copied component an author attaches to an AI chat message (#3476). While Copy component (#3467) holds one of the
 * open project's components, the composer offers to attach it; attached, it goes with the next message by its ID, so
 * "put this under the hero" names that exact component. Nothing of the clipboard reaches the AI unless it is attached.
 * Each conversation's unsent message has its own, kept in the store (State.chatCopiedComponent) and never saved. What
 * is offered is lib/clipboard's componentCopyHere, and what is attached its confirmedComponentCopy.
 */
import type { ChatCopiedComponent } from '@shared/api';

/** Each conversation's attached component, by conversation ID (State.chatCopiedComponent). */
type Attached = Record<string, ChatCopiedComponent>;

/** The component attached to the unsent message of `conversationId`, if any. */
export const attachedCopyFor = (attached: Attached | undefined, conversationId: string | null | undefined): ChatCopiedComponent | null =>
  attached && conversationId && Object.hasOwn(attached, conversationId) ? attached[conversationId] : null;

/** `attached` with `copy` attached to the unsent message of `conversationId`, or none when `copy` is null. */
export function withAttachedCopy(attached: Attached | undefined, conversationId: string, copy: ChatCopiedComponent | null): Attached {
  const now = attachedCopyFor(attached, conversationId);
  if (attached && now?.definitionId === copy?.definitionId && now?.label === copy?.label) return attached;
  const next = { ...attached };
  if (copy) next[conversationId] = { definitionId: copy.definitionId, label: copy.label };
  else delete next[conversationId];
  return next;
}

/** `attached` with the component attached to `from`'s unsent message moved to `to`'s, as its text and files are. */
export function moveAttachedCopy(attached: Attached | undefined, from: string, to: string): Attached {
  const copy = attachedCopyFor(attached, from);
  if (from === to || !copy) return attached ?? {};
  return withAttachedCopy(withAttachedCopy(attached, to, copy), from, null);
}

/** What is left attached once a message carrying `sent` has gone: one attached since (another component) stays. */
export function afterSendCopy(attached: Attached | undefined, conversationId: string, sent: ChatCopiedComponent | undefined): Attached {
  if (!sent || attachedCopyFor(attached, conversationId)?.definitionId !== sent.definitionId) return attached ?? {};
  return withAttachedCopy(attached, conversationId, null);
}
