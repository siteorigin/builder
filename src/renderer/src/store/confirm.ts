/** The questions the app asks before it goes on, one at a time. */
import type { FormRoutingPrompt } from '@shared/api';

export type ConfirmIcon =
  | 'delete'
  | 'discard'
  | 'revert'
  | 'replace'
  | 'unlock'
  | 'leave'
  | 'key'
  | 'web'
  | 'email'
  | 'phone'
  | 'warning'
  | 'code'
  | 'publish'
  | 'publish-site';
export interface ConfirmDetail {
  kind: 'lose' | 'risk' | 'keep' | 'undo' | 'final' | 'note';
  text: string;
}
export interface ConfirmRequest {
  /** Each question has its own id, so one replacing another starts again on its own safe choice. */
  id: number;
  title: string;
  body: string;
  confirmLabel: string;
  /** The confirm button opens a page in the browser. */
  confirmExternal?: boolean;
  cancelLabel?: string;
  /** The × button's name, for a question asked in the editor's language. */
  closeLabel?: string;
  /** A third, safe choice ("Keep editing") that resolves like a dismissal and takes the initial focus, so
   *  a second Enter never discards anything. */
  stayLabel?: string;
  /** Shorthand for tone 'danger'. */
  danger?: boolean;
  /** The confirm button is the expected answer and takes the initial focus, for a question where it risks nothing. */
  confirmFirst?: boolean;
  /** What is at stake, shown by the icon and the confirm button. 'danger': lost for good, or saved work at risk
   *  (a red button). 'caution': unsaved or recoverable work is lost (an outlined red button). 'neutral' (the
   *  default): nothing is lost. */
  tone?: 'danger' | 'caution' | 'neutral';
  /** The glyph beside the title, naming the kind of action. */
  icon?: ConfirmIcon;
  /** The one thing the answer acts on (a version's name, a link's address), set apart so it can be checked. */
  subject?: string;
  subjectKind?: 'version' | 'component' | 'field' | 'web' | 'email' | 'phone';
  /** A quiet fact about the subject, such as the space it takes. */
  subjectNote?: string;
  /** One short line each: what is lost, what is at risk, what stays safe, how to take it back or that it can't
   *  be, and anything else to know. Shown in the order given, each with its own icon. */
  details?: ConfirmDetail[];
  /** The app's review of an AI change to where contact forms send: each form, before and after (#1130). */
  formRouting?: FormRoutingPrompt;
  /** Two orders to compare (a menu now and after), each a labelled numbered list, side by side. */
  compare?: { label: string; items: string[] }[];
  /** Names a question its asker may take back unanswered (withdrawConfirm), once it no longer needs an answer. */
  key?: string;
  /**
   * What focus goes back to once it is answered, named by an asker whose control has gone by the time the question
   * opens (a menu's item, its menu closed while main was read): otherwise whatever has focus as it opens.
   */
  opener?: HTMLElement | null;
  /**
   * A choice to make with the answer, as a checkbox under the details, the same each time (unticked, unless
   * `rememberTicked`): its label. Keeping the answer
   * (#4623), or archiving the other variations with a promoted one (#5435). Asked with confirmRemembering, which says
   * whether it was ticked when the question was confirmed.
   */
  remember?: string;
  /** The box starts ticked: what it does is what nearly everyone asked wants, and the answer can be undone (#6187). */
  rememberTicked?: boolean;
  /** true = confirm, false = the cancel button, null = dismissed (Escape, ×, backdrop): stay where you were. With
   *  `remember`, `remembered` says whether its box was ticked as it was confirmed. */
  resolve: (ok: boolean | null, remembered?: boolean) => void;
}
/** The open question first, then the ones waiting their turn, in the order they were asked. */
let confirmQueue: ConfirmRequest[] = [];
const confirmListeners = new Set<() => void>();
const notifyConfirm = () => confirmListeners.forEach((f) => f());
/** The question on screen. */
export function getConfirm() {
  return confirmQueue[0] ?? null;
}
/** Every question not yet answered, the one on screen first. */
export function pendingConfirms(): readonly ConfirmRequest[] {
  return confirmQueue;
}
export function onConfirmChange(fn: () => void) {
  confirmListeners.add(fn);
  return () => confirmListeners.delete(fn);
}
/** Ask a yes/no question in the app's own dialog (never the system's), resolving to the answer. A question
 *  asked while another is open waits its turn, so every caller hears its own answer. */
let confirmIds = 0;
function askConfirm(req: Omit<ConfirmRequest, 'resolve' | 'id'>): Promise<{ ok: boolean | null; remember: boolean }> {
  return new Promise((resolve) => {
    const entry: ConfirmRequest = {
      ...req,
      id: ++confirmIds,
      resolve: (ok, remembered) => {
        // Answered once: a second click or a late dismissal finds it already gone.
        if (!confirmQueue.includes(entry)) return;
        const wasOpen = confirmQueue[0] === entry;
        confirmQueue = confirmQueue.filter((q) => q !== entry);
        // The host only shows the question on screen: a waiting one that leaves changes nothing it draws.
        if (wasOpen) notifyConfirm();
        resolve({ ok, remember: ok === true && !!req.remember && remembered === true });
      }
    };
    confirmQueue = [...confirmQueue, entry];
    // Only a question that takes the screen changes what the host shows.
    if (confirmQueue.length === 1) notifyConfirm();
  });
}
export function confirmDialog(req: Omit<ConfirmRequest, 'resolve' | 'id' | 'remember'>): Promise<boolean | null> {
  return askConfirm(req).then((a) => a.ok);
}
/**
 * confirmDialog with a box to keep the answer (`remember`, its label): the answer, and whether the box was ticked as it
 * was confirmed (never for a cancel or a dismissal).
 */
export function confirmRemembering(
  req: Omit<ConfirmRequest, 'resolve' | 'id'> & { remember: string | undefined }
): Promise<{ ok: boolean | null; remember: boolean }> {
  return askConfirm(req);
}
/**
 * Take back the questions asked with `key` that no one answered: off the screen, or out of the queue. Each resolves
 * as dismissed (null), so its asker, which withdrew it, should not read that as an answer.
 */
export function withdrawConfirm(key: string) {
  for (const entry of confirmQueue.filter((q) => q.key === key)) entry.resolve(null);
}
