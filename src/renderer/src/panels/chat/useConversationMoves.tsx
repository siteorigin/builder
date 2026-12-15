import { useEffect, useRef, useState } from 'react';
import type { BranchDirectionsResult, ConversationSummary } from '@shared/api';
import {
  api,
  getState,
  setState,
  noteUnread,
  shownRun,
  toast,
  useStore,
  confirmDialog,
  carryChatDraft,
  openThread,
  afterEditsOpen,
  EditsNotSaved,
  openConversationAfterEdits,
  navigationMark,
  openRunThread,
  replaceThread,
  errorText
} from '../../store';
import { draftFor, withDraft } from '../../lib/chatDrafts';
import { withoutCrops } from '../../lib/comment-pins';
import { retargetDrops } from '../../lib/chat-drop';
import { localServerKey } from '@shared/local';
import { sameChatModel, type ChatModel } from '../../lib/chatModel';
import { CHAT_FOCUS_WAIT_MS } from '../../lib/page-start';
import { handOffToParent, openDesignVariations } from '../../lib/actions';
import type { HandOffSubject } from './ConversationSwitcher';
import { directionBranches, directionKey } from '../../lib/design-directions';
import { storedDirections } from '@shared/design-directions';
import { settledReplies } from '@shared/conversation-fork';
import { clearRefusal, waitingQuestion } from '../../lib/chatQuestions';
import { afterOrganizing, type ConversationListing } from '../Conversations';
import { clearHistoryDetails, designsLost } from '../../lib/conversation-edits';
import { FOLLOW_PX } from './layout';
import { slashCommand } from '../../lib/slashCommands';
import { transcriptMarkdown } from './transcript';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatShortcuts } from './useChatShortcuts';
import type { MessageBox } from './useMessageBox';
import type { ChatRecipient } from './useChatRecipient';
import type { Starters } from './useStarters';
import type { ConversationTree } from './useConversationTree';

/** Some request is admitted, going or waiting its turn: clearing the history waits for every one. */
export const aiAdmitted = () => {
  const s = getState();
  return !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0;
};

