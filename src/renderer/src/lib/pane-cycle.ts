/**
 * F6 and Shift+F6 move focus between the editor's panes (#2267), as they do between a browser's or an office app's:
 * the toolbar, the rail and sidebar, the canvas (or the post writer, SEO view or Site settings over it), the right panel, the AI
 * column (#2895) and the right rail (#2965), then the notices that wait for an answer (#4150) while one shows. Each
 * press lands on the place in that pane focus last left, or on the pane's first stop, and a pane that is closed,
 * hidden or inert is passed over. The Edit canvas is the exception: it takes focus itself (#4151), where its keys are
 * (Tab to the selection's toolbar, the arrows that move the selection).
 */

export type Pane = 'toolbar' | 'sidebar' | 'main' | 'dock' | 'ai' | 'rightRail' | 'notices';
export const PANES: readonly Pane[] = ['toolbar', 'sidebar', 'main', 'dock', 'ai', 'rightRail', 'notices'];

const FOCUSABLE = 'button, [href], input, select, textarea, iframe, [tabindex], [contenteditable="true"]';

/**
 * The notices that wait for an answer (a page rename's label offer, a live session's join request or the host's theme
 * offered to a guest, an edit held back), drawn with the notifications outside the editor (components/ui.tsx, Toasts).
 * Status notices are not among them: they go by themselves, and Tab still reaches them.
 */
const DECISIONS = '.toasts .toast:is(.held, .rename-offer, .live-request, .host-theme)';

/** Whether focus can rest on this control and be come back to: Tab reaches it now. */
const tabStop = (el: Element | null | undefined): el is HTMLElement => canFocus(el) && el.matches(FOCUSABLE) && el.tabIndex >= 0;

/** The pane an element is in, or null outside them (the status bar, a dialog, the page itself). */
export function paneOf(el: Element | null): Pane | null {
  // The notices are drawn outside the editor, and are its stop only while it is showing.
  if (el?.closest(DECISIONS)) return el.ownerDocument.querySelector('.editor') ? 'notices' : null;
  if (!el?.closest('.editor')) return null;
  // A mode band sits under the toolbar and is part of it.
  if (el.closest('.toolbar, .mode-band')) return 'toolbar';
  if (el.closest('.rail-right')) return 'rightRail';
  if (el.closest('.rail, #editor-sidebar')) return 'sidebar';
  if (el.closest('.canvas-holder, .post-writer-holder, .seo-view-holder, .site-settings-holder')) return 'main';
  if (el.closest('#editor-dock')) return 'dock';
  if (el.closest('#editor-ai')) return 'ai';
  return null;
}

/** For a resize handle between the editor's panes, the index of the pane it follows (the sidebar's for the left one, the canvas's for the right one); null for anything else. */
function seamGap(el: Element | null): number | null {
  const seam = el?.closest('.editor .seam');
  if (!seam) return null;
  return PANES.indexOf(seam.classList.contains('left') ? 'sidebar' : 'main');
}

/** Whether focus can be put on this element now: shown, enabled, and not inside anything hidden or inert. */
export function canFocus(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  if (el.matches(':disabled')) return false;
  // Nothing drawn: display: none here or above.
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** The first element in `root` that Tab would reach, or null. */
function firstStop(root: Element | null | undefined): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>(FOCUSABLE)) if (el.tabIndex >= 0 && canFocus(el)) return el;
  return null;
}

/** Where focus last was in each pane, so coming back with F6 picks up there. */
const last = new WeakMap<Document, Partial<Record<Pane, HTMLElement>>>();

/** Remember where focus is now, for its pane. Called as focus moves (see the editor's focusin listener). */
export function notePaneFocus(el: Element | null): void {
  const pane = paneOf(el);
  // A notice is come back to only on a control that can still be pressed, never a card left with none (an edit
  // being saved).
  if (pane === 'notices' && !tabStop(el)) return;
  // The page itself is remembered as the canvas around it: its own controls are the site's.
  // Nor a view's holder, focused only for want of a control: once it has one, F6 lands there instead.
  if (
    !pane ||
    !(el instanceof HTMLElement) ||
    el instanceof HTMLIFrameElement ||
    el.matches('.post-writer-holder, .seo-view-holder, .site-settings-holder')
  )
    return;
  const doc = el.ownerDocument;
  last.set(doc, { ...last.get(doc), [pane]: el });
}

