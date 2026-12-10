/**
 * The code workspace (#1483), in Developer mode: the project's code components and its own code files (helpers under
 * src/lib/, endpoints, loaders, hooks and pages of its own under src/routes/) in one dialog, each edited in place,
 * beside a preview of what was last saved, with the project's checks and tests below and a way to the developer's own
 * code editor.
 *
 * One file is open at a time. A code component opens in its own editor (ComponentSourceEditor: its source and its
 * properties, saved through the project as ever); a project file in a plain one, saved straight to its file as an
 * outside editor would (see @shared/code-workspace). Opening another file, or closing, asks about unsaved work first.
 * New files of the project's own are made from the file list, and the open one renamed or moved to the Trash (#1873).
 */
import { staleProjectIndex } from '../lib/project-index';
import './CodeWorkspace.css';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactElement
} from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Code,
  ExternalLink,
  FileCode,
  FilePlus,
  FolderOpen,
  Package,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Pencil,
  RefreshCw,
  Trash2
} from 'lucide-react';
import type { CodeFileChange, CodeFileEntry, CodeFileList, CodeFileRead, EditorOpenResult, EditorTarget } from '@shared/code-workspace';
import { MAX_CODE_FILE_BYTES, codeLanguage, codePathProblem } from '@shared/code-workspace';
import { isEndpointFile } from '@shared/endpoints';
import { codeIntelFile, type CodeIntelQuestion } from '@shared/code-intel';
import { api, confirmDialog, markDraft, setState, switchingIn, SWITCHING, toast, useStore } from '../store';
import { CODE_DRAFT, hasDraft } from '../lib/pending';
import { Modal, Spinner } from '../components/ui';
import { CodeEditor, type CodeEditorHandle } from '../components/CodeEditor';
import type { CodeSpot } from '../components/code-reveal';
import {
  CodeBadge,
  CodeTitle,
  ComponentSourceEditor,
  SAVE_KEYS,
  SourceLoading,
  useFocusKeeper,
  useSaveKey,
  type EditorFrame,
  type LeaveGuard
} from './SourceModal';
import { WorkspacePreview, type PreviewIssue } from './WorkspacePreview';
import { WorkspaceChecks, type ChecksStatus, type ChecksTab } from './WorkspaceChecks';
import { ENDPOINT_TABS_ID, WorkspaceEndpointTools, type EndpointTab } from './WorkspaceEndpoint';
import { fitPanes, type SidePane } from '../lib/workspace-panes';
import { Tooltip } from '../components/Tooltip';
import { shortcutLabel } from '../lib/shortcut-keys';
import { RecoveredCodeOffer, useCodeCopy } from '../components/RecoveredCode';

/** What the workspace has open: a code component, one of the project's own files, or nothing yet. */
export type WorkspaceFile = { kind: 'component'; definitionId: string } | { kind: 'file'; path: string };

const sameFile = (a: WorkspaceFile | null, b: WorkspaceFile | null) =>
  !!a &&
  !!b &&
  (a.kind === 'component' ? b.kind === 'component' && a.definitionId === b.definitionId : b.kind === 'file' && a.path === b.path);

/** A listing the main process gave, or null for anything else (a bridge with nothing to say). */
const listing = (r: unknown): CodeFileList | null => {
  const l = r as CodeFileList | null;
  return l && l.ok === true && Array.isArray(l.files) ? l : l && l.ok === false && typeof l.message === 'string' ? l : null;
};

/** A file change the main process gave, or a refusal saying `fallback` for anything else. */
const changeResult = (r: unknown, fallback: string): CodeFileChange => {
  const v = r as CodeFileChange | null;
  return v && (v.ok === true || (v.ok === false && typeof v.message === 'string'))
    ? v
    : { ok: false, reason: 'refused', message: fallback };
};

/** Where a deleted file goes, as the system names it. */
const trashName = () => (api.platform === 'win32' ? 'Recycle Bin' : 'Trash');

/** Where in a file to open the workspace: a line, and a column on it, each from 1. */
export type WorkspaceSpot = CodeSpot;

/** A jump in the open file: one of its places, asked for again with each new `at`. */
export type WorkspaceReveal = { spots: readonly WorkspaceSpot[]; index: number; at: number; focus: boolean };

/** A jump to `spot`, among `spots` when there are several (the one at `spot` first). */
const jumpTo = (spot: WorkspaceSpot, spots?: readonly WorkspaceSpot[]): WorkspaceReveal => {
  const among = spots && spots.length > 1 ? spots : [spot];
  const index = among.findIndex((s) => s.line === spot.line && s.column === spot.column);
  return { spots: among, index: Math.max(0, index), at: Date.now(), focus: true };
};

