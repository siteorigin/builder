import { constants as fsConstants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  type ChatGeneratedFile,
  type ChatMessage,
  type CompactedConversation,
  type Conversation,
  type ConversationCheckout,
  type ConversationDesignState,
  type ConversationForkPoints,
  type ConversationState,
  type ConversationRun,
  type ConversationSummary,
  type RunState
} from '@shared/api';
import { compactionPoint, planReplay, readCompactions } from '@shared/earlier-summary';
import { byRecentActivity, cleanTitle, CONVERSATION_ID, NEW_CONVERSATION, storedTitle, summarize, TITLE_MAX } from '@shared/conversations';
import { forkOf, forkPoint, readForkOptions, settledReplies } from '@shared/conversation-fork';
import { newId } from '@shared/ids';
import { storedHelpSources } from '@shared/help-docs/ref';
import { normalizeOrganization, type ConversationOrganization } from '@shared/conversation-organization';
import { GENERATED_FILE_ID, generatedFilesDir, generatedFileStoredName, storedGeneratedFiles } from '@shared/chat-downloads';
import { type ActiveRun, type ForkStart, type OrchestratorDeps, type RunSession, type RunTranscript } from './orchestrator-shared';

/** Why a delete the author was told keeps its design is refused once that design would go with it (#5429). */
export const DESIGN_GOES_NOW = 'Its design would go with it now, and can’t be reopened. Delete it again to see what goes.';
/** Why a Clear history is refused once a design the author wasn't told of would go with it (#5429). */
export const DESIGNS_GO_NOW =
  'Another conversation’s design would go with it now, and can’t be reopened. Clear history again to see what goes.';

/**
 * Whether conversation `id`'s generated files folder is the conversation's own (#1926): reached from the project's
 * private folder (`local`, its `.siteorigin`) through plain folders only, never through a link anywhere from that
 * folder down that would lead into the site's files or elsewhere.
 */
export async function privateFolder(local: string, id: string, parts = ['sessions', 'chat', ...generatedFilesDir(id)]): Promise<boolean> {
  try {
    const root = await fs.realpath(local);
    if (root !== join(await fs.realpath(dirname(local)), basename(local))) return false;
    return (await fs.realpath(join(local, ...parts))) === join(root, ...parts);
  } catch {
    return false;
  }
}

/**
 * The stored copy of a file a turn made (#1926) when it is still a plain file of the `size` bytes its turn names, read
 * without following a link; null otherwise. `size` is never more than a generated file can be.
 */
