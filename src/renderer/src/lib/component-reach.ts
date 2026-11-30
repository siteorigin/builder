/**
 * What the Inspector says of a placed component that is not a page's alone (#2147): where else its shared design
 * shows, so a placement on one page never reads as page-only, and what to do with one that has no settings to fill in.
 */
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { instancesOf, placesOf } from '@engine/tree';
import type { SlotOverview } from './slot-overview';

/** Names in a list: "Home", "Home and About", "Home, About and Contact", "Home, About, Contact and 2 more". */
function listed(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/**
 * Where a project component placed on a page is used, in a sentence, when Edit everywhere would change more than that
 * one placement: "Used on 3 pages: Home, About and Contact." Null for a single placement, a theme or code design (whose
 * placements hold their own content), and a placement anywhere but a page, whose own scope line already says who it
 * reaches. Places are told apart by tree, so two placements on one page count as two uses of one page.
 */
export function sharedReach(state: ProjectState, def: ComponentDefinition, owner: OwnerRef): string | null {
  if (owner.kind !== 'page' || def.kind !== 'managed' || def.owner !== 'project') return null;
  const uses = instancesOf(state, def.id).length;
  if (uses < 2) return null;
  const places = placesOf(state, def.id);
  const names = places.map((p) => (p.owner.kind === 'shell' ? `the shared ${p.label.toLowerCase()}` : p.owner.kind === 'component' ? `inside ${p.label}` : p.label));
  const onPages = places.every((p) => p.owner.kind === 'page');
  if (onPages && places.length === uses) return `Used on ${uses} pages: ${listed(names)}.`;
  return `Used ${uses} times, on ${listed(names)}.`;
}

/**
 * What an empty Content section says of a placement with no settings of its own. Insert or Slots fill a slot with
 * room; a design with none is changed everywhere or made unique, never by adding elements "inside" it, which Insert
 * would put beside it instead.
 */
export function emptyContentNote({ noun, slots, managed, canMakeUnique }: { noun: string; slots: SlotOverview[]; managed: boolean; canMakeUnique: boolean }): string {
  if (slots.some((s) => !s.closed && !s.damaged)) return `This ${noun} has no settings of its own. Add elements inside it with Add in Slots.`;
  if (slots.length) return `This ${noun} has no settings of its own, and its slots take nothing more. What they hold is listed in Slots.`;
  const ways = [managed && 'Edit everywhere to change it on every page that uses it', canMakeUnique && 'Make unique to change a copy for this placement alone'].filter(Boolean);
  if (!ways.length) return `This ${noun} has no settings of its own.`;
  return `This ${noun} has no settings of its own: its content is part of its design. Choose ${ways.join(', or ')}.`;
}
