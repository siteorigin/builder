/**
 * Fork from here (#5173): a settled reply's own way to start a branch of the conversation from that point, with the
 * site's design as that reply's turn left it, or from the latest reply, with the conversation's design as it is now,
 * edits made to it since included (#5432). The chat says which replies can (main's fork points) and does the forking; each turn's foot offers
 * it through this context, so the turns themselves stay as they were memoized.
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { GitBranch } from 'lucide-react';
import type { ChatMessage, ConversationForkPoints } from '@shared/api';
import { settledReplies } from '@shared/conversation-fork';
import { api, toast } from '../../store';
import { Tooltip } from '../../components/Tooltip';

export interface TurnForks {
  /** Which replies can be forked with their design, once main has said; absent replies have yet to be checked. */
  points: ConversationForkPoints | null;
  /** Why no reply can be forked now (a read-only project, a fork under way), or null. */
  blocked: string | null;
  /**
   * The conversation's latest settled reply, as the chat has it now (shared/conversation-fork settledReplies): a fork
   * from it starts from the design as it is now, not as that reply left it.
   */
  latest: string | null;
  fork: (messageId: string) => void;
}

/**
 * What Fork from here makes, on the latest reply and on an earlier one (#5432). The latest starts from the
 * conversation's own design as it stands (forkStart): the site's, edits since included, while the conversation holds
 * it; its own branch's beside another's; and, with no design of its own, the one its latest reply left.
 */
export const FORK_HERE_LATEST =
  'A new conversation from this reply, starting from this conversation’s design as it is now, including any edits made to it since this reply';
export const FORK_HERE_EARLIER = 'A new conversation from this reply, starting from the design as this reply left it';

export const TurnForkContext = createContext<TurnForks | null>(null);

/** Why reply `id` can't be forked with its design, or null when it can (or has yet to be checked: main checks again). */
export function forkHereRefusal(forks: Pick<TurnForks, 'points' | 'blocked'>, id: string): string | null {
  if (forks.blocked) return forks.blocked;
  const point = forks.points?.replies[id];
  if (!point || point.available) return null;
  return 'The site’s design at this reply is no longer kept, so the conversation can’t be forked from here. You can fork from a later reply.';
}

/**
 * Where conversation `id` of opening `opening` can be forked from (`ai.forkPoints`), read again as its settled replies
 * change and as History changes (`stamp`: a turn's design can age out of it). Only the latest answer for what is on
 * screen is kept, so one for a conversation left meanwhile never shows.
 */
export function useForkPoints(
  conversation: { id: string; messages: ChatMessage[] } | null,
  opening: string | null,
  stamp: string
): ConversationForkPoints | null {
  const settled = conversation ? settledReplies(conversation.messages).map((r) => r.id) : [];
  const key = conversation && opening && settled.length ? `${opening}\n${conversation.id}\n${settled.join(',')}\n${stamp}` : null;
  const [known, setKnown] = useState<{ key: string; points: ConversationForkPoints } | null>(null);
  useEffect(() => {
    if (!key || !conversation || !opening) return;
    let live = true;
    void Promise.resolve()
      .then(() => api.ai.forkPoints(conversation.id, opening))
      .then(
        (points) => live && points && typeof points === 'object' && setKnown({ key, points }),
        // Unread, every reply is offered: main checks again as it forks.
        () => undefined
      );
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    if (!key || !known) return null;
    // The previous answer for the same conversation stays until the next arrives: a reply it doesn't know is unchecked.
    const [o, id] = key.split('\n');
    const [ko, kid] = known.key.split('\n');
    return o === ko && id === kid ? known.points : null;
  }, [key, known]);
}

/** A settled reply's Fork from here: offered on every reply, and when it can't be had, saying why on the button. */
export function ForkFromHere({ m }: { m: ChatMessage }) {
  const forks = useContext(TurnForkContext);
  if (!forks || m.role !== 'assistant' || !m.result || m.guest) return null;
  const why = forkHereRefusal(forks, m.id);
  return (
    <Tooltip label="Fork from here" state={why ?? (forks.latest === m.id ? FORK_HERE_LATEST : FORK_HERE_EARLIER)}>
      <button
        type="button"
        className="icon-btn sm turn-fork"
        aria-label="Fork from here"
        aria-disabled={why ? true : undefined}
        data-fork-from={m.id}
        // A reply that can't be forked says why when pressed too, for a reader who never sees the tooltip.
        onClick={() => (why ? toast(why, 'info') : forks.fork(m.id))}
      >
        <GitBranch aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
