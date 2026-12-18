import './Dialogs.css';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRightLeft,
  Bookmark,
  Box,
  Check,
  ChevronRight,
  CircleAlert,
  CircleMinus,
  Code,
  Component,
  Copy,
  CornerDownRight,
  FileCode2,
  FilePen,
  FileText,
  LayoutTemplate,
  FolderSync,
  History,
  House,
  Info,
  Library,
  Newspaper,
  Package,
  PanelBottom,
  PanelTop,
  Pencil,
  Redo2,
  ShieldCheck,
  Sparkles,
  Split,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  User,
  Users
} from 'lucide-react';
import type { ComponentDefinition, ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { AiTurnReview, ProjectSnapshot } from '@shared/api';
import type { ApplyResult, EditOperation } from '@shared/ops';
import { newId } from '@shared/ids';
import { displayName, placesOf } from '@engine/tree';
import { planHomeChange } from '@pipeline/apply';
import { wasPublishedFor } from '@shared/published';
import { canKeepAddress } from '@engine/apply-helpers';
import { uniqueCopyName } from '@engine/definitions';
import { placementRole } from '@engine/insert-role';
import { planSwap, type SwapCarry, type SwapPlan } from '@engine/swap';
import type { LinkHolder, PageLinkUse } from '@engine/page-links';
import { draftLinkPlace, shellPageLinks, type DraftLink, type ShellPageLink } from '@generator/checks';
import { isDraftPage } from '@engine/published-state';
import { TurnPictures } from '../components/TurnPictures';
import {
  applyOps,
  api,
  commitOps,
  errorText,
  getState,
  projectHistory,
  revertAiTurn,
  saveLocal,
  setState,
  shownAt,
  stepHistory,
  toast,
  useStore
} from '../store';
import { dialogOpener, Facts, Field, ignoreHeldKey, Modal, openMenus, openSection, Tabs } from '../components/ui';
import { quietFocus, Tooltip, untruncated } from '../components/Tooltip';
import {
  BlockedNote,
  BlockedStatus,
  aiRunning,
  projectBlock,
  readOnlyBlock,
  useProjectBlock,
  type Blocked
} from '../components/BlockedNote';
import { isImeComposing } from '../lib/ime';
import { historyKeyRepeat } from '../lib/history';
import { configuredThemeSection, createComponentTarget, resolveRef, treeFor, withoutSlot } from '@shared/model';
import { aiFeaturesOn, EDITOR_SETUP_NOTE } from '../lib/ai-features';
import { useEditorSetupIssue } from '../lib/editor-models';
import { goToShellPart, insertionPoint, openComponentStudio, selectPage, setMode } from '../lib/actions';
import { duplicateName, duplicateOperation } from '../lib/duplicate-component';
import { copyNeedsDeveloperMode, copySource, isThemeCode, openCodeCopy, openDeveloperMode } from '../lib/editable-copy';
import { editReach, everyCount, everyPlacement, reachOf, shellTitles } from '../lib/component-reach';
import { contentMode } from '../lib/content-mode';
import { isRemoteShell } from '../lib/remote-session';
import { LIVE_BATCH_MAX_OPERATIONS } from '@shared/live/capabilities';
import { componentRequest, componentRequestContext, newComponentPlace, startBlankOps } from '../lib/new-component';
import { previewSubject } from '../lib/component-open';
import { REBUILD_CHANGE_MAX, rebuildSaid, sendRebuild } from '../lib/theme-rebuild';
import { switchReach, switchVersions } from '../lib/switch-placements';
import { lossesOf, placementKey, switchBatch, switchProblem, switchRows, type SwitchRow } from '@pipeline/rebuilt-switch';
import { contentModeOn } from '@shared/content-mode';
import {
  NEW_HOME,
  PAGES_DELETED_EVENT,
  bulkReplacementChoices,
  planBulkPageRemoval,
  planPageRemoval,
  reviewPageRemoval,
  withoutCards,
  type PageReplacement
} from '../lib/page-removal';
import { SECTION_NODE, sectionOptions } from '../lib/sections';
import { draftBlockers, draftMenuProbe, planDraftLinks, sameBlockers } from '../lib/draft-page';
import { backToSamples } from '../lib/page-settings';
import { deletedPageText, draftedPageText } from '../lib/sample-retire';
import { HistoryNote, historyLock, SavedVersionsPanel } from './SavedVersions';
import { clock, clockSeconds, dayKey, dayName, fullWhen } from '../lib/when';
import { appliedCount, historyRuns, historyStep, publishedBoundary, runStep, type HistoryRun } from '../lib/history-steps';
import { shownPublishTarget } from '../lib/published-changes';
import { publishedDay } from '../lib/publish-state';
import { reviewPlan, stepChangeText, turnName } from '../lib/turn-review';
import { swapChoices, type SwapChoice } from '../lib/swap-choices';
import { ComponentThumb } from '../components/ComponentThumb';
import { DesignSketch, SectionSketch } from './InsertPanel';
import { LucideIcon } from '../components/InsertIcon';

/** The longest name a component can have. */
const NAME_MAX = 60;
/** The longest description a component can have. */
const DESCRIPTION_MAX = 300;
const WHERE_NAMES_SHOW = 'Shown in Components under Your components.';
/** The note under a name field: where the name shows, until it reaches the limit. */
const nameHint = (name: string, hint: string) => (name.length >= NAME_MAX ? `Names can be up to ${NAME_MAX} characters.` : hint);

export const GONE_ID = 'component-dialog-gone';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/*
 * The component dialogs share the confirmation dialogs' order (ConfirmDialog.tsx): a badge for the action, what it
 * acts on set apart, one line for each thing that changes or stays safe, then the one field it asks for. Plum, the
 * colour of a component's design, marks only Edit everywhere, the one that changes every placement at once.
 */

/** The title's badge: the action's glyph in a tinted disc. `caution` once the dialog's subject has gone. */
export function Badge({ icon, tone = 'neutral' }: { icon: React.ReactNode; tone?: 'neutral' | 'definition' | 'caution' }) {
  return (
    <span className="confirm-icon authoring-badge" data-tone={tone} aria-hidden="true">
      {icon}
    </span>
  );
}

/** What the dialog acts on, with how far it reaches. */
export function Subject({
  id,
  icon,
  name,
  note,
  tone
}: {
  id?: string;
  icon: React.ReactNode;
  name: React.ReactNode;
  note?: React.ReactNode;
  tone?: 'definition';
}) {
  return (
    <div id={id} className="confirm-subject authoring-subject" data-tone={tone}>
      {icon}
      <span className="confirm-subject-text">
        <span className="confirm-subject-name">{name}</span>
        {note && <span className="confirm-subject-note">{note}</span>}
      </span>
    </div>
  );
}

export interface Detail {
  /** `change`: what the action does. `keep`: what stays as it is. `lose`: what goes with it. `risk`: what may break. `note`: anything else worth knowing. */
  kind: 'change' | 'keep' | 'note' | 'lose' | 'risk';
  icon: React.ReactNode;
  text: React.ReactNode;
}
export function Details({ id, items }: { id?: string; items: Detail[] }) {
  return (
    <ul id={id} className="confirm-details authoring-details">
      {items.map((d, i) => (
        <li key={i} data-kind={d.kind}>
          {d.icon}
          <span>{d.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** A name field's length beside its label, once it is close to the limit. The hint says the limit in words. */
export function Count({ length, max }: { length: number; max: number }) {
  if (length < max * 0.8) return null;
  return (
    <span className="authoring-count" data-full={length >= max || undefined} aria-hidden="true">
      {length}/{max}
    </span>
  );
}

/** A list that can be scrolled by keyboard, with a tab stop only when it actually overflows. */
export function ScrollList({
  className,
  labelledBy,
  label,
  children
}: {
  className: string;
  labelledBy?: string;
  label?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setScrolls(el.scrollHeight > el.clientHeight + 1);
  });
  return (
    <ul ref={ref} className={className} aria-labelledby={labelledBy} aria-label={label} tabIndex={scrolls ? 0 : undefined}>
      {children}
    </ul>
  );
}

/** How far a placement inside a shared part or another component shows: the copy shows there too. */
function whereItShows(st: ProjectState, owner: OwnerRef): string {
  if (owner.kind === 'shell') {
    const s = shellTitles(st, owner.id);
    return s.everyPage ? ', on every page' : s.titles.length ? `, on ${listAll(s.titles)}` : ', on no page';
  }
  if (owner.kind !== 'component') return '';
  const r = reachOf(st, placesOf(st, owner.id));
  return r.everyPage ? ', on every page' : r.pages ? `, on ${listAll(r.titles)}${r.appears > 1 ? `, ${r.appears} times` : ''}` : '';
}

/** Said aloud once a field reaches its limit, since the counter beside it is only seen. */
export const limitSaid = (length: number, max: number, what: string) =>
  length >= max ? `${what} can be up to ${max} characters.` : undefined;

/** Where a placement or element is: a page, a shared part, or inside another component. */
function placeOf(st: ProjectState, owner: OwnerRef): string {
  if (owner.kind === 'shell') return `In the shared ${owner.id}`;
  if (owner.kind === 'component') return `Inside ${st.components[owner.id]?.name ?? 'another component'}`;
  return `On ${st.pages[owner.id]?.title ?? 'this page'}`;
}

/** Every page title, as a phrase: "Home, About and Contact". The list it sits in scrolls, so none is left out. */
function listAll(titles: string[]): string {
  return titles.length > 1 ? `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}` : (titles[0] ?? '');
}

/** A dialog's safe button, holding focus past a closing menu like the name fields do. */
export function SafeButton({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  useHeldFocus(ref);
  return (
    <button ref={ref} className="btn" data-autofocus onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

/**
 * Keep focus on `ref` while the menu that opened the dialog finishes closing: the menu hands focus back to its
 * trigger as it goes, which would leave the dialog open with nothing focused.
 */
function useHeldFocus(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    let settled = 0;
    let raf = 0;
    const hold = () => {
      const el = ref.current;
      if (!el) return;
      if (!el.closest('.modal')?.contains(document.activeElement)) el.focus();
      settled = openMenus.count ? 0 : settled + 1;
      if (settled < 6) raf = requestAnimationFrame(hold);
    };
    raf = requestAnimationFrame(hold);
    return () => cancelAnimationFrame(raf);
  }, [ref]);
}

/** Says a required-name error or a save in progress aloud, since neither moves focus. */
export function FormStatus({ text }: { text?: string }) {
  return (
    <span className="sr-only" role="status">
      {text ?? ''}
    </span>
  );
}

/**
 * Why a dialog can no longer do what it was opened for. It replaces the form, so nothing dead stays editable. A subject
 * that is still there but can't take the change (`refused`) is said in the info face: a refusal is not a fault.
 */
export function GoneNotice({ refused, children }: { refused?: boolean; children: React.ReactNode }) {
  return (
    <div
      id={GONE_ID}
      className={`scope-note ${refused ? 'info' : 'danger'} authoring-gone`}
      data-refused={refused || undefined}
      role="alert"
    >
      {refused ? <Info /> : <CircleAlert />}
      <span>{children}</span>
    </div>
  );
}

/** The only way out of a dialog whose subject has gone. It takes focus, because the field that had it is removed. */
export function GoneClose({ onClose }: { onClose: () => void }) {
  return <SafeButton onClick={onClose}>Close</SafeButton>;
}

/** What a copy of a code component needs, said in place of failing (#3463), with the way to Developer mode beside it. */
function DeveloperModeNote({ id, text }: { id: string; text: string }) {
  return (
    <div id={id} className="scope-note info">
      <FileCode2 aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

/** A copy that needs Developer mode offers Settings at its switch in place of making the copy. */
function NeedsDeveloperModeFooter({ onClose }: { onClose: () => void }) {
  return (
    <>
      <button className="btn" onClick={onClose}>
        Cancel
      </button>
      <button className="btn btn-primary" onClick={openDeveloperMode}>
        Open Developer mode settings
      </button>
    </>
  );
}

export function CreateComponentModal({ target }: { target: ElementRef }) {
  const snap = useStore((s) => s.snapshot);
  const st = snap?.state;
  const targetNode = st ? resolveRef(st, target).node : undefined;
  const [busy, setBusy] = useState(false);
  // The element is replaced by its component as the save lands: the form stays until the dialog closes.
  const gone = !busy && !!st && !targetNode;
  // Still there, but no longer something to make a component from (a section emptied while the dialog was open).
  // Read-only is a state, not a fault: said as the session's reason, in the info face, in place of the form.
  const hold = busy || gone ? null : readOnlyBlock(snap);
  const unfit = !busy && !gone && !hold && !!st && !createComponentTarget(snap, target);
  // The AI at work only holds the change: the form stays as it is, with why under it.
  const runStatus = useStore((s) => s.runStatus);
  const wait: Blocked | null =
    busy || gone || hold || unfit ? null : projectBlock({ aiBusy: snap?.aiBusy }, 'create the component', runStatus);
  const [targetName] = useState(() => (st && targetNode ? displayName(st, targetNode) : null));
  const [where] = useState(() => (st ? `${placeOf(st, target.owner)}${whereItShows(st, target.owner)}` : ''));
  // A theme's configured section goes into the component as it is set up: its copy is the design's, not each placement's.
  // Read from the element as it is now (another change can swap it while the dialog is open), and kept once it is
  // replaced by its component, while the form stays up.
  const configuredNow =
    !!st &&
    targetNode?.kind === 'instance' &&
    configuredThemeSection(st, Object.hasOwn(st.components, targetNode.definitionId) ? st.components[targetNode.definitionId] : undefined);
  const lastConfigured = useRef(configuredNow);
  if (targetNode) lastConfigured.current = configuredNow;
  const configured = lastConfigured.current;
  const input = useRef<HTMLInputElement>(null);
  useHeldFocus(input);
  const [name, setName] = useState('');
  // Asked for only once the author has typed or pressed Enter, so the dialog never opens on an error.
  const [touched, setTouched] = useState(false);
  const close = () => setState({ modal: null });
  const ready = !gone && !unfit && !hold && !wait && !!name.trim() && !busy;
  const nameError = touched && !name.trim() ? 'Enter a name for this component.' : undefined;
  const create = async () => {
    setTouched(true);
    if (!ready) return;
    // Checked against the project as it is now, and made only if nothing changed it before the change lands (a
    // removal of the section's last element still saving would otherwise leave an empty component).
    const now = getState().snapshot;
    if (!createComponentTarget(now, target)) return;
    setBusy(true);
    let r: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      r = await applyOps(
        [{ type: 'component.createFromNode', owner: target.owner, nodeId: target.nodeId, name: name.trim() }],
        `Create component ${name.trim()}`,
        undefined,
        now?.revision
      );
    } finally {
      if (!r?.[0]?.nodeId) setBusy(false);
    }
    if (r?.[0]?.nodeId) setState({ modal: null, selection: { owner: target.owner, instancePath: [], nodeId: r[0].nodeId as string } });
  };
  return (
    <Modal
      title="Create component"
      icon={<Badge icon={<Component />} tone={gone || unfit ? 'caution' : 'neutral'} />}
      onClose={close}
      busy={busy}
      describedBy={
        gone || unfit || hold
          ? GONE_ID
          : `create-component-desc create-component-subject create-component-details${wait ? ' create-component-wait' : ''}`
      }
      footer={
        gone || unfit || hold ? (
          <GoneClose onClose={close} />
        ) : (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={!ready}
              aria-describedby={wait ? 'create-component-wait' : undefined}
              onClick={() => void create()}
            >
              {busy ? 'Creating…' : 'Create component'}
            </button>
          </>
        )
      }
    >
      <BlockedStatus block={hold ?? wait} lifted={name.trim() ? 'You can create the component now.' : 'Name the component to create it.'} />
      {gone ? (
        <GoneNotice>
          {targetName ? (
            <>
              <strong>{targetName}</strong> was removed, so no component was made.
            </>
          ) : (
            'This element was removed, so no component was made.'
          )}
        </GoneNotice>
      ) : hold ? (
        <BlockedNote block={hold} id={GONE_ID} live={false} />
      ) : unfit ? (
        <GoneNotice>
          {targetNode?.kind === 'instance' ? (
            <>
              {targetName ? <strong>{targetName}</strong> : 'This section'} no longer holds any content of its own, so no component was
              made.
            </>
          ) : (
            'This element can no longer be made into a component, so none was made.'
          )}
        </GoneNotice>
      ) : (
        <div className="authoring-form">
          <FormStatus text={busy ? 'Creating component' : (nameError ?? limitSaid(name.length, NAME_MAX, 'Names'))} />
          <p id="create-component-desc" className="confirm-lead">
            This element becomes the component’s first placement. Its layout and style then stay in step wherever you place it.
          </p>
          <Subject id="create-component-subject" icon={<Box />} name={targetName ?? 'This element'} note={where} />
          <Details
            id="create-component-details"
            items={
              configured
                ? [
                    { kind: 'keep', icon: <ShieldCheck />, text: 'Keeps its text, items, design and styles, the same in every placement.' },
                    {
                      kind: 'note',
                      icon: <Info />,
                      text: 'Change its text, items and design choices everywhere with Edit everywhere, or use Make unique on one placement.'
                    }
                  ]
                : [{ kind: 'keep', icon: <ShieldCheck />, text: 'Each placement keeps its own text, images and buttons.' }]
            }
          />
          <Field
            label="Component name"
            hint={nameHint(name, WHERE_NAMES_SHOW)}
            error={nameError}
            extra={<Count length={name.length} max={NAME_MAX} />}
          >
            <input
              ref={input}
              className="input"
              autoFocus
              readOnly={busy}
              aria-required="true"
              maxLength={NAME_MAX}
              value={name}
              placeholder="e.g. Feature highlight"
              onChange={(e) => {
                setTouched(true);
                setName(e.target.value);
              }}
              onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && void create()}
            />
          </Field>
          {wait && <BlockedNote block={wait} id="create-component-wait" live={false} />}
        </div>
      )}
    </Modal>
  );
}

/** Where Create component would place a new component now, by the editor's own insertion point: among the page's
 *  sections, so with a slot picked on the canvas, after the section holding it. */
function newComponentPlaceNow() {
  const s = getState();
  const st = s.snapshot?.state;
  if (!st) return null;
  const at = s.definitionMode ? null : insertionPoint('section', s.selection && withoutSlot(s.selection));
  return newComponentPlace(st, s, at && !at.parentId && at.owner.kind === 'page' ? at.index : undefined);
}

/**
 * Create component, from Your components in Insert or the command menu: a new component started blank, placed on the
 * page and opened for editing, or described for the AI to build from the components the site already has.
 */
export function NewComponentModal() {
  const snap = useStore((s) => s.snapshot);
  const runStatus = useStore((s) => s.runStatus);
  const running = !!runStatus;
  const waiting = useStore((s) => !!s.chatRequest);
  // The page Start blank places it on, said as it is now: the page on screen, or the one a design was opened from.
  const pageId = useStore((s) => s.definitionMode?.returnPageId ?? s.pageId);
  const readOnly = !!snap?.readOnly;
  const aiBusy = !!snap?.aiBusy;
  const input = useRef<HTMLInputElement>(null);
  useHeldFocus(input);
  const close = useCloseOwn();
  const [own] = useState(() => getState().modal);
  // What opened this dialog, which New code component's takes over to give the focus back to.
  const [opener] = useState(dialogOpener);
  // Write it by hand instead (#4120), with Developer mode on.
  const dev = useStore((s) => !!s.settings?.developerMode);
  // Opened from a search that found nothing, it starts with what was searched for, clipped to what a name may hold.
  const [name, setName] = useState(() => (own?.kind === 'new-component' && own.name ? own.name.trim().slice(0, NAME_MAX) : ''));
  const [description, setDescription] = useState('');
  // Asked for only once the author has typed or tried to start, so the dialog never opens on an error.
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const pageTitle = pageId && snap && Object.hasOwn(snap.state.pages, pageId) ? snap.state.pages[pageId].title : undefined;
  const nameError = touched && !name.trim() ? 'Enter a name for this component.' : undefined;
  // Build with AI only while AI features are on (#3385).
  const builds = useStore(aiFeaturesOn);
  const setupIssue = useEditorSetupIssue();
  // Opened to build one with the AI, Build with AI is the main action and Start blank the other.
  const aiFirst = builds && own?.kind === 'new-component' && !!own.build;
  const canBuild = builds && !readOnly && !aiBusy && !busy && !running && !waiting && !!(name.trim() || description.trim());
  // What holds a choice now, said under the form beside the buttons it holds: the AI changing the site holds both, a
  // request in the chat (being answered or waiting to be sent) only Build with AI.
  // With AI features off (#3385) only the AI changing the site holds anything, and Build with AI isn't named.
  const held: Blocked | null = aiBusy
    ? projectBlock({ aiBusy }, builds ? 'start blank or build with AI' : 'create a component', runStatus)
    : !builds
      ? null
      : running
        ? { kind: 'ai', text: aiRunning(runStatus, 'build with AI') }
        : waiting
          ? { kind: 'ai', text: 'Another request is waiting to be sent in the chat. You can build with AI once it’s sent.' }
          : null;

  const start = async () => {
    setTouched(true);
    if (busy || readOnly || aiBusy || !name.trim()) return;
    const now = getState().snapshot;
    // Placed where the editor points as the change is made: the page may have changed since the dialog opened.
    const at = newComponentPlaceNow();
    if (!now || !at) return void toast('Open a page to place the new component on.', 'info');
    const plan = startBlankOps(at, name, description);
    setBusy(true);
    let r: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      r = await commitOps(plan.ops, `Create component ${name.trim()}`, undefined, now.revision);
    } finally {
      if (!r) setBusy(false);
    }
    if (!r) return;
    const root = typeof r.results?.[0]?.rootNodeId === 'string' ? r.results[0].rootNodeId : null;
    // Opened once the editor shows the change. An Undo or another change that landed meanwhile can have taken the
    // component or its placement away again: then nothing opens.
    await shownAt(r.revision, now.workspaceKey);
    const after = getState();
    const shown = after.snapshot?.state;
    const gone = !shown?.components[plan.definitionId] || !shown.pages[at.pageId]?.nodes[plan.nodeId];
    const mine = after.modal === own;
    if (after.snapshot?.workspaceKey !== now.workspaceKey || !root || gone) {
      setBusy(false);
      if (mine) setState({ modal: null });
      return;
    }
    // The new design opens for editing on its placement, as Edit everywhere opens one. Another dialog opened meanwhile
    // stays open over it.
    if (after.mode !== 'edit') setMode('edit');
    if (after.pageId !== at.pageId) saveLocal({ pageId: at.pageId });
    setState({
      ...(mine ? { modal: null } : {}),
      pageId: at.pageId,
      definitionMode: { definitionId: plan.definitionId, returnPageId: at.pageId },
      selection: { owner: { kind: 'page', id: at.pageId }, instancePath: [plan.nodeId], nodeId: root },
      rightTab: 'inspect',
      dockOpen: true
    });
  };

  const build = () => {
    setTouched(true);
    const s = getState();
    if (!canBuild || !s.snapshot) return;
    // The chat sends it, as its own Send would, once it can; its own unsent message stays as it is.
    setState({
      modal: null,
      chatRequest: {
        id: newId('req'),
        text: componentRequest(name, description),
        context: componentRequestContext(s.snapshot.state, newComponentPlaceNow(), s.viewport),
        workspaceKey: s.snapshot.workspaceKey
      },
      aiOpen: true
    });
  };

  const details: Detail[] = [
    {
      kind: 'change',
      icon: <Component />,
      text: pageTitle
        ? `Start blank adds it to ${pageTitle} and opens its design, ready for elements.`
        : 'Start blank adds it to Your components and opens its design, ready for elements.'
    },
    ...(builds
      ? [
          {
            kind: 'note' as const,
            icon: <Sparkles />,
            text: 'Build with AI sends the name and description to the AI, which builds it from the components your site already has.'
          }
        ]
      : []),
    ...(builds && setupIssue
      ? [{ kind: 'note' as const, icon: <Sparkles />, text: `${EDITOR_SETUP_NOTE[setupIssue]} Start blank works without AI.` }]
      : []),
    { kind: 'keep', icon: <Undo2 />, text: 'Either way, one Undo takes it back.' }
  ];
  return (
    <Modal
      title="Create component"
      icon={<Badge icon={<Component />} tone="neutral" />}
      onClose={close}
      busy={busy}
      describedBy={readOnly ? GONE_ID : `new-component-desc new-component-details${held ? ' new-component-held' : ''}`}
      footer={
        readOnly ? (
          <GoneClose onClose={close} />
        ) : (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            {builds && (
              <button
                className={aiFirst ? 'btn btn-primary' : 'btn'}
                disabled={!canBuild}
                aria-describedby={held ? 'new-component-held' : undefined}
                onClick={build}
              >
                <Sparkles aria-hidden="true" />
                Build with AI
              </button>
            )}
            <button
              className={aiFirst ? 'btn' : 'btn btn-primary'}
              disabled={busy || aiBusy || !name.trim()}
              aria-describedby={aiBusy ? 'new-component-held' : undefined}
              onClick={() => void start()}
            >
              {busy ? 'Creating…' : 'Start blank'}
            </button>
          </>
        )
      }
    >
      <BlockedStatus
        block={readOnlyBlock(snap) ?? held}
        lifted={
          !builds
            ? name.trim()
              ? 'You can create the component now.'
              : 'Name the component to create it.'
            : name.trim()
              ? 'You can start blank or build with AI now.'
              : description.trim()
                ? 'You can build with AI now. Add a name to start blank.'
                : 'Name the component to start blank or build with AI.'
        }
      />
      {snap?.readOnly ? (
        <BlockedNote block={readOnlyBlock(snap)!} id={GONE_ID} live={false} />
      ) : (
        <div className="authoring-form">
          <FormStatus text={busy ? 'Creating component' : (nameError ?? limitSaid(name.length, NAME_MAX, 'Names'))} />
          <p id="new-component-desc" className="confirm-lead">
            A component is a design you place on any page and keep in step everywhere.{' '}
            {builds ? 'Start with an empty one, or describe it for the AI.' : 'Start with an empty one.'}
          </p>
          <Details id="new-component-details" items={details} />
          <Field
            label="Component name"
            hint={nameHint(name, WHERE_NAMES_SHOW)}
            error={nameError}
            extra={<Count length={name.length} max={NAME_MAX} />}
          >
            <input
              ref={input}
              className="input"
              autoFocus
              readOnly={busy}
              aria-required="true"
              maxLength={NAME_MAX}
              value={name}
              placeholder="e.g. Pricing card"
              onChange={(e) => {
                setTouched(true);
                setName(e.target.value);
              }}
              // Enter takes the main action: Build with AI when the dialog was opened to build one with the AI.
              onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && (aiFirst ? build() : void start())}
            />
          </Field>
          <Field
            label="Description"
            hint={
              description.length >= DESCRIPTION_MAX
                ? `Descriptions can be up to ${DESCRIPTION_MAX} characters.`
                : builds
                  ? 'What it shows and how it looks. The AI builds from it, and Insert shows it.'
                  : 'What it shows and how it looks. Insert shows it.'
            }
            extra={<Count length={description.length} max={DESCRIPTION_MAX} />}
          >
            <textarea
              className="textarea"
              rows={3}
              readOnly={busy}
              maxLength={DESCRIPTION_MAX}
              value={description}
              placeholder="e.g. One plan with its name, price, a short list of features and a button"
              onChange={(e) => setDescription(e.target.value.replace(/\s*\n\s*/g, ' '))}
            />
          </Field>
          {dev && (
            <div className="new-component-code">
              <span className="muted">Writing the Svelte yourself?</span>
              <button className="btn btn-sm" disabled={busy} onClick={() => setState({ modal: { kind: 'new-code', opener } })}>
                <Code aria-hidden="true" />
                New code component
              </button>
            </div>
          )}
          {held && <BlockedNote block={held} id="new-component-held" live={false} />}
        </div>
      )}
    </Modal>
  );
}

/** A name field that opens with its text selected, so typing replaces the suggestion. */
export function useSelectedOnOpen() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  useHeldFocus(ref);
  return ref;
}

/** Close this dialog, and only this one: a save that lands after it was dismissed leaves the next dialog open. */
export function useCloseOwn() {
  const [own] = useState(() => getState().modal);
  return () => {
    if (getState().modal === own) setState({ modal: null });
  };
}

/**
 * Make one placement a separate component, under a name the author chooses. The suggestion is one no component has
 * yet, so repeated copies never stack "(unique)".
 */
export function MakeUniqueModal({ owner, nodeId, definitionId }: { owner: OwnerRef; nodeId: string; definitionId: string }) {
  const st = useStore((s) => s.snapshot?.state);
  const revision = useStore((s) => s.snapshot?.revision);
  const node = st ? treeFor(st, owner)?.nodes[nodeId] : undefined;
  // The placement chosen, still showing the component it showed then: an Undo or the AI may have changed it.
  const current = st && node?.kind === 'instance' && node.definitionId === definitionId ? st.components[definitionId] : undefined;
  // Suggested once, as the dialog opens, so the field never changes under the author.
  const [suggested] = useState(() => (st && current ? uniqueCopyName(st, current.name) : ''));
  const [name, setName] = useState(suggested);
  const [busy, setBusy] = useState(false);
  // The placement moves to its new copy as the save lands: the form stays until the dialog closes.
  const def = current ?? (busy && st ? st.components[definitionId] : undefined);
  // The name, kept for the notice if the placement goes. The reach is the project's as it is now.
  const [opened] = useState(() => (current ? { name: current.name } : null));
  const reach = st && def ? reachOf(st, placesOf(st, definitionId)) : null;
  const input = useSelectedOnOpen();
  const close = useCloseOwn();
  // A code component's copy is new code: without Developer mode the dialog says so in place of the copy (#3463).
  const dev = useStore((s) => !!s.settings?.developerMode);
  const needs = def ? copyNeedsDeveloperMode(def, dev) : null;
  // Read-only or the AI at work holds the copy: the form stays, with why under it.
  const hold = useProjectBlock('make it unique');
  // Read-only lasts while the dialog is open: said in place of the form, with Close, as the other authoring dialogs do.
  const locked = hold?.kind === 'read-only' ? hold : null;
  const ready = !!def && !!name.trim() && !busy && !hold && !needs;
  const nameError = name.trim() ? undefined : 'Enter a name for the copy.';
  const make = async () => {
    if (!ready) return;
    const chosen = name.trim();
    setBusy(true);
    // An unchanged suggestion is left to the engine, which checks it against the project as it is by then. The
    // revision checked above goes with it, so a change still on its way (an Undo) can't swap the component copied.
    const from = getState();
    let r: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      r = await commitOps(
        [{ type: 'component.makeUnique', owner, nodeId, ...(chosen === suggested ? {} : { name: chosen }) }],
        'Make unique',
        undefined,
        revision
      );
    } finally {
      if (!r) setBusy(false);
    }
    if (!r) return;
    // A copy is made to be changed: its design opens on this placement, as Edit everywhere opens one (#3166). Only
    // once the editor shows it, and only while this placement still shows that copy, the view is the one the dialog
    // was opened from, and the design can be changed here. Otherwise the dialog just closes.
    const copyId = typeof r.results?.[0]?.definitionId === 'string' ? r.results[0].definitionId : null;
    // A code copy has no design to open on the page: its source opens in the code workspace instead.
    if (await openCodeCopy(copyId ?? undefined, r, { modal: from.modal, workspaceKey: from.snapshot?.workspaceKey })) return;
    await shownAt(r.revision, r.workspaceKey);
    const now = getState();
    const shown = now.snapshot?.state;
    const placed = shown ? treeFor(shown, owner)?.nodes[nodeId] : undefined;
    const copy = copyId && shown && Object.hasOwn(shown.components, copyId) ? shown.components[copyId] : undefined;
    const root = copy?.kind === 'managed' ? copy.tree?.rootIds[0] : undefined;
    const open =
      root &&
      placed?.kind === 'instance' &&
      placed.definitionId === copyId &&
      now.modal === from.modal &&
      now.snapshot?.workspaceKey === from.snapshot?.workspaceKey &&
      !!now.pageId &&
      now.pageId === from.pageId &&
      !now.definitionMode &&
      !now.templateMode &&
      now.mode === 'edit' &&
      !now.snapshot?.readOnly &&
      !contentMode(now.snapshot) &&
      !isRemoteShell(now);
    if (!open || !copyId) return close();
    setState({
      modal: null,
      definitionMode: { definitionId: copyId, returnPageId: now.pageId! },
      selection: { owner, instancePath: [nodeId], nodeId: root },
      rightTab: 'inspect',
      dockOpen: true
    });
  };
  return (
    <Modal
      title="Make unique"
      icon={<Badge icon={<Split />} tone={def ? 'neutral' : 'caution'} />}
      onClose={close}
      busy={busy}
      describedBy={
        def && !locked
          ? `make-unique-desc make-unique-subject make-unique-details${hold ? ' make-unique-held' : ''}${needs ? ' make-unique-needs' : ''}`
          : GONE_ID
      }
      footer={
        def && !locked && needs ? (
          <NeedsDeveloperModeFooter onClose={close} />
        ) : def && !locked ? (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={!ready}
              aria-describedby={hold ? 'make-unique-held' : undefined}
              onClick={() => void make()}
            >
              {busy ? 'Making unique…' : 'Make unique'}
            </button>
          </>
        ) : (
          <GoneClose onClose={close} />
        )
      }
    >
      <BlockedStatus block={hold} lifted="You can make it unique now." />
      {def && !locked ? (
        <div className="authoring-form">
          <FormStatus text={busy ? 'Making a unique copy' : (nameError ?? limitSaid(name.length, NAME_MAX, 'Names'))} />
          <p id="make-unique-desc" className="confirm-lead">
            This placement switches to its own copy and stops following {def.name}.
            {def.kind === 'code' ? ' The copy’s Svelte source opens in the code workspace.' : ''}
          </p>
          <Subject
            id="make-unique-subject"
            icon={<Component />}
            name={def.name}
            note={
              st
                ? `${placeOf(st, owner)}${whereItShows(st, owner)}, ${reach && reach.placements > 1 ? `1 of ${reach.placements} placements` : 'its only placement'}`
                : undefined
            }
          />
          <Details
            id="make-unique-details"
            items={[
              {
                kind: 'keep',
                icon: <ShieldCheck />,
                text:
                  reach && reach.placements > 1
                    ? `${reach.placements === 2 ? 'The other placement keeps' : `The other ${reach.placements - 1} placements keep`} following ${def.name}.`
                    : `${def.name} stays in Insert, ready to place again.`
              }
            ]}
          />
          <Field
            label="Name for the copy"
            hint={nameHint(name, WHERE_NAMES_SHOW)}
            error={nameError}
            extra={<Count length={name.length} max={NAME_MAX} />}
          >
            <input
              ref={input}
              className="input"
              autoFocus
              readOnly={busy || !!needs}
              aria-required="true"
              maxLength={NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && void make()}
            />
          </Field>
          {needs && <DeveloperModeNote id="make-unique-needs" text={needs} />}
          {hold && !locked && <BlockedNote block={hold} id="make-unique-held" live={false} />}
        </div>
      ) : locked ? (
        <BlockedNote block={locked} id={GONE_ID} live={false} />
      ) : (
        <GoneNotice>
          {node?.kind === 'instance' ? (
            'This placement now shows a different component, so no copy was made. Select it again to make it unique.'
          ) : opened ? (
            <>
              This placement of <strong>{opened.name}</strong> was removed, so there is nothing to make unique.
            </>
          ) : (
            'This placement was removed, so there is nothing to make unique.'
          )}
        </GoneNotice>
      )}
    </Modal>
  );
}

/** One piece of carried content as the preview says it: "Supporting text → Text", "Cards → Plans (6 items)". */
const carryText = (k: SwapCarry) => `${k.from === k.to ? k.from : `${k.from} → ${k.to}`}${k.items ? ` (${plural(k.items, 'item')})` : ''}`;
/** A style choice left behind, as a phrase: "Layout: Image last" reads "Layout (Image last)". */
const restyleText = (r: string) => r.replace(/^([^:]+): (.+)$/, '$1 ($2)');
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The order the designs are listed in: those of the same kind first, then the project's own, then the rest. */
const SWAP_GROUPS = ['Similar sections', 'Similar blocks', 'Your components', 'Other sections', 'Other blocks'];
/** Designs that can't stand in its place are listed last, under this heading, each with its reason. */
const UNFIT = 'Can’t be used here';
/** Past this many, what carries over is listed one per line, as the losses are, rather than as one long sentence. */
const CARRY_LIST = 3;
/** A placement with no content of its own: said the same on its row, in the plan and aloud. */
const NOTHING_TO_CARRY = 'No content of its own to carry over';

/** A design's picture, as Insert and the quick insert list draw it: a section's sketch, a block's icon, the project's own thumbnail. */
function SwapThumb({ choice, st, large }: { choice: SwapChoice; st: ProjectState; large?: boolean }) {
  const cls = `swap-thumb${large ? ' large' : ''}`;
  // A layout of the project's own is empty until something is put in it, so its photograph is a blank: its
  // structure says more.
  const from = choice.def.provenance?.componentId;
  if (choice.kind === 'component' && (choice.def.category === 'layout' || from?.startsWith('layout.'))) {
    return (
      <span className={`insert-thumb ${cls}`} aria-hidden="true">
        {from ? <SectionSketch id={from} /> : <DesignSketch def={choice.def} st={st} />}
      </span>
    );
  }
  if (choice.kind === 'component') {
    return (
      <span className={cls}>
        <ComponentThumb definitionId={choice.def.id} active fallback={<DesignSketch def={choice.def} st={st} />} />
      </span>
    );
  }
  if (choice.kind === 'section' && 'componentId' in choice.spec) {
    return (
      <span className={`insert-thumb ${cls}`} aria-hidden="true">
        <SectionSketch id={choice.spec.componentId} />
      </span>
    );
  }
  return (
    <span className={cls} data-icon aria-hidden="true">
      <LucideIcon name={choice.icon ?? 'layout-template'} size={large ? 22 : 16} />
    </span>
  );
}

/** The design being changed, pictured as the candidates are, so "from" and "to" read alike. */
function CurrentThumb({ def, st, section }: { def: ComponentDefinition; st: ProjectState; section: boolean }) {
  if (def.componentId && section) {
    return (
      <span className="insert-thumb swap-thumb" aria-hidden="true">
        <SectionSketch id={def.componentId} />
      </span>
    );
  }
  if (def.componentId) {
    return (
      <span className="swap-thumb" data-icon aria-hidden="true">
        <Component size={16} />
      </span>
    );
  }
  return (
    <span className="swap-thumb">
      <ComponentThumb definitionId={def.id} active fallback={<DesignSketch def={def} st={st} />} />
    </span>
  );
}

/** Why a design can't be used, without its own name, which its row already shows: "Has no “Content” slot for …". */
const reasonOf = (plan: SwapPlan, name: string) =>
  plan.problems.map((p) => sentence(p.startsWith(`“${name}” `) ? p.slice(name.length + 3) : p)).join(' ');
/** Whether the placement keeps what is inside it: elements in its slots carry over as content does. */
const holdsOf = (plan: SwapPlan) => Object.values(plan.slots ?? {}).some((ids) => ids.length);
/** What the change takes away, as a key: a pick holds only while what it would drop stays the same. */
const lossKey = (plan: SwapPlan) => JSON.stringify([plan.dropped, plan.restyled, plan.problems]);

/** What a design would do to the placement, in a few words: on its row, before it is picked. */
function fitOf(plan: SwapPlan | undefined, name: string): { kind: 'keep' | 'lose' | 'unfit'; text: string } {
  if (!plan || plan.problems.length) return { kind: 'unfit', text: plan ? reasonOf(plan, name) : UNFIT };
  if (plan.dropped.length)
    return {
      kind: 'lose',
      text: plan.kept.length || holdsOf(plan) ? `Drops ${plural(plan.dropped.length, 'field')}` : 'Drops all its content'
    };
  return { kind: 'keep', text: plan.kept.length || holdsOf(plan) ? 'Keeps all its content' : NOTHING_TO_CARRY };
}

/** The confirm's words: they name what it drops, so the author reads the cost on the button they press. */
const confirmText = (plan: SwapPlan | undefined) =>
  plan?.dropped.length ? `Change and drop ${plural(plan.dropped.length, 'field')}` : 'Change design';

/**
 * Show one placement as another design where it is (#374). Every design it could change to is listed with its
 * picture and what it would cost (keeps everything, drops some fields, or can't be used here, and why), so the
 * author compares before picking. Nothing is picked for them: the picked design's plan (what is dropped, what is
 * left behind, what carries over) is the same plan the change follows. One change, so one Undo brings the old design back.
 */
export function SwapComponentModal({ owner, nodeId, definitionId }: { owner: OwnerRef; nodeId: string; definitionId: string }) {
  const st = useStore((s) => s.snapshot?.state);
  const revision = useStore((s) => s.snapshot?.revision);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const dev = useStore((s) => !!s.settings?.developerMode);
  const tree = st ? treeFor(st, owner) : undefined;
  const node = tree && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  // The placement chosen, still showing the design it showed then: an Undo or the AI may have changed it.
  const current = node?.kind === 'instance' && node.definitionId === definitionId ? node : undefined;
  const def = st && current ? st.components[definitionId] : undefined;
  const [opened] = useState(() =>
    def && current
      ? { name: current.name ?? def.name, top: !!tree?.rootIds.includes(nodeId) && placementRole(st!, owner, nodeId) === 'section' }
      : null
  );
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const choices = useMemo(() => (st && current ? swapChoices(st, current, dev) : []), [st, current, dev, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  // Each design's plan, so every row says what it would keep or drop before it is picked.
  const plans = useMemo(
    () => new Map(st && tree && current ? choices.map((c) => [c.key, planSwap(st, owner, tree, current, c.def)] as const) : []),
    [st, tree, current, choices, owner]
  );
  // Nothing is picked until the author picks. A pick stands for the losses it showed: one that has gone since (an
  // Undo, the AI) is never swapped for another, and one whose losses have changed is shown again before it can be confirmed.
  const [picked, setPicked] = useState<{ key: string; name: string; losses: string; void?: boolean } | null>(null);
  const choice = picked ? choices.find((c) => c.key === picked.key) : undefined;
  const plan = choice ? (plans.get(choice.key) ?? null) : null;
  // A pick that can no longer be used says why; one whose losses changed asks to be looked at again.
  const refused = !!plan && plan.problems.length > 0;
  const changed = !!plan && !!picked && !refused && lossKey(plan) !== picked.losses;
  // Once a pick has gone, been refused or changed, it stays set aside until it is picked again, even if an Undo puts it back.
  const lapsed = !!picked && !picked.void && (!choice || refused || changed);
  useEffect(() => {
    if (lapsed) setPicked((p) => (p ? { ...p, void: true } : p));
  }, [lapsed]);
  const stale = !!picked?.void && !!plan && !refused && !changed;
  // What the dialog showed when the change was sent: the placement shows the new design as it lands, before the reply.
  const [sent, setSent] = useState<{
    plan: SwapPlan;
    choice: SwapChoice;
    choices: SwapChoice[];
    plans: Map<string, SwapPlan>;
    name: string;
  } | null>(null);
  const busy = !!sent;
  const offered = sent?.choices ?? choices;
  const offeredPlans = sent?.plans ?? plans;
  const designName = sent?.name ?? def?.name;
  const gone = !sent && !!picked && !choice;
  const id = useId();
  const close = useCloseOwn();
  const list = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  useHeldFocus(list);
  const title = opened?.top === false ? 'Change design' : 'Change section design';
  // Read-only or the AI at work holds the change: the form stays, with why under it.
  const hold = useProjectBlock('change its design');
  // Read-only lasts while the dialog is open: said in place of the form, with Close, as the other authoring dialogs do.
  const locked = hold?.kind === 'read-only' ? hold : null;
  const noun = opened?.top === false ? 'block' : 'section';
  const ready = !!plan && !refused && !changed && !stale && !lapsed && !busy && !readOnly && !hold;
  // A collection's layout is shared by every entry shown with it.
  const where = st
    ? owner.kind === 'template'
      ? `In the layout of ${st.collections?.[owner.id]?.settings.name ?? 'a collection'}, shown for every entry`
      : placeOf(st, owner)
    : undefined;

  // The rows in the order they are listed and reached by the arrow keys: usable designs by group, then the rest.
  const usable = offered.filter((c) => !offeredPlans.get(c.key)?.problems.length);
  const unfit = offered.filter((c) => !usable.includes(c));
  const groups = [
    ...SWAP_GROUPS.map((name) => ({ name, rows: usable.filter((c) => c.group === name) })),
    { name: UNFIT, rows: unfit }
  ].filter((g) => g.rows.length);
  const rows = groups.flatMap((g) => g.rows);
  // When every design is refused for the same reason, it is said once over them rather than on every row.
  const reasons = new Set(
    unfit.map((c) => {
      const p = offeredPlans.get(c.key);
      return p && p.problems.every((x) => x.startsWith(`“${c.def.name}” `)) ? reasonOf(p, c.def.name) : c.key;
    })
  );
  const sharedReason = unfit.length > 1 && reasons.size === 1 ? [...reasons][0] : null;
  // What the placement holds, named, for the way on when nothing can take it.
  const inside =
    current && tree
      ? Object.values(current.slots ?? {})
          .flat()
          .filter((i) => Object.hasOwn(tree.nodes, i))
      : [];
  const insideName =
    inside.length === 1 && st && tree ? `“${displayName(st, tree.nodes[inside[0]])}”` : `the ${plural(inside.length, 'element')}`;
  // A design refused for what the placement holds is said in the author's words, naming it.
  const occupied = Object.values(current?.slots ?? {}).filter((ids) => ids.length).length;
  const noPlace =
    inside.length > 0 &&
    unfit.length > 0 &&
    unfit.every((c) => {
      const p = offeredPlans.get(c.key)?.problems ?? [];
      return p.length === occupied && p.every((x) => x.startsWith(`“${c.def.name}” has no “`));
    });
  const unfitNote = sharedReason
    ? noPlace
      ? `None of these has a place for ${insideName} inside this ${noun}.`
      : `Each of these ${sharedReason.charAt(0).toLowerCase()}${sharedReason.slice(1)}`
    : null;
  // The confirm keeps the width of its longest words, so neither button moves as the pick changes.
  const confirmChars = Math.max(...[undefined, ...usable.map((c) => offeredPlans.get(c.key))].map((p) => confirmText(p).length));
  const [active, setActive] = useState<string | null>(null);
  // Rows reached by the keyboard scroll clear of the sticky heading over them, however many lines its reason takes.
  const [stickTop, setStickTop] = useState(30);
  useLayoutEffect(() => {
    const tops = [...(list.current?.querySelectorAll<HTMLElement>('.swap-group-top') ?? [])];
    const h = Math.max(0, ...tops.map((t) => t.offsetHeight)) + 4;
    if (h > 4 && h !== stickTop) setStickTop(h);
  });
  const activeIndex = rows.findIndex((c) => c.key === active);
  const optionId = (i: number) => `${id}-o${i}`;
  useEffect(() => {
    if (activeIndex >= 0) document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);
  const pick = (c: SwapChoice) => {
    const p = offeredPlans.get(c.key);
    if (busy || !p || p.problems.length) return;
    setActive(c.key);
    setPicked({ key: c.key, name: c.name, losses: lossKey(p) });
    // A new plan is read from its top: what it changes to, then what it drops.
    pane.current?.scrollTo({ top: 0 });
  };
  const onListKey = (e: React.KeyboardEvent) => {
    if (busy || !rows.length) return;
    const at = activeIndex >= 0 ? activeIndex : rows.findIndex((c) => c.key === picked?.key);
    const move = (to: number) => {
      e.preventDefault();
      setActive(rows[Math.max(0, Math.min(rows.length - 1, to))].key);
    };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at < 0 ? 0 : at - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(rows.length - 1);
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) {
      e.preventDefault();
      pick(rows[at]);
    } else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // The next design whose name starts with the letter typed, as a list of thirty wants.
      const letter = e.key.toLowerCase();
      const next = [...rows.slice(at + 1), ...rows.slice(0, at + 1)].find((c) => c.name.toLowerCase().startsWith(letter));
      if (next) move(rows.indexOf(next));
    }
  };

  const change = async () => {
    if (!ready || !plan || !choice || !def) return;
    setSent({ plan, choice, choices, plans, name: def.name });
    // Checked against the revision previewed, so a change on its way (an Undo, the AI) can't alter what was shown.
    let r: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      r = await applyOps(
        [{ type: 'instance.swapComponent', owner, nodeId, ...choice.spec, ...(plan.dropped.length ? { allowDrops: true } : {}) }],
        `Change ${opened?.name ?? 'section'} to ${choice.def.name}`,
        undefined,
        revision
      );
    } finally {
      if (!r) setSent(null);
    }
    if (r) close();
  };
  const shown = sent ?? (plan && choice ? { plan, choice } : null);
  const dropped = shown?.plan.dropped ?? [];
  const kept = shown?.plan.kept ?? [];
  const restyled = shown?.plan.restyled ?? [];
  const holds = !!shown && holdsOf(shown.plan);
  const carried = kept.map(carryText);
  const keepsAll = !dropped.length;
  // Losses first, each with its reason, then the settings left behind, what carries over, and the way back.
  const details: Detail[] = shown
    ? [
        ...(dropped.length
          ? [
              {
                kind: 'lose' as const,
                icon: <CircleMinus />,
                text: (
                  <>
                    <strong>
                      {carried.length || holds
                        ? `Drops ${plural(dropped.length, 'field')}`
                        : `Drops all its content: ${plural(dropped.length, 'field')}`}
                    </strong>
                    <ul className="swap-fields">
                      {dropped.map((d, i) => (
                        <li key={i}>
                          <span className="swap-field">{d.label}</span>
                          {d.reason && <span className="swap-field-why">{sentence(d.reason)}.</span>}
                        </li>
                      ))}
                    </ul>
                  </>
                )
              }
            ]
          : []),
        ...(restyled.length
          ? [
              {
                kind: 'note' as const,
                icon: <Info />,
                text: `Leaves behind what ${shown.choice.def.name} has no place for: ${listAll(restyled.map(restyleText))}.`
              }
            ]
          : []),
        ...(carried.length
          ? [
              {
                kind: 'keep' as const,
                icon: <ShieldCheck />,
                text:
                  carried.length > CARRY_LIST ? (
                    <>
                      {keepsAll
                        ? `Carries over all its content: ${plural(carried.length, 'field')}`
                        : `Carries over ${plural(carried.length, 'field')}`}
                      <ul className="swap-fields" data-kind="keep">
                        {carried.map((k, i) => (
                          <li key={i}>
                            <span className="swap-field">{k}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : keepsAll && !holds ? (
                    `Carries over all its content: ${listAll(carried)}.`
                  ) : (
                    `Carries over ${listAll(carried)}.`
                  )
              }
            ]
          : []),
        ...(holds ? [{ kind: 'keep' as const, icon: <ShieldCheck />, text: 'Carries over the elements inside it.' }] : []),
        ...(!carried.length && !holds && !dropped.length ? [{ kind: 'note' as const, icon: <Info />, text: `${NOTHING_TO_CARRY}.` }] : []),
        { kind: 'note', icon: <Undo2 />, text: `It stays where it is. One Undo brings ${designName ?? 'the old design'} back.` }
      ]
    : [];
  const said =
    busy && shown
      ? `Changing to ${shown.choice.def.name}`
      : gone
        ? `${picked!.name} is no longer offered here. Pick another design.`
        : refused && plan && picked
          ? `${picked.name} can no longer be used here. ${plan.problems.join(' ')} Pick another design.`
          : (changed || stale) && picked
            ? changed
              ? `What ${picked.name} would drop has changed. Pick it again to see it.`
              : `${picked.name} changed while this was open. Pick it again to see its plan and confirm it.`
            : shown
              ? `${shown.choice.def.name}: ${[
                  dropped.length
                    ? `drops ${carried.length || holds ? plural(dropped.length, 'field') : 'all its content'}`
                    : carried.length || holds
                      ? 'carries over all its content'
                      : NOTHING_TO_CARRY.toLowerCase(),
                  restyled.length ? `leaves behind ${plural(restyled.length, 'setting')}` : '',
                  dropped.length && carried.length ? `carries over ${plural(carried.length, 'field')}` : '',
                  dropped.length && holds ? 'carries over the elements inside it' : ''
                ]
                  .filter(Boolean)
                  .join(', ')}.`
              : undefined;
  return (
    <Modal
      title={title}
      wide
      icon={<Badge icon={<ArrowRightLeft />} tone={!def || (dropped.length && !changed && !refused && !stale) ? 'caution' : 'neutral'} />}
      onClose={close}
      busy={busy}
      describedBy={(def || busy) && offered.length && !locked ? `${id}-lead${hold ? ` ${id}-held` : ''}` : GONE_ID}
      footer={
        (def || busy) && offered.length && !locked ? (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className={`btn ${dropped.length && !changed && !refused && !stale ? 'btn-danger' : 'btn-primary'}`}
              style={{ width: `calc(${confirmChars} * 0.56em + 30px)` }}
              disabled={!ready}
              aria-describedby={hold ? `${id}-held` : undefined}
              onClick={() => void change()}
            >
              {busy ? 'Changing…' : confirmText(changed || refused || stale ? undefined : shown?.plan)}
            </button>
          </>
        ) : (
          <GoneClose onClose={close} />
        )
      }
    >
      <BlockedStatus block={hold} lifted="You can change its design now." />
      {(def || busy) && offered.length && !locked ? (
        <div className="authoring-form" data-testid="swap-component-dialog">
          <FormStatus text={said} />
          <p id={`${id}-lead`} className="confirm-lead">
            {usable.length || busy
              ? `Pick another design for this ${noun}. It stays where it is, and its content carries over wherever the new design has a matching field.`
              : `No other design can take this ${noun} as it is now.`}
          </p>
          {designName && (
            <Subject
              icon={def && st ? <CurrentThumb def={def} st={st} section={opened?.top !== false} /> : <Component />}
              name={designName}
              note={where}
            />
          )}
          <div className="swap-pick">
            <div className="swap-choose">
              <span id={`${id}-label`} className="swap-label">
                New design
              </span>
              <div className="swap-frame">
                <div
                  ref={list}
                  className="swap-list"
                  role="listbox"
                  tabIndex={0}
                  data-autofocus
                  aria-labelledby={`${id}-label`}
                  aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
                  aria-disabled={busy || undefined}
                  style={{ scrollPaddingBlockStart: stickTop }}
                  onKeyDown={onListKey}
                  onFocus={() => active === null && rows.length > 0 && setActive(picked?.key ?? rows[0].key)}
                >
                  {groups.map((g, gi) => (
                    <div
                      key={g.name}
                      role="group"
                      aria-labelledby={`${id}-g${gi}`}
                      className="swap-group"
                      data-unfit={g.name === UNFIT || undefined}
                    >
                      <div className="swap-group-top" role="presentation">
                        <div id={`${id}-g${gi}`} className="swap-group-head" role="presentation">
                          {g.name}
                        </div>
                        {g.name === UNFIT && unfitNote && (
                          <div id={`${id}-why`} className="swap-group-note" role="presentation">
                            {unfitNote}
                          </div>
                        )}
                      </div>
                      {g.rows.map((c) => {
                        const i = rows.indexOf(c);
                        const fit = fitOf(offeredPlans.get(c.key), c.def.name);
                        // A pick set aside (gone, refused or changed) is no longer shown as picked: it is picked again.
                        const selected = shown && !changed && !stale && !refused ? shown.choice.key === c.key : false;
                        const quiet = fit.kind === 'unfit' && !!sharedReason;
                        return (
                          <div
                            key={c.key}
                            id={optionId(i)}
                            role="option"
                            aria-selected={selected}
                            aria-disabled={fit.kind === 'unfit' || busy || undefined}
                            aria-labelledby={`${optionId(i)}-name`}
                            aria-describedby={quiet ? `${id}-why` : `${optionId(i)}-fit`}
                            className="swap-option"
                            data-active={i === activeIndex || undefined}
                            data-fit={fit.kind}
                            onClick={() => pick(c)}
                          >
                            <SwapThumb choice={c} st={st!} />
                            <span className="swap-option-text">
                              <span id={`${optionId(i)}-name`} className="swap-option-name">
                                {c.name}
                              </span>
                              {!quiet && (
                                <span id={`${optionId(i)}-fit`} className="swap-option-fit">
                                  {fit.kind === 'lose' && <CircleMinus aria-hidden="true" />}
                                  {fit.text}
                                </span>
                              )}
                            </span>
                            {selected && <Check className="swap-option-check" aria-hidden="true" />}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div ref={pane} className="swap-plan" id={`${id}-details`}>
              {gone ? (
                <div className="scope-note swap-note">
                  <CircleAlert />
                  <span>
                    <strong>{picked!.name}</strong> is no longer offered here. Pick another design.
                  </span>
                </div>
              ) : shown ? (
                <>
                  <div className="swap-plan-head">
                    <SwapThumb choice={shown.choice} st={st!} large />
                    <span className="swap-plan-name">
                      <span className="swap-plan-to">Changes to</span>
                      <strong>{shown.choice.def.name}</strong>
                    </span>
                  </div>
                  {refused ? (
                    <div className="scope-note danger">
                      <CircleAlert />
                      <span>
                        <strong>{shown.choice.def.name}</strong> can no longer be used here. {shown.plan.problems.join(' ')} Pick another
                        design.
                      </span>
                    </div>
                  ) : changed || stale ? (
                    <div className="scope-note swap-note">
                      <CircleAlert />
                      <span>
                        {changed ? (
                          <>
                            What <strong>{shown.choice.def.name}</strong> would drop has changed since you picked it. Pick it again to see
                            what it drops now.
                          </>
                        ) : (
                          <>
                            <strong>{shown.choice.def.name}</strong> changed while this was open. Pick it again to see its plan and confirm
                            it.
                          </>
                        )}
                      </span>
                    </div>
                  ) : (
                    <Details items={details} />
                  )}
                </>
              ) : (
                <div className="swap-empty">
                  <ArrowRightLeft aria-hidden="true" />
                  {usable.length ? (
                    <span>
                      Pick a design to see what carries over and what it would drop.
                      {unfit.length > 0 && (
                        <span className="swap-empty-note">
                          {unfit.length === 1
                            ? 'One design can’t be used here. It is listed last, with the reason.'
                            : `${unfit.length} designs can’t be used here. They are listed last, with the reason.`}
                        </span>
                      )}
                    </span>
                  ) : noPlace ? (
                    <span>
                      <strong className="swap-empty-title">
                        None of these designs has a place for {insideName} inside this {noun}.
                      </strong>
                      <span className="swap-empty-note">
                        Move {inside.length === 1 ? 'it' : 'them'} out of the {noun} first, then change its design.
                      </span>
                    </span>
                  ) : (
                    <span>
                      <strong className="swap-empty-title">None of these designs can be used here.</strong>
                      <span className="swap-empty-note">Each one says why in the list.</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
          {hold && !locked && <BlockedNote block={hold} id={`${id}-held`} live={false} />}
        </div>
      ) : locked ? (
        <BlockedNote block={locked} id={GONE_ID} live={false} />
      ) : (
        <GoneNotice>
          {def && !offered.length
            ? `No other design can stand here in place of ${def.name}.`
            : node?.kind === 'instance'
              ? 'This placement now shows a different design. Select it again to change it.'
              : 'This placement was removed, so there is nothing to change.'}
        </GoneNotice>
      )}
    </Modal>
  );
}

/**
 * Copy a component's definition as a new project component. Nothing placed moves to the copy, which is
 * what sets it apart from Make unique.
 */
export function DuplicateComponentModal({ definitionId, openedIn }: { definitionId: string; openedIn?: string }) {
  const st = useStore((s) => s.snapshot?.state);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const dev = useStore((s) => !!s.settings?.developerMode);
  // Bound to the project it was asked for in: another made from the same theme can hold the same component ID. One of
  // the theme's the project hasn't placed yet (from the library) is installed with its copy, as one step.
  const def = st && workspaceKey === openedIn ? copySource(st, definitionId) : undefined;
  // A theme's code component is copied to edit its source: named for that, and opened in the code workspace (#3463).
  const editable = !!def && isThemeCode(def);
  const needs = def ? copyNeedsDeveloperMode(def, dev) : null;
  // Suggested once, as the dialog opens, so the field never changes under the author.
  const [suggested] = useState(() => (st && def ? duplicateName(st, def.name) : ''));
  const [opened] = useState(() => def?.name);
  const [name, setName] = useState(suggested);
  const [busy, setBusy] = useState(false);
  const count = st && def ? placesOf(st, definitionId).reduce((n, p) => n + p.nodeIds.length, 0) : 0;
  const input = useSelectedOnOpen();
  const close = useCloseOwn();
  const [own] = useState(() => getState().modal);
  // Read-only or the AI at work holds the copy: the form stays, with why under it.
  const hold = useProjectBlock(editable ? 'make a copy' : 'duplicate it');
  // Read-only lasts while the dialog is open: said in place of the form, with Close, as the other authoring dialogs do.
  const locked = hold?.kind === 'read-only' ? hold : null;
  const ready = !!def && !!name.trim() && !busy && !hold && !needs;
  const nameError = name.trim() ? undefined : 'Enter a name for the copy.';
  const duplicate = async () => {
    const snap = getState().snapshot;
    const source = snap && snap.workspaceKey === openedIn ? copySource(snap.state, definitionId) : undefined;
    if (!ready || !snap || !source) return;
    const op = duplicateOperation(snap.state, source, name.trim(), suggested);
    setBusy(true);
    // The name was checked against this revision, so it goes with the change.
    let r: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      r = await commitOps([op], `Duplicate component ${def.name}`, undefined, snap.revision);
    } finally {
      if (!r) setBusy(false);
    }
    if (!r) return;
    const made = r.results?.[0]?.definitionId as string | undefined;
    // A code copy is made to edit its source: it opens in the code workspace.
    if (await openCodeCopy(made, r, { modal: own, workspaceKey: openedIn })) return;
    close();
    if (!made || getState().snapshot?.workspaceKey !== openedIn || op.type !== 'component.duplicate') return;
    // A code copy is edited in its source, not in Component Studio.
    if (def.kind === 'code') {
      toast(`Copied ${def.name} as ${op.name}`, 'info', {
        label: 'Open code',
        run: () => {
          const now = getState().snapshot;
          if (now?.workspaceKey === openedIn && now && Object.hasOwn(now.state.components, made))
            setState({ modal: { kind: 'source', definitionId: made } });
          else toast(`${op.name} is no longer in this project.`, 'info');
        }
      });
      return;
    }
    toast(`Duplicated ${def.name} as ${op.name}`, 'info', {
      label: 'Open in Component Studio',
      run: () => {
        if (getState().snapshot?.workspaceKey !== openedIn) return;
        if (!openComponentStudio(made)) toast(`${op.name} is no longer in this project.`, 'info');
      }
    });
  };
  return (
    <Modal
      title={editable ? 'Make an editable copy' : 'Duplicate component'}
      icon={<Badge icon={editable ? <FileCode2 /> : <Copy />} tone={def ? 'neutral' : 'caution'} />}
      onClose={close}
      busy={busy}
      describedBy={
        def && !locked
          ? `duplicate-component-desc duplicate-component-subject duplicate-component-details${hold ? ' duplicate-component-held' : ''}${needs ? ' duplicate-component-needs' : ''}`
          : GONE_ID
      }
      footer={
        def && !locked && needs ? (
          <NeedsDeveloperModeFooter onClose={close} />
        ) : def && !locked ? (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={!ready}
              aria-describedby={hold ? 'duplicate-component-held' : undefined}
              onClick={() => void duplicate()}
            >
              {busy ? (editable ? 'Making a copy…' : 'Duplicating…') : editable ? 'Make a copy' : 'Duplicate'}
            </button>
          </>
        ) : (
          <GoneClose onClose={close} />
        )
      }
    >
      <BlockedStatus block={hold} lifted="You can duplicate it now." />
      {def && !locked ? (
        <div className="authoring-form">
          <FormStatus
            text={busy ? (editable ? 'Making a copy' : 'Duplicating component') : (nameError ?? limitSaid(name.length, NAME_MAX, 'Names'))}
          />
          <p id="duplicate-component-desc" className="confirm-lead">
            {editable
              ? `Makes a code component of your own from ${def.name}’s Svelte source, and opens it in the code workspace.`
              : 'Makes a new component with the same design, which you can change on its own.'}
          </p>
          <Subject
            id="duplicate-component-subject"
            icon={<Component />}
            name={def.name}
            note={st ? reachOf(st, placesOf(st, definitionId)).text : undefined}
          />
          <Details
            id="duplicate-component-details"
            items={[
              {
                kind: 'keep',
                icon: <ShieldCheck />,
                text: count
                  ? `${count === 1 ? 'Its placement keeps' : `${everyPlacement(count, true)} keep`} following ${def.name}.`
                  : `${def.name} stays as it is.`
              },
              ...(editable
                ? [
                    {
                      kind: 'keep' as const,
                      icon: <Package />,
                      text: `The original ${def.name} stays in Insert, as it came with the theme.`
                    }
                  ]
                : [])
            ]}
          />
          {needs && <DeveloperModeNote id="duplicate-component-needs" text={needs} />}
          <Field
            label="Name for the copy"
            hint={nameHint(name, WHERE_NAMES_SHOW)}
            error={nameError}
            extra={<Count length={name.length} max={NAME_MAX} />}
          >
            <input
              ref={input}
              className="input"
              autoFocus
              readOnly={busy || !!needs}
              aria-required="true"
              maxLength={NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && void duplicate()}
            />
          </Field>
          {hold && !locked && <BlockedNote block={hold} id="duplicate-component-held" live={false} />}
        </div>
      ) : locked ? (
        <BlockedNote block={locked} id={GONE_ID} live={false} />
      ) : (
        <GoneNotice>
          <strong>{opened ?? 'This component'}</strong> is no longer in this project, so there is nothing to duplicate.
        </GoneNotice>
      )}
    </Modal>
  );
}

/**
 * Make it my own (#3478): the AI rebuilds a theme's code section as a managed design of the author's own that matches
 * it, with the change they describe here. Sent to the chat, as Build with AI sends a new component; the original stays
 * as it is, and nothing placed on the site moves to the new design.
 */
export function RebuildComponentModal({
  definitionId,
  openedIn,
  change: asked = '',
  placement
}: {
  definitionId: string;
  openedIn?: string;
  change?: string;
  placement?: { owner: OwnerRef; nodeId: string };
}) {
  const st = useStore((s) => s.snapshot?.state);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const runStatus = useStore((s) => s.runStatus);
  const waiting = useStore((s) => !!s.chatRequest);
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  // Bound to the project it was asked for in: another made from the same theme holds the same component ID.
  const def = st && workspaceKey === openedIn ? previewSubject(st, definitionId)?.def : undefined;
  // As a plain value: null when it isn't offered, '' when it can be used, else why it can't.
  const said = useStore((s) => rebuildSaid(s, def));
  const offer = said === null ? null : { problem: said || null };
  const [opened] = useState(() => def?.name);
  const [change, setChange] = useState(asked.slice(0, REBUILD_CHANGE_MAX));
  const input = useRef<HTMLTextAreaElement>(null);
  useHeldFocus(input);
  const close = useCloseOwn();
  // The AI changing the site, a request it is answering and one waiting in the chat each hold it, with why.
  const held: Blocked | null = aiBusy
    ? projectBlock({ aiBusy }, 'make it your own', runStatus)
    : runStatus
      ? { kind: 'ai', text: aiRunning(runStatus, 'make it your own') }
      : waiting
        ? { kind: 'ai', text: 'Another request is waiting to be sent in the chat. You can make it your own once it’s sent.' }
        : null;
  const problem = offer?.problem ?? null;
  const ready = !!def && !!offer && !problem && !held;
  const send = () => {
    const now = getState().snapshot;
    const source = now && now.workspaceKey === openedIn ? previewSubject(now.state, definitionId)?.def : undefined;
    if (!ready || !source) return;
    sendRebuild(source, change, placement);
  };
  return (
    <Modal
      title={def ? `Make ${def.name} your own` : 'Make it my own'}
      icon={<Badge icon={<Sparkles />} tone={def && offer ? 'neutral' : 'caution'} />}
      onClose={close}
      describedBy={
        def && offer
          ? `rebuild-component-desc rebuild-component-details${problem ? ' rebuild-component-refused' : held ? ' rebuild-component-held' : ''}`
          : GONE_ID
      }
      footer={
        def && offer ? (
          <>
            <button className="btn" onClick={close}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              data-rebuild-send
              disabled={!ready}
              aria-describedby={problem ? 'rebuild-component-refused' : held ? 'rebuild-component-held' : undefined}
              onClick={send}
            >
              <Sparkles aria-hidden="true" />
              Make it my own
            </button>
          </>
        ) : (
          <GoneClose onClose={close} />
        )
      }
    >
      <BlockedStatus block={problem ? null : held} lifted="You can make it your own now." />
      {def && offer ? (
        <div className="authoring-form">
          <p id="rebuild-component-desc" className="confirm-lead">
            The AI rebuilds {def.name} as a design of your own that matches it, with the change you describe. You can then edit it like any
            of your components, without Developer mode.
          </p>
          <Details
            id="rebuild-component-details"
            items={[
              {
                kind: 'change',
                icon: <Component />,
                text: 'It’s added to Your components once it shows at phone and desktop widths. Nothing on your pages changes.'
              },
              { kind: 'keep', icon: <ShieldCheck />, text: `${def.name} stays as it is, and its theme can still update it.` },
              { kind: 'note', icon: <Info />, text: `Compare the two from ${def.name}’s preview in Components.` },
              { kind: 'keep', icon: <Undo2 />, text: 'One Undo takes it back.' }
            ]}
          />
          {problem ? (
            <div id="rebuild-component-refused" className="scope-note info" data-rebuild-refused>
              <Info aria-hidden="true" />
              <span>{problem}</span>
            </div>
          ) : (
            <Field
              label="What would you like to change?"
              hint="Optional. Leave it empty to match it as it is."
              extra={<Count length={change.length} max={REBUILD_CHANGE_MAX} />}
            >
              <textarea
                ref={input}
                className="textarea"
                rows={3}
                autoFocus
                maxLength={REBUILD_CHANGE_MAX}
                value={change}
                placeholder="e.g. A dark background, and the buttons stacked on phones"
                onChange={(e) => setChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || isImeComposing(e)) return;
                  e.preventDefault();
                  send();
                }}
              />
            </Field>
          )}
          {held && !problem && <BlockedNote block={held} id="rebuild-component-held" live={false} />}
        </div>
      ) : def ? (
        // Still here, but the AI isn't (turned off, or a live session's role without it).
        <GoneNotice>
          <strong>{def.name}</strong> can be made your own only where the AI is available.
        </GoneNotice>
      ) : (
        <GoneNotice>
          <strong>{opened ?? 'This component'}</strong> is no longer in this project or its theme, so there is nothing to make your own.
        </GoneNotice>
      )}
    </Modal>
  );
}

/**
 * Switch placements (#3479): the placements of a theme component the author has a design of their own made from
 * (Make it my own, #3478) switch to that design where they are. Every placement is listed, each with what its content
 * keeps and what it can't, or why it can't switch; the one the author started from is chosen, and Switch everywhere
 * chooses every one, naming how far that reaches. What the chosen ones would drop is listed before they switch. One
 * change, so one Undo switches them all back; the theme's original stays installed.
 */
export function SwitchPlacementsModal({
  from,
  to,
  start,
  openedIn
}: {
  from: string;
  to?: string;
  start?: { owner: OwnerRef; nodeId: string };
  openedIn?: string;
}) {
  const snap = useStore((s) => (s.snapshot && s.snapshot.workspaceKey === openedIn ? s.snapshot : null));
  const st = snap?.state;
  const revision = snap?.revision;
  const original = st && Object.hasOwn(st.components, from) ? st.components[from] : undefined;
  const versions = useMemo(() => (st && original ? switchVersions(st, original) : []), [st, original]);
  const [target, setTarget] = useState(() => to ?? versions[0]?.id ?? '');
  const design = versions.find((v) => v.id === target);
  const problem = st ? switchProblem(st, from, target) : null;
  const rows = useMemo(() => (st && !problem ? switchRows(st, from, target) : []), [st, from, target, problem]);
  const [opened] = useState(() => original?.name);
  // Each choice with what it would lose when it was made. The one the author started from, while it can still switch,
  // is chosen as the dialog opens; nothing else is.
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(() => {
    const first = start ? rows.find((r) => r.key === placementKey(start.owner, start.nodeId) && !r.refusal) : undefined;
    return new Map(first ? [[first.key, lossesOf(first)]] : []);
  });
  const [lapsed, setLapsed] = useState(0);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const close = useCloseOwn();
  const hold = useProjectBlock('switch placements');
  // Content mode protects the site's design, and a switch changes it: the project would refuse it.
  const designHeld =
    st && contentModeOn(st) ? 'Content mode protects the site’s design: unlock design editing to switch placements.' : null;
  const usable = rows.filter((r) => !r.refusal);
  // A choice stands while its placement can still switch and would lose what it showed when it was chosen.
  const picked = usable.filter((r) => chosen.get(r.key) === lossesOf(r));
  // One an Undo, the AI or another window has changed since is let go of for good, and said so: it is never switched
  // unseen, even if a later change puts it back as it was.
  const fallen = [...chosen.keys()].filter((k) => !picked.some((r) => r.key === k));
  const fallenKey = fallen.join('\n');
  useEffect(() => {
    if (!fallen.length || busy) return;
    setChosen((c) => new Map([...c].filter(([k]) => !fallen.includes(k))));
    setLapsed(fallen.length);
  }, [fallenKey, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  // The design picked gone while another of the author's is still here: the dialog goes on with that one, choosing again.
  useEffect(() => {
    if (busy || design || !versions.length) return;
    setTarget(versions[0].id);
    setChosen(new Map());
  }, [design, versions, busy]);
  // Tried together on a copy of the project once per choice, so a clash between them is said before anything is sent.
  const pickedKeys = picked.map((r) => r.key).join('\n');
  const batch = useMemo(() => (st ? switchBatch(st, picked, target) : { operations: [], refusal: null }), [st, pickedKeys, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const drops = picked.filter((r) => r.plan.dropped.length);
  const dropCount = drops.reduce((n, r) => n + r.plan.dropped.length, 0);
  const everywhere = usable.length > 0 && picked.length === usable.length;
  const left = picked.filter((r) => r.plan.restyled.length);
  const ready = !!st && !problem && picked.length > 0 && !batch.refusal && !hold && !designHeld && !busy;
  const toggle = (row: SwitchRow, on: boolean) => {
    setLapsed(0);
    setChosen((c) => (on ? new Map([...c, [row.key, lossesOf(row)]]) : new Map([...c].filter(([k]) => k !== row.key))));
  };
  const chooseAll = () => {
    setLapsed(0);
    setChosen(new Map(usable.map((r) => [r.key, lossesOf(r)])));
  };
  const switchThem = async () => {
    if (!ready || !design) return;
    setBusy(true);
    let r: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      // Checked against the revision shown, so what an Undo or the AI changed meanwhile is never switched unseen.
      r = await applyOps(batch.operations, `Switch ${plural(batch.operations.length, 'placement')} to ${design.name}`, undefined, revision);
    } finally {
      setBusy(false);
    }
    if (r) close();
  };
  const reachAll = st && usable.length ? switchReach(st, usable) : '';
  const confirm = busy
    ? 'Switching…'
    : dropCount
      ? `Switch and drop ${plural(dropCount, 'field')}`
      : picked.length > 1
        ? `Switch ${picked.length} placements`
        : 'Switch placement';
  const lapseNote = lapsed
    ? `${plural(lapsed, 'placement')} you chose changed while this was open, so ${lapsed === 1 ? 'it was' : 'they were'} let go of. Choose again.`
    : null;
  const said = busy ? `Switching to ${design?.name}` : (batch.refusal ?? lapseNote ?? undefined);
  const live = !!st && !!original && !!design && !problem;
  return (
    <Modal
      title={design ? `Switch to ${design.name}` : 'Switch placements'}
      wide
      icon={<Badge icon={<ArrowRightLeft />} tone={live ? (dropCount ? 'caution' : 'neutral') : 'caution'} />}
      onClose={close}
      busy={busy}
      describedBy={live ? `${id}-lead${hold ? ` ${id}-held` : ''}` : GONE_ID}
      footer={
        live ? (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className={`btn ${dropCount ? 'btn-danger' : 'btn-primary'}`}
              data-switch-confirm
              disabled={!ready}
              aria-describedby={hold ? `${id}-held` : undefined}
              onClick={() => void switchThem()}
            >
              {confirm}
            </button>
          </>
        ) : (
          <GoneClose onClose={close} />
        )
      }
    >
      <BlockedStatus block={hold} lifted="You can switch placements now." />
      {live ? (
        <div className="authoring-form" data-testid="switch-placements-dialog">
          <FormStatus text={said} />
          <p id={`${id}-lead`} className="confirm-lead">
            Choose the placements of {original.name} that switch to {design.name}. Each stays where it is, and keeps its content wherever
            the two designs have a matching field.
          </p>
          {versions.length > 1 && (
            <Field label="Your design">
              <select
                className="select"
                data-switch-design
                value={target}
                disabled={busy}
                onChange={(e) => (setTarget(e.target.value), setChosen(new Map()), setLapsed(0))}
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {rows.length ? (
            <>
              <div className="switch-all">
                <button className="btn btn-sm" data-switch-everywhere disabled={busy || !usable.length || everywhere} onClick={chooseAll}>
                  {usable.length === rows.length ? 'Switch everywhere' : 'Choose every one that can switch'}
                </button>
                <span className="switch-reach" data-switch-reach>
                  {usable.length
                    ? `${usable.length === rows.length ? 'Everywhere' : 'Every one that can switch'}: ${reachAll}`
                    : 'None of its placements can switch.'}
                </span>
              </div>
              <ul className="placement-rows" aria-label={`Placements of ${original.name}`}>
                {rows.map((r) => {
                  const leaves = r.plan.restyled.length ? `leaves behind ${plural(r.plan.restyled.length, 'setting')}` : '';
                  const kept = r.plan.dropped.length
                    ? `Drops ${listAll(r.plan.dropped.map((d) => d.label))}`
                    : r.plan.kept.length || holdsOf(r.plan)
                      ? 'Keeps all its content'
                      : NOTHING_TO_CARRY;
                  const fit = r.refusal ?? (leaves ? `${kept}, and ${leaves}` : kept);
                  return (
                    <li
                      key={r.key}
                      className="placement-row"
                      data-switch-row={r.key}
                      data-fit={r.refusal ? 'unfit' : r.plan.dropped.length ? 'lose' : 'keep'}
                    >
                      <label>
                        <input
                          type="checkbox"
                          checked={picked.includes(r)}
                          disabled={busy || !!r.refusal}
                          aria-describedby={`${id}-${r.key}`}
                          onChange={(e) => toggle(r, e.target.checked)}
                        />
                        <span className="placement-row-text">
                          <span className="placement-row-where">{r.where}</span>
                          {r.name !== original.name && <span className="placement-row-name">{r.name}</span>}
                          <span id={`${id}-${r.key}`} className="placement-row-fit">
                            {fit}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <Details
                items={[
                  ...(picked.length
                    ? [
                        {
                          kind: 'change' as const,
                          icon: <ArrowRightLeft />,
                          text: `Switches ${st ? switchReach(st, picked) : plural(picked.length, 'placement')}.`
                        }
                      ]
                    : []),
                  ...(drops.length
                    ? [
                        {
                          kind: 'lose' as const,
                          icon: <CircleMinus />,
                          text: (
                            <>
                              <strong>Can’t carry over {plural(dropCount, 'field')}</strong>
                              <ul className="swap-fields" data-switch-drops>
                                {drops.flatMap((r) =>
                                  r.plan.dropped.map((d, i) => (
                                    <li key={`${r.key}:${i}`}>
                                      <span className="swap-field">
                                        {r.where}: {d.label}
                                      </span>
                                      {d.reason && <span className="swap-field-why">{sentence(d.reason)}.</span>}
                                    </li>
                                  ))
                                )}
                              </ul>
                            </>
                          )
                        }
                      ]
                    : []),
                  ...(left.length
                    ? [
                        {
                          kind: 'note' as const,
                          icon: <Info />,
                          text: (
                            <>
                              Leaves behind what {design.name} has no place for
                              <ul className="swap-fields" data-kind="keep" data-switch-left>
                                {left.flatMap((r) =>
                                  r.plan.restyled.map((x, i) => (
                                    <li key={`${r.key}:${i}`}>
                                      <span className="swap-field">
                                        {r.where}: {restyleText(x)}
                                      </span>
                                    </li>
                                  ))
                                )}
                              </ul>
                            </>
                          )
                        }
                      ]
                    : []),
                  {
                    kind: 'keep',
                    icon: <ShieldCheck />,
                    text: `${original.name} stays installed, and placements you don’t choose keep showing it.`
                  },
                  { kind: 'note', icon: <Undo2 />, text: 'One Undo switches them all back.' }
                ]}
              />
              {designHeld && (
                <div className="scope-note info" data-switch-held>
                  <Info aria-hidden="true" />
                  <span>{designHeld}</span>
                </div>
              )}
              {batch.refusal && (
                <div className="scope-note info" data-switch-refused>
                  <Info aria-hidden="true" />
                  <span>{batch.refusal}</span>
                </div>
              )}
            </>
          ) : (
            <p className="muted">{original.name} isn’t placed anywhere you can switch.</p>
          )}
          {/* Outside the list, so it is still seen when the last placement chosen has gone from it. */}
          {lapseNote && (
            <div className="scope-note info" data-switch-lapsed>
              <Info aria-hidden="true" />
              <span>{lapseNote}</span>
            </div>
          )}
          {hold && <BlockedNote block={hold} id={`${id}-held`} live={false} />}
        </div>
      ) : (
        <GoneNotice>{problem ?? `${opened ?? 'This theme component'} has no design of your own to switch to.`}</GoneNotice>
      )}
    </Modal>
  );
}

/** Rename one of the project's components, and say what it is for. Every placement keeps showing it. */
export function RenameComponentModal({ definitionId }: { definitionId: string }) {
  const def = useStore((s) =>
    s.snapshot && Object.hasOwn(s.snapshot.state.components, definitionId) ? s.snapshot.state.components[definitionId] : undefined
  );
  const revision = useStore((s) => s.snapshot?.revision);
  // What the fields showed when the dialog opened: only a field the author changed is saved, so a change made
  // meanwhile (by the AI) to the other one is kept.
  const [shown] = useState(() => ({ name: def?.name.trim() ?? '', description: def?.description?.trim() ?? '' }));
  const st = useStore((s) => s.snapshot?.state);
  const reach = st && def ? reachOf(st, placesOf(st, definitionId)).text : undefined;
  const [name, setName] = useState(def?.name ?? '');
  const [description, setDescription] = useState(def?.description ?? '');
  const [busy, setBusy] = useState(false);
  const input = useSelectedOnOpen();
  const close = useCloseOwn();
  // Read-only or the AI at work holds the rename: the form stays, with why under it.
  const hold = useProjectBlock('rename it');
  // Read-only lasts while the dialog is open: said in place of the form, with Close, as the other authoring dialogs do.
  const locked = hold?.kind === 'read-only' ? hold : null;
  const ready = def?.owner === 'project' && !!name.trim() && !busy && !hold;
  const save = async () => {
    if (!ready) return;
    const n = name.trim();
    const d = description.trim();
    const renamed = n !== shown.name;
    const described = d !== shown.description;
    if (!renamed && !described) return close();
    setBusy(true);
    // Checked against the revision shown, so the name kept when only the description changes is the current one.
    let r: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      r = await applyOps(
        [{ type: 'component.rename', definitionId, name: renamed ? n : def.name, ...(described ? { description: d } : {}) }],
        `Rename component ${renamed ? n : def.name}`,
        undefined,
        revision
      );
    } finally {
      if (!r) setBusy(false);
    }
    if (r) close();
  };
  const nameError = name.trim() ? undefined : 'Enter a component name.';
  // Enter saves from either field, so the description wraps but stays one paragraph.
  const onKey = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || isImeComposing(e)) return;
    e.preventDefault();
    void save();
  };
  return (
    <Modal
      title="Rename component"
      icon={<Badge icon={<Pencil />} tone={def ? 'neutral' : 'caution'} />}
      onClose={close}
      busy={busy}
      describedBy={def && !locked ? `rename-component-desc rename-component-subject${hold ? ' rename-component-held' : ''}` : GONE_ID}
      footer={
        def && !locked ? (
          <>
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={!ready}
              aria-describedby={hold ? 'rename-component-held' : undefined}
              onClick={() => void save()}
            >
              {busy ? 'Renaming…' : 'Rename'}
            </button>
          </>
        ) : (
          <GoneClose onClose={close} />
        )
      }
    >
      <BlockedStatus block={hold} lifted="You can rename it now." />
      {def && !locked ? (
        <div className="authoring-form">
          <FormStatus
            text={
              busy
                ? 'Renaming component'
                : (nameError ??
                  ([limitSaid(name.length, NAME_MAX, 'Names'), limitSaid(description.length, DESCRIPTION_MAX, 'Descriptions')]
                    .filter(Boolean)
                    .join(' ') ||
                    undefined))
            }
          />
          <p id="rename-component-desc" className="confirm-lead">
            The new name shows in Components and on every placement. Its design and content stay as they are.
          </p>
          <Subject id="rename-component-subject" icon={<Component />} name={shown.name} note={reach} />
          <Field
            label="Component name"
            hint={nameHint(name, WHERE_NAMES_SHOW)}
            error={nameError}
            extra={<Count length={name.length} max={NAME_MAX} />}
          >
            <input
              ref={input}
              className="input"
              autoFocus
              readOnly={busy}
              aria-required="true"
              maxLength={NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={onKey}
            />
          </Field>
          <Field
            label={
              <>
                Description <span className="authoring-optional">(optional)</span>
              </>
            }
            hint={
              description.length >= DESCRIPTION_MAX
                ? `Descriptions can be up to ${DESCRIPTION_MAX} characters.`
                : 'Shown when you point at it in Insert, and found by search.'
            }
            extra={<Count length={description.length} max={DESCRIPTION_MAX} />}
          >
            <textarea
              className="textarea"
              rows={2}
              readOnly={busy}
              maxLength={DESCRIPTION_MAX}
              value={description}
              placeholder="What this component is for"
              onChange={(e) => setDescription(e.target.value.replace(/\s*\n\s*/g, ' '))}
              onKeyDown={onKey}
            />
          </Field>
          {hold && !locked && <BlockedNote block={hold} id="rename-component-held" live={false} />}
        </div>
      ) : locked ? (
        <BlockedNote block={locked} id={GONE_ID} live={false} />
      ) : (
        <GoneNotice>
          <strong>{shown.name || 'This component'}</strong> has been deleted, so there is nothing to rename.
        </GoneNotice>
      )}
    </Modal>
  );
}

/**
 * Rename a component in the personal library (#2205): the name Insert lists it under in every project, and the name
 * it takes when it is inserted or exported. Projects that inserted it keep their own copies and names.
 */
export function RenameSavedModal({ entry }: { entry: { id: string; digest: string; name: string } }) {
  const [name, setName] = useState(entry.name);
  const [busy, setBusy] = useState(false);
  const input = useSelectedOnOpen();
  const close = useCloseOwn();
  const ready = !!name.trim() && !busy;
  const save = async () => {
    if (!ready) return;
    const n = name.trim();
    if (n === entry.name) return close();
    setBusy(true);
    const r = await api.project
      .renameSavedComponent(entry.id, entry.digest, n)
      .catch((e: Error) => ({ ok: false, changed: false, message: `It couldn’t be renamed: ${e.message}` }));
    if (r.ok || r.changed) setState({ libraryVersion: getState().libraryVersion + 1 });
    if (!r.ok) {
      setBusy(false);
      if (r.message) toast(r.message, r.changed ? 'info' : 'error');
      if (r.changed) close();
      return;
    }
    close();
  };
  const nameError = name.trim() ? undefined : 'Enter a component name.';
  return (
    <Modal
      title="Rename saved component"
      icon={<Badge icon={<Pencil />} />}
      onClose={close}
      busy={busy}
      describedBy="rename-saved-desc rename-saved-subject"
      footer={
        <>
          <button className="btn" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!ready} onClick={() => void save()}>
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </>
      }
    >
      <div className="authoring-form">
        <FormStatus text={busy ? 'Renaming component' : (nameError ?? limitSaid(name.length, NAME_MAX, 'Names'))} />
        <p id="rename-saved-desc" className="confirm-lead">
          The new name shows in Insert in every project, and is the name it takes when you insert or export it. Projects it was inserted
          into keep their own copies.
        </p>
        <Subject id="rename-saved-subject" icon={<Library />} name={entry.name} note="In your personal library" />
        <Field
          label="Component name"
          hint={nameHint(name, 'Shown in Components under Saved across projects.')}
          error={nameError}
          extra={<Count length={name.length} max={NAME_MAX} />}
        >
          <input
            ref={input}
            className="input"
            autoFocus
            readOnly={busy}
            aria-required="true"
            maxLength={NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || isImeComposing(e)) return;
              e.preventDefault();
              void save();
            }}
          />
        </Field>
      </div>
    </Modal>
  );
}

/*
 * The page dialogs join the confirmation family too: a badge for the action, the page set apart with its address,
 * the decision the action needs (where links go, where links to its sections land), then one line for each thing
 * that changes, goes, stays and can be undone. Deleting a page can be undone, so it takes the recoverable step
 * (an outlined red action), as a discard does; making a page Home is the accent's.
 */

/**
 * The glyph for where a link lives: the shared header or footer, a page, a component, or a collection entry's text
 * (a post or case study, shown with the glyph the Pages panel gives a dated article).
 */
function holderIcon(owner: LinkHolder) {
  if (owner.kind === 'shell') return owner.id === 'header' ? <PanelTop data-shared="" /> : <PanelBottom data-shared="" />;
  if (owner.kind === 'entry') return <Newspaper />;
  return owner.kind === 'component' ? <Component /> : <FileText />;
}

/**
 * How a link in the review reads: where it is, its label in quotes, and where it will land. A link that jumped to a
 * section shows that section's ID, then the place chosen for it on the new page (or that one is still to choose).
 */
function RemovedPageLink({ use, landing }: { use: PageLinkUse; landing?: { text: string; pending?: boolean } }) {
  return (
    <li>
      {holderIcon(use.owner)}
      <span className="page-dialog-where">{use.where}</span>
      <span className="page-dialog-label">“{use.label}”</span>
      {use.link.anchor && (
        <span className="page-dialog-dest">
          <span className="page-dialog-address" data-old={landing ? '' : undefined}>
            #{use.link.anchor}
          </span>
          {landing && (
            <>
              <span className="page-dialog-arrow" aria-hidden="true">
                →
              </span>
              <span className="sr-only">{landing.pending ? 'still needs a place' : 'will open'}</span>
              <span className="page-dialog-landing" data-pending={landing.pending || undefined} aria-hidden={landing.pending || undefined}>
                {landing.text}
              </span>
            </>
          )}
        </span>
      )}
    </li>
  );
}

/** A choice for a missing section that has not been made yet: the select shows its prompt. */
const UNCHOSEN = '\u0000unchosen';

/** No page chosen yet: shown when the replacement picked before has gone. */
const NO_PAGE = '';

/** Pages filed under `page` by address (`/services/garden-design/` under `/services/`): deleting it leaves them. */
function pagesUnder(st: ProjectState, pageId: string) {
  const route = st.pages[pageId]?.route;
  if (!route || route === '/') return [];
  return st.site.pageOrder.filter((id) => id !== pageId && st.pages[id]?.route.startsWith(route)).map((id) => st.pages[id]);
}

/** Labels in quotes, joined the way a sentence lists them. */
const quoted = (uses: PageLinkUse[]) => listAll([...new Set(uses.map((u) => `“${u.label}”`))]);

/**
 * `picking` is for the only page chosen in Pages' Select mode, which ends once the page has gone. `back`: asked from
 * Project health's sample content (#6940), which it goes back to, kept or deleted.
 */
export function DeletePageModal({ pageId, picking, back }: { pageId: string; picking?: boolean; back?: 'samples' }) {
  const snap = useStore((s) => s.snapshot);
  const st = snap!.state;
  const page = st.pages[pageId];
  const isHome = st.site.homePageId === pageId;
  // What leads here, whatever the replacement: links from the rest of the site, and old addresses.
  const { uses, addresses: old } = useMemo(() => reviewPageRemoval(st, pageId, undefined), [st, pageId]);
  const linked = uses.length > 0;
  // The old addresses are sent on or let go as the author says (#5939), asked again when they are not the same ones.
  const oldKey = [snap?.workspaceKey, pageId, ...old].join('\u0000');
  const [oldChoice, setOldChoice] = useState<{ key: string; choice: 'forward' | 'retire' }>();
  const oldChosen = old.length && oldChoice?.key === oldKey ? oldChoice.choice : undefined;
  const forward = oldChosen === 'forward';
  // Its own address can send visitors on too, where the website was published with it: that address, and no other.
  const canKeep = canKeepAddress(st, pageId);
  const [keepRoute, setKeepRoute] = useState<string>();
  const keep = canKeep && keepRoute === page?.route;
  // The Home page is always published and open, so a draft or a page with a password is never offered to replace it.
  // Nor is a draft where visitors are sent: the website leaves out a redirect to one.
  const publishedOnly = isHome || !linked || forward || keep;
  const unfit = (p: ProjectState['pages'][string]) => (publishedOnly && isDraftPage(st, p)) || (isHome && p.passwordProtected === true);
  const others = st.site.pageOrder.filter((id) => id !== pageId && !(st.pages[id] && unfit(st.pages[id])));
  // Links go to Home unless another page is chosen. Addresses alone go nowhere until the author names a page, whatever
  // links to the page meanwhile.
  const [picked, setPicked] = useState(isHome ? others[0] : linked ? st.site.homePageId : undefined);
  // Home can leave a new blank Home in its place instead: the choice made when no other page can take over, and
  // the only one while none can.
  const [blankChosen, setBlankChosen] = useState(isHome && !others.length);
  const blank = isHome && (blankChosen || !others.length);
  // Once it is the only choice it stays chosen: a page published again later (an undo, the assistant) never
  // brings back a page pick the author can no longer see.
  useEffect(() => {
    if (isHome && !others.length) setBlankChosen(true);
  }, [isHome, others.length]);
  const homeChoice = useId();
  const oldChoiceId = useId();
  // A replacement that has gone since it was picked (an undo, the assistant) is never swapped for another page
  // without asking: the author chooses again. So too when the blank Home was chosen and this page has since
  // stopped being Home: the page picked before that is never used without asking.
  const pagePicked =
    !blank && !blankChosen && picked && picked !== pageId && Object.hasOwn(st.pages, picked) && !unfit(st.pages[picked])
      ? picked
      : undefined;
  const replacement: PageReplacement = blank ? NEW_HOME : pagePicked;
  // Section choices hold only for the replacement and the project they were made for: a new replacement or any
  // change to the project (an undo, the assistant) asks again.
  const [sections, setSections] = useState<{ key: string; choices: Map<string, string> }>({ key: '', choices: new Map() });
  const key = [snap?.workspaceKey, pageId, pagePicked, snap?.revision].join('\u0000');
  const choices = sections.key === key ? sections.choices : new Map<string, string>();
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const review = reviewPageRemoval(st, pageId, replacement);
  const follows = st.site.headerMenuOrder === 'follow';
  const refs = review.uses.length;
  const plan = planPageRemoval(st, pageId, replacement, choices, { old: oldChosen, keep });
  const target = pagePicked ? st.pages[pagePicked] : undefined;
  // Read-only or the AI at work holds the deletion: said on its own row above the buttons, while whatever else still
  // blocks it stays beside them.
  const hold = useProjectBlock('delete this page');
  // A page deleted some other way (the assistant) takes its dialog with it, so an undo never brings the dialog back.
  useEffect(() => {
    const modal = getState().modal;
    if (!page && !busy && modal?.kind === 'delete-page' && modal.pageId === pageId)
      void (back ? backToSamples() : setState({ modal: null }));
  }, [page, busy, pageId, back]);
  const close = () => !busy && void (back ? backToSamples() : setState({ modal: null }));
  if (!page) return null;
  const pick = (id: string) => (setBlankChosen(false), setPicked(id));
  const choose = (fragment: string, value: string) => setSections({ key, choices: new Map(choices).set(fragment, value) });
  // The replacement page's sections as they will be once this page's cards have left their lists.
  const { options } = sectionOptions(review.cards.length ? withoutCards(st, pageId) : st, pagePicked);
  const remove = async () => {
    if (!plan.operations || busy || hold) return;
    const workspaceKey = snap?.workspaceKey;
    // Read before the change lands: the project's update can move the canvas off a deleted page before applyOps answers.
    const wasOpen = getState().pageId === pageId;
    // Only leave the current page when it is the one that went.
    const leave = () => {
      const current = getState().pageId;
      // A new blank Home is the Home page the deletion left.
      if (wasOpen || current === pageId || !getState().snapshot?.state.pages[current ?? ''])
        selectPage(pagePicked ?? getState().snapshot?.state.site.homePageId ?? st.site.homePageId);
    };
    const mine = () => {
      const now = getState();
      return now.snapshot?.workspaceKey === workspaceKey && now.modal?.kind === 'delete-page' && now.modal.pageId === pageId;
    };
    setBusy(true);
    let done: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      done = await commitOps(plan.operations, `Delete page ${page.title}`, undefined, snap?.revision);
      // Back to sample content once the page has left it, still busy here meanwhile, so the dialog goes back once.
      if (done && back && mine()) {
        await backToSamples({ text: deletedPageText(page.title), r: done });
        // Not in another project opened meanwhile.
        if (getState().snapshot?.workspaceKey === workspaceKey) leave();
        return;
      }
    } finally {
      setBusy(false);
    }
    // Only this dialog closes, and only in the project it was opened in.
    const now = getState();
    if (!done || now.snapshot?.workspaceKey !== workspaceKey) return;
    if (mine()) setState({ modal: null });
    if (picking) window.dispatchEvent(new CustomEvent(PAGES_DELETED_EVENT, { detail: { opening: workspaceKey } }));
    leave();
    // The row that opened this is gone: keyboard focus goes to the current page's row.
    setTimeout(
      () =>
        (
          document.querySelector<HTMLElement>('.pages-list [data-page][aria-selected="true"]') ??
          document.querySelector<HTMLElement>('.pages-list [data-row][tabindex="0"]')
        )?.focus(),
      0
    );
  };
  const draft = isDraftPage(st, page);
  const asks = linked || isHome || forward || keep;
  const missing = target ? review.missing : [];
  const open = missing.filter((m) => !choices.has(m.fragment)).length;
  const under = pagesUnder(st, pageId);
  const linkWord = (n: number) => `${n} link${n === 1 ? '' : 's'}`;
  // What the blank Home choice means, said under it: and, when it is the only choice, why.
  const blankNote = !blank
    ? undefined
    : `An empty page at /, with the header and footer, becomes the home page. No other page changes address.${others.length ? '' : st.site.pageOrder.length > 1 ? ' Every other page is a draft or asks for a password, so none can be the home page.' : ''}`;
  // What the replacement choice means, said under it where it needs saying: a page still to choose, a draft that
  // would stop the export, or the new home page's move. A published page needs nothing: the line below says it.
  const outcome = !target ? (
    `Choose the page ${isHome ? 'that becomes the home page' : refs ? `its ${linkWord(refs)} open instead` : 'visitors open instead'}.`
  ) : isHome ? (
    <>
      “{target.title}” moves from <span className="page-dialog-address">{target.route}</span> to{' '}
      <span className="page-dialog-address">/</span>, the home page’s address.
    </>
  ) : isDraftPage(st, target) ? (
    `“${target.title}” is a draft: your site can’t be exported until it is published, or until you choose a published page here.`
  ) : undefined;
  // Where each section the links jump to will land on the replacement page, as chosen so far.
  const landings = new Map<string, { text: string; pending?: boolean }>();
  for (const m of missing) {
    const choice = choices.get(m.fragment);
    const text = choice === undefined ? undefined : choice === '' ? 'top of page' : options.find((o) => o.value === choice)?.text;
    landings.set(m.fragment, text === undefined ? { text: 'to choose', pending: true } : { text: choice === '' ? text : `“${text}”` });
  }
  // Once every section has a place and the plan is still refused, the choices behind it: those giving a section a
  // new ID when that would take an ID away, else one that no longer fits the page, else every section picked.
  const unsettled = old.length > 0 && !oldChosen;
  const refused = !!target && !open && !unsettled && !plan.operations;
  // Top of page ('') can never be refused, so only a section picked is a candidate.
  const placed = missing.filter((m) => !!choices.get(m.fragment));
  const named = placed.filter((m) =>
    plan.lost.length ? choices.get(m.fragment)!.startsWith(SECTION_NODE) : !options.some((o) => o.value === choices.get(m.fragment))
  );
  const implicated = new Set(refused ? (named.length ? named : placed).map((m) => m.fragment) : []);
  // Several new IDs that together take one away can't be told apart: the tray says so as a group, blaming no field.
  const jointly = refused && plan.lost.length > 0 && implicated.size > 1;
  const lostIds = plan.lost.map((id) => `#${id}`).join(', ');
  // Why Delete page cannot be pressed yet, said beside it, with a way straight to the choice that unblocks it.
  const need: { text: string; act?: string } | null = plan.operations
    ? null
    : asks && !target && !blank && !(unsettled && !linked && !isHome)
      ? {
          text: isHome
            ? 'The site needs a new home page.'
            : refs
              ? 'Its links need a page to go to.'
              : forward && old.length > 1
                ? 'Its old addresses need a page to go to.'
                : `Its ${forward ? 'old ' : ''}address needs a page to go to.`,
          act: 'Choose'
        }
      : target && open
        ? { text: `${open === 1 ? 'A section still needs' : `${open} sections still need`} a place on “${target.title}”.`, act: 'Choose' }
        : unsettled
          ? {
              text: old.length === 1 ? 'Choose what happens to its old address.' : 'Choose what happens to its old addresses.',
              act: 'Choose'
            }
          : plan.lost.length
            ? jointly
              ? { text: `${implicated.size} choices together would break other links.`, act: 'Change one' }
              : { text: 'One choice would break other links.', act: 'Change it' }
            : implicated.size > 1
              ? { text: 'Sections chosen can’t be used now.', act: 'Choose again' }
              : { text: 'A section chosen can’t be used now.', act: 'Choose again' };
  const blocked = need;
  // The first choice still open or refused: its field (label included) scrolled into view, then the select focused.
  const goToChoice = () => {
    const el = body.current?.querySelector<HTMLElement>(
      'select[data-unset], select[aria-invalid="true"], select[data-refused], input[data-unset]'
    );
    (el?.closest<HTMLElement>('.field, .page-dialog-old') ?? el)?.scrollIntoView({ block: 'nearest' });
    el?.focus({ preventScroll: true });
  };
  const details: Detail[] = [];
  // The address the new home page leaves stops working: said right under the choice that decides it, ahead of any
  // section choices.
  const homeRisk: Detail | null =
    isHome && target
      ? {
          kind: 'risk',
          icon: <TriangleAlert />,
          text: (
            <>
              Once your site is published again, <span className="page-dialog-address">{target.route}</span> stops working, so bookmarks and
              links from other sites to it will break.
            </>
          )
        }
      : null;
  if (refs)
    details.push({
      kind: 'change',
      icon: <CornerDownRight />,
      text: (
        <>
          <span>
            {linkWord(refs)} on your site{' '}
            {blank ? (
              <>will open the top of the new blank Home</>
            ) : target ? (
              <>
                will open <strong>“{target.title}”</strong>
              </>
            ) : (
              'will open the page you choose'
            )}
            . <span className="page-dialog-quiet">{refs === 1 ? 'Its' : 'Their'} words stay as they are.</span>
          </span>
          <ScrollList className="page-dialog-list" labelledBy="delete-page-links">
            {review.uses.map((u, i) => (
              <RemovedPageLink
                key={i}
                use={u}
                landing={
                  u.link.anchor
                    ? blank
                      ? { text: 'top of page' }
                      : target
                        ? (landings.get(u.link.anchor) ?? { text: 'same section' })
                        : undefined
                    : undefined
                }
              />
            ))}
          </ScrollList>
        </>
      )
    });
  if (review.cards.length)
    details.push({
      kind: 'lose',
      icon: <CircleMinus />,
      text: (
        <>
          <span id="delete-page-cards">
            {review.cards.length === 1
              ? 'Its card is removed from the page list it is in.'
              : `Its ${review.cards.length} cards are removed from the page lists they are in.`}
          </span>
          <ScrollList className="page-dialog-list" labelledBy="delete-page-cards">
            {review.cards.map((u, i) => (
              <RemovedPageLink key={i} use={u} />
            ))}
          </ScrollList>
        </>
      )
    });
  for (const part of ['header', 'footer'] as const) {
    const labels = part === 'header' ? review.menu : review.footer;
    if (!labels.length) continue;
    const why =
      part === 'header' && isHome ? (follows ? ', which follows the page order' : ', which already links to the new Home page') : '';
    const id = `delete-page-${part === 'header' ? 'menu' : 'footer'}`;
    details.push({
      kind: 'lose',
      icon: <CircleMinus />,
      text: (
        <>
          <span id={id}>
            {labels.length === 1
              ? `Its link is removed from the ${part} menu${why}.`
              : `Its ${labels.length} links are removed from the ${part} menu${why}.`}
          </span>
          <ScrollList className="page-dialog-list" labelledBy={id}>
            {labels.map((label, i) => (
              <li key={i}>
                {holderIcon({ kind: 'shell', id: part })}
                <span className="page-dialog-where">{part === 'header' ? 'Header' : 'Footer'}</span>
                <span className="page-dialog-label">“{label}”</span>
              </li>
            ))}
          </ScrollList>
        </>
      )
    });
  }
  if (under.length)
    details.push({
      kind: 'keep',
      icon: <ShieldCheck />,
      text:
        under.length === 1
          ? `“${under[0].title}” stays on your site at its own address.`
          : `${listAll(
              under
                .slice(0, 2)
                .map((p) => `“${p.title}”`)
                .concat(under.length > 2 ? [`${under.length - 2} more`] : [])
            )} stay on your site at their own addresses.`
    });
  details.push({ kind: 'note', icon: <Undo2 />, text: 'You can undo this.' });
  const replacementField = asks && !blank && (
    <Field label={isHome ? 'Page that becomes Home' : refs ? `Send its ${linkWord(refs)} to` : 'Send visitors to'} hint={outcome}>
      <select
        className="select"
        aria-required="true"
        data-unset={!pagePicked || undefined}
        value={pagePicked ?? NO_PAGE}
        disabled={busy}
        onChange={(e) => pick(e.target.value)}
      >
        {!pagePicked && (
          <option value={NO_PAGE} disabled>
            Choose a page…
          </option>
        )}
        {others.map((id) => {
          // Pages that share a title are told apart by their address.
          const p = st.pages[id];
          const shared = others.some((o) => o !== id && st.pages[o].title.trim().toLowerCase() === p.title.trim().toLowerCase());
          return (
            <option key={id} value={id}>
              {/* Links sent to a draft stop the website export until it is published: said first, so a cut-short title keeps it. */}
              {isDraftPage(st, p) ? 'Draft: ' : ''}
              {shared ? `${p.title} (${p.route})` : p.title}
            </option>
          );
        })}
      </select>
    </Field>
  );
  // Where the old addresses go when they follow: named once it is known.
  const destination = blank ? 'the new blank Home' : target ? `“${target.title}”` : 'another page';
  const them = old.length === 1 ? 'it' : 'them';
  return (
    <Modal
      title={`Delete “${page.title}”?`}
      describedBy={`delete-page-desc${hold ? ' delete-page-held' : ''}`}
      icon={<Badge icon={<Trash2 />} tone="caution" />}
      onClose={close}
      busy={busy}
      footer={
        <>
          {hold && <BlockedNote block={hold} id="delete-page-held" live={false} className="foot-blocked" />}
          <BlockedStatus block={hold} lifted={need ? need.text : 'You can delete this page now.'} />
          <span className="page-dialog-status" role="status">
            {blocked && (
              <>
                <Info />
                <span>
                  {blocked.text}
                  {blocked.act && (
                    <>
                      {' '}
                      <button type="button" className="page-dialog-status-action" onClick={goToChoice}>
                        {blocked.act}
                      </button>
                    </>
                  )}
                </span>
              </>
            )}
          </span>
          <SafeButton onClick={close} disabled={busy}>
            Cancel
          </SafeButton>
          <button
            className="btn btn-danger"
            disabled={!plan.operations || busy || !!hold}
            aria-describedby={hold ? 'delete-page-held' : undefined}
            onClick={() => void remove()}
          >
            Delete page
          </button>
        </>
      }
    >
      <div ref={body} className="confirm page-dialog">
        <p id="delete-page-desc" className="confirm-lead">
          The page and everything on it are removed from your site.
          {/* An address the website was published with has its own choice below; a draft was never published. */}
          {!isHome && !draft && !canKeep && ' Once you publish again, bookmarks and links from other sites to its address stop working.'}
        </p>
        <Subject
          icon={isHome ? <House /> : <FileText />}
          name={page.title}
          note={
            <Facts>
              <span className="page-dialog-address">{page.route}</span>
              {isHome ? <span className="badge">Home page</span> : draft ? <span className="badge">Draft</span> : ''}
            </Facts>
          }
        />
        {isHome && (
          <div className="page-dialog-home" role="radiogroup" aria-labelledby={`${homeChoice}-label`}>
            <div className="page-dialog-heading" id={`${homeChoice}-label`}>
              New home page
            </div>
            {others.length > 0 && (
              <label className="page-dialog-choice">
                <input type="radio" name={homeChoice} checked={!blank} disabled={busy} onChange={() => setBlankChosen(false)} /> Make
                another page Home
              </label>
            )}
            <label className="page-dialog-choice">
              <input
                type="radio"
                name={homeChoice}
                checked={blank}
                disabled={busy}
                aria-describedby={blankNote ? `${homeChoice}-note` : undefined}
                onChange={() => setBlankChosen(true)}
              />{' '}
              Leave a new blank Home
            </label>
            {blankNote && (
              <p className="page-dialog-block-note" id={`${homeChoice}-note`}>
                {blankNote}
              </p>
            )}
          </div>
        )}
        {(linked || isHome) && replacementField}
        {homeRisk && <Details items={[homeRisk]} />}
        {target && missing.length > 0 && (
          <div
            className="page-dialog-sections"
            role="group"
            aria-labelledby="delete-page-sections"
            aria-describedby="delete-page-sections-note"
          >
            <div>
              <div className="page-dialog-heading" id="delete-page-sections">
                Links to sections “{target.title}” doesn’t have
              </div>
              <p className="page-dialog-block-note" id="delete-page-sections-note">
                Choose where each lands on “{target.title}”. The list below shows where every link will go.
              </p>
            </div>
            {missing.map((m) => {
              const choice = choices.get(m.fragment);
              // A refused choice says why beside itself, and the footer's action brings the author here.
              const error =
                !implicated.has(m.fragment) || jointly
                  ? undefined
                  : plan.lost.length
                    ? `This would take ${lostIds} away from “${target.title}”, where other links still go. Choose Top of page or another section.`
                    : 'This section can’t take these links now. Choose again, or choose Top of page.';
              return (
                <Field
                  key={m.fragment}
                  label={
                    <>
                      {quoted(m.uses)} <span className="page-dialog-address">#{m.fragment}</span>
                    </>
                  }
                  error={error}
                >
                  <select
                    className="select"
                    aria-required="true"
                    data-unset={choice === undefined || undefined}
                    data-refused={(jointly && implicated.has(m.fragment)) || undefined}
                    value={choice ?? UNCHOSEN}
                    disabled={busy}
                    onChange={(e) => choose(m.fragment, e.target.value)}
                  >
                    <option value={UNCHOSEN} disabled>
                      Choose a section…
                    </option>
                    <option value="">Top of page</option>
                    {options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.text}
                      </option>
                    ))}
                  </select>
                </Field>
              );
            })}
            {jointly && (
              <div className="scope-note danger" role="alert">
                <CircleAlert />
                <span>
                  Together, the sections chosen would take <span className="page-dialog-address">{lostIds}</span> away from “{target.title}
                  ”, where other links still go. Choose Top of page for one of them.
                </span>
              </div>
            )}
          </div>
        )}
        {old.length > 0 && (
          <div className="page-dialog-home page-dialog-old" role="radiogroup" aria-labelledby={`${oldChoiceId}-label`} aria-required="true">
            <div className="page-dialog-heading" id={`${oldChoiceId}-label`}>
              {old.length === 1 ? 'An old address opens this page' : `${old.length} old addresses open this page`}
            </div>
            <ScrollList className="page-dialog-list" labelledBy={`${oldChoiceId}-label`}>
              {old.map((from) => (
                <li key={from}>
                  <CornerDownRight />
                  <span className="page-dialog-address">{from}</span>
                </li>
              ))}
            </ScrollList>
            {(['forward', 'retire'] as const).map((choice) => (
              <label className="page-dialog-choice" key={choice}>
                <input
                  type="radio"
                  name={oldChoiceId}
                  checked={oldChosen === choice}
                  data-unset={unsettled || undefined}
                  disabled={busy}
                  aria-describedby={choice === 'retire' && oldChosen === 'retire' ? `${oldChoiceId}-note` : undefined}
                  onChange={() => setOldChoice({ key: oldKey, choice })}
                />{' '}
                {choice === 'forward' ? `Send ${them} to ${destination}` : `Stop keeping ${them}`}
              </label>
            ))}
            {oldChosen === 'retire' && (
              <p className="page-dialog-block-note" id={`${oldChoiceId}-note`}>
                Once you publish again, bookmarks and links from other sites to {them} stop working.
              </p>
            )}
          </div>
        )}
        {canKeep && (
          <div className="page-dialog-option" data-off={!keep || undefined}>
            <label>
              <input
                type="checkbox"
                checked={keep}
                disabled={busy}
                aria-describedby={`${oldChoiceId}-keep`}
                onChange={(e) => setKeepRoute(e.target.checked ? page.route : undefined)}
              />
              <span>
                Keep <span className="page-dialog-address">{page.route}</span> working
              </span>
            </label>
            <p id={`${oldChoiceId}-keep`} className="page-dialog-option-note" aria-live="polite">
              {keep ? <ShieldCheck /> : <TriangleAlert />}
              <span>
                {keep
                  ? `Bookmarks and links from other sites to it are sent to ${target ? destination : 'the page you choose'}.`
                  : 'Once you publish again, bookmarks and links from other sites to it stop working.'}
              </span>
            </p>
          </div>
        )}
        {!linked && !isHome && replacementField}
        <span id="delete-page-links" hidden>
          {`Links that will open ${blank ? 'the new blank Home' : (target?.title ?? 'the page you choose')}`}
        </span>
        <Details items={details} />
      </div>
    </Modal>
  );
}

/** A link that would stop the website export, as Make draft lists it: where it is and what it says. */
function DraftLinkRow({ st, link: l }: { st: ProjectState; link: DraftLink }) {
  return (
    <li>
      {l.owner.kind === 'template' || l.owner.kind === 'archive' ? <LayoutTemplate /> : holderIcon(l.owner as LinkHolder)}
      <span className="page-dialog-where">{draftLinkPlace(st, l)}</span>
      <span className="page-dialog-label">{l.label ? `“${l.label}”` : l.inText ? 'A link in the text' : 'A link'}</span>
    </li>
  );
}

/**
 * Make draft for a page the website links to (#6500): the links that would stop the website export, before the choice.
 * The page can stay published, or become a draft with those links pointed at a published page (Home unless another is
 * chosen) and its menu items taken out, as one change (#6928), or with every link left as it is.
 */
export function DraftPageModal({ pageId, label, opening, back }: { pageId: string; label: string; opening: string; back?: 'samples' }) {
  const snap = useStore((s) => s.snapshot);
  const st = snap!.state;
  const page = st.pages[pageId];
  // Read again on Make draft: a scheduled post going live adds its links with no change to the project.
  const [read, setRead] = useState(0);
  const probe = useMemo(() => draftMenuProbe(st, pageId), [st, pageId, read]);
  const links = probe.blockers;
  const [busy, setBusy] = useState(false);
  const hold = useProjectBlock('make this page a draft');
  // Where the links go: a published page, Home unless another is chosen; or nowhere, when they are left as they are.
  const [leave, setLeave] = useState(false);
  const choices = bulkReplacementChoices(st, [pageId]);
  const [picked, setPicked] = useState<string>(st.site.homePageId);
  // A page chosen that has gone or become a draft since (an undo, the assistant) is never swapped for another without asking.
  const linksTo = choices.includes(picked) ? picked : undefined;
  const [dropMenu, setDropMenu] = useState(true);
  const pointing = !leave && links.length > 0;
  const plan = useMemo(
    () => (pointing && linksTo ? planDraftLinks(st, pageId, linksTo, dropMenu, probe) : null),
    [st, pageId, pointing, linksTo, dropMenu, probe]
  );
  const choiceId = useId();
  // Nothing left to ask once the page is gone, is a draft or is Home (an undo, the assistant).
  const settled = !page || isDraftPage(st, page) || st.site.homePageId === pageId || snap?.workspaceKey !== opening;
  // Asked from Project health's sample content (#6940), it goes back there, in the project it was asked in.
  const here = snap?.workspaceKey === opening;
  const goBack = () => void (back && here ? backToSamples() : setState({ modal: null }));
  useEffect(() => {
    const modal = getState().modal;
    if (settled && !busy && modal?.kind === 'draft-page' && modal.pageId === pageId) goBack();
  }, [settled, busy, pageId]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => !busy && goBack();
  if (settled) return null;
  const ready = !pointing || !!plan;
  const draft = async () => {
    if (busy || hold || !ready) return;
    // A list that has changed is shown before it is agreed to.
    if (!sameBlockers(draftBlockers(st, pageId), links)) return setRead(read + 1);
    const mine = () => {
      const now = getState();
      return now.snapshot?.workspaceKey === opening && now.modal?.kind === 'draft-page' && now.modal.pageId === pageId;
    };
    setBusy(true);
    let done: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      // Only the project whose links are listed: after another change the list is read again first.
      const op: EditOperation = plan ? plan.operation : { type: 'page.update', pageId, draft: true };
      done = await commitOps([op], label, undefined, snap?.revision);
      // Back to sample content once the page has left it, still busy here meanwhile, so the dialog goes back once.
      if (done && back && mine()) return void (await backToSamples({ text: draftedPageText(page.title), r: done }));
    } finally {
      setBusy(false);
    }
    if (done && mine()) setState({ modal: null });
  };
  const count = (n: number) => (n === 1 ? '1 link' : `${n} links`);
  const target = linksTo ? st.pages[linksTo] : undefined;
  const details: Detail[] = [];
  if (!links.length) details.push({ kind: 'keep', icon: <ShieldCheck />, text: 'No link the website shows goes to it now.' });
  else if (!pointing || !plan) {
    const one = links.length === 1;
    details.push({
      kind: 'risk',
      icon: <TriangleAlert />,
      text: (
        <>
          <span id="draft-page-links">
            {count(links.length)} to it will stop the website export until {one ? 'it is' : 'they are'} changed or the page is published
            again.{' '}
            {pointing
              ? target
                ? `${one ? 'It' : 'They'} can’t be pointed at “${target.title}”.`
                : `Choose the page ${one ? 'it opens' : 'they open'} instead.`
              : one
                ? 'The link stays as it is.'
                : 'The links stay as they are.'}
          </span>
          <ScrollList className="page-dialog-list" labelledBy="draft-page-links">
            {links.map((l, i) => (
              <DraftLinkRow key={i} st={st} link={l} />
            ))}
          </ScrollList>
        </>
      )
    });
  } else {
    if (plan.moved.length)
      details.push({
        kind: 'change',
        icon: <CornerDownRight />,
        text: (
          <>
            <span id="draft-page-moved">
              {count(plan.moved.length)} will open <strong>“{target!.title}”</strong> instead.{' '}
              <span className="page-dialog-quiet">
                {plan.moved.length === 1 ? 'Its' : 'Their'} words stay as they are.
                {plan.moved.some((l) => l.anchor) && ` A section “${target!.title}” doesn’t have opens the top of the page.`}
              </span>
            </span>
            <ScrollList className="page-dialog-list" labelledBy="draft-page-moved">
              {plan.moved.map((l, i) => (
                <DraftLinkRow key={i} st={st} link={l} />
              ))}
            </ScrollList>
          </>
        )
      });
    if (plan.removed.length)
      details.push({
        kind: 'lose',
        icon: <CircleMinus />,
        text: (
          <>
            <span id="draft-page-menu">
              {plan.removed.length === 1 ? 'Its menu item is taken out.' : `Its ${plan.removed.length} menu items are taken out.`}
            </span>
            <ScrollList className="page-dialog-list" labelledBy="draft-page-menu">
              {plan.removed.map((l, i) => (
                <DraftLinkRow key={i} st={st} link={l} />
              ))}
            </ScrollList>
          </>
        )
      });
    if (plan.exposed.length) {
      const one = plan.exposed.length === 1;
      details.push({
        kind: 'risk',
        icon: <TriangleAlert />,
        text: (
          <>
            <span id="draft-page-exposed">
              {one ? '1 link' : `${plan.exposed.length} links`} to other drafts will show once its links open “{target!.title}”, so{' '}
              {one ? 'it stops' : 'they stop'} the website export until {one ? 'it is' : 'they are'} changed or{' '}
              {one ? 'its draft is' : 'their drafts are'} published.
            </span>
            <ScrollList className="page-dialog-list" labelledBy="draft-page-exposed">
              {plan.exposed.map((l, i) => (
                <DraftLinkRow key={i} st={st} link={l} />
              ))}
            </ScrollList>
          </>
        )
      });
    }
    if (plan.remaining.length) {
      const one = plan.remaining.length === 1;
      details.push({
        kind: 'risk',
        icon: <TriangleAlert />,
        text: (
          <>
            <span id="draft-page-links">
              {count(plan.remaining.length)} can’t be changed here, so {one ? 'it stops' : 'they stop'} the website export until{' '}
              {one ? 'it is' : 'they are'} changed or the page is published again.
            </span>
            <ScrollList className="page-dialog-list" labelledBy="draft-page-links">
              {plan.remaining.map((l, i) => (
                <DraftLinkRow key={i} st={st} link={l} />
              ))}
            </ScrollList>
          </>
        )
      });
    }
  }
  details.push({ kind: 'note', icon: <Undo2 />, text: 'You can undo this.' });
  return (
    <Modal
      title={`Make “${page.title}” a draft?`}
      describedBy={`draft-page-desc${hold ? ' draft-page-held' : ''}`}
      icon={<Badge icon={<FilePen />} tone="caution" />}
      onClose={close}
      busy={busy}
      footer={
        <>
          {hold && <BlockedNote block={hold} id="draft-page-held" live={false} className="foot-blocked" />}
          <BlockedStatus block={hold} lifted="You can make this page a draft now." />
          <SafeButton onClick={close} disabled={busy}>
            Keep published
          </SafeButton>
          <button
            className="btn btn-primary"
            disabled={busy || !!hold || !ready}
            aria-describedby={hold ? 'draft-page-held' : undefined}
            onClick={() => void draft()}
          >
            Make draft
          </button>
        </>
      }
    >
      <div className="confirm page-dialog">
        <p id="draft-page-desc" className="confirm-lead">
          The page is left out of your website until you publish it.
        </p>
        <Subject icon={<FileText />} name={page.title} note={<span className="page-dialog-address">{page.route}</span>} />
        {links.length > 0 && (
          <div className="page-dialog-home" role="radiogroup" aria-labelledby={`${choiceId}-label`}>
            <div className="page-dialog-heading" id={`${choiceId}-label`}>
              Links to it
            </div>
            <label className="page-dialog-choice">
              <input type="radio" name={choiceId} checked={!leave} disabled={busy} onChange={() => setLeave(false)} /> Open another page
              instead
            </label>
            <label className="page-dialog-choice">
              <input
                type="radio"
                name={choiceId}
                checked={leave}
                disabled={busy}
                aria-describedby={`${choiceId}-leave`}
                onChange={() => setLeave(true)}
              />{' '}
              Leave them as they are
            </label>
            <p className="page-dialog-block-note" id={`${choiceId}-leave`}>
              For a page you’ll publish again soon. Until then your site can’t be exported.
            </p>
          </div>
        )}
        {pointing && (
          <Field label={`Send its ${count(links.length)} to`}>
            <select
              className="select"
              aria-required="true"
              data-unset={!linksTo || undefined}
              value={linksTo ?? NO_PAGE}
              disabled={busy}
              onChange={(e) => setPicked(e.target.value)}
            >
              {!linksTo && (
                <option value={NO_PAGE} disabled>
                  Choose a page…
                </option>
              )}
              {choices.map((id) => {
                // Pages that share a title are told apart by their address.
                const p = st.pages[id];
                const shared = choices.some((o) => o !== id && st.pages[o].title.trim().toLowerCase() === p.title.trim().toLowerCase());
                return (
                  <option key={id} value={id}>
                    {shared ? `${p.title} (${p.route})` : p.title}
                  </option>
                );
              })}
            </select>
          </Field>
        )}
        {pointing && plan?.hasMenuItems && (
          <label className="page-dialog-choice">
            <input type="checkbox" checked={dropMenu} disabled={busy} onChange={(e) => setDropMenu(e.target.checked)} /> Take its header and
            footer menu items out
          </label>
        )}
        <Details items={details} />
      </div>
    </Modal>
  );
}

/** How many affected links the Delete pages dialog lists before it says how many more there are. */
const BULK_LINKS_SHOWN = 8;

/**
 * Delete several pages chosen in Pages' Select mode (#4654): what goes, the links from the rest of the site that open
 * another page instead (the first few, then how many more), and one batch, tried on a copy first, sent as one Undo step.
 */
export function DeletePagesModal({ pageIds, opening }: { pageIds: string[]; opening: string }) {
  const snap = useStore((s) => s.snapshot);
  const st = snap!.state;
  // The pages still to delete: one that goes some other way meanwhile (the assistant, a collaborator) is let go for
  // good, so an Undo of that never puts it back among them without the author choosing it again.
  const [left, setLeft] = useState(pageIds);
  const present = left.filter((id) => Object.hasOwn(st.pages, id));
  useEffect(() => {
    if (present.length !== left.length) setLeft(present);
  });
  const [picked, setPicked] = useState<string>(() => bulkReplacementChoices(st, pageIds)[0] ?? NO_PAGE);
  const [busy, setBusy] = useState(false);
  const choices = bulkReplacementChoices(st, present);
  // A replacement that has gone, gone draft, or joined the pages going since it was picked is chosen again.
  const replacement = choices.includes(picked) ? picked : undefined;
  // Reviewed again only as the project or the choice changes: each review tries the whole batch on a copy.
  const presentKey = present.join(' ');
  const plan = useMemo(() => planBulkPageRemoval(st, present, replacement), [st, presentKey, replacement]);
  const hold = useProjectBlock('delete these pages');
  const guest = useStore(isRemoteShell);
  const count = plan.pageIds.length;
  // A collaborator's change goes to the host as one request, which takes so many edits at most.
  const blocked =
    plan.blocked ??
    (guest && (plan.operations?.length ?? 0) > LIVE_BATCH_MAX_OPERATIONS
      ? `As a collaborator, you can delete up to ${LIVE_BATCH_MAX_OPERATIONS} pages at once.`
      : null);
  const operations = blocked ? null : plan.operations;
  // Every page deleted some other way (the assistant, an undo elsewhere), or another project opened: nothing is left
  // for this dialog to ask about.
  const stale = !busy && (snap?.workspaceKey !== opening || count === 0);
  useEffect(() => {
    if (stale && getState().modal?.kind === 'delete-pages') setState({ modal: null });
  }, [stale]);
  const close = () => !busy && setState({ modal: null });
  if (stale) return null;
  const target = replacement ? st.pages[replacement] : undefined;
  const remove = async () => {
    if (!operations || busy || hold) return;
    const workspaceKey = snap?.workspaceKey;
    // Read before the change lands: the project's update can move the canvas off a deleted page before applyOps answers.
    const wasOpen = plan.pageIds.includes(getState().pageId ?? '');
    setBusy(true);
    let done: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      done = await applyOps(operations, `Delete ${count} page${count === 1 ? '' : 's'}`, undefined, snap?.revision);
    } finally {
      setBusy(false);
    }
    const now = getState();
    if (!done || now.snapshot?.workspaceKey !== workspaceKey) return;
    if (now.modal?.kind === 'delete-pages') setState({ modal: null });
    window.dispatchEvent(new CustomEvent(PAGES_DELETED_EVENT, { detail: { opening: workspaceKey } }));
    // The page open was one of them: the canvas goes to the page their links now open.
    const after = getState().snapshot?.state;
    if (wasOpen && after) selectPage(replacement && Object.hasOwn(after.pages, replacement) ? replacement : after.site.homePageId);
  };
  const links = plan.uses;
  const shown = links.slice(0, BULK_LINKS_SHOWN);
  const more = links.length - shown.length;
  const details: Detail[] = [];
  if (links.length)
    details.push({
      kind: 'change',
      icon: <CornerDownRight />,
      text: (
        <>
          <span id="delete-pages-links">
            {plural(links.length, 'link')} on the rest of your site would break, so {links.length === 1 ? 'it opens' : 'they open'}{' '}
            {target ? <strong>“{target.title}”</strong> : 'the page you choose'} instead.{' '}
            <span className="page-dialog-quiet">{links.length === 1 ? 'Its' : 'Their'} words stay as they are.</span>
          </span>
          <ScrollList className="page-dialog-list" labelledBy="delete-pages-links">
            {shown.map((u, i) => (
              <RemovedPageLink key={i} use={u} landing={u.link.anchor ? { text: 'top of page' } : undefined} />
            ))}
            {more > 0 && <li className="page-dialog-more">+{more} more</li>}
          </ScrollList>
        </>
      )
    });
  if (plan.addresses.length)
    details.push({
      kind: 'change',
      icon: <CornerDownRight />,
      text: (
        <>
          <span id="delete-pages-addresses">
            {plan.addresses.length === 1 ? 'An old address' : `${plan.addresses.length} old addresses`} kept for{' '}
            {count === 1 ? 'it' : 'them'} {plan.addresses.length === 1 ? 'forwards' : 'forward'} to{' '}
            {target ? <strong>“{target.title}”</strong> : 'the page you choose'} instead.
          </span>
          <ScrollList className="page-dialog-list" labelledBy="delete-pages-addresses">
            {plan.addresses.map((from) => (
              <li key={from}>
                <CornerDownRight />
                <span className="page-dialog-address">{from}</span>
              </li>
            ))}
          </ScrollList>
        </>
      )
    });
  if (plan.cards.length)
    details.push({
      kind: 'lose',
      icon: <CircleMinus />,
      text: `${plural(plan.cards.length, 'card')} for ${count === 1 ? 'it' : 'them'} ${plan.cards.length === 1 ? 'is' : 'are'} removed from the page lists ${plan.cards.length === 1 ? 'it is' : 'they are'} in.`
    });
  if (plan.menu.length)
    details.push({
      kind: 'lose',
      icon: <CircleMinus />,
      text: `${plural(plan.menu.length, 'link')} to ${count === 1 ? 'it' : 'them'} ${plan.menu.length === 1 ? 'is' : 'are'} removed from the header and footer menus.`
    });
  if (plan.kept.length)
    details.push({
      kind: 'keep',
      icon: <ShieldCheck />,
      text:
        plan.kept.length === 1
          ? `“${st.pages[plan.kept[0]].title}” stays on your site at its own address.`
          : `${listAll(
              plan.kept
                .slice(0, 2)
                .map((id) => `“${st.pages[id].title}”`)
                .concat(plan.kept.length > 2 ? [`${plan.kept.length - 2} more`] : [])
            )} stay on your site at their own addresses.`
    });
  if (plan.approximate)
    details.push({
      kind: 'note',
      icon: <Info />,
      text: 'Deleted one at a time, these pages would clash on the way, so the lists above may differ a little from what changes. The deletion is checked as a whole.'
    });
  // Undo is the host's in a live session: a collaborator's deletion is taken back there.
  details.push({ kind: 'note', icon: <Undo2 />, text: guest ? 'The host can undo this in one step.' : 'You can undo this in one step.' });
  const titles = plan.pageIds.map((id) => st.pages[id]);
  const what = plural(count, 'page');
  const published = titles.filter((p) => !isDraftPage(st, p)).length;
  return (
    <Modal
      title={count === 1 ? `Delete “${titles[0].title}”?` : `Delete ${count} pages?`}
      describedBy={`delete-pages-desc${hold ? ' delete-pages-held' : ''}`}
      icon={<Badge icon={<Trash2 />} tone="caution" />}
      onClose={close}
      busy={busy}
      footer={
        <>
          {hold && <BlockedNote block={hold} id="delete-pages-held" live={false} className="foot-blocked" />}
          <BlockedStatus block={hold} lifted={blocked ?? `You can delete ${count === 1 ? 'this page' : 'these pages'} now.`} />
          <span className="page-dialog-status" role="status">
            {blocked && (
              <>
                <Info />
                <span>{blocked}</span>
              </>
            )}
          </span>
          <SafeButton onClick={close} disabled={busy}>
            Cancel
          </SafeButton>
          <button
            className="btn btn-danger"
            disabled={!operations || busy || !!hold}
            aria-describedby={hold ? 'delete-pages-held' : undefined}
            onClick={() => void remove()}
          >
            {count === 1 ? 'Delete page' : `Delete ${count} pages`}
          </button>
        </>
      }
    >
      <div className="confirm page-dialog">
        <p id="delete-pages-desc" className="confirm-lead">
          {count === 1 ? 'The page and everything on it are removed' : `${what} and everything on them are removed`} from your site
          {plan.subpages
            ? `, ${plan.subpages === 1 ? 'one of them a subpage' : `${plan.subpages} of them subpages`} of another page going too`
            : ''}
          .{/* A draft was never published, so only the published pages' addresses had visitors to lose. */}
          {published > 0 &&
            ` Once you publish again, bookmarks and links from other sites to ${published === count ? (count === 1 ? 'its address' : 'their addresses') : published === 1 ? 'the published one’s address' : 'the published ones’ addresses'} stop working.`}
        </p>
        <ScrollList className="page-dialog-list delete-pages-list" label={`Pages to delete, ${what}`}>
          {titles.map((p) => (
            <li key={p.id}>
              {isDraftPage(st, p) ? <FilePen aria-hidden="true" /> : <FileText aria-hidden="true" />}
              <span className="page-dialog-label">{p.title}</span>
              <span className="page-dialog-address">{p.route}</span>
            </li>
          ))}
        </ScrollList>
        {/* Always shown: links between the pages going are sent here on the way, and the canvas goes here too. */}
        <Field
          label={`Send ${links.length ? `their ${plural(links.length, 'link')}` : plan.addresses.length ? 'their old addresses' : 'any links to them'} to`}
        >
          <select
            className="select"
            aria-required="true"
            data-unset={!replacement || undefined}
            value={replacement ?? NO_PAGE}
            disabled={busy}
            onChange={(e) => setPicked(e.target.value)}
          >
            {!replacement && (
              <option value={NO_PAGE} disabled>
                Choose a page…
              </option>
            )}
            {choices.map((id) => {
              const p = st.pages[id];
              const shared = choices.some((o) => o !== id && st.pages[o].title.trim().toLowerCase() === p.title.trim().toLowerCase());
              return (
                <option key={id} value={id}>
                  {shared ? `${p.title} (${p.route})` : p.title}
                </option>
              );
            })}
          </select>
        </Field>
        <Details items={details} />
      </div>
    </Modal>
  );
}

/** Select the header or footer element a link is in, with its content open, so its words can be checked. */
function reviewShellLink(link: ShellPageLink) {
  // The link may have gone since (an undo, an edit): leave the selection as it is.
  if (!getState().snapshot?.state.site.shell[link.part].nodes[link.nodeId])
    return toast('That link is no longer in the header or footer.', 'info');
  if (!goToShellPart(link.part, link.nodeId))
    return toast(`No page shows the shared ${link.part}, so the link is not on any page.`, 'info');
  setState({
    selection: { owner: { kind: 'shell', id: link.part }, instancePath: [], nodeId: link.nodeId },
    rightTab: 'inspect',
    dockOpen: true,
    definitionMode: null
  });
  setTimeout(() => openSection('content'), 50);
}

/**
 * Making another page Home moves two pages: it says where each goes before anything changes, offers to keep the
 * page's old address working for links and bookmarks from elsewhere, and lists the header and footer links whose
 * destination changes while their words stay the same.
 */
export function SetHomeModal({ pageId }: { pageId: string }) {
  const snap = useStore((s) => s.snapshot);
  const runStatus = useStore((s) => s.runStatus);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const close = () => setState({ modal: null });
  const st = snap?.state;
  const page = st?.pages[pageId];
  const gone = !!st && (!page || st.site.homePageId === pageId || isDraftPage(st, page));
  // The page was removed, made Home or kept as a draft elsewhere (an undo, the AI): this question no longer applies.
  useEffect(() => {
    if (gone) setState({ modal: null });
  }, [gone]);
  // Planned on the snapshot shown, and applied against its revision: a change made meanwhile asks again.
  const review = useMemo(() => {
    if (!st || !page || gone) return null;
    const moves = planHomeChange(st, pageId, keep).moved.filter((m) => st.pages[m.pageId]);
    const links = shellPageLinks(
      st,
      moves.map((m) => m.pageId)
    );
    // Header and footer elements are told apart by name when one part holds links in more than one of them.
    const owners = new Map<string, Set<string>>();
    for (const l of links) owners.set(l.part, (owners.get(l.part) ?? new Set<string>()).add(l.nodeId));
    // The same link repeated (once per item of a long list) is one row, with a count.
    const rows = new Map<string, { link: ShellPageLink; where: string; count: number }>();
    for (const l of links) {
      const key = [l.part, l.nodeId, l.label, l.pageId, l.anchor ?? ''].join('\u0000');
      const row = rows.get(key);
      if (row) {
        row.count++;
        continue;
      }
      const part = l.part === 'header' ? 'Header' : 'Footer';
      const n = st.site.shell[l.part].nodes[l.nodeId];
      rows.set(key, { link: l, where: owners.get(l.part)!.size > 1 && n ? `${displayName(st, n)} in the ${l.part}` : part, count: 1 });
    }
    return { moves, to: new Map(moves.map((m) => [m.pageId, m.to])), first: links[0], rows: [...rows.values()], total: links.length };
  }, [st, page, gone, pageId, keep]);
  if (!snap || !st || !page || !review) return null;
  // Read-only or the AI at work holds the change: said on its own row above the buttons.
  const hold = projectBlock(snap, 'change the home page', runStatus);
  const { moves, to, first, rows, total } = review;
  const vacated = page.route;
  // Only an address the website was exported with can be in anyone's bookmarks: one never exported is not kept.
  const published = wasPublishedFor(st, vacated, pageId);
  const taker = keep ? undefined : moves.find((m) => m.to === vacated);
  const confirm = async () => {
    if (hold) return;
    setBusy(true);
    let r: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      r = await applyOps([{ type: 'page.setHome', pageId, keepOldAddress: keep }], 'Change home page', undefined, snap.revision);
    } catch {
      toast('The home page could not be changed. Try again.', 'error');
    } finally {
      setBusy(false);
    }
    if (!r) return;
    close();
    toast(`${page.title} is now the home page.`, 'info', first ? { label: 'Review links', run: () => reviewShellLink(first) } : undefined);
  };
  const former = moves.find((m) => m.pageId !== pageId);
  // Which shared parts hold the links, so the heading names only those.
  const parts = [rows.some((r) => r.link.part === 'header') && 'header', rows.some((r) => r.link.part === 'footer') && 'footer']
    .filter(Boolean)
    .join(' and ');
  return (
    <Modal
      title={`Make “${page.title}” the home page?`}
      describedBy={`set-home-desc${hold ? ' set-home-held' : ''}`}
      icon={<Badge icon={<House />} />}
      onClose={close}
      busy={busy}
      footer={
        <>
          {hold && <BlockedNote block={hold} id="set-home-held" live={false} className="foot-blocked" />}
          <BlockedStatus block={hold} lifted="You can change the home page now." />
          <span className="grow" />
          <SafeButton onClick={close} disabled={busy}>
            Cancel
          </SafeButton>
          <button
            className="btn btn-primary"
            onClick={() => void confirm()}
            disabled={busy || !!hold}
            aria-describedby={hold ? 'set-home-held' : undefined}
          >
            Make home page
          </button>
        </>
      }
    >
      <div className="confirm page-dialog">
        <p id="set-home-desc" className="confirm-lead">
          Visitors who open your site’s address will land on “{page.title}”.
          {former ? ` “${st.pages[former.pageId].title}” moves to an address of its own.` : ''} Links inside your site follow both pages.
        </p>
        <ul className="page-dialog-moves" aria-label="Address changes">
          {moves.map((m) => (
            <li key={m.pageId} data-home={m.pageId === pageId || undefined}>
              {m.pageId === pageId ? <House /> : <FileText />}
              <span className="page-dialog-move-title">{st.pages[m.pageId].title}</span>
              <span className="page-dialog-move-path">
                <span className="page-dialog-address" data-old="">
                  {m.from}
                </span>
                <span className="page-dialog-arrow" aria-hidden="true">
                  →
                </span>
                <span className="sr-only">moves to</span>
                <span className="page-dialog-address">{m.to}</span>
              </span>
            </li>
          ))}
        </ul>
        {published ? (
          <div className="page-dialog-option" data-off={!keep || undefined}>
            <label>
              <input
                type="checkbox"
                checked={keep}
                disabled={busy}
                aria-describedby="set-home-keep-note"
                onChange={(e) => setKeep(e.target.checked)}
              />
              <span>
                Keep <span className="page-dialog-address">{vacated}</span> working
              </span>
            </label>
            <p id="set-home-keep-note" className="page-dialog-option-note" aria-live="polite">
              {keep ? <ShieldCheck /> : <TriangleAlert />}
              <span>
                {keep ? (
                  <>
                    Bookmarks and links from other sites to <span className="page-dialog-address">{vacated}</span> are sent to “{page.title}
                    ” at <span className="page-dialog-address">/</span> instead of breaking.
                  </>
                ) : taker ? (
                  <>
                    Once your site is published again, <span className="page-dialog-address">{vacated}</span> shows “
                    {st.pages[taker.pageId].title}”, so bookmarks and links from other sites to it reach the wrong page.
                  </>
                ) : (
                  <>
                    Once your site is published again, <span className="page-dialog-address">{vacated}</span> stops working, so bookmarks
                    and links from other sites to it will break.
                  </>
                )}
              </span>
            </p>
          </div>
        ) : (
          <p className="page-dialog-option-note">
            <span>
              The website hasn’t been exported with “{page.title}” at <span className="page-dialog-address">{vacated}</span>, so no old
              address is kept for it there.
            </span>
          </p>
        )}
        {rows.length > 0 && (
          <div className="page-dialog-block">
            <div className="page-dialog-heading" id="set-home-links">
              {total === 1 ? `A ${parts} link will use a new address` : `${total} ${parts} links will use new addresses`}
            </div>
            <p className="page-dialog-block-note">
              {total === 1
                ? 'Its words stay as they are, so check it still reads right.'
                : 'Their words stay as they are, so check they still read right.'}
            </p>
            <ScrollList className="page-dialog-list page-dialog-links" label="Header and footer links to review">
              {rows.map(({ link: l, where, count }, i) => (
                <li key={`${l.part}:${l.nodeId}:${i}`}>
                  {l.part === 'header' ? <PanelTop data-shared="" /> : <PanelBottom data-shared="" />}
                  <span className="page-dialog-where">{where}</span>
                  <span className="page-dialog-label">
                    {l.label ? `“${l.label}”` : 'A link without text'}
                    {count > 1 ? ` (${count} links)` : ''}
                  </span>
                  <span className="page-dialog-dest">
                    <span className="page-dialog-arrow" aria-hidden="true">
                      →
                    </span>
                    <span className="sr-only">will go to</span>
                    <span className="page-dialog-address">
                      {to.get(l.pageId)}
                      {l.anchor ? `#${l.anchor}` : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ScrollList>
          </div>
        )}
        <Details items={[{ kind: 'note', icon: <Undo2 />, text: 'You can undo this.' }]} />
      </div>
    </Modal>
  );
}

export function EditDefinitionModal({ target }: { target: ElementRef }) {
  const snap = useStore((s) => s.snapshot);
  const st = snap!.state;
  const r = resolveRef(st, target);
  const node = r.node?.kind === 'instance' ? r.node : null;
  // The component this dialog was opened for: if the placement comes to show another, the dialog never moves to it.
  const [openedId] = useState(() => node?.definitionId);
  const [openedName] = useState(() => (node ? st.components[node.definitionId]?.name : undefined));
  const [busy, setBusy] = useState(false);
  const def = node && openedId && (node.definitionId === openedId || busy) ? st.components[openedId] : undefined;
  const close = () => setState({ modal: null });
  // Opening a design writes nothing, so only the theme copy waits on read-only or the AI.
  const copyHold = useProjectBlock('make a copy');
  const dev = useStore((s) => !!s.settings?.developerMode);
  const [own] = useState(() => getState().modal);
  if (!def || !node)
    return (
      <Modal
        title="Edit component"
        icon={<Badge icon={<Component />} tone="caution" />}
        onClose={close}
        describedBy={GONE_ID}
        footer={<GoneClose onClose={close} />}
      >
        <GoneNotice>
          {node ? (
            'This placement now shows a different component. Select it again to edit its design.'
          ) : openedName ? (
            <>
              This placement of <strong>{openedName}</strong> was removed, so there is nothing to edit.
            </>
          ) : (
            'This placement was removed, so there is nothing to edit.'
          )}
        </GoneNotice>
      </Modal>
    );
  const isTheme = def.owner === 'theme';
  // A code component has no design to open on a page: its copy's Svelte source opens in the code workspace (#3463).
  const code = def.kind === 'code';
  const needs = isTheme ? copyNeedsDeveloperMode(def, dev) : null;
  const hold = isTheme ? copyHold : null;
  // Uses inside a theme's own components stay on the original when it is copied, so they are not counted as changing.
  const { places, count, staying, reach, wide } = editReach(st, def);
  const pageTitles = places.filter((p) => p.owner.kind === 'page').map((p) => p.label);
  // Pages that share a title are told apart by their address.
  const placeName = (p: (typeof places)[number]) => {
    if (p.owner.kind === 'shell') return `Shared ${p.label.toLowerCase()}`;
    if (p.owner.kind === 'component') return `Inside ${p.label}`;
    return pageTitles.indexOf(p.label) !== pageTitles.lastIndexOf(p.label) ? `${p.label} (${st.pages[p.owner.id]?.route ?? ''})` : p.label;
  };
  const placeIcon = (p: (typeof places)[number]) =>
    p.owner.kind === 'shell' ? (
      p.owner.id === 'footer' ? (
        <PanelBottom />
      ) : (
        <PanelTop />
      )
    ) : p.owner.kind === 'component' ? (
      <Component />
    ) : (
      <FileText />
    );
  /** The pages a shared or nested placement actually reaches, so the list never leaves them to be inferred. */
  const reachOfPlace = (p: (typeof places)[number]) => {
    if (p.owner.kind === 'shell') {
      const s = shellTitles(st, p.owner.id);
      return s.everyPage ? 'shows on every page' : s.titles.length ? `shows on ${listAll(s.titles)}` : 'not on a page yet';
    }
    if (p.owner.kind !== 'component') return '';
    const nested = reachOf(st, placesOf(st, p.owner.id));
    const times = p.nodeIds.length * Math.max(nested.appears, 1);
    return nested.everyPage
      ? 'shows on every page'
      : nested.pages
        ? `shows on ${listAll(nested.titles)}${times > 1 ? `, ${times} times` : ''}`
        : 'not on a page yet';
  };
  const go = async () => {
    if (busy || hold || needs) return;
    let defId = def.id;
    if (isTheme) {
      setBusy(true);
      let res: Awaited<ReturnType<typeof commitOps>> = null;
      try {
        // Checked against the project shown, so the copy is made of what this dialog described.
        res = await commitOps(
          [{ type: 'component.fork', definitionId: def.id }],
          `Make ${def.name} a project component`,
          undefined,
          snap?.revision
        );
      } finally {
        if (!res) setBusy(false);
      }
      if (!res) return;
      defId = res.results?.[0]?.definitionId as string;
      // A code copy opens in the code workspace once the editor shows it, while this dialog is still the one open in
      // that project; otherwise the dialog just closes.
      if (code) {
        if (!(await openCodeCopy(defId, res, { modal: own, workspaceKey: snap?.workspaceKey })) && getState().modal === own) close();
        return;
      }
    } else if (code) {
      if (getState().modal === own) setState({ modal: { kind: 'source', definitionId: defId } });
      return;
    }
    setState({
      modal: null,
      definitionMode: { definitionId: defId, returnPageId: getState().pageId!, returnSelection: { ...target } },
      selection: { owner: target.owner, instancePath: [node.id], nodeId: def.tree!.rootIds[0] },
      rightTab: 'inspect'
    });
  };
  const title = isTheme
    ? code && count > 1
      ? `Switch ${staying ? `these ${count} placements` : everyPlacement(count)} to a copy of ${def.name}?`
      : wide
        ? `Edit a copy of ${def.name} everywhere?`
        : `Edit a copy of ${def.name}?`
    : wide
      ? `Edit ${def.name} everywhere?`
      : `Edit the ${def.name} design?`;
  // Says what the button does (opens the design for editing) and where those edits land.
  const lead =
    isTheme && code
      ? count > 1
        ? `You edit a copy of its Svelte source, added to Your components. ${staying ? `These ${count} placements` : everyPlacement(count, true)} switch to it.`
        : wide
          ? 'You edit a copy of its Svelte source, added to Your components. This placement switches to it, so the copy shows everywhere it shows, below.'
          : 'You edit a copy of its Svelte source, added to Your components. This placement switches to it.'
      : isTheme
        ? count > 1
          ? `You edit a copy, added to Your components. ${staying ? `These ${count} placements` : everyPlacement(count, true)} switch to it and follow its layout, styles and starting content.`
          : wide
            ? 'You edit a copy, added to Your components. This placement switches to it, so its layout, styles and starting content apply everywhere it shows, below.'
            : 'You edit a copy, added to Your components. This placement switches to it and follows its layout, styles and starting content.'
        : count > 1
          ? 'Changes you make to its layout, styles and starting content apply to every placement below.'
          : wide
            ? 'Changes you make to its layout, styles and starting content apply everywhere it shows, below.'
            : 'Changes you make to its layout, styles and starting content apply here, and anywhere you place it later.';
  const once = places[0];
  const note =
    count === 1 && !wide
      ? once?.owner.kind === 'component'
        ? `Used once, inside ${once.label}`
        : `Used once, on ${once ? placeName(once) : 'this page'}`
      : reach.text.replace(/^./, (c) => c.toUpperCase());
  // Only a component with properties lets a placement fill in text or images of its own; without any, every placement
  // shows the design's own text, and only changes made separately on a page stay that placement's.
  const fills = Object.keys(def.properties).length > 0;
  const details: Detail[] = [
    {
      kind: 'keep',
      icon: <ShieldCheck />,
      text: fills
        ? count > 1
          ? 'Each placement keeps what is filled in on it, and changes made separately on the page.'
          : 'This placement keeps what is filled in on it, and changes made separately on the page.'
        : count > 1
          ? `${everyPlacement(count, true)} use this design and its text. Changes made separately on the page are kept.`
          : 'Changes made separately on the page are kept.'
    }
  ];
  if (isTheme)
    details.push({
      kind: 'keep',
      icon: <Package />,
      text: `The original ${def.name} stays in Insert, as it came with the Foundation theme.`
    });
  if (isTheme && staying > 0)
    details.push({
      kind: 'note',
      icon: <Info />,
      text: `${staying === 1 ? 'One use' : `${staying} uses`} inside other theme components stay${staying === 1 ? 's' : ''} on the original.`
    });
  return (
    <Modal
      title={title}
      icon={<Badge icon={<Component />} tone="definition" />}
      onClose={close}
      busy={busy}
      describedBy={`edit-definition-desc edit-definition-subject edit-definition-details${hold ? ' edit-definition-held' : ''}${needs ? ' edit-definition-needs' : ''}`}
      footer={
        needs ? (
          <NeedsDeveloperModeFooter onClose={close} />
        ) : (
          <>
            <SafeButton onClick={close} disabled={busy}>
              Cancel
            </SafeButton>
            <button
              className="btn btn-primary"
              disabled={busy || !!hold}
              aria-describedby={hold ? 'edit-definition-held' : undefined}
              onClick={() => void go()}
            >
              {busy
                ? 'Making a copy…'
                : isTheme
                  ? code && count > 1
                    ? `Switch ${staying ? `these ${count}` : everyCount(count)} and edit`
                    : 'Make a copy and edit'
                  : wide
                    ? 'Edit everywhere'
                    : 'Edit design'}
            </button>
          </>
        )
      }
    >
      <div className="authoring-form">
        <FormStatus text={busy ? 'Making a copy' : undefined} />
        <p id="edit-definition-desc" className="confirm-lead">
          {lead}
        </p>
        <Subject
          id="edit-definition-subject"
          icon={<Component />}
          tone="definition"
          name={def.name}
          note={isTheme ? `From the Foundation theme, ${note.charAt(0).toLowerCase()}${note.slice(1)}` : note}
        />
        {(count > 1 || wide) && (
          <div className="placement-block">
            <div className="field-label" id="edit-definition-places">
              Used on
            </div>
            <ScrollList className="placement-list" labelledBy="edit-definition-places">
              {places.map((p) => (
                <li key={`${p.owner.kind}:${p.owner.id}`}>
                  <span className="placement-icon" aria-hidden="true">
                    {placeIcon(p)}
                  </span>
                  <span className="grow">
                    {placeName(p)}
                    {reachOfPlace(p) && <span className="placement-reach">, {reachOfPlace(p)}</span>}
                  </span>
                  <span className="placement-count">{plural(p.nodeIds.length, 'placement')}</span>
                </li>
              ))}
            </ScrollList>
          </div>
        )}
        <Details id="edit-definition-details" items={details} />
        {needs && <DeveloperModeNote id="edit-definition-needs" text={needs} />}
        {hold && <BlockedNote block={hold} id="edit-definition-held" live={false} />}
        <BlockedStatus block={hold} lifted="You can make a copy now." />
      </div>
    </Modal>
  );
}

/**
 * An AI turn reviewed in History (issue 164): what its step changed, with the values it had and was given; every
 * change made after it, and whether it depends on the turn; and the two ways back, each saying what it takes and
 * keeps. Undoing the turn on its own keeps every later change, and is offered only when none depends on it. History's
 * step to it is always offered: it takes back every change in between, newest first, and they can be redone.
 */
function TurnReview({
  entryId,
  items,
  snap,
  locked,
  focusRef,
  onStep,
  onRevert
}: {
  entryId: string;
  /** The turn's changes the review is of, by their keys (#4549): those its card could not undo on their own. */
  items?: string[];
  snap: ProjectSnapshot;
  locked: boolean;
  focusRef: (el: HTMLElement | null) => void;
  onStep: (index: number) => void;
  onRevert: (reviewed: { revision: number; history: string }, done: string) => void;
}) {
  const headId = useId();
  const revertNote = useId();
  const stepNote = useId();
  const headRef = useRef<HTMLElement | null>(null);
  const head = useCallback(
    (el: HTMLElement | null) => {
      headRef.current = el;
      focusRef(el);
    },
    [focusRef]
  );
  // An action taken goes with what it changed (the turn is undone): focus comes back to the review, never the page.
  const acted = useRef(false);
  useEffect(() => {
    if (!acted.current || (document.activeElement && document.activeElement !== document.body)) return;
    acted.current = false;
    headRef.current?.focus();
  });
  const entries = snap.history.entries;
  // Worked out again whenever the project or History moves: what was shown before is never acted on.
  const key = `${snap.workspaceKey}|${entryId}|${items?.join('\n') ?? ''}|${snap.revision}|${entries.map((e) => `${e.id}:${e.applied ? 1 : 0}`).join(',')}`;
  const [got, setGot] = useState<{ key: string; review?: AiTurnReview; message?: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.project.reviewAiTurn(entryId, snap.workspaceKey, items).then(
      (r) =>
        live && setGot({ key, ...(r.ok && r.review ? { review: r.review } : { message: r.message ?? 'This turn can’t be reviewed.' }) }),
      (e: unknown) => live && setGot({ key, message: errorText(e) })
    );
    return () => {
      live = false;
    };
    // The key says everything the review depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const review = got?.review;
  // Answered for the project as shown: a review queued behind a change that has not reached the editor yet waits.
  const current = got?.key === key && (!review || review.revision === snap.revision);
  const plan = review ? reviewPlan(review, entries) : null;
  const off = locked || !current;
  // Of some of the turn's changes only (#4549): named by them.
  const some = review?.items;
  const name = some?.length ? some.map((i) => i.name).join(', ') : review ? turnName(review.label) : '';
  return (
    <section
      className="turn-review"
      aria-labelledby={headId}
      aria-busy={!current || undefined}
      // A key held down from the card that opened History repeats here too: only a fresh press acts.
      {...ignoreHeldKey}
    >
      <h3 id={headId} ref={head} tabIndex={-1} data-autofocus>
        <Sparkles aria-hidden="true" />{' '}
        {review ? `${some?.length ? (some.length === 1 ? 'AI change' : 'AI changes') : 'AI turn'}: ${name}` : 'AI turn'}
      </h3>
      {!got ? (
        <p className="muted">Looking at what this turn changed…</p>
      ) : !review ? (
        <p className="muted">{got.message}</p>
      ) : (
        <>
          <p className="muted turn-review-standing">
            {review.revertedBy
              ? `Undone on its own by “${review.revertedBy.label}”.`
              : review.elsewhere
                ? 'Made in another conversation.'
                : review.applied
                  ? 'In the site now.'
                  : 'Undone.'}
          </p>
          <h4>What it changed</h4>
          {review.changes.length > 0 && (
            <ul className="turn-review-changes" aria-label="What this turn changed">
              {review.changes.map((c, i) => (
                <li key={i}>{stepChangeText(c)}</li>
              ))}
            </ul>
          )}
          {/* Its notes and files can still be named when History has lost the versions of its documents. */}
          {review.detailsLost ? (
            <p className="muted">
              {review.changes.length
                ? 'History no longer holds what it changed in its documents.'
                : 'History no longer holds what it changed.'}
            </p>
          ) : (
            !review.changes.length && <p className="muted">Nothing it changed can be described here.</p>
          )}
          {/* The components it changed, as they looked before it and after it (#3477). */}
          {entries.some((e) => e.id === entryId && !!e.components) && (
            <TurnPictures entryId={entryId} workspaceKey={snap.workspaceKey} load={api.project.aiTurnCaptures} />
          )}
          {review.later.length > 0 && (
            <>
              <h4>Changes made after it</h4>
              <ul className="turn-review-later" aria-label="Changes made after this turn">
                {review.later.map((l) => (
                  <li key={l.entryId}>
                    <span className="turn-review-label">
                      {l.source === 'ai' ? <Sparkles aria-hidden="true" /> : <User aria-hidden="true" />}
                      <span className="grow">{l.label}</span>
                      {l.relation === 'depends' ? (
                        <span className="badge amber">Depends on this turn</span>
                      ) : plan?.revert.ok ? (
                        <span className="badge green">Kept</span>
                      ) : null}
                    </span>
                    {l.reason && <span className="turn-review-reason">{l.reason}</span>}
                    {l.changes.length > 0 && (
                      <ul>
                        {l.changes.map((c, i) => (
                          <li key={i}>{stepChangeText(c)}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan && (
            <div className="turn-review-actions">
              {plan.revert.ok ? (
                <div className="turn-review-action">
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={off}
                    aria-describedby={revertNote}
                    onClick={() => (
                      (acted.current = true),
                      onRevert({ revision: review.revision, history: review.history }, `Undid “${name}” on its own.`)
                    )}
                  >
                    <Undo2 />{' '}
                    {some?.length ? (some.length === 1 ? 'Undo this change only' : 'Undo these changes only') : 'Undo this turn only'}
                  </button>
                  <p id={revertNote}>
                    {plan.revert.text}
                    {plan.revert.lost ? ` ${plan.revert.lost}` : ''}
                  </p>
                </div>
              ) : (
                <p className="turn-review-reason">It can’t be undone on its own. {plan.revert.reason}</p>
              )}
              {plan.step && (
                <div className="turn-review-action">
                  <button
                    className="btn btn-sm"
                    disabled={off}
                    aria-label={plan.step.name}
                    aria-describedby={stepNote}
                    onClick={() => ((acted.current = true), onStep(plan.step!.index))}
                  >
                    {plan.step.direction === 'undo' ? <Undo2 /> : <Redo2 />} {plan.step.text}
                  </button>
                  <p id={stepNote}>{plan.step.note}</p>
                  {plan.step.count > 1 && (
                    <ol aria-label={plan.step.direction === 'undo' ? 'Undone, in this order' : 'Redone, in this order'}>
                      {plan.step.takes.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

type HistoryTab = 'changes' | 'versions';
/** No element: a panel opened on the other tab holds on to no focus. */
const NO_FOCUS: React.RefObject<HTMLElement | null> = { current: null };

/**
 * History: one dialog with two tabs (the shared APG Tabs), Changes and Saved versions. Both panels stay mounted, so a
 * name being typed, a list's scroll and a review survive switching, and the dialog keeps its place and its height.
 * Each panel pins what it needs above its list (a note on why History is held, the intro, the save form) and scrolls
 * only the list; each puts its own actions in the dialog's footer while it is shown.
 */
export function HistoryModal() {
  const tab = useStore((s): HistoryTab => (s.modal?.kind === 'history' && s.modal.tab === 'versions' ? 'versions' : 'changes'));
  // Handed over from Studio Help (#5812): focus goes back to what opened Help, and starts on the tab it opened on.
  const [{ opener, focusTab }] = useState(() => {
    const m = getState().modal;
    return m?.kind === 'history' ? { opener: m.opener, focusTab: m.focus === 'tab' } : { opener: undefined, focusTab: false };
  });
  // After the dialog's own first focus, which runs first, as the Modal's effect is its child's.
  useEffect(() => {
    const at = focusTab ? document.getElementById(`history-tab-${tab}`) : null;
    if (at) quietFocus(at);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  // A version being saved, renamed, restored or deleted: the dialog waits for it before it can close.
  const [busy, setBusy] = useState(false);
  const show = (next: HistoryTab) => {
    const m = getState().modal;
    if (m?.kind === 'history') setState({ modal: { ...m, tab: next === 'versions' ? 'versions' : undefined } });
  };
  return (
    <Modal
      title="History"
      icon={<History />}
      onClose={() => setState({ modal: null })}
      opener={opener}
      busy={busy}
      footer={<span ref={setFoot} className="history-foot" />}
    >
      <div className="history-body">
        <Tabs<HistoryTab>
          value={tab}
          onChange={show}
          label="History"
          idBase="history"
          keepMounted
          panelClassName="history-panel"
          options={[
            {
              value: 'changes',
              label: 'Changes',
              icon: <Undo2 aria-hidden="true" />,
              panel: () => <ChangesPanel active={tab === 'changes'} foot={foot} holding={busy} />
            },
            {
              value: 'versions',
              label: 'Saved versions',
              icon: <Bookmark aria-hidden="true" />,
              panel: () => <SavedVersionsPanel active={tab === 'versions'} foot={foot} onBusy={setBusy} />
            }
          ]}
        />
      </div>
    </Modal>
  );
}

/**
 * The last publish among History's changes (#5310): a line with when and where, over the changes it holds. Not a stop:
 * the arrow keys pass over it, and a screen reader says it as a separator.
 */
function PublishedMark({ label }: { label: string }) {
  return (
    <li className="history-published" role="separator" aria-label={label} data-testid="history-published">
      <span className="history-published-label" aria-hidden="true">
        <Upload aria-hidden="true" />
        <span className="ellipsis">{label}</span>
      </span>
    </li>
  );
}

/**
 * Where History stands, with changes undone above it (#5941): a line between the undone changes and the newest change
 * still made, saying how many are undone and that the next edit clears them. Not a stop: the arrow keys pass over it.
 * `within`: above a closed run History stands partway through, how many of the undone changes are inside it.
 */
function NowLine({ undone, within = 0 }: { undone: number; within?: number }) {
  const changes = (n: number) => `${n} undone ${n === 1 ? 'change' : 'changes'}`;
  const above = undone - within;
  const where = !within
    ? `${changes(undone)} above`
    : !above
      ? `${changes(within)} in the group below`
      : `${changes(above)} above, ${within} in the group below`;
  const label = `${where}. Your next edit clears ${undone === 1 ? 'it' : 'them'}.`;
  return (
    <li className="history-now-line" role="separator" aria-label={label} data-testid="history-now-line">
      <span className="history-now-line-label" aria-hidden="true">
        {label}
      </span>
    </li>
  );
}

type Entry = ProjectSnapshot['history']['entries'][number];
/** Who made a change, as its row says it. An AI step a live-session guest asked for names the guest (#769). */
const changeBy = (e: Entry) =>
  e.source === 'ai'
    ? e.guestName
      ? `AI for ${e.guestName} (guest)`
      : 'AI'
    : e.source === 'system'
      ? 'Outside the app'
      : e.guestName
        ? `${e.guestName} (guest)`
        : 'You';
/** Its glyph: two people for a live-session guest, the AI's sparkles, a synced folder for a change made outside. Your
 *  own changes have none: they are most of History, and the rest stand out against them. */
function ChangeGlyph({ e }: { e: Entry }) {
  if (e.source === 'ai') return <Sparkles aria-hidden="true" />;
  if (e.source === 'system') return <FolderSync aria-hidden="true" />;
  return e.guestName ? <Users aria-hidden="true" /> : null;
}

/** `holding`: a saved version is being saved, renamed, restored or deleted, and the dialog waits for it to close. */
function ChangesPanel({ active, foot, holding }: { active: boolean; foot: HTMLElement | null; holding: boolean }) {
  const runStatus = useStore((s) => s.runStatus);
  const snap = useStore((s) => s.snapshot);
  // Opened from a notification whose change could not be undone on its own: show that change, with focus on it.
  // Otherwise focus starts where History stands now.
  const focusId = useStore((s) => (s.modal?.kind === 'history' ? s.modal.entryId : undefined));
  // Opened from an AI turn's card to review it (issue 164): its review leads, and focus starts on it, never on a row
  // that would step History at a key press.
  const reviewing = useStore((s) =>
    s.modal?.kind === 'history' && s.modal.review && s.modal.opening === s.snapshot?.workspaceKey ? s.modal.entryId : undefined
  );
  // Of some of the turn's changes, when its card asked about those (#4549).
  const reviewItems = useStore((s) => (s.modal?.kind === 'history' && s.modal.review ? s.modal.items : undefined));
  const all = snap?.history.entries ?? [];
  const cursor = appliedCount(all);
  // Newest first, each with its place in History, which is oldest first.
  const entries = all.map((e, i) => ({ e, i })).reverse();
  const has = (id: string | null | undefined): id is string => !!id && all.some((e) => e.id === id);
  // Where the last publish stands among the changes (#5310): marked, whatever has been undone or redone since.
  const status = useStore((s) => s.snapshot?.publishStatus);
  const published = useMemo(() => {
    const target = shownPublishTarget(status);
    if (!target?.publishedAt) return null;
    const when = `Published to ${target.host} ${publishedDay(target.publishedAt)}`;
    const place = publishedBoundary(all, target.history);
    // A change typed on after the publish was taken is above the mark, which says the publish fell inside it.
    if (place) return { at: place.at, label: place.partway ? `${when}, partway through the change above` : when };
    // Its change has gone from History (trimmed away, or undone and replaced): the publish is said, and placed nowhere.
    return target.history !== undefined && all.length > 0
      ? { at: null, label: `${when}. The change it was published at is no longer in History.` }
      : null;
  }, [status, all]);
  const boundary = published?.at ?? null;
  // A change made again and again in a row is one row (a run), opened to show each change in it.
  const runs = useMemo(() => historyRuns(all, dayKey, boundary), [all, boundary]);
  const runOf = (i: number) => runs.find((r) => i >= r.from && i <= r.to);
  // The runs opened here, by key; a run holding the change asked for starts open, so that change is in sight.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => {
    const at = focusId ? all.findIndex((e) => e.id === focusId) : -1;
    const run = at < 0 ? undefined : historyRuns(all, dayKey, boundary).find((r) => at >= r.from && at <= r.to && r.size > 1);
    return new Set(run ? [run.key] : []);
  });
  const isOpen = (r: HistoryRun) => r.size > 1 && opened.has(r.key);
  // History landing partway through a run opens it, so the line between its undone and applied changes is in sight;
  // closing it again is kept until History moves.
  const inside = runs.find((r) => r.size > 1 && cursor > r.from && cursor <= r.to);
  useEffect(() => {
    if (inside) setOpened((was) => (was.has(inside.key) ? was : new Set([...was, inside.key])));
  }, [cursor, inside?.key]);
  const [toggled, setToggled] = useState('');
  const toggle = (r: HistoryRun, open = !isOpen(r)) => (
    setToggled(open ? `Showing each of the ${r.size} changes.` : `${r.size} changes shown as one.`),
    setOpened((was) => {
      const next = new Set(was);
      if (open) next.add(r.key);
      else next.delete(r.key);
      return next;
    })
  );
  // The list is one Tab stop: the row last focused, else the change asked for, else where History stands now. A
  // change inside a closed run stops on the run. Stops name an entry, or a run as `run:{key}`.
  const [stop, setStop] = useState<string | null>(null);
  // `start` is the Before-these-changes marker, a stop only while every change is undone.
  const hasStop = (id: string | null) =>
    !!id &&
    (id === 'start'
      ? cursor === 0 && all.length > 0
      : id.startsWith('run:')
        ? runs.some((r) => r.size > 1 && `run:${r.key}` === id)
        : has(id));
  const stopFor = (id: string | undefined) => {
    const i = id ? all.findIndex((e) => e.id === id) : -1;
    const run = i < 0 ? undefined : runOf(i);
    return run && run.size > 1 && !isOpen(run) ? `run:${run.key}` : id;
  };
  // With every change undone, History stands before them all: focus starts on that marker, where Enter does nothing.
  const wanted = hasStop(stop)
    ? stop!
    : has(focusId)
      ? focusId
      : cursor === 0 && all.length > 0
        ? 'start'
        : (all[cursor - 1] ?? all.at(-1))?.id;
  const tabId = wanted === 'start' || wanted?.startsWith('run:') ? wanted : stopFor(wanted);
  // Until the pointer is used in the list, the row focus started on keeps its ring: the dialog's safe default is seen.
  const [fresh, setFresh] = useState(true);
  // The row pointed at or focused: the rows its step would take with it are marked, so its reach is seen.
  // The row or run aimed at, by its stop (an entry ID, or `run:{key}`), and whether the keyboard or the pointer put it
  // there: the step it previews is worked out from History as it is now, so the tint, the label and a press agree.
  const [aim, setAim] = useState<{ key: string; by: 'keys' | 'pointer' } | null>(null);
  // What the last step chosen here did, for History as it stood then (`at`): once History moves on (another step, the
  // AI, a guest, the footer's Undo) or is held, it no longer describes what is on screen and is not shown.
  // `short` is what the footer shows (the count); `text` is the whole of it, which a screen reader hears.
  const [saidAt, setSaid] = useState<{ text: string; short?: string; failed: boolean; at: string; want?: number } | null>(null);
  // One step at a time, until the project shows where it went: a second chosen before then would be planned on
  // History as it was.
  const stepping = useRef(false);
  const [waitFor, setWaitFor] = useState<number | null>(null);
  const busy = waitFor !== null && (snap?.revision ?? 0) < waitFor;
  // While the AI works History is its to change, and a read-only project can't be changed at all: a step chosen now
  // could take back more than its row says, or nothing. The rows stay readable, and the reason is pinned above them.
  const lock = historyLock(snap, 'changes', runStatus);
  const locked = busy || !!lock;
  const historyAt = `${snap?.revision ?? 0}|${all.length}|${cursor}|${all.at(-1)?.id ?? ''}`;
  // A step's success is pinned to History once the project shows where the step went.
  useEffect(() => {
    if (!saidAt || saidAt.at || saidAt.want === undefined || snap?.revision === undefined) return;
    // Bound to History at exactly the revision the step produced; one that went past it (a guest's edit landed first)
    // is no longer what the message describes, so it is dropped.
    if (snap.revision === saidAt.want) setSaid({ ...saidAt, at: historyAt });
    else if (snap.revision > saidAt.want) setSaid(null);
  }, [saidAt, snap?.revision, historyAt]);
  const said = saidAt && !lock && saidAt.at === historyAt ? saidAt : null;
  const noteId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // Where History stands stays in sight: when its row is scrolled away, the line above the list offers to show it.
  const [nowSeen, setNowSeen] = useState(true);
  const [scrolled, setScrolled] = useState(false);
  const nowRow = useRef<HTMLLIElement | null>(null);
  const nowRef = useCallback((el: HTMLLIElement | null) => {
    nowRow.current = el;
  }, []);
  useEffect(() => {
    const el = nowRow.current;
    const root = el?.closest<HTMLElement>('.history-scroll');
    if (!el || !root || typeof IntersectionObserver === 'undefined') return setNowSeen(true);
    // Under the sticky day heading counts as out of sight, and inside an open run, under the run's row stuck below it.
    const seen = new IntersectionObserver(([e]) => setNowSeen(e.intersectionRatio >= 0.6), {
      root,
      rootMargin: `${el.closest('.history-run-steps') ? -66 : -30}px 0px 0px 0px`,
      threshold: [0, 0.6, 1]
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [cursor, all.length, active, opened, boundary]);
  const showNow = () => {
    const el = nowRow.current;
    el?.scrollIntoView({ block: 'center' });
    (el?.querySelector<HTMLElement>('.history-step') ?? (el?.classList.contains('history-start') ? el : null))?.focus({
      preventScroll: true
    });
  };
  // Once a step chosen here is made, where History now stands is brought into sight, only as far as it needs to be;
  // focus stays on the row chosen, which is beside it.
  // Whatever moved it (a row here, the footer's buttons, a shortcut), and the pointer's preview ends with the step:
  // what it showed has happened, and the rows may have moved under it.
  const lastCursor = useRef(cursor);
  const follow = useRef(false);
  useEffect(() => {
    if (lastCursor.current === cursor) return;
    lastCursor.current = cursor;
    follow.current = true;
    setAim((a) => (a?.by === 'pointer' ? null : a));
  }, [cursor]);
  // Once the run History moved into has opened, so the row followed is the one that stays: it comes into sight with
  // the line just above it, which says what is undone.
  useEffect(() => {
    if (!follow.current || (inside && !opened.has(inside.key))) return;
    follow.current = false;
    const el = nowRow.current;
    let line = el?.previousElementSibling;
    if (line && !line.classList.contains('history-now-line')) line = line.previousElementSibling;
    if (line?.classList.contains('history-now-line')) line.scrollIntoView({ block: 'nearest' });
    el?.scrollIntoView({ block: 'nearest' });
  });
  // A run closed from a row stuck at the top would leave that row above the list's top edge: bring it back.
  const keepInSight = () =>
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('.history-step:focus')?.scrollIntoView({ block: 'nearest' }));
  // Focus starts on the list's Tab stop, and stays there while the menu that opened History finishes closing.
  const startRef = useRef<HTMLElement | null>(null);
  const openedHere = useRef(active).current;
  useHeldFocus(openedHere ? startRef : NO_FOCUS);
  const start = useCallback((el: HTMLElement | null) => {
    startRef.current = el;
    el?.scrollIntoView({ block: 'nearest' });
  }, []);
  // The Before-these-changes marker: where History stands when every change is undone, and then where focus starts.
  const startMarker = useCallback(
    (el: HTMLLIElement | null) => {
      nowRow.current = el;
      if (el?.tabIndex === 0) start(el);
    },
    [start]
  );
  // The row that had focus went (dropped by a newer change, or redrawn as it moved into or out of a run): focus goes on
  // to the list's Tab stop, so the keys still move through the list rather than out of the dialog.
  // Only a row that has left the page counts: a press elsewhere passes focus through the body on its way.
  const focusedRow = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const was = focusedRow.current;
    if (active && was && !was.isConnected && (!document.activeElement || document.activeElement === document.body)) {
      focusedRow.current = null;
      listRef.current?.querySelector<HTMLElement>('.history-step[tabindex="0"], .history-start[tabindex="0"]')?.focus();
    }
  });
  /** Make one change to History (`run`), saying `done` once it is made (`short` in sight, the whole to a screen reader),
   *  or why it could not be. */
  const act = (run: (snap: ProjectSnapshot) => Promise<ApplyResult>, done: string, short?: string) => {
    if (!snap || stepping.current || locked) return;
    const key = snap.workspaceKey;
    stepping.current = true;
    setWaitFor(Infinity);
    run(snap)
      .then(
        (r) => {
          if (getState().snapshot?.workspaceKey !== key) return;
          // A step that was made is said for History as the step left it; one that failed, for History as it is.
          const now = getState().snapshot;
          const nowAll = now?.history.entries ?? [];
          const here = (revision: number, entries: typeof nowAll) =>
            `${revision}|${entries.length}|${appliedCount(entries)}|${entries.at(-1)?.id ?? ''}`;
          setSaid(
            r.ok
              ? { text: done, short, failed: false, at: '', want: r.revision }
              : { text: r.error?.message ?? 'That step could not be made.', failed: true, at: here(now?.revision ?? 0, nowAll) }
          );
          setWaitFor(r.ok ? r.revision : null);
        },
        (e: unknown) => {
          const now = getState().snapshot;
          const nowAll = now?.history.entries ?? [];
          setSaid({
            text: errorText(e),
            failed: true,
            at: `${now?.revision ?? 0}|${nowAll.length}|${appliedCount(nowAll)}|${nowAll.at(-1)?.id ?? ''}`
          });
          setWaitFor(null);
        }
      )
      .finally(() => (stepping.current = false));
  };
  const go = (i: number, run?: HistoryRun) => {
    const step = run ? runStep(all, run, isOpen(run)) : historyStep(all, i);
    act((at) => stepHistory(all[i].id, step.direction, step.count, at), step.done, step.said);
  };
  // Up and Down move between the rows (Home and End to the newest and oldest), across the day headings; Enter or
  // Space steps to one.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // A key held down from whatever opened History (Enter on its menu item) repeats onto the row focus starts on:
    // only a fresh press steps.
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) return e.preventDefault();
    // Focus sits on one row (put there by a click) while the pointer previews another: Enter would do something other
    // than what shows. The first press hands the preview to the focused row; the next one steps.
    if (e.key === 'Enter' || e.key === ' ') {
      const id = (document.activeElement as HTMLElement | null)?.dataset.stop;
      if (id && aim?.by === 'pointer' && aim.key !== id) return (e.preventDefault(), setAim({ key: id, by: 'keys' }));
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    // Right opens a run (and moves into it once open), Left closes it, or goes back up to it from a change inside.
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const el = document.activeElement as HTMLElement | null;
      const key = el?.dataset.run ?? el?.dataset.inRun;
      const run = key ? runs.find((r) => r.key === key) : undefined;
      if (!run) return;
      e.preventDefault();
      // Opening or closing a run leaves focus where it is but changes what its row does: the preview is the keyboard's
      // again, so what it shows and what Enter does never part.
      const reaim = () => el?.dataset.stop && setAim({ key: el.dataset.stop, by: 'keys' });
      if (e.key === 'ArrowRight') {
        if (!el?.dataset.run) return;
        if (!isOpen(run)) return (toggle(run, true), reaim());
        return el.closest('li')?.querySelector<HTMLElement>('.history-run-steps .history-step')?.focus();
      }
      if (el?.dataset.inRun) return el.closest('li.history-run')?.querySelector<HTMLElement>(':scope > .history-step')?.focus();
      if (!isOpen(run)) return;
      return (toggle(run, false), reaim(), keepInSight());
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    // The before-all marker is in the arrow order too, under the oldest change, so a jump to it can come back up.
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.history-step, .history-start')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const n =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? // The oldest change: the before-all marker can't be chosen, so End stops above it.
            rows.findLastIndex((r) => r.classList.contains('history-step'))
          : e.key === 'ArrowDown'
            ? Math.min(rows.length - 1, at + 1)
            : Math.max(0, at - 1);
    if (!rows[n] || n === at) return;
    e.preventDefault();
    rows[n].focus();
  };
  // The rows a step to the aimed row takes, the aimed row among them: down to it from where History stands (it goes
  // too), or up to it through what is undone (it comes back too).
  const aimRun = aim?.key.startsWith('run:') ? runs.find((r) => `run:${r.key}` === aim.key && r.size > 1) : undefined;
  // A change since folded into a closed run has no row of its own to preview from.
  const aimIndex = aimRun
    ? runStep(all, aimRun, isOpen(aimRun)).index
    : aim && stopFor(aim.key) === aim.key
      ? all.findIndex((e) => e.id === aim.key)
      : -1;
  const aimed = aimIndex >= 0 && !locked ? historyStep(all, aimIndex) : null;
  const inStep = (i: number) => !!aimed && (aimed.direction === 'undo' ? i >= aimIndex && i < cursor : i >= cursor && i <= aimIndex);
  /** The row the keyboard is on, if it shows: the pointer leaving another row hands the preview back to it. */
  const keyRow = () => listRef.current?.querySelector<HTMLElement>('.history-step:focus-visible')?.dataset.stop;
  // A row is aimed at by the pointer, or by focus the keyboard moved there: focus put on a row when History opens
  // marks nothing, so the list opens calm.
  const aimAt = (el: HTMLElement, key: string) => el.matches(':focus-visible') && setAim({ key, by: 'keys' });
  // Where History stands is the Current row; above the list goes what choosing a row does, which a list of names
  // alone doesn't say: choosing a change takes back every change after it too, and an undone one brings back those
  // before it.
  const howTo =
    cursor === all.length
      ? 'Choose a change to undo it and every change after it.'
      : cursor === 0
        ? 'Choose a change to redo it and every change before it.'
        : // Short enough to stay one line beside "Show current position", so the list never moves when it comes and goes.
          'Choose a change to undo back through it, or redo up to it.';
  // Who made a change is said only when someone other than you has made one; a run's chevron, or another's glyph,
  // takes a slot at the row's start, kept on every row so the names line up.
  const others = all.some((e) => e.source !== 'user' || !!e.guestName);
  const slot = others || runs.some((r) => r.size > 1);
  const whoOf = (e: Entry) => (e.source === 'user' && !e.guestName ? '' : changeBy(e));
  const span = (r: HistoryRun) => {
    const a = clock(all[r.from].time);
    const b = clock(all[r.to].time);
    return a === b ? a : `${a}–${b}`;
  };
  // Newest first, under the day they were made; a run sits under one day.
  const days: Array<{ key: string; name: string; runs: HistoryRun[] }> = [];
  for (const run of [...runs].reverse()) {
    const key = dayKey(all[run.to].time);
    const last = days.at(-1);
    if (last?.key === key) last.runs.push(run);
    else days.push({ key, name: dayName(all[run.to].time), runs: [run] });
  }
  /** One step button: a change (`i`), or a whole run (`run`). `inRun`: a change listed inside its open run. */
  const stepButton = (i: number, { run, inRun }: { run?: HistoryRun; inRun?: HistoryRun } = {}) => {
    const e = all[i];
    const whole = run && run.size > 1 ? run : undefined;
    const step = whole ? runStep(all, whole, isOpen(whole)) : { ...historyStep(all, i), index: i };
    const id = whole ? `run:${whole.key}` : e.id;
    // A closed run holding where History stands is the Current row, however far through it History is.
    const current = whole ? !isOpen(whole) && cursor - 1 >= whole.from && cursor - 1 <= whole.to : i === cursor - 1;
    // Of a run History stands partway through, how many of its changes are undone.
    const partUndone = whole && whole.from < cursor && cursor <= whole.to ? whole.to + 1 - cursor : 0;
    const undoneIn = whole && !isOpen(whole) ? partUndone : 0;
    // Undone, as a row: a run once all of it is.
    const rowUndone = whole ? !all[whole.from].applied : !e.applied;
    const meta = `history-meta-${id}`;
    const who = whoOf(e);
    // Inside an open run, every change is told to the second once any two of them share a minute.
    const sameMinute = !!inRun && new Set(all.slice(inRun.from, inRun.to + 1).map((n) => clock(n.time))).size < inRun.size;
    const time = whole ? span(whole) : sameMinute ? clockSeconds(e.time) : clock(e.time);
    // Who and when, a short comma list after the name: secondary, so the preview of what choosing the row does takes
    // the time's place, and who made it stays beside it.
    const when = [undoneIn ? `${undoneIn} undone` : '', who, time].filter(Boolean).join(', ');
    // Who made it stays beside the step when it takes the time's place. How much of a closed run is undone doesn't: the
    // line just above the run says it, and the room goes to the run's name.
    const keep = who;
    // A change inside an open run is named by its place in the run: the run's row says what the change was, once.
    const nth = inRun ? i - inRun.from + 1 : 0;
    const said = `${whole ? `${whole.size} changes, ${partUndone ? `${partUndone} of them undone, ` : ''}${isOpen(whole) ? 'shown below' : 'Right arrow shows each'}, ` : ''}${inRun ? `change ${nth} of ${inRun.size} in the group, ` : ''}${e.source === 'ai' ? (e.guestName ? `by AI, for ${e.guestName}, a guest` : 'by AI') : e.source === 'system' ? 'from outside the app' : e.guestName ? `by ${e.guestName}, a guest` : 'by you'}, ${whole ? `${fullWhen(all[whole.from].time)} to ${fullWhen(all[whole.to].time)}` : sameMinute ? `${fullWhen(e.time)} and ${new Date(e.time).getSeconds()} seconds` : fullWhen(e.time)}${current ? ', where History stands' : rowUndone && !partUndone ? ', undone' : ''}`;
    // While a step is previewed, each change it would take carries the step's own arrow, so the reach reads without its
    // tint; an open run's row is a heading over its changes and is not one of them.
    const marked = !!aimed && (whole ? !isOpen(whole) && (inStep(whole.from) || inStep(whole.to)) : inStep(i));
    return (
      <button
        ref={id === tabId && !reviewing ? start : undefined}
        className="history-step"
        tabIndex={id === tabId ? 0 : -1}
        data-autofocus={id === tabId && fresh && !reviewing ? true : undefined}
        data-run={whole?.key}
        data-in-run={inRun?.key}
        aria-label={inRun ? `Change ${nth}, ${step.name}` : step.name}
        aria-describedby={lock ? `${meta} ${noteId}` : meta}
        aria-current={current ? 'step' : undefined}
        aria-disabled={locked || undefined}
        data-stop={id}
        onFocus={(ev) => ((focusedRow.current = ev.currentTarget), setStop(id), aimAt(ev.currentTarget, id))}
        onBlur={(ev) => (ev.relatedTarget && (focusedRow.current = null), setAim((a) => (a?.key === id && a.by === 'keys' ? null : a)))}
        // The keyboard's row keeps the preview while its focus shows, so what the preview says and what Enter does
        // never part: the pointer passing over another row doesn't take it, a press on one does.
        onMouseEnter={() => !locked && !keyRow() && setAim({ key: id, by: 'pointer' })}
        onPointerDown={() => !locked && setAim({ key: id, by: 'pointer' })}
        onMouseLeave={() => setAim((a) => (a?.key === id && a.by === 'pointer' ? (keyRow() ? { key: keyRow()!, by: 'keys' } : null) : a))}
        onClick={() => go(step.index, whole)}
      >
        {slot && <span className="history-step-slot">{!whole && !inRun && <ChangeGlyph e={e} />}</span>}
        {/* A run's chevron holds its slot, so a run someone else made carries its glyph beside the name. */}
        {whole && (e.source === 'ai' || e.source === 'system' || e.guestName) && (
          <span className="history-step-slot">
            <ChangeGlyph e={e} />
          </span>
        )}
        {/* A plain status, so the neutral badge, and first: a long name gives way before it does. Only where History
            stands has one: the undone changes above it are told by the line between them and it, not a badge each. */}
        {current && (
          <span className="badge" aria-hidden="true">
            Current
          </span>
        )}
        {inRun ? (
          <span className="history-step-label">Change {nth}</span>
        ) : (
          <Tooltip label={e.label} skip={untruncated}>
            <span className="history-step-label ellipsis">{e.label}</span>
          </Tooltip>
        )}
        {whole && (
          <span className="history-run-count" aria-hidden="true">
            ×{whole.size}
          </span>
        )}
        <span className="history-step-end" aria-hidden="true">
          <span className="history-step-when">
            {marked && (
              <span className="step-mark">{aimed!.direction === 'undo' ? <Undo2 aria-hidden="true" /> : <Redo2 aria-hidden="true" />}</span>
            )}
            {when}
          </span>
          <span className="step-action">
            {keep && <span className="step-action-who">{keep}</span>}
            {step.text}
          </span>
        </span>
        <span id={meta} className="sr-only">
          {said}
        </span>
      </button>
    );
  };
  const footer = (
    <>
      {/* The button says Undo or Redo; the tooltip says which change that takes back or brings back, or why it can't. */}
      <Tooltip
        side="top"
        state={
          lock
            ? lock.text
            : !snap?.history.canUndo
              ? 'Nothing to undo'
              : snap.history.undoLabel
                ? `Takes back “${snap.history.undoLabel}”`
                : 'Takes back the last change'
        }
      >
        <button
          className="btn"
          disabled={!snap?.history.canUndo || locked}
          onClick={() => (setSaid(null), projectHistory('undo'))}
          onKeyDown={(e) => historyKeyRepeat(e, (repeat) => (setSaid(null), projectHistory('undo', repeat)))}
        >
          <Undo2 /> Undo
        </button>
      </Tooltip>
      <Tooltip
        side="top"
        state={
          lock
            ? lock.text
            : !snap?.history.canRedo
              ? 'Nothing to redo'
              : snap.history.redoLabel
                ? `Brings back “${snap.history.redoLabel}”`
                : 'Brings back the last change'
        }
      >
        <button
          className="btn"
          disabled={!snap?.history.canRedo || locked}
          onClick={() => (setSaid(null), projectHistory('redo'))}
          onKeyDown={(e) => historyKeyRepeat(e, (repeat) => (setSaid(null), projectHistory('redo', repeat)))}
        >
          <Redo2 /> Redo
        </button>
      </Tooltip>
      {/* What a step chosen in the list did, said politely, in sight however far the list is scrolled. Why one could
          not be made is said above the list, as a failure. */}
      <Tooltip label={said && !said.failed && !said.short ? said.text : undefined} side="top">
        <span className="history-said">
          <span className="ellipsis" role="status">
            {said && !said.failed ? (
              said.short ? (
                <>
                  <span aria-hidden="true">{said.short}</span>
                  <span className="sr-only">{said.text}</span>
                </>
              ) : (
                said.text
              )
            ) : (
              ''
            )}
          </span>
        </span>
      </Tooltip>
      <button className="btn" disabled={holding} onClick={() => setState({ modal: null })}>
        Close
      </button>
    </>
  );
  return (
    <>
      {active && foot && createPortal(footer, foot)}
      <div className={`history-pinned${scrolled ? ' scrolled' : ''}`}>
        {active && <BlockedStatus block={lock} lifted="You can undo and redo now." />}
        {lock && <BlockedNote block={lock} id={noteId} live={false} />}
        {said?.failed && (
          <HistoryNote tone="danger" icon={<CircleAlert aria-hidden="true" />}>
            <span className="history-said-failed">{said.text}</span>
          </HistoryNote>
        )}
        {entries.length > 0 && (
          <div className="history-now">
            <p className="history-now-what">{howTo}</p>
            <button type="button" className="history-now-go" hidden={nowSeen} onClick={showNow}>
              Show current position
            </button>
          </div>
        )}
      </div>
      <div className="history-scroll" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
        {reviewing && snap && (
          <TurnReview
            entryId={reviewing}
            snap={snap}
            locked={locked}
            focusRef={start}
            onStep={go}
            items={reviewItems}
            onRevert={(reviewed, done) => act((at) => revertAiTurn(reviewing, reviewed, at, reviewItems), done)}
          />
        )}
        {published && published.at === null && (
          <p className="history-published-note" data-testid="history-published-note">
            <Upload aria-hidden="true" />
            <span>{published.label}</span>
          </p>
        )}
        {entries.length === 0 ? (
          <div className="empty-insp history-empty">
            <History />
            <span>No changes yet. Your edits will appear here as you work.</span>
          </div>
        ) : (
          <span className="sr-only" role="status">
            {toggled}
          </span>
        )}
        {entries.length > 0 && (
          <div
            ref={listRef}
            className={`history-steps${locked ? ' locked' : ''}${slot ? ' slotted' : ''}${aimed ? ' previewing' : ''}`}
            role="group"
            aria-label="Changes"
            onKeyDown={onKeyDown}
            onPointerDown={() => setFresh(false)}
          >
            {days.map((day, d) => (
              <section key={day.key} className="history-day" aria-labelledby={`history-day-${day.key}`}>
                <h3 className="history-day-head" id={`history-day-${day.key}`}>
                  {day.name}
                </h3>
                <ol className="history-list">
                  {day.runs.map((run) => {
                    const open = isOpen(run);
                    const marks = (i: number, key: string) =>
                      `${all[i].applied ? '' : 'undone'}${all[i].id === focusId ? ' focus' : ''}${inStep(i) ? ' in-step' : ''}${aimed && aim?.key === key ? ' aim' : ''}`;
                    // The last publish, above the newest change it holds.
                    const mark =
                      published && published.at !== null && run.to === published.at ? (
                        <PublishedMark key={`published-${run.key}`} label={published.label} />
                      ) : null;
                    // Above where History stands, when changes above it are undone.
                    const line = (at: number) =>
                      at === cursor - 1 && cursor < all.length ? <NowLine key={`now-${all[at].id}`} undone={all.length - cursor} /> : null;
                    if (run.size === 1)
                      return [
                        line(run.from),
                        mark,
                        <li key={run.key} ref={run.from === cursor - 1 ? nowRef : undefined} className={marks(run.from, all[run.from].id)}>
                          {stepButton(run.from)}
                        </li>
                      ];
                    const holdsNow = cursor - 1 >= run.from && cursor - 1 <= run.to;
                    // A closed run is tinted when a step takes all of it; inside an open run each change is marked, and
                    // the run's row is a heading over them. Undone, as a run, only once all of it is.
                    const all_in = inStep(run.from) && inStep(run.to);
                    const runMarks = [
                      'history-run',
                      open && 'open',
                      !all[run.from].applied && 'undone',
                      all[run.to].id === focusId && 'focus',
                      !open && (inStep(run.from) || inStep(run.to)) && 'in-step',
                      !all_in && 'part',
                      aimed && aim?.key === `run:${run.key}` && 'aim'
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return [
                      // The run is all made, and changes above it undone: the line goes above the whole run. Closed with
                      // History partway through it, the line goes above it too, and says some of them are in it.
                      run.to === cursor - 1 ? (
                        line(run.to)
                      ) : holdsNow && !open ? (
                        <NowLine key={`now-${run.key}`} undone={all.length - cursor} within={run.to + 1 - cursor} />
                      ) : null,
                      mark,
                      <li key={run.key} ref={holdsNow && !open ? nowRef : undefined} className={runMarks}>
                        <button
                          type="button"
                          className="history-run-toggle"
                          tabIndex={-1}
                          aria-expanded={open}
                          aria-label={`${open ? 'Hide' : 'Show'} each of the ${run.size} changes`}
                          onClick={(ev) => (
                            toggle(run),
                            ev.currentTarget.parentElement?.querySelector<HTMLElement>(':scope > .history-step')?.focus(),
                            keepInSight()
                          )}
                        >
                          <ChevronRight aria-hidden="true" />
                        </button>
                        {stepButton(run.to, { run })}
                        {open && (
                          <ol className="history-run-steps">
                            {Array.from({ length: run.size }, (_, k) => run.to - k).map((i) => [
                              // History stands partway through the run: the line goes between its undone and made changes.
                              i < run.to ? line(i) : null,
                              <li key={all[i].id} ref={i === cursor - 1 ? nowRef : undefined} className={marks(i, all[i].id)}>
                                {stepButton(i, { inRun: run })}
                              </li>
                            ])}
                          </ol>
                        )}
                      </li>
                    ];
                  })}
                  {/* Published before every change History keeps. */}
                  {published?.at === -1 && d === days.length - 1 && <PublishedMark label={published.label} />}
                  {cursor === 0 && d === days.length - 1 && <NowLine undone={all.length} />}
                  {cursor === 0 && d === days.length - 1 && (
                    <li
                      ref={startMarker}
                      className="history-start"
                      tabIndex={tabId === 'start' ? 0 : -1}
                      data-autofocus={tabId === 'start' && fresh && !reviewing ? true : undefined}
                      data-stop="start"
                      aria-current="step"
                      onFocus={(ev) => ((focusedRow.current = ev.currentTarget), setStop('start'))}
                    >
                      {slot && <span className="history-step-slot" />}
                      <span className="badge" aria-hidden="true">
                        Current
                      </span>
                      <span className="grow">Before these changes</span>
                    </li>
                  )}
                </ol>
              </section>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
