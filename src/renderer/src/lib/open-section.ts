/**
 * Asking a collapsible Section (components/ui) to open. Apart from the components so a module that only needs to ask (the
 * way into a Site settings section) loads none of them.
 */

/** The window event a Section listens to. */
export const OPEN_SECTION_EVENT = 'inspector-open-section';

/**
 * Open (and scroll to) a collapsible Section by its id. `scroll: false` only opens it; `focus`, a selector
 * inside it, names the control to scroll to and focus instead of the section's heading.
 */
export function openSection(id: string, opts: { scroll?: boolean; focus?: string } = {}) {
  window.dispatchEvent(new CustomEvent(OPEN_SECTION_EVENT, { detail: { id, scroll: opts.scroll ?? true, focus: opts.focus } }));
}
