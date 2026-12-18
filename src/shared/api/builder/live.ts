/** BuilderApi's namespaces for pinned notes and live sessions. Part of `@shared/api`. */
import type { LiveAiContext } from '../../live/ai';
import type { LiveEditBatch } from '../../live/capabilities';
import type { LockCommand, LockView } from '../../live/element-locks';
import type { SessionDuration } from '../../live/expiry';
import type { GuestRole } from '../../live/limits';
import type { Cursor, Presence } from '../../live/messages';
import type { GuestNotes, LiveNoteResult, LiveNotes, NoteDraft } from '../../live/notes';
import type { LiveApplyResult, LiveProjectSnapshot } from '../../live/snapshot';
import type {
  LiveCommandResult,
  LiveHostState,
  LiveRun,
  LiveStartResult,
  RemoteAi,
  RemoteAiSendResult,
  RemoteJoinResult,
  RemoteState
} from '../live';
import type { StopMode } from '../conversations';
import type { KeptDraft } from '../project';

/** `window.builder.notes`. */
export type BuilderNotesApi = {
  /** The notes as they are now, newest first, in the opening named (its snapshot's workspaceKey); null when that is not the project open. */
  list(opening: string): Promise<LiveNotes | null>;
  /** Leave a note, on the page and element named. */
  add(opening: string, draft: NoteDraft): Promise<LiveNoteResult>;
  /** Mark a note done, or open it again. */
  resolve(opening: string, id: string, resolved: boolean): Promise<LiveNoteResult>;
  /** Change the text of a note the host wrote (#4036); a guest's note is refused. */
  edit(opening: string, id: string, text: string): Promise<LiveNoteResult>;
  /** Delete a note; `onlyResolved`, only while it is still resolved as the delete is made (Clear resolved, #4033). */
  delete(opening: string, id: string, onlyResolved?: boolean): Promise<LiveNoteResult>;
};

/** `window.builder.live`: hosting a live session. */
export type BuilderLiveApi = {
  /** Open a room on the configured relay for the project opening `opening` (its snapshot's workspaceKey). */
  start(opts: { opening: string; duration: SessionDuration }): Promise<LiveStartResult>;
  /** End the session for everyone. */
  stop(run: LiveRun): Promise<LiveCommandResult>;
  /** Let a waiting guest in, with its own end of access if given (null: until the session ends). */
  admit(run: LiveRun, guestId: string, role: GuestRole, guestExpiresAt?: number | null): Promise<LiveCommandResult>;
  decline(run: LiveRun, guestId: string): Promise<LiveCommandResult>;
  setRole(run: LiveRun, guestId: string, role: GuestRole): Promise<LiveCommandResult>;
  setGuestExpiry(run: LiveRun, guestId: string, guestExpiresAt: number | null): Promise<LiveCommandResult>;
  kick(run: LiveRun, guestId: string): Promise<LiveCommandResult>;
  setLocked(run: LiveRun, locked: boolean): Promise<LiveCommandResult>;
  /** Allow guest notes, or stop guests leaving any more; notes already left stay. */
  setGuestNotes(run: LiveRun, allowed: boolean): Promise<LiveCommandResult>;
  /** Move the session's end later, to `expiresAt` on the relay's clock, at most 24 hours after it started. */
  extend(run: LiveRun, expiresAt: number): Promise<LiveCommandResult>;
  /** Where the host is in the editor (its page and preview width), for guests following it. The latest is kept and resent. */
  presence(run: LiveRun, presence: Presence): Promise<LiveCommandResult>;
  /**
   * Where the host's pointer is on its canvas (#4645), or null when it left it, for guests to see: sent at once while
   * the room is held, and never kept or sent again. False when it was not sent.
   */
  cursor(run: LiveRun, cursor: Cursor | null): Promise<boolean>;
  /**
   * Claim the element the host selected (or nothing), or take over the one its claim waits for (#4647): answered with
   * the claim as it stands. Null for a session that has ended.
   */
  elementLock(run: LiveRun, command: LockCommand): Promise<LockView | null>;
  /**
   * Let a collaborator ask this computer's AI to edit (#769), or stop letting it, with a limit on its requests (null:
   * none). Its requests run here, with this computer's provider; turning it off stops the one it has running.
   */
  setAi(run: LiveRun, guestId: string, grant: { allowed: boolean; turnLimit: number | null }): Promise<LiveCommandResult>;
  state(): Promise<LiveHostState>;
};

