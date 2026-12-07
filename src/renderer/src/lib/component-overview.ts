/**
 * Component Studio's overview of the component it shows (#3462), with nothing inside it selected: where it is used
 * (each place, a way to go there), and where it came from. The Components tab lists the same places under the card
 * selected (#3472), for a live session's guest too, which goes only to those on the host's pages. Only reads the
 * project: going to a placement changes the editor's view, never the project.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { hasArchivePages } from '@shared/collections';
import { getState, toast } from '../store';
import { openEditorDestination, type DestinationSidebar } from './open-destination';
import { treeFor } from '@shared/model';
import { placementRows, type PlacementRow } from './removal-review';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { guestReachesOwner } from './remote-session';
import { dependentsOf } from '@engine/definitions';

/** One place the component is used, as the overview lists it: where it is, and why it can't be gone to when it can't. */
export interface OverviewPlace {
  owner: PlacementRow['owner'];
  /** The placement a link goes to: the place's first, in the order they appear there. */
  nodeId: string;
  /** The link's words: the place, with how many placements it holds when more than one ("Home, 3 placements"). */
  label: string;
  /** The place alone ("Home"), for words of its own such as which placement was shown last. */
  place: string;
  /** How many placements of the component the place holds. */
  count: number;
  /** Every placement the place holds, in the order they appear there: the first is `nodeId`. */
  nodeIds: string[];
  /**
   * Why the editor has nowhere to show it now: an archive layout whose archive pages are off, or for a live session's
   * guest, a place that is the host's to open (placeRefusal).
   */
  unavailable?: string;
}

/**
 * Why a guest of a live session can't go to a placement in the host's project, or undefined when it can: one on a
 * page, or in the shared header or footer while a page shows that placement (guestReachesOwner). A collection's layout
 * and another component's design are the host's to open, and the editor never opens them for a guest.
 */
export function placeRefusal(state: ProjectState, place: Pick<PlacementRow, 'owner' | 'nodeId'>): string | undefined {
  const { owner } = place;
  if (owner.kind === 'page' || owner.kind === 'shell')
    return guestReachesOwner(state, owner, place.nodeId)
      ? undefined
      : owner.kind === 'shell'
        ? 'No page shows this placement, so it can’t be viewed in a live session.'
        : 'That page is no longer on the site.';
  if (owner.kind === 'component') return 'Component designs are the host’s to open in a live session.';
  return 'Collection layouts are the host’s to open in a live session.';
}

/**
 * Each place `def` is used, one row per place, in site order (the shared header and footer, pages in the site's order,
 * collection layouts, then other components' designs), each named where it is and going to its first placement there.
 * For a live session's `guest`, each place the guest can't go to says why (placeRefusal).
 */
export function overviewPlaces(state: ProjectState, def: Pick<ComponentDefinition, 'id'>, guest = false): OverviewPlace[] {
  const out: OverviewPlace[] = [];
  // placementRows lists the placements of one place together, in the order they appear there.
  for (const r of placementRows(state, def.id)) {
    const last = out.at(-1);
    // The shared header and footer keep a row per placement: each may be in another language's version of it, shown
    // on other pages, so the first one is not a way to the rest.
    if (last && r.owner.kind !== 'shell' && last.owner.kind === r.owner.kind && last.owner.id === r.owner.id) {
      last.count++;
      last.nodeIds.push(r.nodeId);
      last.label = `${r.place}, ${last.count} placements`;
      continue;
    }
    const unavailable = guest ? placeRefusal(state, r) : archiveRefusal(state, r.owner);
    out.push({
      owner: r.owner,
      nodeId: r.nodeId,
      label: r.owner.kind === 'shell' && r.where ? `${r.place}, ${r.where}` : r.place,
      place: r.place,
      count: 1,
      nodeIds: [r.nodeId],
      ...(unavailable ? { unavailable } : {})
    });
  }
  return out;
}

/** Why an archive layout can't be shown: its collection's archive pages are off, so no page shows it. */
function archiveRefusal(state: ProjectState, owner: PlacementRow['owner']): string | undefined {
  if (owner.kind !== 'archive') return undefined;
  const settings = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id].settings : undefined;
  return settings && hasArchivePages(settings) ? undefined : 'Archive pages are off, so no page shows this layout.';
}

/**
 * The project's code components whose source places `def`: they have no node for it, so they are listed apart. Code
 * converted from `def`'s own generated file needs it for its shared styles, not as a placement, and is left out.
 */
export function codeParents(state: ProjectState, def: Pick<ComponentDefinition, 'id'>): ComponentDefinition[] {
  return dependentsOf(state, def.id)
    .filter((d) => d.owner === 'project' && d.generatedFrom !== def.id)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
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
    out.push(
      !from
        ? 'Copy of a component no longer in this project'
        : from.owner === 'theme'
          ? `Copy of the theme’s ${from.name}`
          : `Copy of ${from.name}`
    );
  } else if (prov?.importedFrom) out.push('Imported from another project, a component file or your personal library');
  if (prov?.createdBy === 'ai') out.push('Made with AI');
  return out;
}

/**
 * What the Inspector says of a component brought into this project from another (#3475): pasted, inserted from the
 * personal library or imported from a file, it is the project's own copy, which goes its own way. Null otherwise.
 */
export function importedNote(def: Pick<ComponentDefinition, 'provenance'>): string | null {
  return def.provenance?.importedFrom
    ? 'Imported into this project. It is independent of the site it came from: changes here don’t reach it, and changes there don’t reach here.'
    : null;
}

/**
 * Go to a placement listed in the overview or the Components tab, as the project is now: an Undo or the AI may have
 * removed it since the list was shown, or the host's project moved it out of a guest's reach (a page's footer turned
 * off), which is said, and nothing moves. `sidebar` is the view left open beside it. False when it was not gone to.
 */
export function showOverviewPlace(
  definitionId: string,
  place: Pick<PlacementRow, 'owner' | 'nodeId'>,
  sidebar?: DestinationSidebar
): boolean {
  const snap = getState().snapshot;
  const st = snap?.state;
  const tree = st ? treeFor(st, place.owner) : undefined;
  const node = tree && Object.hasOwn(tree.nodes, place.nodeId) ? tree.nodes[place.nodeId] : undefined;
  if (!st || node?.kind !== 'instance' || node.definitionId !== definitionId)
    return (void toast('That placement has been removed since the list was shown.', 'info'), false);
  // Asked again here, of the project the guest has now, whatever the list said when it was drawn.
  const refused = isRemoteOpening(snap?.workspaceKey) ? placeRefusal(st, place) : archiveRefusal(st, place.owner);
  if (refused) return (void toast(refused, 'info'), false);
  openEditorDestination({ kind: 'element', owner: { kind: place.owner.kind, id: place.owner.id }, nodeId: place.nodeId }, sidebar);
  return true;
}
