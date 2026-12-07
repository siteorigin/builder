/**
 * The hand-off of a project made from a WordPress site on Welcome (#3698) to its editor: New project remembers which
 * opening reads the site once it is open, and the editor reads it (lib/wordpress-start.ts). Kept apart from that read,
 * which reaches Import's dialog and the engine's editing, so Welcome loads none of the editor (#958).
 */
import { setState } from '../store';

/**
 * Remember that opening `opening`, just made from the WordPress site at `path`, opens on its review; `static-site`: from
 * the plain website's folder there (#4562).
 */
export function importOnceOpen(path: string, opening: string, kind?: 'static-site'): void {
  setState({ wordpressImport: { path, opening, ...(kind ? { kind } : {}) } });
}
