/**
 * Renderer side of the native menu's editor items, View's panels and modes (issue #2889) and Edit's Find and Replace…
 * (#4141): derives the small state snapshot sent to the main process and dispatches menu choices through the same actions
 * the toolbar controls and shortcuts use.
 */
import type { EditorViewMenuSnapshot, ViewMenuAction } from '@shared/view-menu';
import { openDialogs, openMenus, watchMenus } from '../components/ui';
import { inlineEdit, watchInlineEdit } from '../panels/canvas/inline-edit-state';
import { editRunStatus, getState, openRunThread, setState, toast, toggleRightPanel, toggleSidebar, type State } from '../store';
import { focusWritingShown } from './focus-writing';
import { focusedSurface, forwardedKeyRuns } from './history';
import { setMode } from './actions';
import { runCanvasCommand } from './canvas-commands';
import { aiChatOffered, aiChatUnavailable } from './remote-session';
import { aiShown, shownDockView } from './right-rail';
import { canOpenInBrowser, openPreviewInBrowser } from './open-in-browser';
import { perfMark } from './perf';
import { runPhase } from './savestate';
import { activeWorkspace, canvasCovered, entryTableTakesSidebar } from './workspace';
import { pageCanvasCovered } from './asset-view';

/**
 * Whether something other than a dialog holds Cmd/Ctrl+Shift+F back from Find and replace: the project is being left,
 * a menu or the screenshot selector has the keyboard, or focus is in a frame whose Find key the editor does not take (text being typed on the
 * page, a theme component shown on its own).
 */
function findReplaceBlocked(s: Pick<State, 'leaving' | 'regionCapture' | 'mode'>): boolean {
  if (s.leaving || s.regionCapture || openMenus.count) return true;
  const el = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
  if (el?.tagName !== 'IFRAME') return false;
  const focus = focusedSurface(el);
  return !forwardedKeyRuns(
    { editor: true, mode: s.mode, inlineEdit: inlineEdit.active, frameText: false, overlay: false, focus },
    'f',
    true
  );
}

/**
 * Whether something other than a dialog holds Cmd/Ctrl+K back from the Command menu (#4195): the project is being left,
 * or a menu or the screenshot selector has the keyboard. The page keeps the key only for Link while text is being typed
 * there, so the menu item still opens it then, as the key does from anywhere else.
 */
function commandMenuBlocked(s: Pick<State, 'leaving' | 'regionCapture'>): boolean {
  return s.leaving || !!s.regionCapture || openMenus.count > 0;
}

/** Call `fn` when what the snapshot reads outside the store may have changed: menus, text on the page and focus. */
export function watchViewMenuHolders(fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Looked at a turn later, once focus has landed; one look however many things changed.
  const later = () => {
    timer ??= setTimeout(() => {
      timer = null;
      // A focused frame that is replaced takes focus with it, with no event to say so: watched for while one has it.
      removal.disconnect();
      if (document.activeElement?.tagName === 'IFRAME') removal.observe(document.body, { childList: true, subtree: true });
      fn();
    });
  };
  const removal = new MutationObserver(later);
  const off = [watchMenus(later), watchInlineEdit(later)];
  // Focus going into a frame blurs the window; coming back focuses it, or a control in it.
  window.addEventListener('blur', later);
  window.addEventListener('focus', later);
  document.addEventListener('focusin', later);
  document.addEventListener('focusout', later);
  return () => {
    for (const stop of off) stop();
    window.removeEventListener('blur', later);
    window.removeEventListener('focus', later);
    document.removeEventListener('focusin', later);
    document.removeEventListener('focusout', later);
    removal.disconnect();
    if (timer !== null) clearTimeout(timer);
  };
}

