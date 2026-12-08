import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  type ChatGeneratedFile,
  type CompactedConversation,
  type Conversation,
  type ConversationState,
  type ConversationSummary
} from '@shared/api';
import { compactionPoint, planReplay, readCompactions } from '@shared/earlier-summary';
import { byRecentActivity, cleanTitle, NEW_CONVERSATION, storedTitle, summarize, TITLE_MAX } from '@shared/conversations';
import { newId } from '@shared/ids';
import { normalizeOrganization, type ConversationOrganization } from '@shared/conversation-organization';
import { GENERATED_FILE_ID, generatedFilesDir, generatedFileStoredName, storedGeneratedFiles } from '@shared/chat-downloads';
import { type ActiveRun, type OrchestratorDeps, type RunSession, type RunTranscript } from './orchestrator-shared';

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

/** The file beside the conversations that holds how the author organized them (#4546). */
const ORGANIZATION_FILE = 'organization.json';
/** Why an organization written from an older list is refused: the list is read again. */
const ORGANIZATION_STALE = 'The conversations changed meanwhile, so the list was read again. Try again.';

export abstract class ConversationStore {
  protected run: ActiveRun | null = null;
  /** Calls removing conversations in progress (Clear history, or a delete of the open one): no request may start. */
  protected clearing = 0;
  /** Clear-history calls in progress: nothing is renamed or deleted meanwhile, or it would come back after the clear. */
  private clearingAll = 0;
  /**
   * The last change queued to the stored conversations (a finished request's transcript write, a list or open read, a
   * rename, a delete, a clear): each runs after the one before, so it reads and writes what those left.
   */
  protected saving: Promise<void> = Promise.resolve();
  /** A compaction is being saved (#4543): no request starts until it is, or is put back. */
  protected compacting = false;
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
  /**
   * The threads of requests that ended in this opening and are not saved yet: their write is queued, failed, or was
   * skipped (a project read-only here saves none). Each is held as it is, so it can be opened, read and listed again
   * once switched away from (#1125), until its write lands.
   */
  protected unsaved = new Map<string, { conv: Conversation; save: object }>();
  /** Clear history calls in progress per opening they were asked in: only that opening waits for them to open anything. */
  private clearingIn = new Map<object, number>();
  /** This opening of the project, replaced when another begins: a request admitted in an earlier one saves nothing. */
  protected opening: object = {};
  conversation: Conversation | null = null;
  /**
   * Changes of the open conversation asked for, counted: an open that read its file while a later one was asked for
   * gives way to it, so the thread main sends to is the one the editor shows last.
   */
  private picks = 0;

