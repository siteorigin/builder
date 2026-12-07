/**
 * The application menu while a dialog is open over the screen (#4119). Welcome and the editor act on no menu command
 * then (a dialog keeps the keyboard and may hold unsaved work), so the main process shows those commands unavailable,
 * File's and the View menu's alike, and their shortcuts with them. The dialog is closed first, through its own question
 * about unsaved work.
 */
import { openDialogs, watchDialogs } from '../components/ui';
import { api, toast } from '../store';

/** What a menu command that arrives while a dialog is open says, rather than doing nothing. */
export const CLOSE_DIALOG_FIRST = 'Close the open dialog first, then try again.';

/**
 * Tell the main process whether a dialog is open, now and whenever that changes, once per change. Returns what stops
 * it, which says no dialog is open any more: the screen is going.
 */
export function followDialogsForMenu(
  send: (open: boolean) => void = (open) => api.menuDialogState(open),
  watch: (fn: () => void) => () => void = watchDialogs,
  isOpen: () => boolean = () => openDialogs.length > 0
): () => void {
  let said: boolean | null = null;
  const say = () => {
    const open = isOpen();
    if (open === said) return;
    said = open;
    send(open);
  };
  say();
  const off = watch(say);
  return () => {
    off();
    if (said) send(false);
    said = null;
  };
}

/**
 * Whether a menu command is refused because a dialog is open, saying so. The menu offers none then, so one arrives only
 * in the moment before the main process has heard of the dialog, or from a menu that was already open.
 */
export function refusedUnderDialog(): boolean {
  if (!openDialogs.length) return false;
  toast(CLOSE_DIALOG_FIRST, 'info');
  return true;
}
