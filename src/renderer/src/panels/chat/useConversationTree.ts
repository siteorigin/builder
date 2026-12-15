import { useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import { openDesignVariations } from '../../lib/actions';
import { designVariationsShown, familyMembers, hasBranches } from '../../lib/design-variations';
import { useConversationList } from './ConversationSwitcher';
import { useForkPoints, type TurnForks } from './TurnFork';
import type { TurnDirections } from './DesignDirections';
import { directionBranches } from '../../lib/design-directions';
import { settledReplies } from '@shared/conversation-fork';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@shared/content-mode';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { MessageBox } from './useMessageBox';

/** The conversation’s family: its branches, the replies it can be forked from, and the design directions tried. */
export function useConversationTree(chat: { state: ChatState; model: ChatModelState; box: MessageBox }) {
  const { conversation, snap, clearingHistory } = chat.state;
  const { configured } = chat.model;
  const { openNamed } = chat.box;

  /** A compaction asked for and not answered yet (#4543): a second press asks nothing more. */
  const compactingNow = useRef(false);
  // The project's conversations as the head shows them (#5173): the family's branch count and the open fork's parent,
  // and whether the family has branches for the Design Variations button (#5175).
  const conversationList = useConversationList(conversation, snap?.workspaceKey ?? null);
  const branched = !!conversation && !!conversationList && hasBranches(familyMembers(conversation, conversationList));
  // Which replies can be forked with their design (#5173), read again as History's kept turn designs change (one
  // recorded, or one aged out), never on every edit.
  const forkPoints = useForkPoints(conversation ?? null, snap?.workspaceKey ?? null, snap?.history?.turnStates ?? '');
  const chatHead = useRef<HTMLDivElement>(null);
  /** Forking (#5173), from the switcher, `/fork` or a reply: one at a time, set once `forkFrom` is. */
  const [forking, setForking] = useState(false);
  const forkRef = useRef<(opts: { throughMessageId?: string; title?: string }) => Promise<boolean>>(async () => false);
  const forkBusy = useRef(false);
  const turnBlocked = snap?.readOnly
    ? 'This project is open read-only here. You need edit access to create a branch.'
    : forking
      ? 'A branch is being created. Try again in a moment.'
      : clearingHistory
        ? 'The conversation history is being cleared.'
        : null;
  // The latest settled reply, which forks from the design as it is now (#5432): from the messages shown, so it moves on
  // the moment a reply settles, before main is asked again where the conversation can be forked from.
  const latestReply = conversation ? (settledReplies(conversation.messages).at(-1)?.id ?? null) : null;
  const comparing = useStore(designVariationsShown);
  const turnForks = useMemo<TurnForks>(
    () => ({
      points: forkPoints,
      blocked: turnBlocked,
      latest: latestReply,
      source: (id) => {
        const original = conversationList?.find((c) => c.id === id);
        return original && id !== conversation?.id ? { title: original.title, open: () => openNamed(id) } : null;
      },
      comparison: (messageId, ids) => {
        const parent = conversation?.id;
        if (comparing || !parent || !conversationList) return null;
        // Through a copied reply, only the original parent has these children. Later forks of the same reply
        // and variations tried since aren't part of this comparison.
        const kept = ids.filter((id) =>
          conversationList.some((c) => c.id === id && c.lineage?.parentId === parent && c.lineage.throughMessageId === messageId)
        );
        return kept.length ? () => void openDesignVariations({ select: [parent, ...kept] }) : null;
      },
      fork: (id) => void forkRef.current({ throughMessageId: id })
    }),
    [forkPoints, turnBlocked, latestReply, conversationList, conversation?.id, openNamed, comparing]
  );
  // Design directions (#5179): the branch each card of the open conversation has, from the list the head reads, and
  // the cards being branched now, by conversation (a fork's cards have the same IDs as its parent's).
  const directionsBusyRef = useRef(new Set<string>());
  const [directionsBusy, setDirectionsBusy] = useState<ReadonlySet<string>>(() => new Set());
  const branchDirectionsRef = useRef<(messageId: string, ids: string[], compare: boolean) => Promise<void>>(async () => undefined);
  const directionsBlocked = snap?.readOnly
    ? 'This project is open read-only here, so its directions can’t be tried.'
    : clearingHistory
      ? 'The conversation history is being cleared.'
      : contentModeOn(snap?.state)
        ? CONTENT_MODE_UNLOCK
        : !configured
          ? 'Set up an AI provider to try a direction.'
          : null;
  // The replies a branch is counted against are settled: a new message, not each streamed word, can change what is made.
  const directionMade = useMemo(
    () => directionBranches(conversation ?? null, conversationList),
    [conversation?.id, conversation?.messages.length, conversationList] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const turnDirections = useMemo<TurnDirections>(() => {
    const here = `${conversation?.id ?? ''}\n`;
    return {
      branches: directionMade,
      busy: new Set([...directionsBusy].filter((k) => k.startsWith(here)).map((k) => k.slice(here.length))),
      blocked: directionsBlocked,
      branch: (messageId, ids, compare) => void branchDirectionsRef.current(messageId, ids, compare),
      open: openNamed
    };
  }, [conversation?.id, directionMade, directionsBusy, directionsBlocked, openNamed]);

  return {
    compactingNow,
    conversationList,
    branched,
    chatHead,
    setForking,
    forkRef,
    forkBusy,
    turnBlocked,
    latestReply,
    comparing,
    turnForks,
    directionsBusyRef,
    setDirectionsBusy,
    branchDirectionsRef,
    turnDirections
  };
}

export type ConversationTree = ReturnType<typeof useConversationTree>;