/** `window.builder.remote`: a guest in another author's live session. */
export type BuilderRemoteApi = {
  /** Ask for a place in the session an invite link names; resolves once the relay says where this app stands. */
  join(opts: { inviteLink: string; displayName: string }): Promise<RemoteJoinResult>;
  /** Leave the session; the editor goes back to the Welcome screen. */
  leave(): Promise<void>;
  state(): Promise<RemoteState>;
  /**
   * The host's project as guests are given it: the copy last received, or asked for now (`fresh`: asked again
   * whatever was received). Null when not admitted.
   */
  snapshot(joinId: string, fresh?: boolean): Promise<LiveProjectSnapshot | null>;
  /** Make a collaborator's edit in the host's project, through the host's own pipeline. */
  apply(joinId: string, batch: LiveEditBatch): Promise<LiveApplyResult>;
  /**
   * Undo or redo this guest's own edit in the host's project (#4648): the step the host offered it last
   * (RemoteState's `history`), taken back or put back on its own as a new step of the host's History.
   */
  stepHistory(joinId: string, direction: 'undo' | 'redo', entryId: string): Promise<LiveApplyResult>;
  /**
   * What the guest typed for the host's project that the host does not have yet (#4650): kept for the join named, in
   * the main process's memory only, while the guest may edit, and gone with the join. None for any other join.
   */
  drafts(joinId: string): Promise<KeptDraft[]>;
  /** Keep a draft for the join named, replacing an older version of it: whether it was kept. */
  keepDraft(joinId: string, draft: KeptDraft): Promise<boolean>;
  /** Let a draft kept for the join go, up to version `upTo` (all when not given). */
  dropDraft(joinId: string, id: string, upTo?: number): Promise<void>;
  /** Where this app is in the editor, for the others: shared while a collaborator. False when it could not be. */
  presence(joinId: string, presence: Presence): Promise<boolean>;
  /** Where this app's pointer is on its canvas (#4645), or null: sent at once while a collaborator, never kept. */
  cursor(joinId: string, cursor: Cursor | null): Promise<boolean>;
  /**
   * Claim the element this app selected (or nothing), or take over the one its claim waits for (#4647), while a
   * collaborator: answered with the claim as the host keeps it. Null when the host could not be asked or did not answer.
   */
  elementLock(joinId: string, command: LockCommand): Promise<LockView | null>;
  /** This app's requests to the host's AI in the join named (#769); null when not admitted. */
  ai(joinId: string): Promise<RemoteAi | null>;
  /** Ask the host's AI to edit the page or selection named, when the host allows it. Runs on the host's computer. */
  aiSend(joinId: string, text: string, context: LiveAiContext): Promise<RemoteAiSendResult>;
  /** Stop this app's own request, undoing its changes or keeping what it finished (#6943); false when it is no longer running. */
  aiStop(joinId: string, runId: string, how?: StopMode): Promise<boolean>;
  /** Answer the question this app's request is waiting on, in words or with an image it offered; false when it is no longer waiting. */
  aiAnswer(joinId: string, runId: string, questionId: string, answer: string | { assetId: string }): Promise<boolean>;
  /**
   * The host's pinned notes, with where each is in words (for a viewer, which holds none of the project to name them
   * from): the copy last received, or asked for now. Null when not admitted.
   */
  notes(joinId: string): Promise<GuestNotes | null>;
  /** Leave, resolve or delete a note in the host's project, as far as this guest's role allows. */
  addNote(joinId: string, draft: NoteDraft): Promise<LiveNoteResult>;
  resolveNote(joinId: string, id: string, resolved: boolean): Promise<LiveNoteResult>;
  deleteNote(joinId: string, id: string, onlyResolved?: boolean): Promise<LiveNoteResult>;
};
