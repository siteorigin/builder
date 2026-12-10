import type { MenuItem } from '../components/ui';

/** An element's menu on the canvas, in its parts: elementMenu puts together those the role shown offers. */
export interface ElementMenuParts {
  heading: MenuItem;
  /** Edit text, where the element's words can be typed on the page now. */
  editText: MenuItem[];
  /** Select the placed component a part is in. */
  selectParent: MenuItem[];
  /**
   * Edit ‹entry› for a card or row showing one entry of a collection, and Open ‹collection› for a section showing one
   * (#3018), offered only to whoever has Content (lib/collection-jumps contentJumpsOffered).
   */
  entry?: MenuItem[];
  inspect: MenuItem;
  /** Pin a note… (#4041), where a note left now would be pinned to this element (lib/notes notePinPage). */
  pin?: MenuItem[];
  ask: MenuItem;
  /** Try variations… (#5176), where it is offered on this element (actions variationsOfferedOn). */
  variations?: MenuItem[];
  /** Copy style and Paste style. */
  style: MenuItem[];
  /** Copy and Paste, moves, wraps, Duplicate, components and Delete, with their separators. */
  structure: MenuItem[];
  /** Lock or Unlock (#2404), which lockCommand offers only to whoever may change it. */
  lock: MenuItem[];
}

/**
 * An element's menu on the canvas (#2778): its name, Edit text, its parent and Inspect for everyone who can open it;
 * Edit with AI where that is offered (editWithAiOffered); and the style and structural commands only where the page's
 * structure can be changed (structureOffered). A live session's viewer or copy editor is never offered a command its
 * role can't use.
 */
export function elementMenu(offer: { ai: boolean; structure: boolean }, p: ElementMenuParts): MenuItem[] {
  return [
    p.heading,
    ...p.editText,
    ...(p.entry ?? []),
    ...p.selectParent,
    p.inspect,
    ...(p.pin ?? []),
    ...(offer.ai ? [p.ask, ...(p.variations ?? [])] : []),
    ...(offer.structure ? [...(p.style.length ? [{ separator: true }, ...p.style] : []), ...p.structure] : []),
    ...p.lock
  ];
}
