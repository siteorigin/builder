import './SourceModal.css';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
  type RefObject
} from 'react';
import { CircleAlert, CircleCheck, Code, FileCode2, FileText, ListPlus, Lock, PackagePlus, Sparkles } from 'lucide-react';
import { applyOps, api, markDraft, setState, useStore, confirmDialog, warningsToast, clearWarningsToast, toast } from '../store';
import { CODE_DRAFT } from '../lib/pending';
import { Field, Modal, Spinner, Tabs } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { insert, insertPlan } from '../lib/actions';
import { prepareCodeForSave } from '../lib/code';
import { useAddPackage, type AddPackage, type AddingPackage } from '../lib/add-package';
import { missingPackageOf } from '@shared/code-workspace';
import { CodeEditor, type CodeEditorHandle } from '../components/CodeEditor';
import {
  PropSchemaEditor,
  hiddenEdits,
  propertiesFromRows,
  renamesFromRows,
  rowsFromProperties,
  schemaProblems,
  type SchemaRow
} from './PropSchemaEditor';
import { propertiesHash } from '@shared/ops';
import { CODE_STARTER, CODE_STARTER_PROPERTIES } from '@shared/code-starter';
import { pageFile } from '@generator/index';
import { EXTERNAL_SOURCE_REFUSED, type CodePropsTaken, type SourceManifest } from '@shared/api';
import { CUSTOM_DIR } from '@shared/component-paths';
import {
  MAX_PROPERTIES,
  codePropsSync,
  declareFromCode,
  defaultsForCode,
  removeProperties,
  sourceDefaults,
  starterUntouched,
  unsavedDefaults,
  writeDefaultsToCode,
  writePropsToCode
} from '../lib/prop-schema';
import { CodeWorkspace, type WorkspaceReveal } from './CodeWorkspace';
import { AiFixButton, AiFixOffer, useAiCodeFix } from './AiCodeFix';
import { RecoveredCodeOffer, useCodeCopy } from '../components/RecoveredCode';
import { CodeReference } from './CodeReference';

/** False once the modal has closed; closing also cancels a fix the AI was asked for and is still working on. */
function useAlive(): () => boolean {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      void api.ai.cancelFix();
    };
  }, []);
  return () => open.current;
}

/** Problems that say what to do next rather than what is wrong in the code. */
const isAdvice = (p: string) =>
  /^(Connect an AI provider|Your code could not be checked|The save did not finish|Creating the component did not finish)/.test(p);
/** Advice about fixing with the AI, marked with the AI's icon. */
const isAiAdvice = (p: string) => /^Connect an AI provider/.test(p);
const CHECK_FAILED = 'Your code could not be checked, so it was not saved. Try again.';
const WRITE_FAILED = 'The save did not finish. Your edits are still here, so you can try again.';
const CREATE_CHECK_FAILED = 'Your code could not be checked, so the component was not created. Try again.';
const CREATE_FAILED = 'Creating the component did not finish. Your work is still here, so you can try again.';
/** Said when the project changed under unsaved edits to the properties: saving those would undo that change. */
const STALE_PROPERTIES =
  'The project changed while you were editing these properties (an undo or the AI). Saving them would undo that: Revert to start again from the saved ones.';

/** Properties fields commit on blur: commit one still being typed in, and return it so it can have focus back. */
const commitField = () => {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !a.closest('.code-props') || !a.matches('input, textarea')) return null;
  a.blur();
  return a;
};
const firstLine = (problems: string[]) => {
  for (const p of problems) {
    const at = /^Line (\d+):/.exec(p);
    if (at) return Number(at[1]);
  }
  return null;
};

/** Runs the real check and shows what it finds. It never writes, whatever the live check last said. */
async function reviewCode(
  code: string,
  alive: () => boolean,
  manifest: SourceManifest,
  ui: { setBusy: (b: boolean) => void; setStatus: (s: string | null) => void; setErrors: (p: string[]) => void; clearLive: () => void }
) {
  ui.setBusy(true);
  try {
    const r = await prepareCodeForSave(code, ui.setStatus, alive, manifest);
    if (!alive()) return;
    if (r.ok) return ui.clearLive();
    // The caret stays where the person left it: each listed problem goes to its line when they choose it.
    ui.setErrors(r.problems);
  } catch {
    ui.setErrors([CHECK_FAILED]);
  } finally {
    ui.setStatus(null);
    ui.setBusy(false);
  }
}

/** Marks a tab with unsaved work. It sits in the tab's own padding, so the tabs never shift and the underline
 *  keeps to the label. */
function TabDot({ on }: { on: boolean }) {
  return on ? <span className="code-dot code-tab-dot" role="img" aria-label="unsaved" /> : null;
}

/** The dialog's badge: a component definition in its own hue (edits reach every page that uses it), a page or a
 *  project file in neutral. */
export function CodeBadge({ kind }: { kind: 'component' | 'page' | 'file' }) {
  return (
    <span className={`code-badge ${kind}`}>
      {kind === 'page' ? <FileCode2 aria-hidden="true" /> : kind === 'file' ? <FileText aria-hidden="true" /> : <Code aria-hidden="true" />}
    </span>
  );
}

export function SourceLoading({ failed, what, onRetry }: { failed: boolean; what: string; onRetry: () => void }) {
  return failed ? (
    <div className="code-loading" role="alert">
      <span>{what} could not be loaded.</span>
      <button className="btn btn-sm" onClick={onRetry}>
        Try again
      </button>
    </div>
  ) : (
    <div className="code-loading" role="status">
      <Spinner decorative /> Loading source…
    </div>
  );
}

/** The dialog's heading: what this is, whether it can be changed, and which file it is. */
export function CodeTitle({ name, file, state }: { name: string; file?: string; state?: 'unsaved' | 'draft' | 'readonly' | null }) {
  return (
    <span className="code-title">
      <span className="code-title-row">
        <span className="code-title-name">{name}</span>
        {(state === 'unsaved' || state === 'draft') && (
          <span className="code-chip unsaved">
            <span className="code-dot" aria-hidden="true" /> {state === 'draft' ? 'Unsaved draft' : 'Unsaved changes'}
          </span>
        )}
        {state === 'readonly' && (
          <span className="code-chip readonly">
            <Lock aria-hidden="true" /> Read only
          </span>
        )}
      </span>
      {file && (
        <Tooltip label={file}>
          <span className="code-title-file">{file}</span>
        </Tooltip>
      )}
    </span>
  );
}

/** Why a save did not happen, in one place. The head line is announced; each located problem is a button that
 *  goes to its line. Focus comes here when the save was asked for from outside the code. */