  constructor(protected deps: OrchestratorDeps) {}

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
    return c;
  }

  async loadConversations(): Promise<{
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
    const asked = this.run && this.run.transcript.opening === opening ? this.run.transcript.conv : null;
    // Read in turn with the changes queued before it (a rename or delete already asked for is in the list), and
    // before any asked for after it.
    const { list, organization, revision } = await this.queueFileChange(async () => {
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
      return { list: read, organization: await this.readOrganization(dir), revision: this.organizationRevision };
    });
    this.sameSession(session);
    const kept = list.filter((c) => !this.deleted.has(c.id) && !this.removing.has(c.id));
    // The open conversation is newer than its file (a name just given, a request still being saved), and so is a
    // running request's, which may have none yet (a new conversation is saved when its first request ends): each is
    // listed as it is in memory.
    const open = this.conversation;
    const resident = new Map<string, Conversation>();
    const running = this.run && this.run.transcript.opening === this.opening ? this.run.transcript.conv : null;
    for (const c of [opening === this.opening ? asked : null, ...[...this.unsaved.values()].map((u) => u.conv), running])
      if (c) resident.set(c.id, c);
    for (const c of resident.values()) if (!kept.some((k) => k.id === c.id) && !this.gone(c.id)) kept.push(c);
    const live = (c: Conversation) => (open?.id === c.id ? open : (resident.get(c.id) ?? c));
    const summaries = kept.map((c) => summarize(live(c))).sort(byRecentActivity);
    // Listing never replaces the open conversation: a new one is not on disk until its first message, and one
    // mid-run is saved only when the run ends. Swapping it would send the next message to another thread.
    // With none open yet, the one continued most recently opens.
    if (!this.conversation) this.conversation = kept.find((c) => c.id === summaries[0]?.id) ?? this.freshConversation();
    return { active: this.conversation, list: summaries, organization, revision };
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

  /** Clear history removes every conversation, the running request's among them, which saves itself when it ends. */
  private notRunning(doing: string) {
    if (this.run) throw new Error(`Wait for the AI to finish before ${doing}.`);
  }

  /**
   * Conversation `id` as a request of this opening holds it in memory: the running one's (newer than its file, which
   * the request writes only when it ends; a new conversation has none before that), or one that ended and is not saved
   * yet (see unsaved). Its own object, so opening it again sends the next message to the very thread the request added to.
   */
  private runThread(id: string): Conversation | null {
    const run = this.run;
    if (run && run.transcript.opening === this.opening && run.transcript.conv.id === id) return run.transcript.conv;
    return this.unsaved.get(id)?.conv ?? null;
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

  /** A request running in the open conversation goes on in the background: it adds to, and saves, its own thread. */
  async newConversation(): Promise<Conversation> {
    this.notClearing();
    this.picks++;
    this.conversation = this.freshConversation();
    return this.conversation;
  }

  async openConversation(id: string): Promise<Conversation> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!dir) throw new Error('No project open');
    if (typeof id !== 'string' || !/^c_[a-z0-9]+$/.test(id) || this.gone(id)) throw new Error('Unknown conversation.');
    // The open conversation is newer than its file, which a finished request may still be writing; a running
    // request's is newer still (see runThread). A request elsewhere goes on in the background: it saves only its own.
    this.notClearing();
    const pick = ++this.picks;
    if (this.conversation?.id === id) return this.conversation;
    const running = this.runThread(id);
    if (running) return (this.conversation = running);
    // Read in turn with the writes, renames and deletes queued before it, so it reads what they left (a request that
    // ended meanwhile queued its save ahead of this read).
    const c = await this.queueFileChange(() => this.readStoredConversation(dir, id));
    this.sameSession(session);
    // Checked after the read too: a delete may have been asked for, or the request in it started, while it was loading.
    if (this.gone(id)) throw new Error('That conversation was deleted.');
    if (pick !== this.picks) throw new Error('Another conversation was opened meanwhile.');
    this.conversation = this.runThread(id) ?? c;
    return this.conversation;
  }

  /**
   * Read conversation `id` without opening it: the open thread stays as it is. A request's thread is read as it is in
   * memory, its newest turn included (a new conversation has no file until its first request ends), with where that
   * request is; any other conversation is read from its file, in turn with the changes queued before it.
   */
  async readConversation(id: unknown): Promise<ConversationState> {
    const session = this.deps.session();
    const dir = this.chatDir();
    if (!session || !dir) throw new Error('No project open');
    if (typeof id !== 'string' || !/^c_[a-z0-9]+$/.test(id) || this.gone(id)) throw new Error('Unknown conversation.');
    const live = this.liveConversation(id);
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
    return this.liveConversation(id) ?? { conversation: c, run: this.runGoing() };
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
  private liveConversation(id: string): ConversationState | null {
    const conv = this.runThread(id) ?? (this.conversation?.id === id ? this.conversation : null);
    return conv ? { conversation: structuredClone(conv), run: this.runGoing() } : null;
  }

  /** The request still going in this opening, and the conversation it was filed in, whichever is open. */
  private runGoing(): ConversationState['run'] {
    const run = this.run;
    // Ended once its turn has a result, whatever the status says until the run is let go.
    if (!run || run.transcript.opening !== this.opening || run.message.result) return null;
    return {
      runId: run.id,
      status: run.status,
      mode: run.mode,
      conversationId: run.transcript.conv.id,
      ...(this.saveable(run) ? { saveable: true } : {}),
      ...(run.capturing ? { capturing: true } : {})
    };
  }

  /**
   * Name a conversation, in turn with every change already queued. The open one takes the name and is saved with it
   * (one with nothing in it yet is saved, name and all, with its first message); any other is rewritten in its file.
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
    await this.queueFileChange(async () => {
      // Checked when its turn comes: the project may have been taken over, or the conversation deleted, meanwhile.
      if (session.readOnly) throw new Error(session.readOnly.reason);
      if (this.deleted.has(id)) throw new Error('Unknown conversation.');
      this.sameSession(session);
      // The open conversation, or one a request left unsaved (see unsaved), is newer than its file, if it has one.
      const open = this.conversation?.id === id ? this.conversation : (this.unsaved.get(id)?.conv ?? null);
      // Its entry as it is now: a request that ends in it before this write lands registers a newer save of its own.
      const held = this.unsaved.get(id);
      // Never with a running request's messages (that request saves them, and the name, when it ends); a request in
      // another thread changes nothing here.
      if (open && this.run?.transcript.conv !== open) {
        // Written from memory, whose messages are all settled. One with nothing in it yet is saved, name and all, with
        // its first message.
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
    this.compacting = true;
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
      this.compacting = false;
    }
    return { id, compactions, ...(conv.earlierSummary ? { earlierSummary: conv.earlierSummary } : {}) };
  }

  /**
   * Delete one conversation and nothing else: the site, its undo history and every other conversation stay. Changes
   * queued before it land first; nothing asked for after it can open or name it. The open one gives way to a new
   * conversation. A delete that fails leaves the conversation as it was, still listed and still saved.
   */
  async deleteConversation(id: string): Promise<Conversation> {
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
      });
    } finally {
      removing.delete(id);
      if (open) this.clearing--;
    }
    this.sameSession(session);
    if (deleted === this.deleted) this.unsaved.delete(id);
    if (this.conversation?.id === id) this.conversation = this.freshConversation();
    return this.conversation ?? (await this.loadConversations()).active;
  }

  async clearHistory(): Promise<Conversation> {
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
          // Only this opening's: a clear an earlier opening queued never turns this one's lists away.
          if (this.opening === opening) this.organizationRevision++;
          await fs.rm(dir, { recursive: true, force: true });
        });
      else await this.saving;
    } finally {
      this.clearing--;
      this.clearingAll--;
      const left = (this.clearingIn.get(opening) ?? 1) - 1;
      if (left) this.clearingIn.set(opening, left);
      else this.clearingIn.delete(opening);
    }
    this.sameSession(session);
    this.unsaved.clear();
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
    if (!conv.messages.length || !/^c_[a-z0-9]+$/.test(conv.id)) return null;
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
    await this.writeFileAtomically(dir, `${conv.id}.json`, JSON.stringify(conv), opening);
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
   * thread is held in memory until the write lands (see unsaved): one that is skipped or fails stays there.
   */
  protected queueSave(to: RunTranscript): Promise<void> {
    // Each save its own entry: an earlier one that lands never lets go of what a later one has still to write.
    const save = {};
    if (to.opening === this.opening && !to.deleted.has(to.conv.id)) this.unsaved.set(to.conv.id, { conv: to.conv, save });
    const write = this.transcriptWrite(to);
    this.saving = this.saving
      .then(async () => {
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
