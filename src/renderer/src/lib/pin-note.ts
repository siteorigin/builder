import { sameRef, type ElementRef } from '@shared/types';
import { afterOverlaysClose } from '../components/ui';
import { getState, setState } from '../store';
import { notePinPage } from './notes';
import { refreshNotes } from './notes-feed';

// Apart from lib/notes, which loads without the editor's components.

/**
 * Open Notes at its composer with this element selected, so the note typed is pinned to it (#4041). Once the menu that
 * asked has closed: its focus trap would take the composer's focus, which puts the window away. Nothing happens if the
 * project, the page or the element changed meanwhile.
 */
export function pinNoteOn(ref: ElementRef): void {
  const asked = getState();
  const opening = asked.snapshot?.workspaceKey;
  const pageId = notePinPage(asked, ref);
  if (!opening || !pageId) return;
  afterOverlaysClose(() => {
    const s = getState();
    if (s.snapshot?.workspaceKey !== opening || notePinPage(s, ref) !== pageId) return;
    refreshNotes();
    setState({
      // As the rest of the element's menu: layers selected with it are let go, so the note is about this one.
      ...(!sameRef(s.selection, ref) || s.layerSet ? { selection: ref } : {}),
      notesOpen: true,
      notesFocusRequest: { opening, target: 'notes', element: true }
    });
  });
}
