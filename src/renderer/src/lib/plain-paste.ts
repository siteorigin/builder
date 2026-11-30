/**
 * Paste and Match Style (#2220): the Posts writer reads Markdown pasted as plain text into its blocks, so its own
 * Paste and Match Style puts the clipboard's words in as written. Anywhere else, the browser's own runs.
 */
import { api } from '../store';

/** The writer's paste, when it is open: true when it had the focus and took the paste. */
let writerPaste: (() => boolean) | null = null;

/** The writer registers its Paste and Match Style; returns the unregister. */
export function setPlainPaste(paste: () => boolean): () => void {
  writerPaste = paste;
  return () => {
    if (writerPaste === paste) writerPaste = null;
  };
}

/** Edit → Paste and Match Style: the writer's when it has the focus, the browser's in any other field. */
export function pasteAndMatchStyle(): void {
  if (!writerPaste?.()) void api.edit.pasteAndMatchStyle().catch(() => undefined);
}