function SaveProblems({
  problems,
  onGoTo,
  focusRef,
  heading = 'Not saved',
  addPackage
}: {
  problems: string[];
  onGoTo: (line: number) => void;
  focusRef: RefObject<HTMLElement | null>;
  heading?: string;
  /** Adds a package the code imports and the project lacks, from the problem that says so (#4633), in Developer mode. */
  addPackage?: AddPackage;
}) {
  const headId = useId();
  if (!problems.length) return null;
  const faults = problems.filter((p) => !isAdvice(p));
  const advice = problems.filter(isAdvice);
  // Compiler errors each have a line; anything else (a property, a check that failed) is a problem.
  const noun = faults.every((p) => /^Line \d+:/.test(p)) ? 'error' : 'problem';
  return (
    <section ref={focusRef} className="code-problems" aria-labelledby={headId} tabIndex={-1}>
      <p className="code-problems-head" id={headId}>
        <CircleAlert aria-hidden="true" />
        <strong>{heading}</strong>
        {faults.length > 0 && (
          <span className="code-problems-count">
            <span className="sr-only">, </span>
            {`${faults.length} ${noun}${faults.length === 1 ? '' : 's'} to fix`}
          </span>
        )}
      </p>
      {faults.length > 0 && (
        <ul className="code-problems-list">
          {faults.map((p, i) => {
            const at = /^Line (\d+): (.*)$/s.exec(p);
            const missing = addPackage?.can ? missingPackageOf(p) : null;
            return (
              <li key={i} className={missing ? 'code-problem-with-action' : undefined}>
                {at ? (
                  <Tooltip label={`Go to line ${at[1]}`}>
                    <button type="button" className="code-problem" onClick={() => onGoTo(Number(at[1]))}>
                      <span className="code-problem-line">Line {at[1]}</span>
                      <span className="code-problem-text">{at[2]}</span>
                    </button>
                  </Tooltip>
                ) : (
                  <span className="code-problem">
                    <span className="code-problem-text">{p}</span>
                  </span>
                )}
                {missing && addPackage && (
                  <button
                    type="button"
                    className="btn btn-sm code-problem-action"
                    aria-disabled={addPackage.adding?.working || undefined}
                    onClick={() => void addPackage.add(missing)}
                  >
                    <PackagePlus aria-hidden="true" /> Add “{missing}”
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {advice.map((p, i) => (
        <p key={i} className="code-problems-advice">
          {isAiAdvice(p) && <Sparkles aria-hidden="true" />}
          <span>{p}</span>
        </p>
      ))}
    </section>
  );
}

/** A package being added from a problem, or what came of it, said aloud too. */
function AddingPackageLine({ adding }: { adding: AddingPackage }) {
  const text = adding.working
    ? `Adding “${adding.name}”… The website tools are set up again for it, which can take a minute.`
    : adding.ok
      ? (adding.message ?? `Added “${adding.name}”.`)
      : (adding.message ?? 'Nothing was changed.');
  return (
    <p className={`code-problems-adding${!adding.working && !adding.ok ? ' failed' : ''}`} role="status">
      {adding.working && <Spinner decorative />} {text}
    </p>
  );
}

/** Escape in a Properties field cancels that field's text; it never also closes the dialog. */
const keepDialogOnFieldEscape = (e: KeyboardEvent<HTMLDivElement>) => {
  if (e.key === 'Escape' && (e.target as HTMLElement).matches('input, textarea')) e.stopPropagation();
};
const isSaveKey = (e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'key'>) =>
  (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's';
const busyLabel = (status: string | null, writing = 'Saving…') => (status ? 'Checking…' : writing);
/** Progress said with a real ellipsis, whatever the checker wrote. */
const tidy = (status: string | null) => status?.replace(/\.{3}$/, '…') ?? null;
export const SAVE_KEYS = 'Meta+S Control+S';
/**
 * Save as the tooltip's control. A component, not a bare `button`, so the tooltip leaves its native `disabled` alone:
 * the focus keeper reads it, and the busy face (aria-disabled, while a save runs) must not show for a save with nothing to
 * save. The keys show while it can be pressed.
 */
function SaveButton(props: ComponentProps<'button'>) {
  return <button {...props} />;
}
export const saveTitle = (label: string) => `${label} (${api.platform === 'darwin' ? '⌘S' : 'Ctrl+S'})`;
const count = (n: number, one: string) => (n === 1 ? `the ${one}` : `the ${n} ${one}s`);

/** Cmd/Ctrl+S anywhere in the dialog (its header and footer too) runs `run`. The code editor handles its own
 *  press, and a prompt over the dialog is outside it, so neither runs this twice. */
export function useSaveKey(inside: RefObject<HTMLElement | null>, run: () => void) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const dialog = inside.current?.closest('.modal');
    if (!dialog) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isSaveKey(e)) return;
      e.preventDefault();
      latest.current();
    };
    dialog.addEventListener('keydown', onKey as EventListener);
    return () => dialog.removeEventListener('keydown', onKey as EventListener);
  }, [inside]);
}

/**
 * Keeps keyboard focus in the dialog when the control that had it goes away: Save disabling itself once saved or
 * blocked, a conflict note's choice, Revert once nothing is left to revert. Focus goes to the first listed problem
 * when there is one, else to the code, else to the open tab. Focus that is still on something usable is left alone.
 */
export function useFocusKeeper(
  inside: RefObject<HTMLElement | null>,
  alive: () => boolean,
  list: RefObject<HTMLElement | null>,
  fallback: () => void
) {
  const last = useRef<HTMLElement | null>(null);
  const restore = useRef(fallback);
  restore.current = fallback;
  useEffect(() => {
    const dialog = inside.current?.closest('.modal');
    if (!dialog) return;
    const onIn = (e: Event) => (last.current = e.target as HTMLElement);
    dialog.addEventListener('focusin', onIn);
    return () => dialog.removeEventListener('focusin', onIn);
  }, [inside]);
  useEffect(() => {
    const t = setTimeout(() => {
      // A control that disables itself can stay the active element, so disabled counts as gone too.
      const usable = (el: Element | null) => !!el && el !== document.body && el.isConnected && !(el as HTMLButtonElement).disabled;
      const was = last.current;
      if (!alive() || !was || usable(document.activeElement) || usable(was)) return;
      const problem = list.current?.querySelector<HTMLElement>('button.code-problem');
      if (problem) problem.focus();
      else restore.current();
    });
    return () => clearTimeout(t);
  });
}

/** The views of a code component's editor: its Svelte source, its Properties, and the Reference (Developer mode). */
type EditorTab = 'source' | 'manifest' | 'reference';

/** The Reference tab (#4121), when it is shown: what the Builder's conventions are, and the site's variables. */
const referenceTab = (shown: boolean) =>
  shown ? [{ value: 'reference' as const, label: 'Reference', panel: () => <CodeReference /> }] : [];

/** Property problems live in the Properties table, row by row, with its own count: a save refused on them opens
 *  that tab and puts focus on the count, rather than listing the same problems again below. */
function showPropertyProblems(setTab: (t: EditorTab) => void) {
  setTab('manifest');
  setTimeout(() => document.querySelector<HTMLElement>('.code-dialog .schema-problems')?.focus());
}
const propertyNote = (n: number, onTab: boolean, verb: string) =>
  `Fix ${n === 1 ? 'the property problem' : `the ${n} property problems`}${onTab ? ' in the table' : ' on the Properties tab'} to ${verb}.`;

/** The verdict of a refused save, said once and politely; the list itself is not a live region. */
function refusal(problems: string[], heading = 'Not saved'): string {
  if (!problems.length) return '';
  const faults = problems.filter((p) => !isAdvice(p));
  const noun = faults.every((p) => /^Line \d+:/.test(p)) ? 'error' : 'problem';
  return faults.length ? `${heading}. ${faults.length} ${noun}${faults.length === 1 ? '' : 's'} to fix.` : `${heading}. ${problems[0]}`;
}

/** What an editor of one file gives the code workspace to frame it with: its heading, badge, footer and body. */
export interface EditorFrame {
  title: ReactNode;
  icon: ReactNode;
  footer: ReactNode;
  /** A write is under way: nothing closes the dialog until it ends. */
  busy: boolean;
  /** Every way out of the dialog (×, Escape, the backdrop) goes through here, asking about unsaved work first. */
  onClose: () => void;
  body: ReactNode;
}

/**
 * The open editor's way of letting go of its file: asks about unsaved work first (a discard prompt), then runs `then`
 * (another file opens), or does nothing when the person keeps editing. Each editor sets it while it is shown.
 */
export type LeaveGuard = MutableRefObject<((then: () => void) => void) | null>;

/** A code component's editor in the code workspace (CodeWorkspace.tsx): edit the component with its source and its properties. */
export function SourceModal({ definitionId }: { definitionId: string }) {
  return <CodeWorkspace start={{ kind: 'component', definitionId }} />;
}

/**
 * The editor of one code component's Svelte source and properties, framed by the code workspace (`frame`). A
 * component made from its settings shows its generated source, read only.
 */
export function ComponentSourceEditor({
  definitionId,
  frame,
  leave,
  onSaved,
  onDraftDefaults,
  onCodeDirty,
  reveal,
  onSpotsLost
}: {
  definitionId: string;
  frame: (f: EditorFrame) => ReactElement;
  leave: LeaveGuard;
  /** Told after each save that landed, so the preview can show it. */
  onSaved?: () => void;
  /** Told the defaults edited in Properties and not saved yet, by property name, so the preview can show them (#3152). */
  onDraftDefaults?: (defaults: Record<string, unknown>) => void;
  /** Told whether the source has edits not saved yet, which a preview of the saved component does not show. */
  onCodeDirty?: (dirty: boolean) => void;
  /** A line to go to (a check's problem), asked for again with each new `at`. */
  reveal?: WorkspaceReveal | null;
  /** The places `reveal` steps through are no longer known: other source took this one's place. */
  onSpotsLost?: () => void;
}) {
  const def = useStore((s) => s.snapshot?.state.components[definitionId]);
  const developer = useStore((s) => !!s.settings?.developerMode);
  // Fixed by the AI only while AI features are on (#3385) and its provider is set up.
  const canFix = useStore(
    (s) => s.settings?.ai?.enabled !== false && !!s.providers.find((p) => p.id === s.settings?.ai.provider)?.configured
  );
  const [src, setSrc] = useState<{ source: string; hash: string; path: string; editable: boolean } | null>(null);
  // The file was edited outside the app into code with errors, so it was not loaded: what shows is the version that
  // last loaded, and saving waits for the file to be put right rather than write over the edit (#1533).
  const refused = useStore((s) => s.snapshot?.diagnostics.find((d) => d.code === EXTERNAL_SOURCE_REFUSED && d.owner?.id === definitionId));
  const projectDir = useStore((s) => s.snapshot?.dir);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  // The person's edits, or null while there are none. The code shown is never a blank waiting to be saved.
  const [edit, setEdit] = useState<string | null>(null);
  // The stored code the edits were made from. A newer version arriving underneath them is a conflict to settle,
  // never a base to save the older edits onto.
  const [baseHash, setBaseHash] = useState<string | null>(null);
  // An explicit check found nothing wrong: say so, and leave saving to the person.
  const [checkedOk, setCheckedOk] = useState(false);
  const [tab, setTab] = useState<EditorTab>('source');
  // The Reference tab is a code component's, in Developer mode: turned off while it is open, the source shows instead.
  const withReference = developer && def?.kind === 'code';
  const shownTab = tab === 'reference' && !withReference ? 'source' : tab;
  const tabNow = useRef(shownTab);
  tabNow.current = shownTab;
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  // One save at a time: its code and properties are held still from the check through the write.
  const [saving, setSaving] = useState(false);
  const [writing, setWriting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [liveErrors, setLiveErrors] = useState(0);
  const [liveLine, setLiveLine] = useState<number | undefined>();
  // The live check is still to report on the code as it stands: until it does, its last count says nothing.
  const [liveChecking, setLiveChecking] = useState(true);
  // What the code took from $props() when the live check last reported on it, and the code it read.
  const [taken, setTaken] = useState<{ source: string; props: CodePropsTaken | null } | null>(null);
  const editor = useRef<CodeEditorHandle | null>(null);
  // The problems an added package settles go, and the code is checked again with it.
  const addPackage = useAddPackage((name) => {
    setErrors((e) => e.filter((p) => missingPackageOf(p) !== name));
    editor.current?.recheck();
  });
  const body = useRef<HTMLDivElement>(null);
  const problemsList = useRef<HTMLElement | null>(null);
  // A discard prompt still open: a save waits for its answer before it writes anything.
  const discarding = useRef<Promise<boolean | null> | null>(null);
  const latest = useRef({ leave: (_then: () => void, _closing: boolean, _stay?: () => void) => {}, save: () => {}, request: () => {} });
  useSaveKey(body, () => latest.current.request());
  // Closing the editor cancels a fix the AI is still working on, and a save in progress.
  const alive = useAlive();
  useFocusKeeper(body, alive, problemsList, () =>
    tabNow.current === 'source' && editor.current
      ? editor.current.focus()
      : document.getElementById(`source-tab-${tabNow.current}`)?.focus()
  );
  const [rows, setRows] = useState<SchemaRow[]>(() => rowsFromProperties(def?.properties ?? {}));
  // The stored properties the rows were made from: what their edits are measured, and saved, against.
  const [savedProps, setSavedProps] = useState(() => JSON.stringify(def?.properties ?? {}));
  // A Properties field being typed in: its text commits when Save is pressed, so Save is ready already.
  const [typing, setTyping] = useState(false);
  // Re-read when the stored source changes; unsaved edits are kept.
  useEffect(() => {
    let current = true;
    // A failure stands until a read succeeds: while a retry is on its way, the code shown is still unconfirmed.
    setLoading(true);
    api.project.readSource(definitionId).then(
      (r) => {
        if (!current) return;
        setSrc(r);
        setLoadFailed(false);
        setLoading(false);
        setEdit((e) => (e === r.source ? null : e));
      },
      () => current && (setLoadFailed(true), setLoading(false))
    );
    return () => {
      current = false;
    };
  }, [definitionId, def?.source, reload]);
  // A saved (or undone) manifest replaces the rows, unless there are unsaved edits to them or one is being typed.
  // Those keep the schema they were made from as their baseline, so a change underneath them (undo, the AI, an edit
  // outside the app) is seen.
  const propsKey = JSON.stringify(def?.properties ?? {});
  // A rename is an edit even when the schemas read the same, and so are two rows with one name.
  const propsDirty = JSON.stringify(propertiesFromRows(rows)) !== savedProps || renamesFromRows(rows).length > 0 || hiddenEdits(rows);
  // The code is checked against the properties as edited, with the component's own axes.
  const manifest: SourceManifest = { definitionId, properties: propertiesFromRows(rows) };
  // Text still being typed in a field is an edit made from that baseline too.
  const propsStale = (propsDirty || typing) && propsKey !== savedProps;
  // The stored properties last taken into account: only a change since then refreshes the rows, so a snapshot that
  // arrives after a save never puts back the properties from before it.
  const seenKey = useRef(propsKey);
  // The project revision while the rows were last clean: a rename moves placement content by name, so it is saved
  // only onto the project its edits were made against.
  const revision = useStore((s) => s.snapshot?.revision);
  const cleanAt = useRef(revision);
  // Rows replaced from the stored schema start a new generation: an edit still on its way from a field of the rows
  // before (a field that commits as it unmounts) is dropped rather than put back over them.
  const generation = useRef(0);
  const made = generation.current;
  const latestDef = useRef(def);
  latestDef.current = def;
  useEffect(() => {
    if (propsDirty || typing) return;
    // Only ever forward: a push the store has yet to receive must not undo what a save already recorded.
    cleanAt.current = Math.max(cleanAt.current ?? 0, revision ?? 0);
    if (propsKey === seenKey.current) return;
    seenKey.current = propsKey;
    if (propsKey === savedProps) return;
    generation.current++;
    setRows(rowsFromProperties(def?.properties ?? {}));
    setSavedProps(propsKey);
  }, [propsKey, propsDirty, typing, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Take the stored schema as it is now, dropping the edits made to the rows. Unsaved Svelte source is kept. */
  const reloadProps = () => {
    const now = JSON.stringify(latestDef.current?.properties ?? {});
    generation.current++;
    setRows(rowsFromProperties(latestDef.current?.properties ?? {}));
    setSavedProps(now);
    seenKey.current = now;
    setErrors([]);
  };
  // The defaults edited in Properties and not saved yet, of the properties saved under the same name and type: what
  // the preview shows in place of the saved ones until the save.
  // None while the saved properties changed under the edits: those are measured against a schema no longer saved.
  const draftDefaults = JSON.stringify(
    src?.editable && propsKey === savedProps ? unsavedDefaults(rows, JSON.parse(savedProps) as Record<string, unknown>) : {}
  );
  const toldDefaults = useRef(onDraftDefaults);
  toldDefaults.current = onDraftDefaults;
  useEffect(() => toldDefaults.current?.(JSON.parse(draftDefaults) as Record<string, unknown>), [draftDefaults]);
  useEffect(() => () => toldDefaults.current?.({}), []);
  const code = edit ?? src?.source ?? '';
  const codeDirty = !!src && edit !== null && edit !== src.source;
  const dirty = !!src && (codeDirty || propsDirty || typing);
  // A fix the author asked the AI for: offered to look at, never saved by itself (#4118).
  const aiFix = useAiCodeFix(code, alive, definitionId);
  const toldCode = useRef(onCodeDirty);
  toldCode.current = onCodeDirty;
  useEffect(() => toldCode.current?.(codeDirty), [codeDirty]);
  useEffect(() => () => toldCode.current?.(false), []);
  // A line asked for (a check's problem), gone to once the source is read. Declared before the removed-component
  // early return, so the hooks run in the same order either way.
  const revealTo = useRef<((to: WorkspaceReveal) => void) | null>(null);
  const loaded = !!src;
  useEffect(() => {
    // The editor counts columns from 0, a spot from 1.
    if (reveal && loaded) revealTo.current?.(reveal);
  }, [reveal?.at, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the project (closing the window, quitting) asks about unsaved code, as closing this editor does.
  const unsavedCode = !!src?.editable && dirty;
  useEffect(() => {
    markDraft(CODE_DRAFT, unsavedCode);
    return () => markDraft(CODE_DRAFT, false);
  }, [unsavedCode]);
  useEffect(() => {
    if (edit === null) setBaseHash(null);
  }, [edit]);
  // Unsaved code kept for a crash (#3838), and taken back as this component's code is read again after one: made over the
  // code as it is now, so it is no conflict.
  const kept = useCodeCopy({
    key: `code:component:${definitionId}`,
    label: `Edit the code of ${def?.name ?? 'a component'}`,
    saved: src?.editable ? src.source : null,
    edit,
    restore: (t) => {
      setEdit(t);
      setBaseHash(src?.hash ?? null);
      setCheckedOk(false);
      setSaved(false);
    },
    revert: () => setEdit(null)
  });
  // Edits made from an older version of the code (an undo, the AI or an outside edit changed it since).
  const codeStale = codeDirty && !!baseHash && !!src && src.hash !== baseHash;
  if (!def) {
    // Removed while it was open (an undo, the AI, another window): the code that was being edited stays on screen to
    // copy, and leaving it asks first, since nothing can save it now.
    const drop = (then: () => void) =>
      !dirty
        ? then()
        : void confirmDialog({
            title: 'Discard the changes you were making?',
            body: codeDirty
              ? 'Its component is no longer in the project, so your changes can’t be saved. Copy the code first to keep it.'
              : 'Its component is no longer in the project, so your changes to its properties can’t be saved.',
            details: [{ kind: 'final', text: 'The changes can’t be brought back.' }],
            confirmLabel: 'Discard changes',
            cancelLabel: 'Keep it open',
            tone: 'caution',
            icon: 'discard'
          }).then((ok) => ok === true && then());
    leave.current = drop;
    const closeGone = () => drop(() => setState({ modal: null }));
    // Nothing is left to save: Cmd/Ctrl+S does nothing here, and closing still asks first.
    latest.current = { leave: (then) => drop(then), save: () => {}, request: () => {} };
    return frame({
      title: <CodeTitle name="Component removed" state={src ? 'readonly' : null} />,
      icon: <CodeBadge kind="component" />,
      busy: false,
      onClose: closeGone,
      footer: (
        <>
          <span className="code-foot-note grow">
            <span>
              {codeDirty
                ? 'This component was removed. Copy your code to keep it.'
                : dirty
                  ? 'This component was removed, so your changes to its properties can’t be saved.'
                  : 'This component is no longer in the project.'}
            </span>
          </span>
          <button className="btn" onClick={closeGone}>
            Close
          </button>
        </>
      ),
      body: (
        <div className="code-dialog" ref={body}>
          {src ? (
            <CodeEditor value={code} readOnly label="The removed component’s code, read only" height="100%" />
          ) : (
            <div className="code-loading">This component is no longer in the project.</div>
          )}
        </div>
      )
    });
  }
  const changed = codeDirty && propsDirty ? 'code and properties' : codeDirty ? 'code' : 'properties';
  // Unsaved code is never lost to Escape, the backdrop, × or another file: ask first. Nothing leaves during the write.
  const leaveNow = (then: () => void, closing: boolean, stay?: () => void) => {
    if (writing || discarding.current) return stay?.();
    if (!dirty || !src?.editable) return then();
    const asked = confirmDialog({
      title: 'Discard your changes?',
      body: closing ? `The editor closes without saving your changes to the ${changed}.` : `Your changes to the ${changed} are not saved.`,
      subject: def.name,
      subjectKind: 'component',
      details: [
        { kind: 'keep', text: 'The last saved version stays on your site.' },
        { kind: 'final', text: 'Unsaved changes can’t be brought back.' }
      ],
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      tone: 'caution',
      icon: 'discard'
    });
    discarding.current = asked;
    void asked.then((ok) => {
      discarding.current = null;
      if (ok === true) then();
      else stay?.();
    });
  };
  const close = () => leaveNow(() => setState({ modal: null }), true);
  // A property field still being typed in commits first, so its text counts as an edit.
  const requestLeave = (then: () => void, closing = false, stay?: () => void) =>
    commitField() ? void setTimeout(() => latest.current.leave(then, closing, stay)) : leaveNow(then, closing, stay);
  /** Code added to the AI chat (#4545) closes the editor as Close does, and says whether it closed. */
  const chatLeave = (after: (left: boolean) => void) =>
    requestLeave(
      () => (setState({ modal: null }), after(true)),
      true,
      () => after(false)
    );
  const requestClose = () => requestLeave(() => setState({ modal: null }), true);
  leave.current = (then) => requestLeave(then);
  const goToLine = (line: number, column?: number) => {
    setTab('source');
    setTimeout(() => editor.current?.goTo(line, column));
  };
  revealTo.current = (to) => {
    setTab('source');
    setTimeout(() => editor.current?.goToSpot(to.spots, to.index, { focus: to.focus }));
  };
  const changeCode = (v: string) => {
    setEdit(v);
    setBaseHash((b) => b ?? src?.hash ?? null);
    setCheckedOk(false);
    setSaved(false);
    setErrors((e) => (e.length ? [] : e));
  };
  const changeRows = (next: SchemaRow[]) => {
    if (made !== generation.current) return;
    setRows(next);
    setSaved(false);
    setCheckedOk(false);
    setErrors((e) => (e.length ? [] : e));
  };
  /** Declare the properties from the code (or remove those it never reads), then show the result to review. */
  const syncRows = (edit: (rows: SchemaRow[]) => SchemaRow[]) => {
    setRows(edit);
    setSaved(false);
    setCheckedOk(false);
    setErrors((e) => (e.length ? [] : e));
    setTab('manifest');
  };
  /** Write the properties' defaults into the code, then show the result to review (Undo in the editor takes it back). */
  const syncCode = (next: string) => {
    changeCode(next);
    setTab('source');
  };
  /** Settle a code conflict: take the newer code (Undo in the editor brings the edits back), or keep the edits. */
  const takeNewerCode = () => {
    setEdit(null);
    setErrors([]);
    setCheckedOk(false);
  };
  const keepMyCode = () => setBaseHash(src?.hash ?? null);
  const revert = async () => {
    const ok = await confirmDialog({
      title: 'Revert your changes?',
      body: `The ${changed} ${changed === 'code' ? 'goes' : 'go'} back to the last saved version. The editor stays open.`,
      subject: def.name,
      subjectKind: 'component',
      details: [
        ...(codeDirty ? [{ kind: 'undo' as const, text: 'Undo in the code editor brings your code changes back.' }] : []),
        ...(propsDirty ? [{ kind: 'final' as const, text: 'Property changes can’t be brought back.' }] : [])
      ],
      confirmLabel: 'Revert changes',
      cancelLabel: 'Keep editing',
      // Code alone comes back with Undo, so only a reset of the properties is a loss.
      tone: propsDirty ? 'caution' : 'neutral',
      icon: 'revert'
    });
    if (ok !== true) return;
    setEdit(null);
    reloadProps();
  };
  const save = async () => {
    if (!src?.editable || !dirty || saving || aiFix.busy() || refused) return;
    setErrors([]);
    setSaved(false);
    if (propsStale) return setTab('manifest');
    if (codeStale) return setTab('source');
    if (propsDirty && schemaProblems(rows, { variantAxes: def?.variantAxes }).length) return showPropertyProblems(setTab);
    let wrote = false;
    setSaving(true);
    try {
      const r = await prepareCodeForSave(code, setStatus, alive, manifest);
      if (!r.ok) return setErrors(r.problems);
      // A default the code writes, changed in the code alone, moves the property's default with it, so placements that
      // follow the default show the new one (#2831). What the stored code wrote is read the same way the saved code was,
      // before the checks below that must come after the last wait.
      const codeBefore =
        codeDirty && r.props ? (await api.project.validateSource(src.source, manifest).catch(() => null))?.props : undefined;
      while (discarding.current) if ((await discarding.current) === true) return;
      if (!alive()) return;
      // The file was edited outside the app while the code was checked: the banner says so, and nothing is written.
      if (useStore.getState().snapshot?.diagnostics.some((d) => d.code === EXTERNAL_SOURCE_REFUSED && d.owner?.id === definitionId)) return;
      const synced = sourceDefaults(rows, JSON.parse(savedProps) as Record<string, unknown>, codeBefore, r.props);
      const properties = propsDirty || synced !== rows ? propertiesFromRows(synced) : undefined;
      // A renamed property takes every placement's content with it.
      const renames = properties ? renamesFromRows(synced) : [];
      // Edits to properties that changed since the rows were made would undo that change, whatever it was.
      const snap = useStore.getState().snapshot;
      const storedKey = JSON.stringify(snap?.state.components[definitionId]?.properties ?? {});
      if (properties && (storedKey !== savedProps || (renames.length && snap?.revision !== cleanAt.current)))
        return (setErrors([STALE_PROPERTIES]), setTab('manifest'));
      wrote = true;
      setWriting(true);
      // The schema the rows were edited from: the engine refuses the save if the stored one changed meanwhile.
      const schema = properties
        ? { properties, expectedPropertiesHash: propertiesHash(JSON.parse(savedProps)), ...(renames.length ? { renames } : {}) }
        : {};
      // Saved onto the version the edits were made from: the engine refuses it if the stored code moved meanwhile.
      if (
        !(await applyOps(
          [{ type: 'component.updateSource', definitionId, source: r.source, expectedHash: baseHash ?? src.hash, ...schema }],
          `Edit ${def.name} source`,
          undefined,
          properties ? snap?.revision : undefined
        ))
      )
        return setErrors([WRITE_FAILED]);
      if (properties) {
        // Show the schema as the engine stored it (filled defaults, trimmed labels), even when nothing changed.
        // The write has landed. If this refresh fails, the next project update brings the stored schema.
        const fresh = await api.project.snapshot().catch(() => null);
        const stored = fresh?.state.components[definitionId]?.properties;
        if (stored) {
          cleanAt.current = Math.max(cleanAt.current ?? 0, fresh.revision);
          // The store still showing the properties from before the save is behind: its next push is this save, not
          // a change to show. Anything else it shows by now is newer, and refreshes the rows.
          const now = JSON.stringify(useStore.getState().snapshot?.state.components[definitionId]?.properties ?? {});
          seenKey.current = now === storedKey ? now : JSON.stringify(stored);
          generation.current++;
          setRows(rowsFromProperties(stored));
          setSavedProps(JSON.stringify(stored));
        }
      }
      // Save disables itself once the refreshed code shows nothing left to save; the focus keeper hands focus on.
      setSaved(true);
      onSaved?.();
      if (r.warnings?.length) warningsToast('Saved', r.warnings, definitionId);
      else clearWarningsToast(definitionId);
    } catch {
      setErrors([wrote ? WRITE_FAILED : CHECK_FAILED]);
    } finally {
      setStatus(null);
      setWriting(false);
      setSaving(false);
    }
  };
  // The label, the note and the handler all read this one settled count.
  const settledErrors = liveChecking ? 0 : liveErrors;
  // Code with errors is never saved, and saving never sends it to the AI (#4118): Save shows the errors.
  const reviewing = dirty && settledErrors > 0;
  // The check has listed errors: Save waits for an edit (or the AI's fix, taken into the editor).
  const listed = errors.some((p) => !isAdvice(p));
  // The code on screen could not be brought up to date: what it is based on is unknown until it loads.
  const refreshFailed = loadFailed && !!src;
  // Property problems the table shows in place. Text still being typed counts once it commits, which Save does.
  const propIssues = propsDirty && !typing ? schemaProblems(rows, { variantAxes: def?.variantAxes }).length : 0;
  // Save waits: for an edit when the listed errors can't be repaired here, for a choice between two versions, for
  // the latest code to load, for the file edited outside the app to be put right, or for the property problems to be fixed.
  // A newer version of the code is in the project but not yet in the editor: saving waits for it to load.
  const behind = !!src?.editable && def.kind === 'code' && src.source !== (def.source ?? '');
  const blocked = (reviewing && listed) || codeStale || refreshFailed || !!refused || behind || propIssues > 0;
  // The AI is offered for code with errors that could be saved once fixed: its fix goes into the editor, not the file.
  // A property conflict is no fault in the code: it never makes the code one to fix.
  const codeListed = errors.some((p) => !isAdvice(p) && p !== STALE_PROPERTIES);
  const fixable =
    canFix && !!src?.editable && dirty && (settledErrors > 0 || codeListed) && !codeStale && !refreshFailed && !refused && !behind;
  const takeFix = (fixed: string) => {
    changeCode(fixed);
    setTab('source');
  };
  const reviewErrors = () => {
    if (saving || aiFix.busy()) return;
    const line = firstLine(errors);
    if (line) return goToLine(line);
    void reviewCode(code, alive, manifest, {
      setBusy: setSaving,
      setStatus,
      setErrors,
      clearLive: () => (setLiveErrors(0), setCheckedOk(true))
    });
  };
  // Cmd/Ctrl+S from a Properties field saves what is typed in it. An edit the live check has not reported on yet
  // goes to the real check, which decides on the code as it is now. While Save is disabled, so is the shortcut.
  const requestSave = () => {
    if (!src?.editable || blocked || aiFix.busy()) return;
    // Newer properties are waiting: Save takes you to the notice that settles it.
    if (propsStale) {
      setTab('manifest');
      return void setTimeout(() => document.querySelector<HTMLElement>('.code-dialog .source-stale.props .btn')?.focus());
    }
    if (reviewing && !editor.current?.checking()) return reviewErrors();
    const field = commitField();
    if (!field) return void save();
    setTimeout(() => {
      latest.current.save();
      field.focus();
    });
  };
  latest.current = { leave: leaveNow, save: () => void save(), request: requestSave };
  // Saved stays on screen only while nothing new is waiting, typed-in-but-uncommitted fields included.
  const justSaved = saved && !dirty && !status && !refused;
  const busy = !!status || writing || aiFix.fixing;
  const action = reviewing ? 'Review errors' : 'Save';
  const orAi = fixable ? ', or choose Fix with AI to see what it would change' : '';
  // What the footer says, in order of what matters most right now.
  const footNote = () => {
    if (status) return tidy(status);
    if (writing) return 'Saving…';
    if (aiFix.fixing) return 'The AI is working on a fix. Nothing is saved until you choose.';
    if (refused)
      return refused.severity === 'error'
        ? 'Showing the last version that loaded. Saving waits until the file on disk is fixed.'
        : 'Showing the last version that loaded. Saving waits until the file on disk loads.';
    if (behind) return 'Loading the latest code…';
    if (justSaved) return 'Saved. Every page using this component is updated.';
    if (!dirty) return 'No unsaved changes';
    if (refreshFailed) return 'Saving waits until the latest code loads.';
    if (codeStale) return 'Choose which version of the code to keep before saving.';
    if (propsStale) return 'Reload the current properties before saving.';
    if (propIssues) return propertyNote(propIssues, tab === 'manifest', 'save');
    if (aiFix.offer?.fix.ok) return 'Use the AI’s fix to review it in the editor, or keep your code. Nothing is saved yet.';
    if (blocked) return `Fix ${count(settledErrors, 'error')} listed above${orAi}, then save.`;
    if (listed) return `Fix what is listed above${orAi}, then save again.`;
    if (errors.length) return 'Try saving again.';
    if (checkedOk) return 'Your code passed the check. Save to update every page using this component.';
    if (reviewing)
      return `Fix ${count(settledErrors, 'error')}${liveLine && settledErrors === 1 ? ` on line ${liveLine}` : ''} to save${orAi}.`;
    return 'Save checks your code, then updates every page using this component.';
  };
  const note = footNote();
  const saveHint = !dirty || blocked || propsStale || aiFix.fixing ? null : reviewing ? 'reviews errors' : 'saves';
  return frame({
    busy: writing,
    title: <CodeTitle name={def.name} file={src?.path} state={!src ? null : !src.editable ? 'readonly' : dirty ? 'unsaved' : null} />,
    icon: <CodeBadge kind="component" />,
    onClose: requestClose,
    footer: src?.editable ? (
      <>
        <span className={`code-foot-note grow${justSaved ? ' saved' : ''}`} role="status">
          {busy ? <Spinner decorative /> : justSaved ? <CircleCheck aria-hidden="true" /> : null}
          <span>{note}</span>
        </span>
        {dirty && (
          <button className="btn" disabled={saving} onClick={() => void revert()}>
            Revert
          </button>
        )}
        <button className="btn" disabled={writing} onClick={requestClose}>
          Close
        </button>
        {(fixable || aiFix.fixing) && (
          <AiFixButton fixing={aiFix.fixing} disabled={saving || !!aiFix.offer} onClick={() => !saving && aiFix.ask()} />
        )}
        {/* While a save runs the button keeps focus (aria-disabled), so the keyboard is never dropped mid-save. */}
        <Tooltip shortcut="save" side="top">
          <SaveButton
            className="btn btn-primary code-save"
            disabled={!dirty || blocked || aiFix.fixing}
            aria-disabled={saving || undefined}
            onClick={requestSave}
          >
            {saving ? busyLabel(status) : blocked ? 'Save' : action}
          </SaveButton>
        </Tooltip>
      </>
    ) : (
      <>
        <span className="code-foot-note grow">
          <span>
            {src ? 'Generated from this component’s settings. To edit a copy of it, choose Convert to code in the Inspector.' : ''}
          </span>
        </span>
        <button className="btn" onClick={close}>
          Close
        </button>
      </>
    ),
    body: (
      <div className="code-dialog" ref={body}>
        <Tabs
          value={shownTab}
          onChange={setTab}
          label="Source views"
          idBase="source"
          keepMounted
          panelClassName="code-panel"
          options={[
            {
              value: 'source',
              label: 'Svelte source',
              extra: src?.editable ? <TabDot on={codeDirty} /> : undefined,
              panel: () =>
                src?.editable ? (
                  <CodeEditor
                    value={code}
                    onChange={changeCode}
                    locked={saving || aiFix.fixing}
                    label={`${def.name} Svelte source`}
                    height="100%"
                    onSave={requestSave}
                    saveHint={saveHint}
                    onErrorCount={(n, line) => (setLiveErrors(n), setLiveLine(line))}
                    onChecking={setLiveChecking}
                    onProps={(props, checked) => setTaken({ source: checked, props })}
                    problemsShown={errors.some((p) => /^Line \d+:/.test(p))}
                    onAddPackage={addPackage.can ? (name) => void addPackage.add(name) : undefined}
                    manifest={manifest}
                    completeFor={src.path}
                    handle={editor}
                    onSpotsLost={onSpotsLost}
                    chat={{ path: src.path, leave: chatLeave }}
                  />
                ) : src ? (
                  <CodeEditor
                    value={src.source}
                    readOnly
                    label={`${def.name} Svelte source, read only`}
                    height="100%"
                    handle={editor}
                    onSpotsLost={onSpotsLost}
                    chat={src.path ? { path: src.path, leave: chatLeave } : undefined}
                  />
                ) : (
                  <SourceLoading failed={loadFailed && !loading} what="This component’s source" onRetry={() => setReload((n) => n + 1)} />
                )
            },
            {
              value: 'manifest',
              label: `Properties (${src?.editable ? rows.length : Object.keys(def.properties).length})`,
              extra: src?.editable ? <TabDot on={propsDirty} /> : undefined,
              panel: () =>
                src?.editable ? (
                  <div className="code-props" onKeyDown={keepDialogOnFieldEscape}>
                    <PropSchemaEditor
                      rows={rows}
                      onChange={changeRows}
                      readOnly={saving}
                      onTyping={setTyping}
                      variantAxes={def.variantAxes}
                    />
                  </div>
                ) : (
                  <pre className="code-view" tabIndex={0}>
                    {JSON.stringify(
                      {
                        properties: def.properties,
                        parts: def.parts,
                        variants: Object.fromEntries(
                          Object.entries(def.variantAxes ?? {}).map(([axis, a]) => [axis, Object.keys(a.options)])
                        )
                      },
                      null,
                      2
                    )}
                  </pre>
                )
            },
            ...referenceTab(withReference)
          ]}
        />
        {refreshFailed && (
          <div className="scope-note danger source-stale" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="grow">
              <strong>Couldn’t load the latest code.</strong> What you see may be out of date, so saving waits until it loads.
              {dirty ? ' Your edits stay.' : ''}
            </span>
            <button className="btn btn-sm" disabled={loading} onClick={() => setReload((n) => n + 1)}>
              {loading ? 'Loading…' : 'Try again'}
            </button>
          </div>
        )}
        {refused && (
          <div className="scope-note danger source-stale" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="grow">
              <strong>
                {refused.severity === 'error'
                  ? 'The file on disk has an edit that was not loaded.'
                  : 'The file on disk has an edit that is waiting to load.'}
              </strong>{' '}
              This is the last version that loaded{dirty ? ', and your edits are based on it' : ''}. {refused.message}
            </span>
            {projectDir && refused.site && (
              <button className="btn btn-sm" onClick={() => void api.projects.reveal(`${projectDir}/${refused.site}`)}>
                Show file
              </button>
            )}
          </div>
        )}
        {kept.offer && src?.editable && <RecoveredCodeOffer offer={kept.offer} onUse={kept.use} onDiscard={kept.discard} busy={saving} />}
        {codeStale && (
          <div className="scope-note danger source-stale" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="grow">
              <strong>This code changed since you started editing it.</strong> The editor still shows your edits, and saving them would
              replace the newer version. If you use the newer code, Undo brings your edits back.
            </span>
            <button className="btn btn-sm" disabled={saving} onClick={takeNewerCode}>
              Use the newer code
            </button>
            <button className="btn btn-sm" disabled={saving} onClick={keepMyCode}>
              Keep my edits
            </button>
          </div>
        )}
        {propsStale && (
          <div className="scope-note danger source-stale props" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="grow">
              <strong>These properties changed since you started editing them.</strong> Saving your edits would replace{' '}
              {changedProps(JSON.parse(savedProps), def.properties)}. Reload to see the current properties; your source edits stay.
            </span>
            <button className="btn btn-sm" disabled={saving} onClick={reloadProps}>
              Reload properties
            </button>
          </div>
        )}
        {src?.editable && (
          <CodePropsNote
            rows={rows}
            taken={taken?.props && sameCode(taken.source, code) ? { source: taken.source, props: taken.props } : null}
            // A newer version of the code or the properties on its way, or one refused: settle that first.
            disabled={saving || aiFix.fixing || loading || refreshFailed || !!refused || codeStale || propsStale || behind}
            onRows={syncRows}
            onCode={syncCode}
            onReview={() => setTab('manifest')}
            stored
          />
        )}
        {aiFix.offer && src?.editable && <AiFixOffer offer={aiFix.offer} disabled={saving} onUse={takeFix} onDismiss={aiFix.dismiss} />}
        <SaveProblems problems={errors} onGoTo={goToLine} focusRef={problemsList} addPackage={addPackage} />
        {addPackage.adding && <AddingPackageLine adding={addPackage.adding} />}
        <span className="sr-only" role="status">
          {refusal(errors)}
        </span>
      </div>
    )
  });
}

/** Names joined for a sentence: “a”, “a and b”, “a, b and c”. */
const joined = (names: string[]) => {
  // A long list says how many more there are, so the note never crowds out the editor.
  const shown = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
};
/** Code as the editor holds it, with its line endings made one, for telling whether a check read this code. */
const sameCode = (a: string, b: string) => a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/** A default as the note quotes it. */
const quoted = (v: unknown) =>
  typeof v === 'string' ? `“${v.length > 40 ? `${v.slice(0, 39)}…` : v}”` : typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v);

/**
 * Where the properties and the props the code takes disagree, with one action that declares the props the code takes
 * (each undeclared one added, each default the code writes taken, and the properties `untouched` says nothing has
 * been done to removed when the code never reads them). The other properties it never reads are removed in the
 * Properties tab, with that tab's Undo, or here for a new component's, which nothing has set yet. Either action shows
 * its result in the Properties tab, to review before saving, and works out what it does from the rows as they are
 * when it is pressed. The other way round, a default the properties have that the code writes otherwise is written
 * into the code (#3152), shown in the Source tab, where Undo takes it back, and so are the properties it never reads,
 * written into its `$props()` with their defaults rather than removed (#5239). `taken` is what the check found in the
 * code as it stands, or null while it has yet to say.
 */
function CodePropsNote({
  rows,
  taken,
  disabled,
  onRows,
  onCode,
  onReview,
  untouched,
  stored
}: {
  rows: SchemaRow[];
  /** What the check found in the code, and the code it read (which the defaults' places in it are offsets into). */
  taken: { source: string; props: CodePropsTaken } | null;
  disabled: boolean;
  onRows: (edit: (rows: SchemaRow[]) => SchemaRow[]) => void;
  /** Put this code in the editor: the code with the properties' defaults written into it (#3152). */
  onCode?: (code: string) => void;
  /** Show the properties to remove the unread ones by hand. */
  onReview: () => void;
  /** Properties nothing has been done to yet (a new component's starter ones), which declaring removes when unread. */
  untouched?: (row: SchemaRow) => boolean;
  /** The properties are saved ones, which placements may have set: unread ones are removed by hand. */
  stored?: boolean;
}) {
  if (!taken) return null;
  const plan = (r: SchemaRow[]) => {
    const sync = codePropsSync(r, taken.props);
    const declares = sync.add.length > 0 || sync.defaults.length > 0;
    const drop = declares && untouched ? r.filter((x) => sync.unread.includes(x.name.trim()) && untouched(x)) : [];
    const unread = sync.unread.filter((n) => !drop.some((x) => x.name.trim() === n));
    return { sync, declares, drop, unread, fits: r.length - drop.length + sync.add.length <= MAX_PROPERTIES };
  };
  const { sync, declares, drop, unread, fits } = plan(rows);
  // The properties' own defaults, written into the code in place of the ones it writes: also those the properties
  // could not take from the code (a number outside a property's range, a choice).
  const writes = onCode ? defaultsForCode(rows, taken.props, taken.source) : [];
  const toCode = writeDefaultsToCode(taken.source, writes);
  // The properties it never reads, written into the code's $props() rather than removed (#5239): also a starter one
  // declaring would remove, which this keeps instead.
  const propsToCode = onCode && sync.unread.length ? writePropsToCode(taken.source, rows, taken.props, sync.unread) : null;
  if (sync.ambiguous || (!declares && toCode === null && !sync.manual.length && !sync.invalid.length && !unread.length)) return null;
  const labelOf = (name: string) => `“${String(rows.find((x) => x.name.trim() === name)?.schema.label || name)}”`;
  const said: string[] = [];
  if (sync.add.length)
    said.push(
      `The code takes ${joined(sync.add.map((a) => a.name))}, which ${sync.add.length === 1 ? 'is not a property' : 'are not properties'}.`
    );
  const differ = [
    ...sync.defaults,
    ...(toCode === null
      ? []
      : writes.filter((w) => !sync.defaults.some((d) => d.name === w.name)).map((w) => ({ name: w.name, was: w.value, value: w.code })))
  ];
  if (differ.length === 1)
    said.push(
      `It writes ${quoted(differ[0].value)} as the default for ${labelOf(differ[0].name)}, which has ${differ[0].was === undefined ? 'none' : quoted(differ[0].was)}.`
    );
  else if (differ.length) said.push(`It writes other defaults for ${joined(differ.map((d) => labelOf(d.name)))}.`);
  if (drop.length) said.push(`Declaring removes ${joined(drop.map((x) => labelOf(x.name.trim())))}, which it never reads.`);
  if (declares && !fits)
    said.push(`That would make more than ${MAX_PROPERTIES} properties, the most a component can have: take fewer props in the code first.`);
  if (sync.manual.length)
    said.push(
      `Declare ${joined(sync.manual)} by hand: no property declared from ${sync.manual.length === 1 ? 'its default' : 'their defaults'} would hand the code ${sync.manual.length === 1 ? 'it' : 'them'} as written.`
    );
  if (sync.invalid.length) said.push(`Rename ${joined(sync.invalid)} in the code: a property can’t have that code name.`);
  if (unread.length)
    said.push(`It never reads ${joined(unread.map(labelOf))}${stored ? ': removing a property clears what placements set in it' : ''}.`);
  return (
    <div className="scope-note code-props-sync" role="status">
      <ListPlus aria-hidden="true" />
      <span className="grow">
        <strong>The properties don’t match the code.</strong> {said.join(' ')}
      </span>
      {declares && (
        <button
          className="btn btn-sm"
          disabled={disabled || !fits}
          onClick={() =>
            onRows((r) => {
              const now = plan(r);
              return now.sync.ambiguous || !now.fits
                ? r
                : declareFromCode(
                    r,
                    now.sync,
                    now.drop.map((x) => x.key)
                  );
            })
          }
        >
          Declare from code
        </button>
      )}
      {toCode !== null && (
        <button className="btn btn-sm" disabled={disabled} onClick={() => onCode?.(toCode)}>
          {writes.length === 1 ? 'Write default to code' : 'Write defaults to code'}
        </button>
      )}
      {propsToCode && (
        <button className="btn btn-sm" disabled={disabled} onClick={() => onCode?.(propsToCode.code)}>
          {propsToCode.names.length === 1
            ? `Add ${labelOf(propsToCode.names[0])} to code`
            : `Add ${propsToCode.names.length} properties to code`}
        </button>
      )}
      {unread.length > 0 &&
        (stored ? (
          <button className="btn btn-sm" onClick={onReview}>
            Review properties
          </button>
        ) : (
          <button className="btn btn-sm" disabled={disabled} onClick={() => onRows((r) => removeProperties(r, plan(r).unread))}>
            {unread.length === 1 ? `Remove ${labelOf(unread[0])}` : `Remove ${unread.length} unread`}
          </button>
        ))}
    </div>
  );
}

/** The properties that differ between two schemas, for saying what a stale save would undo. */
function changedProps(was: Record<string, unknown>, now: Record<string, unknown>): string {
  const names = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((n) => JSON.stringify(was[n]) !== JSON.stringify(now[n]));
  if (!names.length) return 'the order they are listed in';
  const quoted = names.map((n) => `“${n}”`);
  return `the newer ${quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`}`;
}

export function PageSourceModal({ pageId }: { pageId: string }) {
  const page = useStore((s) => s.snapshot?.state.pages[pageId]);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const editor = useRef<CodeEditorHandle | null>(null);
  const none = useRef<HTMLElement | null>(null);
  const alive = useAlive();
  useFocusKeeper(body, alive, none, () => editor.current?.focus());
  useEffect(() => {
    let current = true;
    // As in the component editor, a failure stands until a read succeeds.
    setLoading(true);
    api.project.generatedSource('page', pageId).then(
      (r) => current && (setSrc(r), setFailed(false), setLoading(false)),
      () => current && (setFailed(true), setLoading(false))
    );
    return () => {
      current = false;
    };
  }, [pageId, page, reload]);
  return (
    <Modal
      wide
      title={<CodeTitle name={page?.title ?? 'Page'} file={page ? pageFile(page) : undefined} state="readonly" />}
      icon={<CodeBadge kind="page" />}
      onClose={() => setState({ modal: null })}
      footer={
        <>
          <span className="code-foot-note grow">
            <span>Generated from this page’s content. To change it, edit the page on the canvas.</span>
          </span>
          <button className="btn" onClick={() => setState({ modal: null })}>
            Close
          </button>
        </>
      }
    >
      <div className="code-dialog" ref={body}>
        {src !== null ? (
          <CodeEditor value={src} readOnly label={`${page?.title ?? 'Page'} generated source, read only`} height="100%" handle={editor} />
        ) : (
          <SourceLoading failed={failed && !loading} what="This page’s source" onRetry={() => setReload((n) => n + 1)} />
        )}
        {failed && src !== null && (
          <div className="scope-note danger source-stale" role="alert">
            <CircleAlert aria-hidden="true" />
            <span className="grow">
              <strong>Couldn’t load the latest source.</strong> What you see may be out of date with the page.
            </span>
            <button className="btn btn-sm" disabled={loading} onClick={() => setReload((n) => n + 1)}>
              {loading ? 'Loading…' : 'Try again'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function NewCodeComponentModal() {
  const developer = useStore((s) => !!s.settings?.developerMode);
  const [name, setName] = useState('');
  const [source, setSource] = useState(CODE_STARTER);
  const [tab, setTab] = useState<EditorTab>('source');
  // Never saved, so a changed name is a new name, not a rename.
  const [rows, setRows] = useState<SchemaRow[]>(() => rowsFromProperties(structuredClone(CODE_STARTER_PROPERTIES), false));
  const [initialProps] = useState(() => JSON.stringify(CODE_STARTER_PROPERTIES));
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [writing, setWriting] = useState(false);
  const editor = useRef<CodeEditorHandle | null>(null);
  // The problems an added package settles go, and the code is checked again with it.
  const addPackage = useAddPackage((name) => {
    setErrors((e) => e.filter((p) => missingPackageOf(p) !== name));
    editor.current?.recheck();
  });
  const nameInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const problemsList = useRef<HTMLElement | null>(null);
  const discarding = useRef<Promise<boolean | null> | null>(null);
  const latest = useRef({ close: () => {}, create: () => {}, request: () => {} });
  useSaveKey(body, () => latest.current.request());
  // Fixed by the AI only while AI features are on (#3385) and its provider is set up.
  const canFix = useStore(
    (s) => s.settings?.ai?.enabled !== false && !!s.providers.find((p) => p.id === s.settings?.ai.provider)?.configured
  );
  const [liveErrors, setLiveErrors] = useState(0);
  const [liveLine, setLiveLine] = useState<number | undefined>();
  const [liveChecking, setLiveChecking] = useState(true);
  const [checkedOk, setCheckedOk] = useState(false);
  const [taken, setTaken] = useState<{ source: string; props: CodePropsTaken | null } | null>(null);
  const alive = useAlive();
  // A fix the author asked the AI for: offered to look at, never created by itself (#4118).
  const aiFix = useAiCodeFix(source, alive);
  const shownTab = tab === 'reference' && !developer ? 'source' : tab;
  const tabNow = useRef(shownTab);
  tabNow.current = shownTab;
  useFocusKeeper(body, alive, problemsList, () =>
    tabNow.current === 'source' && editor.current
      ? editor.current.focus()
      : document.getElementById(`new-code-tab-${tabNow.current}`)?.focus()
  );
  const sourceChanged = source !== CODE_STARTER;
  // The code being written kept for a crash (#3838), and taken back as this form opens again after one; never created.
  const kept = useCodeCopy({
    key: 'code:new-component',
    label: 'New code component',
    saved: CODE_STARTER,
    edit: sourceChanged ? source : null,
    restore: (t) => {
      setSource(t);
      setCheckedOk(false);
    },
    revert: () => setSource(CODE_STARTER)
  });
  // Text still being typed in a property field is a change too, before the field commits.
  const [typing, setTyping] = useState(false);
  const propsChanged = typing || hiddenEdits(rows) || JSON.stringify(propertiesFromRows(rows)) !== initialProps;
  // The code is checked against the properties it will be created with.
  const manifest: SourceManifest = { properties: propertiesFromRows(rows) };
  const unsaved = sourceChanged || !!name.trim() || propsChanged;
  // Leaving the project (closing the window, quitting) asks about it too.
  useEffect(() => {
    markDraft(CODE_DRAFT, unsaved);
    return () => markDraft(CODE_DRAFT, false);
  }, [unsaved]);
  // Every way out (×, Escape, backdrop, Cancel) goes through here, so unsaved code is never dropped silently.
  const close = () => {
    if (writing || discarding.current) return;
    if (!unsaved) return void setState({ modal: null });
    const asked = confirmDialog({
      title: 'Discard this new component?',
      body: 'The editor closes and the component is never created.',
      subject: name.trim() || undefined,
      subjectKind: 'component',
      details: [{ kind: 'final', text: 'Your unsaved work on this component can’t be brought back.' }],
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      tone: 'caution',
      icon: 'discard'
    });
    discarding.current = asked;
    void asked.then((ok) => {
      discarding.current = null;
      if (ok === true) setState({ modal: null });
    });
  };
  const requestClose = () => (commitField() ? void setTimeout(() => latest.current.close()) : close());
  const goToLine = (line: number) => {
    setTab('source');
    setTimeout(() => editor.current?.goTo(line));
  };
  const create = async () => {
    if (saving || aiFix.busy()) return;
    const title = name.trim();
    if (!title) return nameInput.current?.focus();
    setErrors([]);
    if (schemaProblems(rows, {}).length) return showPropertyProblems(setTab);
    let wrote = false;
    setSaving(true);
    try {
      const checked = await prepareCodeForSave(source, setStatus, alive, manifest);
      if (!checked.ok) return setErrors(checked.problems);
      while (discarding.current) if ((await discarding.current) === true) return;
      if (!alive()) return;
      wrote = true;
      setWriting(true);
      const r = await applyOps(
        [{ type: 'component.createCode', name: title, source: checked.source, properties: propertiesFromRows(rows) }],
        `Create ${title}`
      );
      const id = r?.[0]?.definitionId as string | undefined;
      if (!id) return setErrors([CREATE_FAILED]);
      if (checked.warnings?.length) warningsToast('Created', checked.warnings, id);
      setState({ modal: null });
      // Nowhere to put it from here (a code component open in Component Studio): said, rather than nothing happening.
      if (!insertPlan({ definitionId: id }).at) toast(`Created ${title}. There’s no place for it here, so add it from Insert.`, 'info');
      else await insert({ definitionId: id }, title);
    } catch {
      setErrors([wrote ? CREATE_FAILED : CREATE_CHECK_FAILED]);
    } finally {
      setStatus(null);
      setWriting(false);
      setSaving(false);
    }
  };
  const settledErrors = liveChecking ? 0 : liveErrors;
  // Reviewing needs a name too: until there is one, the action is to name the component. Code with errors is never
  // created, and creating never sends it to the AI (#4118).
  const reviewing = !!name.trim() && settledErrors > 0;
  const listed = errors.some((p) => !isAdvice(p));
  const propIssues = !typing ? schemaProblems(rows, {}).length : 0;
  const blocked = (reviewing && listed) || propIssues > 0;
  // The AI is offered for code with errors: its fix goes into the editor, to look at before creating.
  const fixable = canFix && (settledErrors > 0 || listed);
  const takeFix = (fixed: string) => {
    setSource(fixed);
    setCheckedOk(false);
    setErrors((e) => (e.length ? [] : e));
    setTab('source');
  };
  const reviewErrors = () => {
    if (saving || aiFix.busy()) return;
    const line = firstLine(errors);
    if (line) return goToLine(line);
    void reviewCode(source, alive, manifest, {
      setBusy: setSaving,
      setStatus,
      setErrors,
      clearLive: () => (setLiveErrors(0), setCheckedOk(true))
    });
  };
  const requestCreate = () => {
    if (blocked || aiFix.busy()) return;
    if (reviewing && !editor.current?.checking()) return reviewErrors();
    const field = commitField();
    if (!field) return void create();
    setTimeout(() => {
      latest.current.create();
      field.focus();
    });
  };
  latest.current = { close, create: () => void create(), request: requestCreate };
  const busy = !!status || writing || aiFix.fixing;
  const orAi = fixable ? ', or choose Fix with AI to see what it would change' : '';
  const footNote = () => {
    if (status) return tidy(status);
    if (writing) return 'Creating…';
    if (aiFix.fixing) return 'The AI is working on a fix. Nothing is created until you choose.';
    if (aiFix.offer?.fix.ok) return 'Use the AI’s fix to review it in the editor, or keep your code. Nothing is created yet.';
    if (!name.trim()) return 'Name this component to create it.';
    if (propIssues) return propertyNote(propIssues, tab === 'manifest', 'create it');
    if (blocked) return `Fix ${count(settledErrors, 'error')} listed above${orAi}, then create it.`;
    if (listed) return `Fix what is listed above${orAi}, then try again.`;
    if (checkedOk) return 'Your code passed the check. Create it to add it to the page.';
    if (reviewing)
      return `Fix ${count(settledErrors, 'error')}${liveLine && settledErrors === 1 ? ` on line ${liveLine}` : ''} to create it${orAi}.`;
    return 'Your code is checked before it is added to the page.';
  };
  const note = footNote();
  const action = reviewing ? 'Review errors' : 'Create and insert';
  const saveHint = !name.trim() || blocked || aiFix.fixing ? null : reviewing ? 'reviews errors' : 'creates it';
  return (
    <Modal
      wide
      busy={writing}
      title={<CodeTitle name="New code component" state={unsaved ? 'draft' : null} />}
      icon={<CodeBadge kind="component" />}
      onClose={requestClose}
      footer={
        <>
          <span className="code-foot-note grow" role="status">
            {busy && <Spinner decorative />}
            <span>{note}</span>
          </span>
          <button className="btn" disabled={writing} onClick={requestClose}>
            Cancel
          </button>
          {(fixable || aiFix.fixing) && (
            <AiFixButton fixing={aiFix.fixing} disabled={saving || !!aiFix.offer} onClick={() => !saving && aiFix.ask()} />
          )}
          <Tooltip shortcut="save" side="top">
            <SaveButton
              className="btn btn-primary code-save"
              disabled={!name.trim() || blocked || aiFix.fixing}
              aria-disabled={saving || undefined}
              onClick={requestCreate}
            >
              {saving ? busyLabel(status, 'Creating…') : blocked ? 'Create and insert' : action}
            </SaveButton>
          </Tooltip>
        </>
      }
    >
      <div className="code-dialog" ref={body}>
        <div className="code-name">
          <Field label="Name">
            <input
              ref={nameInput}
              className="input"
              autoFocus
              aria-required="true"
              value={name}
              readOnly={saving}
              onChange={(e) => setName(e.target.value)}
              placeholder="Booking widget"
            />
          </Field>
        </div>
        {kept.offer && <RecoveredCodeOffer offer={kept.offer} onUse={kept.use} onDiscard={kept.discard} busy={saving} />}
        <Tabs
          value={shownTab}
          onChange={setTab}
          label="New component views"
          idBase="new-code"
          keepMounted
          panelClassName="code-panel"
          options={[
            {
              value: 'source',
              label: 'Svelte source',
              extra: <TabDot on={sourceChanged} />,
              panel: () => (
                <CodeEditor
                  value={source}
                  onChange={(v) => {
                    setSource(v);
                    setCheckedOk(false);
                    setErrors((e) => (e.length ? [] : e));
                  }}
                  locked={saving || aiFix.fixing}
                  label="New component Svelte source"
                  height="100%"
                  onSave={requestCreate}
                  saveHint={saveHint}
                  onErrorCount={(n, line) => (setLiveErrors(n), setLiveLine(line))}
                  onChecking={setLiveChecking}
                  onProps={(props, checked) => setTaken({ source: checked, props })}
                  problemsShown={errors.some((p) => /^Line \d+:/.test(p))}
                  onAddPackage={addPackage.can ? (name) => void addPackage.add(name) : undefined}
                  manifest={manifest}
                  completeFor={`${CUSTOM_DIR}/New.svelte`}
                  handle={editor}
                />
              )
            },
            {
              value: 'manifest',
              label: `Properties (${rows.length})`,
              extra: <TabDot on={propsChanged} />,
              panel: () => (
                <div className="code-props" onKeyDown={keepDialogOnFieldEscape}>
                  <PropSchemaEditor
                    rows={rows}
                    onChange={(next) => {
                      setRows(next);
                      setErrors((e) => (e.length ? [] : e));
                    }}
                    readOnly={saving}
                    onTyping={setTyping}
                  />
                </div>
              )
            },
            ...referenceTab(developer)
          ]}
        />
        <CodePropsNote
          rows={rows}
          taken={taken?.props && sameCode(taken.source, source) ? { source: taken.source, props: taken.props } : null}
          disabled={saving || aiFix.fixing}
          onCode={(next) => {
            setSource(next);
            setCheckedOk(false);
            setErrors((e) => (e.length ? [] : e));
            setTab('source');
          }}
          untouched={starterUntouched}
          onReview={() => setTab('manifest')}
          onRows={(edit) => {
            setRows(edit);
            setErrors((e) => (e.length ? [] : e));
            setTab('manifest');
          }}
        />
        {aiFix.offer && <AiFixOffer offer={aiFix.offer} disabled={saving} onUse={takeFix} onDismiss={aiFix.dismiss} />}
        <SaveProblems problems={errors} onGoTo={goToLine} focusRef={problemsList} heading="Not created" addPackage={addPackage} />
        {addPackage.adding && <AddingPackageLine adding={addPackage.adding} />}
        <span className="sr-only" role="status">
          {refusal(errors, 'Not created')}
        </span>
      </div>
    </Modal>
  );
}
