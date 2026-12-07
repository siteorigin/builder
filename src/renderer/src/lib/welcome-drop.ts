/**
 * A project folder or project ZIP file dragged onto the Welcome window (#2406): opened exactly as Open project… opens
 * one, the main process telling a ZIP file from a folder. A WordPress export dropped there starts a new project from it
 * instead (#3698), which the main process tells by what the file holds. One project opens at a time, so a drop of several things
 * opens none and says why; a drag of anything but files (text, a link) is not a drop on Welcome at all.
 */

/** Whether a drag carries files from the desktop, which Welcome may take, rather than text or a link. */
export const isFileDrag = (types: Iterable<string>): boolean => [...types].includes('Files');

/** What dropping is asked to say when it opens nothing. */
export const ONE_AT_A_TIME =
  'Drop one project at a time: its folder, or the ZIP file it came in. Or drop one WordPress export, database dump or backup to start a new project from.';
export const NO_PATH =
  'That can’t be opened from here. Drop a project folder, a project ZIP file, or a WordPress export, database dump or backup from your computer, or choose Open project….';

/**
 * What a drop on Welcome opens: the one dropped item's path, or the message saying why nothing is opened. `paths` are
 * the dropped files' paths on disk, '' for one that has none (a picture dragged out of a browser, say).
 */
export function droppedProject(paths: ReadonlyArray<string>): { path: string } | { message: string } | null {
  if (paths.length === 0) return null;
  if (paths.length > 1) return { message: ONE_AT_A_TIME };
  return paths[0] ? { path: paths[0] } : { message: NO_PATH };
}