/** Derive the mounted editor's View menu state, or null when no project is open in the editor. */
export function editorViewMenuSnapshot(
  s: Pick<
    State,
    | 'screen'
    | 'snapshot'
    | 'remote'
    | 'leftTab'
    | 'entryTableShown'
    | 'contentIndex'
    | 'assetsExpanded'
    | 'workspace'
    | 'dockOpen'
    | 'rightTab'
    | 'aiOpen'
    | 'mode'
    | 'post'
    | 'postView'
    | 'focusWriting'
    | 'regionCapture'
    | 'leaving'
  >
): EditorViewMenuSnapshot | null {
  if (s.screen !== 'editor' || !s.snapshot?.workspaceKey) return null;
  const covered = pageCanvasCovered(s);
  // Focus writing mode hides every panel (#3028): none is checked, and choosing one shows it.
  const focusing = focusWritingShown(s);
  return {
    target: s.snapshot.workspaceKey,
    // Put away for a collection's Table view (#5308): not showing, and choosing it shows it.
    sidebar: s.leftTab !== null && !focusing && !entryTableTakesSidebar(s),
    // Checked as the right rail presses its buttons (#2965): what the window shows.
    rightPanel: shownDockView(s) !== null && !focusing,
    ai: aiShown(s) && !focusing,
    mode: covered ? 'other' : s.mode,
    ...(findReplaceBlocked(s) && { findBlocked: true }),
    ...(commandMenuBlocked(s) && { commandMenuBlocked: true })
  };
}

/** Open the Command menu, or close it when it shows, as Cmd/Ctrl+K and View > Command Menu do (#4195). */
export function toggleCommandMenu() {
  const shown = getState().modal?.kind === 'cmdk';
  if (!shown) perfMark('cmdk.requested');
  setState({ modal: shown ? null : { kind: 'cmdk' } });
}

let aiFocusSeq = 0;
let aiFocusTimer: ReturnType<typeof setTimeout> | null = null;

/** Cancel any deferred AI focus left over from opening the column (e.g. on editor unmount). */
export function cancelPendingAiFocus() {
  aiFocusSeq++;
  if (aiFocusTimer !== null) {
    clearTimeout(aiFocusTimer);
    aiFocusTimer = null;
  }
}

function focusAiIfStillCurrent(seq: number, opening: string, beforeFocus: Element | null, allowRailFocus: boolean, byKey: boolean) {
  if (seq !== aiFocusSeq || typeof document === 'undefined') return;
  const now = getState();
  if (now.leaving || now.screen !== 'editor' || now.snapshot?.workspaceKey !== opening || !now.aiOpen) return;
  if (openDialogs.length || openMenus.count) return;
  // If the user moved focus to another control while the thread was loading or the timer waited, leave it there.
  // When opening AI closed the sidebar in a compact window, Editor's own focus fallback moves focus to `.rail`; still focus AI then.
  const active = document.activeElement;
  // Nor does the AI column's own heading, which takes focus as the column puts the right panel away (#2895).
  if (
    active &&
    active !== beforeFocus &&
    active !== document.body &&
    !(allowRailFocus && active.closest?.('.rail:not(.rail-right)')) &&
    !active.closest?.('#editor-ai .ai-column-title')
  )
    return;
  const composer = document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea');
  if (composer) composer.focus();
  // The heading shows the focus ring only when a key opened the column (#6141): after a click it takes focus without one, as
  // the Inspector's heading does. Pass the choice both ways, so the browser never guesses for a focus made in a microtask or timer.
  else document.querySelector<HTMLElement>('#editor-ai .ai-column-title')?.focus({ focusVisible: byKey });
}

/**
 * Open the AI assistant from the rail or View > AI Assistant: preserves selection, chat mode and scope (as Command Menu's Open AI
 * chat does), jumps to the active question thread when a local edit run is waiting on an answer, and guards guests
 * without an AI view.
 */
