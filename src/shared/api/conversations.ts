/** A project's conversations, their forks and variations, and the AI's events. Part of `@shared/api`. */
import type { DesignSwatches } from '../design-diff';
import type { Compaction, EarlierSummary } from '../earlier-summary';
import type { ChatActivity, ChatMessage, ChatMode, RunStatus } from './chat';
import type { EditorOpening } from './editor';

export interface Conversation {
  id: string;
  title: string;
  /** The author named it: its title is theirs, and its first request never replaces it. */
  named?: boolean;
  createdAt: string;
  messages: ChatMessage[];
  /**
   * What the assistant hears of the messages before the replayed window, extended as messages leave it (see
   * shared/earlier-summary). Saved with the conversation, so it goes when the conversation is deleted or cleared.
   */
  earlierSummary?: EarlierSummary;
  /**
   * Where the author compacted it (#4543), oldest first: the messages up to each reach the model through the summary
   * from then on, and the transcript shows a marker after the last of them.
   */
  compactions?: Compaction[];
  /** The conversation it was forked from, and where (#5166): absent on one started on its own. */
  lineage?: ConversationLineage;
  /**
   * A fork's design state as main recorded it when it was made (#5168): never in the conversation's file, whose branch
   * main keeps with the project's History.
   */
  designState?: ConversationDesignState;
  /**
   * What opening the conversation did to the site (#5170), as main answered the open: never in the conversation's file.
   * Absent when there was nothing to say.
   */
  checkout?: ConversationCheckout;
}

/**
 * What opening a conversation did to the site's design (#5170). `applied`: the site now holds the design the
 * conversation's own changes left it with, put in place as one History step (Undo takes it back). `unchanged`: the site
 * already held it, or the conversation has none of its own and carries on from the site as it is; `message` says when
 * its design could not be read. `blocked`: the conversation is open to read, but its design could not be loaded now
 * (`message` says why), and nothing sent in it goes until it is.
 */
export type ConversationCheckout =
  { status: 'applied'; revision: number } | { status: 'unchanged'; message?: string } | { status: 'blocked'; message: string };

/**
 * Where a forked conversation's site design starts and stands (#5168), each a ref to a design state main stores with
 * the project's History: the state it was forked at (`baseStateRef`) and the one its committed changes have reached
 * (`headStateRef`). A fork from a turn whose state can no longer be had (`unavailable`: aged out of History, or its
 * stored state unreadable) has neither, so its design can't be rewound to that turn.
 */
export type ConversationDesignState =
  | { baseStateRef: string; headStateRef: string }
  | { baseStateRef: null; headStateRef: null; unavailable: 'history-pruned' | 'state-unreadable' };

/**
 * Where a forked conversation came from (#5166), fixed when it was forked: its messages up to `throughMessageId` are
 * its parent's, IDs and all. Never rewritten, so a parent deleted later leaves it whole; the list says so (see
 * ConversationSummary).
 */
export interface ConversationLineage {
  /** The first conversation of its family: every fork of a fork shares it, so siblings stay grouped. */
  rootId: string;
  /** The conversation it was forked from. */
  parentId: string;
  /** That conversation's title when it was forked: what it is called once it is renamed or deleted. */
  parentTitle: string;
  /** The last of its parent's messages it took: a settled reply. */
  throughMessageId: string;
  /** Which of its parent's settled replies that was, counting from 1. */
  turnNumber: number;
  /** Its parent's ancestors, nearest first, ending with the root: a tree finds the nearest one still there. */
  ancestorIds: string[];
  /**
   * The design direction it was branched for (#5179): a card of its parent's reply `throughMessageId`, by the card's
   * ID. Only on a branch Try this direction or Compare all directions made; that card opens it again.
   */
  directionId?: string;
}

/**
 * The forking a conversation can be asked for (#5166): through which settled reply (the latest without one), and a name.
 * `requireDesign` (#5173): made only when the site's design at that reply can still be had, so the fork can start from
 * it; otherwise refused, saying why, with nothing made.
 */
export interface ForkConversationOptions {
  throughMessageId?: string;
  title?: string;
  requireDesign?: boolean;
}

/**
 * Where a conversation can be forked from with its design (#5173): its latest settled reply (always, from the design
 * it has now; null when it has none yet), and each earlier settled reply by message ID, `available` while the design
 * that reply's turn left is still kept, else why not: aged out of History, or never kept (`history-pruned`).
 */
export interface ConversationForkPoints {
  latestMessageId: string | null;
  replies: Record<string, { available: true } | { available: false; reason: 'history-pruned' }>;
}

/** What compacting a conversation changed (#4543): its compactions and summary as they now stand. */
export interface CompactedConversation {
  id: string;
  compactions: Compaction[];
  earlierSummary?: EarlierSummary;
}

/**
 * What stopping a request does to its changes: `undo` takes them back; `keep` (#6943) keeps what it finished, once that
 * is checked as the work of a request stopped at a limit is.
 */
export type StopMode = 'undo' | 'keep';

/** A stored conversation as Earlier conversations lists it (see shared/conversations). */
/**
 * A request still going in an opening of the project (#5167), as main and the editor track it: by its own ID and the
 * conversation it was filed in, never as the one request there is. `saveable` and `capturing` as its status event says.
 */
