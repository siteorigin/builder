/**
 * The copied component an author attaches to an AI chat message (#3476). While Copy component (#3467) holds one of the
 * open project's components, the composer offers to attach it; attached, it goes with the next message by its ID, so
 * "put this under the hero" names that exact component. Nothing of the clipboard reaches the AI unless it is attached.
 * Each conversation's unsent message has its own, kept in the store (State.chatCopiedComponent) and never saved.
 */
import type { ChatCopiedComponent } from '@shared/api';
import type { State } from '../store';
import { copiedHere } from './clipboard';

type Attached = State['chatCopiedComponent'];

/** The component attached to the unsent message of `conversationId`, if any. */
export const attachedCopyFor = (attached: Attached, conversationId: string | null | undefined): ChatCopiedComponent | null =>
  conversationId && Object.hasOwn(attached, conversationId) ? attached[conversationId] : null;

/** `attached` with `copy` attached to the unsent message of `conversationId`, or none when `copy` is null. */
export function withAttachedCopy(attached: Attached, conversationId: string, copy: ChatCopiedComponent | null): Attached {
  const now = attachedCopyFor(attached, conversationId);
  if (now?.definitionId === copy?.definitionId && now?.label === copy?.label) return attached;
  const next = { ...attached };
  if (copy) next[conversationId] = { definitionId: copy.definitionId, label: copy.label };
  else delete next[conversationId];
  return next;
}

/**
 * The copied component the composer offers to attach: the one Copy component holds, when it was copied in the project
 * open now and is still one of its components. Content copied from a page is never offered.
 */
export function copyToAttach(s: State): ChatCopiedComponent | null {
  const note = copiedHere(s);
  if (note?.kind !== 'component' || !s.snapshot || !Object.hasOwn(s.snapshot.state.components, note.definitionId)) return null;
  return { definitionId: note.definitionId, label: note.label };
}

/** What is left attached once a message carrying `sent` has gone: one attached since (another component) stays. */
export function afterSendCopy(attached: Attached, conversationId: string, sent: ChatCopiedComponent | undefined): Attached {
  if (!sent || attachedCopyFor(attached, conversationId)?.definitionId !== sent.definitionId) return attached;
  return withAttachedCopy(attached, conversationId, null);
}
