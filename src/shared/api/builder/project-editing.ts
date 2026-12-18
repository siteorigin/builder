/** Part of BuilderApi's `project` namespace: saving, applying changes and history. Part of `@shared/api`. */
import type { KeptFrame, KeptPageInfo, KeptPlace } from '../../kept-page';
import type { ApplyResult, EditBatch } from '../../ops';
import type { ProjectChange } from '../../project-feed';
import type { ShopView } from '../../shop-view';
import type { ViewAsRole } from '../../view-as';
import type { AiTurnCaptures, AiTurnChanges, AiTurnReview, HistoryExpectation } from '../history';
import type { SavedInsertPlace, SavedInsertResult } from '../library';
import type { ComponentCopy, ProjectSnapshot, RetrySaveResult, UnfinishedSaveFate } from '../project';

/** `window.builder.project`: saving, applying changes and history. */
export type BuilderProjectEditingApi = {
  snapshot(): Promise<ProjectSnapshot | null>;
  /**
   * The project whole for an editor page that has just loaded, which the changes `project:changed` brings from then
   * on are made against (shared/project-feed.ts); null when none is open. The editor reads it through its transport.
   */
  feed(): Promise<ProjectChange | null>;
  /** The editor missed a change: the main process sends it the whole project on `project:changed`; false when none is open. */
  resync(): Promise<boolean>;
  /**
   * The revision the open project is at now; null when none is open. A change counts here before its files reach the
   * preview, so an editor whose snapshot is at this revision knows of everything the preview could have shown by now.
   */
  revision(): Promise<number | null>;
  /**
   * Read the project documents from disk now, as the file watcher does after a file is saved outside the app, so
   * an edit refused because its file changed on disk can be checked against what is there.
   */
  reloadFromDisk(): Promise<{ ok: boolean; message?: string }>;
  /**
   * Finish a save that did not finish (snapshot.saveFailure `unfinished`) as reopening the project would, without
   * closing it, so saving goes on (#3840). `opening` is the snapshot's workspaceKey: any other refuses it.
   */
  retrySave(opening: string): Promise<RetrySaveResult>;
  /**
   * What becomes of the save that stopped with the journal of `revision` on disk (SAVE_FAILED details `journal`) if the
   * author leaves without it (#6489), and with `discard`, let go of it when nothing of it reached the files, so
   * reopening never finishes it. `opening` is the snapshot's workspaceKey: any other refuses it.
   */
  unfinishedSave(opening: string, revision: number, discard: boolean): Promise<UnfinishedSaveFate>;
  /**
   * The author has checked the files a save set aside part way may have left out of step (snapshot.saveFailure
   * `partial`, #6425): it is no longer told of, and backups and exports go on. `opening` is the snapshot's
   * workspaceKey: any other refuses it.
   */
  settlePartialSave(opening: string): Promise<{ ok: boolean; message?: string }>;
  /**
   * Ask for the folder the project open as `opening` is backed up to (#5514), and back it up there from now on, the
   * first backup at once. `canceled` when the author closed the chooser.
   */
  chooseBackupFolder(opening: string): Promise<{ ok: true } | { ok: false; message?: string; canceled?: true }>;
  /** How often the project is backed up, in hours (BACKUP_INTERVALS), and how many backups are kept. */
  setBackupSchedule(opening: string, intervalHours: number, keep: number | null): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Stop the project's automatic backups. The backups already made stay where they are. */
  turnOffBackups(opening: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Back the project up now, whatever the interval; resolves once the backup is in its folder, or failed. */
  backUpNow(opening: string): Promise<{ ok: true; warning?: string } | { ok: false; message: string }>;
  /**
   * `opening` is the snapshot's workspaceKey of the project the change was made in: any other refuses it. `steps` saves
   * each operation as a History step of its own, in one save, with one key per operation that joins its step to the
   * one before as `coalesceKey` does (#2222). `viewAs` (#5206): made while the author views the editor as that role,
   * so it is held to the role's rules as well as the project's own (refused with SCOPE_MISMATCH): Content mode's, or a
   * live session copy editor's, checked as a guest's edit is. It only ever refuses more, and changes no setting.
   * `preview` names that preview: its History steps carry it (HistoryInfo entries' `preview`), and join no others.
   */
  apply(
    batch: EditBatch,
    opts?: { label?: string; coalesceKey?: string; steps?: string[]; opening?: string; viewAs?: ViewAsRole; preview?: string }
  ): Promise<ApplyResult>;
  /**
   * Whether the project open as `opening`, still at `revision`, would switch to installed theme `themeId` in place
   * (#4992): checked as the switch itself would be saved, saving nothing. Refused as the switch would be (CONFLICT or
   * VALIDATION_FAILED: the site can't move to that theme), or for the moment only (STALE_REVISION, BUSY, CANCELLED).
   */
  checkThemeSwitch(themeId: string, opening: string, revision: number): Promise<ApplyResult>;
  /** Wait for a generated page to be served by the current preview before opening it. Null while the preview starts. */
  previewRouteReady(route: string, revision: number): Promise<boolean | null>;
  /**
   * Compile the modules of the page at `route` in the running preview, ahead of it being opened (a page pointed at in
   * Pages): nothing of the page runs. Nothing happens while no preview is ready.
   */
  warmPreviewRoute(route: string): Promise<void>;
  /**
   * Show the shop in the running preview as `view` (#6474): the editor's sample products, or what visitors see while
   * the site has no store. Resolves with the view once a page loaded from the preview shows it, else null.
   */
  setPreviewShopView(view: ShopView): Promise<ShopView | null>;
  /** The canvas's frame shows `frame`, settled, in `opening`: pictured for the project's next opening (#1766). */
  keepPage(opening: string, frame: KeptFrame): Promise<void>;
  /** The page `frame` shows (as it is pictured) has `place` as its remembered element now, as the next opening selects it again (#1766). */
  keepPlace(opening: string, frame: KeptFrame, place: KeptPlace): Promise<void>;
  /**
   * The new project's first page as its starter made it (`starterPage`), pictured as the canvas's `frame` shows it in
   * `opening` (#3832): null when it cannot be, or no longer stands in.
   */
  starterPicture(opening: string, frame: KeptFrame): Promise<{ info: KeptPageInfo; type: string; bytes: Uint8Array } | null>;
  /**
   * Save a held edit while AI request `runId` waits for the author's answer, without stopping it (#1281). `base` is what
   * each field the edit writes held when the author made it: the edit lands only while every one still holds that, in
   * the project and where the request started, so stopping it later keeps the edit. Refused otherwise (CONFLICT, its
   * `details.held` saying why), and BUSY once the request no longer waits. `opening` as for apply.
   */
  saveWhileAsking(batch: EditBatch, opts: { runId: string; base: unknown[]; label?: string; opening?: string }): Promise<ApplyResult>;
  /**
   * Copy page content as it is now, for a later `node.paste` with the returned clipboard ID: one node, or several
   * siblings together. `opening` is the snapshot's workspaceKey of the project it was pressed in: the copy is kept
   * there only, and refused once another project (or another opening of it) is open.
   */
  copy(
    pageId: string,
    nodeId: string | string[],
    expectedRevision: number,
    opening: string
  ): Promise<{ ok: boolean; clipboardId?: string; message?: string }>;
  /**
   * Copy the component `definitionId` itself (its design, not one placement's content) onto the app's clipboard, in
   * place of whatever was copied before (#3467). `opening` as for copy. Refused, leaving the clipboard as it was, once
   * that project is no longer open or the component is not in it.
   */
  copyComponent(definitionId: string, opening: string): Promise<{ ok: true; copy: ComponentCopy } | { ok: false; message: string }>;
  /**
   * Paste the copied component `copyId` into the project open as `opening`, another than the one it was copied in
   * (#3475), still at `revision`: what was captured when it was copied is imported as a package is, reusing a component
   * this project has that matches it, and placed at `place` as its role says, as one change that one Undo takes back.
   * Code it would bring asks first, as an import does. `gone` when the app holds another copy now. `again` is where it
   * goes instead when it lands as the component `again.definitionId` this project has: beside a selected placement of it.
   */
  pasteComponent(
    copyId: string,
    place: SavedInsertPlace,
    opening: string,
    revision: number,
    again?: { definitionId: string; place: SavedInsertPlace }
  ): Promise<SavedInsertResult>;
  /**
   * Undo the latest History step. A live-session guest's step is taken back only with `confirmed`: the opening it
   * was confirmed in, and that step's id and revision as History showed it (#2192). Without it, or once History has
   * moved past it, a guest's step is refused with STALE_REVISION, changing nothing. `expected`: History as the
   * editor showed it for a press that waited behind another (#4058); refused with STALE_REVISION, changing nothing,
   * once the project is not as it was shown. Undefined when no project is open.
   */
  undo(
    confirmed?: { workspaceKey: string; entryId: string; revision: number },
    expected?: HistoryExpectation
  ): Promise<ApplyResult | undefined>;
  /**
   * Undo one history entry (`ApplyResult.entryId`) of the opening `workspaceKey`, for an Undo offered beside that
   * change. The newest entry is undone like Undo; an older one is reversed on its own as a new change when later
   * edits allow it, and refused with CONFLICT otherwise.
   */
  undoEntry(entryId: string, workspaceKey: string): Promise<ApplyResult>;
  /**
   * What an AI turn's History step changed and what came after it (issue 164): of its changes `items` only, by their
   * keys (#4549), or of every one not undone yet. It never writes.
   */
  reviewAiTurn(entryId: string, workspaceKey: string, items?: string[]): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }>;
  /** The pictures of the components AI turn `entryId` (a History step) changed, before and after it (#3466). It starts none. */
  aiTurnCaptures(entryId: string, workspaceKey: string): Promise<AiTurnCaptures>;
  /**
   * Take an AI turn back on its own, keeping every later change, as reviewed at `expected.revision` (issue 164): only
   * its changes `items`, by their keys (#4549), keeping its others, or every one not undone yet.
   */
  revertAiTurn(
    entryId: string,
    expected: { revision: number; history: string },
    workspaceKey: string,
    items?: string[]
  ): Promise<ApplyResult>;
  /** AI turn `entryId`'s changes, one row each, with what changed in each (#4549). It never writes. */
  aiTurnChanges(entryId: string, workspaceKey: string): Promise<AiTurnChanges>;
  /**
   * Record that the author keeps AI turn `entryId`'s changes `items` (#4549), when asked to review them, or with null
   * every one of them not undone, in one write: on the turn's History step, with no change to the project and nothing
   * to undo. `history` is History as the card showed it (as revertAiTurn's): refused once it has moved since, so
   * nothing the card showed as undone is kept.
   */
  keepAiTurnChanges(
    entryId: string,
    items: string[] | null,
    workspaceKey: string,
    history?: string
  ): Promise<{ ok: boolean; message?: string }>;
  /** Redo the next History step. `expected` as for undo. Undefined when no project is open. */
  redo(expected?: HistoryExpectation): Promise<ApplyResult | undefined>;
  /**
   * Step History of the opening `workspaceKey` to an entry chosen in it, in one change: `undo` undoes that entry and
   * every applied one after it, `redo` redoes every undone entry up to and including it. Refused with CONFLICT when
   * the entry has gone or History already stands past it that way, and with STALE_REVISION once History is not as
   * it was shown (`expected`): the project has moved on from its revision, or the step no longer takes `count` changes.
   */
  stepHistory(
    entryId: string,
    direction: 'undo' | 'redo',
    expected: { revision?: number; count?: number },
    workspaceKey: string
  ): Promise<ApplyResult>;
};
