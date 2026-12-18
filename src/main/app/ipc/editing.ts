/**
 * The editor's requests that read and change the open project: its snapshot, edits, history, copies and saved components.
 */
import { clipboard } from 'electron';
import type { ApplyResult } from '@shared/ops';
import { historyExpectation } from '../../history-keys';
import { readInsertPlace } from '../../saved-components';
import { readWebflowClipboard } from '../../webflow-clipboard';
import { win } from '../state';
import { controller, appClipboard } from '../services';
import { learnHistory } from '../recording';
import { handle } from './handle';

/** A list of an AI turn's change keys (#4549), as the editor sends them: a few short texts. */
function isKeyList(v: unknown): v is string[] {
  // As many as a turn can change: a source's sync writes up to its record limit, an entry each (#4549).
  return Array.isArray(v) && v.length <= 20_000 && v.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 1000);
}

export function registerEditingRequests() {
  handle('project:snapshot', () => controller.snapshot(), { anytime: true });
  // The editor's copy of the project (shared/project-feed.ts): a page that has just loaded is given it whole, and
  // the changes that follow are made against it; one that missed a change is sent it whole on project:changed.
  handle('project:feed', () => controller.editorFeed(), { anytime: true });
  handle('project:resync', () => controller.resyncEditor());
  handle('project:revision', () => controller.projectRevision());
  handle('project:reloadFromDisk', () => controller.reloadFromDisk());
  handle('project:retrySave', (opening: unknown) => controller.retrySave(opening));
  handle('project:unfinishedSave', (opening: unknown, revision: unknown, discard: unknown) =>
    controller.unfinishedSave(opening, revision, discard)
  );
  handle('project:settlePartialSave', (opening: unknown) => controller.settlePartialSave(opening));
  // Automatic backups (#5514): the folder is chosen here, never named by the editor.
  handle('project:chooseBackupFolder', (opening: unknown) => controller.chooseBackupFolder(opening));
  handle('project:setBackupSchedule', (opening: unknown, hours: unknown, keep: unknown) =>
    controller.setBackupSchedule(opening, hours, keep)
  );
  handle('project:turnOffBackups', (opening: unknown) => controller.turnOffBackups(opening));
  handle('project:backUpNow', (opening: unknown) => controller.backUpNow(opening));
  handle('project:apply', (batch, opts) => controller.apply(batch, opts));
  handle('project:saveWhileAsking', (batch, opts) => controller.saveWhileAsking(batch, opts));
  handle('project:checkThemeSwitch', (themeId: unknown, opening: unknown, revision: unknown) =>
    controller.checkThemeSwitch(themeId, opening, revision)
  );
  handle('project:keepPage', (opening: unknown, frame: unknown) => controller.keepPage(opening, frame));
  handle('project:keepPlace', (opening: unknown, frame: unknown, place: unknown) => controller.keepPlace(opening, frame, place));
  handle('project:starterPicture', (opening: unknown, frame: unknown) => controller.starterPicture(opening, frame));
  handle('project:previewRouteReady', (route, revision) =>
    typeof route === 'string' && typeof revision === 'number' ? controller.previewRouteReady(route, revision) : false
  );
  handle('project:warmPreviewRoute', (route) => (typeof route === 'string' ? controller.warmPreviewRoute(route) : undefined));
  handle('project:setPreviewShopView', (view) => controller.setPreviewShopView(view));
  // One node, or several siblings copied together (the session checks they are siblings on that page).
  const nodeIds = (v: unknown): v is string | string[] =>
    typeof v === 'string' || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string'));
  // Each Copy, of content or of a component, replaces what the app's clipboard held once its project has taken it, in
  // the order the Copies were asked for (app-clipboard.ts).
  handle('project:copy', (pageId: unknown, nodeId: unknown, rev: unknown, key: unknown) => {
    if (!(typeof pageId === 'string' && nodeIds(nodeId) && typeof rev === 'number' && typeof key === 'string'))
      return { ok: false, message: 'Nothing to copy.' };
    const from = controller.copiedFrom(key);
    return appClipboard.copy(
      () => controller.copy(pageId, nodeId, rev, key),
      (r) => (r.ok && from ? { kind: 'element', ...from } : null)
    );
  });
  // What a component's copy captured for another project (#3475) stays here: the editor is told only of the copy.
  handle('project:copyComponent', async (definitionId: unknown, key: unknown) => {
    if (typeof definitionId !== 'string' || typeof key !== 'string') return { ok: false, message: 'Nothing to copy.' };
    const r = await appClipboard.copy(
      () => controller.copyComponent(definitionId, key),
      (a) => (a.ok ? a.copy : null),
      (a) => (a.ok ? a.capture : undefined)
    );
    return r.ok ? { ok: true, copy: r.copy } : r;
  });
  // A copied component pasted into another project (#3475): only the copy the editor named, while the app still holds it.
  handle('project:pasteComponent', (copyId: unknown, place: unknown, opening: unknown, revision: unknown, again: unknown) => {
    const at = readInsertPlace(place);
    if (typeof copyId !== 'string' || !at || typeof opening !== 'string' || !Number.isInteger(revision))
      return { ok: false, message: 'Nothing to paste.' };
    const beside =
      again && typeof again === 'object' && typeof (again as { definitionId?: unknown }).definitionId === 'string'
        ? readInsertPlace((again as { place?: unknown }).place)
        : null;
    // The other place is in the same tree: where it goes decides nothing of what lands.
    if (again !== undefined && (!beside || beside.owner.kind !== at.owner.kind || beside.owner.id !== at.owner.id))
      return { ok: false, message: 'Nothing to paste.' };
    const rev = revision as number;
    const held = appClipboard.component(copyId);
    if (!held)
      return { ok: false, gone: true, message: 'Nothing was pasted. Something else has been copied since. Paste again to paste it.' };
    return controller.pasteComponent(
      held,
      at,
      opening,
      rev,
      beside ? { definitionId: (again as { definitionId: string }).definitionId, place: beside } : undefined
    );
  });
  // The focused field's own Undo and Redo (in the editor, a dialog or the preview frame): the renderer sends
  // these only when a text field owns history; project history goes through project:undo and project:redo.
  handle('edit:undo', () => win?.webContents.undo());
  handle('edit:redo', () => win?.webContents.redo());
  // The clipboard's words alone, for the post writer's Paste and Match Style.
  handle('edit:plainText', () => clipboard.readText());
  // A section copied in Webflow's Designer, for ⌘V on the canvas (#5387), and its stamp alone for each Copy in the editor.
  handle('edit:webflowClipboard', () => readWebflowClipboard(clipboard));
  handle('edit:webflowStamp', () => readWebflowClipboard(clipboard).then((c) => c.stamp));
  handle('edit:pasteAndMatchStyle', () => win?.webContents.pasteAndMatchStyle());
  // A request still running holds History, even once its changes are kept while it captures a review edition (#1984).
  const aiHolds = (direction: 'undo' | 'redo'): ApplyResult => ({
    ok: false,
    revision: controller.session?.revision ?? 0,
    error: { code: 'BUSY' as const, message: `Stop the AI before ${direction === 'undo' ? 'undoing' : 'redoing'}.`, recoverable: true }
  });
  // A guest's step goes back only as the author confirmed it: the opening, and the step's id and revision (#2192).
  const confirmedUndo = (v: unknown): { workspaceKey: string; entryId: string; revision: number } | undefined => {
    const o = v as Record<string, unknown> | null;
    return !!o &&
      typeof o === 'object' &&
      typeof o.workspaceKey === 'string' &&
      typeof o.entryId === 'string' &&
      Number.isInteger(o.revision)
      ? { workspaceKey: o.workspaceKey, entryId: o.entryId, revision: o.revision as number }
      : undefined;
  };
  // What History showed for a press that waited behind another (#4058); one that cannot be read is refused.
  const unreadStep = (direction: 'undo' | 'redo'): ApplyResult => ({
    ok: false,
    revision: controller.session?.revision ?? 0,
    error: { code: 'INVALID_ARGUMENT' as const, message: `Nothing to ${direction}.`, recoverable: false }
  });
  handle('project:undo', (confirmed?: unknown, expected?: unknown) => {
    const guard = historyExpectation(expected);
    if (guard === null) return unreadStep('undo');
    return controller.aiBusy() ? aiHolds('undo') : learnHistory('undo', () => controller.undo(confirmedUndo(confirmed), guard));
  });
  handle('project:undoEntry', (entryId: unknown, key: unknown) =>
    typeof entryId === 'string' && typeof key === 'string'
      ? learnHistory('history', () => controller.undoEntry(entryId, key))
      : {
          ok: false,
          revision: controller.session?.revision ?? 0,
          error: { code: 'INVALID_ARGUMENT', message: 'Nothing to undo.', recoverable: false }
        }
  );
  handle('project:reviewAiTurn', (entryId: unknown, key: unknown, items?: unknown) =>
    typeof entryId === 'string' && typeof key === 'string' && (items === undefined || isKeyList(items))
      ? controller.reviewAiTurn(entryId, key, items)
      : { ok: false, message: 'Nothing to review.' }
  );
  handle('project:aiTurnChanges', (entryId: unknown, key: unknown) =>
    typeof entryId === 'string' && typeof key === 'string'
      ? controller.aiTurnChanges(entryId, key)
      : { state: 'unavailable', message: 'Nothing to show.' }
  );
  handle('project:keepAiTurnChanges', (entryId: unknown, items: unknown, key: unknown, history?: unknown) =>
    typeof entryId === 'string' &&
    typeof key === 'string' &&
    (items === null || (isKeyList(items) && items.length)) &&
    (history === undefined || typeof history === 'string')
      ? controller.keepAiTurnChanges(entryId, items, key, history)
      : { ok: false, message: 'Nothing to keep.' }
  );
  handle('project:aiTurnCaptures', (entryId: unknown, key: unknown) =>
    typeof entryId === 'string' && typeof key === 'string'
      ? controller.aiTurnCaptures(entryId, key)
      : { state: 'unavailable', message: 'Nothing to show.' }
  );
  handle('project:revertAiTurn', (entryId: unknown, expected: unknown, key: unknown, items?: unknown) => {
    const { revision, history } = (expected ?? {}) as { revision?: unknown; history?: unknown };
    return typeof entryId === 'string' &&
      typeof key === 'string' &&
      Number.isInteger(revision) &&
      typeof history === 'string' &&
      (items === undefined || (isKeyList(items) && items.length > 0))
      ? learnHistory('review', () => controller.revertAiTurn(entryId, { revision: revision as number, history }, key, items))
      : {
          ok: false,
          revision: controller.session?.revision ?? 0,
          error: { code: 'INVALID_ARGUMENT', message: 'Nothing to undo.', recoverable: false }
        };
  });
  handle('project:redo', (expected?: unknown) => {
    const guard = historyExpectation(expected);
    if (guard === null) return unreadStep('redo');
    return controller.aiBusy() ? aiHolds('redo') : learnHistory('redo', () => controller.redo(guard));
  });
  // What History showed: the revision it stood at and how many changes the step takes.
  const shown = (v: unknown): v is { revision: number; count: number } => {
    const o = v as Record<string, unknown> | null;
    return !!o && typeof o === 'object' && Number.isInteger(o.revision) && Number.isInteger(o.count);
  };
  handle('project:stepHistory', (entryId: unknown, direction: unknown, expected: unknown, key: unknown) =>
    typeof entryId === 'string' && (direction === 'undo' || direction === 'redo') && shown(expected) && typeof key === 'string'
      ? learnHistory('history', () => controller.stepHistory(entryId, direction, expected, key))
      : {
          ok: false,
          revision: controller.session?.revision ?? 0,
          error: { code: 'INVALID_ARGUMENT', message: 'Nothing to step to.', recoverable: false }
        }
  );
  // The file is always one the author chose in the app's own chooser.
  handle('project:exportComponent', (id: unknown) =>
    typeof id === 'string' ? controller.exportComponent(id) : { ok: false, message: 'That component is no longer in this project.' }
  );
  handle('project:importComponent', () => controller.importComponent());
  // The personal component library (#372): files the main process names, in its own folder.
  handle('project:savedComponents', (opening: unknown) => (typeof opening === 'string' ? controller.savedComponents(opening) : []));
  // The personal style library (#5312): Site styles saved for every project, in a folder of its own beside it.
  handle('project:savedStyles', () => controller.savedStyles());
  handle('project:saveStyleToLibrary', (name: unknown, opening: unknown) =>
    typeof name === 'string' && typeof opening === 'string'
      ? controller.saveStyleToLibrary(name, opening)
      : { ok: false, message: 'That project is no longer open.' }
  );
  // The author's own color schemes (#5601), in the same library: the colors of the project open as `opening`.
  handle('project:saveColorSchemeToLibrary', (name: unknown, opening: unknown, revision: unknown) =>
    typeof name === 'string' && typeof opening === 'string' && typeof revision === 'number'
      ? controller.saveColorSchemeToLibrary(name, opening, revision)
      : { ok: false, message: 'That project is no longer open.' }
  );
  handle('project:updateSavedColorScheme', (id: unknown, opening: unknown, revision: unknown) =>
    typeof id === 'string' && typeof opening === 'string' && typeof revision === 'number'
      ? controller.updateSavedColorScheme(id, opening, revision)
      : { ok: false, message: 'That color scheme is no longer in your library.' }
  );
  handle('project:renameSavedStyle', (id: unknown, name: unknown) =>
    typeof id === 'string' && typeof name === 'string'
      ? controller.renameSavedStyle(id, name)
      : { ok: false, message: 'Those styles are no longer in your library.' }
  );
  handle('project:removeSavedStyle', (id: unknown) => controller.removeSavedStyle(String(id ?? '')));
  handle('project:saveComponentToLibrary', (id: unknown, opening: unknown, replaces?: unknown) =>
    typeof id === 'string' && typeof opening === 'string' && (replaces === undefined || typeof replaces === 'string')
      ? controller.saveComponentToLibrary(id, opening, undefined, replaces)
      : { ok: false, message: 'That component is no longer in this project.' }
  );
  handle('project:removeSavedComponent', (id: unknown, digest: unknown) =>
    controller.removeSavedComponent(String(id ?? ''), String(digest ?? ''))
  );
  handle('project:restoreSavedComponent', (id: unknown, digest: unknown) =>
    controller.restoreSavedComponent(String(id ?? ''), String(digest ?? ''))
  );
  handle('project:savedComponentThumb', (id: unknown, thumb: unknown) =>
    typeof id === 'string' && typeof thumb === 'string' ? controller.savedComponentThumb(id, thumb) : null
  );
  handle('project:renameSavedComponent', (id: unknown, digest: unknown, name: unknown) =>
    typeof id === 'string' && typeof digest === 'string' && typeof name === 'string'
      ? controller.renameSavedComponent(id, digest, name)
      : { ok: false, changed: true, message: 'That component is no longer in your library.' }
  );
  handle('project:exportSavedComponent', (id: unknown, digest: unknown) =>
    typeof id === 'string' && typeof digest === 'string'
      ? controller.exportSavedComponent(id, digest)
      : { ok: false, changed: true, message: 'That component is no longer in your library.' }
  );
  handle('project:insertSavedComponent', (id: unknown, digest: unknown, place: unknown, opening: unknown, revision: unknown) => {
    const at = readInsertPlace(place);
    if (typeof id !== 'string' || typeof digest !== 'string' || !at || typeof opening !== 'string' || !Number.isInteger(revision))
      return { ok: false, message: 'That place can’t take a component.' };
    return controller.insertSavedComponent(id, digest, at, opening, revision as number);
  });
}
