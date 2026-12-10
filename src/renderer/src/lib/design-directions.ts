/**
 * Which conversation each design direction card (#5179) was branched into, as the chat works it out from the project's
 * conversations list: a card's Try this direction reads Open variation once there is one.
 */
import type { ChatMessage } from '@shared/api';
import { promptsOf } from '@shared/conversations';

/** How a card is known across the chat: the reply that proposed it and its own ID. */
export const directionKey = (messageId: string, directionId: string): string => `${messageId}\n${directionId}`;

/**
 * The branch made for each card of conversation `shown`, from the project's conversations (`list`): a conversation
 * forked from one of its replies for one of that reply's cards. The first made, when there are two. One never sent its
 * direction (stopped, or turned away, as it was made) asks nothing the reply hadn't, so it is not counted: its card
 * offers Try this direction again, which sends the direction to it.
 */
export function directionBranches(
  shown: { id: string; messages: ChatMessage[] } | null,
  list: ReadonlyArray<{
    id: string;
    createdAt: string;
    prompts?: string[];
    lineage?: { parentId: string; throughMessageId: string; directionId?: string };
  }> | null
): Map<string, string> {
  const out = new Map<string, string>();
  if (!shown || !list) return out;
  /** How many requests conversation `shown` had made by reply `id`: as many as a branch forked there starts with. */
  const askedBy = new Map<string, number>();
  const asked = (id: string) => {
    if (!askedBy.has(id)) {
      const at = shown.messages.findIndex((m) => m?.id === id);
      askedBy.set(id, at < 0 ? -1 : promptsOf(shown.messages.slice(0, at + 1)).length);
    }
    return askedBy.get(id)!;
  };
  const made = list
    .filter((c) => c.lineage?.parentId === shown.id && !!c.lineage.directionId)
    .filter((c) => !c.prompts || c.prompts.length > asked(c.lineage!.throughMessageId))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  for (const c of made) {
    const key = directionKey(c.lineage!.throughMessageId, c.lineage!.directionId!);
    if (!out.has(key)) out.set(key, c.id);
  }
  return out;
}
