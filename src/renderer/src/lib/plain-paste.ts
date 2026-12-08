/**
 * Paste and Match Style (#2220, #4519): the Posts writer and text edited on the canvas read Markdown pasted as plain
 * text as the formatting it stands for, so their own Paste and Match Style puts the clipboard's words in as written.
 * Anywhere else, the browser's own runs.
 */
import { api } from '../store';

/** The pastes of the surfaces open now: each takes the paste (true) only when it has the focus. */
const plainPastes = new Set<() => boolean>();

/** A surface registers its Paste and Match Style; returns the unregister. */
export function setPlainPaste(paste: () => boolean): () => void {
  const own = () => paste();
  plainPastes.add(own);
  return () => void plainPastes.delete(own);
}

/** Edit → Paste and Match Style: the focused surface's, or the browser's in any other field. */
export function pasteAndMatchStyle(): void {
  for (const paste of plainPastes) if (paste()) return;
  void api.edit.pasteAndMatchStyle().catch(() => undefined);
}
