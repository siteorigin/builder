import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  CircleAlert,
  CloudDownload,
  Copy,
  CopyCheck,
  FileArchive,
  FolderOpen,
  Globe,
  Import,
  Info,
  LayoutTemplate,
  ShieldAlert,
  TriangleAlert
} from 'lucide-react';
import type {
  DifferentProject,
  Downloading,
  DuplicateProjectResult,
  ProgressEvent,
  ProjectTrustSummary,
  SiteDiscovery,
  TrustRequest,
  Unpacking,
  WebsiteTools,
  WebsiteStart,
  WordPressStart
} from '@shared/api';
import { newId } from '@shared/ids';
import { trustSummaryText } from '@shared/trust-summary';
import { MAX_COPY_NAME, projectDisplayName, projectFolderName, redesignFolderName } from '@shared/project-name';
import { findTheme } from '@catalogue/index';
import { starterTakesSamples, type StarterId } from '@catalogue/starter-options';
import type { ThemeInstallProgress } from '@catalogue/theme-catalogue';
import { isImeComposing } from '../lib/ime';
import type { RedesignRequest } from '../lib/redesign';
import { endEditingHold, settleEdits } from '../lib/leave';
import { afterEditsSettle } from '../lib/pending';
import { api, errorText, getState, memoryRelease, setState, toast, useStore } from '../store';
import { damagedReply, reopenRepaired } from '../lib/damaged-project';
import { savedAt } from '../lib/versions';
import { loadEditor } from '../lib/editor-module';
import { Field, Modal, Spinner, SwitchRow } from './ui';
import { DisclosureMark } from './Disclosure';
import { perfMark, perfMarkAtCommit } from '../lib/perf';
import { importOnceOpen, importPlatformOnceOpen } from '../lib/wordpress-start-pending';
import type { ImportPlatformId } from '@shared/import-routes';
import { createFromCatalogue, downloadBlockedText, type CatalogueProjectRun } from '../lib/catalogue-project';
import { formatBytes } from '../lib/storage';
import { designDownloadsFirst, designKey, designSteps, type Design, type DesignTheme } from '../lib/design-gallery';
import {
  DesignGallery,
  DesignPreview,
  DesignSummary,
  DownloadBlocked,
  focusGallery,
  galleryStart,
  scrollingAncestor,
  THEME_SHELL,
  type PreviewPlace
} from './DesignGallery';
import { useGallerySort } from '../lib/design-gallery-sort';
import { useDesignGrid } from './DesignGrid';
import { DesignShortlist, SaveDesignButton } from './DesignShortlist';
import { useDesignGallery, type ChosenDesign } from '../lib/design-gallery-state';
import { newDesignKeys } from '../lib/design-order';
import { useSeenDesigns } from '../lib/design-seen';
import {
  designToSave,
  removeSavedDesign,
  saveDesign,
  savedKey,
  useSavedDesigns,
  type OfferedDesign,
  type SavedDesign
} from '../lib/design-shortlist';
import { addStarterRefusal, useRefusedStarters } from '../lib/starter-refusals';
import './ProjectDialogs.css';

/*
 * New project, Duplicate project and Trust this project, shown over Welcome or over the open project. Either way the
 * project behind stays open (its page and selection as they were) until the new one has opened: cancelling, or a new
 * project that cannot be made or opened, leaves the author where they were (#80).
 */

/** npm's own output is for the log. Lines written for people start with a capital and don't name it. */
const isPlainDetail = (d?: string) => !!d && /^[A-Z]/.test(d) && !/\bnpm\b/i.test(d);

/** A control about to disable itself hands focus to its dialog, so Tab and Escape still belong to the dialog. */
const keepFocusInDialog = (from: Element | null) => from?.closest<HTMLElement>('.modal')?.focus();

