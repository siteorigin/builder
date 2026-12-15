/**
 * Asking a collapsible Section (components/ui) to open. Apart from the components so a module that only needs to ask (the
 * way into a Site settings section) loads none of them.
 */

/** The window event a Section listens to. */
export const OPEN_SECTION_EVENT = 'inspector-open-section';

/** The new item a section is opened to start, and which request for it this is. */
export type SectionAdd = { value: string; request: number };

/**
 * Open (and scroll to) a collapsible Section by its id. `scroll: false` only opens it; `focus`, a selector
 * inside it, names the control to scroll to and focus instead of the section's heading. `add` starts a new item in it
 * (a redirect, from that old address), once for each `request` however often the section is asked to open for it.
 * `pick`, where `focus` names a colour's swatch, opens its picker once focus is there, at that selector inside the
 * picker ('' for where it starts).
 */
export function openSection(id: string, opts: { scroll?: boolean; focus?: string; add?: SectionAdd; pick?: string } = {}) {
  window.dispatchEvent(
    new CustomEvent(OPEN_SECTION_EVENT, {
      detail: { id, scroll: opts.scroll ?? true, focus: opts.focus, add: opts.add, pick: opts.pick }
    })
  );
}
