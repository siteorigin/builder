/**
 * A comment pin saved to Notes & tasks as a note (#5313), apart from lib/comment-pins so the editor's boot never loads
 * the notes and their jumps before the pins' own controls show.
 */
import { getState, setState, toast } from '../store';
import { closePin, commentModeOn, dropSavedPin, holdPin, openPin, pinNoteDraft, releasePin, shownPins } from './comment-pins';
import { addNoteAt } from './notes';
import { showProjectNotes } from './project-tasks';

/**
 * Save a pin to Notes & tasks as a note on its element, at its width (lib/comment-pin-state pinNoteDraft), with or
 * without an AI to send it to. Its editor closes as a click outside it would, and the pin holds still where it is (kept
 * with the project) until main answers: once the note is kept the pin leaves the page, its crop with it, and Notes &
 * tasks is offered; a refusal (main's, or why the pin can't be a note yet) leaves it as it was, its editor open again.
 */
export async function savePinAsNote(id: string): Promise<boolean> {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  const pin = s.commentPins.pins.find((p) => p.id === id);
  if (!opening || !pin) return false;
  // Handed to the AI chat and not sent yet: it is that message's until it is sent or discarded there.
  if (s.chatRequest?.pins?.some((p) => p.id === id)) {
    setState({ aiOpen: true });
    return (toast('This pin is waiting in the AI chat. Send or discard it there first.', 'info'), false);
  }
  const draft = pinNoteDraft(pin);
  if ('error' in draft) return (toast(draft.error, 'info'), false);
  if (s.openPin === id) closePin();
  if (!holdPin(id)) return false;
  let kept = false;
  try {
    kept = await addNoteAt(opening, draft);
  } finally {
    releasePin(id);
  }
  const now = getState();
  if (now.snapshot?.workspaceKey !== opening) return kept;
  if (!kept) {
    // Its editor again, where its words can be changed, when it shows here.
    if (commentModeOn(now) && !now.openPin && shownPins(now).some((p) => p.id === id)) openPin(id);
    return false;
  }
  dropSavedPin(id);
  toast('Saved to Notes & tasks.', 'info', { label: 'Show notes', run: showProjectNotes, opening });
  return true;
}
