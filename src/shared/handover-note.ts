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

/** cyrb53: a 53-bit hash of `text`, from `seed`. Fast and well mixed; not for security. */
function cyrb53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * What a note is known by on this computer once it has been seen (written here, or shown as the welcome card): a hash
 * of its text, so the same note in a copy of the project (a ZIP unpacked again, Duplicate project) is not shown again,
 * and a note rewritten since is. Never the text itself, which stays in the project. Two 53-bit hashes from different
 * seeds, so two different notes are as good as never taken for one.
 */
export function handoverNoteKey(note: string): string {
  return `${cyrb53(note, 0).toString(16).padStart(14, '0')}${cyrb53(note, 0x9e3779b9).toString(16).padStart(14, '0')}`;
}
