/**
 * The personal component library (#372) and component files, from any menu that offers them: the Components panel,
 * the Inspector's component menu, and the canvas's and Layers' context menus all save, export and insert the same way.
 */
import type {
  ComponentExportResult,
  ComponentImportResult,
  ProjectSnapshot,
  SavedComponent,
  SavedInsertResult,
  SaveToLibraryResult
} from '@shared/api';
import type { ComponentDefinition, ElementRef, ProjectState } from '@shared/types';
import { api, getState, setState, shownAt, toast, undoAction } from '../store';
import { placedPanel } from './right-rail';
import { insertionPoint } from './actions';
import { markArrival } from './arrival';
import { claimForInsert } from './clip-keys';
import { treeFor } from '@shared/model';
import { specPlace, type InsertAt } from '@shared/insert-at';

/** The personal library changed: Insert lists it again. */
export const libraryChanged = () => setState({ libraryVersion: getState().libraryVersion + 1 });

/** Whether a component can be saved to the library or exported: one of the project's own, never the header or footer. */
export const carriesAcross = (def: ComponentDefinition | undefined): def is ComponentDefinition =>
  !!def && def.owner === 'project' && def.category !== 'shell';

/**
 * The project component a menu's element is a placement of, when it can be saved or exported from there: the placement
 * itself, not a part inside it, of a component of the project's own; code only in Developer mode.
 */
export function placedDefinition(state: ProjectState, ref: ElementRef | null, dev: boolean): ComponentDefinition | undefined {
  if (!ref || ref.instancePath.length) return undefined;
  const nodes = treeFor(state, ref.owner)?.nodes;
  const n = nodes && Object.hasOwn(nodes, ref.nodeId) ? nodes[ref.nodeId] : undefined;
  const def = n?.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return carriesAcross(def) && (dev || def.kind !== 'code') ? def : undefined;
}

/** Save a project component to the personal library, so Insert offers it in every project. */
export async function saveToLibrary(def: Pick<ComponentDefinition, 'id' | 'name'>): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return false;
  const r: SaveToLibraryResult = await api.project
    .saveComponentToLibrary(def.id, opening)
    .catch((e: Error) => ({ ok: false, message: `“${def.name}” couldn’t be saved to your library: ${e.message}` }));
  if (!r.ok) {
    if (r.message) toast(r.message, 'error');
    return false;
  }
  libraryChanged();
  const name = r.name ?? def.name;
  toast(
    [`${r.replaced ? 'Updated' : 'Saved'} ${name} in your library. Insert offers it in every project.`, ...(r.notes ?? [])].join(' '),
    'info'
  );
  return true;
}

/**
 * Update in library (#2205): save the project component a saved copy came from over that copy, only while the library
 * still has the copy the menu listed. A name given in the library stays.
 */
export async function updateInLibrary(entry: Pick<SavedComponent, 'id' | 'digest' | 'name'>, definitionId: string): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return false;
  const r: SaveToLibraryResult = await api.project
    .saveComponentToLibrary(definitionId, opening, entry.digest)
    .catch((e: Error) => ({ ok: false, message: `${entry.name} couldn’t be updated in your library: ${e.message}` }));
  libraryChanged();
  if (!r.ok) {
    if (r.message) toast(r.message, r.changed ? 'info' : 'error');
    return false;
  }
  toast([`Updated ${r.name ?? entry.name} in your library from this project.`, ...(r.notes ?? [])].join(' '), 'info');
  return true;
}

/** A saved component's package file, written where the author chooses (#2205): the copy the menu listed. */
export async function exportSavedFile(entry: Pick<SavedComponent, 'id' | 'digest' | 'name'>): Promise<void> {
  const r: ComponentExportResult = await api.project
    .exportSavedComponent(entry.id, entry.digest)
    .catch((e: Error) => ({ ok: false, message: `${entry.name} couldn’t be exported: ${e.message}` }));
  if (r.changed) libraryChanged();
  if (r.ok) toast(`Exported ${entry.name}.`, 'info');
  else if (r.message) toast(r.message, r.changed ? 'info' : 'error');
}

/**
 * Import a component from a package file into this project (the chooser and the reading happen in the app), said with
 * an Undo. One this project has already, the same as the file's, adds nothing to take back (#3468).
 */
export async function importComponentFile(): Promise<void> {
  const workspaceKey = getState().snapshot?.workspaceKey;
  const r: ComponentImportResult = await api.project
    .importComponent()
    .catch((e: Error) => ({ ok: false, message: `The component couldn’t be imported: ${e.message}` }));
  if (!r.ok) {
    if (r.message) toast(r.message, 'error');
    return;
  }
  const said = r.reused
    ? `${r.name ?? 'The component'} is already in this project.`
    : `${r.updated ? 'Updated' : 'Imported'} ${r.name ?? 'the component'}.`;
  toast(
    [said, ...(r.notes ?? [])].join(' '),
    'info',
    workspaceKey && r.revision !== undefined ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey }) : undefined
  );
}

/** A package file another project can import: the chooser and the writing happen in the app. */
export async function exportComponentFile(def: Pick<ComponentDefinition, 'id' | 'name'>): Promise<void> {
  const r: ComponentExportResult = await api.project
    .exportComponent(def.id)
    .catch((e: Error) => ({ ok: false, message: `${def.name} couldn’t be exported: ${e.message}` }));
  if (r.ok) toast([`Exported ${def.name}.`, ...(r.notes ?? [])].join(' '), 'info');
  else if (r.message) toast(r.message, 'error');
}

/**
 * Take the listed copy of a component out of the personal library. Projects that inserted it keep their own copies; a
 * copy saved again since the list was shown stays. The library is in no project's history, so the notice has its own
 * Undo (#6053). Says whether it went.
 */
