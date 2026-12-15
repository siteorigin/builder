/**
 * Start from a WordPress site (#3698): a project made on Welcome from a WordPress export opens straight on that
 * export's import review, as Import in Pages' options would open it: the site's pages become its pages, and its posts
 * go into Posts. Nothing is imported until the author confirms the review; cancelling it leaves the project as it was
 * made. New project hands the site over through lib/wordpress-start-pending.ts, so Welcome never loads this module. A
 * project made from a plain website's folder (#4562) opens on that folder's review the same way.
 */
import { useEffect } from 'react';
import { projectDisplayName } from '@shared/project-name';
import { trashName } from '@shared/chrome-platform';
import type { ContentImportResult, ContentImportTarget } from '@shared/api';
import { api, confirmDialog, errorText, getState, setState, toast, useStore, type State } from '../store';
import { openDialogs, useDialogOpen } from '../components/ui';
import { withPostRead } from './post-read';
import { openImport, openSiteChoice } from '../panels/ImportDialog';

/** Where a WordPress site a project starts from goes: its pages to the site's, its posts to the project's blog (#4200). */
export const WORDPRESS_START_TARGET: ContentImportTarget = { collectionId: null, pages: true };

type Start = NonNullable<State['wordpressImport']>;

/** Whether a review may show in opening `opening` now: it is open, editable, and nothing else is on screen. */
const free = (opening: string) => {
  const s = getState();
  return s.snapshot?.workspaceKey === opening && !s.snapshot.readOnly && !s.leaving && !s.modal && openDialogs.length === 0;
};

/** Whether `start`'s read is still the one waited for: another start, or none, has taken its place once it is not. */
const current = (start: Start) => {
  const now = getState().wordpressImport;
  return now?.path === start.path && now.opening === start.opening && now.kind === start.kind && now.reading === true;
};

/** `start` waiting again to be read, once the editor is free. */
const again = (start: Start): Start => ({ path: start.path, opening: start.opening, ...(start.kind ? { kind: start.kind } : {}) });

/**
 * A WordPress site that couldn't be read once its project was made (#4106): said, with Delete project for the project
 * made for it, offered while that project is the one open. Nothing is deleted before the author says so again.
 */
function failed(opening: string, message: string, what: string): void {
  toast(`The project was made, but its ${what} couldn’t be read. ${message}`, 'error', {
    label: 'Delete project',
    opening,
    run: () => void discard(opening)
  });
}

/** Delete the project of `opening`, once the author confirms it: closed, and its folder moved to the Trash. */
async function discard(opening: string): Promise<void> {
  const snap = getState().snapshot;
  if (snap?.workspaceKey !== opening) return;
  const { dir } = snap;
  const trash = trashName(api.platform);
  const ok = await confirmDialog({
    title: 'Delete this project?',
    body: `Its folder moves to the ${trash} with all your changes. The project leaves Recent projects.`,
    confirmLabel: 'Delete project',
    cancelLabel: 'Keep project',
    tone: 'caution',
    subject: projectDisplayName(snap.state)
  });
  if (!ok) return;
  let r: { ok: boolean; message?: string };
  try {
    r = await api.projects.discardWordPressStart(opening);
  } catch (e) {
    r = { ok: false, message: `The project couldn’t be deleted: ${errorText(e)}` };
  }
  // Welcome, shown as it closed, reads Recent projects again without it.
  if (r.ok) {
    setState({ removedRecent: { dir } });
    toast(`The project was moved to the ${trash}.`, 'success');
  } else if (r.message) toast(r.message, 'error');
}

/**
 * Read the WordPress site of `start` for its opening and show its review. One that comes while something else is on
 * screen (a dialog opened meanwhile, or a leave being asked about) is let go of, and the site read again once the
 * editor is free: a review kept aside could be replaced by another import, or outlive this window, by the time it
 * showed. A read that fails says why, with the project left as it was made.
 */
