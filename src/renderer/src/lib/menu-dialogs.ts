/**
 * The application menu while a dialog is open over the screen (#4119). Welcome and the editor act on no menu command
 * then (a dialog keeps the keyboard and may hold unsaved work), so the main process shows those commands unavailable,
 * File's and the View menu's alike, and their shortcuts with them. The dialog is closed first, through its own question
 * about unsaved work.
 */
import type { MenuDialogState } from '@shared/view-menu';
import { openDialogs, watchDialogs } from '../components/ui';
import { api, toast } from '../store';

/** What a menu command that arrives while a dialog is open says, rather than doing nothing. */
export const CLOSE_DIALOG_FIRST = 'Close the open dialog first, then try again.';

/** The Command menu's dialog (panels/CommandMenu), which View > Command Menu closes as Cmd/Ctrl+K does (#4195). */
const isCommandMenu = (el: unknown) => !!(el as { classList?: DOMTokenList } | null)?.classList?.contains('cmdk');

/** What is open over the screen, for the menu: nothing, the Command menu alone, or another dialog (above it or alone). */
export function currentMenuDialogState(dialogs: readonly unknown[] = openDialogs): MenuDialogState {
  if (!dialogs.length) return 'none';
  return dialogs.length === 1 && isCommandMenu(dialogs[0]) ? 'command-menu' : 'other';
}

/**
 * Tell the main process what is open over the screen, now and whenever that changes, once per change. Returns what
 * stops it, which says nothing is open any more: the screen is going.
 */
export function followDialogsForMenu(
  send: (state: MenuDialogState) => void = (state) => api.menuDialogState(state),
  watch: (fn: () => void) => () => void = watchDialogs,
  current: () => MenuDialogState = () => currentMenuDialogState()
): () => void {
  let said: MenuDialogState | null = null;
  const say = () => {
    const state = current();
    if (state === said) return;
    said = state;
    send(state);
  };
  say();
  const off = watch(say);
  return () => {
    off();
    if (said !== null && said !== 'none') send('none');
    said = null;
  };
}

/**
 * Whether a menu command is refused because a dialog is open, saying so. The menu offers none then, so one arrives only
 * in the moment before the main process has heard of the dialog, or from a menu that was already open. `commandMenu`:
 * the command is View > Command Menu, which the Command menu alone leaves free, since choosing it closes it (#4195).
 */
export function refusedUnderDialog(commandMenu = false): boolean {
  if (!openDialogs.length || (commandMenu && currentMenuDialogState() === 'command-menu')) return false;
  toast(CLOSE_DIALOG_FIRST, 'info');
  return true;
}
