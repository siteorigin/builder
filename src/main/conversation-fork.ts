/**
 * The editor's fork of an AI conversation (#5166), as main answers it: only in the opening of the project the editor
 * asked in, never in a project open read-only, and answered only while that opening lasts. The store is told how to
 * tell the opening has ended, so a fork it overtakes is never put in place.
 */
import type { Conversation } from '@shared/api';

/** Why a fork asked for in an opening that has ended was not made. */
const NOT_FORKED = 'The project changed, so the conversation was not forked.';

export async function forkInOpening(
  key: string,
  d: {
    /** The opening of the project the editor has now, if any. */
    openingKey(): string | null;
    /** Why the project can't be changed here, when it is open read-only. */
    readOnlyReason(): string | null | undefined;
    /** The store's fork, told whether the opening it was asked in is still the editor's. */
    fork(current: () => boolean): Promise<Conversation>;
  }
): Promise<Conversation> {
  const current = () => key === d.openingKey();
  if (!current()) throw new Error(NOT_FORKED);
  const blocked = d.readOnlyReason();
  if (blocked) throw new Error(blocked);
  let forked: Conversation;
  try {
    forked = await d.fork(current);
  } catch (e) {
    // Neither an earlier opening's failure nor its reason is this opening's to hear.
    throw current() ? e : new Error(NOT_FORKED);
  }
  // Made for an opening that ended as it was put in place: the editor asking now is another opening's, so it isn't
  // handed it, and isn't told it was not made either.
  if (!current()) throw new Error('The project changed while the conversation was being forked.');
  return forked;
}
