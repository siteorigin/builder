import './SavedVersions.css';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArchiveRestore,
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  Check,
  CircleAlert,
  CircleCheck,
  Eye,
  GitBranch,
  Globe,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2
} from 'lucide-react';
import type { RestoreVersionItemResult, RestoreVersionResult, SavedVersionInfo, VersionRestoreItem, VersionReview } from '@shared/api';
import { contentModeOn, CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import type { ViewportPreset } from '@shared/styles';
import { api, confirmDialog, getState, setState, toast, undoAction, useStore, withdrawConfirm } from '../store';
import { Facts, Segmented, Spinner } from '../components/ui';
import { quietFocus, Tooltip, untruncated } from '../components/Tooltip';
import { BlockedNote, BlockedStatus, projectBlock, type Blocked } from '../components/BlockedNote';
import { settleEdits } from '../lib/leave';
import { formatBytes, plural } from '../lib/storage';
import {
  describeReview,
  fileName,
  othersOnly,
  restoredNotice,
  reviewScope,
  savedAt,
  type ScopeGroup,
  twinsOf,
  filterVersions,
  VERSION_FILTERS,
  type VersionFilter
} from '../lib/versions';
import { fullWhen } from '../lib/when';
import { SavedVersionView, VersionHead, versionSpan } from './SavedVersionView';
import { useCanvasBranch } from './CanvasBranchStatus';
import { canvasMayBeBranch, restoringBranchNote, savingBranchNote } from '../lib/canvas-branch';
import { isRemoteShell } from '../lib/remote-session';
import { VersionDiffs } from './VersionDiffs';
import { BackupStatusLine } from './BackupSettings';

/** The longest version name the project accepts (src/main/project/versions.ts). */
const NAME_MAX = 80;

/** Whatever is still being typed lands first, so a version holds, and a review compares with, what is on screen. */
async function settled(): Promise<string | null> {
  const { problems, finish } = await settleEdits();
  finish();
  return problems[0] ?? null;
}

/**
 * Why a History tab can't change the project right now, said as a state rather than an error, in what it holds up on
 * that tab: the AI is at work (Changes can't step; versions can't be saved or restored, though they can be reviewed,
 * renamed and deleted), or the project is open read-only. Null when nothing is held.
 */
export function historyLock(
  snap: { readOnly?: { reason: string } | null; aiBusy?: boolean } | null | undefined,
  tab: 'changes' | 'versions',
  runStatus?: string | null
): Blocked | null {
  return projectBlock(snap, tab === 'changes' ? 'undo and redo' : 'save or restore a version', runStatus);
}

/** A pinned note: a neutral state (role status) or a failure (role alert, in the danger face). */
export function HistoryNote({ id, tone, icon, children }: { id?: string; tone: 'info' | 'danger'; icon: ReactNode; children: ReactNode }) {
  return (
    <div id={id} className={`scope-note ${tone} history-note`} role={tone === 'danger' ? 'alert' : 'status'}>
      {icon}
      <span>{children}</span>
    </div>
  );
}

/**
 * History's saved versions (issue 260): save the site under a name, see when each was saved and rename it, look at
 * its pages as they were saved (#4062), review what restoring one would change, restore it, and delete the ones no
 * longer needed. A panel of the History dialog:
 * its footer actions are put in the dialog's footer (`foot`) while it is the tab shown.
 */
export function SavedVersionsPanel({
  active,
  foot,
  onBusy
}: {
  active: boolean;
  foot: HTMLElement | null;
  onBusy: (busy: boolean) => void;
}) {
  const snap = useStore((s) => s.snapshot);
  const runStatus = useStore((s) => s.runStatus);
  const info = snap?.versions;
  const list = info?.list ?? [];
  // Git is spoken of only once it matters (#1153): while snapshots are on, or a listed version is in Git (#4218).
  const gitOn = useStore((s) => s.settings?.gitSnapshots);
  // A version in Git is the one whose size can't be told (SavedVersionInfo.bytes).
  const inGit = (v: SavedVersionInfo) => v.bytes === null;
  const sayGit = gitOn !== undefined && !info?.problem && (gitOn || list.some(inGit));
  const twins = twinsOf(list);
  // The search and filter live here, not in the list, so they are still set when a review is left for the list.
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<VersionFilter>('all');
  const searchField = useRef<HTMLInputElement>(null);
  const shown = filterVersions(list, query, filter);
  const filtering = query.trim() !== '' || filter !== 'all';
  // Which versions the site is as it is now, once that is known for it, and which one its publish target has (#4216).
  const matching = snap?.matchingVersions;
  const live = snap?.publishStatus?.liveVersion;
  const movedOn = !!matching && matching.length === 0 && list.length > 0;
  // A forked conversation's design on the canvas (#5438): what a version saved now holds, and what restoring one
  // changes in place, is that branch's, as main says whose design the site holds now (#5406). Followed live, so a
  // switch's Undo or Redo, or a switch held up while the chat shows another conversation, names the right one.
  const branch = useCanvasBranch();
  const maybeBranch = useStore((s) => !isRemoteShell(s) && canvasMayBeBranch(s));
  // Said only where it is shown: the form is hidden while the versions can't be read.
  const savingNote = info?.problem ? null : savingBranchNote(branch, maybeBranch);
  const restoringNote = restoringBranchNote(branch, maybeBranch);
  // The conversation whose design the notes name, sent with a restore: main restores nothing once another holds the site.
  const canvasOwner = snap?.designOwner ?? null;
  const [name, setName] = useState('');
  const [busy, setBusyState] = useState(false);
  const setBusy = (b: boolean) => (setBusyState(b), onBusy(b));
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ version: SavedVersionInfo; review: VersionReview | null } | null>(null);
  const shownNow = useRef(open);
  shownNow.current = open;
  // A version whose pages are being looked at as they were saved (#4062), in place of the list and of any review.
  const [viewing, setViewing] = useState<SavedVersionInfo | null>(null);
  // The page last looked at in this visit to a version (#5730): its review and back comes back to it, not to its Home.
  const [viewPage, setViewPage] = useState<{ version: string; page: string } | null>(null);
  // The screen size its pages are looked at in the same visit (#6986): null for the canvas's own width.
  const [viewSize, setViewSize] = useState<{ version: string; size: ViewportPreset | null } | null>(null);
  // Pages opened from a version's review (#5897): the review stays as it was, hidden, to go back to, with where it was
  // scrolled and the row whose View opened them (null: the View pages button).
  const [fromReview, setFromReview] = useState<{ version: string; item: string | null; top: number } | null>(null);
  const keptNow = useRef(fromReview);
  keptNow.current = fromReview;
  // Back from them to the review, still to be put where it was left: once the review is up to date (#5897). Anything the
  // author does anywhere meanwhile lets it go, so they are never moved from where they went.
  const returning = useRef<{ item: string | null; top: number } | null>(null);
  const forget = useRef<(() => void) | null>(null);
  const settleReturn = (to: { item: string | null; top: number } | null) => {
    forget.current?.();
    returning.current = to;
    if (!to) return;
    const off = () => {
      if (returning.current === to) returning.current = null;
      document.removeEventListener('pointerdown', off, true);
      document.removeEventListener('keydown', off, true);
      if (forget.current === off) forget.current = null;
    };
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', off, true);
    forget.current = off;
  };
  useEffect(() => () => forget.current?.(), []);
  const reviewScroll = useRef<HTMLDivElement>(null);
  const reviewViewButton = useRef<HTMLButtonElement>(null);
  // The heading of a review kept while its pages are shown: the view's heading is the one focused then.
  const keptHeading = useRef<HTMLHeadingElement>(null);
  const canvasWidth = useStore((s) => s.viewport);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const renamingNow = useRef(renaming);
  renamingNow.current = renaming;
  // Enter or Escape has settled the rename: the blur that follows (the field is disabled, or goes) does nothing more.
  const renameSettled = useRef(false);
  // A name being saved: only its field waits, so a click on that row's Restore… or the next row still lands.
  const [savingName, setSavingName] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  // The review asked for last: an answer to an earlier one (the author went back, and opened another) is dropped.
  const asked = useRef(0);
  const [reviewSaid, setReviewSaid] = useState('');
  // A review brought up to date in place that could not be: said, with a way to try again, and Restore waits.
  const [refreshFailed, setRefreshFailed] = useState<string | null>(null);
  // The one item of the review being put back on its own (#4619), by its path: its row shows it working.
  const [restoringItem, setRestoringItem] = useState<string | null>(null);
  // Held the moment a restore starts, so a second click before the render that disables the buttons restores nothing.
  const restoringNow = useRef(false);
  // The question asked before replacing a file, and the version under review it is about: taken back unanswered once
  // that review is no longer shown.
  const replacing = useRef<{ key: string; version: string } | null>(null);
  const lock = historyLock(snap, 'versions', runStatus);
  const readOnly = snap?.readOnly?.reason ?? null;
  // Saving and restoring wait for the AI; renaming and deleting a version change only the versions, as deleting always has.
  const blocked = lock?.text ?? info?.problem ?? null;
  const listBlocked = readOnly ?? info?.problem ?? null;
  const close = () => setState({ modal: null });
  const nameField = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  // Where the list was scrolled when a review replaced it, so coming back finds the same place.
  const listTop = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  // A review, or a version's pages, replace the list and the button that opened them: the heading takes focus, so it is read out.
  // Pages opened from a review are shown in its place while it is kept.
  const reviewing = viewing ? `view:${viewing.id}` : open?.version.id;
  useEffect(() => {
    if (reviewing) heading.current?.focus();
  }, [reviewing]);
  // Opened on this tab from a menu, the menu holds on to focus until it has gone: the name field takes it then.
  // Handed over from Studio Help (#5812), the tab takes it instead: the person came to look, not to save.
  const opened = getState().modal;
  const openedHere = useRef(active && !(opened?.kind === 'history' && opened.focus === 'tab')).current;
  useEffect(() => {
    if (!openedHere) return;
    const t = setTimeout(() => {
      const field = nameField.current;
      if (field && !field.disabled && !field.closest('.modal')?.contains(document.activeElement)) field.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [openedHere]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const key = getState().snapshot?.workspaceKey;
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!key || busy || !clean || blocked) return;
    // The design the form named as Save was pressed (#5438): main saves nothing if another lands before its capture.
    const seen = snap?.designPuts;
    setBusy(true);
    setError(null);
    const problem = await settled();
    if (getState().snapshot?.workspaceKey !== key) return setBusy(false);
    const r = problem
      ? { ok: false, message: problem }
      : await api.project.saveVersion(clean, key, seen).catch((err: Error) => ({ ok: false, message: err.message, missing: undefined }));
    setBusy(false);
    if (getState().snapshot?.workspaceKey !== key) return;
    // The field was disabled while saving, which drops focus: it goes back, to correct the name or type the next one.
    requestAnimationFrame(() => (!document.activeElement || document.activeElement === document.body) && nameField.current?.focus());
    if (!r.ok) return setError(r.message ?? 'The version could not be saved.');
    setName('');
    const missing = 'missing' in r && r.missing?.length ? r.missing : [];
    if (missing.length)
      toast(
        `Saved “${clean}”. ${plural(missing.length, 'file was', 'files were')} missing from the project folder, so ${missing.length === 1 ? 'it isn’t' : 'they aren’t'} part of it: ${missing.map(fileName).join(', ')}.`,
        'info'
      );
    else toast(`Saved “${clean}”.`, 'success');
  };

  /** Work out what restoring `version` changes. `quiet`: the review shown is brought up to date in place, and said
   *  aloud only if what it says has changed. */
  const review = async (version: SavedVersionInfo, note: string | null = null, quiet = false) => {
    const key = getState().snapshot?.workspaceKey;
    if (!key) return;
    const ask = ++asked.current;
    const shown = open?.review;
    // A review that couldn't be worked out goes back to the list, unless it was being kept behind its pages (#5897):
    // they stay, saying why, and lead on to Restore again.
    const failed = (message: string) => {
      if (keptNow.current?.version === version.id) {
        setOpen(null);
        setFromReview(null);
        return setError(message);
      }
      back(version.id);
      setError(message);
    };
    if (!quiet) {
      settleReturn(null);
      setRenaming(null);
      if (!open && !viewing) listTop.current = scrollRef.current?.scrollTop ?? 0;
      setViewing(null);
      setFromReview(null);
      setOpen({ version, review: null });
      setReviewSaid('Checking what restoring it changes.');
      setError(note);
      setRefreshFailed(null);
    }
    // A change that could not be saved would leave the review comparing with something other than the screen.
    const problem = await settled();
    if (getState().snapshot?.workspaceKey !== key || ask !== asked.current) return;
    if (problem) return quiet ? setRefreshFailed(problem) : failed(problem);
    const r = await api.project
      .reviewVersion(version.id, key)
      .catch((err: Error) => ({ ok: false, message: err.message, review: undefined }));
    if (getState().snapshot?.workspaceKey !== key || ask !== asked.current) return;
    if (!r.ok || !r.review) {
      if (quiet) return setRefreshFailed(r.message ?? 'That saved version could not be read.');
      return failed(r.message ?? 'That saved version could not be read.');
    }
    setRefreshFailed(null);
    const got = r.review;
    const says = (v: VersionReview) => JSON.stringify([v.problem, v.unchanged, describeReview(v), v.missing, v.replaced.length, v.others]);
    if (!quiet) setReviewSaid(reviewSummary(got));
    else if (shown && says(shown) !== says(got)) setReviewSaid('The site changed: review updated.');
    setOpen((o) => (o?.version.id === version.id ? { version, review: got } : o));
  };

  // Opened to review one version (Site settings' "Restore original handover…", #2405, #2897): once, then it is forgotten.
  const asking = useStore((s) =>
    s.modal?.kind === 'history' && s.modal.versionId && s.modal.opening === s.snapshot?.workspaceKey ? s.modal.versionId : undefined
  );
  useEffect(() => {
    if (!active || !asking) return;
    const m = getState().modal;
    if (m?.kind === 'history') setState({ modal: { ...m, versionId: undefined } });
    const version = list.find((v) => v.id === asking);
    if (version) void review(version);
    // review() is recreated each render; the request says when to run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, asking]);

  const restore = async () => {
    const key = getState().snapshot?.workspaceKey;
    if (!key || !open?.review || busy || blocked) return;
    const { version, review: seen } = open;
    // The branch the review named as Restore was pressed (#5438).
    const designOwner = canvasOwner;
    setBusy(true);
    setError(null);
    const problem = await settled();
    if (getState().snapshot?.workspaceKey !== key) return setBusy(false);
    const r = problem
      ? { ok: false, message: problem }
      : await api.project
          .restoreVersion(version.id, seen.revision, { files: seen.files, replaced: seen.replaced, others: seen.others, designOwner }, key)
          .catch((err: Error) => ({ ok: false, message: err.message }));
    setBusy(false);
    if (getState().snapshot?.workspaceKey !== key) return;
    // The project changed since the review (a field still being typed in landed, say): show what restoring does now.
    if ('stale' in r && r.stale) return void review(version, r.message ?? null);
    if (!r.ok) return setError(r.message ?? 'The version could not be restored.');
    // Only this view closes: the author may have moved on to another dialog meanwhile.
    const m = getState().modal;
    if (m?.kind === 'history' && m.tab === 'versions') close();
    const done = r as RestoreVersionResult;
    if (done.unchanged)
      return toast(
        done.others?.length
          ? `Your pages, settings and media already match “${version.name}”.`
          : `Your site already matches “${version.name}”.`,
        'info'
      );
    // A restore done whose own saved version is not (or not yet) saved says so, with its Undo all the same.
    const said = [
      restoredNotice(version.name, !!done.backup, done.replaced ?? 0, done.left ?? [], done.others ?? []),
      ...(done.notice ? [done.notice] : [])
    ].join(' ');
    toast(
      said,
      done.notice ? 'info' : 'success',
      done.entryId ? undoAction({ entryId: done.entryId, revision: done.revision ?? 0, workspaceKey: key }) : undefined
    );
  };

  /**
   * Put back one page, entry or media file of the version on its own (#4619), leaving the rest of the site as it is.
   * A file there now is replaced only once the author agrees. The review stays open and is worked out again after.
   */
  const restoreItem = async (item: VersionRestoreItem) => {
    const key = getState().snapshot?.workspaceKey;
    if (!key || !open?.review || busy || blocked || restoringNow.current) return;
    const { version, review: seen } = open;
    // The branch the review named as Restore was pressed, before any question about a file (#5438).
    const designOwner = canvasOwner;
    // Still this project, with this version's review shown: the author may have gone back, or on to another review,
    // while asked or while it ran (brought up to date in place, it is still the one; the restore says if it changed).
    const here = () => getState().snapshot?.workspaceKey === key && shownNow.current?.version.id === version.id;
    restoringNow.current = true;
    try {
      let replace = false;
      if (item.kind === 'media' && item.current !== null) {
        const question = `restore-item:${version.id}:${item.path}`;
        replacing.current = { key: question, version: version.id };
        const yes = await confirmDialog({
          title: 'Replace this file?',
          body: `The file in the project folder now is different from the one in “${version.name}”.`,
          subject: item.path,
          details: [
            { kind: 'keep', text: 'Your site is saved first as a version with the file there now, so you can restore the file from it.' },
            { kind: 'note', text: 'Undo doesn’t bring back a replaced file.' }
          ],
          confirmLabel: 'Replace file',
          tone: 'caution',
          icon: 'replace',
          key: question
        });
        if (replacing.current?.key === question) replacing.current = null;
        if (!yes || !here()) return;
        replace = true;
      }
      setBusy(true);
      setRestoringItem(item.path);
      setError(null);
      const problem = await settled();
      if (!here()) return;
      const r: RestoreVersionItemResult = problem
        ? { ok: false, message: problem }
        : await api.project
            .restoreVersionItem(
              version.id,
              seen.revision,
              { path: item.path, current: item.current, ...(replace ? { replace } : {}), designOwner },
              key
            )
            .catch((err: Error) => ({ ok: false, message: err.message }));
      if (!here()) return;
      // The item changed since the review (a field still being typed in landed, say): show what restoring does now.
      if (r.stale) return void (await review(version, r.message ?? null));
      if (!r.ok) return setError(r.message ?? 'That could not be restored.');
      if (r.unchanged) toast(`“${item.title}” already matches “${version.name}”.`, 'info');
      else if (item.kind === 'media')
        toast(
          [
            `Restored ${item.title} from “${version.name}”.`,
            ...(r.backup ? ['The file it replaced is kept in Saved versions.'] : []),
            ...(r.message ? [r.message] : [])
          ].join(' '),
          r.message ? 'info' : 'success'
        );
      else
        toast(
          `Restored “${item.title}” from “${version.name}”.`,
          'success',
          r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision ?? 0, workspaceKey: key }) : undefined
        );
      // The documents' new revision brings the review up to date by itself; a file put back changes none of them, so it
      // is brought up to date here, and Restore waits for it.
      if (!r.entryId) await review(version, null, true);
    } finally {
      restoringNow.current = false;
      setRestoringItem(null);
      setBusy(false);
      // The row's button was disabled while restoring, which drops focus: the review's heading takes it.
      if (here())
        requestAnimationFrame(() => (!document.activeElement || document.activeElement === document.body) && heading.current?.focus());
    }
  };
  // A question about replacing a file is taken back once its review is no longer the one shown.
  useEffect(() => {
    if (replacing.current && replacing.current.version !== open?.version.id) withdrawConfirm(replacing.current.key);
  }, [open?.version.id]);
  useEffect(
    () => () => {
      if (replacing.current) withdrawConfirm(replacing.current.key);
    },
    []
  );

  /** Focus a row's control again once the list has settled (after a rename, or a cancelled one). Back where the person was: its tooltip has nothing new to say. */
  const focusRow = (id: string, which: 'rename' | 'restore' | 'pin' | 'view') =>
    requestAnimationFrame(() => {
      const control = listRef.current?.querySelector<HTMLElement>(`li[data-version="${CSS.escape(id)}"] [data-row-action="${which}"]`);
      if (control) quietFocus(control);
    });

  /** Back from a review, or a version's pages, to the list, scrolled where it was, with focus on the button that opened it. */
  const back = (id: string, from: 'restore' | 'view' = 'restore') => {
    asked.current++;
    setReviewSaid('');
    setOpen(null);
    setViewing(null);
    setViewPage(null);
    setViewSize(null);
    setFromReview(null);
    settleReturn(null);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = listTop.current;
      focusRow(id, from);
    });
  };

  /**
   * Look at `version`'s pages as they were saved (#4062), from its row or its review: nothing is restored or changed.
   * From its review, `at` opens on one of its rows (#5897), a page or an entry; the review is kept as it is, and Back to
   * review returns to it.
   */
  const view = (version: SavedVersionInfo, at?: { page: string; item: string }) => {
    const keep = open?.version.id === version.id;
    // A review on its way is no longer wanted, unless it is the one kept.
    if (!keep) asked.current++;
    settleReturn(null);
    setRenaming(null);
    setReviewSaid('');
    setError(null);
    if (!open && !viewing) listTop.current = scrollRef.current?.scrollTop ?? 0;
    // Another version starts on its own Home.
    setViewPage((p) => (at ? { version: version.id, page: at.page } : p?.version === version.id ? p : null));
    if (keep) setFromReview({ version: version.id, item: at?.item ?? null, top: reviewScroll.current?.scrollTop ?? 0 });
    else {
      setFromReview(null);
      setOpen(null);
    }
    setViewing(version);
  };

  /**
   * Back from pages opened from a review to that review (#5897), as it was left: scrolled where it was, with focus on
   * the View that opened them (the heading's, when that row has gone since). The review was kept up to date meanwhile;
   * one still being worked out again is put where it was once it is (below).
   */
  const backToReview = () => {
    settleReturn(fromReview && { item: fromReview.item, top: fromReview.top });
    setViewing(null);
    setFromReview(null);
  };

  /** Save a new name. `refocus`: Enter or the Save name button, so focus goes back to the row; a blur leaves it where it went. */
  const rename = async (version: SavedVersionInfo, next: string, refocus: boolean) => {
    const key = getState().snapshot?.workspaceKey;
    const clean = next.replace(/\s+/g, ' ').trim();
    if (!key || busy || savingName) return;
    if (!clean || clean === version.name) return (setRenaming(null), refocus && focusRow(version.id, 'rename'));
    // Read-only since the field opened: the name stays as it was, and the note says why.
    if (getState().snapshot?.readOnly || getState().snapshot?.versions?.problem)
      return setRenaming((e) => (e?.id === version.id ? null : e));
    setSavingName(true);
    setError(null);
    const r = await api.project.renameVersion(version.id, clean, key).catch((err: Error) => ({ ok: false, message: err.message }));
    setSavingName(false);
    if (getState().snapshot?.workspaceKey !== key) return;
    // The author may have gone on to rename another row meanwhile: only this row's field is closed or focused.
    const still = renamingNow.current?.id === version.id;
    if (!r.ok) {
      // The name stays in its field to be corrected.
      if (still) {
        renameSettled.current = false;
        requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('.version-rename')?.focus());
      }
      return setError(r.message ?? 'The version could not be renamed.');
    }
    setRenaming((e) => (e?.id === version.id ? null : e));
    if (refocus && still) focusRow(version.id, 'rename');
    toast(`Renamed “${version.name}” to “${clean}”.`, 'success');
  };

  /** Pin a version, which protects it from being deleted, or unpin it (#2405). */
  const pin = async (version: SavedVersionInfo) => {
    const key = getState().snapshot?.workspaceKey;
    if (!key || busy) return;
    const pinned = !version.pinned;
    setBusy(true);
    setError(null);
    const r = await api.project.pinVersion(version.id, pinned, key).catch((err: Error) => ({ ok: false, message: err.message }));
    setBusy(false);
    if (getState().snapshot?.workspaceKey !== key) return;
    // The button was disabled while saving, which drops focus: it goes back, unless the author has moved on.
    requestAnimationFrame(() => (!document.activeElement || document.activeElement === document.body) && focusRow(version.id, 'pin'));
    if (!r.ok) return setError(r.message ?? `The version could not be ${pinned ? 'pinned' : 'unpinned'}.`);
    toast(pinned ? `Pinned “${version.name}”. It can’t be deleted until you unpin it.` : `Unpinned “${version.name}”.`, 'success');
  };

  const remove = async (version: SavedVersionInfo) => {
    const key = getState().snapshot?.workspaceKey;
    if (!key || busy) return;
    // A version saved with Git snapshots on leaves its snapshot in the project's version history when deleted (#1153).
    const inHistory = version.bytes === null;
    const yes = await confirmDialog({
      title: 'Delete saved version?',
      body: inHistory ? 'This saved version is removed from Saved versions.' : 'This saved version is deleted from the project.',
      subject: version.name,
      subjectKind: 'version',
      subjectNote: inHistory
        ? 'Its snapshot stays in the project’s version history'
        : version.bytes && !getState().snapshot?.versions?.sizesPending
          ? `Frees up to ${formatBytes(version.bytes)}`
          : undefined,
      details: [
        { kind: 'keep', text: 'Your site and its undo history stay as they are.' },
        { kind: 'final', text: 'A deleted version can’t be brought back.' }
      ],
      confirmLabel: 'Delete version',
      tone: 'danger',
      icon: 'delete'
    });
    // Read-only since the question was asked: nothing is deleted, and History's note, back in view, says why.
    if (!yes || getState().snapshot?.workspaceKey !== key || getState().snapshot?.readOnly) return;
    setBusy(true);
    const r = await api.project
      .deleteVersion(version.id, key)
      .catch((err: Error) => ({ ok: false, message: err.message, freed: undefined }));
    setBusy(false);
    if (getState().snapshot?.workspaceKey !== key) return;
    if (!r.ok) return setError(r.message ?? 'The version could not be deleted.');
    setOpen((o) => (o?.version.id === version.id ? null : o));
    toast(`Deleted “${version.name}”.${r.freed ? ` Freed up to ${formatBytes(r.freed)}.` : ''}`, 'info');
  };

  const r = open?.review;
  // How each file differs, line by line (#4620): afresh for each review shown, so nothing of one shows under another.
  const diffs =
    open && r && snap?.workspaceKey ? (
      <VersionDiffs
        key={`${snap.workspaceKey}:${open.version.id}:${r.revision}`}
        versionId={open.version.id}
        items={r.items}
        workspaceKey={snap.workspaceKey}
      />
    ) : null;
  // Only while the list still names it as the review does: a rename in flight would pair the old name with the new place.
  const reviewTwin =
    open && list.find((v) => v.id === open.version.id)?.name === open.version.name ? twins.get(open.version.id) : undefined;
  // The project moved on since the review was worked out (the AI, a guest, an edit elsewhere): it is worked out again,
  // so what it says, and whether Restore is offered, are for the site as it is.
  // While the AI works Restore waits anyway: the review is brought up to date once it has finished, not at every step.
  const revision = snap?.revision;
  const aiBusy = !!snap?.aiBusy;
  useEffect(() => {
    if (open?.review && revision !== undefined && revision > open.review.revision && !busy && !aiBusy)
      void review(open.version, null, true);
    // review() is recreated each render; the revisions say when to run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, open?.review?.revision, busy, aiBusy]);
  // A saved version holds the design too, which Content mode (#2403) never puts back.
  const contentMode = contentModeOn(snap?.state);
  // The site moved on since this review was worked out: Restore waits for the review to catch up, so what it says is what
  // restoring does.
  const stale = !!r && revision !== undefined && revision > r.revision;
  const canRestore = !!r && !r.problem && !r.unchanged && !blocked && !busy && !contentMode && !stale && !refreshFailed;
  // Back from pages to their review (#5897): once it is shown and up to date, scrolled where it was, with focus on the
  // View that opened them. While it is worked out again, or its tab is put away, its rows aren't there to go back to, so
  // it waits; anything the author does meanwhile, or another review, lets it go.
  const upToDate = !!r && !stale;
  useEffect(() => {
    if (viewing || !active || !returning.current || !upToDate) return;
    const frame = requestAnimationFrame(() => {
      const from = returning.current;
      settleReturn(null);
      const box = reviewScroll.current;
      if (!from || !box) return;
      box.scrollTop = from.top;
      const control = from.item
        ? box.querySelector<HTMLElement>(`li[data-item="${CSS.escape(from.item)}"] [data-testid="view-item"]`)
        : reviewViewButton.current;
      if (control && !control.hasAttribute('disabled')) quietFocus(control);
    });
    return () => cancelAnimationFrame(frame);
    // settleReturn only touches refs and the document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing, active, upToDate, r]);
  // A failure is said as one; a state that only holds things up (the AI working, read-only) is said as that.
  // Each keeps its own note: an earlier failure never takes the place of the reason the form is held now.
  const failure = error ?? info?.problem ?? null;
  // What it can put back one at a time, whether or not the whole of it can go back.
  const items = open && r && r.restorable.length > 0 && (
    <VersionItems
      items={r.restorable}
      restoring={restoringItem}
      held={!!blocked || busy || stale || !!refreshFailed}
      contentMode={contentMode}
      onRestore={(item) => void restoreItem(item)}
      viewHeld={busy}
      onView={(item) => item.view && view(open.version, { page: item.view, item: item.path })}
    />
  );
  const note = (
    <>
      {active && <BlockedStatus block={lock} lifted="You can save or restore a version now." />}
      {lock && <BlockedNote block={lock} live={false} />}
      {failure && (
        <HistoryNote tone="danger" icon={<CircleAlert aria-hidden="true" />}>
          {failure}
        </HistoryNote>
      )}
    </>
  );

  // Pages opened from this version's review, which is kept to go back to (#5897).
  const keptReview = !!viewing && open?.version.id === viewing.id;
  const footer = viewing ? (
    <>
      <button className="btn" onClick={() => back(viewing.id, 'view')} disabled={busy}>
        <ArrowLeft /> All saved versions
      </button>
      <span className="spacer" />
      {keptReview ? (
        <button className="btn btn-primary" data-testid="view-back-review" onClick={backToReview}>
          <ArrowLeft /> Back to review
        </button>
      ) : (
        // What restoring it would change comes first, as from its row: the review has the Restore. Its row's word is
        // used: a version the site already matches has nothing to restore (#4216).
        <button className="btn btn-primary" data-testid="view-restore" onClick={() => void review(viewing)} disabled={busy}>
          <ArchiveRestore /> {blocked || matching?.includes(viewing.id) ? 'Review…' : 'Restore…'}
        </button>
      )}
    </>
  ) : open ? (
    <>
      <button className="btn" onClick={() => (setError(null), back(open.version.id))} disabled={busy}>
        <ArrowLeft /> All saved versions
      </button>
      <span className="spacer" />
      <button className="btn" data-testid="review-view" ref={reviewViewButton} onClick={() => view(open.version)} disabled={busy}>
        <Eye /> View pages
      </button>
      <button
        className="btn btn-primary"
        data-testid="restore-version"
        aria-describedby={restoringNote && !r?.unchanged ? 'version-review-branch' : undefined}
        // The second click of a double-click on Restore… lands here once the review is quick to come: a restore
        // is only ever a click of its own.
        onClick={(e) => e.detail > 1 || void restore()}
        disabled={!canRestore}
      >
        {/* Waiting, not working, while one item goes back on its own: that item's row has the spinner. */}
        {busy && !restoringItem ? <Spinner decorative /> : <ArchiveRestore />} Restore this version
      </button>
    </>
  ) : (
    <>
      {list.length > 0 ? (
        <Tooltip
          state={`Saved versions share the images and fonts they have in common, so each is stored once.${info?.historyBytes ? ' Snapshots stay in the project’s version history when a version is deleted.' : ''}`}
          side="top"
        >
          <span className="history-foot-note">
            {info?.sizesPending
              ? `Measuring what ${plural(list.length, 'saved version uses', 'saved versions use')}…`
              : `${plural(list.length, 'saved version uses', 'saved versions use')} ${formatBytes(info?.bytes ?? 0)}`}
          </span>
        </Tooltip>
      ) : (
        !!info?.historyBytes && (
          <Tooltip state="Snapshots stay in the project’s version history when a version is deleted." side="top">
            <span className="history-foot-note">Version history uses {formatBytes(info.historyBytes)}</span>
          </Tooltip>
        )
      )}
      <span className="spacer" />
      <button className="btn" onClick={close} disabled={busy}>
        Close
      </button>
    </>
  );

  return (
    <>
      {active && foot && createPortal(footer, foot)}
      {/* Says a review is being worked out, then that it is ready: always here, so the change is announced. */}
      <span className="sr-only" role="status">
        {active ? reviewSaid : ''}
      </span>
      {viewing && (
        <SavedVersionView
          // Another project's or version's view starts afresh: nothing of one carries to the next.
          key={`${snap?.workspaceKey}:${viewing.id}`}
          version={list.find((v) => v.id === viewing.id) ?? viewing}
          twin={list.find((v) => v.id === viewing.id) ? twins.get(viewing.id) : undefined}
          active={active}
          heading={heading}
          note={note}
          page={viewPage?.version === viewing.id ? viewPage.page : null}
          onPage={(page) => setViewPage({ version: viewing.id, page })}
          size={viewSize?.version === viewing.id ? viewSize.size : null}
          onSize={(size) => setViewSize({ version: viewing.id, size })}
        />
      )}
      {open && (!viewing || keptReview) ? (
        // Kept, hidden, while pages opened from it are shown (#5897), so it is just as it was to go back to.
        <div
          className="history-scroll version-review"
          data-testid="version-review"
          data-span={versionSpan(canvasWidth || 1280)}
          ref={reviewScroll}
          // Its stylesheet lays it out, so the attribute alone wouldn't hide it.
          style={viewing ? { display: 'none' } : undefined}
        >
          <VersionHead
            version={open.version}
            twin={reviewTwin}
            heading={viewing ? keptHeading : heading}
            id="version-review"
            describedBy={restoringNote && !r?.unchanged ? 'version-review-when version-review-branch' : 'version-review-when'}
          />
          {/* Nothing to say of what restoring changes once the site already matches the version. */}
          {restoringNote && !r?.unchanged && (
            <HistoryNote id="version-review-branch" tone="info" icon={<GitBranch aria-hidden="true" />}>
              <span data-testid="version-review-branch">{restoringNote}</span>
            </HistoryNote>
          )}
          {note}
          {contentMode && <p className="muted">Restoring the whole version brings back its design too. {CONTENT_MODE_UNLOCK}</p>}
          {r && refreshFailed ? (
            <HistoryNote tone="danger" icon={<CircleAlert aria-hidden="true" />}>
              The site changed, and what restoring it would change now could not be worked out: {refreshFailed}{' '}
              {/* Out of date, Restore waits while it is tried again; up to date as far as the revision goes (a file put back),
                  the failure stays, and holds Restore, until the review has landed. */}
              <button
                type="button"
                className="link"
                onClick={() => {
                  if (stale) setRefreshFailed(null);
                  void review(open.version, null, true);
                }}
              >
                Try again
              </button>
            </HistoryNote>
          ) : stale && aiBusy ? (
            <p className="muted">The site has changed since this review. It updates once the AI finishes.</p>
          ) : !r || stale ? (
            <p className="version-loading">
              <Spinner decorative /> {r ? 'The site changed: updating what restoring it changes…' : 'Checking what restoring it changes…'}
            </p>
          ) : r.problem ? (
            <>
              <HistoryNote tone="danger" icon={<CircleAlert aria-hidden="true" />}>
                {r.problem}
              </HistoryNote>
              {items}
            </>
          ) : r.unchanged && r.others.length ? (
            // Only files a restore never copies differ (#1396): said so, rather than that the whole site matches.
            <>
              {othersOnly(r.others).map((line, i) => (
                <p key={line} className={i ? 'muted' : undefined}>
                  {line}
                </p>
              ))}
              {diffs}
            </>
          ) : r.unchanged ? (
            <p>Your site already matches this version.</p>
          ) : (
            // What the whole version changes, then what can go back on its own beside it (#5730): the scope is read
            // before any button, and the dialog keeps the size its pages had.
            <div className={`version-review-body${items ? ' with-items' : ''}`}>
              <div className="version-review-main">
                <VersionScope review={r} order={r.restorable.map((i) => i.title)} />
                {r.missing.length > 0 && (
                  <p className="muted">
                    {plural(r.missing.length, 'file was', 'files were')} missing when it was saved, so restoring can’t bring{' '}
                    {r.missing.length === 1 ? 'it' : 'them'} back: {r.missing.map(fileName).join(', ')}.
                  </p>
                )}
                {r.replaced.length > 0 ? (
                  <p className="muted">
                    Restoring this version saves your current work first as a version of its own. Undo takes back the pages and settings in
                    one step, but not the {plural(r.replaced.length, 'file', 'files')} it replaces: restore that saved work to get{' '}
                    {r.replaced.length === 1 ? 'it' : 'them'} back.
                  </p>
                ) : (
                  <p className="muted">
                    Your current work is saved as a version of its own first, and Undo takes back the restore in one step.
                  </p>
                )}
                {diffs}
              </div>
              {items}
            </div>
          )}
        </div>
      ) : viewing ? null : (
        <>
          <div className={`history-pinned${scrolled ? ' scrolled' : ''}`}>
            {note}
            {info?.problem ? (
              <p className="history-intro">Your recent edits are still under Changes.</p>
            ) : (
              <p className="history-intro">
                Save the site as it is now, to come back to later.
                {movedOn && ' No saved version holds it as it is now.'}
              </p>
            )}
            {savingNote && (
              <HistoryNote id="version-save-branch" tone="info" icon={<GitBranch aria-hidden="true" />}>
                <span data-testid="version-save-branch">{savingNote}</span>
              </HistoryNote>
            )}
            {/* Saved versions are kept in the project's folder: whether anything is kept off this computer (#5514). */}
            {snap?.backup && !snap.backup.checking && (
              <div className="history-backup">
                <BackupStatusLine status={snap.backup} held={busy} onOpenSettings={() => setState({ modal: null })} />
                {snap.backup.automatic && (
                  <p className="field-hint" data-testid="versions-not-backed-up">
                    Saved versions aren’t in automatic backups. Each backup recovers only the project as it was when that backup was made.
                  </p>
                )}
              </div>
            )}
            <form className="version-save" hidden={!!info?.problem} onSubmit={(e) => void save(e)}>
              <input
                ref={nameField}
                className="input"
                aria-label="Version name"
                // Enter saves from here: the branch it saves is said with the field, as with the button.
                aria-describedby={savingNote ? 'version-save-branch' : undefined}
                data-autofocus={blocked || !openedHere ? undefined : true}
                placeholder="Name, such as “Approved by client”"
                maxLength={NAME_MAX}
                value={name}
                disabled={!!blocked || busy}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                className="btn btn-primary"
                type="submit"
                aria-describedby={savingNote ? 'version-save-branch' : undefined}
                disabled={!!blocked || busy || !name.trim()}
              >
                {busy && !renaming ? <Spinner decorative /> : <BookmarkPlus />} Save version
              </button>
            </form>
          </div>
          <div className="history-scroll" ref={scrollRef} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
            {/* Scrolls with the list: pinned, it would leave a short dialog no room for the versions. */}
            {(list.length > 1 || filtering) && (
              <div className="version-find">
                <div className="version-search">
                  <Search aria-hidden="true" />
                  <input
                    ref={searchField}
                    className="input"
                    type="search"
                    aria-label="Search saved versions by name"
                    placeholder="Search by name"
                    spellCheck={false}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && query && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuery('');
                      }
                    }}
                  />
                </div>
                <Segmented
                  label="Show saved versions"
                  value={filter}
                  onChange={setFilter}
                  options={VERSION_FILTERS.map((f) => ({ value: f.id, label: f.label }))}
                />
              </div>
            )}
            {sayGit && (
              <p className="history-intro versions-git" data-testid="versions-git">
                {gitOn
                  ? 'Git snapshots is on: versions you save go into SiteOrigin Studio’s own Git history inside this project, not the project’s .git.'
                  : 'Git snapshots is off: versions you save stay inside this project, without Git. Those marked “In Git” are in SiteOrigin Studio’s own Git history there, not the project’s .git.'}{' '}
                {/* A name still being saved keeps History open: leaving would lose it, and why, if it failed. */}
                <button
                  type="button"
                  className="link-btn"
                  aria-disabled={busy || savingName || undefined}
                  onClick={() => !busy && !savingName && setState({ modal: { kind: 'settings', tab: 'general', focus: 'git-snapshots' } })}
                >
                  Git snapshots setting
                </button>
              </p>
            )}
            {list.length === 0 ? (
              // When the list could not be read, its note says so: an empty list here would read as "none saved".
              !info?.problem && (
                <div className="empty-insp history-empty">
                  <Bookmark />
                  <span>No saved versions yet.</span>
                </div>
              )
            ) : shown.length === 0 ? (
              <div className="empty-insp history-empty" role="status">
                <Search />
                <span>No saved versions match.</span>
                <button type="button" className="btn btn-sm" onClick={() => (setQuery(''), setFilter('all'), searchField.current?.focus())}>
                  Clear filters
                </button>
              </div>
            ) : (
              <ol ref={listRef} className="history-list versions-list" aria-label="Saved versions">
                {shown.map((v) => {
                  const editing = renaming?.id === v.id;
                  const twin = twins.get(v.id);
                  // Versions sharing a name get the second and their place among them, in the row and in every action's name.
                  const who = twin ? `“${v.name}” (saved ${twin.precise}, ${twin.place})` : `“${v.name}”`;
                  // The site is this version as it is now: there is nothing to restore, only its review to see.
                  const current = !!matching?.includes(v.id);
                  const isLive = live?.id === v.id;
                  const marks = current || isLive ? `version-marks-${v.id}` : undefined;
                  return (
                    <li key={v.id} data-version={v.id} className={editing ? 'renaming' : undefined}>
                      {v.auto ? <ArchiveRestore aria-hidden="true" /> : <Bookmark aria-hidden="true" />}
                      <span className="grow version-text">
                        {editing ? (
                          <input
                            className="input version-rename"
                            aria-label={`New name for ${who}`}
                            autoFocus
                            maxLength={NAME_MAX}
                            value={renaming.name}
                            readOnly={savingName}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => setRenaming({ id: v.id, name: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                renameSettled.current = true;
                                void rename(v, renaming.name, true);
                              } else if (e.key === 'Escape') {
                                // Escape leaves the name as it was; the dialog stays open.
                                e.preventDefault();
                                e.stopPropagation();
                                renameSettled.current = true;
                                setRenaming(null);
                                setError(null);
                                focusRow(v.id, 'rename');
                              }
                            }}
                            onBlur={() => !renameSettled.current && ((renameSettled.current = true), void rename(v, renaming.name, false))}
                          />
                        ) : (
                          <Tooltip label={v.name} skip={untruncated}>
                            <span className="version-name">{v.name}</span>
                          </Tooltip>
                        )}
                        {marks && (
                          // Said in words, as part of the row and of its Restore button's description.
                          <span className="version-marks" id={marks}>
                            {current && (
                              <span className="version-mark current" data-testid="version-current">
                                <CircleCheck aria-hidden="true" /> Matches your site
                              </span>
                            )}
                            {isLive && (
                              <span className="version-mark live" data-testid="version-live">
                                <Globe aria-hidden="true" /> {live.by === 'git' ? 'Last published to Git' : `Live on ${live.site}`}
                              </span>
                            )}
                          </span>
                        )}
                        <Tooltip label={fullWhen(v.time)}>
                          <small>
                            {/* The facts hold commas of their own (“Today, 2:34 PM”), so they are laid out apart. */}
                            <Facts>
                              {/* A version that can't be restored whole says so first, as a warning. */}
                              {v.missing.length ? (
                                <span className="badge amber">{`${plural(v.missing.length, 'file', 'files')} missing`}</span>
                              ) : (
                                ''
                              )}
                              {v.pinned && (
                                <span className="version-pinned">
                                  <Pin aria-hidden="true" /> Pinned
                                </span>
                              )}
                              {v.recovered && `Opened from the backup made ${savedAt(v.recovered)}`}
                              {v.restored ? 'Saved automatically after a restore' : v.auto ? 'Saved automatically' : ''}
                              {/* Versions sharing a name are told apart by the second each was saved. */}
                              {twin ? savedAt(v.time).replace(/\d{1,2}:\d{2}(\s?[AP]M)?$/i, twin.precise) : savedAt(v.time)}
                              {plural(v.pages, 'page', 'pages')}
                              {inGit(v) ? 'In Git' : ''}
                              {twin ? twin.place : ''}
                            </Facts>
                          </small>
                        </Tooltip>
                      </span>
                      <button
                        className="btn btn-sm"
                        data-row-action="view"
                        aria-label={`View ${who} as it was saved`}
                        onClick={() => view(v)}
                        disabled={busy}
                      >
                        View
                      </button>
                      {/* While restoring is held, what the button opens is a review: it says so. */}
                      <button
                        className="btn btn-sm"
                        data-row-action="restore"
                        aria-label={`${blocked || current ? 'Review' : 'Restore'} ${who}…`}
                        aria-describedby={marks}
                        onClick={() => void review(v)}
                        disabled={busy}
                      >
                        {blocked || current ? 'Review…' : 'Restore…'}
                      </button>
                      <span className="version-tools">
                        {editing ? (
                          <Tooltip label="Save name">
                            <button
                              className="icon-btn md version-rename-save"
                              aria-label="Save name"
                              // Pressed, not clicked: the field keeps focus, so its blur doesn't save first.
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => ((renameSettled.current = true), void rename(v, renaming.name, true))}
                              disabled={busy || savingName}
                            >
                              <Check />
                            </button>
                          </Tooltip>
                        ) : (
                          <Tooltip label="Rename" state={listBlocked ? `Can’t rename: ${listBlocked}` : undefined}>
                            <button
                              className="icon-btn md"
                              data-row-action="rename"
                              aria-label={`Rename ${who}`}
                              aria-disabled={!!listBlocked || undefined}
                              onClick={() =>
                                !listBlocked &&
                                !busy &&
                                ((renameSettled.current = false), setError(null), setRenaming({ id: v.id, name: v.name }))
                              }
                              disabled={busy}
                            >
                              <Pencil />
                            </button>
                          </Tooltip>
                        )}
                        <Tooltip
                          label={v.pinned ? 'Unpin' : 'Pin'}
                          state={
                            listBlocked
                              ? `Can’t ${v.pinned ? 'unpin' : 'pin'}: ${listBlocked}`
                              : v.pinned
                                ? undefined
                                : 'Protects it from deletion'
                          }
                        >
                          <button
                            className="icon-btn md"
                            data-row-action="pin"
                            aria-label={`${v.pinned ? 'Unpin' : 'Pin'} ${who}`}
                            aria-disabled={!!listBlocked || undefined}
                            onClick={() => !listBlocked && void pin(v)}
                            disabled={busy}
                          >
                            {v.pinned ? <PinOff /> : <Pin />}
                          </button>
                        </Tooltip>
                        <Tooltip
                          label="Delete"
                          state={listBlocked ? `Can’t delete: ${listBlocked}` : v.pinned ? 'Unpin it to delete it' : undefined}
                        >
                          <button
                            className="icon-btn md"
                            aria-label={`Delete ${who}`}
                            aria-disabled={!!listBlocked || !!v.pinned || undefined}
                            onClick={() => !listBlocked && !v.pinned && void remove(v)}
                            disabled={busy}
                          >
                            <Trash2 />
                          </button>
                        </Tooltip>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </>
      )}
    </>
  );
}

/** What a review item is now, as its row's badge says it: gone from the site since the version, or different. */
function itemStatus(item: VersionRestoreItem): string {
  if (item.status === 'changed') return 'Changed';
  return item.kind === 'media' ? 'Missing' : 'Deleted';
}

/** Where a review item is, in words: a page at its address, an entry in its collection, a file in its folder. */
function itemPlace(item: VersionRestoreItem): string {
  // Renamed since: the one it replaces is named as the site has it now.
  const now = item.titleNow ? `, now called “${item.titleNow}”` : '';
  if (item.kind === 'page') return `Page at ${item.detail}${now}`;
  if (item.kind === 'entry') return `Entry in ${item.detail}${now}`;
  return item.detail ? `File in ${item.detail}` : 'File';
}

/**
 * The pages, entries and media files a saved version's review can put back one at a time (#4619), each with its own
 * Restore beside Restore this version: everything else stays as it is now. A row whose item can't go back on its own,
 * or whose design Content mode protects, says why and offers nothing. A page or entry the version has a page for can
 * be looked at first as the version has it (#5897), with View: that changes nothing, so only a restore under way holds it.
 */
function VersionItems({
  items,
  restoring,
  held,
  contentMode,
  onRestore,
  viewHeld,
  onView
}: {
  items: VersionRestoreItem[];
  restoring: string | null;
  held: boolean;
  contentMode: boolean;
  onRestore: (item: VersionRestoreItem) => void;
  viewHeld: boolean;
  onView: (item: VersionRestoreItem) => void;
}) {
  return (
    <section className="version-items" aria-labelledby="version-items-heading" data-testid="version-items">
      <h4 id="version-items-heading">Restore one at a time</h4>
      <p className="muted">Puts back one item as this version has it, and leaves the rest of your site as it is.</p>
      <ul>
        {items.map((item, i) => {
          const why = item.problem ?? (contentMode && item.design ? `Part of the site’s design. ${CONTENT_MODE_UNLOCK}` : null);
          const name = item.kind === 'media' ? `file ${item.title}` : `${item.kind} “${item.title}”`;
          // Where it is, and why it can't go back, read with its button: two files of one name are told apart.
          const id = `version-item-${i}`;
          return (
            <li key={item.path} data-item={item.path}>
              <div className="version-item-text">
                <span className="version-item-name">
                  <span className={`badge${item.status === 'back' ? ' amber' : ''}`}>{itemStatus(item)}</span>
                  <span className="version-item-title">{item.title}</span>
                </span>
                <span id={`${id}-place`} className="version-item-place muted">
                  {itemPlace(item)}
                </span>
                {why && (
                  <span id={`${id}-why`} className="version-item-why muted">
                    {why}
                  </span>
                )}
              </div>
              <span className="version-item-actions">
                {item.view && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="view-item"
                    aria-label={`View ${name} as saved`}
                    aria-describedby={`${id}-place`}
                    disabled={viewHeld}
                    onClick={() => onView(item)}
                  >
                    View
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="restore-item"
                  aria-label={`Restore ${name}`}
                  aria-describedby={why ? `${id}-place ${id}-why` : `${id}-place`}
                  disabled={held || !!why}
                  onClick={() => onRestore(item)}
                >
                  {/* The whole version's Restore carries the glyph: one at a time, the word is enough. */}
                  {restoring === item.path && <Spinner decorative />} Restore
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What a scope group is, as its badge says it: what restoring does to the things it names. */
const SCOPE_VERB: Record<ScopeGroup['change'], string> = { gone: 'Removes', changed: 'Changes', back: 'Brings back' };

/**
 * What restoring a whole version changes, to be judged at a glance (#5730): each kind of change a row of its own, led by
 * its word and its count, with every page, entry or collection named beneath it (removals first, since they are what
 * a restore loses), then what changes across the site. `order`: the titles in the order the review's own rows have
 * them, so a page is in the same place in both.
 */
function VersionScope({ review, order }: { review: VersionReview; order: string[] }) {
  const { groups, site } = reviewScope(review);
  const at = (t: string) => {
    const i = order.indexOf(t);
    return i < 0 ? order.length : i;
  };
  return (
    <section className="version-scope" aria-labelledby="version-scope-heading" data-testid="version-scope">
      <h4 id="version-scope-heading">What restoring this version changes</h4>
      <ul className="version-scope-rows">
        {groups.map((g) => (
          <li key={`${g.change}:${g.count}`} className={`version-scope-row ${g.change}`}>
            <span className="version-scope-what">
              <span className={`badge${g.change === 'gone' ? ' amber' : ''}`}>{SCOPE_VERB[g.change]}</span>
              <strong className="version-scope-count">{g.count}</strong>
            </span>
            <ul className="version-scope-names" aria-label={`${SCOPE_VERB[g.change]} ${g.count}`}>
              {[...g.names]
                .sort((a, b) => at(a) - at(b))
                .map((name, i) => (
                  <li key={`${name}:${i}`}>
                    <bdi>{name}</bdi>
                  </li>
                ))}
            </ul>
          </li>
        ))}
        {site.length > 0 && (
          <li className="version-scope-row site">
            <span className="version-scope-label">Across the site</span>
            <ul className="version-scope-lines">
              {site.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </li>
        )}
      </ul>
    </section>
  );
}

/** What a review says aloud once it is ready: its scope in a sentence, so it is heard before any button. */
function reviewSummary(r: VersionReview): string {
  if (r.problem) return 'Review ready.';
  if (r.unchanged)
    return r.others.length
      ? `Review ready: your pages, settings and media already match this version. ${plural(r.others.length, 'other file differs', 'other files differ')}, and restoring doesn’t copy ${r.others.length === 1 ? 'it' : 'them'}.`
      : 'Review ready: your site already matches this version.';
  const { groups, site } = reviewScope(r);
  const parts = groups.map((g) => `${SCOPE_VERB[g.change].toLowerCase()} ${g.count}`);
  // Each site-wide line up to its colon: “changes site settings”, not the list of what they are.
  parts.push(...site.map((line) => line.charAt(0).toLowerCase() + line.slice(1).replace(/:.*$/, '')));
  if (!parts.length) return 'Review ready.';
  const said = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `Review ready: restoring it ${said}.`;
}