/** The element a pane takes focus on, or null when the pane is closed, hidden or inert. */
export function paneTarget(pane: Pane, doc: Document = document): HTMLElement | null {
  const editor = doc.querySelector('.editor');
  if (!editor || editor.closest('[inert]')) return null;
  const kept = last.get(doc)?.[pane];
  if (pane === 'main') {
    // The Edit canvas, whatever in it had focus last (a notice, the toolbar it had reached): one Tab from it reaches the
    // selection's toolbar again.
    const canvas = editor.querySelector<HTMLElement>('.canvas[data-keys="selection"]');
    if (canFocus(canvas)) return canvas;
  }
  // Not once its view has closed or been covered (the canvas goes inert under the post writer).
  if (kept && paneOf(kept) === pane && (pane === 'notices' ? tabStop(kept) : canFocus(kept))) return kept;
  if (pane === 'notices') {
    // The first decision's expected answer, else its first answer, as a decision that goes hands focus on
    // (handOffNoticeFocus); a card with nothing to press is passed over.
    for (const card of doc.querySelectorAll(DECISIONS)) {
      const buttons = [...card.querySelectorAll<HTMLElement>('button')].filter(tabStop);
      const answer = buttons.find((b) => b.matches('.btn-primary')) ?? buttons[0];
      if (answer) return answer;
    }
    return null;
  }
  if (pane === 'toolbar') {
    const bar = editor.querySelector('.toolbar');
    // The Page menu, where the page being edited is named, else the Project menu, else the first control (the App menu).
    for (const sel of ['button.toolbar-page', 'button.toolbar-project']) {
      const crumb = bar?.querySelector<HTMLElement>(sel);
      if (canFocus(crumb)) return crumb;
    }
    for (const el of bar?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []) if (el.tabIndex >= 0 && canFocus(el)) return el;
    return null;
  }
  if (pane === 'sidebar') {
    // The rail's one Tab stop (the button last used, or the open view's), then what the sidebar shows.
    const stop = editor.querySelector<HTMLElement>('.rail:not(.rail-right) [tabindex="0"]');
    return canFocus(stop) ? stop : firstStop(editor.querySelector('#editor-sidebar'));
  }
  if (pane === 'main') {
    // The post writer, the SEO view or Site settings covers the canvas while it shows: its first control, or the view
    // itself when it has none (the writer with no post open).
    for (const sel of ['.post-writer-holder', '.seo-view-holder', '.site-settings-holder']) {
      const view = editor.querySelector<HTMLElement>(sel);
      if (canFocus(view)) return firstStop(view) ?? view;
    }
    const canvas = editor.querySelector<HTMLElement>('.canvas');
    // A canvas that failed (#3887): its way back, so the keyboard still reaches it.
    return canFocus(canvas) ? canvas : firstStop(editor.querySelector('.canvas-holder > .panel-failure'));
  }
  if (pane === 'ai') {
    // The message box, where the conversation goes on; else the column's first stop (a provider to connect).
    const column = editor.querySelector('#editor-ai');
    const box = column?.querySelector<HTMLElement>('.composer textarea');
    // Else its heading: a column with nothing to press (a collaborator's AI turned off) is still visited.
    const title = column?.querySelector<HTMLElement>('.ai-column-title');
    return canFocus(box)
      ? box
      : (firstStop(column?.querySelector('.ai-column-body')) ?? firstStop(column) ?? (canFocus(title) ? title : null));
  }
  if (pane === 'rightRail') {
    // The right rail's one Tab stop: the button last used, or the shown view's.
    const stop = editor.querySelector<HTMLElement>('.rail-right [tabindex="0"]');
    return canFocus(stop) ? stop : null;
  }
  // The view the right panel shows: its first control, else its heading, else its line saying there is nothing to inspect.
  const view = editor.querySelector<HTMLElement>('#editor-dock > .dock-panel:not([hidden])');
  const fallback = [...(view?.querySelectorAll<HTMLElement>('h3[tabindex="-1"], .insp-workspace-note[tabindex="-1"]') ?? [])].find(
    canFocus
  );
  return firstStop(view) ?? fallback ?? null;
}

/**
 * Move focus to the next pane (`dir` 1) or the one before (-1), wrapping round. From outside every pane (the status
 * bar, nothing focused), forward starts at the first and back at the last. Returns false when no pane can take focus.
 */
export function cyclePane(dir: 1 | -1, doc: Document = document): boolean {
  const from = paneOf(doc.activeElement);
  const gap = from ? null : seamGap(doc.activeElement);
  // A resize handle sits between two panes: forward goes to the one after it, back to the one before.
  let start = dir === 1 ? -1 : PANES.length;
  if (from) start = PANES.indexOf(from);
  else if (gap !== null) start = dir === 1 ? gap : gap + 1;
  for (let step = 1; step <= PANES.length; step++) {
    const pane = PANES[(((start + dir * step) % PANES.length) + PANES.length) % PANES.length];
    // The pane focus is already in is only come back to when no other can take it.
    if (pane === from && step < PANES.length) continue;
    const target = paneTarget(pane, doc);
    if (!target) continue;
    target.focus();
    // Something that would not take focus is passed over like a closed pane.
    if (doc.activeElement === target) return true;
  }
  return false;
}