export interface RunState {
  runId: string;
  status: RunStatus;
  mode: ChatMode;
  conversationId: string;
  saveable?: boolean;
  capturing?: boolean;
  /**
   * While it works (#6942): the time its work counts from, so `Date.now()` less this is how long it has worked, waits for
   * the author's answer and for its turn left out. Absent while it waits, or once it is stopping.
   */
  workingSince?: number;
  /** The author stopped it and keeps what it finished (#6943): it checks its changes, then ends. */
  keeping?: boolean;
  /** While `queued` (#5169): its place among the requests waiting, from 1 (the next to go in the lines it waits in). */
  position?: number;
  /**
   * `draft`: an edit of a variation's own draft (#5176), which never holds the project: the author goes on editing the
   * site meanwhile, as beside a question.
   */
  target?: 'draft';
}

/**
 * A conversation as main has it now, read by its ID without opening it: the live thread while a request is filed in it
 * (its newest turn included, saved or not), otherwise its stored file. `runs`: every request still going, each with the
 * conversation it was filed in (`conversationId`), so a window reloaded on another thread still knows which hold the
 * app, and where to answer or stop each (#1125). All main has (#5167): one whose project closed while it ended is filed
 * in none (`conversationId` ''), and one the editor still shows that is not here has ended.
 */
/** What Try variations made (#5176): see ai.tryVariations. */
export interface TryVariationsResult {
  ok: boolean;
  message?: string;
  conversation?: Conversation;
  variations?: Array<{ conversationId: string; runId?: string }>;
}

export interface ConversationState {
  conversation: Conversation;
  runs: RunState[];
  /** A request ended in it while another conversation was open, and it has not been opened since (#5169). */
  unread?: true;
}

/**
 * The request filed in a conversation, as its summary shows it (#5169): working (from when it starts until it has
 * ended, a question it waits on included), or waiting its turn at `position` (see RunState).
 */
export type ConversationRun = { runId: string; status: 'running' } | { runId: string; status: 'queued'; position: number };

export interface ConversationSummary {
  id: string;
  title: string;
  named?: boolean;
  createdAt: string;
  /** Its newest message: the list puts the conversations continued most recently first. */
  updatedAt: string;
  /** Every request the author wrote in it, oldest first: shown to tell it apart, and searched. */
  prompts: string[];
  /**
   * How many of `prompts`, from the first, a fork took from the conversation it was forked from (#5433): its own
   * requests start after them. Absent for none.
   */
  inherited?: number;
  /** The assistant's replies and result summaries in it, oldest first: searched, never shown in the list. */
  replies: string[];
  /** The label of every change the assistant recorded in it: searched, never shown in the list. */
  changes: string[];
  /**
   * Where it was forked from (#5166), for tree and history views: its family is `lineage.rootId` (its own ID without
   * one). `parentDeleted`: its parent is no longer among the conversations, so it is shown by its title snapshot.
   */
  lineage?: ConversationLineage & { parentDeleted?: true };
  /** The request filed in it in this opening of the project, while one is (#5169). */
  run?: ConversationRun;
  /** A request ended in it while another conversation was open, and it has not been opened since (#5169). */
  unread?: true;
  /**
   * Its branch's design at a glance (#5171): the colours and font families its head changed from its base, and how
   * many changes of each kind, worked out from the two design states. Only when the list was asked for with designs,
   * and only for a fork whose states can be compared.
   */
  design?: DesignSwatches;
}

export interface AiEvent {
  runId: string;
  conversationId: string;
  kind: 'status' | 'text' | 'activity' | 'result' | 'question' | 'message' | 'open-page' | 'open-editor' | 'compacted';
  status?: RunStatus;
  /** With a status: what kind of request is running. A question never holds the project, so editing goes on. */
  mode?: ChatMode;
  /**
   * With an `awaiting-input` status: the author's held edits can be saved while it waits, without stopping it
   * (project.saveWhileAsking, #1281). Absent for the app's own question about where forms send.
   */
  saveable?: boolean;
  /** With a status: the request is capturing the client review edition it asked for, its changes kept (#1984), so Stop undoes nothing. */
  capturing?: boolean;
  /** With a status: while the request works, what its working time counts from (RunState.workingSince). */
  workingSince?: number;
  /** With a status: the author stopped the request and keeps what it finished (#6943), which it is now checking. */
  keeping?: boolean;
  /** With a `queued` status (#5169): its place among the requests waiting (see RunState). */
  position?: number;
  /** With a status: the request edits a variation's own draft (RunState.target, #5176), never the project. */
  target?: 'draft';
  /**
   * With `text`: the turn's text, whole; or, with `at`, the piece it gained, which follows its first `at` characters
   * (the text sent before). A turn streams as pieces, so what is sent grows with the reply, not with its square.
   */
  text?: string;
  at?: number;
  activity?: ChatActivity;
  message?: ChatMessage;
  /** With `message`: the conversation's title, when that message (its first request with words) gave it one. */
  title?: string;
  /** With `open-page`: the page the author asked the request to go to, for the editor to show (#1357). */
  pageId?: string;
  /** With `open-editor`: the entry, section or editor view the author asked the request to open (#1406). */
  opening?: EditorOpening;
  /** With `compacted`: the conversation's compactions now, the request having compacted it before it went (#4543). */
  compactions?: Compaction[];
}
