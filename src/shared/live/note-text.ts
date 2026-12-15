import { normalizeDisplayName } from './names';
import type { LiveNote } from './notes';

/** The most a note says, in characters (code points) once normalized. */
export const NOTE_TEXT_MAX = 280;

/**
 * A note's text as it is kept: in Unicode normal form C, every run of spaces or line breaks made one space, trimmed,
 * 1 to NOTE_TEXT_MAX characters, with no controls or invisible characters. Null when nothing usable is left.
 */
export function normalizeNoteText(raw: unknown): string | null {
  return normalizeDisplayName(raw, NOTE_TEXT_MAX);
}

/** Notes as a plain-text checklist, open first and then resolved; `place` names where each is pinned (nothing when unknown). */
export function notesChecklist(notes: readonly LiveNote[], place: (n: LiveNote) => string | null): string {
  const line = (n: LiveNote) => {
    // On one line, whatever a page's name holds.
    const where = place(n)?.replace(/\s+/g, ' ').trim();
    return `- [${n.resolved ? 'x' : ' '}] ${n.text}${where ? ` (${where})` : ''}`;
  };
  return [...notes.filter((n) => !n.resolved), ...notes.filter((n) => n.resolved)].map(line).join('\n');
}
