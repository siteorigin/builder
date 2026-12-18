import type { HistoryInfo, ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { VIEW_AS_LABELS, type ViewAsRole } from '@shared/view-as';
import { COPY_ONLY_REASON, HOST_AI_BUSY_REASON } from '@shared/remote-snapshot';
import { copyEditableProps } from '@engine/copy-editor';
import { packsGeneration } from '@catalogue/index';

/**
 * The project as the editor shows it while the author views it as another role (#5206, lib/view-as.ts): what that
 * role's own editor would be given. Content mode's is the project with its design protected (ProjectManifest.editingMode
 * as `content`, in the editor's copy only); a copy editor's is read-only but for the words and pictures a live session's
 * grant would name (CopyOnlyGrant, worked out here as the host works it out, engine/copy-editor.ts), with the host's
 * publishing, versions and exports out of sight, as a guest's is (shared/remote-snapshot.ts). The author's own
 * snapshot is never changed, and is what the preview is made from again each time the project changes. Pure, and kept
 * apart from the store, so the store can make it as each change lands.
 */

/** The preview the author has chosen, for one opening of the project. */
export interface ViewAs {
  opening: string;
  role: ViewAsRole;
  /**
   * Names this preview. Its edits' History steps carry it (HistoryInfo entries' `preview`, recorded by the main process
   * as each is saved): the only steps it undoes or redoes, none of which ever joins a step made outside it. Any other,
   * made before it began or since in another way (a change on disk, an import), waits for the author's own editor.
   */
  id: string;
}

/** Whether History step `entry` was made in the preview `view` (HistoryInfo entries' `preview`). */
export const previewOwns = (view: ViewAs, entry: { preview?: string } | undefined): boolean => !!entry && entry.preview === view.id;

const authors = new WeakMap<ProjectSnapshot, ProjectSnapshot>();
/** The author's own snapshot the one shown was made from: itself when it is the author's. */
export function authorSnapshot(snap: ProjectSnapshot): ProjectSnapshot;
export function authorSnapshot(snap: ProjectSnapshot | null | undefined): ProjectSnapshot | null;
export function authorSnapshot(snap: ProjectSnapshot | null | undefined): ProjectSnapshot | null {
  return snap ? (authors.get(snap) ?? snap) : null;
}

const contentStates = new WeakMap<ProjectState, ProjectState>();
/** The project as Content mode's editor holds it: the same documents, with the design protected. One for each state. */
export function contentState(state: ProjectState): ProjectState {
  if (state.manifest.editingMode === 'content') return state;
  let shown = contentStates.get(state);
  if (!shown) {
    shown = { ...state, manifest: { ...state.manifest, editingMode: 'content' } };
    contentStates.set(state, shown);
  }
  return shown;
}

const guestStates = new WeakMap<ProjectState, ProjectState>();
/**
 * The project as a copy editor's editor holds it: without the host's own Content mode, which a live session never sends
 * its guests (shared/live/snapshot.ts), so the editor shows a copy editor's rules alone. One for each state.
 */
export function guestState(state: ProjectState): ProjectState {
  if (state.manifest.editingMode === undefined) return state;
  let shown = guestStates.get(state);
  if (!shown) {
    const { editingMode: _mode, ...manifest } = state.manifest;
    shown = { ...state, manifest };
    guestStates.set(state, shown);
  }
  return shown;
}

const grants = new WeakMap<ProjectState, { generation: number; props: Record<string, string[]> }>();
/**
 * What a copy editor may change of each design (CopyOnlyGrant.props), as the host sends it its guests: worked out from
 * the author's own project, code and all, once for each state and theme catalogue.
 */
export function copyGrantProps(state: ProjectState): Record<string, string[]> {
  const generation = packsGeneration();
  const known = grants.get(state);
  if (known && known.generation === generation) return known.props;
  const props = copyEditableProps(state);
  grants.set(state, { generation, props });
  return props;
}

/** Why a History step the preview did not make is not the previewed role's to take: said on Undo or Redo. */
export const notInPreview = (role: ViewAsRole, action: 'undo' | 'redo') =>
  `That change wasn’t made while viewing as ${VIEW_AS_LABELS[role]}. Go back to Author view to ${action} it.`;

/**
 * Undo and Redo as the previewed role has them: only the steps the preview made (ViewAs.id), as Content mode moves
 * only through steps made in it and a copy editor undoes only its own edits. A copy editor is shown none of History's
 * steps, as a guest is not (remoteHistory).
 */
function viewHistory(history: HistoryInfo, view: ViewAs): HistoryInfo {
  const cursor = history.entries.filter((e) => e.applied).length;
  const undo = history.canUndo ? history.entries[cursor - 1] : undefined;
  const redo = history.canRedo ? history.entries[cursor] : undefined;
  const undoOwn = previewOwns(view, undo);
  const redoOwn = previewOwns(view, redo);
  return {
    ...history,
    canUndo: undoOwn,
    canRedo: redoOwn,
    ...(undo && !undoOwn ? { undoBlocked: notInPreview(view.role, 'undo') } : {}),
    ...(redo && !redoOwn ? { redoBlocked: notInPreview(view.role, 'redo') } : {}),
    // A copy editor's are named only for its own edits, as a guest's are (remoteHistory).
    ...(view.role === 'copy-editor'
      ? { undoLabel: undoOwn ? history.undoLabel : undefined, redoLabel: redoOwn ? history.redoLabel : undefined }
      : {}),
    entries: view.role === 'copy-editor' ? [] : history.entries
  };
}

/** The project as a copy editor's editor shows it: read-only but for its grant, paused while the AI makes changes. */
function copyEditorSnapshot(raw: ProjectSnapshot, view: ViewAs): ProjectSnapshot {
  return {
    ...raw,
    state: guestState(raw.state),
    history: viewHistory(raw.history, view),
    // A project open read-only is so for every role.
    readOnly: raw.readOnly ?? {
      reason: raw.aiBusy ? HOST_AI_BUSY_REASON : COPY_ONLY_REASON,
      canUnlock: false,
      copyOnly: { props: copyGrantProps(raw.state), paused: !!raw.aiBusy }
    },
    // The host's alone, as a guest's snapshot leaves them out (remoteSnapshot): its files' conflicts and recovery, where
    // its pictures are used, and what it published and exported, and the versions it saved.
    recoveryNotes: [],
    repairFolders: undefined,
    conflicts: [],
    assetUsage: {},
    missingAssets: [],
    aiRunId: null,
    recentExports: [],
    unexported: undefined,
    exportedForms: undefined,
    publishStatus: undefined,
    performance: undefined,
    versions: undefined,
    matchingVersions: undefined,
    unversioned: undefined,
    themeUpdates: undefined
  };
}

const shown = new WeakMap<ProjectSnapshot, { view: ViewAs; snap: ProjectSnapshot }>();
/**
 * The snapshot the editor shows for the author's `raw`: the previewed role's while `view` is for this opening, else the
 * author's own. The same one for the same snapshot and preview, so what reads it sees no change until one comes.
 */
export function viewedSnapshot(raw: ProjectSnapshot, view: ViewAs | null): ProjectSnapshot {
  const author = authorSnapshot(raw);
  if (!view || view.opening !== author.workspaceKey) return author;
  const known = shown.get(author);
  if (known?.view === view) return known.snap;
  const snap: ProjectSnapshot =
    view.role === 'content'
      ? { ...author, state: contentState(author.state), history: viewHistory(author.history, view) }
      : copyEditorSnapshot(author, view);
  authors.set(snap, author);
  shown.set(author, { view, snap });
  return snap;
}
