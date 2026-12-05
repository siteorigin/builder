/**
 * Component Studio's overview of the component it shows (#3462), with nothing inside it selected: where it is used
 * (each placement, a way to go there), and where it came from. Only reads the project: going to a placement changes
 * the editor's view, never the project.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { hasArchivePages } from '@shared/collections';
import { getState, toast } from '../store';
import { openEditorDestination } from './open-destination';
import { treeFor } from './model';
import { placementRows, type PlacementRow } from './removal-review';

/** One placement as the overview lists it: where it is, and why it can't be gone to when it can't. */
export interface OverviewPlace extends PlacementRow {
  /** The link's words: the place, told apart from others there ("Home · in Team · 2 of 3"). */
  label: string;
  /** Why the editor has nowhere to show it now (an archive layout whose archive pages are off). */
  unavailable?: string;
}

/**
 * Every placement of `def`, in site order (the shared header and footer, pages in the site's order, collection
 * layouts, then other components' designs), each named where it is.
 */
export function overviewPlaces(state: ProjectState, def: Pick<ComponentDefinition, 'id'>): OverviewPlace[] {
  return placementRows(state, def.id).map((r): OverviewPlace => {
    const label = r.where ? `${r.place} · ${r.where}` : r.place;
    const settings = r.owner.kind === 'archive' && Object.hasOwn(state.collections ?? {}, r.owner.id) ? state.collections[r.owner.id].settings : undefined;
    return { ...r, label, ...(r.owner.kind === 'archive' && !(settings && hasArchivePages(settings)) ? { unavailable: 'Archive pages are off, so no page shows this layout.' } : {}) };
  });
}

/**
 * Where a component came from, when the project records it, as lines the overview shows: what it is a copy of, or that
 * it was imported, and whether the AI made it. Empty when it was simply made here.
 */
export function componentLineage(state: ProjectState, def: ComponentDefinition): string[] {
  const out: string[] = [];
  const prov = def.provenance;
  const forked = prov?.forkedFrom;
  if (forked) {
    const from = Object.hasOwn(state.components, forked) ? state.components[forked] : undefined;
    out.push(!from ? 'Copy of a component no longer in this project' : from.owner === 'theme' ? `Copy of the theme’s ${from.name}` : `Copy of ${from.name}`);
  } else if (prov?.importedFrom) out.push('Imported from a component file or your personal library');
  if (prov?.createdBy === 'ai') out.push('Made with AI');
  return out;
}

/**
 * Go to a placement listed in the overview, as the project is now: an Undo or the AI may have removed it since the
 * list was shown, which is said, and nothing moves. False when it was not gone to.
 */
export function showOverviewPlace(definitionId: string, place: Pick<PlacementRow, 'owner' | 'nodeId'>): boolean {
  const st = getState().snapshot?.state;
  const tree = st ? treeFor(st, place.owner) : undefined;
  const node = tree && Object.hasOwn(tree.nodes, place.nodeId) ? tree.nodes[place.nodeId] : undefined;
  if (node?.kind !== 'instance' || node.definitionId !== definitionId) return void toast('That placement has been removed since the list was shown.', 'info'), false;
  openEditorDestination({ kind: 'element', owner: { kind: place.owner.kind, id: place.owner.id }, nodeId: place.nodeId });
  return true;
}