async function read(start: Start): Promise<void> {
  let r: ContentImportResult;
  // Cancelled by the author (the status bar's Cancel): nothing more comes of it.
  let cancelled = false;
  try {
    const read = await withPostRead(start.opening, start.kind ?? 'wordpress', (requestId) =>
      api.project.reviewContentImport(start.opening, WORDPRESS_START_TARGET, { path: start.path }, requestId)
    );
    cancelled = read === null;
    r = read ?? { ok: false };
  } catch (e) {
    r = { ok: false, message: errorText(e) };
  }
  const waited = current(start);
  const mine = waited && getState().snapshot?.workspaceKey === start.opening;
  // Done with, whatever came of it: a review kept for later goes back in its place below.
  if (waited) setState({ wordpressImport: null });
  // A backup protected by a password (#3709): Import asks for it, as it would for one chosen there, and its review
  // opens from there. With something else on screen, it is let go of and read again once the editor is free.
  if (!r.ok && r.password) {
    // A website's folder never asks for one: what is there now is something else, and is let go of.
    if (start.kind === 'static-site') {
      void api.project.forgetBackupPassword(r.password.id);
      if (mine)
        toast('The project was made, but its website folder has changed since it was chosen. Import it from Pages’ options.', 'error');
      return;
    }
    if (mine && free(start.opening) && openImport(WORDPRESS_START_TARGET, start.opening, null, r.password)) return;
    void api.project.forgetBackupPassword(r.password.id);
    if (mine && !getState().snapshot?.readOnly) setState({ wordpressImport: again(start) });
    return;
  }
  if (!r.ok) {
    // Taken over by another read (Import, asked for meanwhile) rather than refused: read again once the editor is free.
    if (mine && !r.message && !cancelled && !getState().snapshot?.readOnly) return void setState({ wordpressImport: again(start) });
    if (mine && r.message) failed(start.opening, r.message, start.kind === 'static-site' ? 'website folder' : 'WordPress site');
    return;
  }
  // Only a WordPress site's review, or a WordPress network's sites to choose from (#3710): the file may have been swapped
  // for something else since it was chosen.
  // A website's folder only ever as one (#4562).
  const wordpress =
    start.kind === 'static-site'
      ? r.kind === 'posts' && r.preview.kind === 'static-site'
      : r.kind === 'sites' || (r.kind === 'posts' && r.preview.kind === 'wordpress');
  if (!wordpress || !mine || !free(start.opening)) {
    if (r.kind !== 'records') void api.project.cancelPostImport(r.kind === 'posts' ? r.preview.id : r.choice.id);
    // Something else on screen in the same project: it is read again once that has gone.
    if (mine && wordpress && !getState().snapshot?.readOnly) setState({ wordpressImport: again(start) });
    return;
  }
  if (r.kind === 'sites') openSiteChoice(start.opening, r.choice, WORDPRESS_START_TARGET, null);
  else if (r.kind === 'posts')
    setState({ modal: { kind: 'post-import', opening: start.opening, preview: r.preview, target: WORDPRESS_START_TARGET, opener: null } });
}

/**
 * Reads the WordPress site a new project was made from once that very project is open in the editor and nothing else
 * is on screen, and shows its review. Mounted with the editor, so nothing is read or shown before it is there.
 */
export function useWordPressStart(): void {
  const start = useStore((s) => s.wordpressImport);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const blocked = useStore((s) => !!s.modal || s.leaving);
  const dialog = useDialogOpen();
  useEffect(() => {
    if (!start || opening !== start.opening || start.reading) return;
    // A project that opened read-only (another app has it) is never offered the import.
    if (readOnly) return void setState({ wordpressImport: null });
    if (blocked || dialog || !free(opening)) return;
    const reading: Start = { ...again(start), reading: true };
    setState({ wordpressImport: reading });
    void read(reading);
  }, [start, opening, readOnly, blocked, dialog]);
}

/**
 * Open Import at the platform a project was made for from Welcome's guide (#5458), once that project's editor is free:
 * the platform's ways in shown and focused, for the whole site. A project that opened read-only is never offered it.
 */
export function usePlatformStart(): void {
  const start = useStore((s) => s.platformStart);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const blocked = useStore((s) => !!s.modal || s.leaving);
  const dialog = useDialogOpen();
  useEffect(() => {
    if (!start || opening !== start.opening) return;
    if (readOnly) return void setState({ platformStart: null });
    if (blocked || dialog || !free(opening)) return;
    setState({ platformStart: null });
    openImport(WORDPRESS_START_TARGET, opening, null, undefined, start.platform);
  }, [start, opening, readOnly, blocked, dialog]);
}
