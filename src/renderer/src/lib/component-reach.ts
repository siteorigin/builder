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

/** What the Inspector's scope line says of a design placed on more than one place: its name, and its reach. */
export interface SharedReach {
  /** "Shared component." for the project's own, "Theme design." for one from the theme. */
  title: string;
  /** "Used on 3 pages: Home, About and Contact. Edit everywhere changes every one." */
  text: string;
}

/**
 * Where a component placed on a page is used, when Edit everywhere would change more than that one placement:
 * "Used on 3 pages: Home, About and Contact." Null for a single placement, a code component (which has no Edit
 * everywhere), and a placement anywhere but a page, whose own scope line already says who it reaches. A theme design's
 * uses inside the theme's own designs stay on the original when Edit everywhere copies it, so they are not counted, as
 * the Edit component dialog counts them. Two placements on one page are two placements, on one page.
 */
export function sharedReach(state: ProjectState, def: ComponentDefinition, owner: OwnerRef): SharedReach | null {
  if (owner.kind !== 'page' || def.kind !== 'managed') return null;
  const theme = def.owner !== 'project';
  const places = placesOf(state, def.id).filter((p) => !(theme && p.owner.kind === 'component' && state.components[p.owner.id]?.owner !== 'project'));
  const uses = places.reduce((n, p) => n + p.nodeIds.length, 0);
  if (uses < 2) return null;
  const names = places.map((p) => (p.owner.kind === 'shell' ? `the shared ${p.label.toLowerCase()}` : p.owner.kind === 'component' ? `inside ${p.label}` : p.label));
  const onPages = places.every((p) => p.owner.kind === 'page');
  const used = onPages && places.length === uses ? `Used on ${uses} pages: ${listed(names)}.` : `${uses} placements, on ${listed(names)}.`;
  return theme
    ? { title: 'Theme design.', text: `${used} Edit everywhere makes your own copy and changes every one.` }
    : { title: 'Shared component.', text: `${used} Edit everywhere changes every one.` };
}

/**
 * What an empty Content section says of a placement with no settings of its own. A slot with room is filled from
 * Slots, and a full one lists what it holds there. A design with neither is changed everywhere or made unique, from the
 * placement's menu, never by adding elements "inside" it, which Insert would put beside it instead. `locked`: the design
 * can't be changed from here (read-only, Content mode, a live session's guest), so it only says where the content is.
 */
type EmptyContentArgs = { noun: string; slots: SlotOverview[]; managed: boolean; canMakeUnique: boolean; locked: boolean };

/** Which actions an empty Content section's note points at (and the Inspector shows as buttons beside it); none when Slots is the place to go. */
export function emptyContentWays({ slots, managed, canMakeUnique, locked }: EmptyContentArgs): { everywhere: boolean; unique: boolean } {
  const none = { everywhere: false, unique: false };
  if (locked) return none;
  if (slots.some((s) => !s.closed && !s.damaged)) return none;
  if (slots.some((s) => !s.damaged && s.children.length && s.max !== undefined && s.count >= s.max)) return none;
  return { everywhere: managed, unique: canMakeUnique };
}

export function emptyContentNote(args: EmptyContentArgs): string {
  const { noun, slots, managed, locked } = args;
  const none = `This ${noun} has no settings of its own`;
  if (slots.some((s) => !s.closed && !s.damaged)) return locked ? `${none}. What it holds is listed in Slots.` : `${none}. Add elements inside it with Add in Slots.`;
  if (slots.some((s) => !s.damaged && s.children.length && s.max !== undefined && s.count >= s.max)) return `${none}, and its slots are full. What they hold is listed in Slots.`;
  const w = emptyContentWays(args);
  const ways = [w.everywhere && 'Edit everywhere… to change it on every page that uses it', w.unique && 'Make unique… to change a copy for this placement alone'].filter(Boolean);
  if (!ways.length) return managed ? `${none}: its content is part of its design.` : `${none}.`;
  return `${none}: its content is part of its design. Choose ${ways.join(', or ')}.`;
}