export function openAiPanel(from: 'menu' | 'rail', byKey = true) {
  const s = getState();
  // AI features off (#3385): View has no AI Assistant, and nothing opens the column.
  if (!aiChatOffered(s) && !aiChatUnavailable(s)) return;
  const unavailable = aiChatUnavailable(s);
  if (unavailable) {
    toast(unavailable, 'info');
    return;
  }
  const opening = s.snapshot?.workspaceKey;
  const beforeFocus = typeof document !== 'undefined' ? document.activeElement : null;
  cancelPendingAiFocus();
  const seq = aiFocusSeq;
  setState({ aiOpen: true });
  if (!opening) return;
  const allowRailFocus = !!(s.leftTab && !getState().leftTab && beforeFocus?.closest?.('.side-panel'));
  if (runPhase(editRunStatus(s)) === 'asking') {
    void openRunThread().then((shown) => {
      if (!shown || seq !== aiFocusSeq) return;
      if (typeof requestAnimationFrame === 'function')
        requestAnimationFrame(() => focusAiIfStillCurrent(seq, opening, beforeFocus, allowRailFocus, byKey));
      else focusAiIfStillCurrent(seq, opening, beforeFocus, allowRailFocus, byKey);
    });
    return;
  }
  // The rail is already in the editor. Transfer focus as soon as its click has rendered the column, before
  // a space in the author's first words can press the toolbar button a second time.
  if (from === 'rail') return queueMicrotask(() => focusAiIfStillCurrent(seq, opening, beforeFocus, allowRailFocus, byKey));
  aiFocusTimer = setTimeout(() => {
    aiFocusTimer = null;
    focusAiIfStillCurrent(seq, opening, beforeFocus, allowRailFocus, byKey);
  }, 50);
}

/**
 * Find and replace in the site's content, for Cmd/Ctrl+Shift+F and Edit → Find and Replace… (#4141). Never over another
 * dialog, which could hold an unsaved draft. Returns whether it opened.
 */
export function openFindReplace(): boolean {
  const s = getState();
  if (s.leaving || !s.snapshot || s.modal || openDialogs.length) return false;
  setState({ modal: { kind: 'find' } });
  return true;
}

/**
 * Carry out a View menu panel or mode choice, or Edit's Find and Replace…, for `target` (the opening key it was chosen for). Returns true when
 * dispatched, false if ignored because the editor is leaving, closed or showing a different opening.
 */
export function runViewMenuAction(action: ViewMenuAction, target: string): boolean {
  const s = getState();
  if (s.leaving || s.screen !== 'editor' || !s.snapshot || s.snapshot.workspaceKey !== target) return false;
  switch (action) {
    case 'find-replace':
      return !findReplaceBlocked(s) && openFindReplace();
    // As Cmd/Ctrl+K: it opens the Command menu, and closes it when it shows. Never over another dialog, one asked for
    // and not drawn yet included, which could hold an unsaved draft, nor where the key would not reach it.
    case 'command-menu':
      if (commandMenuBlocked(s) || (s.modal && s.modal.kind !== 'cmdk')) return false;
      toggleCommandMenu();
      return true;
    case 'sidebar':
      toggleSidebar();
      return true;
    case 'right-panel':
      toggleRightPanel();
      return true;
    // A checkbox, as the AI column is shown or hidden (#2895): checked, it hides the column.
    case 'ai':
      // Out of sight in focus writing mode (#3028): it shows, and the mode ends.
      if (s.aiOpen && !focusWritingShown(s)) {
        cancelPendingAiFocus();
        setState({ aiOpen: false });
      } else openAiPanel('menu');
      return true;
    case 'open-in-browser':
      if (canvasCovered(activeWorkspace(s))) return false;
      if (!canOpenInBrowser(s)) {
        toast('A component on its own has no address in a browser. Preview a page to open it.', 'info');
        return false;
      }
      openPreviewInBrowser();
      return true;
    case 'edit':
    case 'preview':
      if (pageCanvasCovered(s)) return false;
      if (s.mode !== action) setMode(action);
      return true;
    // The canvas's zoom (#4198) and preview size (#6985), as their keys and the toolbar set them.
    case 'zoom-in':
    case 'zoom-out':
    case 'zoom-fit':
    case 'zoom-100':
    case 'size-narrower':
    case 'size-wider':
      return runCanvasCommand(action);
  }
}