export function CodeWorkspace({
  start,
  at: startAt,
  spots: startSpots
}: {
  start?: WorkspaceFile;
  at?: WorkspaceSpot;
  /** Every place in the file to step through, when there are several; `at` is the one to start at. */
  spots?: WorkspaceSpot[];
}) {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const components = useStore((s) => s.snapshot?.state.components);
  const projectReadOnly = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  // Without Developer mode (a component's source opened from an error on the canvas), only that component's editor
  // shows: the project's own files, the preview, the checks and the hand-off to an editor are Developer mode's.
  const dev = useStore((s) => !!s.settings?.developerMode);
  const [open, setOpen] = useState<WorkspaceFile | null>(start ?? null);
  // Opened with nothing named (the Project menu, the command menu), the workspace opens the first file in its list once
  // that is read, rather than an empty editor beside a preview of the page (#5242). Only once, and never after the
  // developer has chosen a file or begun a new one: a later listing (a refresh on focus, a file moved to the Trash) never
  // opens one in their place.
  const pickFirst = useRef(!start);
  const [files, setFiles] = useState<CodeFileList | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  // What the developer has turned on, and the side pane they last asked for; what shows also depends on the room.
  const [want, setWant] = useState({ files: true, preview: true, checks: false });
  const [asked, setAsked] = useState<SidePane | null>(null);
  const [row, setRow] = useState<number | null>(null);
  const main = useRef<HTMLDivElement>(null);
  // The row's own width, which the panes in it never change, so putting one away cannot bring it straight back.
  useLayoutEffect(() => {
    const el = main.current;
    if (!dev || !el) return;
    // Layout widths, not the dialog's drawn box, which its opening animation scales.
    setRow(parseFloat(getComputedStyle(el).width) || el.offsetWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(([entry]) => setRow(entry.contentRect.width));
    watch.observe(el);
    return () => watch.disconnect();
  }, [dev]);
  // Until the row is measured the preview waits, so it never starts only to be put away again.
  const fitted = row === null ? { files: want.files, preview: false } : fitPanes(want, asked, row);
  const panes = { ...fitted, checks: want.checks };
  // Bumped after each save that landed: the preview shows it.
  const [saves, setSaves] = useState(0);
  // An endpoint open (#3056): the preview's pane tests it and sets the variables it reads, from the tab chosen, which
  // stays as one endpoint after another is opened.
  const endpoint = dev && opening && open?.kind === 'file' && isEndpointFile(open.path) ? open.path : null;
  const [endpointTab, setEndpointTab] = useState<EndpointTab>('request');
  // A preview problem said aloud once, when the preview's own alert cannot be: an endpoint's tool is in front of it.
  const [previewSaid, setPreviewSaid] = useState('');
  // The open file's text as last read from disk or saved to it, for the tester's handlers: what the editor itself holds.
  const [fileText, setFileText] = useState<{ path: string; text: string } | null>(null);
  const endpointText = endpoint && fileText?.path === endpoint ? fileText.text : null;
  const [issues, setIssues] = useState<PreviewIssue[]>([]);
  const heardIssues = useRef(0);
  useEffect(() => {
    const latest = issues[issues.length - 1];
    if (issues.length > heardIssues.current && latest && endpoint && endpointTab !== 'page') {
      setPreviewSaid(`Preview: ${latest.kind === 'load' ? latest.message : `the page threw: ${latest.message}`}`);
    }
    heardIssues.current = issues.length;
  }, [issues]); // eslint-disable-line react-hooks/exhaustive-deps
  // The checks' tab, which the preview can ask for (its log), and what failed in them, said on their toggle while they
  // are put away.
  const [checksTab, setChecksTab] = useState<ChecksTab>('svelte');
  const [checks, setChecks] = useState<ChecksStatus>({ failing: 0, text: '', announce: '' });
  // Whether the open file's code has edits not saved yet, and whether a newer version of it is on disk under them: the
  // preview, which runs the file on disk, says which version it shows.
  const [codeDirty, setCodeDirty] = useState(false);
  const [diskNewer, setDiskNewer] = useState(false);
  // When a save last landed: a check that ran before it says so.
  const [savedAt, setSavedAt] = useState(0);
  // Where the page preview is, kept while the pane is put away and brought back.
  const previewAt = useRef<string | null>(null);
  // The place to go to in a file (a check's problem, a package's use), with the others to step through (#4630).
  const [reveal, setReveal] = useState<(WorkspaceReveal & { file: WorkspaceFile }) | null>(() =>
    start && startAt ? { file: start, ...jumpTo(startAt, startSpots) } : null
  );
  // The defaults the open component's Properties tab has edited and not saved yet, which its preview shows (#3152).
  const [draftDefaults, setDraftDefaults] = useState<{ definitionId: string; defaults: Record<string, unknown> } | null>(null);
  const leave: LeaveGuard = useRef(null);
  const code = useMemo(
    () =>
      Object.values(components ?? {})
        .filter((d) => d.kind === 'code' && d.owner === 'project')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [components]
  );

  const own = useMemo(() => new Set(files?.ok ? files.files.map((f) => f.path) : []), [files]);
  // Only the latest listing asked for is shown: an older one answering late (a refresh on focus) never brings back
  // files a change since took away.
  const listed = useRef(0);
  const refresh = useCallback(async () => {
    if (!opening) return;
    const mine = ++listed.current;
    setLoadingFiles(true);
    let next: CodeFileList | null;
    try {
      next = listing(await api.project.codeFiles(opening));
    } catch {
      next = { ok: false, message: 'The project’s files could not be listed.' };
    }
    if (mine !== listed.current) return;
    setFiles(next);
    setLoadingFiles(false);
    // The editors' completions offer the same files.
    staleProjectIndex();
  }, [opening]);
  useEffect(() => {
    if (!dev) return;
    void refresh();
    // Back from another app (the developer's own editor, a terminal): files may have come and gone.
    const again = () => void refresh();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [refresh, dev]);
  // The first listing read (or refused: the code components are still there to open) settles what opens first.
  useEffect(() => {
    if (!pickFirst.current || !files) return;
    pickFirst.current = false;
    const first = firstListed(code, files);
    if (first && !open) setOpen(first);
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  // The form for a new file, open in the file list; `form` counts each one opened or let go of, so a file made after
  // its form was let go of (or the project closed) is listed but not opened.
  const [creating, setCreating] = useState(false);
  const form = useRef(0);
  const showForm = (on: boolean) => {
    if (on) pickFirst.current = false;
    form.current++;
    setCreating(on);
  };
  /**
   * Make a new file of the project's own at `path` and open it: null once made, or why not. Unsaved work in the open
   * editor is saved or reverted first: making a file can change the project (a server hook of its own takes the
   * generated one's place), which keeping the editor open would not undo.
   */
  const create = async (path: string): Promise<string | null> => {
    if (!opening) return 'The project was closed, so nothing was made.';
    if (hasDraft(CODE_DRAFT)) return 'Save or revert your changes to the open file first.';
    const asked = form.current;
    let r: CodeFileChange;
    try {
      r = changeResult(await api.project.createCodeFile(opening, path), 'The file could not be made.');
    } catch {
      r = { ok: false, reason: 'refused', message: 'The file could not be made.' };
    }
    if (!r.ok) return r.message;
    void refresh();
    if (r.warning) toast(r.warning, 'error');
    if (asked === form.current && useStore.getState().snapshot?.workspaceKey === opening) {
      showForm(false);
      // Opened in its editor, which takes focus, ready to write in.
      choose({ kind: 'file', path: r.path ?? path }, 1);
    }
    return null;
  };

  /** Open `next`, once the open editor has let go of its file (asking about unsaved work first), at `line` if given. */
  const choose = (next: WorkspaceFile, line?: number) => {
    pickFirst.current = false;
    const goTo = () => line && setReveal({ file: next, ...jumpTo({ line }) });
    if (sameFile(open, next)) return void goTo();
    const go = () => {
      setOpen(next);
      setIssues([]);
      // Another file's places are not kept for a later visit to it.
      setReveal(null);
      goTo();
    };
    if (leave.current) leave.current(go);
    else go();
  };

  const hand = async (target: EditorTarget) => {
    if (!opening) return;
    let r: EditorOpenResult;
    try {
      r = await api.project.openInEditor(opening, target);
    } catch {
      r = { ok: false, message: 'The file could not be handed to your code editor.' };
    }
    if (r && r.ok === false)
      toast(
        r.message,
        'error',
        r.chooseAgain ? { label: 'App settings', run: () => setState({ modal: { kind: 'settings' } }) } : undefined
      );
  };
  const editorName = useStore((s) => (s.settings?.externalEditor?.kind === 'app' ? s.settings.externalEditor.name : null));
  const openTarget: EditorTarget | null = !open
    ? null
    : open.kind === 'file'
      ? { kind: 'file', path: open.path }
      : components?.[open.definitionId]?.kind === 'code' && components[open.definitionId].owner === 'project'
        ? { kind: 'component', definitionId: open.definitionId }
        : null;

  const toggle = (pane: keyof typeof panes) => {
    const on = !panes[pane];
    setWant((w) => ({ ...w, [pane]: on }));
    if (pane !== 'checks') setAsked((a) => (on ? pane : a === pane ? null : a));
  };
  /** Show the checks at the preview's log: where a page that threw, or an address that did not load, says why. */
  const showLog = () => {
    setWant((w) => ({ ...w, checks: true }));
    setChecksTab('log');
    // Focus goes with the request, to the log's tab.
    requestAnimationFrame(() => document.getElementById('cw-checks-tab-log')?.focus());
  };
  const openPackages = () => {
    const go = () => setState({ modal: { kind: 'packages' } });
    if (leave.current) leave.current(go);
    else go();
  };
  const toolbar = useRef<HTMLDivElement>(null);
  const toolbarKeys = useRoving(toolbar, 'button', 'horizontal');
  const actions = (
    <div className="cw-actions" role="toolbar" aria-label="Code workspace" ref={toolbar} {...toolbarKeys}>
      <PaneToggle on={panes.files} onClick={() => toggle('files')} label="Files" icon={<PanelLeft />} />
      <PaneToggle
        on={panes.preview}
        onClick={() => toggle('preview')}
        label={endpoint ? 'Preview and endpoint tools' : 'Preview'}
        icon={<PanelRight />}
      />
      <PaneToggle
        on={panes.checks}
        onClick={() => toggle('checks')}
        label="Checks"
        icon={<PanelBottom />}
        alert={checks.failing ? checks.text : null}
      />
      <span className="cw-actions-sep" aria-hidden="true" />
      <Tooltip state={`Opens this file in ${editorName ?? 'your code editor'}`}>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={!openTarget || !!projectReadOnly}
          onClick={() => openTarget && void hand(openTarget)}
        >
          <ExternalLink aria-hidden="true" /> Open in editor
        </button>
      </Tooltip>
      <Tooltip state={editorName ? `Opens the project’s folder in ${editorName}` : undefined}>
        <button type="button" className="btn btn-sm btn-ghost" disabled={!!projectReadOnly} onClick={() => void hand({ kind: 'project' })}>
          <FolderOpen aria-hidden="true" /> {editorName ? 'Open project' : 'Open project folder'}
        </button>
      </Tooltip>
      {/* The project's npm packages (#4631), once the open editor has let go of its file (asking about unsaved work). */}
      {dev && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={openPackages}>
          <Package aria-hidden="true" /> Packages
        </button>
      )}
    </div>
  );

  // The dialog stays put while files are opened in it: each editor puts its heading, badge and footer into these.
  const [slots, setSlots] = useState<Slots>({ title: null, icon: null, footer: null });
  const slot = (key: keyof Slots) => (el: HTMLElement | null) => setSlots((was) => (was[key] === el ? was : { ...was, [key]: el }));
  const titleRef = useMemo(() => slot('title'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const iconRef = useMemo(() => slot('icon'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const footerRef = useMemo(() => slot('footer'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false);
  // How the open editor closes the dialog (asking about unsaved work first).
  const closing = useRef<() => void>(() => setState({ modal: null }));
  const frame = (f: EditorFrame): ReactElement => <EditorChrome f={f} slots={slots} onBusy={setBusy} closing={closing} />;

  const saved = () => {
    setSaves((n) => n + 1);
    setSavedAt(Date.now());
    // What the page threw was about the code before the save; the preview reports again as it reloads.
    setIssues([]);
    // A save may make or end a file the app writes (a page's route): the list is read again.
    if (dev) void refresh();
  };
  /** A newer version of the open file arrived on disk: the checks' runs from before it are out of date too. */
  const newer = (is: boolean) => {
    setDiskNewer(is);
    if (is) setSavedAt(Date.now());
  };
  /** The open file now goes by `path` (renamed), or by none (moved to the Trash): the editor has nothing unsaved. */
  const moved = (path: string | null, warning?: string) => {
    setCodeDirty(false);
    setDiskNewer(false);
    setOpen(path ? { kind: 'file', path } : null);
    setIssues([]);
    saved();
    // Focus follows the file: into its editor under its new name, or, moved to the Trash, back to the list as it
    // reads once the file has left it (else to New file, else the footer).
    setReveal(path ? { file: { kind: 'file', path }, ...jumpTo({ line: 1 }) } : null);
    if (!path)
      void refresh().then(() =>
        requestAnimationFrame(() =>
          (
            document.querySelector<HTMLElement>('.cw-files .cw-file[tabindex="0"]') ??
            document.querySelector<HTMLElement>('.cw-files-head [aria-label="New file"]') ??
            document.querySelector<HTMLElement>('.modal-foot .btn')
          )?.focus()
        )
      );
    if (warning) toast(warning, 'error');
  };
  let editor: ReactElement;
  // Which version the preview (and an endpoint's tester) runs, when it is not the one on screen.
  const staleLabel = !open ? null : diskNewer ? 'Newer version on disk' : codeDirty ? 'Last saved version' : null;
  const revealHere = reveal && sameFile(reveal.file, open) ? reveal : null;
  /** Step round the places, the line gone to flashing while focus stays on the button for the next press. */
  const stepSpot = (by: number) =>
    setReveal(
      (r) => r && { ...r, index: (r.index + by + r.spots.length) % r.spots.length, at: Math.max(Date.now(), r.at + 1), focus: false }
    );
  // A removed component's code is only kept to copy, with no places in it to go to.
  const removed = open?.kind === 'component' && !components?.[open.definitionId];
  const stepper =
    revealHere && revealHere.spots.length > 1 && !removed ? (
      <div className="cw-spots" role="group" aria-label="Places in this file">
        <Tooltip label="Previous place">
          <button type="button" className="icon-btn sm" aria-label="Previous place" onClick={() => stepSpot(-1)}>
            <ChevronUp aria-hidden="true" />
          </button>
        </Tooltip>
        <span className="cw-spots-count" role="status">
          {revealHere.index + 1} of {revealHere.spots.length}
        </span>
        <Tooltip label="Next place">
          <button type="button" className="icon-btn sm" aria-label="Next place" onClick={() => stepSpot(1)}>
            <ChevronDown aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
    ) : null;
  const canNew = !projectReadOnly && !!files?.ok && !files.readOnly;
  if (open?.kind === 'component') {
    const definitionId = open.definitionId;
    editor = (
      <ComponentSourceEditor
        key={definitionId}
        definitionId={definitionId}
        frame={frame}
        leave={leave}
        onSaved={saved}
        onCodeDirty={setCodeDirty}
        reveal={revealHere}
        onSpotsLost={() => setReveal(null)}
        onDraftDefaults={(defaults) =>
          setDraftDefaults(Object.keys(defaults).length ? { definitionId, defaults } : (d) => (d?.definitionId === definitionId ? null : d))
        }
      />
    );
  } else if (open?.kind === 'file' && opening && dev)
    editor = (
      <ProjectFileEditor
        key={open.path}
        opening={opening}
        path={open.path}
        frame={frame}
        leave={leave}
        onSaved={saved}
        onMoved={moved}
        onFile={setFileText}
        onDirty={setCodeDirty}
        onNewer={newer}
        onChanged={() => setSavedAt(Date.now())}
        reveal={revealHere}
        onSpotsLost={() => setReveal(null)}
      />
    );
  else {
    leave.current = null;
    editor = frame({
      title: <CodeTitle name="Code workspace" />,
      icon: <CodeBadge kind="file" />,
      busy: false,
      onClose: () => setState({ modal: null }),
      footer: (
        <>
          <span className="code-foot-note grow">
            {!dev && <span>The code workspace needs Developer mode. Turn it on in App settings.</span>}
          </span>
          <button className="btn" onClick={() => setState({ modal: null })}>
            Close
          </button>
        </>
      ),
      body: dev ? (
        <div className="code-dialog cw-empty">
          <div className="cw-empty-inner">
            <p className="cw-empty-title">Nothing is open yet.</p>
            <p className="cw-empty-text">
              Choose a code component or one of your project’s files to edit it here. Project files save straight to disk; code components
              save with the project.
            </p>
            {!panes.files && (
              <div className="cw-empty-actions">
                {!panes.files && (
                  <button type="button" className="btn btn-sm" onClick={() => toggle('files')}>
                    <PanelLeft aria-hidden="true" /> Show files
                  </button>
                )}
                {canNew && !creating && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      if (!panes.files) toggle('files');
                      showForm(true);
                    }}
                  >
                    <FilePlus aria-hidden="true" /> New file
                  </button>
                )}
              </div>
            )}
            <dl className="cw-empty-keys">
              <div>
                <dt>
                  <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> then <kbd className="kbd">Enter</kbd>
                </dt>
                <dd>Opens a file from the list</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">{shortcutLabel('⌘S', api.platform)}</kbd>
                </dt>
                <dd>Saves the open file</dd>
              </div>
              <div>
                <dt>
                  <kbd className="kbd">Esc</kbd> then <kbd className="kbd">Tab</kbd>
                </dt>
                <dd>Leaves the code editor</dd>
              </div>
            </dl>
          </div>
        </div>
      ) : (
        <div className="code-dialog">
          <div className="code-loading cw-empty">Nothing is open yet.</div>
        </div>
      )
    });
  }
  return (
    <Modal
      wide
      busy={busy}
      title={<span className="cw-slot" ref={titleRef} />}
      icon={<span className="cw-slot" ref={iconRef} />}
      onClose={() => closing.current()}
      footer={<div className="cw-slot" ref={footerRef} />}
      actions={
        stepper || dev ? (
          <>
            {stepper}
            {dev && actions}
          </>
        ) : undefined
      }
    >
      <div className={`code-workspace${dev && panes.files ? ' with-files' : ''}${dev && panes.preview ? ' with-preview' : ''}`}>
        <div className="cw-main" ref={main}>
          {dev && panes.files && (
            <FileList
              code={code}
              files={files}
              loading={loadingFiles}
              open={open}
              onOpen={choose}
              onRefresh={() => void refresh()}
              onNew={canNew ? () => showForm(!creating) : null}
              newForm={creating && canNew ? <NewFileForm own={own} onCreate={create} onCancel={() => showForm(false)} /> : null}
            />
          )}
          <div className="cw-editor">{editor}</div>
          {dev && panes.preview && (
            <WorkspacePreview
              file={open}
              saves={saves}
              defaults={
                open?.kind === 'component' && draftDefaults?.definitionId === open.definitionId ? draftDefaults.defaults : undefined
              }
              onIssues={setIssues}
              stale={staleLabel}
              place={previewAt}
              errors={issues.filter((i) => i.kind !== 'load').length}
              onShowLog={showLog}
              tools={
                endpoint && opening
                  ? {
                      node: (
                        <WorkspaceEndpointTools
                          opening={opening}
                          file={endpoint}
                          text={endpointText}
                          tab={endpointTab}
                          onTab={setEndpointTab}
                          aside={
                            staleLabel && endpointTab !== 'page' ? (
                              <span className="code-chip readonly cw-preview-stale">{staleLabel}</span>
                            ) : null
                          }
                        />
                      ),
                      page: endpointTab === 'page',
                      pageId: `${ENDPOINT_TABS_ID}-panel-page`,
                      pageTabId: `${ENDPOINT_TABS_ID}-tab-page`
                    }
                  : undefined
              }
            />
          )}
        </div>
        {dev && (
          <WorkspaceChecks
            shown={panes.checks}
            tab={checksTab}
            onTab={setChecksTab}
            opening={opening ?? null}
            issues={issues}
            onOpen={choose}
            own={own}
            listed={!!files?.ok && !files.truncated}
            dirty={codeDirty && !!open}
            changedAt={savedAt}
            onStatus={setChecks}
          />
        )}
        {/* How each check run ended, said once as it ends, whichever tab shows and whether the checks show at all. */}
        <span className="sr-only" role="status">
          {dev ? checks.announce : ''}
        </span>
        {/* What the preview reports while an endpoint's tool covers it (its own alert is in a hidden panel then). */}
        <span className="sr-only" role="status">
          {dev ? previewSaid : ''}
        </span>
      </div>
    </Modal>
  );
}

/** Where an editor's heading, badge and footer go in the workspace's dialog. */
interface Slots {
  title: HTMLElement | null;
  icon: HTMLElement | null;
  footer: HTMLElement | null;
}

/**
 * An editor's part of the dialog: its body in place, its heading, badge and footer in the dialog's own places, and its
 * way of closing the dialog and whether it is writing told to the dialog. The dialog itself stays as editors come and go.
 */
function EditorChrome({
  f,
  slots,
  onBusy,
  closing
}: {
  f: EditorFrame;
  slots: Slots;
  onBusy: (busy: boolean) => void;
  closing: MutableRefObject<() => void>;
}) {
  closing.current = f.onClose;
  useEffect(() => onBusy(f.busy), [f.busy, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  return (
    <>
      {slots.title && createPortal(f.title, slots.title)}
      {slots.icon && createPortal(f.icon, slots.icon)}
      {slots.footer && createPortal(f.footer, slots.footer)}
      {f.body}
    </>
  );
}

/** A side pane's toggle: pressed while it shows. `alert`: what failed in it, marked on the toggle while it is away. */
function PaneToggle({
  on,
  onClick,
  label,
  icon,
  alert
}: {
  on: boolean;
  onClick: () => void;
  label: string;
  icon: ReactElement;
  alert?: string | null;
}) {
  const action = `${on ? 'Hide' : 'Show'} ${label.toLowerCase()}`;
  const flagged = !!alert && !on;
  return (
    <Tooltip label={flagged ? `${action}: ${alert}` : action}>
      <button
        type="button"
        className={`icon-btn cw-pane-toggle${flagged ? ' alert' : ''}`}
        aria-pressed={on}
        onClick={onClick}
        aria-label={label}
        aria-description={flagged ? alert : undefined}
      >
        {icon}
        {flagged && <CircleAlert className="cw-toggle-alert" aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}

/**
 * One tab stop for a set of controls (a toolbar, a list of rows; WAI-ARIA APG): the one focused last, else the one
 * marked current, else the first. Arrows move between them, Home and End go to the ends. `autofocus` marks that stop
 * as the dialog's first focus.
 */
function useRoving(
  ref: { current: HTMLElement | null },
  selector: string,
  axis: 'horizontal' | 'vertical',
  current?: string,
  autofocus?: boolean
) {
  const last = useRef<HTMLElement | null>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>(selector) ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
  const settle = () => {
    const all = items();
    const active = document.activeElement as HTMLElement | null;
    // Coming back to the set, the current one (the open file) comes first, then the one left last.
    const stop =
      (active && all.includes(active) ? active : null) ??
      (current ? all.find((el) => el.matches(current)) : undefined) ??
      (last.current && all.includes(last.current) ? last.current : null) ??
      all[0];
    for (const el of ref.current?.querySelectorAll<HTMLElement>(selector) ?? []) {
      el.tabIndex = el === stop ? 0 : -1;
      if (autofocus !== undefined) el.toggleAttribute('data-autofocus', autofocus && el === stop);
    }
  };
  useLayoutEffect(settle);
  return {
    onFocus: (e: FocusEvent) => {
      if (!(e.target as HTMLElement).matches?.(selector)) return;
      last.current = e.target as HTMLElement;
      settle();
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLElement);
      if (at < 0) return;
      const [back, on] = axis === 'horizontal' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      const next = e.key === on ? at + 1 : e.key === back ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
      if (next === null) return;
      e.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, next))].focus();
    }
  };
}

/** A file's folder as the list groups it: below src/, with a slash, or the top of src/ itself. */
const folderOf = (path: string) => {
  const rel = path.slice('src/'.length);
  const at = rel.lastIndexOf('/');
  return at < 0 ? '' : `${rel.slice(0, at)}/`;
};
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** The project's own files by folder, as the list shows them: the folders in order, each file in the listing's. */
const groupFiles = (files: CodeFileList | null): Array<[string, CodeFileEntry[]]> => {
  const by = new Map<string, CodeFileEntry[]>();
  if (files?.ok) for (const f of files.files) by.set(folderOf(f.path), [...(by.get(folderOf(f.path)) ?? []), f]);
  return [...by].sort(([a], [b]) => a.localeCompare(b));
};
/**
 * The first file the list shows: its first code component, else the first of the project's own files the editor can
 * read (one too large to open is passed over), else none.
 */
const firstListed = (code: Array<{ id: string }>, files: CodeFileList | null): WorkspaceFile | null => {
  if (code.length) return { kind: 'component', definitionId: code[0].id };
  const path = groupFiles(files)
    .flatMap(([, entries]) => entries)
    .find((f) => f.size <= MAX_CODE_FILE_BYTES)?.path;
  return path ? { kind: 'file', path } : null;
};
/** A file's name as its title gives it: a SvelteKit route file (`+server.ts`) with its route's folder, which is what tells it apart. */
const titleOf = (path: string) => {
  const name = nameOf(path);
  if (!name.startsWith('+')) return name;
  const folder = path.slice(0, path.lastIndexOf('/'));
  const parent = folder.slice(folder.lastIndexOf('/') + 1);
  return parent && parent !== 'routes' ? `${parent}/${name}` : name;
};

/**
 * The files the workspace can open: the project's code components, then its own code files grouped by folder. Up and
 * Down move between them, Home and End go to the ends; each opens with Enter or a click.
 */
function FileList({
  code,
  files,
  loading,
  open,
  onOpen,
  onRefresh,
  onNew,
  newForm
}: {
  code: Array<{ id: string; name: string }>;
  files: CodeFileList | null;
  loading: boolean;
  open: WorkspaceFile | null;
  onOpen: (f: WorkspaceFile) => void;
  onRefresh: () => void;
  /** Open the form for a new file, or null when none can be made (a read-only project). */
  onNew: (() => void) | null;
  newForm: ReactElement | null;
}) {
  const list = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => groupFiles(files), [files]);
  // The rows are one tab stop: the open file's, and with nothing open the first, where the dialog starts.
  const rows = useRoving(list, '.cw-file', 'vertical', "[aria-current='true']", true);
  // The dialog takes its first focus before the list is read: once it is, the open file's row (else the first) takes
  // it over from where the dialog had to put it, unless the developer has gone somewhere of their own.
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current || !files) return;
    settled.current = true;
    const target =
      list.current?.querySelector<HTMLElement>("[aria-current='true']") ?? list.current?.querySelector<HTMLElement>('.cw-file');
    const at = document.activeElement as HTMLElement | null;
    if (!target || at === target) return;
    if (!at || at === document.body || at.closest('.cw-files-head') || at.matches('.cw-file')) target.focus();
  }, [files]);
  const isOpen = (f: WorkspaceFile) => sameFile(open, f);
  return (
    <nav className="cw-files" aria-label="Project code">
      <div className="cw-files-head">
        <span className="grow">Files</span>
        {onNew && (
          <Tooltip label="New file">
            <button type="button" className="icon-btn" onClick={onNew} aria-label="New file" aria-pressed={!!newForm}>
              <FilePlus aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Refresh files">
          <button
            type="button"
            className="icon-btn"
            onClick={() => !loading && onRefresh()}
            aria-disabled={loading || undefined}
            aria-label="Refresh the file list"
          >
            {loading ? <Spinner decorative /> : <RefreshCw aria-hidden="true" />}
          </button>
        </Tooltip>
      </div>
      {newForm}
      <div className="cw-files-list" ref={list} {...rows}>
        <div className="cw-section" role="group" aria-label="Code components">
          <div className="cw-section-head">Code components</div>
          {code.length ? (
            code.map((d) => (
              <button
                key={d.id}
                type="button"
                className="cw-file component"
                aria-current={isOpen({ kind: 'component', definitionId: d.id }) ? 'true' : undefined}
                onClick={() => onOpen({ kind: 'component', definitionId: d.id })}
              >
                <Code aria-hidden="true" />
                <span className="cw-file-name">{d.name}</span>
              </button>
            ))
          ) : (
            <p className="cw-files-note">None yet. Create one from Insert.</p>
          )}
        </div>
        <div className="cw-section" role="group" aria-label="Project files">
          <div className="cw-section-head">Project files</div>
          {files && !files.ok ? (
            <p className="cw-files-note" role="alert">
              <CircleAlert aria-hidden="true" /> {files.message}
            </p>
          ) : files?.ok && !files.files.length ? (
            <div className="cw-group">
              <p className="cw-files-note cw-files-empty">
                No code of the project’s own yet. Helpers go in <code>src/lib/</code>, endpoints and pages of your own in{' '}
                <code>src/routes/</code>.
              </p>
              {onNew && !newForm && (
                <button type="button" className="btn btn-sm" onClick={onNew}>
                  <FilePlus aria-hidden="true" /> New file
                </button>
              )}
            </div>
          ) : (
            groups.map(([folder, entries]) => (
              <div key={folder} className="cw-group" role="group" aria-label={`src/${folder}`}>
                <div className="cw-group-head mono">src/{folder}</div>
                {entries.map((f) => (
                  <Tooltip key={f.path} label={f.path} side="right">
                    <button
                      type="button"
                      className="cw-file"
                      aria-current={isOpen({ kind: 'file', path: f.path }) ? 'true' : undefined}
                      onClick={() => onOpen({ kind: 'file', path: f.path })}
                    >
                      <FileCode aria-hidden="true" />
                      <span className="cw-file-name">{nameOf(f.path)}</span>
                    </button>
                  </Tooltip>
                ))}
              </div>
            ))
          )}
          {files?.ok && files.truncated && (
            <p className="cw-files-note">The project has more files than the list shows. Open the rest in your code editor.</p>
          )}
        </div>
      </div>
    </nav>
  );
}

/**
 * A project-relative path to type, for a new file or a rename: Enter makes it, Escape lets go. What the main process
 * refuses (a name already taken, the app's) is said under it, and the path stays to fix.
 */
function PathForm({
  label,
  initial,
  submit,
  onSubmit,
  onCancel,
  suggestions,
  fallback
}: {
  label: string;
  initial: string;
  submit: string;
  onSubmit: (path: string) => Promise<string | null>;
  onCancel: () => void;
  suggestions?: string[];
  /** Where focus goes back to when what opened the form is gone (a button the form took the place of). */
  fallback?: () => HTMLElement | null;
}) {
  const [path, setPath] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const box = useRef<HTMLFormElement>(null);
  // The suggestions are one tab stop, with arrows between them, so Cancel and Create are a Tab away.
  const picks = useRef<HTMLDivElement>(null);
  const pickKeys = useRoving(picks, '.cw-path-suggestion', 'vertical');
  useLayoutEffect(() => {
    // What opened the form (New file, Rename) has focus back as it goes, while focus is still in it: a key pressed
    // straight after (Cmd/Ctrl+S) then still reaches the dialog.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    // The caret after a folder, ready for a name; anything longer chosen whole, to type over.
    if (input.current && initial.endsWith('/')) input.current.setSelectionRange(initial.length, initial.length);
    else input.current?.select();
    const form = box.current;
    return () => {
      alive.current = false;
      if (!form?.contains(document.activeElement)) return;
      if (opener?.isConnected && !(opener as HTMLButtonElement).disabled) opener.focus();
      else fallback?.()?.focus();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const p = path.trim();
    const problem = codePathProblem(p);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const why = await onSubmit(p).catch(() => 'That did not finish. Try again.');
    if (!alive.current) return;
    setBusy(false);
    if (why) {
      setError(why);
      input.current?.focus();
    }
  };
  const id = useMemo(() => `cw-path-${Math.random().toString(36).slice(2)}`, []);
  return (
    <form
      ref={box}
      className="cw-path-form"
      onSubmit={(e) => void go(e)}
      onKeyDown={(e) => {
        // Escape lets go of the form, not the dialog; one that ends an input method's composition is the method's.
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.stopPropagation();
        e.preventDefault();
        // While the file is being made or renamed, Escape waits for it, as Cancel does.
        if (!busy) onCancel();
      }}
    >
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        ref={input}
        className="input sm mono"
        value={path}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => {
          setPath(e.target.value);
          setError(null);
        }}
      />
      {error && (
        <p className="cw-path-error field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      {suggestions && suggestions.length > 0 && (
        <div className="cw-path-suggestions" aria-labelledby={`${id}-suggested`} role="group" ref={picks} {...pickKeys}>
          <span className="cw-path-caption" id={`${id}-suggested`}>
            Suggestions
          </span>
          {suggestions.map((s) => (
            <Tooltip key={s} label={s} side="right" clipped>
              <button
                type="button"
                className="cw-path-suggestion mono"
                onClick={() => {
                  setPath(s);
                  setError(null);
                  input.current?.focus();
                }}
              >
                <FilePlus aria-hidden="true" />
                {/* The folder gives way first; the file's name, which says what it is, stays whole. */}
                {/* A path reads left to right whichever way the editor does; its icon is the editor's (#4564). */}
                <span className="cw-path" dir="ltr">
                  <span className="cw-path-dir">{s.slice(0, s.lastIndexOf('/'))}</span>
                  <span className="cw-path-name">
                    <span className="cw-path-slash">/</span>
                    {nameOf(s)}
                  </span>
                </span>
              </button>
            </Tooltip>
          ))}
        </div>
      )}
      <div className="cw-path-buttons">
        <button type="button" className="btn btn-sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
          {busy ? <Spinner decorative /> : null} {submit}
        </button>
      </div>
    </form>
  );
}

/** The form for a new file, with the files a project most often starts: a helper, its own server hook, a test. */
function NewFileForm({
  own,
  onCreate,
  onCancel
}: {
  own: ReadonlySet<string>;
  onCreate: (path: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const hasHook = [...own].some((p) => /^src\/hooks\.server(\.|\/|$)/.test(p));
  const suggestions = [
    'src/lib/helpers.ts',
    'src/routes/api/hello/+server.ts',
    ...(hasHook ? [] : ['src/hooks.server.ts']),
    'src/lib/helpers.test.ts'
  ].filter((p) => !own.has(p));
  return (
    <PathForm
      label="Path of the new file"
      initial="src/lib/"
      submit="Create"
      onSubmit={onCreate}
      onCancel={onCancel}
      suggestions={suggestions}
      fallback={() => document.querySelector<HTMLElement>('.cw-files-head [aria-label="New file"]')}
    />
  );
}

const CHANGED_ON_DISK = 'This file changed on disk since you started editing it.';

/** A file as read from the project, or why it could not be. */
const readResult = (r: unknown): CodeFileRead => {
  const v = r as CodeFileRead | null;
  return v && (v.ok === true ? typeof v.text === 'string' && typeof v.hash === 'string' : typeof v.message === 'string')
    ? v
    : { ok: false, reason: 'refused', message: 'The file could not be read.' };
};

/**
 * One of the project's own code files, edited as an outside editor would edit it: read from its file, saved straight
 * back over it, and only over what was read. A file changed on disk meanwhile is a choice to make (its version, or the
 * edits); one changed while there are no edits is simply shown as it is now.
 */
/**
 * `onFile`: the file's text each time it is read from disk or saved (#3056): a newer version on disk, while there is a
 * choice to make about it, since that is the code the preview runs.
 */
function ProjectFileEditor({
  opening,
  path,
  frame,
  leave,
  onSaved,
  onMoved,
  onFile,
  onDirty,
  onNewer,
  onChanged,
  reveal,
  onSpotsLost
}: {
  opening: string;
  path: string;
  frame: (f: EditorFrame) => ReactElement;
  leave: LeaveGuard;
  onSaved: () => void;
  onMoved: (path: string | null, warning?: string) => void;
  onFile?: (file: { path: string; text: string }) => void;
  /** Told whether there are edits not saved yet, which the preview of the saved file does not show. */
  onDirty?: (dirty: boolean) => void;
  /** Told whether a newer version is on disk under the edits, which is what the preview runs meanwhile. */
  onNewer?: (newer: boolean) => void;
  /** The file changed on disk under a clean editor, which shows the new version: the checks' runs are older. */
  onChanged?: () => void;
  /** A place to go to (a check's problem), asked for again with each new `at`. */
  reveal?: WorkspaceReveal | null;
  /** The places `reveal` steps through are no longer known: other text took the file's place. */
  onSpotsLost?: () => void;
}) {
  const [file, setFile] = useState<Extract<CodeFileRead, { ok: true }> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // The person's edits, or null while there are none.
  const [edit, setEdit] = useState<string | null>(null);
  // A newer version on disk while there are edits: the person chooses between them.
  const [newer, setNewer] = useState<Extract<CodeFileRead, { ok: true }> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A rename or delete under way, and the rename form while it is open.
  const [changing, setChanging] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const editor = useRef<CodeEditorHandle | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const none = useRef<HTMLElement | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const text = edit ?? file?.text ?? '';
  const dirty = !!file && edit !== null && edit !== file.text;
  // The project as it is now (another window took it over, say) as well as the file as it was read takes away saving,
  // renaming and deleting; never the question before unsaved edits on screen are left, which follows the edits alone.
  const projectReadOnly = useStore((st) => st.snapshot?.readOnly?.reason ?? null);
  const readOnly = projectReadOnly ?? file?.readOnly ?? null;
  const current = useRef({ dirty, file });
  current.current = { dirty, file };
  // Unsaved edits kept for a crash (#3838), and taken back as this file is read again after one.
  const kept = useCodeCopy({
    key: `code:file:${path}`,
    label: `Edit ${path}`,
    saved: file?.text ?? null,
    edit,
    restore: (t) => {
      setEdit(t);
      setSaved(false);
      setProblem(null);
    },
    revert: () => setEdit(null)
  });

  /** Read the file again: shown as it is when there are no edits; with edits, a newer version is a choice to make. */
  const read = useCallback(
    async (first: boolean) => {
      let raw: unknown;
      try {
        raw = await api.project.readCodeFile(opening, path);
      } catch {
        if (alive.current && first) setFailed('The file could not be read.');
        return;
      }
      if (!alive.current) return;
      const r = readResult(raw);
      if (!r.ok) {
        // Gone or no longer the project's own: edits stay on screen to copy, and saving says why it can't.
        if (first || !current.current.file) setFailed(r.message);
        else setProblem(r.message);
        return;
      }
      setFailed(null);
      const { dirty: editing, file: shown } = current.current;
      if (!shown || !editing) {
        if (shown && r.hash !== shown.hash) toldChanged.current?.();
        setFile(r);
        setNewer(null);
        if (!editing) setEdit(null);
        setProblem(null);
      } else if (r.hash !== shown.hash) setNewer(r);
    },
    [opening, path]
  );
  useEffect(() => void read(true), [read, reload]);
  useEffect(() => {
    // Back from the developer's own editor: what it saved is shown, or offered.
    const onFocus = () => void read(false);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [read]);

  useEffect(() => {
    markDraft(CODE_DRAFT, dirty);
    return () => markDraft(CODE_DRAFT, false);
  }, [dirty]);
  const toldDirty = useRef(onDirty);
  toldDirty.current = onDirty;
  useEffect(() => toldDirty.current?.(dirty), [dirty]);
  useEffect(() => () => toldDirty.current?.(false), []);
  // The rename acts on the file as last read: edits made, or a newer version arriving, close its form.
  useEffect(() => {
    if (dirty || newer) setRenaming(false);
  }, [dirty, newer]);
  const toldChanged = useRef(onChanged);
  toldChanged.current = onChanged;
  const toldNewer = useRef(onNewer);
  toldNewer.current = onNewer;
  useEffect(() => toldNewer.current?.(!!newer), [newer]);
  useEffect(() => () => toldNewer.current?.(false), []);
  const loaded = !!file;
  useEffect(() => {
    if (reveal && loaded) setTimeout(() => editor.current?.goToSpot(reveal.spots, reveal.index, { focus: reveal.focus }));
  }, [reveal?.at, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const fileText = newer?.text ?? file?.text;
  useEffect(() => {
    if (fileText !== undefined) onFile?.({ path, text: fileText });
  }, [fileText, path]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Leave the file, asking about unsaved changes first: `then` once it can, `stay` when the author keeps editing. */
  const leaveNow = (then: () => void, closing: boolean, stay?: () => void) => {
    if (saving || changing) return stay?.();
    if (!dirty) return then();
    void confirmDialog({
      title: 'Discard your changes?',
      body: closing ? 'The editor closes without saving your changes to this file.' : 'Your changes to this file are not saved.',
      subject: path,
      details: [
        { kind: 'keep', text: 'The file keeps its last saved version.' },
        { kind: 'final', text: 'Unsaved changes can’t be brought back.' }
      ],
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      tone: 'caution',
      icon: 'discard'
    }).then((ok) => (ok === true ? then() : stay?.()));
  };
  const close = () => leaveNow(() => setState({ modal: null }), true);
  /** Code added to the AI chat (#4545) closes the editor as Close does, and says whether it closed. */
  const chat = {
    path,
    leave: (after: (left: boolean) => void) =>
      leaveNow(
        () => (setState({ modal: null }), after(true)),
        true,
        () => after(false)
      )
  };
  leave.current = (then) => leaveNow(then, false);

  const save = async () => {
    if (!file || !dirty || saving || changing || readOnly || newer) return;
    // Not while main opens another conversation (#5403): the file may be the other design's by the time it is written.
    if (switchingIn(opening)) return setProblem(SWITCHING);
    setSaving(true);
    setProblem(null);
    const wrote = text;
    try {
      const r = await api.project.saveCodeFile(opening, path, wrote, file.hash);
      if (!alive.current) return;
      if (r?.ok === true) {
        setFile({ ...file, text: wrote, hash: r.hash });
        setEdit((e) => (e === wrote ? null : e));
        setSaved(true);
        // A stylesheet's classes are read again even when its size has not changed.
        staleProjectIndex(path);
        onSaved();
        return;
      }
      if (r?.ok === false && r.reason === 'changed') {
        setProblem(null);
        void read(false);
        return;
      }
      setProblem(
        r?.ok === false && typeof r.message === 'string'
          ? r.message
          : 'The save did not finish. Your edits are still here, so you can try again.'
      );
    } catch {
      if (alive.current) setProblem('The save did not finish. Your edits are still here, so you can try again.');
    } finally {
      if (alive.current) setSaving(false);
    }
  };
  const latest = useRef(save);
  latest.current = save;
  useSaveKey(body, () => void latest.current());
  useFocusKeeper(
    body,
    () => alive.current,
    none,
    () => editor.current?.focus()
  );

  const useNewer = () => {
    if (!newer) return;
    setFile(newer);
    setNewer(null);
    setEdit(null);
  };
  // The edits stay, now made over the newer version: Revert goes back to it, and a save replaces it.
  const keepMine = () => {
    if (!newer) return;
    setFile(newer);
    setNewer(null);
  };
  const revert = async () => {
    const ok = await confirmDialog({
      title: 'Revert your changes?',
      body: 'The file goes back to its last saved version. The editor stays open.',
      subject: path,
      details: [{ kind: 'undo', text: 'Undo in the code editor brings your changes back.' }],
      confirmLabel: 'Revert changes',
      cancelLabel: 'Keep editing',
      tone: 'neutral',
      icon: 'revert'
    });
    if (ok === true) setEdit(null);
  };

  // A rename or delete acts on the file as last read, so only without unsaved edits or a newer version to choose.
  const canChange = !!file && !readOnly && !dirty && !newer && !saving && !changing;
  const changeTitle = (what: string) =>
    dirty
      ? `Save or revert your changes before you ${what} this file`
      : newer
        ? `Choose which version to keep before you ${what} this file`
        : undefined;
  /** After a rename or delete was refused: a file changed on disk is shown as it is now, then why. */
  const refused = async (r: Extract<CodeFileChange, { ok: false }>) => {
    if (r.reason === 'changed') await read(false);
    if (alive.current) setProblem(r.message);
  };
  const rename = async (to: string): Promise<string | null> => {
    if (!file || !canChange) return 'Save or revert your changes first.';
    if (to === path) return 'That is the file’s name already.';
    setChanging(true);
    setProblem(null);
    try {
      const r = changeResult(await api.project.renameCodeFile(opening, path, to, file.hash), 'The file could not be renamed.');
      if (!alive.current) return null;
      if (r.ok) {
        onMoved(r.path ?? to, r.warning);
        return null;
      }
      // Refused for its new name (taken, the app's): said in the form, to fix. Anything else is about the file itself,
      // shown as it is now before anything more can be asked of it.
      if (r.target) return r.message;
      setRenaming(false);
      await refused(r);
      return null;
    } catch {
      return 'The file could not be renamed.';
    } finally {
      if (alive.current) setChanging(false);
    }
  };
  const remove = async () => {
    if (!file || !canChange) return;
    const hash = file.hash;
    const trash = trashName();
    const ok = await confirmDialog({
      title: 'Delete this file?',
      body: `The file moves to the ${trash}. Code that imports it stops working until it is back.`,
      subject: path,
      details: [{ kind: 'undo', text: `You can put it back from the ${trash}.` }],
      confirmLabel: `Move to ${trash}`,
      cancelLabel: 'Keep the file',
      tone: 'caution',
      icon: 'delete'
    });
    if (ok !== true || !alive.current) return;
    setChanging(true);
    setProblem(null);
    try {
      const r = changeResult(await api.project.deleteCodeFile(opening, path, hash), 'The file could not be deleted.');
      if (!alive.current) return;
      if (r.ok) return onMoved(null, r.warning);
      await refused(r);
    } catch {
      if (alive.current) setProblem('The file could not be deleted.');
    } finally {
      if (alive.current) setChanging(false);
    }
  };

  const justSaved = saved && !dirty;
  const note = saving
    ? 'Saving…'
    : changing
      ? 'Working…'
      : readOnly
        ? readOnly
        : newer
          ? 'Choose which version of the file to keep before saving.'
          : problem
            ? problem
            : justSaved
              ? 'Saved to the file.'
              : dirty
                ? 'Saves straight to the file, as your own code editor would.'
                : 'No unsaved changes';
  const language = codeLanguage(path) ?? 'javascript';
  // The project's own JavaScript and TypeScript, while it can be edited, gets TypeScript's completions, types, signature
  // help and checks (#4628), asked about the text on screen.
  const intel = useCallback((q: CodeIntelQuestion) => api.project.codeIntel(opening, { ...q, file: path }), [opening, path]);
  const name = titleOf(path);
  return frame({
    busy: saving || changing,
    title: <CodeTitle name={name} file={path} state={!file ? null : readOnly ? 'readonly' : dirty ? 'unsaved' : null} />,
    icon: <CodeBadge kind="file" />,
    onClose: close,
    footer: (
      <>
        {file && !readOnly && (
          <>
            <Tooltip state={changeTitle('rename')}>
              <button
                className="btn btn-ghost"
                disabled={!canChange}
                aria-pressed={renaming || undefined}
                onClick={() => setRenaming((r) => !r)}
              >
                <Pencil aria-hidden="true" /> Rename
              </button>
            </Tooltip>
            <Tooltip state={changeTitle('delete')}>
              <button className="btn btn-ghost" disabled={!canChange} onClick={() => void remove()}>
                <Trash2 aria-hidden="true" /> Delete
              </button>
            </Tooltip>
            {note && <span className="cw-actions-sep" aria-hidden="true" />}
          </>
        )}
        <span
          className={`code-foot-note grow${justSaved ? ' saved' : ''}${problem && !saving && !changing && !readOnly && !newer ? ' problem' : ''}`}
          role="status"
        >
          {(saving || changing) && <Spinner decorative />}
          {problem && !saving && !changing && !readOnly && !newer && <CircleAlert aria-hidden="true" />}
          <span>{note}</span>
        </span>
        {/* While a newer version waits on a choice, the banner's two buttons are the way back. */}
        {dirty && !readOnly && !newer && (
          <button className="btn" disabled={saving} onClick={() => void revert()}>
            Revert
          </button>
        )}
        <button className="btn" disabled={saving || changing} onClick={close}>
          Close
        </button>
        {!readOnly && (
          <Tooltip shortcut={dirty && !newer && !changing ? 'save' : undefined}>
            <button
              className="btn btn-primary code-save"
              disabled={!dirty || !!newer || changing}
              aria-disabled={saving || undefined}
              onClick={() => void save()}
              aria-keyshortcuts={SAVE_KEYS}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </Tooltip>
        )}
      </>
    ),
    body: (
      <div className="code-dialog" ref={body}>
        {renaming && file && !readOnly && (
          <PathForm label="Rename to" initial={path} submit="Rename" onSubmit={rename} onCancel={() => setRenaming(false)} />
        )}
        {file ? (
          <CodeEditor
            value={text}
            onChange={(v) => {
              setEdit(v);
              setSaved(false);
              setProblem(null);
            }}
            readOnly={!!readOnly}
            locked={saving || changing}
            label={`${path}${readOnly ? ', read only' : ''}`}
            height="100%"
            onSave={() => void latest.current()}
            saveHint={dirty && !newer ? 'saves' : null}
            language={language}
            checked={false}
            // An endpoint wraps as it does in the Endpoints panel, sharing its choice: its starter's lines run past the
            // editor's room on a laptop-sized window (#5242).
            wrapScope={isEndpointFile(path) ? 'endpoint' : undefined}
            intel={!readOnly && codeIntelFile(path) ? intel : undefined}
            completeFor={path}
            handle={editor}
            onSpotsLost={onSpotsLost}
            chat={chat}
          />
        ) : (
          <SourceLoading failed={!!failed} what={path} onRetry={() => setReload((n) => n + 1)} />
        )}
        {failed && !file && <p className="cw-read-failed">{failed}</p>}
        {kept.offer && file && (
          <RecoveredCodeOffer offer={kept.offer} onUse={kept.use} onDiscard={kept.discard} busy={saving || changing} />
        )}
        {newer && (
          <div className="scope-note danger source-stale" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="grow">
              <strong>{CHANGED_ON_DISK}</strong> Saving your edits would replace the newer version. If you use the newer version, Undo
              brings your edits back.
            </span>
            <button className="btn btn-sm" disabled={saving} onClick={useNewer}>
              Use the newer version
            </button>
            <button className="btn btn-sm" disabled={saving} onClick={keepMine}>
              Keep my edits
            </button>
          </div>
        )}
      </div>
    )
  });
}