/** Moves between conversations: opening, starting, forking, managing, handing off, copying and clearing them. */
export function useConversationMoves(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  shortcuts: ChatShortcuts;
  box: MessageBox;
  recipient: ChatRecipient;
  starters: Starters;
  tree: ConversationTree;
}) {
  const { snap } = chat;
  const {
    conversation,
    runThreadId,
    hasDraft,
    draftsElsewhere,
    aiOpen,
    setDraftBox,
    draftFirst,
    draftButton,
    logRef,
    taRef,
    setGuideOpen,
    openChats,
    following,
    lastTop,
    jumping,
    opened,
    setAway,
    sending,
    setAnnounce,
    clearingHistory,
    setClearingHistory,
    focusComposer,
    focusLost,
    focusOpened
  } = chat.state;
  const { chatModel, waitingForDevice, defaultModel, configured, anyConnected, msgs } = chat.model;
  const { sendingNow } = chat.shortcuts;
  const { openNamedRef, openNamed } = chat.box;
  const { composerRecipient, freshing } = chat.recipient;
  const { moveWidened } = chat.starters;
  const { conversationList, chatHead, setForking, forkRef, forkBusy, directionsBusyRef, setDirectionsBusy, branchDirectionsRef } =
    chat.tree;

  // Switching conversations shows that conversation's own draft; a failed switch stays where it was. A reply that
  // arrives after the project changed is not this project's.
  const opening = snap.workspaceKey;
  const stillOpen = () => getState().snapshot?.workspaceKey === opening;
  const focusTitle = () =>
    requestAnimationFrame(() => {
      if (focusLost()) chatHead.current?.querySelector<HTMLElement>('[data-conversation-switcher]')?.focus();
    });
  // Only the latest switch shows, and a thread whose request is still going is shown as main has it (openThread).
  const show = (
    pending: Parameters<typeof openThread>[0],
    unsent?: Parameters<typeof openThread>[2],
    asked: Element | null = document.activeElement
  ) =>
    void openThread(pending, opening, unsent).then(
      (shown) => shown && focusOpened(asked),
      (e: Error) => {
        if (!stillOpen()) return;
        toast(errorText(e) || 'Could not open that conversation.', 'error');
        focusTitle();
      }
    );
  // A conversation chip of a sent message opens the conversation it names (#5174); the open one's brings the author
  // back to the message box. One deleted since says so in words.
  openNamedRef.current = (id) => {
    if (id === conversation?.id) return void focusComposer();
    show((current) =>
      openConversationAfterEdits(id, current).catch((e: Error) => {
        throw !(e instanceof EditsNotSaved) && /Unknown conversation|deleted/.test(errorText(e))
          ? new Error('That conversation is no longer in this project.')
          : new Error(errorText(e));
      })
    );
  };
  /**
   * Hand the open fork's work to the conversation it was forked from (#5178): that one opens with this branch named in
   * its message box, or a new conversation does once it is deleted.
   */
  /** Hand fork `c` (the open one unless the switcher's tree names another) off to its parent (#5178). */
  const handOff = (c?: HandOffSubject, list: ConversationSummary[] | null = conversationList) => {
    if (c) return void handOffToParent(c, opening, list);
    if (!conversation) return;
    const listed = conversationList?.find((x) => x.id === conversation.id);
    void handOffToParent(
      { id: conversation.id, title: conversation.title, lineage: listed?.lineage ?? conversation.lineage },
      opening,
      conversationList
    );
  };
  /**
   * Branch design directions (#5179): cards `ids` of reply `messageId` in the open conversation. A card with a branch
   * already opens it, and Compare all directions with every card branched shows them; otherwise main makes the branches
   * that are missing, each tried as a variation, and then Compare all directions shows the conversation beside every
   * branch in Design Variations, while they are tried, and Try this direction says where its variation is.
   */
  const branchDirections = async (messageId: string, ids: string[], compare: boolean) => {
    const asked = getState();
    const shown = asked.conversation;
    if (!shown || !ids.length) return;
    /** Moves between conversations asked for by the click: one begun since, even if not shown yet, is the author's. */
    const nav = navigationMark();
    const known = directionBranches(shown, conversationList);
    const made = ids.map((id) => known.get(directionKey(messageId, id)) ?? null);
    const side = (branches: string[]) => openDesignVariations({ select: [shown.id, ...branches], asked });
    if (!compare && made[0]) return openNamed(made[0]);
    if (compare && made.every((b): b is string => !!b)) return void side(made as string[]);
    if (!configured) return toast('Set up an AI provider to try a direction.', 'info');
    const keys = ids.map((id) => `${shown.id}\n${directionKey(messageId, id)}`);
    if (keys.some((k) => directionsBusyRef.current.has(k))) return;
    const mark = (on: boolean) => {
      for (const k of keys) directionsBusyRef.current[on ? 'add' : 'delete'](k);
      setDirectionsBusy(new Set(directionsBusyRef.current));
    };
    mark(true);
    let r: BranchDirectionsResult;
    try {
      r = await api.ai.branchDirections(shown.id, opening, messageId, ids, composerRecipient());
    } catch (e) {
      r = { ok: false, message: errorText(e) || 'Could not try those directions.' };
    } finally {
      mark(false);
    }
    if (!stillOpen()) return;
    if (r.branches?.length) setState({ conversationsEdited: getState().conversationsEdited + 1 });
    if (!r.ok) return void toast(r.message ?? 'Could not try those directions.', 'error');
    const branches = r.branches ?? [];
    /**
     * Whether the author is where they asked from: only then does the answer take them anywhere. Choosing in the
     * manager, whose opening claims the chat only once it is read, or sending, counts as having moved, as for a fork.
     */
    const stayed = () =>
      stillOpen() && getState().conversation?.id === shown.id && navigationMark() === nav && !managingNow.current && !sendingNow.current;
    if (compare) {
      if (r.message) toast(r.message, 'info');
      return void (stayed() && side(branches.map((b) => b.conversationId)));
    }
    const b = branches[0];
    if (!b) return void (r.message && toast(r.message, 'info'));
    const title = storedDirections(shown.messages.find((m) => m.id === messageId)?.result?.directions).find((d) => d.id === ids[0])?.title;
    const named = `“${title ?? 'That direction'}”`;
    const open = { label: 'Open', run: () => openNamed(b.conversationId) };
    // Made before: opened, as Open variation would have, unless the author has gone elsewhere meanwhile.
    if (b.existing) {
      if (r.message) toast(r.message, 'info', open);
      else if (stayed()) openNamed(b.conversationId);
      else toast(`${named} already has a variation.`, 'info', open);
      return;
    }
    if (!b.runId) return void toast(r.message ?? `A branch was made for ${named}, but its variation couldn’t be tried.`, 'error', open);
    toast(`${named} is being tried as a variation, in a branch of its own.`, 'success', open);
  };
  branchDirectionsRef.current = branchDirections;
  /** Back to the thread the request runs in, taken now, before the request can end: its question waits there. */
  const toRunThread = (id = runThreadId) => void openRunThread(id).then((shown) => shown && focusComposer());

  // Earlier conversations, managed: found, named and deleted one at a time (issue 235), in the opening of the project
  // the list was read from. Another project opening closes it.
  const [managing, setManaging] = useState<{ opening: string; listing: ConversationListing; opener: HTMLElement | null } | null>(null);
  /** The manager open now, for a fork finishing after it opened: what it opens next is the author's choice (#5173). */
  const managingNow = useRef(managing);
  managingNow.current = managing;
  useEffect(() => {
    if (managing && managing.opening !== snap.workspaceKey) setManaging(null);
  }, [managing, snap.workspaceKey]);
  /** The conversation open now, copied as Markdown (#4541): what was asked and answered in order, attachments by name. */
  const copyChat = (): Promise<boolean> => {
    const c = getState().conversation;
    if (!c?.messages.length) return Promise.resolve(false);
    return Promise.resolve()
      .then(() => {
        const { markdown, truncated } = transcriptMarkdown(c, getState().snapshot?.history);
        return (navigator.clipboard?.writeText(markdown) ?? Promise.reject(new Error('No clipboard'))).then(() => truncated);
      })
      .then(
        (truncated) => (
          toast(
            truncated
              ? 'Copied the start of the conversation as Markdown. It is too long to copy whole.'
              : 'Copied the conversation as Markdown.',
            truncated ? 'info' : 'success'
          ),
          true
        ),
        () => (toast('Could not copy the conversation. Try again.', 'error'), false)
      );
  };
  /**
   * A message left unsent in a new conversation that was never saved (`draftId`), offered back by the switcher (#5430),
   * picked up in a new conversation of its own with everything attached to it and the model it was to go to.
   */
  const recoverDraft = (draftId: string) =>
    show(api.ai.newConversation(), (c) => {
      moveWidened(draftId, c.id);
      return carryChatDraft(draftId, c.id);
    });
  /** A Clear history being asked about, as main reads what it would lose (#5429). */
  const askingClear = useRef(false);
  /**
   * Clear history (the switcher's More actions): every conversation of the project goes, once the author says so.
   * Unsent drafts belong to the conversations being removed, so they go with them. A request saves its own thread when
   * it ends, which would bring a cleared conversation back, so it waits for every request to end.
   */
  const askClearHistory = (opener?: HTMLElement | null) => {
    // The designs that go with them are read from main as it is asked (#5429): each conversation's that isn't on the
    // canvas can't be reopened once it goes. Chosen again meanwhile, it asks nothing more.
    if (askingClear.current) return;
    askingClear.current = true;
    const held = () => !stillOpen() || !!getState().snapshot?.readOnly || aiAdmitted() || sendingNow.current;
    // A key that would act (Enter, Space, Escape) pressed before the question is up, where the keyboard is left by the
    // menu it was chosen from (the switcher's title, or nothing yet), answers it as its safe choice would, as the question
    // itself takes such a key: nothing is cleared, and the title does not open the switcher behind the question. A key
    // anywhere else (another control, the message box) goes on as pressed.
    let answered = false;
    const early = (e: KeyboardEvent) => {
      const t = e.target;
      if (
        !['Enter', ' ', 'Escape'].includes(e.key) ||
        !(t === document.body || t === document.documentElement || (!!opener && t === opener))
      )
        return;
      answered = true;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', early, true);
    const stopEarly = () => window.removeEventListener('keydown', early, true);
    void designsLost(null, opening)
      .then((lost) =>
        (stopEarly(), answered || held())
          ? undefined
          : confirmDialog({
              title: 'Clear AI conversation history?',
              body: 'Every AI conversation in this project is deleted, including this one and any message you haven’t sent yet.',
              details: [...clearHistoryDetails(lost), { kind: 'final', text: 'Deleted conversations can’t be brought back.' }],
              confirmLabel: 'Clear history',
              tone: 'danger',
              icon: 'delete',
              // Back to the switcher's title, which has the keyboard by then or is about to.
              opener
            }).then((ok) => ok === true && !held() && clearHistory(lost))
      )
      .finally(() => (stopEarly(), (askingClear.current = false)));
  };

  // A sent comment pin's Show in chat (#4548): its turn, once the conversation it was sent in shows with it. The message
  // that asked is shown at the top, its turn under it, and the log stops following its end, as Find's jump does.
  const chatReveal = useStore((s) => s.chatReveal);
  /** How long Show in chat waits for its turn to show. */
  const CHAT_REVEAL_WAIT_MS = 10000;
  useEffect(() => {
    if (!chatReveal) return;
    // A conversation read from its file can take a while: the turn is waited for longer than the composer's focus is.
    if (chatReveal.workspaceKey !== snap.workspaceKey || Date.now() - chatReveal.at > CHAT_REVEAL_WAIT_MS)
      return void setState({ chatReveal: null });
    if (!aiOpen || conversation?.id !== chatReveal.conversationId) return;
    const at = msgs.findIndex((m) => m.role === 'assistant' && m.runId === chatReveal.runId);
    const log = logRef.current;
    if (at < 0 || !log) return;
    const asked = msgs[at - 1]?.role === 'user' ? msgs[at - 1] : msgs[at];
    const el = Array.from(log.querySelectorAll<HTMLElement>('[data-message-id]')).find((n) => n.dataset.messageId === asked.id);
    if (!el) return;
    setState({ chatReveal: null });
    following.current = false;
    jumping.current = false;
    opened.current = null;
    el.scrollIntoView({ block: 'start' });
    // Where the jump landed is the reader's place: its scroll event, down the log near its end, never follows the end.
    lastTop.current = log.scrollTop;
    setAway(log.scrollHeight - log.scrollTop - log.clientHeight >= FOLLOW_PX);
    setAnnounce('Showing the pins’ request in the conversation.');
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // A draft, even one with only attachments, can be left in the switcher and picked up later. Only a completely
  // blank chat has nothing to put aside. The header, switcher and Command Menu share this decision.
  // Starting a chat is local. A missing model, including a pinned model that was unloaded, only blocks sending.
  const blank = !msgs.length && !conversation?.named && !hasDraft;
  const newBlocked = clearingHistory
    ? 'The conversation history is being cleared.'
    : sending
      ? 'Your message is still being sent.'
      : blank
        ? 'This conversation is new already.'
        : null;
  /** Nothing connected and nothing to switch to: the empty chat is where AI is set up (#6137). */
  const settingUp = !configured && !waitingForDevice && !anyConnected;
  // Before a chat can start, the conversation bar holds nothing to reach: it shows once there is an earlier conversation, a
  // name, or a draft here or in a conversation left unsent, so past chats stay reachable with no provider. Until the list
  // is known it stays away, so a first visit never shows it and then takes it back.
  const headShown =
    !!conversation && !(settingUp && blank && !draftFirst && !draftsElsewhere && !conversationList?.some((c) => c.id !== conversation.id));
  const draftLink = !configured && !draftFirst && conversation && (hasDraft || !msgs.length) && (
    <button
      ref={draftButton}
      type="button"
      className="link-btn"
      onClick={() => {
        setDraftBox('manual');
        focusComposer();
      }}
    >
      {hasDraft ? 'Edit unsent draft' : 'Write a draft first'}
    </button>
  );
  // The editor's Command menu and the composer's / commands lead to the same local controls.
  const showChatMenu = (name: 'guide' | 'chats') => {
    // With no conversation bar (nothing earlier to reach), the list says so itself.
    if (name === 'chats') return openChats.current ? openChats.current() : manageConversations(null);
    (taRef.current ?? chatHead.current?.querySelector<HTMLElement>('[data-conversation-switcher]'))?.focus();
    setGuideOpen('editing');
  };
  const chatCommand = useStore((s) => s.chatCommand);
  useEffect(() => {
    if (!chatCommand) return;
    if (chatCommand.workspaceKey !== snap.workspaceKey) return void setState({ chatCommand: null });
    // Asked from the menu a moment ago: one that waited longer (the chat put away meanwhile) is let go.
    if (Date.now() - chatCommand.at > CHAT_FOCUS_WAIT_MS) return void setState({ chatCommand: null });
    if (!aiOpen || !conversation) return;
    setState({ chatCommand: null });
    if (chatCommand.kind === 'guide' || chatCommand.kind === 'chats') return showChatMenu(chatCommand.kind);
    if (chatCommand.kind === 'compare') {
      void openDesignVariations().then((opened) => {
        if (!opened && stillOpen()) focusTitle();
      });
      return;
    }
    // The menu left focus on nothing for a new conversation to take (CommandMenu claims it): one that doesn't open
    // gives the keyboard the conversation's title, so it is still in the chat.
    if (clearingHistory || sending) return void (toast('Try again when the AI finishes.', 'info'), focusTitle());
    if (chatCommand.kind === 'new') {
      // As the New conversation button does: a draft stays with the conversation it was written in.
      if (blank && configured) return void focusComposer();
      if (newBlocked) return void (toast(newBlocked, 'info'), focusTitle());
      // Focus that is still on nothing once it opens is the composer's; put anywhere meanwhile, it stays there.
      return show(api.ai.newConversation(), undefined, null);
    }
    manageConversations(null);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Find, rename or delete (issue 235): the manager, over the list as main has it once any organizing has saved.
   * `opener` is the switcher's title it was chosen under, which the switcher has gone from by the time the list is read:
   * the manager gives focus back to it as it closes, and so does a listing that is empty or fails. Asked for from the
   * Command Menu, it is the title all the same, so closing the manager leaves the keyboard in the chat.
   */
  const manageConversations = (opener: HTMLElement | null) => {
    const title = opener ?? chatHead.current?.querySelector<HTMLElement>('[data-conversation-switcher]') ?? null;
    void afterOrganizing()
      .then(() => api.ai.conversations({ design: true }))
      .then(
        (listing) => {
          if (!stillOpen()) return;
          if (!listing.list.length) {
            toast('No earlier conversations yet.', 'info');
            return focusTitle();
          }
          noteUnread(listing.list);
          setManaging({ opening, listing, opener: title });
        },
        (e: Error) => {
          if (!stillOpen()) return;
          toast(errorText(e) || 'Could not list the earlier conversations.', 'error');
          focusTitle();
        }
      );
  };

  /**
   * Fork the open conversation (#5173): from its latest settled reply (the switcher and `/fork`), or from reply
   * `throughMessageId` (that reply's Fork from here), named `title` or after its parent, with the site's design as that
   * reply left it. The fork is opened once it is made, so the author goes on in it, unless they have moved to another
   * conversation meanwhile; a request still going in the parent goes on there. True once it is made.
   */
  const forkFrom = async ({ throughMessageId, title: name }: { throughMessageId?: string; title?: string }): Promise<boolean> => {
    const shown = getState().conversation;
    if (!shown || forkBusy.current) return false;
    if (getState().snapshot?.readOnly)
      return (toast('This project is open read-only here. You need edit access to create a branch.', 'info'), false);
    if (clearingHistory) return (toast('The conversation history is being cleared.', 'info'), false);
    if (!throughMessageId && !settledReplies(shown.messages).length)
      return (toast('You can start a branch after the first reply.', 'info'), false);
    forkBusy.current = true;
    setForking(true);
    const mark = navigationMark();
    // Where the fork was asked for, read before it is made: focus the author moves on while it is made stays put.
    const asked = document.activeElement;
    try {
      const child = await api.ai.forkConversation(shown.id, opening, {
        ...(throughMessageId ? { throughMessageId } : {}),
        ...(name ? { title: name } : {}),
        requireDesign: true
      });
      if (!stillOpen()) return false;
      setState({ conversationsEdited: getState().conversationsEdited + 1 });
      // Moved on meanwhile, or choosing in the manager, whose opening claims the chat only once it is read: the fork
      // waits in the switcher, and the conversation the author chose stays.
      if (navigationMark() !== mark || getState().conversation?.id !== shown.id || managingNow.current || sendingNow.current) {
        toast(`Created “${child.title}”. It’s in the conversation switcher.`, 'success');
        return true;
      }
      toast(`Created “${child.title}”.`, 'success');
      show(afterEditsOpen(child.id), undefined, asked);
      return true;
    } catch (e) {
      if (!stillOpen()) return false;
      toast(errorText(e) || 'Could not create a branch.', 'error');
      // Asked from the switcher, whose popover went as the fork was asked for, the keyboard goes back to the title.
      focusTitle();
      return false;
    } finally {
      forkBusy.current = false;
      setForking(false);
    }
  };
  forkRef.current = forkFrom;

  /**
   * Every conversation goes, with the unsent drafts that belong to them; nothing is opened meanwhile, and what it leaves
   * open is shown over any switch still under way.
   */
  /** `told`: the conversations its question said lose their designs (#5429), so main refuses if another's would go too. */
  const clearHistory = (told: string[] | null) => {
    setClearingHistory(true);
    void api.ai
      .clearHistory(opening, told ?? undefined)
      .then(
        (c) => {
          if (!stillOpen()) return;
          retargetDrops(null, null);
          // A manager the Command Menu opened meanwhile listed what has gone.
          setManaging(null);
          // A queued follow-up goes with the messages it followed (#1998).
          replaceThread(c, {
            chatDrafts: {},
            chatDraftSettings: {},
            chatDraftScopes: {},
            chatImages: {},
            chatTextFiles: {},
            chatScreenshots: {},
            chatCopiedComponent: {},
            chatQueue: {},
            // A read-only project clears nothing: what is unread stays so.
            ...(getState().snapshot?.readOnly ? {} : { chatUnread: {} }),
            // The comment pins stay, but their crops went with the chat folder (#4547), and a Send of them waiting here
            // with it.
            commentPins: withoutCrops(getState().commentPins),
            ...(getState().chatRequest?.pins ? { chatRequest: null } : {})
          });
          focusComposer();
        },
        (e: Error) => stillOpen() && toast(errorText(e) || 'Could not clear the history.', 'error')
      )
      .finally(() => setClearingHistory(false));
  };

  /** A new conversation that takes the unsent message (and its images) along, so nothing earlier goes with it. */
  const startFresh = () => {
    // A second activation before the first opens would find the message already moved, and open another empty one.
    if (!conversation || freshing.current) return;
    freshing.current = true;
    const from = conversation.id;
    // The model the warning named goes along with the message, unless it is the one a new chat starts with anyway.
    const ai = getState().settings?.ai;
    const carried: ChatModel | null =
      chatModel && !sameChatModel(chatModel, defaultModel)
        ? {
            ...chatModel,
            ...(chatModel.provider === 'local' && !chatModel.onDevice && ai ? { localServer: localServerKey(ai.local.baseURL) } : {})
          }
        : null;
    const opened = api.ai.newConversation().finally(() => (freshing.current = false));
    show(opened, (c) => {
      moveWidened(from, c.id);
      return carryChatDraft(from, c.id, carried);
    });
  };

  /**
   * `/clear` typed in the composer (#1356): once confirmed, the same new conversation as the New conversation button,
   * with the earlier one kept in the conversation switcher. When the button would not start one, or a request is still
   * running, the chat says why and the text stays in the box.
   */
  const composerNow = useRef({ clearingHistory, sending });
  /** A `/clear` being confirmed or opening its conversation: a second one meanwhile asks nothing more. */
  const clearing = useRef(false);
  const clearCommand = async () => {
    const refusal = () => {
      const s = getState();
      const shown = s.conversation;
      return clearRefusal({
        ...composerNow.current,
        loaded: !!shown,
        running: !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0,
        waiting: !!waitingQuestion(shown, shownRun(s)?.runId ?? null, shownRun(s)?.status ?? null),
        messages: shown?.messages.length ?? 0
      });
    };
    if (clearing.current) return;
    const why = refusal();
    if (why) return toast(why, 'info');
    const from = getState().conversation!.id;
    clearing.current = true;
    try {
      const ok = await confirmDialog({
        title: 'Start a new conversation?',
        body: 'The new chat starts without this conversation’s messages.',
        details: [
          { kind: 'keep', text: 'This conversation stays in the conversation list.' },
          { kind: 'keep', text: 'Changes the AI made to your site stay, and you can still undo them.' }
        ],
        confirmLabel: 'Start new chat'
      });
      // Cancelled, or the project or the conversation changed while the question was open.
      if (ok !== true || !stillOpen() || getState().conversation?.id !== from) return;
      // A request started, or history began to clear, while it was open.
      const late = refusal();
      if (late) return toast(late, 'info');
      // Once the new conversation shows, the command is not left behind as the earlier one's unsent message; its
      // images stay with it. A failed open leaves the box as it was.
      await openThread(api.ai.newConversation(), opening, () => {
        const drafts = getState().chatDrafts;
        return { chatDrafts: slashCommand(draftFor(drafts, from)) === 'clear' ? withDraft(drafts, from, '') : drafts };
      }).then(
        (shown) => shown && (toast('Started a new conversation.', 'success'), focusComposer()),
        (e: Error) => stillOpen() && toast(errorText(e) || 'Could not start a new conversation.', 'error')
      );
    } finally {
      clearing.current = false;
    }
  };

  return {
    opening,
    stillOpen,
    show,
    handOff,
    toRunThread,
    managing,
    setManaging,
    copyChat,
    recoverDraft,
    askClearHistory,
    newBlocked,
    settingUp,
    headShown,
    draftLink,
    showChatMenu,
    manageConversations,
    forkFrom,
    startFresh,
    composerNow,
    clearCommand
  };
}

export type ConversationMoves = ReturnType<typeof useConversationMoves>;