/** Minutes and seconds since `since`, once a wait is long enough to be worth counting; null before that. */
function useElapsed(since: number | null, after = 5000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [since]);
  if (since === null || now - since < after) return null;
  const s = Math.floor((now - since) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A path's style is read from its root, so a POSIX folder name that happens to hold a backslash stays POSIX. */
const isWindowsPath = (p: string) => /^([A-Za-z]:\\|\\\\)/.test(p);

/**
 * A folder path as one selectable readout: the folders it sits in are quiet, the folder it names in full ink. The
 * whole path is always shown (a shortened one hides whose home folder it is), and it may break after any separator.
 * `pending` stands in for the folder's own name until there is one.
 */
export function PathReadout({ path, pending, id, className = '' }: { path: string; pending?: string; id?: string; className?: string }) {
  const sep = isWindowsPath(path) ? '\\' : '/';
  const parts = path.split(sep);
  if (pending && parts[parts.length - 1] !== '') parts.push('');
  const leaf = parts.pop() ?? '';
  return (
    <div id={id} className={`path-readout ${className}`.trim()}>
      <FolderOpen aria-hidden="true" />
      {/* A path reads left to right whichever way the editor does (#4564). */}
      <span className="path-text" dir="ltr">
        {parts.map((p, i) => (
          <Fragment key={i}>
            <span className="path-parent">
              {p}
              {sep}
            </span>
            <wbr />
          </Fragment>
        ))}
        {leaf ? (
          <span className="path-leaf">{leaf}</span>
        ) : pending ? (
          <span className="path-pending" aria-hidden="true">
            {pending}
          </span>
        ) : null}
      </span>
    </div>
  );
}

// ---------- Trust ----------

/**
 * Why the project is asked about, which is what differs from one prompt to the next, so it is worth reading. A change
 * to a project trusted here before is the reason to pause, so the warning itself says it, and nothing is repeated here.
 */
const TRUST_REASON: Record<TrustRequest['reason'], string> = {
  new: 'SiteOrigin Studio hasn’t opened this project from this folder before. It may have come from another computer, or been moved or copied here.',
  changed: '',
  unpacked: 'It was just unpacked from a ZIP file into a new folder, so SiteOrigin Studio asks before running anything in it.'
};

/**
 * Ask before running a project's own website tools; Trust and open records the trust, then opens it. What trusting
 * allows comes first, with the safe choice beside it, then exactly which project, then why it is asked now.
 * `project.replaces`: the missing recent entry the project was chosen for, which it takes over once open (#217);
 * `project.separately`: its ID, when it is another project the author chose to open all the same (#6371).
 */
export function TrustProjectModal({
  project,
  onReopen,
  onClose
}: {
  project: TrustRequest & { replaces?: string; separately?: string };
  /** Opens it again as the screen opens projects, once it is restored from a saved version. */
  onReopen: (dir: string) => void;
  onClose: () => void;
}) {
  const [since, setSince] = useState<number | null>(null);
  const trusting = since !== null;
  const elapsed = useElapsed(since);
  // The project open behind the dialog, if any, when it was asked.
  const askedIn = useStore((s) => s.snapshot?.workspaceKey);
  return (
    <Modal
      title="Trust this project?"
      describedBy="trust-body"
      icon={<ShieldAlert />}
      onClose={onClose}
      busy={trusting}
      footer={
        <>
          {/* In the footer, so the dialog and its buttons hold still at the moment of commitment. */}
          <span className="foot-note" role="status">
            {trusting ? (
              <>
                <Spinner decorative />
                <span className="ellipsis">Opening {project.name}…</span>
                {elapsed && (
                  <span className="elapsed" aria-hidden="true">
                    {elapsed}
                  </span>
                )}
              </>
            ) : null}
          </span>
          <button className="btn" data-autofocus disabled={trusting} onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={trusting}
            onClick={(e) =>
              void (async () => {
                keepFocusInDialog(e.currentTarget);
                setSince(Date.now());
                memoryRelease.forgone();
                // Trusted by now, a project restored from a saved version opens straight away (#3837).
                const sayDamaged = damagedReply(askedIn, onReopen, {
                  replaces: project.replaces,
                  separately: project.separately,
                  page: project.page
                });
                try {
                  // A siteorigin:// link's page (#4578) is shown once the project is open, as without the prompt.
                  const opts = {
                    ...(project.replaces ? { replaces: project.replaces } : {}),
                    ...(project.projectId ? { projectId: project.projectId } : {}),
                    ...(project.page ? { page: project.page } : {})
                  };
                  const r = await api.projects.trustAndOpen(project.dir, Object.keys(opts).length ? opts : undefined);
                  if (!r.ok) {
                    // The project behind the dialog, if any, is still open and takes input again.
                    endEditingHold();
                    if (r.damaged) sayDamaged(r.damaged);
                    else if (r.message) toast(r.message, 'error');
                  }
                } catch (e) {
                  endEditingHold();
                  toast(`Could not open the project: ${errorText(e)}`, 'error');
                } finally {
                  setSince(null);
                  onClose();
                }
              })()
            }
          >
            Trust and open
          </button>
        </>
      }
    >
      <div id="trust-body" className="trust-body">
        <div className="trust-risk">
          <TriangleAlert aria-hidden="true" />
          <p>
            <strong>Trust and open lets this project run code on your computer</strong> to build its preview.{' '}
            {project.reason === 'changed'
              ? 'The files that build its preview have changed since you last trusted this folder. If you weren’t expecting that, choose Cancel: nothing is opened or changed.'
              : project.reason === 'unpacked'
                ? 'If you’re not sure where it came from, choose Cancel: nothing runs, and the unpacked folder stays where it is.'
                : 'If you’re not sure where it came from, choose Cancel: nothing is opened or changed.'}
          </p>
        </div>
        <div className="trust-project">
          <div className="trust-name">{project.name}</div>
          {/* The exact path: shortened, folders in two people's home folders would look the same. */}
          <span className="sr-only">Project folder:</span>
          <PathReadout path={project.dir} className="trust-path" />
        </div>
        {project.summary && <TrustSummary summary={project.summary} />}
        <p className="trust-why">
          {TRUST_REASON[project.reason] && `${TRUST_REASON[project.reason]} `}If you trust it, SiteOrigin Studio won’t ask again for this
          folder unless its setup files change.
        </p>
      </div>
    </Modal>
  );
}

/**
 * The project chosen with Find folder… is not the one looked for (#6371). Nothing has been opened: each is named with its
 * folder, since two clients' projects can share a name and a folder name, and the search goes on unless the author
 * chooses to open this one, beside the missing entry.
 */
export function DifferentProjectModal({
  found,
  onLookAgain,
  onOpen,
  onClose
}: {
  found: DifferentProject;
  onLookAgain: () => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { looking } = found;
  return (
    <Modal
      title="This is a different project"
      describedBy="different-said"
      icon={<TriangleAlert />}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" onClick={onOpen}>
            Open this project
          </button>
          <button className="btn btn-primary" data-autofocus onClick={onLookAgain}>
            Keep looking…
          </button>
        </>
      }
    >
      <div className="trust-body different-body">
        <p id="different-said">
          {found.name === looking.name
            ? `The folder you chose holds another project that is also called ${found.name}. It is not the one you are looking for, so it was not opened.`
            : `The folder you chose holds ${found.name}, not ${looking.name}, so it was not opened.`}
        </p>
        <section className="trust-project" aria-labelledby="different-looking">
          <h3 id="different-looking">Looking for</h3>
          <div className="trust-name">{looking.name}</div>
          <span className="sr-only">Last in this folder:</span>
          <PathReadout path={looking.dir} className="trust-path" />
        </section>
        <section className="trust-project" aria-labelledby="different-chosen">
          <h3 id="different-chosen">You chose</h3>
          <div className="trust-name">{found.name}</div>
          <span className="sr-only">Project folder:</span>
          <PathReadout path={found.dir} className="trust-path" />
        </section>
        {/* Another project put in the missing one's own old folder takes its place on the list, which is by folder. */}
        <p className="trust-why">
          {looking.here
            ? `If you open this project, it takes the place of the ${looking.name} you are looking for in Recent projects, which lists each folder once.`
            : `If you open this project, the ${looking.name} you are looking for stays in Recent projects, so you can find its folder later.`}
        </p>
      </div>
    </Modal>
  );
}

/**
 * What the project holds (#2406), read before it is trusted: its pages, then the code of its own it brings, or that it
 * brings none. Facts for the choice, under the warning, which stays as it is.
 */
function TrustSummary({ summary }: { summary: ProjectTrustSummary }) {
  const text = trustSummaryText(summary);
  return (
    <section className="trust-summary" aria-labelledby="trust-summary-title">
      <h3 id="trust-summary-title">What’s in it</h3>
      {text.pages && <p>{text.pages}</p>}
      {text.code.length > 0 && (
        <>
          <p>Code of its own:</p>
          <ul>
            {text.code.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      {text.none && <p>{text.none}</p>}
      {text.other.map((line) => (
        <p key={line}>{line}.</p>
      ))}
      {text.partial && <p className="trust-summary-partial">{text.partial}</p>}
    </section>
  );
}

// ---------- Sites in a folder ----------

/** Where a site found in a folder is, inside that folder ("clients/bakery"); its full path when it is not inside it. */
export function siteWithin(folder: string, dir: string): string {
  const sep = isWindowsPath(folder) ? '\\' : '/';
  const base = folder.endsWith(sep) ? folder : folder + sep;
  return dir.startsWith(base) && dir.length > base.length ? dir.slice(base.length) : dir;
}

/**
 * The projects and plain websites found inside a folder that was dropped on the window, handed to the app or chosen
 * with Open project… (#4563), to choose one from: a project opens as Open project… opens one, and a website starts a
 * new project from it (#4562). When only part of the folder could be looked through, the list says so. `onChoose` is
 * given the chosen site's folder, which is opened as a drop of that folder is; Cancel opens nothing.
 */
export function SitePickerModal({
  sites,
  onChoose,
  onClose
}: {
  sites: SiteDiscovery;
  onChoose: (dir: string) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(sites.found[0]?.dir ?? '');
  const site = sites.found.find((s) => s.dir === chosen) ?? null;
  const projects = sites.found.filter((s) => s.kind === 'project').length;
  const websites = sites.found.length - projects;
  const holds = [
    projects ? `${projects} ${projects === 1 ? 'project' : 'projects'}` : '',
    websites ? `${websites} ${websites === 1 ? 'website' : 'websites'}` : ''
  ]
    .filter(Boolean)
    .join(' and ');
  const choose = () => {
    if (!site) return;
    onClose();
    onChoose(site.dir);
  };
  return (
    <Modal
      title="Choose a site to open"
      describedBy="sites-intro"
      icon={<FolderOpen />}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!site} onClick={choose}>
            {site?.kind === 'website' ? 'Start a project from it' : 'Open'}
          </button>
        </>
      }
    >
      <div className="sites-body">
        <p id="sites-intro">
          {sites.partial ? `This folder holds at least ${holds}.` : `This folder holds ${holds}.`} A project opens as it is. A website
          starts a new project with its pages imported, and its folder is left as it is.
        </p>
        <span className="sr-only">Folder:</span>
        <PathReadout path={sites.folder} />
        <fieldset className="sites-list-wrap">
          <legend className="sr-only">Sites in this folder</legend>
          <div className="sites-list">
            {sites.found.map((s) => (
              <label key={s.dir} className="sites-item" onDoubleClick={() => (setChosen(s.dir), onClose(), onChoose(s.dir))}>
                <input
                  type="radio"
                  name="found-site"
                  value={s.dir}
                  checked={s.dir === chosen}
                  data-autofocus={s.dir === chosen ? '' : undefined}
                  onChange={() => setChosen(s.dir)}
                />
                <span className="sites-item-text">
                  <span className="sites-item-name">{s.name}</span>
                  <span className="sites-item-path" dir="ltr">
                    {siteWithin(sites.folder, s.dir)}
                  </span>
                </span>
                <span className="badge">{s.kind === 'project' ? 'Project' : 'Website'}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {sites.partial && (
          <p className="sites-partial" role="note">
            Not all of this folder could be looked through: it holds a great deal, or some of it couldn’t be read. If the site you want
            isn’t listed, drop or choose its own folder.
          </p>
        )}
      </div>
    </Modal>
  );
}

// ---------- Damaged ----------

/**
 * A project not opened because one of its files is damaged (#2151): which file and why, where the project is, and what
 * can be done. Show in folder leaves the dialog up, so the entry can still be removed once the file has been looked at.
 * The saved versions it holds that can be read are listed, newest first and the newest chosen, to restore it from (#3837):
 * its own files are kept aside in .siteorigin/recovery, then it opens as the request that found it damaged opens
 * projects. A version that can't be restored after all is said here, with the others still to choose from. Focus starts
 * on the chosen version, never on Restore, so a key still held from opening the project restores nothing.
 */
export function DamagedProjectModal() {
  const project = useStore((s) => s.damagedProject);
  const [chosen, setChosen] = useState<{ for: object; id: string } | null>(null);
  // The reply being restored: another project's dialog shown meanwhile is not busy with it.
  const [restoringFor, setRestoringFor] = useState<object | null>(null);
  const busy = useRef<object | null>(null);
  const [problem, setProblem] = useState<{ for: object; message: string } | null>(null);
  if (!project) return null;
  const restoring = restoringFor === project;
  const versions = project.versions ?? [];
  // What was chosen or went wrong belongs to the reply it was chosen in: another project's dialog starts afresh.
  const selected = chosen?.for === project && versions.some((v) => v.id === chosen.id) ? chosen.id : versions[0]?.id;
  const failed = problem?.for === project ? problem.message : null;
  const onClose = () => {
    if (!restoring) setState({ damagedProject: null });
  };
  const remove = async (dir: string) => {
    try {
      await api.projects.removeRecent(dir);
    } catch (e) {
      toast(`Could not remove the project from Recent projects: ${errorText(e)}`, 'error');
      return;
    }
    // Only this dialog, and not while it restores: another project's may have taken its place while the list was saved.
    if (getState().damagedProject === project && busy.current !== project) setState({ damagedProject: null });
    setState({ removedRecent: { dir } });
    toast('The project was removed from Recent projects. Its folder is untouched.');
  };
  const restore = async () => {
    if (!selected || busy.current) return;
    busy.current = project;
    setRestoringFor(project);
    setProblem(null);
    let r: Awaited<ReturnType<typeof api.projects.repair>>;
    try {
      r = await api.projects.repair(project.dir, selected);
    } catch (e) {
      r = { ok: false, message: `The saved version could not be restored: ${errorText(e)}` };
    } finally {
      busy.current = null;
      setRestoringFor(null);
    }
    if (!r.ok) {
      setProblem({ for: project, message: r.message });
      return;
    }
    const kept = `Restored “${r.name}”. The project’s files as they were${r.retried ? ' before the first attempt' : ''} are kept in ${r.archive}.`;
    // Another project's dialog has taken this one's place: that request stands, and this project waits to be opened.
    if (getState().damagedProject !== project) return toast(`${kept} Open it from Recent projects.`);
    setState({ damagedProject: null });
    toast(kept);
    // The editor that asked went with the project it closed, or the open asked for did: Welcome's own open takes over, trust prompt and all.
    if (r.closed || (project.retry && getState().screen === 'welcome'))
      setState({ repairedOpen: { dir: project.dir, retry: project.retry } });
    else (project.reopen ?? reopenRepaired)(project.dir);
  };
  return (
    <Modal
      title="Couldn’t open project"
      describedBy="damaged-reason"
      icon={<CircleAlert />}
      onClose={onClose}
      footer={
        <>
          {project.recent !== undefined && (
            <button className="btn damaged-remove" disabled={restoring} onClick={() => void remove(project.recent!)}>
              Remove from Recent projects
            </button>
          )}
          <button className="btn" disabled={restoring} onClick={onClose}>
            Close
          </button>
          <button
            className={versions.length ? 'btn' : 'btn btn-primary'}
            data-autofocus={versions.length ? undefined : ''}
            onClick={() => void api.projects.reveal(project.reveal)}
          >
            Show in folder
          </button>
          {versions.length > 0 && (
            <button className="btn btn-primary" disabled={restoringFor !== null || !selected} onClick={() => void restore()}>
              {restoring && <Spinner decorative />}
              {restoring ? 'Restoring…' : 'Restore and open'}
            </button>
          )}
        </>
      }
    >
      <div id="damaged-body" className="damaged-body">
        <p id="damaged-reason">{project.reason}</p>
        <span className="sr-only">Project folder:</span>
        <PathReadout path={project.dir} />
        {versions.length > 0 ? (
          <fieldset className="damaged-versions" disabled={restoring}>
            <legend>Restore a saved version</legend>
            <p className="damaged-help">
              These saved versions of the project can be read. Restoring one keeps the project’s files as they are now in
              .siteorigin/recovery, then opens it.
            </p>
            <div className="damaged-version-list">
              {versions.map((v) => (
                <label key={v.id} className="damaged-version">
                  <input
                    type="radio"
                    name="damaged-version"
                    value={v.id}
                    checked={v.id === selected}
                    data-autofocus={v.id === selected ? '' : undefined}
                    onChange={() => setChosen({ for: project, id: v.id })}
                  />
                  <span className="damaged-version-name">{v.name}</span>
                  <span className="damaged-version-time">{savedAt(v.time)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="damaged-help">
            No saved version of this project can be read. Restore the affected project files from a backup or an earlier copy, then open the
            project again.
          </p>
        )}
        {failed && (
          <p className="field-error" role="alert">
            {failed}
          </p>
        )}
      </div>
    </Modal>
  );
}

// ---------- Duplicate ----------

/** The folder a path sits in, in the path's own style ("/Users/ana/Sites" for "/Users/ana/Sites/storefront"). */
function parentFolder(path: string): string {
  const sep = isWindowsPath(path) ? '\\' : '/';
  const trimmed = path.length > 1 && path.endsWith(sep) ? path.slice(0, -1) : path;
  const at = trimmed.lastIndexOf(sep);
  if (at < 0) return trimmed;
  // The root keeps its separator ("/", "C:\\").
  return at === 0 || (sep === '\\' && at === 2 && trimmed[1] === ':') ? trimmed.slice(0, at + 1) : trimmed.slice(0, at);
}

/**
 * The suggested name for a copy: "Storefront copy", unless the length limit would cut " copy" off or its folder would be
 * the original's own, when the words that tell it apart go first ("Copy of Storefront…").
 */
function copyName(name: string, dir: string): string {
  const suffixed = `${name} copy`;
  // Folder names are compared as most disks do, ignoring case.
  const own = dir
    .split(isWindowsPath(dir) ? '\\' : '/')
    .filter(Boolean)
    .pop()
    ?.toLowerCase();
  if (suffixed.length <= MAX_COPY_NAME && projectFolderName(suffixed).toLowerCase() !== own) return suffixed;
  return `Copy of ${name}`.slice(0, MAX_COPY_NAME).trim();
}

/** What could not be saved, when it stops a copy before it starts (#1373), said as Export says it. */
const notCopied = (problems: string[]) =>
  `The project wasn’t copied, because a change isn’t saved yet. ${problems.join(' ')} Cancel, save or discard it, then duplicate the project again.`;

/**
 * Duplicate project (#176), over the open project: the copy's own name, which Recent projects and the toolbar show in
 * place of the site's (the site's visitor-facing name is copied as it is), and the folder it is made in. A problem is
 * explained beneath the two, with the form kept to correct it and focus on what fixes it: the name when a folder by
 * that name is already there, Choose… when the folder cannot be used, Duplicate when the copy itself failed. What is
 * still being typed is saved first, so the copy holds what is on screen; an edit that can't be saved (text a field
 * refused, an edit kept on hold) stops it before any folder is made, and is said the same way (#1373). Once made, the
 * copy is offered to open; until then, and unless it is opened, every change stays in the project open now.
 */
export function DuplicateProjectModal({ onClose, onOpen }: { onClose: () => void; onOpen: (dir: string) => void }) {
  const snap = useStore((s) => s.snapshot);
  // The project as it was when Duplicate was chosen: the copy is of that opening, and of no other.
  const [source] = useState(() =>
    snap ? { opening: snap.workspaceKey, name: projectDisplayName(snap.state), site: snap.state.site.name, dir: snap.dir } : null
  );
  const [name, setName] = useState(() => (source ? copyName(source.name, source.dir) : ''));
  // An exact working copy, or a new site for another client from this one's structure and styles (#2133).
  const [mode, setMode] = useState<'copy' | 'fresh'>('copy');
  const [parent, setParent] = useState(() => (source ? parentFolder(source.dir) : ''));
  const [problem, setProblem] = useState<{ field: 'name' | 'location' | 'form'; text: string; target: string; parent: string } | null>(
    null
  );
  const [since, setSince] = useState<number | null>(null);
  const busy = since !== null;
  const elapsed = useElapsed(since);
  // Saving what is still being typed, before the copy is asked for.
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ dir: string; name: string; mode: 'copy' | 'fresh' } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const duplicateRef = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    // The suggested name is there to be typed over.
    nameRef.current?.select();
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (done) openRef.current?.focus();
  }, [done]);
  // Back on the form with a problem: focus goes to what fixes it, which reads the problem out.
  useEffect(() => {
    if (problem?.field === 'location') chooseRef.current?.focus();
    else if (problem?.field === 'form') duplicateRef.current?.focus();
    else if (problem) nameRef.current?.focus();
  }, [problem]);

  const trimmed = name.replace(/\s+/g, ' ').trim();
  const sep = isWindowsPath(parent) ? '\\' : '/';
  const target = parent && trimmed ? `${parent.endsWith(sep) ? parent : parent + sep}${projectFolderName(trimmed)}` : parent;
  // A folder by the copy's name stays the problem while the name and folder still lead to it; a folder that cannot be
  // used, while it is the one chosen (another name does not answer it); a problem with the copy itself, until the next
  // try. Neither of the first two is offered again.
  const shown = !problem
    ? null
    : problem.field === 'name'
      ? problem.target === target
        ? problem
        : null
      : problem.field === 'location'
        ? problem.parent === parent
          ? problem
          : null
        : problem;
  const canDuplicate = !!source && !!trimmed && !!parent && !busy && (!shown || shown.field === 'form');

  const duplicate = async () => {
    if (!source || !canDuplicate) return;
    keepFocusInDialog(nameRef.current);
    setSince(Date.now());
    setSaving(true);
    setProblem(null);
    let r: DuplicateProjectResult | null;
    try {
      const started = await afterEditsSettle(
        () => settleEdits(),
        async () => {
          // The dialog went with the project it was over while its edits were being saved: nothing is copied. Another
          // opening in its place is refused by the copy itself, which says so.
          if (!live.current) return null;
          setSaving(false);
          return api.projects.duplicate({ name: trimmed, parentDir: parent, opening: source.opening, mode });
        }
      );
      r = started.ok ? started.value : live.current ? { ok: false, field: 'form', message: notCopied(started.problems) } : null;
    } catch (e) {
      r = { ok: false, field: 'form', message: `The project could not be copied: ${errorText(e)}` };
    }
    if (!r) return;
    // The dialog went with the project it was over: what happened is told as a notice.
    if (!live.current) {
      if (r.ok) toast(`${r.name} was copied to ${r.dir}. Open it from Recent projects.`, 'success');
      else toast(r.message, 'error');
      return;
    }
    setSince(null);
    setSaving(false);
    if (r.ok) setDone({ dir: r.dir, name: r.name, mode });
    else setProblem({ field: r.field, text: r.message, target, parent });
  };

  if (done && source)
    return (
      <Modal
        title="Copy created"
        icon={<CopyCheck />}
        onClose={onClose}
        describedBy="duplicate-done"
        footer={
          <>
            <button className="btn" onClick={onClose}>
              Keep editing here
            </button>
            {/* Focus lands here as the form gives way, so it reads out what was made. */}
            <button ref={openRef} className="btn btn-primary" aria-describedby="duplicate-done" onClick={() => onOpen(done.dir)}>
              Open copy
            </button>
          </>
        }
      >
        <div className="duplicate-form">
          <p id="duplicate-done" className="duplicate-note">
            {done.mode === 'fresh' ? (
              <>
                <strong>{done.name}</strong> is ready in its own folder, with this site’s pages, designs and styles. Its public URL,
                business details, analytics, form destinations, brief and tasks start empty: Project health lists what to fill in. You’re
                still editing <strong>{source.name}</strong>.
              </>
            ) : (
              <>
                <strong>{done.name}</strong> is ready in its own folder, with every change made so far. You’re still editing{' '}
                <strong>{source.name}</strong>, and from here on each project keeps its own changes.
              </>
            )}
          </p>
          <div className="path-group">
            <div className="field-label">Copy’s folder</div>
            <PathReadout path={done.dir} />
          </div>
        </div>
      </Modal>
    );

  const invalid = shown?.field === 'name' || shown?.field === 'location';
  return (
    <Modal
      title="Duplicate project"
      icon={<Copy />}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <span className="foot-note" role="status">
            {busy ? (
              <>
                <Spinner decorative />
                <span className="ellipsis">
                  {saving ? 'Saving your changes first…' : 'Copying the project… The original is not changed.'}
                </span>
                {elapsed && (
                  <span className="elapsed" aria-hidden="true">
                    {elapsed}
                  </span>
                )}
              </>
            ) : null}
          </span>
          <button className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            ref={duplicateRef}
            className="btn btn-primary"
            disabled={!canDuplicate}
            aria-describedby={shown?.field === 'form' ? 'duplicate-error' : undefined}
            onClick={() => void duplicate()}
          >
            Duplicate
          </button>
        </>
      }
    >
      <div className="duplicate-form">
        <fieldset className="duplicate-modes" disabled={busy}>
          <legend className="field-label">Make</legend>
          <label className="duplicate-mode">
            <input type="radio" name="duplicate-mode" value="copy" checked={mode === 'copy'} onChange={() => setMode('copy')} />
            <span className="duplicate-mode-text">
              <strong>An exact working copy</strong>
              <span className="duplicate-mode-desc">
                Everything as it is now, including the site’s name, business details, settings, brief and tasks.
              </span>
            </span>
          </label>
          <label className="duplicate-mode">
            <input type="radio" name="duplicate-mode" value="fresh" checked={mode === 'fresh'} onChange={() => setMode('fresh')} />
            <span className="duplicate-mode-text">
              <strong>A new site from this one</strong>
              <span className="duplicate-mode-desc">
                The same pages, designs and styles for another client. The site is named after the copy, and its public URL, business
                details, analytics, verification, redirects, form destinations, brief and tasks start empty.
              </span>
            </span>
          </label>
        </fieldset>
        <Field
          label="Copy name"
          controlId="duplicate-name"
          hint={
            <>
              {mode === 'fresh' ? (
                <>Shown in Recent projects and the toolbar, and the new site’s name for visitors.</>
              ) : (
                <>
                  Shown in Recent projects and the toolbar, so you can tell the copy from {source?.name ?? 'the original'}. Visitors still
                  see the site name{source ? <> “{source.site}”</> : null}.
                </>
              )}
            </>
          }
        >
          <input
            ref={nameRef}
            id="duplicate-name"
            className="input"
            autoFocus
            maxLength={MAX_COPY_NAME}
            value={name}
            disabled={busy}
            aria-invalid={shown?.field === 'name' ? true : undefined}
            aria-describedby={shown?.field === 'name' ? 'duplicate-error' : undefined}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && void duplicate()}
          />
        </Field>
        <div className="field">
          <div className="field-label" id="duplicate-path-label">
            Copy’s folder
          </div>
          <div className="np-path-row">
            <PathReadout
              id="duplicate-path"
              path={target}
              pending={trimmed ? undefined : 'copy-name'}
              className={invalid ? 'invalid' : ''}
            />
            <button
              ref={chooseRef}
              className="btn"
              disabled={busy}
              aria-describedby={invalid ? 'duplicate-path-label duplicate-path duplicate-error' : 'duplicate-path-label duplicate-path'}
              onClick={() =>
                void (async () => {
                  const d = await api.dialogs.chooseFolder('Choose where to put the copy', parent || undefined);
                  if (d && live.current) {
                    setParent(d);
                    // Choosing a folder again asks afresh, in case it was emptied or its permissions changed meanwhile.
                    if (problem?.field === 'location' || problem?.field === 'name') setProblem(null);
                  }
                })()
              }
            >
              Choose…
            </button>
          </div>
        </div>
        {shown && (
          <div id="duplicate-error" className="scope-note danger" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{shown.text}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------- Unpacking ----------

/**
 * A project ZIP file being unpacked into a new folder (#263), over Welcome or the open project, from the moment its
 * folder is chosen until the copy is ready (then Trust this project follows) or has gone. It counts the files written
 * against the ZIP file's total, so a long unpacking reads as one rather than as a hang. Cancel, or Esc, calls it off:
 * what it wrote is removed, and the ZIP file was only read. Only once the main process has answered is that said: a
 * cancel that comes while the finished copy is already moving into its folder is too late, and says the copy is kept
 * if it gets there (#6450), then Trust this project names where it is. A failure closes it and is told as a notice.
 */
export function UnpackingModal() {
  const [unpacking, setUnpacking] = useState<Unpacking | null>(null);
  // Cancel pressed: 'asking' until the main process says what it did, then what that was.
  const [cancelling, setCancelling] = useState<false | 'asking' | 'cancelled' | 'late'>(false);
  const [since, setSince] = useState<number | null>(null);
  // The unpacking the dialog is showing: progress on it keeps the dialog as it is, a new one starts it afresh.
  const current = useRef<string | null>(null);
  useEffect(
    () =>
      api.on('projects:unpacking', (u) => {
        const key = u ? `${u.dir}\n${u.folder}` : null;
        if (key !== current.current) {
          current.current = key;
          setCancelling(false);
          setSince(u ? Date.now() : null);
        }
        setUnpacking(u);
      }),
    []
  );
  const elapsed = useElapsed(since);
  const done = unpacking?.done ?? 0;
  const total = unpacking?.total ?? 0;
  const count = total > 0 ? `${done.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}` : null;
  // A long wait is told as it starts to show (the count so far), then once per quarter of the way, so it is heard to be
  // moving without a running commentary; a short one stays quiet.
  const quarter = total > 0 ? Math.floor((done / total) * 4) : 0;
  const told = useRef<{ quarter: number; text: string } | null>(null);
  if (!elapsed || !count || cancelling) told.current = null;
  else if (!told.current || told.current.quarter !== quarter) told.current = { quarter, text: `${count} unpacked.` };
  if (!unpacking) return null;
  const cancel = () => {
    keepFocusInDialog(document.activeElement);
    setCancelling('asking');
    // An answer that comes once another unpacking has taken the dialog is left out of it.
    const asked = current.current;
    const answered = (next: typeof cancelling) => current.current === asked && setCancelling(next);
    // Null: the unpacking has just ended, and the dialog with it; nothing more is said.
    void api.projects.cancelOpen().then(
      (r) => r && answered(r),
      () => answered(false)
    );
  };
  return (
    <Modal
      title={`Unpacking ${unpacking.name}`}
      describedBy="unpack-status"
      icon={<FileArchive />}
      onClose={cancel}
      busy={!!cancelling}
      dismissOnBackdrop={false}
      footer={
        <button className="btn busy-cancel" data-autofocus disabled={!!cancelling} onClick={cancel}>
          {cancelling && cancelling !== 'late' ? 'Canceling…' : 'Cancel'}
        </button>
      }
    >
      <div className="unpack-body">
        <p id="unpack-status" className="unpack-status" role="status">
          {cancelling === 'cancelled'
            ? 'Everything unpacked so far is being removed. The ZIP file is unchanged.'
            : cancelling === 'late'
              ? 'It’s too late to cancel: the finished copy is already moving into the new folder. If it gets there, it’s kept, and you’re asked before anything in it runs. The ZIP file is unchanged.'
              : cancelling
                ? 'Canceling. The ZIP file is unchanged.'
                : 'Making a working copy of the project. The ZIP file is only read, and Cancel removes the unfinished copy.'}
        </p>
        <div className="sr-only" role="status">
          {told.current?.text ?? ''}
        </div>
        <div className="unpack-progress">
          {/* Its place is kept while the unfinished copy is removed, so nothing moves, but it no longer measures anything. */}
          {cancelling ? (
            <div className="unpack-bar retired" aria-hidden="true" />
          ) : count ? (
            <div
              className="unpack-bar"
              role="progressbar"
              aria-label="Files unpacked"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              aria-valuetext={count}
            >
              <span style={{ width: `${Math.min(100, (done / total) * 100)}%` }} />
            </div>
          ) : (
            <div className="unpack-bar" aria-hidden="true" />
          )}
          <div className="unpack-count" aria-hidden="true">
            <Spinner decorative />
            <span>
              {cancelling === 'cancelled'
                ? 'Removing the unfinished copy…'
                : cancelling === 'late'
                  ? 'Finishing the copy…'
                  : cancelling
                    ? 'Canceling…'
                    : (count ?? 'Starting…')}
            </span>
            {elapsed && !cancelling && <span className="elapsed">{elapsed}</span>}
          </div>
        </div>
        <div className="path-group">
          <div className="field-label">New folder</div>
          {/* The folder it goes in and its own name, which gains a number only if that name is taken by then. */}
          <PathReadout path={`${unpacking.dir.replace(/[\\/]$/, '')}${isWindowsPath(unpacking.dir) ? '\\' : '/'}${unpacking.folder}`} />
        </div>
      </div>
    </Modal>
  );
}

// ---------- Downloading ----------

/**
 * The files of a project being opened that a cloud drive (iCloud Drive and the like) left in the cloud only, being
 * downloaded before the project is read (#3413), over Welcome, the opening's outline or the trust prompt. It counts
 * them against the total, so a wait of seconds to a minute reads as one rather than as a hang. Cancel, or Esc, calls
 * the open off, leaving the folder as it was. A failure closes it and is told as a notice.
 */
export function DownloadingModal() {
  const [downloading, setDownloading] = useState<Downloading | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  // The download the dialog is showing: progress on it keeps the dialog as it is, another one starts it afresh.
  const current = useRef<number | null>(null);
  useEffect(
    () =>
      api.on('projects:downloading', (d) => {
        const key = d?.id ?? null;
        if (key !== current.current) {
          current.current = key;
          setCancelling(false);
          setSince(d ? Date.now() : null);
        }
        setDownloading(d);
      }),
    []
  );
  const elapsed = useElapsed(since);
  const done = downloading?.done ?? 0;
  const total = downloading?.total ?? 0;
  const count = `${done.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}`;
  // As unpacking is told: once the wait starts to show, then once per quarter of the way.
  const quarter = total > 0 ? Math.floor((done / total) * 4) : 0;
  const told = useRef<{ quarter: number; text: string } | null>(null);
  if (!elapsed || cancelling) told.current = null;
  else if (!told.current || told.current.quarter !== quarter) told.current = { quarter, text: `${count} downloaded.` };
  if (!downloading) return null;
  const cancel = () => {
    keepFocusInDialog(document.activeElement);
    setCancelling(true);
    void api.projects.cancelOpen(downloading.id).catch(() => setCancelling(false));
  };
  return (
    <Modal
      title={`Downloading ${downloading.name}`}
      describedBy="download-status"
      icon={<CloudDownload />}
      onClose={cancel}
      closeLabel="Cancel opening"
      busy={cancelling}
      dismissOnBackdrop={false}
      footer={
        <button className="btn busy-cancel" data-autofocus disabled={cancelling} onClick={cancel}>
          {cancelling ? 'Canceling…' : 'Cancel'}
        </button>
      }
    >
      <div className="unpack-body" data-testid="downloading-project">
        <p id="download-status" className="unpack-status" role="status">
          {cancelling
            ? 'The project isn’t opened. The files already downloaded stay on this Mac.'
            : 'Some of this project’s files are stored only in the cloud, so they’re downloaded before it opens.'}
        </p>
        <div className="sr-only" role="status">
          {told.current?.text ?? ''}
        </div>
        <div className="unpack-progress">
          {cancelling ? (
            <div className="unpack-bar retired" aria-hidden="true" />
          ) : (
            <div
              className="unpack-bar"
              role="progressbar"
              aria-label="Files downloaded"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              aria-valuetext={count}
            >
              <span style={{ width: `${total > 0 ? Math.min(100, (done / total) * 100) : 0}%` }} />
            </div>
          )}
          <div className="unpack-count" aria-hidden="true">
            <Spinner decorative />
            <span>{cancelling ? 'Stopping the download…' : `Downloading from the cloud… ${count}`}</span>
            {elapsed && !cancelling && <span className="elapsed">{elapsed}</span>}
          </div>
        </div>
        <div className="path-group">
          <div className="field-label">Project folder</div>
          <PathReadout path={downloading.dir} />
        </div>
      </div>
    </Modal>
  );
}

// ---------- New project ----------

// The website tools are set up once the project is open, its preview saying so (#3830): the dialog waits for neither.
const STEPS: Array<{ id: ProgressEvent['step']; label: string }> = [
  { id: 'files', label: 'Preparing files' },
  { id: 'preview', label: 'Opening your project' }
];

/**
 * What a failed attempt is about, so the message lands beside what it concerns: the name (a folder by that name is
 * already there), the chosen location, or neither. Cancel is not a failure and is told as such. `taken`: a folder already
 * there, told of the location because it isn't the name's own (a redesigned copy's, #5929).
 */
const EMPTY_NAME = 'Enter a site name.';
/** What a folder this app may not write to tells the author, the same whether the check or Create found it out. */
const CANT_SAVE_HERE = 'SiteOrigin Studio can’t save here. Choose a folder you can write to.';
type Problem = { text: string; about: 'name' | 'location' | 'other' | 'canceled'; target?: string; taken?: true };
function problemOf(message: string): Problem {
  if (/^Cancell?ed\b/i.test(message)) {
    const rest = message.replace(/^Cancell?ed\.?\s*/i, '');
    return { about: 'canceled', text: rest ? `Setup was canceled. ${rest}` : 'Setup was canceled. Nothing it made was kept.' };
  }
  // A folder the preview cannot run under (#1366), told first: the folder's own name, quoted in it, may read like any other.
  if (/^The preview can’t run from a folder/.test(message)) return { about: 'location', text: message };
  // A redesigned copy's own folder was taken meanwhile (#5929): its name is the site's, and only another folder answers it.
  if (/already exists and is not empty\. Choose another folder\.$/.test(message)) return { about: 'location', text: message, taken: true };
  // A folder by this name is already there: a new name or another folder answers it.
  if (/already exists and is not empty|^Enter a (project|site) name/i.test(message)) return { about: 'name', text: message };
  // A folder this app may not write to says what to do about it in the words the destination check uses, so the same
  // folder never reads two ways depending on which of them found it out.
  if (/does not have permission to write|^SiteOrigin Studio can’t save here/i.test(message))
    return { about: 'location', text: CANT_SAVE_HERE };
  // The chosen folder is inside the open project, or inside what the project starts from (#4562), or is no folder, or is
  // a project itself (#5929):
  // only another folder answers it.
  if (
    /outside the open project|^The project can’t be made inside |is not a folder\. Choose another folder|is a project already, and a copy can’t be made inside it/i.test(
      message
    )
  )
    return { about: 'location', text: message };
  return { about: 'other', text: message };
}

/** New project, once the themes it offers have arrived: Welcome shows, and takes New project, before they have. */
/**
 * New project. `wordpress`: started from a WordPress site on Welcome (#3698), whose import review the new project opens
 * on; its site's name is suggested for the project. `website`: from a plain website's folder (#4562), the same way.
 * `design`: a design chosen elsewhere (#5141), which opens on naming the site; its Back is `onBack`, back to where the
 * design was chosen, and closes the dialog without one. `onCreated` is called in place of `onClose` once the project is
 * made, for a host that goes with the dialog then (the Themes view, #5145), and `onKeepEditing` in its place when the
 author chose to keep editing the open project rather than leave it, so the project is in reach again.
 */
export function NewProjectModal({
  onClose,
  onCreated,
  onKeepEditing,
  onBack,
  redesign,
  wordpress,
  website,
  design,
  platform
}: {
  onClose: () => void;
  onCreated?: () => void;
  onKeepEditing?: () => void;
  onBack?: () => void;
  redesign?: RedesignRequest;
  wordpress?: WordPressStart;
  website?: WebsiteStart;
  design?: ChosenDesign;
  /** The platform Welcome's guide was showing (#5458): the project opens on Import there. */
  platform?: ImportPlatformId;
}) {
  const ready = useStore((s) => s.packs.ready);
  if (ready)
    return (
      <NewProjectForm
        onClose={onClose}
        onCreated={onCreated}
        onKeepEditing={onKeepEditing}
        onBack={onBack}
        redesign={redesign}
        wordpress={wordpress}
        website={website}
        design={design}
        platform={platform}
      />
    );
  return (
    <Modal title={wordpress ? NEW_FROM_WORDPRESS : website ? NEW_FROM_WEBSITE : 'New project'} icon={<LayoutTemplate />} onClose={onClose}>
      <p className="muted" role="status">
        <Spinner decorative /> Loading themes…
      </p>
    </Modal>
  );
}

/** What the gallery says when the design chosen went without a reason of its own (its theme removed, or out of reach). */
const LOST_DESIGN = 'The design you chose is no longer available. Choose another.';

/** The New project dialog's title when it starts from a WordPress site (#3698), or a website's folder (#4562). */
const NEW_FROM_WORDPRESS = 'New project from WordPress';
const NEW_FROM_WEBSITE = 'New project from a website';

/** How long typing pauses before New project checks where the project would go (#4562). */
const DESTINATION_CHECK_MS = 250;

/**
 * Where setup has got to: the theme downloaded and installed first when it isn't installed yet (its progress, null until
 * the first word of it), then the project's own steps.
 */
type Stage = { step: 'theme'; install: ThemeInstallProgress | null } | { step: 'project'; progress: ProgressEvent };

/** What the theme's download says under its step: waiting its turn, how much has come, or putting it in place. */
function installDetail(p: ThemeInstallProgress | null): string | undefined {
  if (!p) return undefined;
  if (p.phase === 'queued') return 'Waiting for another theme change to finish.';
  if (p.phase === 'installing') return 'Checking and installing the theme.';
  return p.total > 0 ? `${formatBytes(p.received)} of ${formatBytes(p.total)}` : formatBytes(p.received);
}

/**
 * New project in two steps (#4988): Choose a design, a gallery of every site kit of the installed themes and of those
 * the theme catalogue offers, each opening a preview; then Name your site, with where it goes and its sample pictures
 * under Project options. Create makes the project through the shared flow (createFromCatalogue, #4991), which downloads
 * the theme first when it isn't installed.
 */
function NewProjectForm({
  onClose,
  onCreated,
  onKeepEditing,
  onBack,
  redesign,
  wordpress,
  website,
  design,
  platform
}: {
  onClose: () => void;
  onCreated?: () => void;
  onKeepEditing?: () => void;
  onBack?: () => void;
  redesign?: RedesignRequest;
  wordpress?: WordPressStart;
  website?: WebsiteStart;
  design?: ChosenDesign;
  /** The platform Welcome's guide was showing (#5458): the project opens on Import there. */
  platform?: ImportPlatformId;
}) {
  const openName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const openTheme = useStore((s) => s.snapshot?.state.site.themeId);
  // The opening a redesign is of is the one it was asked for (redesign.opening): a project switched meanwhile (a
  // download takes a while) is not redesigned in its place.
  // A design chosen elsewhere may bring a name for the site (one the startup assistant suggested, #5340).
  const [name, setName] = useState(() =>
    (redesign ? openName : (wordpress?.siteName ?? website?.siteName ?? design?.siteName ?? '')).slice(0, MAX_COPY_NAME)
  );
  // The folder of the project a redesign copies, as it was asked for.
  const [original] = useState(() => (redesign ? useStore.getState().snapshot?.dir : undefined));
  // What the project starts from, which is only read: the project is never made inside it.
  const source = wordpress?.path ?? website?.path ?? original;
  const [parent, setParent] = useState('');
  // The gallery's themes, controls and the design opened, as any host of the gallery holds them (#5142). A redesign's
  // point is another theme: the theme chosen for it in Site styles comes first (#4992), the open site's own last.
  // The starting points the engine refused as one was being made (#5142), each with the releases it was checked under:
  // left out of the gallery while those are what is installed. Any change to them (a rebuild of the same version too)
  // has it asked afresh, since a starting point can draw on another theme's layouts.
  // Kept while the window is open, and shared with the Themes view (#5145): lib/starter-refusals.ts.
  const refused = useRefusedStarters();
  const grid = useDesignGrid();
  const gallery = useDesignGallery({ first: redesign?.themeId, last: redesign ? openTheme : undefined, refused, design });
  // The designs New since the Themes view was last opened, or recently (#5149): marked here too, in the gallery's own
  // order. Only the Themes view records them as seen.
  const seen = useSeenDesigns();
  const fresh = useMemo(
    () => newDesignKeys(gallery.designs, gallery.discovery, seen, Date.now()),
    [gallery.designs, gallery.discovery, seen]
  );
  const {
    notice,
    checking,
    canDownload,
    retry,
    loaded,
    themes,
    found,
    picked,
    setPicked,
    choose,
    pickStarter,
    pickedNow,
    arrival,
    endArrival,
    unsure,
    pickedTheme,
    pickedKit,
    starterOk,
    variation,
    chosenVariation,
    setVariation
  } = gallery;
  // The order the gallery is in, as the Themes view has it (#5149).
  const {
    sort,
    options: sorts,
    setSort,
    ordered
  } = useGallerySort({
    designs: gallery.designs,
    found,
    discovery: gallery.discovery,
    matches: gallery.matches
  });
  // The designs as the gallery lists them: a redesign keeps its own order, the theme chosen for it first.
  const listed = redesign ? found : ordered;
  // What the author told the startup assistant (#5341), when the design arrived from one of its recommendations and is
  // still the one chosen (a design picked in the gallery since has none), and whether it goes into the project.
  const startupBrief = !redesign && !wordpress && !website ? arrival?.startupBrief : undefined;
  const [carryBrief, setCarryBrief] = useState(true);
  // The step on show. Back in the gallery from a design, the card it was opened from, where it was. A design chosen
  // before the dialog opened (#5141) opens on naming the site. The shortlist is the designs saved to come back to (#6987).
  const [view, setView] = useState<'gallery' | 'shortlist' | 'preview' | 'name'>(design ? 'name' : 'gallery');
  // Which list the design on show was opened from: where the way back from it goes.
  const [from, setFrom] = useState<'gallery' | 'shortlist'>('gallery');
  const saved = useSavedDesigns();
  const savedKeys = useMemo(() => new Set(saved.map(savedKey)), [saved]);
  const save = (d: SavedDesign) => {
    if (!saveDesign(d)) toast('The design couldn’t be saved on this computer.', 'error');
  };
  const unsave = (d: SavedDesign) => {
    const removed = removeSavedDesign(savedKey(d));
    if (!removed) toast('The design couldn’t be removed from your saved designs.', 'error');
    return removed;
  };
  // The page and device the design's preview was left on, so Back from naming the site finds it as it was.
  const [place, setPlace] = useState<PreviewPlace>({ page: null, device: null });
  // The results the design on show was opened from, by key, in the order the gallery had them: what its preview steps
  // through (#6988). None for one opened another way (a blank site, a design chosen elsewhere).
  const [results, setResults] = useState<readonly string[]>([]);
  // A theme to download that can't be now (#5137): a design of a saved copy of the catalogue, or one chosen before a check
  // found it out of reach. The design stays on show and says so, with Try again, and neither step goes on until it can.
  const download = !!pickedTheme && designDownloadsFirst(pickedTheme, (id) => !!findTheme(id));
  const downloadBlocked = download && !canDownload;
  // Why the design chosen went, said in the gallery it went back to; null while there is nothing to say.
  const [lost, setLost] = useState<string | null>(null);
  const starter: StarterId = picked?.starter ?? 'blank';
  const takesSamples = starter === 'showcase' ? !!pickedTheme && starterTakesSamples('showcase', pickedTheme.id) : !!pickedKit?.samples;
  const [images, setImages] = useState(true);
  // A redesigned copy's folder isn't its site's name alone (#5929), so where it goes is in view from the start.
  const [optionsOpen, setOptionsOpen] = useState(!!redesign);
  const [stage, setStage] = useState<Stage | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Whether setup will download anything, known before Create is pressed (null while it is being checked).
  const [tools, setTools] = useState<WebsiteTools | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [stepSince, setStepSince] = useState<number | null>(null);
  // The theme step's words while it downloads one: installing it, or updating an older release installed.
  const [fetching, setFetching] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  // Try again pressed on a design that couldn't be downloaded: once it can, focus goes to what it was holding back.
  const retried = useRef(false);
  // The card a preview was opened from, and where the gallery was scrolled to: going back finds both again.
  const returnTo = useRef<{ key: string; scroll: number | null } | null>(null);
  // Where the gallery was scrolled to as the saved designs were opened over it, and the button that opened them.
  const leftGallery = useRef<number | null>(null);
  const savedRef = useRef<HTMLButtonElement>(null);
  // This dialog's own attempt and its run: only their progress is shown, and Cancel reaches only them.
  const attempt = useRef<string | null>(null);
  const run = useRef<CatalogueProjectRun | null>(null);
  // Set once the author picks a folder: the suggested one arriving later must not replace it.
  const chosenParent = useRef(false);
  const live = useRef(true);
  const stepRef = useRef<string | null>(null);
  // The form on screen, and the check of the website tools settled, which Create waits for (src/shared/perf.ts).
  useLayoutEffect(() => perfMarkAtCommit('newProject.formShown'), []);
  useLayoutEffect(() => {
    if (tools !== null) perfMarkAtCommit('newProject.toolsKnown', { tools });
  }, [tools]);
  useEffect(() => {
    live.current = true;
    // A redesigned copy goes beside the project it copies (#5929), unless nothing can be made there (a disk that can't be
    // written, a path the preview can't run from): then where any other project goes.
    const beside = async () => {
      if (!redesign || !original) return null;
      const folder = parentFolder(original);
      const own = await api.projects.suggestRedesignFolder(name, redesign.themeId, folder);
      return (await api.projects.checkCreateDestination(name.trim() || own, folder, original, own)) ? null : folder;
    };
    const suggestedParent = beside()
      .catch(() => null)
      .then((folder) => folder ?? api.dialogs.defaultProjectsFolder());
    // Without a suggested folder there is nowhere to create the project until one is chosen, so the form says so.
    void suggestedParent.then(
      (d) => !chosenParent.current && setParent(d),
      () =>
        live.current &&
        !chosenParent.current &&
        setProblem({ about: 'location', text: 'SiteOrigin Studio couldn’t suggest a folder. Choose where to create the project.' })
    );
    // This form's hold on the starter's tools, set up from the ones shipped with the app while it is open (#4393):
    // let go as it closes, so they stop unless a Create waits on them.
    const hold = newId('tools');
    void api.projects.websiteTools(hold).then(
      (t) => live.current && setTools(t),
      () => live.current && setTools('unknown')
    );
    return () => {
      live.current = false;
      void api.projects.releaseWebsiteTools(hold).catch(() => undefined);
      // A theme still downloading for this dialog is called off with it; a project already being made is not.
      if (attempt.current && stepRef.current === 'theme') void run.current?.cancel().catch(() => undefined);
    };
  }, []);
  // The design chosen went (its theme removed, or out of reach, or a kit its new release hasn't): back to the gallery,
  // or the saved designs it was opened from, saying so, with the name and folder kept.
  useEffect(() => {
    if (!picked || view === 'gallery' || view === 'shortlist' || stage || !loaded || unsure || gallery.openedUnsure) return;
    if (pickedTheme) return;
    endArrival();
    setView(from);
    setLost((why) => why ?? LOST_DESIGN);
  }, [picked, pickedTheme, view, stage, loaded, unsure, gallery.openedUnsure]); // eslint-disable-line react-hooks/exhaustive-deps -- endArrival is a state setter
  // The check Try again asked for has ended. When it found the catalogue, the note and its button went: focus, left
  // nowhere, goes to where the step starts, never to an action a held key would press.
  useEffect(() => {
    if (!retried.current || checking) return;
    retried.current = false;
    const at = document.activeElement;
    if (downloadBlocked || (at && at !== document.body)) return;
    (view === 'preview' ? headingRef : view === 'name' ? nameRef : null)?.current?.focus();
  }, [downloadBlocked, checking, view]);
  // A design chosen before the dialog opened waits, on its own step, for the themes to say whether it is still offered.
  // So does one open at its own release (a saved one, #6987) that a check under way may bring back.
  const waiting = !pickedTheme && (!!arrival || ((view === 'preview' || view === 'name') && gallery.openedUnsure));
  const shownStep = waiting ? 'waiting' : view;
  const running = !!stage && !(stage.step === 'project' && (stage.progress.step === 'error' || stage.progress.step === 'done'));
  const inProgress = !!stage && !(stage.step === 'project' && stage.progress.step === 'error');
  const lastStep = stage?.step === 'project' && (stage.progress.step === 'preview' || stage.progress.step === 'done');
  // Setup can be called off (by Cancel, the close button or Esc) until the new project is starting its preview.
  const canCancel = running && !lastStep && !cancelling;
  const elapsed = useElapsed(running && !cancelling ? stepSince : null, 8000);
  // The form's controls went with it: focus moves to Cancel, then to the dialog once nothing is left to cancel.
  useEffect(() => {
    if (inProgress) cancelRef.current?.focus();
  }, [inProgress]);
  useEffect(() => {
    if (lastStep) keepFocusInDialog(cancelRef.current);
  }, [lastStep]);
  // Each step starts where its work is: the gallery's search (its first design when it offers none), the design's
  // name, the project's name. Back in the gallery, the card the preview was opened from, where it was.
  useLayoutEffect(() => {
    if (stage) return;
    const body = scrollingAncestor(formRef.current);
    if (view === 'gallery') {
      const back = returnTo.current;
      const left = leftGallery.current;
      returnTo.current = null;
      leftGallery.current = null;
      // Back from the saved designs: the button that opened them, or a card in sight once the last of them is removed and
      // the button with it, the gallery scrolled to where it was.
      if (!back && left !== null) {
        (savedRef.current ?? galleryStart(formRef.current))?.focus({ preventScroll: true });
        if (body) body.scrollTop = left;
        // A long gallery is laid out to its whole height once it is drawn, outside this effect (WindowedGrid's reveal).
        const first = (redesign ? found : ordered)[0];
        const frame = requestAnimationFrame(() => {
          if (first) grid.reveal.current?.(first.key, left);
          if (savedRef.current || !body) return;
          // The focus is in sight too: on the first card shown whole, unless it was moved on meanwhile.
          const at = document.activeElement;
          if (at && at !== document.body && at !== galleryStart(formRef.current)) return;
          const top = body.getBoundingClientRect().top;
          const cards = [...body.querySelectorAll<HTMLElement>('.design-card')];
          cards.find((c) => c.getBoundingClientRect().top >= top)?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
      }
      return focusGallery(formRef.current, body, grid, back);
    }
    if (view === 'shortlist') {
      // The design its preview was opened from, or the list's heading when it was removed there.
      const back = returnTo.current;
      returnTo.current = null;
      const tile = back && formRef.current?.querySelector(`[data-saved="${CSS.escape(back.key)}"]`);
      if (body) body.scrollTop = (tile && back?.scroll) || 0;
      (tile?.querySelector('button') ?? headingRef.current)?.focus();
      return;
    }
    if (body) body.scrollTop = 0;
    (view === 'preview' ? headingRef : nameRef).current?.focus();
  }, [shownStep, stage, grid]); // eslint-disable-line react-hooks/exhaustive-deps -- shownStep follows view
  // The editor's code loads once a design is chosen and named, so the new project shows as soon as it is made; browsing
  // the gallery never loads it (#5142).
  useEffect(() => {
    if (view === 'name') void loadEditor().catch(() => undefined);
  }, [view]);
  // Back on the form with a problem: the fields it talks about are in view, and focus is on what fixes it: Choose…
  // when only another folder answers it (as Duplicate project does), the name otherwise.
  useEffect(() => {
    if (!problem) return;
    if (problem.about === 'location' || problem.about === 'name') setOptionsOpen(true);
    if (view !== 'name') return;
    scrollingAncestor(nameRef.current)?.scrollTo({ top: 0 });
    requestAnimationFrame(() => (problem.about === 'location' ? chooseRef : nameRef).current?.focus());
  }, [problem]); // eslint-disable-line react-hooks/exhaustive-deps
  // Bumped each time a folder is chosen, the same one again included, and by Check again: what is there may have
  // changed meanwhile.
  const [chosenAgain, setChosenAgain] = useState(0);
  // A redesigned copy keeps the site's name, whose folder is the original's (#5929): it is suggested the first free folder
  // named after the site and the theme, asked for as either changes, and again whenever the folder is chosen or checked
  // again. Until the answer for what is in the form comes, the first of those names stands in and Create waits; asked
  // again for the same form, the folder known stays on show meanwhile.
  const themeName = pickedTheme?.name ?? '';
  const copyOf = redesign && name.trim() && parent && themeName ? JSON.stringify([name.trim(), themeName, parent]) : null;
  const [copyFolder, setCopyFolder] = useState<{ of: string; folder: string; fresh: boolean } | null>(null);
  useLayoutEffect(() => {
    // An answer from before is never the one Create goes by, even back on the name and theme it was for.
    setCopyFolder((was) => was && { ...was, fresh: false });
    if (!copyOf) return;
    let current = true;
    api.projects.suggestRedesignFolder(name.trim(), themeName, parent).then(
      (folder) => current && setCopyFolder({ of: copyOf, folder, fresh: true }),
      // Nothing learned: the folder on show stays, and the checks of it say whether it can be used.
      () =>
        current &&
        setCopyFolder((was) => ({
          of: copyOf,
          folder: was?.of === copyOf ? was.folder : redesignFolderName(name.trim(), themeName),
          fresh: true
        }))
    );
    return () => {
      current = false;
    };
  }, [copyOf, chosenAgain]); // eslint-disable-line react-hooks/exhaustive-deps -- copyOf holds the name, theme and folder
  const suggested = copyOf && copyFolder?.of === copyOf ? copyFolder : null;
  const folderKnown = !redesign || !!suggested?.fresh;
  // The folder main makes, worked out the same way, so the one shown is the one created.
  const slug = redesign ? (suggested?.folder ?? redesignFolderName(name.trim(), themeName)) : projectFolderName(name.trim());
  const ownFolder = redesign ? slug : undefined;

  const separator = isWindowsPath(parent) ? '\\' : '/';
  const target = parent && name.trim() ? `${parent.endsWith(separator) ? parent : parent + separator}${slug}` : parent;
  // Where the project would go, checked as it is typed (#4562): a folder of its name already taken, a folder that can't
  // be written or served, or one inside what it starts from is said before Create is pressed. Only the answer for the
  // name and folder now in the form counts; Create checks it all again.
  const [checked, setChecked] = useState<{ target: string; problem: Problem | null } | null>(null);
  // The destination is being checked again: once its problem passes, focus, left nowhere as Check again goes, moves to
  // Choose…. While a problem remains, of either kind, the button stays where it is and keeps the focus.
  const rechecked = useRef(false);
  // The destination being checked again, while it is: its button says Checking… and the known problem stays. What the
  // check found (`found`: the problem, null for none, undefined when the check couldn't answer) is said once it answers,
  // and noted beside the folder when the problem remains.
  const [rechecking, setRechecking] = useState<string | null>(null);
  const [recheckResult, setRecheckResult] = useState<{ found: string | null | undefined } | null>(null);
  useEffect(() => {
    if (!name.trim() || !parent || stage || !folderKnown) return;
    let current = true;
    const settle = (found: string | null | undefined) => {
      if (!rechecked.current) return;
      setRechecking(null);
      // Only a destination that passes moves focus on (to Choose…, as the button goes); one still failing, the same way
      // or the other (a folder readable again that turns out to hold files), keeps Check again and the focus on it.
      if (found !== null) rechecked.current = false;
      setRecheckResult({ found });
    };
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => api.projects.checkCreateDestination(name.trim(), parent, source, ownFolder))
        .then(
          (p) => {
            if (!current) return;
            setChecked({ target, problem: p ? { about: p.about, text: p.message, target } : null });
            settle(p ? p.message : null);
          },
          () => {
            if (!current) return;
            // A check that couldn't answer says nothing about the folder: a problem already known for it stays, so Create
            // is never offered on the strength of a failed check. With none known, Create checks it all again anyway.
            setChecked((was) => (was?.target === target && was.problem ? was : { target, problem: null }));
            settle(undefined);
          }
        );
    }, DESTINATION_CHECK_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [name, parent, source, ownFolder, folderKnown, target, stage, chosenAgain]);
  const liveProblem = checked?.target === target && name.trim() && parent ? checked.problem : null;
  // A folder that is already there stays the problem while the name still leads to it, and goes when it doesn't; it
  // comes back if the name returns to it. Choosing a folder again asks afresh, in case it was emptied meanwhile.
  const attemptProblem = (problem?.about === 'name' || problem?.taken) && problem.target && problem.target !== target ? null : problem;
  // What a failed Create said and whether the destination now in the form can be used are apart: a problem with the
  // destination, found by the last attempt or by the check since, is the one shown, blocks Create and opens the folder,
  // over anything else the last attempt said (a theme that couldn't be downloaded, a canceled setup). That stays the
  // last word once the destination is fine again.
  const isDestination = (p: Problem | null) => !!p && (p.about === 'name' || p.about === 'location');
  const destinationProblem = isDestination(attemptProblem) ? attemptProblem : isDestination(liveProblem) ? liveProblem : null;
  const shown = destinationProblem ?? attemptProblem ?? liveProblem;
  // A problem with where the project goes opens Project options, where the folder is: it needs attention there. Opened
  // for it, it stays open once the problem is answered, until it is closed.
  const needsOptions = shown?.about === 'location' || (shown?.about === 'name' && shown.target === target);
  // It opens once, before it paints, as the problem arrives, and closes again like any disclosure; the problem's line
  // stays in view outside it meanwhile.
  const optionsShown = optionsOpen;
  useLayoutEffect(() => {
    if (needsOptions) setOptionsOpen(true);
  }, [needsOptions]);
  const badFolder = shown?.about === 'location';
  // A folder of the project's name already taken where it would go, which stays the problem while the name and folder
  // still lead there.
  const nameTaken = shown?.about === 'name' && shown.target === target;
  // Either answers to Check again, after the folder was changed elsewhere.
  const badDestination = badFolder || nameTaken;
  // Check again asks about a whole destination, so it is offered only while there is one: with the name or the folder
  // empty there is nothing to check, and the button would say Checking… for good.
  const canRecheck = badDestination && !!name.trim() && !!parent;
  useEffect(() => {
    if (!rechecked.current || badDestination) return;
    rechecked.current = false;
    const at = document.activeElement;
    if (!at || at === document.body) chooseRef.current?.focus();
  }, [badDestination]);
  // Asks about the same destination again, after its permissions or contents were changed elsewhere. The problem stays
  // the one answer for it, and Create stays unavailable, until the check comes back.
  const recheck = () => {
    if (!shown || !canRecheck || rechecking === target) return;
    rechecked.current = true;
    setRechecking(target);
    // Cleared first, so the same answer is said afresh when it comes.
    setRecheckResult(null);
    setChecked({ target, problem: { ...shown, target } });
    if (problem?.about === shown.about) setProblem(null);
    setChosenAgain((n) => n + 1);
  };
  const checkingAgain = canRecheck && rechecking === target;
  // What the last check said, and a check still pending, belong to their destination: another name or folder starts
  // without either, so returning to a destination never finds its old check waiting on an answer that was canceled.
  useEffect(() => {
    rechecked.current = false;
    setRechecking(null);
    setRecheckResult(null);
  }, [target]);
  const recheckFound = recheckResult?.found;
  const recheckSaid = !recheckResult
    ? ''
    : recheckFound === null
      ? 'Checked again: the project can be created in this folder now.'
      : recheckFound === undefined
        ? 'The folder couldn’t be checked just now, so the problem still stands. Check again in a moment.'
        : `Checked again just now, and the folder still can’t be used. ${recheckFound}`;
  // Beside the folder, under the problem it would only repeat, just what is new.
  const recheckNote =
    !recheckResult || recheckFound === null
      ? ''
      : recheckFound === undefined
        ? 'The folder couldn’t be checked just now. Check again in a moment.'
        : 'Checked again just now: the folder still can’t be used.';
  // The author learns whether anything is downloaded before committing to it, by the button or by Enter, and is not
  // offered the same folder again once it was found taken or unwritable, whether the check or a failed Create said so.
  const canCreate =
    !!name.trim() &&
    !!parent &&
    folderKnown &&
    tools !== null &&
    !!picked &&
    !!pickedNow &&
    starterOk(pickedNow, picked.starter) &&
    !downloadBlocked &&
    !nameTaken &&
    !badFolder;
  // The theme this attempt downloads first, named as Create was pressed: once installed it is no longer one to download.
  const steps: Array<{ id: string; label: string }> = [...(fetching ? [{ id: 'theme', label: fetching }] : []), ...STEPS];
  const idx = !stage ? -1 : stage.step === 'theme' ? 0 : steps.findIndex((s) => s.id === stage.progress.step);
  const detail = stage?.step === 'theme' ? installDetail(stage.install) : stage?.progress.detail;
  // One line per step for a screen reader, in a region that is already there when the form gives way to progress.
  // A design that can't be downloaded now is said as it comes, on the step it came on.
  const blockedSaid =
    downloadBlocked && pickedTheme && notice && (view === 'preview' || view === 'name')
      ? downloadBlockedText(pickedTheme.name, notice.kind !== 'online' && notice.canRetry)
      : '';
  const announce =
    !stage || !inProgress
      ? blockedSaid || recheckSaid || (shown?.about === 'canceled' ? shown.text : '')
      : cancelling && !lastStep
        ? 'Canceling setup, and removing what it made so far.'
        : idx < 0
          ? stage.step === 'project'
            ? stage.progress.message
            : ''
          : `Step ${idx + 1} of ${steps.length}. ${steps[idx].label}.${stage.step === 'theme' && stage.install?.phase === 'downloading' ? '' : detail ? ` ${detail}` : ''}${lastStep ? ' Setup can no longer be canceled.' : ''}`;
  const status = (
    <div className="sr-only" role="status">
      {announce}
    </div>
  );

  const openDesign = (d: Design) => {
    const body = scrollingAncestor(formRef.current);
    returnTo.current = { key: d.key, scroll: body?.scrollTop ?? 0 };
    // A design opened from its card is shown in the style its card pictures, as in the Themes view.
    choose(d.theme.id, d.kit.id);
    setResults(listed.map((r) => r.key));
    setPlace({ page: null, device: null });
    setLost(null);
    setFrom('gallery');
    setView('preview');
  };
  const openShortlist = () => {
    leftGallery.current = scrollingAncestor(formRef.current)?.scrollTop ?? 0;
    returnTo.current = null;
    setLost(null);
    setView('shortlist');
  };
  // A saved design, at the very release offered: the one saved, or another version the author asked to see (#6987). It
  // stays at that release whichever the gallery shows of its theme, in the style saved where that release has it.
  const openSaved = (d: SavedDesign, { theme, kit }: OfferedDesign) => {
    const { themeId, starter, release, digest } = designToSave(theme, kit);
    returnTo.current = { key: savedKey(d), scroll: scrollingAncestor(formRef.current)?.scrollTop ?? 0 };
    const style = d.variation !== kit.variation && theme.variations.some((v) => v.id === d.variation) ? d.variation : undefined;
    gallery.open({ themeId, starter, release, digest, variation: style });
    setResults([]);
    setPlace({ page: null, device: null });
    setLost(null);
    setFrom('shortlist');
    setView('preview');
  };
  // To another of the results, in its own style and on its first page as its card opens it, on the device chosen: kept
  // while a design has no picture on it, for the next that does.
  const stepTo = (d: Design | null | undefined) =>
    d
      ? () => {
          choose(d.theme.id, d.kit.id);
          setPlace((was) => ({ ...was, page: null }));
        }
      : undefined;
  const openStarter = (theme: DesignTheme | null, starter: 'blank' | 'showcase') => {
    if (!theme) return;
    returnTo.current = null;
    choose(theme.id, starter);
    setResults([]);
    setPlace({ page: null, device: null });
    setLost(null);
    setFrom('gallery');
    setView('preview');
  };
  // Back to the list the design was opened from: the gallery, or the designs saved.
  const backToDesigns = () => {
    if (from === 'gallery') {
      // The card of the design on show, whichever way it was come to from the one opened; when the gallery lists no such
      // card, the one opened, or else the search.
      const key = picked && designKey(picked.themeId, picked.starter);
      // While they are searched again, one that wasn't among the results may look to be, so it doesn't take the place then.
      if (key && found.some((d) => d.key === key) && (!gallery.searching || !returnTo.current || results.includes(key)))
        returnTo.current = { key, scroll: returnTo.current?.scroll ?? null };
    }
    // From here the design is one picked in the gallery, of the release it offers.
    endArrival();
    setView(from);
  };
  // Back from naming the site: to where a design chosen before the dialog opened was chosen, else to the design's
  // preview, on the page, device and style it was left on. Change design is the way back to the gallery.
  const back = arrival ? (onBack ?? onClose) : () => setView('preview');

  const create = async () => {
    if (attempt.current) return;
    // Enter on an empty name says what is missing and puts the cursor there, rather than doing nothing.
    if (!name.trim() && !running) {
      // A problem already on show (a taken folder, a folder that can't be written) stays the one shown.
      if (!problem) setProblem({ about: 'other', text: EMPTY_NAME });
      nameRef.current?.focus();
      return;
    }
    if (!canCreate || !pickedNow || !picked) return;
    const theme = pickedNow;
    const made = picked.starter;
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    attempt.current = id;
    setProblem(null);
    setCancelling(false);
    const first = designDownloadsFirst(theme, (id) => !!findTheme(id)) ? 'theme' : 'files';
    stepRef.current = first;
    setFetching(
      first === 'theme' ? (theme.update !== undefined ? `Updating the ${theme.name} theme` : `Downloading the ${theme.name} theme`) : null
    );
    setStepSince(Date.now());
    setStage(
      first === 'theme'
        ? { step: 'theme', install: null }
        : { step: 'project', progress: { step: 'files', message: 'Preparing project files…' } }
    );
    perfMark('create.requested', { starter: picked.starter, sampleImages: images });
    // Nothing a closed project left is given back while this one is made and opened (lib/release-memory.ts).
    memoryRelease.forgone();
    const variationNow = theme.variations.some((v) => v.id === variation) ? variation : '';
    const flow = createFromCatalogue(
      api,
      {
        theme: theme.choice,
        project: {
          name: name.trim(),
          parentDir: parent,
          ...(ownFolder ? { folder: ownFolder } : {}),
          starter: picked.starter,
          sampleImages: images,
          ...(variationNow && picked.starter !== 'showcase' ? { variation: variationNow } : {}),
          ...(startupBrief && carryBrief ? { startupBrief } : {}),
          ...(source ? { source } : {}),
          ...(wordpress ? { wordpressStart: wordpress.path } : {})
        },
        ...(redesign ? { redesign: { opening: redesign.opening } } : {})
      },
      {
        id,
        // The theme is in and the project is asked for: its first step is under way, as when nothing was downloaded,
        // even while main asks first about leaving the open project. Cancel and a closed dialog now reach the project.
        onProjectStart: () => {
          if (!live.current || attempt.current !== id || stepRef.current !== 'theme') return;
          stepRef.current = 'files';
          setStepSince(Date.now());
          setStage({ step: 'project', progress: { step: 'files', message: 'Preparing project files…' } });
        },
        onStep: (s) => {
          if (!live.current || attempt.current !== id) return;
          const step = s.step === 'theme' ? 'theme' : s.progress.step;
          // Each step is timed from when it began, so a long one shows it is still going.
          if (stepRef.current !== step) {
            stepRef.current = step;
            setStepSince(Date.now());
          }
          if (s.step === 'theme') return setStage({ step: 'theme', install: s.progress });
          // The last line written for people stays up while the install runs.
          const p = s.progress;
          setStage((prev) => ({
            step: 'project',
            progress: {
              ...p,
              detail: isPlainDetail(p.detail)
                ? p.detail
                : prev?.step === 'project' && prev.progress.step === p.step
                  ? prev.progress.detail
                  : undefined
            }
          }));
        }
      }
    );
    run.current = flow;
    const r = await flow.done;
    attempt.current = null;
    run.current = null;
    // Made from a WordPress site (#3698): the project it made opens on its review, whether or not this dialog is still here.
    // Only remembered here; the editor reads it and shows the review (lib/wordpress-start.ts), so Welcome never loads Import.
    if (r.ok && wordpress && r.workspaceKey) importOnceOpen(wordpress.path, r.workspaceKey);
    // So does one made from a website's folder (#4562).
    if (r.ok && website && r.workspaceKey) importOnceOpen(website.path, r.workspaceKey, 'static-site');
    // And one made from Welcome's guide to other platforms (#5458) opens on Import at the platform it was showing.
    if (r.ok && platform && !wordpress && !website && r.workspaceKey) importPlatformOnceOpen(platform, r.workspaceKey);
    // The dialog went with the project it was over (the switch happened), so a failure after that is told here.
    if (!live.current) {
      if (!r.ok && r.message) toast(r.message, 'error');
      return;
    }
    // Shown: the dialog has done its job (over the editor it would otherwise stay over the new project).
    if (r.ok) return (onCreated ?? onClose)();
    // The project behind the dialog, if any, is still open and takes input again.
    endEditingHold();
    // The author chose to keep editing it: the dialog makes way.
    if (r.step === 'project' && r.message === undefined) return (onKeepEditing ?? onClose)();
    // Anything else is explained here, with the form as it was, to fix and try again. A theme installed on the way stays.
    const kept = r.step === 'project' && r.installed ? ` The ${r.installed.name} theme stays installed.` : '';
    // A starting point the engine can't make on its theme (#5142), checked as it was about to be made and never while
    // browsing: back to the gallery (or the saved designs, where it was opened from there), which leaves it out from then on and says why. The name and folder stay.
    if (r.step === 'project' && r.starterRefused && r.message) {
      addStarterRefusal(r.starterRefused, made);
      setLost(r.message + kept);
      setStage(null);
      setFetching(null);
      endArrival();
      setView(from);
      return;
    }
    const told: Problem =
      r.step === 'theme'
        ? r.canceled
          ? {
              about: 'canceled',
              text:
                theme.update !== undefined
                  ? 'Setup was canceled. The theme wasn’t updated.'
                  : 'Setup was canceled. The theme wasn’t installed.'
            }
          : { about: 'other', text: r.message }
        : { ...problemOf(r.message ?? ''), target };
    setProblem({ ...told, text: told.text + kept });
    setStage(null);
    setFetching(null);
  };

  if (stage && inProgress) {
    const cancel = () => {
      if (!canCancel) return;
      keepFocusInDialog(cancelRef.current);
      setCancelling(true);
      // Setup goes on when the request to stop it fails: said so, with Cancel back under focus to try again.
      void (run.current?.cancel() ?? Promise.resolve()).catch(() => {
        if (!live.current) return;
        setCancelling(false);
        toast('Setup could not be canceled, and is still running. Try Cancel again.', 'error');
        requestAnimationFrame(() => cancelRef.current?.focus());
      });
    };
    const bytes = stage.step === 'theme' && stage.install?.phase === 'downloading' && stage.install.total > 0 ? stage.install : null;
    return (
      <Modal
        title={`Creating ${name.trim()}`}
        icon={<LayoutTemplate />}
        onClose={cancel}
        closeLabel="Cancel setup"
        busy={!canCancel}
        dismissOnBackdrop={false}
        describedBy="setup-steps"
        footer={
          <>
            <span className="foot-note">{lastStep ? 'Setup can no longer be canceled' : null}</span>
            {/* Once the new project is starting its preview it has replaced the open one: nothing is left to cancel. */}
            {/* data-autofocus: focus lands here from Create, so its ring shows even after a pointer press. */}
            <button
              ref={cancelRef}
              className="btn busy-cancel"
              data-autofocus
              // Enter held down to create lands its repeats here: only a fresh press cancels.
              onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
              onClick={cancel}
              disabled={!canCancel}
            >
              {cancelling && !lastStep ? 'Canceling…' : 'Cancel'}
            </button>
          </>
        }
      >
        {status}
        <div className={`setup${cancelling && !lastStep ? ' stopping' : ''}`}>
          {/* The design being made, as the naming step showed it: its picture whole, from the top, with its names under it. */}
          {pickedTheme ? (
            <DesignSummary
              theme={pickedTheme}
              starter={starter}
              variation={chosenVariation}
              siteName={name}
              {...(website ? { blankAs: THEME_SHELL } : {})}
            />
          ) : null}
          <div className="setup-main">
            <ol id="setup-steps" className="progress-steps">
              {steps.map((s, i) => {
                const done = i < idx || (stage.step === 'project' && stage.progress.step === 'done');
                const active = i === idx;
                return (
                  <li
                    key={s.id}
                    className={`progress-step${done ? ' done' : active ? ' active' : ''}`}
                    aria-current={active ? 'step' : undefined}
                  >
                    <span className="dot">
                      {done ? (
                        <Check aria-hidden="true" />
                      ) : active && !(cancelling && !lastStep) ? (
                        <Spinner decorative />
                      ) : active ? (
                        <span className="stop" />
                      ) : null}
                    </span>
                    <span className="step-label">
                      {done ? <span className="sr-only">Done: </span> : null}
                      {s.label}
                    </span>
                    {active && elapsed && (
                      <span className="elapsed" aria-hidden="true">
                        {elapsed}
                      </span>
                    )}
                    {active && cancelling && !lastStep ? (
                      <span className="progress-detail">
                        {stage.step === 'theme' ? 'Stopping the download…' : 'Removing what setup made so far…'}
                      </span>
                    ) : active && detail ? (
                      <span className="progress-detail">{detail}</span>
                    ) : null}
                    {active && bytes && !cancelling && (
                      <progress className="np-download" max={bytes.total} value={bytes.received} aria-label={fetching ?? undefined} />
                    )}
                  </li>
                );
              })}
            </ol>
            <div className="path-group">
              <div className="field-label">Project folder</div>
              <PathReadout path={target} />
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  const blockedNote =
    downloadBlocked && pickedTheme && notice ? (
      <DownloadBlocked
        theme={pickedTheme.name}
        notice={notice}
        onRetry={() => {
          retried.current = true;
          retry();
        }}
      />
    ) : undefined;
  const title = redesign ? 'Redesign with another theme' : wordpress ? NEW_FROM_WORDPRESS : website ? NEW_FROM_WEBSITE : 'New project';
  const startsFrom = (
    <>
      {wordpress && (
        <p className="np-wordpress" data-testid="new-project-wordpress">
          <Import aria-hidden="true" />
          <span>
            Starts from <b>{wordpress.file}</b>. Once the project is made, its posts and pages, and any site settings it gives, are shown
            for review before anything is imported.
          </span>
        </p>
      )}
      {website && (
        <p className="np-wordpress" data-testid="new-project-website">
          <Globe aria-hidden="true" />
          <span>
            Starts from the folder <b>{website.folder}</b>. Once the project is made, its pages are shown for review before anything is
            imported. The folder isn’t changed.
          </span>
        </p>
      )}
    </>
  );

  if (waiting)
    return (
      <Modal
        title={title}
        subtitle={view === 'preview' ? 'Step 1 of 2: Choose a design' : 'Step 2 of 2: Name your site'}
        icon={<LayoutTemplate />}
        onClose={onClose}
        footer={
          <button className="btn" onClick={arrival ? back : backToDesigns}>
            Back
          </button>
        }
      >
        {status}
        {startsFrom}
        <div className="new-project-form" data-step="waiting" ref={formRef}>
          <p className="muted" role="status">
            <Spinner decorative /> Checking that this design is still available…
          </p>
        </div>
      </Modal>
    );

  const lostNote = lost && (
    <div className="scope-note info" role="status">
      <Info aria-hidden="true" />
      <span>{lost}</span>
    </div>
  );

  if (view === 'shortlist')
    return (
      <Modal
        title={title}
        subtitle="Step 1 of 2: Choose a design"
        icon={<LayoutTemplate />}
        onClose={onClose}
        footer={
          <>
            <button className="btn" onClick={() => setView('gallery')}>
              Back to all designs
            </button>
            <span className="spacer" />
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
          </>
        }
      >
        {status}
        {startsFrom}
        <div className="new-project-form" data-step="shortlist" ref={formRef}>
          {lostNote}
          <DesignShortlist
            saved={saved}
            savedNow={gallery.savedNow}
            headingRef={headingRef}
            onOpen={openSaved}
            onRemove={unsave}
            notice={notice}
            onRetry={retry}
          />
        </div>
      </Modal>
    );

  if (view === 'gallery' || !pickedTheme || !picked) {
    const { blankFrom, showcaseFrom, blankWith, showcaseWith } = gallery;
    return (
      <Modal
        title={title}
        subtitle="Step 1 of 2: Choose a design"
        icon={<LayoutTemplate />}
        onClose={onClose}
        footer={
          <>
            {/* The other ways to start, at the footer's start, opposite Cancel: they start something, they narrow
                nothing, so they stay out of the gallery's filters, in sight however far its designs are scrolled, and
                cost the designs no room. */}
            {((blankFrom && !website) || showcaseFrom || saved.length > 0) && (
              <div className="np-foot-starts">
                {blankFrom && !website && (
                  <button type="button" className="btn" data-gallery-blank onClick={() => openStarter(blankFrom, 'blank')}>
                    {blankWith ? `Start from a blank site with ${blankWith}` : 'Start from a blank site'}
                  </button>
                )}
                {showcaseFrom && (
                  <button type="button" className="btn" onClick={() => openStarter(showcaseFrom, 'showcase')}>
                    {showcaseWith ? `Component showcase with ${showcaseWith}` : 'Component showcase'}
                  </button>
                )}
                {/* The designs saved, from any search (#6987): here they are in sight too, and the first one saved moves
                    nothing in the gallery. */}
                {saved.length > 0 && (
                  <button ref={savedRef} type="button" className="btn" onClick={openShortlist}>
                    <Bookmark aria-hidden="true" />
                    Saved designs ({saved.length})
                  </button>
                )}
              </div>
            )}
            <span className="spacer" />
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
          </>
        }
      >
        {status}
        {startsFrom}
        <div className="new-project-form" data-step="gallery" ref={formRef}>
          {lostNote}
          {/* A website's own pages in a theme's styles and shared header and footer (#5311), with nothing of a starter's
              beside them: the blank site, first, under the name of what it is for here. */}
          {website && blankFrom && (
            <div className="np-theme-shell" data-testid="new-project-theme-shell">
              <span className="np-theme-shell-copy">
                <b>{THEME_SHELL.name}</b>
                <span className="muted">{THEME_SHELL.about}</span>
              </span>
              <button type="button" className="btn" data-gallery-blank onClick={() => openStarter(blankFrom, 'blank')}>
                {blankWith ? `Use theme styles from ${blankWith}` : 'Use theme styles only'}
              </button>
            </div>
          )}
          <DesignGallery
            grid={grid}
            searching={gallery.searching}
            designs={gallery.designs}
            found={listed}
            types={gallery.types}
            type={gallery.type}
            onType={gallery.setType}
            themes={gallery.filterThemes}
            theme={gallery.theme}
            onTheme={gallery.setTheme}
            localFilter={gallery.localFilter}
            controls={gallery.controls}
            query={gallery.query}
            onQuery={gallery.setQuery}
            notice={notice}
            onRetry={gallery.retry}
            onInstallFile={() => void gallery.installFromFile()}
            installing={gallery.installing}
            noneInstalled={gallery.noneInstalled}
            onOpen={openDesign}
            total={gallery.offeredDesigns.length}
            blankOffered={!!blankFrom}
            searchRef={searchRef}
            fresh={fresh}
            // The same controls as the Themes view's, so the two show one gallery: the Sort (a redesign keeps its own
            // order, the theme chosen for it first), and each filter's choices counted against the search.
            sort={redesign ? undefined : { value: sort, options: sorts, onChange: setSort }}
            matches={gallery.matches}
            shorter={gallery.shorter}
            recovery={gallery.recovery}
            shortlist={{
              saved: savedKeys,
              toggle: (d) => void (savedKeys.has(d.key) ? unsave : save)(designToSave(d.theme, d.kit))
            }}
          />
        </div>
      </Modal>
    );
  }

  if (view === 'preview') {
    // A blank site, or a development run's showcase, can be made from any theme that can make it: chosen in its preview.
    const starterThemes =
      picked.starter === 'blank' ? themes.filter((t) => t.blank) : picked.starter === 'showcase' ? themes.filter((t) => t.showcase) : [];
    const generic = picked.starter;
    // Only to designs the search and filters still find. While a catalogue that changed under the preview is searched
    // again, what they find isn't known: the steps stay in place, unavailable, as the gallery's cards are.
    const steps = designSteps(results, gallery.searching ? gallery.designs : found, designKey(picked.themeId, picked.starter));
    return (
      <Modal
        title={title}
        subtitle="Step 1 of 2: Choose a design"
        icon={<LayoutTemplate />}
        // Escape closes New project, as from any of its steps: the preview is a step of the one dialog, and Back to
        // designs is the way back to the gallery.
        onClose={onClose}
        footer={
          <>
            <button className="btn" onClick={backToDesigns}>
              {from === 'shortlist' ? 'Back to saved designs' : 'Back to designs'}
            </button>
            {pickedKit && (
              <SaveDesignButton
                saved={saved.find((d) => savedKey(d) === designKey(picked.themeId, pickedKit.id))}
                design={designToSave(pickedTheme, pickedKit, chosenVariation)}
                onSave={save}
                onRemove={unsave}
              />
            )}
            <button
              className="btn btn-primary"
              disabled={!starterOk(pickedNow, picked.starter) || downloadBlocked}
              onClick={() => setView('name')}
            >
              Use this design
            </button>
          </>
        }
      >
        {status}
        {startsFrom}
        <div className="new-project-form" data-step="preview" ref={formRef}>
          <DesignPreview
            theme={pickedTheme}
            starter={picked.starter}
            variation={chosenVariation}
            onVariation={setVariation}
            onStarter={pickStarter}
            starterThemes={starterThemes}
            onTheme={(themeId) => {
              // A variation belongs to the theme that offers it; the new theme starts on its own default.
              setVariation('');
              setPicked({ themeId, starter: generic });
            }}
            headingRef={headingRef}
            blocked={blockedNote}
            place={place}
            onPlace={setPlace}
            steps={
              steps
                ? {
                    position: steps.position,
                    count: steps.count,
                    onPrevious: gallery.searching ? undefined : stepTo(steps.previous),
                    onNext: gallery.searching ? undefined : stepTo(steps.next)
                  }
                : undefined
            }
            revealDetails
            {...(website ? { blankAs: THEME_SHELL } : {})}
          />
        </div>
      </Modal>
    );
  }

  const onName = shown?.about === 'name';
  const onLocation = shown?.about === 'name' || shown?.about === 'location';
  // Under the folder, where the project will be made; while that folder is the problem, the problem says so instead,
  // with only what the last Check again found added here (said in the dialog's status as well).
  const pathHint = onLocation
    ? badDestination && !checkingAgain && recheckNote
      ? recheckNote
      : ''
    : 'SiteOrigin Studio will create your project here.';
  // What happens offline is in view from the moment the check says setup downloads, before anything is typed (#905).
  // It is the status's second line, in room the footer always keeps, so the dialog never grows as the check settles.
  const showToolsNote = tools === 'download' || tools === 'unknown';
  // The design's theme is downloaded as the project is made: said beside Create, with the tools (above).
  const themeDownload = !!download && !blockedNote;
  const optionsId = 'new-project-options';
  const error = shown && (
    <div
      id="new-project-error"
      className={`scope-note ${shown.about === 'canceled' ? 'info' : 'danger'}`}
      role={shown.about === 'canceled' ? undefined : 'alert'}
    >
      {shown.about === 'canceled' ? <Info aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
      <span>{shown.text}</span>
    </div>
  );
  return (
    <Modal
      title={title}
      subtitle="Step 2 of 2: Name your site"
      icon={<LayoutTemplate />}
      onClose={onClose}
      footer={
        <>
          {/* Read out as it settles, and describes Create, so nobody creates a project without hearing it: what Create
              downloads, the design's theme first and then the website tools, and what happens without a connection.
              The one place it is said: a design whose theme is downloaded needs a connection, so only a design already
              on this computer is promised it opens offline. */}
          <span id="new-project-tools" className="foot-note tools-note" data-tools={tools ?? 'checking'} role="status">
            {themeDownload ? (
              <CloudDownload aria-hidden="true" />
            ) : tools === null ? (
              <Spinner decorative />
            ) : tools === 'local' ? (
              <Check aria-hidden="true" />
            ) : (
              <CloudDownload aria-hidden="true" />
            )}
            <span className="tools-text">
              <span className="tools-what">
                {themeDownload
                  ? `Creating your project ${pickedTheme.update !== undefined ? 'updates' : 'downloads'} the ${pickedTheme.name} theme${
                      tools === 'download'
                        ? `${pickedTheme.update !== undefined ? ' and downloads' : ' and'} the website tools that build and preview your site`
                        : tools === 'unknown'
                          ? ', and may download the website tools that build and preview your site'
                          : ''
                    }.`
                  : tools === null
                    ? 'Checking website tools…'
                    : tools === 'local'
                      ? 'Website tools are already on this computer'
                      : `Creating your project ${tools === 'download' ? 'downloads' : 'may download'} the website tools that build and preview your site.`}
              </span>
              {themeDownload ? (
                <span id="new-project-tools-note" className="tools-offline">
                  {pickedTheme?.update !== undefined
                    ? 'It needs a connection to update the theme.'
                    : 'It needs a connection to download the theme.'}
                </span>
              ) : (
                showToolsNote && (
                  <span id="new-project-tools-note" className="tools-offline">
                    If you’re offline, your project still opens, just without its preview.
                  </span>
                )
              )}
            </span>
          </span>
          <button className="btn" onClick={back}>
            Back
          </button>
          <button className="btn btn-primary" disabled={!canCreate} aria-describedby="new-project-tools" onClick={() => void create()}>
            Create project
          </button>
        </>
      }
    >
      {status}
      {startsFrom}
      <div className="new-project-form" data-step="name" ref={formRef}>
        <DesignSummary
          theme={pickedTheme}
          starter={picked.starter}
          variation={chosenVariation}
          onChange={backToDesigns}
          {...(website ? { blankAs: THEME_SHELL } : {})}
        />
        <div className="np-naming">
          {/* The name is the site's own, in its header and sample content, so it is said as a choice visitors see; where the
              project is kept is said with its folder. */}
          <Field label="Site name" controlId="new-project-name" hint="Visitors will see this name on your site. You can change it later.">
            <input
              ref={nameRef}
              id="new-project-name"
              className="input"
              maxLength={MAX_COPY_NAME}
              placeholder="For example, Harbor Lane Studio"
              value={name}
              aria-invalid={onName || shown?.text === EMPTY_NAME ? true : undefined}
              aria-describedby={shown && (shown.about === 'name' || shown.about === 'other') ? 'new-project-error' : undefined}
              onChange={(e) => {
                setName(e.target.value);
                // A clash with a folder of that name follows the destination; a problem with the chosen folder stays.
                if (problem?.about === 'canceled' || (problem?.text === EMPTY_NAME && e.target.value.trim())) setProblem(null);
              }}
              // Only a fresh press: Enter held through a cancel that hands focus back here must not start again. Its
              // keypress is held back too: focus moves to Cancel as setup starts, and must not press it.
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.repeat || isImeComposing(e)) return;
                e.preventDefault();
                void create();
              }}
            />
          </Field>
          {shown && (shown.about !== 'location' || !optionsShown) && error}
          {blockedNote}
          {startupBrief && (
            // Left out, its rows keep readable ink: the switch says whether the brief goes with the project.
            <div className="np-brief">
              <SwitchRow
                checked={carryBrief}
                onChange={setCarryBrief}
                label="Bring your site brief"
                hint="What you told the design finder fills in Personalize with AI and goes with your first message to the AI."
                disabled={running}
              />
              <dl className="np-brief-rows" aria-label="Your site brief">
                <div className="np-brief-row">
                  <dt>What it’s for</dt>
                  <dd>{startupBrief.purpose}</dd>
                </div>
                {startupBrief.audience && (
                  <div className="np-brief-row">
                    <dt>Who it’s for</dt>
                    <dd>{startupBrief.audience}</dd>
                  </div>
                )}
                {startupBrief.visitorGoal && (
                  <div className="np-brief-row">
                    <dt>What visitors should do</dt>
                    <dd>{startupBrief.visitorGoal}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}
          <div className="np-options">
            <button
              type="button"
              className="disclosure-trigger"
              aria-expanded={optionsShown}
              aria-controls={optionsId}
              onClick={() => setOptionsOpen(!optionsShown)}
            >
              <DisclosureMark />
              Project options
            </button>
            <div id={optionsId} className="np-options-body" hidden={!optionsShown}>
              <div className="field">
                <div className="field-label" id="new-project-path-label">
                  Project folder
                </div>
                <div className="np-path-row">
                  <PathReadout
                    id="new-project-path"
                    path={target}
                    pending={name.trim() ? undefined : 'your-site'}
                    className={onLocation ? 'invalid' : ''}
                  />
                  <button
                    ref={chooseRef}
                    className="btn"
                    // Focus lands here after a folder failure: its ring shows even when Create was pressed by pointer.
                    data-autofocus={shown?.about === 'location' ? '' : undefined}
                    aria-describedby={
                      onLocation
                        ? `new-project-path-label new-project-path${pathHint ? ' new-project-path-hint' : ''} new-project-error`
                        : 'new-project-path-label new-project-path new-project-path-hint'
                    }
                    onClick={() =>
                      void (async () => {
                        const d = await api.dialogs.chooseFolder('Choose where to create the project', parent);
                        // The same folder chosen again is the destination checked again: what is known about it, a
                        // folder that can't be used or one of the name already taken, stays until the check answers.
                        if (d && d === parent && canRecheck) return recheck();
                        if (d) {
                          setRecheckResult(null);
                          chosenParent.current = true;
                          setParent(d);
                          setChecked(null);
                          setChosenAgain((n) => n + 1);
                          if (problem && problem.about !== 'other') setProblem(null);
                        }
                      })()
                    }
                  >
                    Choose…
                  </button>
                  {canRecheck && (
                    // Stays focusable while it checks, so focus keeps its place until the answer comes (as Try again
                    // does in the gallery), and stays while either problem with the destination does: a folder of the
                    // name emptied elsewhere is checked again here as much as one whose permissions changed.
                    <button
                      type="button"
                      className="btn"
                      aria-describedby="new-project-path-label new-project-path new-project-error"
                      aria-disabled={checkingAgain || undefined}
                      onClick={recheck}
                    >
                      {checkingAgain && <Spinner decorative />}
                      {checkingAgain ? 'Checking…' : 'Check again'}
                    </button>
                  )}
                </div>
                {pathHint && (
                  <div className="field-hint" id="new-project-path-hint">
                    {pathHint}
                  </div>
                )}
              </div>
              {badFolder && optionsShown && error}
              {takesSamples ? (
                <SwitchRow
                  checked={images}
                  onChange={setImages}
                  label="Include sample images"
                  hint="Adds photos to the empty spaces when your site is created."
                />
              ) : (
                <p className="np-option-note">This design has no sample images to include.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
