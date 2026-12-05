/**
 * The copied component an author attaches to a chat message (#3476): the exact component "this" or "the copied
 * component" means, taken from the app's clipboard (#3467) only when the author attaches it. The AI is told it by its ID
 * and places it with place_attached_component, which puts it where Insert and Paste would and never takes a component
 * by name instead.
 */
import type { ChatCopiedComponent } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { definitionRole } from '@engine/insert-role';
import { insertOps, placeFor, slotRefusal, type InsertAt } from '../renderer/src/lib/insert-at';
import { newId } from '@shared/ids';

/** The guidance a run hears when its request has a copied component attached. */
export const COPIED_COMPONENT_GUIDANCE =
  '\n\nThe user attached the component they copied: <editor_context> attachedComponent names it by its definitionId. When the message says "this", "it", "the copied component" or names a component that could be the attached one, it means that exact component, even when another component shares or resembles its name. To add it to a page, call place_attached_component, which places a fresh copy of it with its starting content the way Insert and Paste do; never search for it or insert another component in its place. When attachedComponent says removed, it is no longer in the site: say so instead of placing anything.';

const MAX_ID = 200;
const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined => (record && Object.hasOwn(record, id) ? record[id] : undefined);

/** A request's attached component as sent: undefined when there is none, null when it cannot be read. */
export function readCopiedComponent(value: unknown): ChatCopiedComponent | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.definitionId !== 'string' || !r.definitionId || r.definitionId.length > MAX_ID) return null;
  if (typeof r.label !== 'string' || r.label.length > 200) return null;
  return { definitionId: r.definitionId, label: r.label };
}

/** The attached component as <editor_context> gives it: as the project has it now, or `removed` with its name then. */
export function attachedComponentNow(state: ProjectState, attached: ChatCopiedComponent): Record<string, unknown> {
  const def = own(state.components, attached.definitionId);
  if (!def || def.category === 'shell') return { definitionId: attached.definitionId, name: attached.label, removed: true };
  return { definitionId: def.id, name: def.name, placesAs: definitionRole(state, def.id), ...(def.owner === 'theme' ? { theme: true } : {}) };
}

/** Where place_attached_component is asked to put the component: on a page, beside or into `nodeId`, or at `index`. */
export type AttachedPlace = { pageId: string; nodeId?: string; index?: number };

/**
 * The operations that place a fresh copy of the attached component as Insert and Paste would (renderer/lib/insert-at):
 * with `nodeId`, where Insert puts it with that node selected (a section after the top-level section holding it; an
 * element into a container or slot it names, else just after it); with `index`, at that position among the page's
 * sections; with neither, where Insert puts it with nothing selected. An element put among the sections goes into a
 * new Section of its own. `nodeId` names the placement made.
 */
export function attachedPlacement(state: ProjectState, attached: ChatCopiedComponent, place: AttachedPlace): { ok: true; ops: EditOperation[]; nodeId: string; name: string } | { ok: false; message: string } {
  const def = own(state.components, attached.definitionId);
  if (!def || def.category === 'shell') return { ok: false, message: `${attached.label || 'The attached component'} is no longer in this project, so it can't be placed.` };
  const page = own(state.pages, place.pageId);
  if (!page) return { ok: false, message: `No page "${place.pageId}".` };
  const owner = { kind: 'page' as const, id: page.id };
  if (place.nodeId !== undefined && !own(page.nodes, place.nodeId)) return { ok: false, message: `No node "${place.nodeId}" on page ${page.id}. Read the page for its node IDs.` };
  const role = definitionRole(state, def.id);
  const sel = place.nodeId !== undefined ? { owner, instancePath: [], nodeId: place.nodeId } : null;
  const at: InsertAt | null = place.index !== undefined ? { owner, parentId: null, index: Math.min(place.index, page.rootIds.length) } : placeFor(state, owner, role, sel, def.id);
  if (!at) return { ok: false, message: `There is no place there for ${def.name}.` };
  const spec = { definitionId: def.id };
  const refusal = slotRefusal(state, at, spec);
  if (refusal) return { ok: false, message: `${def.name} can't go there. ${refusal}` };
  const nodeId = newId('n');
  return { ok: true, ops: insertOps(at, spec, role, nodeId), nodeId, name: def.name };
}