async function readGeneratedCopy(path: string, size: number): Promise<Buffer | null> {
  let handle: FileHandle | null = null;
  try {
    const before = await fs.lstat(path);
    if (!before.isFile() || before.size !== size) return null;
    // Non-blocking, and never through a link put in its place since: what is opened is checked to be what was checked.
    handle = await fs.open(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.size !== size) return null;
    // One byte past its size is asked for, to tell a file that grew since.
    const buf = Buffer.alloc(size + 1);
    let n = 0;
    for (let r = 1; r > 0 && n < buf.length; n += r) r = (await handle.read(buf, n, buf.length - n, n)).bytesRead;
    return n === size ? buf.subarray(0, n) : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The file beside the conversations that holds how the author organized them (#4546). */
const ORGANIZATION_FILE = 'organization.json';
/** Why an organization written from an older list is refused: the list is read again. */
const ORGANIZATION_STALE = 'The conversations changed meanwhile, so the list was read again. Try again.';
/** Why a conversation opened with an edit not yet saved (#5403) leaves the site, and its saves, as they are. */
const UNSAVED_KEPT =
  'The site’s changes still go to the conversation you came from, where a change of yours is not saved yet. Save or discard it, then open this conversation again.';

export abstract class ConversationStore {
  /**
   * The requests going, by their IDs (#5167): each knows the opening and conversation it was admitted in (its
   * transcript) and the conversation its events name. One that is still ending when its project closes stays here,
   * named in no conversation, until it has ended.
   */
  protected runs = new Map<string, ActiveRun>();
  /** Calls removing conversations in progress (Clear history, or a delete of the open one): no request may start. */
  protected clearing = 0;
  /** Clear-history calls asked for so far: one since a step began means the conversations it read are gone. */
  protected clears = 0;
  /**
   * Variations made by Try variations whose requests are still being sent (#5176), by ID, as the fan-out holds them:
   * each is being tried, and stays off the site, from the moment it is made, not only once its request is admitted, and
   * opened meanwhile it is that same thread (runThread), so its turn is never lost to a copy read from its file.
   */
  protected readonly variationsSending = new Map<string, Conversation>();
  /**
   * Design directions being branched (#5179), by conversation and reply: the last call's turn, which the next
   * call for that reply waits for, so it finds the branches the one before made instead of making them again.
   */
  protected readonly directionsBranching = new Map<string, Promise<void>>();
  /** Clear-history calls in progress: nothing is renamed or deleted meanwhile, or it would come back after the clear. */
  private clearingAll = 0;
  /**
   * The last change queued to the stored conversations (a finished request's transcript write, a list or open read, a
   * rename, a delete, a clear): each runs after the one before, so it reads and writes what those left.
   */
  protected saving: Promise<void> = Promise.resolve();
  /** The conversation a compaction is being saved in (#4543): no request starts until it is, or is put back. */
  protected compacting: string | null = null;
  /** Conversations a delete has been asked for and not finished: nothing new may open or rename them meanwhile. */
  protected removing = new Set<string>();
  /**
   * How many times the organization has been written or cleared (#4546): a write made from a list read before the
   * latest of those is refused.
   */
  private organizationRevision = 0;
  /** Conversations deleted in this opening of the project: a read that raced the delete never brings one back. */
  protected deleted = new Set<string>();
  /**
   * The name each conversation was last given in this opening, once saved: a transcript write queued before the
   * rename (whatever copy of the conversation it holds) writes this name, never the one it replaced.
   */
  protected names = new Map<string, string>();
  /** Titles read or saved in this opening, including automatic ones. A new branch gets a distinct name without
   * reading every transcript a second time. Only the file queue changes the index. */
  protected listedTitles: Map<string, string> | null = null;
  /**
   * The threads of requests that ended in this opening and are not saved yet: their write is queued, failed, or was
   * skipped (a project read-only here saves none). Each is held as it is, so it can be opened, read and listed again
   * once switched away from (#1125), until its write lands.
   */
  protected unsaved = new Map<string, { conv: Conversation; save: object }>();
  /**
   * Conversations in which a request ended while another one was open (#5169), in this opening: each is unread until
   * it is opened, deleted or cleared.
   */
  protected unread = new Set<string>();
  /** Clear history calls in progress per opening they were asked in: only that opening waits for them to open anything. */
  private clearingIn = new Map<object, number>();
  /** This opening of the project, replaced when another begins: a request admitted in an earlier one saves nothing. */
  protected opening: object = {};
  private opened: Conversation | null = null;
  /**
   * The open conversation was picked as the project opened, without being asked for (#5170): the one the editor then
   * restores (adopt) may be shown in its place with the site as it is (whose it is, the session settles).
   */
  private provisional = false;
  /**
   * Designs being put on the site for an open or a request (#5170): meanwhile, opening the conversation shown waits its
   * turn behind them, so the site ends with its design whichever lands first, and a request waits to be checked
   * against what they leave.
   */
  private switches = new Set<Promise<unknown>>();
  /** The conversation the editor has open: the one a request the author sends goes to. */
  get conversation(): Conversation | null {
    return this.opened;
  }
  set conversation(c: Conversation | null) {
    const was = this.opened?.id ?? null;
    this.show(c);
    // The author's saves from now belong to its branch, if it is one (#5168); those already queued keep theirs.
    if ((c?.id ?? null) !== was)
      void this.deps
        .session()
        ?.ownBranch?.(c?.id ?? null)
        .catch(() => undefined);
  }
  /** Show `c` in the editor, leaving whose design the site holds, and whose branch saves go to, as they are; `pick`, the
   *  change of the open conversation it was asked as (picks). */
  private show(c: Conversation | null, pick = this.picks) {
    this.opened = c;
    this.provisional = false;
    this.shownPick = pick;
    this.shownCheckout = null;
  }
  /**
   * Why the site is not the shown conversation's design as it would be, from the open that showed it (#5403): its
   * design left off the site, or not read, and whose branch the saves went to then. Said with the conversation should
   * the editor show it once more (withCheckout) while the saves still go there; any other show leaves nothing to say.
   */
  private shownCheckout: { checkout: ConversationCheckout; branch: string | null } | null = null;

  /** `c`, the conversation shown, with why the site is not its design as it would be, while that holds (shownCheckout). */
  private withCheckout(c: Conversation): Conversation {
    const said = this.shownCheckout;
    const session = this.deps.session();
    return said && session?.branchNow && session.branchNow() === said.branch ? { ...c, checkout: said.checkout } : c;
  }
  /** The change of the open conversation (picks) the one shown was asked as. */
  private shownPick = 0;
  /**
   * Changes of the open conversation asked for, counted: an open that read its file while a later one was asked for
   * gives way to it, so the thread main sends to is the one the editor shows last.
   */
  private picks = 0;
  /** Set while the editor's chat follows a design History put on the site (followSite), in the opening it is for. */
  private following: { opening: object } | null = null;
  /** Moves between conversations under way (opens and follows): shownConversation answers once they are done. */
  private moving = new Map<Promise<unknown>, object>();

  constructor(protected deps: OrchestratorDeps) {}

  /** While the author reviews a proposed send, show the exact outgoing files in the live editor only.
   * Reopening the thread must show the same review. The transcript and recordings keep the file list alone. */
  protected messageForDisplay(run: ActiveRun, message: ChatMessage): ChatMessage {
    const pending = run.pendingQuestion;
    if (!pending?.preview || message.id !== run.message.id) return message;
    const questions = message.questions?.map((q) => (q.id === pending.id ? { ...q, detail: pending.preview } : q));
    return { ...message, questions };
  }

  private conversationForDisplay(c: Conversation): Conversation {
    const run = this.openingRuns().find((r) => r.conversationId === c.id && r.pendingQuestion?.preview);
    return run ? { ...c, messages: c.messages.map((m) => this.messageForDisplay(run, m)) } : c;
  }

  // -------------------------------------------------------------------------
  // Conversations (stored locally per project, never exported)
  // -------------------------------------------------------------------------

  private chatDir(): string | null {
    const s = this.deps.session();
    return s ? s.local('sessions', 'chat') : null;
  }

  /** A stored conversation by its ID, under the title it goes by (see storedTitle). */
  private async readStoredConversation(dir: string, id: string): Promise<Conversation> {
    const c = JSON.parse(await fs.readFile(join(dir, `${id}.json`), 'utf8')) as Conversation;
    // The storage name is the identity; a file claiming another ID is not this conversation.
    if (c?.id !== id || !Array.isArray(c.messages)) throw new Error('Unknown conversation.');
    c.title = storedTitle(c);
    // The Help an answer cites (#5815) is read back as references alone, each valid and no more than an answer cites:
    // whatever else the file holds there never reaches the editor or a fork.
    // Only an assistant's answer cites any, whatever role a message claims.
    for (const m of c.messages) {
      const r: unknown = m && typeof m === 'object' ? m.result : undefined;
      if (!r || typeof r !== 'object' || !('helpSources' in r)) continue;
      const kept = m.role === 'assistant' ? storedHelpSources(r.helpSources) : [];
      if (kept.length) (r as { helpSources: unknown }).helpSources = kept;
      else delete (r as { helpSources?: unknown }).helpSources;
    }
    return c;
  }

  /** Read the list in the file queue. A direct branch before the first listing also needs its titles. */
  private async readConversations(dir: string, opening: object): Promise<Conversation[]> {
    const read: Conversation[] = [];
    // Reading never creates the folder: a read-only project must stay untouched. The first save makes it.
    const files = await fs.readdir(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [] as string[];
      throw e;
    });
    for (const f of files) {
      const m = f.match(/^(c_[a-z0-9]+)\.json$/);
      if (!m) continue;
      try {
        read.push(await this.readStoredConversation(dir, m[1]));
      } catch {
        /* skip */
      }
    }
    if (this.opening === opening) this.listedTitles = new Map(read.map((c) => [c.id, c.title]));
    return read;
  }

  /** `opts.design`: each fork's design at a glance too (ConversationSummary.design, #5171), compared from its branch. */
  async loadConversations(opts: { design?: boolean } = {}): Promise<{
    active: Conversation;
    list: ConversationSummary[];
    organization: ConversationOrganization;
    revision: number;
  }> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!dir) throw new Error('No project open');
    // The request running as the list is asked for: one that ends while it is read has its save queued after the read,
    // so its thread (a new one has no file before that save) is listed as it is in memory.
    const { opening } = this;
    const asked = this.openingRuns().map((r) => r.transcript.conv);
    // Read in turn with the changes queued before it (a rename or delete already asked for is in the list), and
    // before any asked for after it.
    const { list, organization, revision } = await this.queueFileChange(async () => {
      const read = await this.readConversations(dir, opening);
      return { list: read, organization: await this.readOrganization(dir), revision: this.organizationRevision };
    });
    this.sameSession(session);
    const kept = list.filter((c) => !this.deleted.has(c.id) && !this.removing.has(c.id));
    // The open conversation is newer than its file (a name just given, a request still being saved), and so is a
    // running request's, which may have none yet (a new conversation is saved when its first request ends): each is
    // listed as it is in memory.
    const open = this.conversation;
    const resident = new Map<string, Conversation>();
    const running = this.openingRuns().map((r) => r.transcript.conv);
    for (const c of [...(opening === this.opening ? asked : []), ...[...this.unsaved.values()].map((u) => u.conv), ...running])
      resident.set(c.id, c);
    for (const c of resident.values()) if (!kept.some((k) => k.id === c.id) && !this.gone(c.id)) kept.push(c);
    const live = (c: Conversation) => (open?.id === c.id ? open : (resident.get(c.id) ?? c));
    const summaries = kept.map((c) => summarize(live(c))).sort(byRecentActivity);
    // A fork whose parent is no longer listed says so (#5166): it is whole without it, and keeps its family.
    const listed = new Set(summaries.map((s) => s.id));
    for (const s of summaries) if (s.lineage && !listed.has(s.lineage.parentId)) s.lineage.parentDeleted = true;
    if (opts.design && session?.branchDesignSwatches) {
      for (const s of summaries) {
        // A comparison that fails leaves its row without a design: the list is never lost for it.
        const design = await session.branchDesignSwatches(s.id).catch(() => null);
        if (design) s.design = design;
        // Closed or opened again meanwhile: what follows would be another opening's.
        this.sameSession(session);
        if (this.opening !== opening) throw new Error('The project changed while its conversations were loading.');
      }
    }
    // Each thread's request, working or waiting its turn, and whether it has news to read (#5169), as they are now.
    const threads = this.threadRuns();
    for (const s of summaries) {
      const run = threads.get(s.id);
      if (run) s.run = run;
      if (this.unread.has(s.id)) s.unread = true;
    }
    // Listing never replaces the open conversation: a new one is not on disk until named or sent to, and one
    // mid-run is saved only when the run ends. Swapping it would send the next message to another thread.
    // With none open yet, the one continued most recently opens.
    if (!this.conversation) {
      const first = kept.find((c) => c.id === summaries[0]?.id) ?? this.freshConversation();
      if (session?.settleBranch) {
        // Shown, while the site stays with the branch whose design it holds: the editor restores the conversation it
        // had open next, which may be that one or one whose design was not on the site yet (#5170).
        this.show(first);
        this.provisional = true;
        await session.settleBranch(first.id).catch(() => undefined);
        this.sameSession(session);
        if (!this.conversation) throw new Error('No project open');
      } else {
        this.conversation = first;
        this.provisional = true;
      }
    }
    return {
      active: this.conversationForDisplay(this.conversation!),
      list: summaries,
      organization,
      revision,
      ...(this.provisional ? { picked: true as const } : {})
    };
  }

  /**
   * How the author organized the conversations (#4546), from its own file beside them: never inside a conversation's
   * file, so a request saving its thread can't write over a pin or a move. A file that is missing or unreadable is an
   * organization with nothing in it.
   */
  private async readOrganization(dir: string): Promise<ConversationOrganization> {
    const raw = await fs.readFile(join(dir, ORGANIZATION_FILE), 'utf8').catch(() => null);
    if (raw === null) return normalizeOrganization(null);
    try {
      return normalizeOrganization(JSON.parse(raw));
    } catch {
      return normalizeOrganization(null);
    }
  }

  /**
   * Save how the author organized the conversations (#4546), whole, in turn with every change already queued. It never
   * touches a conversation's own file, so it goes on while a request runs; a read-only project, or one whose history
   * is being cleared, keeps what it had. `revision` is the one it was read at (loadConversations): one written or
   * cleared since refuses it, so a list read before Clear history never brings back its sections. Resolves with the
   * organization as saved and its new revision.
   */
  async organizeConversations(raw: unknown, revision: unknown): Promise<{ organization: ConversationOrganization; revision: number }> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    if (session.readOnly) throw new Error(session.readOnly.reason);
    if (this.clearingAll) throw new Error('The conversation history is being cleared. Try again in a moment.');
    const organization = normalizeOrganization(raw);
    const { opening, deleted } = this;
    return this.queueFileChange(async () => {
      // Checked when its turn comes: the project may have been taken over or closed meanwhile.
      if (session.readOnly) throw new Error(session.readOnly.reason);
      if (this.deps.session() !== session || this.opening !== opening)
        throw new Error('The project changed, so the conversations were not organized.');
      if (this.clearingAll) throw new Error('The conversation history is being cleared. Try again in a moment.');
      if (revision !== this.organizationRevision) throw new Error(ORGANIZATION_STALE);
      // A conversation deleted in this opening is never organized again: one whose delete was queued ahead of this
      // write is gone by now, whatever list the organization was made from.
      const gone = (id: string) => deleted.has(id);
      const kept: ConversationOrganization = {
        sections: organization.sections.map((s) => ({ ...s, ids: s.ids.filter((id) => !gone(id)) })),
        inbox: organization.inbox.filter((id) => !gone(id)),
        pinned: organization.pinned.filter((id) => !gone(id)),
        archived: organization.archived.filter((id) => !gone(id))
      };
      // Never moved into place once another app has taken the project over while it was written.
      await this.writeFileAtomically(dir, ORGANIZATION_FILE, JSON.stringify(kept), opening, () => !session.readOnly);
      return { organization: kept, revision: ++this.organizationRevision };
    });
  }

  /** Clear history removes every conversation, the running requests' among them, which save themselves when they end. */
  private notRunning(doing: string) {
    if (this.runs.size) throw new Error(`Wait for the AI to finish before ${doing}.`);
  }

  /** The requests admitted in this opening of the project, oldest first. */
  protected openingRuns(): ActiveRun[] {
    return [...this.runs.values()].filter((r) => r.transcript.opening === this.opening);
  }

  /** The request filed in each conversation of this opening (#5169), as its summary shows it: one at a time in each. */
  private threadRuns(): Map<string, ConversationRun> {
    const threads = new Map<string, ConversationRun>();
    for (const run of this.openingRuns()) {
      if (run.message.result) continue;
      threads.set(
        run.transcript.conv.id,
        run.dispatched ? { runId: run.id, status: 'running' } : { runId: run.id, status: 'queued', position: run.position ?? 1 }
      );
    }
    return threads;
  }

  /** `checkout`, a design being put on the site, held in `switches` until it settles. */
  private async switching<T>(checkout: Promise<T>): Promise<T> {
    this.switches.add(checkout);
    try {
      return await checkout;
    } finally {
      this.switches.delete(checkout);
    }
  }

  /** A request is sent in `conv`: the site's design is its own, known from now if it was picked as the project opened. */
  protected knownOwner(conv: Conversation) {
    if (this.conversation === conv) this.provisional = false;
  }

  /** Whether a design is being put on the site now. */
  protected get switchingNow(): boolean {
    return this.switches.size > 0;
  }

  /** Once every design being put on the site now has landed, or been refused. */
  protected async switched(): Promise<void> {
    while (this.switches.size) await Promise.allSettled([...this.switches]);
  }

  /**
   * The request going on in this opening that holds the site as a checkout of conversation `id` asks for it as its turn
   * comes (#5170): one started in another conversation first, then one started in `id`. One still waiting its turn
   * (#5169) holds nothing: it is put on its own conversation's design as it starts (designAtStart).
   */
  private runningFor(id: string) {
    return () => {
      // A variation's request works on its own draft (#5176): it holds no site.
      const going = this.openingRuns().filter((r) => r.dispatched && !r.message.result && r.target !== 'draft');
      const run = going.find((r) => r.transcript.conv.id !== id) ?? going[0];
      return run ? { id: run.transcript.conv.id, title: run.transcript.conv.title } : null;
    };
  }

  /**
   * Whether the site holds conversation `c`'s design as far as this opening knows: its saves are `c`'s (or the session
   * keeps no branches), or `c` is a new conversation nothing was sent in, which takes the site when it first sends.
   */
  private hasSite(c: Conversation, session: RunSession | null): boolean {
    return !session?.checkoutBranch || !session.branchNow || session.branchNow() === c.id || !c.messages.length;
  }

  /**
   * Conversation `id` as a request of this opening holds it in memory: the running one's (newer than its file, which
   * the request writes only when it ends; a new conversation has none before that), or one that ended and is not saved
   * yet (see unsaved). Its own object, so opening it again sends the next message to the very thread the request added to.
   */
  private runThread(id: string): Conversation | null {
    const run = this.openingRuns().find((r) => r.transcript.conv.id === id);
    return run ? run.transcript.conv : (this.variationsSending.get(id) ?? this.unsaved.get(id)?.conv ?? null);
  }

  /** Clear history replaces the open conversation when it is done: nothing else is opened meanwhile. */
  private notClearing() {
    if (this.clearingIn.get(this.opening)) throw new Error('The conversation history is being cleared. Try again in a moment.');
  }

  /** A read that finished after its project closed must not set the next project's conversation. */
  private sameSession(session: ReturnType<OrchestratorDeps['session']>) {
    if (this.deps.session() !== session) throw new Error('The project changed while its conversations were loading.');
  }

  /** Deleted, or a delete is under way: not to be opened or named again. */
  private gone(id: string) {
    return this.deleted.has(id) || this.removing.has(id);
  }

  /** Conversation `id` was deleted in this opening, or is being (gone). */
  protected goneNow(id: string): boolean {
    return this.gone(id);
  }

  /** Rename and delete wait for nothing else, and never run beside a clear, a request or in a read-only project. */
  private canChange(session: RunSession, id: unknown, doing: string): asserts id is string {
    if (session.readOnly) throw new Error(session.readOnly.reason);
    if (typeof id !== 'string' || !/^c_[a-z0-9]+$/.test(id)) throw new Error('Unknown conversation.');
    // A request saves its conversation when it ends: a name given meanwhile could be written over by the old one.
    this.notRunning(doing);
    if (this.clearingAll) throw new Error('The conversation history is being cleared. Try again in a moment.');
  }

  private freshConversation(): Conversation {
    return { id: newId('c'), title: NEW_CONVERSATION, createdAt: new Date().toISOString(), messages: [] };
  }

  /**
   * A request running in the open conversation goes on in the background: it adds to, and saves, its own thread. The
   * site keeps its design, and the author's saves stay with the conversation whose design it is, until something is
   * sent in the new one (#5170). Giving it a name alone doesn't claim the design.
   */
  async newConversation(): Promise<Conversation> {
    this.notClearing();
    this.picks++;
    const fresh = this.freshConversation();
    // Whose design the site holds is as known as it was: it is still that conversation's.
    const unknown = this.provisional;
    this.show(fresh);
    this.provisional = unknown;
    return fresh;
  }

  /**
   * Open conversation `id`, with its design (#5170): the site takes the design the conversation's own changes left it
   * with (Conversation.checkout says what happened). `adopt`: the conversation restored as the project opens takes the
   * site as it is instead, while the open one is still the one picked without being asked for.
   */
  openConversation(id: string, opts: { adopt?: boolean; keepSite?: boolean } = {}): Promise<Conversation> {
    return this.moved(this.openNow(id, opts)).then((c) => this.conversationForDisplay(c));
  }

  /** `move`, counted among the moves under way until it is done (shownConversation). */
  private moved<T>(move: Promise<T>): Promise<T> {
    this.moving.set(move, this.opening);
    const done = () => void this.moving.delete(move);
    move.then(done, done);
    return move;
  }

  /**
   * The conversation main shows, once every move between conversations under way (an open, or the chat following a
   * design History put on the site, #5397) is done: the editor asks for it to show what main shows, after them.
   */
  async shownConversation(): Promise<Conversation | null> {
    // Those of this opening: one an earlier opening left still reading is none of its business.
    const going = () => [...this.moving].flatMap(([move, opening]) => (opening === this.opening ? [move] : []));
    for (let now = going(); now.length; now = going()) await Promise.allSettled(now);
    // With why the site is not its design, should the editor never have shown the open's own answer (#5403).
    return this.conversation && this.conversationForDisplay(this.withCheckout(this.read(this.conversation)));
  }

  private async openNow(id: string, opts: { adopt?: boolean; keepSite?: boolean }): Promise<Conversation> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!dir) throw new Error('No project open');
    if (typeof id !== 'string' || !/^c_[a-z0-9]+$/.test(id) || this.gone(id)) throw new Error('Unknown conversation.');
    // The open conversation is newer than its file, which a finished request may still be writing; a running
    // request's is newer still (see runThread). A request elsewhere goes on in the background: it saves only its own.
    this.notClearing();
    // Restoring is for the conversation picked as the project opened: once one has been asked for, or the chat followed
    // History to one (#5397), it is the one shown, and the remembered one is not opened over it (which would put its
    // design back on the site).
    if (opts.adopt && !this.provisional && this.conversation) return this.read(this.conversation);
    const pick = ++this.picks;
    // Decided as it is asked for: a follow landing while it reads is the newer move, and refuses it.
    const adopting = !!opts.adopt && this.provisional;
    // Open already, with its design on the site (or none of its own): nothing to do.
    if (this.conversation?.id === id && !this.switches.size && this.hasSite(this.conversation, session) && !adopting)
      return this.withCheckout(this.read(this.conversation));
    const shown = this.conversation?.id === id ? this.conversation : null;
    // Read in turn with the writes, renames and deletes queued before it, so it reads what they left (a request that
    // ended meanwhile queued its save ahead of this read).
    const c = shown ?? this.runThread(id) ?? (await this.queueFileChange(() => this.readStoredConversation(dir, id)));
    this.sameSession(session);
    // Checked after the read too: a delete may have been asked for, or the request in it started, while it was loading.
    if (this.gone(id)) throw new Error('That conversation was deleted.');
    if (pick !== this.picks) throw new Error('Another conversation was opened meanwhile.');
    // A named draft is as new as an unnamed one. Reopening it must not take the canvas or the author's
    // next manual save from the branch underneath. Its first request will take the design then.
    if (c.named && !c.messages.length && !c.lineage && !session?.branchHead?.(id)) {
      this.show(this.read(c), pick);
      return c;
    }
    const current = () => pick === this.picks && this.deps.session() === session && !this.gone(id);
    let checkout: ConversationCheckout | null = null;
    if (session?.checkoutBranch) {
      // The request going in this opening holds the site, or is about to: its own conversation shows it as it is.
      checkout = await this.switching(
        session.checkoutBranch(id, {
          title: c.title,
          running: this.runningFor(id),
          drafting: () => this.draftingIn(id),
          adopt: adopting,
          // Asked with an edit the author has not saved (#5403): the site, and its saves, stay that edit's.
          ...(opts.keepSite ? { keepSaves: UNSAVED_KEPT } : {}),
          current
        })
      );
      this.sameSession(session);
      if (this.gone(id)) throw new Error('That conversation was deleted.');
      if (!checkout) throw new Error('Another conversation was opened meanwhile.');
      // Overtaken once the site took its design, or its saves (#5403): shown all the same, unless one asked for later
      // shows already, so what main shows is whose the site is should the later one fail before it changes the site.
      if (pick !== this.picks && !(session.branchNow?.() === id && this.shownPick < pick))
        throw new Error('Another conversation was opened meanwhile.');
    } else if (shown) return this.read(shown);
    // Without a checkout (a session that keeps no branches), the author's saves go to it as they did.
    const opened = this.read(this.runThread(id) ?? c);
    if (checkout) {
      this.show(opened, pick);
      if (checkout.status !== 'applied' && checkout.message && session?.branchNow)
        this.shownCheckout = { checkout, branch: session.branchNow() };
    } else this.conversation = opened;
    return checkout && (checkout.status !== 'unchanged' || checkout.message) ? { ...opened, checkout } : opened;
  }

  /**
   * History put conversation `id`'s design on the site (#5397), or a design that is no conversation's (null): an Undo or
   * Redo of a switch, or Retry finishing one. The editor shows that conversation, and the author's saves are its
   * branch's already, so nothing is put on the site. A move between conversations asked for before it gives way (its
   * open is refused); one shown after it began, a later step's, or a design put on the site meanwhile wins. A new
   * conversation with nothing in it yet stays shown: it has no design of its own, and takes the site's as it is. The
   * conversation now shown, or null when nothing changed.
   */
  followSite(session: RunSession, id: string | null): Promise<Conversation | null> {
    return this.moved(this.followNow(session, id));
  }

  private async followNow(session: RunSession, given: string | null): Promise<Conversation | null> {
    if (this.deps.session() !== session) return null;
    const opening = this.opening;
    // One deleted since holds the site as no conversation does (a Retry may put its design back).
    const id = given !== null && this.gone(given) ? null : given;
    const pick = ++this.picks;
    const mine = { opening };
    // A message being sent in the conversation shown until now is not checked against the site meanwhile.
    this.following = mine;
    try {
      const was = this.conversation;
      // Shown already: it is the one the site is, as asked for, which a restore of another remembered one leaves.
      if (was && was.id === id) this.provisional = false;
      if (!was || (!was.messages.length && !this.runThread(was.id)) || was.id === id) return null;
      let c: Conversation | null;
      if (id === null) c = this.freshConversation();
      else {
        const dir = this.chatDir();
        if (!dir || this.gone(id)) return null;
        c = this.runThread(id) ?? (await this.queueFileChange(() => this.readStoredConversation(dir, id)).catch(() => null));
      }
      if (!c || this.following !== mine || this.conversation !== was || this.deps.session() !== session || this.opening !== opening)
        return null;
      // Deleted meanwhile, or another conversation's design put on the site: the conversation shown is the site's.
      if (id !== null && (this.gone(id) || (session.branchNow && session.branchNow() !== id))) return null;
      // Shown as the move it began as: an open asked for since, whose design reaches the site after it, still shows.
      this.show(id === null ? c : this.read(c), pick);
      return c;
    } finally {
      if (this.following === mine) this.following = null;
    }
  }

  /** Conversation `c`, opened: whatever ended in it while it was not open has been seen (#5169). */
  private read(c: Conversation): Conversation {
    this.unread.delete(c.id);
    return c;
  }

  /**
   * Put the design of `conv`, the conversation a request is being sent in, on the site first (#5170), when the site
   * holds another's: why the request can't go, or null when it can. One whose design is put on the site now is not
   * sent either: it was written with the site as it was.
   */
  protected async designFor(conv: Conversation, session: RunSession, keepSite = false, reading = false): Promise<string | null> {
    // A project that can't be written here is asked about as it is.
    if (!session.checkoutBranch || !session.branchNow || session.readOnly || session.branchNow() === conv.id) return null;
    const r = await this.switching(
      session.checkoutBranch(conv.id, {
        title: conv.title,
        // A request beside another is admitted (or not) before this; whichever starts on whose design, its own
        // conversation's is the only one it starts on (session-ai-runs.ts beginRun).
        running: null,
        keepSite,
        reading,
        // Nor while the chat follows a design History put on the site (#5397): that design is the one kept.
        current: () => this.conversation === conv && this.following?.opening !== this.opening && this.deps.session() === session
      })
    );
    if (!r) return 'That conversation is no longer open, so your message was not sent. It is still in the message box.';
    if (r.status === 'unchanged') {
      // Its design could not be read: said before the request goes on from the site as it is.
      return r.message ? `${r.message} Your message is still in the message box: send it again to go on.` : null;
    }
    return r.status === 'blocked'
      ? `${r.message} Your message is still in the message box.`
      : 'The site now shows this conversation’s design, so your message was not sent: check it still fits, then send it again.';
  }

  /** A request of this opening started in a conversation other than `id`, and not ended: it holds the site's design. */
  protected goingBeside(id: string): boolean {
    return this.openingRuns().some((r) => r.dispatched && !r.message.result && r.target !== 'draft' && r.transcript.conv.id !== id);
  }

  /**
   * A request of this opening works on a draft of conversation `id`'s design (#5176), waiting or going: its design stays
   * off the site until it ends, so what it keeps is kept as that conversation's.
   */
  private draftingIn(id: string): boolean {
    if (this.variationsSending.has(id)) return true;
    return this.openingRuns().some((r) => r.target === 'draft' && !r.message.result && r.transcript.conv.id === id);
  }

  /**
   * Put the design of request `run`'s conversation on the site as the request starts (#5170), when it waited its turn
   * (#5169) or was sent while another's request held the site: why it can't start, or null when it can. It starts on
   * its conversation's design as the checkout leaves it, checked again as one that waited is (its page, its selection,
   * the component design it is about); one with no design of its own takes the site only while it is the design it was
   * sent with.
   */
  protected async designAtStart(run: ActiveRun, session: RunSession): Promise<string | null> {
    if (!session.checkoutBranch || !session.branchNow || session.readOnly) return null;
    const conv = run.transcript.conv;
    const r = await this.switching(
      session.checkoutBranch(conv.id, {
        title: conv.title,
        // It holds the project from here: no other edit is going (run-scheduler).
        running: null,
        keepSite: !!run.delegation,
        sentWith: run.designs,
        current: () => this.deps.session() === session && this.opening === run.transcript.opening && !run.abort.signal.aborted
      })
    );
    if (!r) return 'The project changed before this request started.';
    if (r.status === 'blocked') return r.message;
    // Its design can't be read: it carries on from the site as it is once it is sent again.
    if (r.status === 'unchanged' && r.message) return `${r.message} Send your message again to go on from it.`;
    run.waited = true;
    run.designs = session.checkouts;
    return null;
  }

  /**
   * Read conversation `id` without opening it: the open thread stays as it is. A request's thread is read as it is in
   * memory, its newest turn included (a new conversation has no file until its first request ends), with where that
   * request is; any other conversation is read from its file, in turn with the changes queued before it.
   */
  async readConversation(id: unknown, opts?: { forDisplay: true }): Promise<ConversationState> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    if (typeof id !== 'string' || !/^c_[a-z0-9]+$/.test(id) || this.gone(id)) throw new Error('Unknown conversation.');
    const live = this.liveConversation(id, opts?.forDisplay);
    if (live) return live;
    const opening = this.opening;
    const changed = () => this.deps.session() !== session || this.opening !== opening;
    const c = await this.queueFileChange(() => this.readStoredConversation(dir, id)).catch((e: NodeJS.ErrnoException) => {
      // Neither an earlier opening's failure nor where its file was is this opening's to hear.
      if (changed()) throw new Error('The project changed while its conversation was loading.');
      throw e.code === 'ENOENT' ? new Error('Unknown conversation.') : e;
    });
    if (changed()) throw new Error('The project changed while its conversation was loading.');
    if (this.gone(id)) throw new Error('That conversation was deleted.');
    // A request may have been filed in it, or it opened, while the file was read: that copy is newer.
    return (
      this.liveConversation(id, opts?.forDisplay) ?? {
        conversation: c,
        runs: this.runsGoing(),
        ...(this.unread.has(id) ? { unread: true as const } : {})
      }
    );
  }

  /**
   * File `fileId` a turn of conversation `conversationId` made (#1926), as the turn names it, and where its stored
   * copy is: null when the conversation has no such file. Found by its IDs alone, never a path the editor names.
   */
  async generatedFile(conversationId: unknown, fileId: unknown): Promise<{ file: ChatGeneratedFile; source: string } | null> {
    const dir = this.chatDir();
    if (!dir || typeof conversationId !== 'string' || typeof fileId !== 'string' || !GENERATED_FILE_ID.test(fileId)) return null;
    const read = await this.readConversation(conversationId).catch(() => null);
    if (!read) return null;
    for (const m of read.conversation.messages) {
      if (m?.role !== 'assistant') continue;
      const file = storedGeneratedFiles(m.result?.files).find((f) => f.id === fileId);
      if (!file) continue;
      // Read only from the conversation's own folders, never through a link to somewhere else.
      const session = this.deps.session();
      if (!session || !(await privateFolder(session.local(), read.conversation.id))) return null;
      return { file, source: join(dir, ...generatedFilesDir(read.conversation.id), generatedFileStoredName(file)) };
    }
    return null;
  }

  /** Conversation `id` as this opening holds it in memory, copied: a request's thread, or the open one. */
  private liveConversation(id: string, forDisplay = false): ConversationState | null {
    const conv = this.runThread(id) ?? (this.conversation?.id === id ? this.conversation : null);
    return conv
      ? {
          // An assistant reading another branch, for example, never gets a review payload.
          conversation: structuredClone(forDisplay ? this.conversationForDisplay(conv) : conv),
          runs: this.runsGoing(),
          ...(this.unread.has(id) ? { unread: true as const } : {})
        }
      : null;
  }

  /**
   * Every request still going, each with the conversation it was filed in, whichever is open: all there are (#5167), so
   * the editor keeps no request this leaves out. One whose project closed while it ended is filed in none of this
   * opening's (`conversationId` ''), and still holds the app until it ends.
   */
  private runsGoing(): RunState[] {
    // Ended once its turn has a result, whatever the status says until the run is let go.
    return [...this.runs.values()]
      .filter((run) => !run.message.result)
      .map((run) => ({
        runId: run.id,
        status: run.status,
        mode: run.mode,
        conversationId: run.transcript.opening === this.opening ? run.transcript.conv.id : '',
        ...(this.saveable(run) ? { saveable: true } : {}),
        ...(run.capturing ? { capturing: true } : {}),
        ...(run.workingSince !== undefined ? { workingSince: run.workingSince } : {}),
        ...(run.keeping ? { keeping: true } : {}),
        ...(!run.dispatched && run.position !== undefined ? { position: run.position } : {}),
        ...(run.target ? { target: run.target } : {})
      }));
  }

  /**
   * Name a conversation, in turn with every change already queued. Naming a blank conversation is an explicit
   * request to keep it. Its unsent draft stays in the workspace, separate from the transcript.
   */
  async renameConversation(id: string, name: unknown): Promise<{ id: string; title: string }> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    this.canChange(session, id, 'renaming a conversation');
    if (this.gone(id)) throw new Error('Unknown conversation.');
    const title = cleanTitle(name);
    if (!title) throw new Error(`A conversation’s name needs some text, up to ${TITLE_MAX} characters.`);
    const { names } = this;
    // Clicking New can blur the name field and switch away before this write runs. An unnamed, empty chat has
    // no file to read in that case. Only use it if it is still empty when the write reaches the front of the queue.
    const fresh = this.conversation?.id === id && !this.conversation.messages.length ? this.conversation : null;
    await this.queueFileChange(async () => {
      // Checked when its turn comes: the project may have been taken over, or the conversation deleted, meanwhile.
      if (session.readOnly) throw new Error(session.readOnly.reason);
      if (this.deleted.has(id)) throw new Error('Unknown conversation.');
      this.sameSession(session);
      // The open conversation, or one a request left unsaved (see unsaved), is newer than its file, if it has one.
      const open =
        this.conversation?.id === id
          ? this.conversation
          : (this.unsaved.get(id)?.conv ?? (fresh && !fresh.named && !fresh.messages.length ? fresh : null));
      // Its entry as it is now: a request that ends in it before this write lands registers a newer save of its own.
      const held = this.unsaved.get(id);
      // Never with a running request's messages (that request saves them, and the name, when it ends); a request in
      // another thread changes nothing here.
      if (open && ![...this.runs.values()].some((r) => r.transcript.conv === open)) {
        // Written from memory, whose messages are all settled.
        const before = { title: open.title, named: open.named, name: names.get(id) };
        open.title = title;
        open.named = true;
        // The write reads the name from here; only this change runs until it is done.
        names.set(id, title);
        try {
          // Written whole: it holds whatever a request's save left unsaved.
          if (
            await this.transcriptWrite({ opening: this.opening, session, dir, conv: open, deleted: this.deleted, names: this.names })?.()
          ) {
            if (held && this.unsaved.get(id) === held) this.unsaved.delete(id);
          }
        } catch (e) {
          // Not saved, so not named: the list and the file go on agreeing.
          if (before.name === undefined) names.delete(id);
          else names.set(id, before.name);
          if (open.title === title) {
            open.title = before.title;
            if (before.named) open.named = true;
            else delete open.named;
          }
          throw e;
        }
      } else {
        // Written into its file as it was last saved, never with a running request's messages (that request saves
        // them, and the name, when it ends). An open conversation not saved yet takes the name with its first save.
        const c = await this.readStoredConversation(dir, id).catch((e: NodeJS.ErrnoException) => {
          if (open && e.code === 'ENOENT') return null;
          throw e;
        });
        if (c) {
          c.title = title;
          c.named = true;
          await this.writeConversation(dir, c);
        }
        // Named in memory only once saved.
        if (open) Object.assign(open, { title, named: true });
      }
      names.set(id, title);
    });
    return { id, title };
  }

  /**
   * Compact the open conversation (#4543): its messages before the newest exchange reach the model through the summary
   * from then on, so the next request carries less of it, and the transcript marks where. Worked out from the messages
   * alone, as the summary always is, never by asking a model. Refused while a request runs (it saves the thread when it
   * ends), and when it would leave the replay no shorter. Saved at once, in turn with every change already queued.
   */
  async compactConversation(id: unknown): Promise<CompactedConversation> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    this.canChange(session, id, 'compacting the conversation');
    const conv = this.conversation;
    if (!conv || conv.id !== id) throw new Error('That conversation is no longer open, so it was not compacted.');
    if (this.compacting) throw new Error('The conversation is already being compacted.');
    // The author's requests hear only the author's own turns, never a collaborator's: those are what it shortens.
    const author = conv.messages.filter((m) => !m.guest);
    const point = compactionPoint(author, conv.compactions, conv.earlierSummary);
    if (!point) throw new Error('There’s nothing older in this conversation to compact yet.');
    const before = { compactions: conv.compactions, earlierSummary: conv.earlierSummary };
    const compactions = [...readCompactions(conv.compactions), { throughId: point.throughId, time: new Date().toISOString() }];
    const { summary } = planReplay(author, conv.earlierSummary, compactions);
    conv.compactions = compactions;
    if (summary) conv.earlierSummary = summary;
    else delete conv.earlierSummary;
    const held = this.unsaved.get(id);
    // No request starts until it is saved, or put back: one sent meanwhile would carry a compaction that may not last.
    this.compacting = id;
    try {
      // Written whole: it holds whatever a request's save left unsaved.
      const write = this.transcriptWrite({ opening: this.opening, session, dir, conv, deleted: this.deleted, names: this.names });
      // Not written (the conversation was deleted, or the project closed or taken over, meanwhile) is not compacted.
      if (!write || !(await this.queueFileChange(write))) throw new Error('The conversation changed, so it was not compacted.');
      if (held && this.unsaved.get(id) === held) this.unsaved.delete(id);
    } catch (e) {
      // Not saved, so not compacted: the next request hears the conversation as its file has it.
      conv.compactions = before.compactions;
      if (!before.compactions) delete conv.compactions;
      conv.earlierSummary = before.earlierSummary;
      if (!before.earlierSummary) delete conv.earlierSummary;
      throw e;
    } finally {
      this.compacting = null;
    }
    return { id, compactions, ...(conv.earlierSummary ? { earlierSummary: conv.earlierSummary } : {}) };
  }

  /**
   * Fork conversation `id` (#5166): a new conversation holding its messages up to a settled reply exactly (see
   * shared/conversation-fork), with copies of the files those turns made, so it goes on offering them once the parent
   * is deleted. Saved at once, in turn with every change already queued, and never opened: the open conversation and a
   * running request, in that conversation or any other, go on as they were (a running turn stays behind). `current`
   * says the opening of the project it was asked in is still the editor's. Refused in a project open read-only, while
   * the history is cleared or a compaction is saved, and once the conversation is deleted. Nothing is left behind when
   * it fails. `directionId`: the design direction of the reply it is forked through that it is branched for (#5179),
   * named in its lineage.
   */
  async forkConversation(
    id: unknown,
    options?: unknown,
    current: () => boolean = () => true,
    seed?: ForkStart,
    directionId?: string
  ): Promise<Conversation> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    if (session.readOnly) throw new Error(session.readOnly.reason);
    if (typeof id !== 'string' || !CONVERSATION_ID.test(id) || this.gone(id)) throw new Error('Unknown conversation.');
    const { throughMessageId, title, requireDesign } = readForkOptions(options);
    const { opening, deleted } = this;
    const changed = () => this.deps.session() !== session || this.opening !== opening || !current();
    // Why it can't go now: checked when it is asked for, when its turn comes, and before it is put in place.
    const refusal = (): string | null =>
      session.readOnly
        ? session.readOnly.reason
        : changed()
          ? 'The project changed, so no branch was created.'
          : this.clearingAll
            ? 'The conversation history is being cleared. Try again in a moment.'
            : // A compaction changes the conversation before it is saved, and is put back when that fails.
              this.compacting === id
              ? 'The conversation is being compacted. Try again in a moment.'
              : null;
    const now = refusal();
    if (now) throw new Error(now);
    // The conversation as it stands when the fork is asked for. What main holds of it (a request's thread, newer than
    // its file, which a new one has none of yet, or the open one) is copied now, so nothing that happens in it before
    // the fork's turn comes goes with the fork: a turn running then stays behind however soon it ends, and a reply
    // still running can't be named. Otherwise it is read from its file when its turn comes: the changes asked for
    // before the fork have landed in it then, and a request can only have started in it since, its save queued behind.
    const held = this.runThread(id) ?? (this.conversation?.id === id ? this.conversation : null);
    const snapshot = held ? structuredClone(held) : null;
    if (snapshot) forkPoint(snapshot.messages, throughMessageId);
    // The site's design as the fork is asked for (#5168), taken in turn with the saves asked for before it, and held
    // until the fork is recorded or fails: a change saved before the fork's turn comes is not the fork's.
    // A variation (#5176) starts from the design its siblings share (variationSeed), held by whoever took it: given up,
    // the fork lets go only of its own branch.
    const starting = seed ? Promise.resolve<ForkStart>({ ...seed, enrolled: null }) : (session.forkStart?.(id) ?? null);
    // Its failure is the fork's, heard when the fork's turn comes.
    starting?.catch(() => undefined);
    let start: ForkStart | null = null;
    let recorded: string | null = null;
    try {
      return await this.queueFileChange(async () => {
        start = starting && (await starting);
        const turn = refusal();
        if (turn) throw new Error(turn);
        // A delete queued ahead of it has removed the conversation and its files; one queued behind it waits for it.
        if (deleted.has(id)) throw new Error('That conversation was deleted, so no branch was created.');
        const source =
          snapshot ??
          (await this.readStoredConversation(dir, id).catch((e: NodeJS.ErrnoException) => {
            throw e.code === 'ENOENT' ? new Error('Unknown conversation.') : e;
          }));
        // Only into the project's own chat folder, reached through plain folders: never through a link to elsewhere.
        await fs.mkdir(dir, { recursive: true });
        if (!(await privateFolder(session.local(), '', ['sessions', 'chat'])))
          throw new Error('The project’s chat history is not in a plain folder, so no branch was created.');
        // Its name as it stands now: a rename queued ahead has landed, or been put back when its save failed.
        source.title = this.names.get(id) ?? held?.title ?? source.title;
        if (!title?.trim() && !this.listedTitles) {
          await this.readConversations(dir, opening);
          const changedWhileReading = refusal();
          if (changedWhileReading) throw new Error(changedWhileReading);
        }
        const fork = forkOf(
          source,
          { id: newId('c'), createdAt: new Date().toISOString(), throughMessageId, title, directionId },
          title?.trim() ? undefined : new Set(this.listedTitles?.values())
        );
        // Its design state, recorded before its file is written: a crash between them leaves a branch with no file,
        // which the next opening lets go. From its parent's latest reply, the design the fork was asked for; from an
        // earlier one, the design that reply's turn left.
        let designState: ConversationDesignState | undefined;
        if (start && session.forkRecord) {
          const latest = forkPoint(source.messages);
          const through = fork.messages[fork.messages.length - 1];
          const parentRunId = source.messages.find((m) => m?.id === latest)?.runId ?? null;
          recorded = fork.id;
          designState = await session.forkRecord(
            start,
            id,
            fork.id,
            through.id === latest ? null : { runId: through.runId },
            parentRunId,
            !!requireDesign
          );
        } else if (requireDesign && fork.messages[fork.messages.length - 1]?.id !== forkPoint(source.messages))
          // With no design state to record, an earlier reply's design can't be had: refused, as the session would.
          throw new Error('The site’s design at that reply is no longer kept, so you can’t branch from there. Try a later reply.');
        // Its files first, then the conversation that names them: a fork listed always offers what its turns made.
        const files = await this.copyForkedFiles(session, dir, source.id, fork, refusal);
        try {
          await this.writeFileAtomically(dir, `${fork.id}.json`, JSON.stringify(fork), opening, () => !refusal());
          if (this.opening === opening) this.listedTitles?.set(fork.id, fork.title);
        } catch (e) {
          await files.undo();
          throw new Error(refusal() ?? (e instanceof Error ? e.message : String(e)));
        }
        return designState ? { ...fork, designState } : fork;
      });
    } catch (e) {
      // Not made: the design it held, and the branches it made, are let go.
      const held = start as ForkStart | null;
      if (held) await session.forkAbandon?.(held, id, recorded).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Where conversation `id` can be forked from with its design (#5173), read as readConversation reads it, without
   * opening it: its latest settled reply (from the design it has now), and each earlier one while the design its turn
   * left is kept.
   */
  async forkPoints(id: unknown): Promise<ConversationForkPoints> {
    const session = this.deps.session();
    const { conversation } = await this.readConversation(id);
    const replies = settledReplies(conversation.messages);
    const latest = replies.at(-1) ?? null;
    const earlier = replies.slice(0, -1);
    const runs = earlier.flatMap((r) => (r.runId ? [r.runId] : []));
    const kept = runs.length && session?.keptTurnDesigns ? await session.keptTurnDesigns(runs) : new Set<string>();
    if (this.deps.session() !== session) throw new Error('The project changed while its conversation was loading.');
    const points: ConversationForkPoints['replies'] = {};
    for (const r of earlier)
      points[r.id] = r.runId && kept.has(r.runId) ? { available: true } : { available: false, reason: 'history-pruned' };
    if (latest) points[latest.id] = { available: true };
    return { latestMessageId: latest?.id ?? null, replies: points };
  }

  /**
   * Copy the files the turns of `fork` made (#1926) from conversation `from`'s folder into its own, each read only when
   * it is still a plain file of the size its turn names, from plain folders only, and written only where nothing is.
   * Run in the queue of file changes. A file that can't be copied fails the fork, with every copy taken back.
   */
  private async copyForkedFiles(
    session: RunSession,
    dir: string,
    from: string,
    fork: Conversation,
    refusal: () => string | null
  ): Promise<{ undo: () => Promise<void> }> {
    const made = new Map<string, ChatGeneratedFile>();
    for (const m of fork.messages) if (m?.role === 'assistant') for (const f of storedGeneratedFiles(m.result?.files)) made.set(f.id, f);
    if (!made.size) return { undo: async () => undefined };
    if (!(await privateFolder(session.local(), from)))
      throw new Error('The files this conversation made are no longer available, so no branch was created.');
    // Its own folder, new: one already there is not this fork's to fill, or to take back.
    const own = join(dir, fork.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.mkdir(own);
    const undo = () => fs.rm(own, { recursive: true, force: true }).catch(() => undefined);
    try {
      const target = join(dir, ...generatedFilesDir(fork.id));
      await fs.mkdir(target);
      if (!(await privateFolder(session.local(), fork.id)))
        throw new Error('Its folder in the project’s chat history is not a plain folder.');
      for (const f of made.values()) {
        const why = refusal();
        if (why) throw new Error(why);
        const name = generatedFileStoredName(f);
        const bytes = await readGeneratedCopy(join(dir, ...generatedFilesDir(from), name), f.bytes);
        if (!bytes) throw new Error(`The file “${f.name}” this conversation made is no longer available, so no branch was created.`);
        await fs.writeFile(join(target, name), bytes, { flag: 'wx' });
      }
    } catch (e) {
      await undo();
      throw e;
    }
    return { undo };
  }

  /**
   * Delete one conversation and nothing else: the site, its undo history and every other conversation stay. Changes
   * queued before it land first; nothing asked for after it can open or name it. The open one gives way to a new
   * conversation. A delete that fails leaves the conversation as it was, still listed and still saved. `designKept`: the
   * author was told its own design stays (#5429); one that would go now (another that kept it was deleted since, or the
   * site moved off it) is refused, to be asked about again.
   */
  async deleteConversation(id: string, { designKept = false }: { designKept?: boolean } = {}): Promise<Conversation> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    this.canChange(session, id, 'deleting a conversation');
    if (this.removing.has(id)) throw new Error('That conversation is already being deleted.');
    const open = this.conversation?.id === id;
    // This opening's own records: a delete that finishes after the project closed never marks another opening's.
    const { removing, deleted } = this;
    removing.add(id);
    // No request may start in the open conversation while it goes: it would add to a thread being removed.
    if (open) this.clearing++;
    try {
      await this.queueFileChange(async () => {
        if (session.readOnly) throw new Error(session.readOnly.reason);
        if (this.deps.session() !== session) throw new Error('The project changed, so the conversation was not deleted.');
        // Read in turn with the deletes before it, whose branches are gone by now; and the project, which may have become
        // read-only here while it was read, checked again.
        if (designKept && (await session.designsLost?.([id]))?.includes(id)) throw new Error(DESIGN_GOES_NOW);
        // Checked above too, but the read awaited: the lock may have gone meanwhile.
        const lockLost = (session.readOnly as { reason: string } | null)?.reason;
        if (lockLost) throw new Error(lockLost);
        // Its generated files go first (#1926): a delete that can't remove them fails with the conversation still
        // listed, so it can be asked for again, and never leaves them behind a conversation that is gone. Only a folder
        // reached through plain folders is removed: never whatever a link leads to.
        const files = join(dir, id);
        const there = await fs.lstat(files).catch(() => null);
        // A link in its place goes itself; a folder reached through a link further up is left where it is.
        if (there?.isSymbolicLink()) await fs.rm(files, { force: true });
        else if (there && (await privateFolder(session.local(), id, ['sessions', 'chat', id])))
          await fs.rm(files, { recursive: true, force: true });
        await fs.rm(join(dir, `${id}.json`), { force: true });
        deleted.add(id);
        if (this.deleted === deleted) this.listedTitles?.delete(id);
        // Its branch goes with it (#5168), and whatever only that kept is let go: its forks keep their own. One that
        // can't be let go now is, when the project next opens, as its conversation has no file.
        await session.dropBranches?.([id]).catch(() => undefined);
      });
    } finally {
      removing.delete(id);
      if (open) this.clearing--;
    }
    this.sameSession(session);
    if (deleted === this.deleted) {
      this.unsaved.delete(id);
      this.unread.delete(id);
    }
    if (this.conversation?.id === id) {
      // A new one in its place: the site stays the branch's whose design it holds, as for New conversation (#5170),
      // unless that was the deleted one's.
      const fresh = this.freshConversation();
      const owner = session?.branchNow?.();
      if (owner !== undefined && owner !== id) {
        const unknown = this.provisional;
        this.show(fresh);
        this.provisional = unknown;
      } else this.conversation = fresh;
    } else if (session && session === this.deps.session() && session.branchNow?.() === id) {
      // The site held the deleted one's design while another was read: its saves are no conversation's until one is
      // opened or sent in, which then has its own design put there.
      await session.ownBranch?.(null).catch(() => undefined);
    }
    return this.conversation ?? (await this.loadConversations()).active;
  }

  /**
   * `designsTold`: the conversations the author was told lose their own designs with it (#5429); a clear that would
   * lose another's now is refused, to be asked about again.
   */
  async clearHistory({ designsTold }: { designsTold?: readonly string[] } = {}): Promise<Conversation> {
    if (this.deps.session()?.readOnly) return (await this.loadConversations()).active;
    this.notRunning('clearing the history');
    const session = this.deps.session();
    const dir = this.chatDir();
    // No request may start while the files are going: it would add to a conversation that is being removed.
    this.clearing++;
    this.clearingAll++;
    const { opening } = this;
    this.clearingIn.set(opening, (this.clearingIn.get(opening) ?? 0) + 1);
    try {
      // After a finished request's transcript write (which would bring a cleared conversation back), and any
      // rename or delete already asked for.
      // The organization goes with the folder: one written from a list read before the clear is refused (see
      // organizeConversations), even when there was nothing to clear.
      if (dir)
        await this.queueFileChange(async () => {
          if (designsTold && session && this.deps.session() === session) {
            const lost = (await session.designsLost?.(null)) ?? [];
            if (lost.some((id) => !designsTold.includes(id))) throw new Error(DESIGNS_GO_NOW);
            if (session.readOnly) throw new Error(session.readOnly.reason);
          }
          // Cleared from here: work begun before it never lands in it. A clear refused above leaves it as it was, and
          // `clearing` held that work meanwhile.
          this.clears++;
          // Only this opening's: a clear an earlier opening queued never turns this one's lists away.
          if (this.opening === opening) this.organizationRevision++;
          await fs.rm(dir, { recursive: true, force: true });
          // Every branch goes with its conversation (#5168).
          if (session && this.deps.session() === session) await session.dropBranches?.(null).catch(() => undefined);
        });
      else {
        this.clears++;
        await this.saving;
      }
    } finally {
      this.clearing--;
      this.clearingAll--;
      const left = (this.clearingIn.get(opening) ?? 1) - 1;
      if (left) this.clearingIn.set(opening, left);
      else this.clearingIn.delete(opening);
    }
    this.sameSession(session);
    this.unsaved.clear();
    this.listedTitles?.clear();
    this.unread.clear();
    this.picks++;
    this.conversation = this.freshConversation();
    return this.conversation;
  }

  /**
   * The write of transcript `to` as it is now (a request's, or the open conversation a rename saves): its bytes are
   * taken at once, and where they go was taken with `to`, so a conversation switch before the write runs cannot
   * change what is written or where.
   */
  private transcriptWrite(to: RunTranscript): (() => Promise<boolean>) | null {
    const { opening, session, dir, conv, deleted, names } = to;
    // An earlier opening of the project saves nothing: its session may be closing, its lock gone. Also covers a run
    // that ends after another app took the project over.
    if (opening !== this.opening || session.readOnly) return null;
    if ((!conv.messages.length && !conv.named) || !CONVERSATION_ID.test(conv.id)) return null;
    const saved = JSON.parse(JSON.stringify(conv)) as Conversation;
    return async () => {
      // Checked again when the write's turn comes: the project may have been taken over or closed, or the
      // conversation deleted (by a delete that finished: one that failed leaves it to be saved as usual), meanwhile.
      if (opening !== this.opening || session.readOnly || deleted.has(conv.id)) return false;
      // The messages as they were when the write was asked for; the name as it is now, so a rename that landed
      // after this write was queued is never written over, whichever conversation is open by then.
      const renamed = names.get(conv.id);
      saved.title = renamed ?? conv.title;
      if (renamed !== undefined || conv.named) saved.named = true;
      else delete saved.named;
      await this.writeConversation(dir, saved, opening);
      return true;
    };
  }

  /**
   * Replace a conversation's file whole: written beside it, then moved over it, so a reader never sees half. With
   * `opening`, a write that the project's closing overtook fails rather than being moved into place.
   */
  private async writeConversation(dir: string, conv: Conversation, opening?: object) {
    const titles = this.listedTitles;
    await this.writeFileAtomically(dir, `${conv.id}.json`, JSON.stringify(conv), opening);
    titles?.set(conv.id, conv.title);
  }

  /** Replace file `name` in the chat folder whole, as writeConversation does. */
  private async writeFileAtomically(dir: string, name: string, bytes: string, opening?: object, still: () => boolean = () => true) {
    const target = join(dir, name);
    const tmp = `${target}.${newId('t')}.tmp`;
    await fs.mkdir(dir, { recursive: true });
    try {
      await fs.writeFile(tmp, bytes);
      if (opening && opening !== this.opening) throw new Error('The project closed, so the conversation was not saved.');
      if (!still()) throw new Error('Another app is editing this project, so the change was not saved.');
      await fs.rename(tmp, target);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  }

  /** Run a change to the stored conversations after every change already queued, and answer with its outcome. */
  protected queueFileChange<T>(change: () => Promise<T>): Promise<T> {
    const done = this.saving.then(change);
    this.saving = done.then(
      () => undefined,
      () => undefined
    );
    return done;
  }

  /**
   * Save a request's transcript after any save already under way, so the newest bytes are always the last written. Its
   * thread is held in memory until the write lands (see unsaved): one that is skipped or fails stays there. `after`, a
   * record the transcript must not reach the disk ahead of (the design state its turn left, #5168), is waited for first.
   */
  protected queueSave(to: RunTranscript, after?: Promise<unknown>): Promise<void> {
    // Each save its own entry: an earlier one that lands never lets go of what a later one has still to write.
    const save = {};
    if (to.opening === this.opening && !to.deleted.has(to.conv.id)) this.unsaved.set(to.conv.id, { conv: to.conv, save });
    const write = this.transcriptWrite(to);
    this.saving = this.saving
      .then(async () => {
        await after?.catch(() => undefined);
        if ((await write?.()) && this.unsaved.get(to.conv.id)?.save === save) this.unsaved.delete(to.conv.id);
      })
      .catch(() => undefined);
    return this.saving;
  }

  /** Whether `run` waits for an answer to a question the author's held edits can be saved beside (#1281). */
  protected saveable(run: ActiveRun): boolean {
    // Never a live-session guest's request: what the host saves would reach a model working for the guest, the
    // project brief among it, which the guest is never shown.
    return (
      run.mode === 'edit' &&
      !run.delegation &&
      run.status === 'awaiting-input' &&
      !run.abort.signal.aborted &&
      !!run.pendingQuestion?.saveable
    );
  }
}