export async function removeFromLibrary(entry: Pick<SavedComponent, 'id' | 'digest' | 'name'>): Promise<boolean> {
  const r = await api.project.removeSavedComponent(entry.id, entry.digest).catch((e: Error) => e);
  libraryChanged();
  if (r instanceof Error) toast(`${entry.name} couldn’t be removed from your library: ${r.message}`, 'error');
  if (r === 'removed')
    toast(`Removed ${entry.name} from your library. Projects it was inserted into keep their copies.`, 'info', {
      label: 'Undo',
      run: () => void restoreToLibrary(entry)
    });
  else if (r === 'changed')
    toast(`${entry.name} was saved again since Insert listed it, so it was kept. Remove it again to take out the newer copy.`, 'info');
  return r === 'removed';
}

/** Undo a removal from the personal library: the copy removed goes back as it was, unless the component was saved again since. */
async function restoreToLibrary(entry: Pick<SavedComponent, 'id' | 'digest' | 'name'>): Promise<void> {
  const r = await api.project.restoreSavedComponent(entry.id, entry.digest).catch((e: Error) => e);
  libraryChanged();
  if (r === 'restored') toast(`Put ${entry.name} back in your library.`, 'info');
  else if (r === 'changed') toast(`${entry.name} was saved to your library again since, so that copy was kept.`, 'info');
  else if (r === 'gone') toast(`${entry.name} couldn’t be put back in your library.`, 'error');
  // The copy is still kept, so the failure (a full disk, say) can be put right and tried again.
  else
    toast(`${entry.name} couldn’t be put back in your library: ${r.message}`, 'error', {
      label: 'Try again',
      run: () => void restoreToLibrary(entry)
    });
}

/**
 * Insert a saved component where Insert puts one of its role now, as one change: imported into the project and placed.
 * The place, the project and its revision are read together, so a project changed since is refused rather than
 * inserted into somewhere else. Selected, with the arrival cue, once the page shows it, unless the author has moved on
 * meanwhile. Resolves to the history entry it made, for an Undo beside it.
 */
export async function insertSaved(
  entry: SavedComponent,
  tile?: unknown,
  selected?: (ref: ElementRef, called: string) => void
): Promise<string | undefined> {
  const start = getState();
  const snap = start.snapshot;
  // Its design is read once it is imported: until then it is a block, which goes beside a selected paragraph or span
  // container rather than into it, as its Insert tile says (see specPlace).
  const at = snap ? specPlace(snap.state, insertionPoint(entry.role, start.selection, snap, undefined, start.slotTarget), {}) : null;
  return insertSavedAt(entry, at, tile, selected);
}

/**
 * Insert a saved component at `at` (where insertSaved puts it, or where it was dropped on the page, #6828) as
 * insertSaved does. `planned`: the project the place was worked out on (a drag's, from when it began), so a project
 * changed since is refused rather than inserted into another gap; the project as it is now otherwise. `selected`: told
 * the node selected and the name it went in under, once it is.
 */
export async function insertSavedAt(
  entry: SavedComponent,
  at: InsertAt | null,
  tile?: unknown,
  selected?: (ref: ElementRef, called: string) => void,
  planned?: ProjectSnapshot
): Promise<string | undefined> {
  const start = getState();
  const snap = planned ?? start.snapshot;
  if (!snap || !at) return;
  const place = {
    owner: at.owner,
    parentId: at.parentId,
    ...(at.slot !== undefined ? { slot: at.slot } : {}),
    ...(at.index !== undefined ? { index: at.index } : {})
  };
  const r: SavedInsertResult = await api.project
    .insertSavedComponent(entry.id, entry.digest, place, snap.workspaceKey, snap.revision)
    .catch((e: Error) => ({ ok: false, message: `${entry.name} couldn’t be inserted: ${e.message}` }));
  if (!r.ok || !r.nodeId || r.revision === undefined) {
    if (r.gone) libraryChanged();
    if (r.message) toast(r.message, 'error');
    return;
  }
  const shown = await shownAt(r.revision, snap.workspaceKey);
  const now = getState();
  if (now.snapshot?.workspaceKey !== snap.workspaceKey) return;
  // Selected only while the author is still where it went, has picked nothing else meanwhile (the code question can
  // take a while), and the placement is still there; otherwise it is said where it went, with its Undo.
  const owner = at.owner;
  const here =
    owner.kind === 'page'
      ? now.pageId === owner.id && !now.templateMode && !now.definitionMode
      : owner.kind === 'template'
        ? now.templateMode?.collectionId === owner.id
        : owner.kind === 'component'
          ? now.definitionMode?.definitionId === owner.id
          : true;
  const nodes = now.snapshot && treeFor(now.snapshot.state, owner)?.nodes;
  const there = !!nodes && Object.hasOwn(nodes, r.nodeId);
  if (!shown || !here || !there || now.selection !== start.selection || now.slotTarget !== start.slotTarget) {
    if (there)
      toast(
        [`Added ${r.name ?? entry.name}.`, ...(r.notes ?? [])].join(' '),
        'info',
        undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: snap.workspaceKey })
      );
    // Landed, though not shown where it went: what landed differently is still said.
    else if (r.notes?.length) toast(r.notes.join(' '), 'info');
    return;
  }
  // Selected where it went, so only what landed differently is said.
  if (r.notes?.length) toast(r.notes.join(' '), 'info');
  const ref: ElementRef = { owner, instancePath: [], nodeId: r.nodeId };
  if (now.mode === 'edit') markArrival(ref);
  setState({ selection: ref, ...placedPanel(now) });
  claimForInsert(tile, ref);
  selected?.(ref, r.name ?? entry.name);
  return r.entryId;
}
