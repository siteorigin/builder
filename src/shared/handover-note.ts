/**
 * The client handover note (#2406): `siteorigin/handover.json`, a note the author leaves for whoever the project is
 * handed to (what to edit, how to connect AI, how to publish). Unlike the private brief it travels with the project:
 * the folder, Duplicate project, saved versions and editable project exports all carry it. It never reaches the
 * website. Its recipient sees it once, as a welcome card when the project first opens on their computer, and it stays
 * in the Project panel. Absent while it is empty.
 */
import type { ProjectHandoverDoc } from './types';

/** Where the note is kept, relative to the project folder. */
export const HANDOVER_FILE = 'siteorigin/handover.json';

/** The note's text: '' for a project without one, or a document that holds no text. */
export function handoverNote(doc: Partial<ProjectHandoverDoc> | null | undefined): string {
  return typeof doc?.note === 'string' ? doc.note : '';
}

/**
 * What a note is known by on this computer once it has been seen (written here, or shown as the welcome card): a hash
 * of its text, so the same note in a copy of the project (a ZIP unpacked again, Duplicate project) is not shown again,
 * and a note rewritten since is. Never the text itself, which stays in the project.
 */
export function handoverNoteKey(note: string): string {
  // FNV-1a over the UTF-16 code units, twice with different offsets, for 64 bits: a short, stable key, not security.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ note.length;
  for (let i = 0; i < note.length; i++) {
    const c = note.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 ^ 0x5bd1e995) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}
