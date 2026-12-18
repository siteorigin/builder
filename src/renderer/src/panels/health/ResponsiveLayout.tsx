/**
 * Project health's responsive layout check (#5307, shared/responsive-check): a page of the site, or one entry's own
 * page (#6369), measured at phone, tablet and desktop widths, in windows of the app's own that are never shown, only
 * when the author presses Check responsive layout: never as the site is edited. Its findings lead to the element at the
 * width it was measured at, or to the page, and offer Fix with AI where the AI is offered. A check under way is called
 * off when Project health closes, or the project does. The last one completed is kept for as long as the project is open
 * (the store's responsiveCheck, #6983), so the author comes back from one finding to the others; one made before the
 * project changed says so, with the way to check again.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CircleCheck, Eye, Info, TriangleAlert } from 'lucide-react';
import { isContainerScope, refKey, type ElementRef, type ProjectState } from '@shared/types';
import type { InspectionRef } from '@shared/inspection';
import { refExists, treeFor } from '@shared/model';
import { collectionShowsNode, isShellPart, pagesShowing } from '@shared/page-shell';
import { pageName, quoted } from '@shared/chatSuggestions';
import { entryNounLower, entryPickerLabel, entryTitleCounts, siteEntries } from '@shared/collections';
import { previewedEntry } from '@shared/inspect-target';
import {
  RESPONSIVE_KINDS,
  RESPONSIVE_VIEWPORTS,
  findingPreset,
  needsLook,
  responsiveName,
  responsiveRows,
  responsiveWidth,
  unlistedContrast,
  type CompletedResponsiveCheck,
  type ResponsiveCheckResult,
  type ResponsiveRow,
  type ResponsiveViewport
} from '@shared/responsive-check';
import type { SeoHandoff } from '@shared/seoHandoff';
import { api, getState, previewSize, setState, setViewport, toast, useStore } from '../../store';
import { OPEN_ENTRY_NOT_SAVED, selectPage } from '../../lib/actions';
import { saveOpenPost } from '../../lib/post-draft';
import { requestItemReach } from '../../lib/open-destination';
import { itemReachKey } from '../../lib/item-reach';
import { isRemoteShell, aiHandoffOffered, viewRole } from '../../lib/remote-session';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { AiHandoffButton } from '../../components/AiHandoff';
import { Spinner } from '../../components/ui';
import { contentMode } from '../../lib/content-mode';
import { selectionLock } from '../../lib/locks';
import { activeWorkspace } from '../../lib/workspace';
import { postShown, postStatusOf } from '../../lib/posts';
import { showEntryPage } from '../collection-preview';
import { HealthRow, offeredFix, showElement, showEntryElement, showPage } from './parts';

/** The element a finding names, as the editor selects it: a declared part of a placement is selected as that part. */
export function measuredElement(state: ProjectState, ref: InspectionRef): ElementRef | null {
  const owner = ref.owner;
  const base: ElementRef = { owner, instancePath: [], nodeId: ref.nodeId };
  if (ref.partId && ref.partId !== 'root') {
    const tree = treeFor(state, owner);
    const node = tree && Object.hasOwn(tree.nodes, ref.nodeId) ? tree.nodes[ref.nodeId] : undefined;
    const def =
      node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    const part = def && Object.hasOwn(def.parts ?? {}, ref.partId) ? def.parts[ref.partId] : undefined;
    if (part) {
      const inPart: ElementRef = {
        owner,
        instancePath: [ref.nodeId],
        nodeId: part.nodeId,
        partId: ref.partId,
        ...(ref.itemId !== undefined ? { itemPath: [ref.itemId] } : {})
      };
      if (refExists(state, inPart)) return inPart;
    }
  }
  return refExists(state, base) ? base : null;
}

/** The same, on the page measured: null for a shared header's or footer's element that page no longer shows. */
function elementOn(state: ProjectState, pageId: string, ref: InspectionRef): ElementRef | null {
  const el = measuredElement(state, ref);
  const part = el?.owner.kind === 'shell' ? el.owner.id : null;
  if (!el || !isShellPart(part)) return el;
  const node = el.instancePath[0] ?? el.nodeId;
  if (Object.hasOwn(state.pages, pageId)) return pagesShowing(state, part, node).some((p) => p.id === pageId) ? el : null;
  const entry = previewedEntry(state, pageId);
  return !entry || collectionShowsNode(state, entry.collection.settings, part, node) ? el : null;
}

/**
 * The element each finding is on, by its row's key: as the project was when the check was asked for or when it ended,
 * whichever names it more closely, since an edit made meanwhile may or may not be in what was measured.
 */
function rowTargets(states: readonly ProjectState[], pageId: string, rows: readonly ResponsiveRow[]): Record<string, ElementRef> {
  return Object.fromEntries(
    rows.flatMap((row) => {
      const ref = row.ref;
      const els = ref ? states.flatMap((state) => elementOn(state, pageId, ref) ?? []) : [];
      const el = els.sort((a, b) => b.instancePath.length - a.instancePath.length)[0];
      return el ? [[row.key, el]] : [];
    })
  );
}

/**
 * Whether the element a row was found on (`was`) has left the page since: removed, its header or footer turned off, or,
 * for a component's part or a list's item, only the component around it left. One never resolved can't be said to have,
 * nor one that resolves further now (added while the page was being measured).
 */
function hasLeft(state: ProjectState, pageId: string, row: ResponsiveRow, was: ElementRef | undefined): boolean {
  if (!was || !row.ref) return false;
  const now = elementOn(state, pageId, row.ref);
  return !now || now.instancePath.length < was.instancePath.length;
}

/** A page the check can measure, as it is named: “the “Home” page”, “the “Spring classes” post”. */
interface Checked {
  name: string;
  noun: string;
  route: string;
  /** The collection of an entry's page. */
  collection?: { id: string; name: string };
}

/** The page with this ID, or the entry with it whose page the preview has; null once it has gone. */
export function checkedPage(state: ProjectState, id: string): Checked | null {
  if (Object.hasOwn(state.pages, id)) return { name: pageName(state, state.pages[id]), noun: 'page', route: state.pages[id].route };
  const found = previewedEntry(state, id);
  if (!found) return null;
  const { collection, entry, route } = found;
  const twin = (entryTitleCounts(collection).get(entry.title) ?? 0) > 1;
  return {
    name: `${quoted(entry.title || 'Untitled')}${twin ? ` (${route})` : ''}`,
    noun: entryNounLower(collection),
    route,
    collection: { id: collection.settings.id, name: collection.settings.name }
  };
}

/** The entry the editor shows, or else the page: a post written or previewed, and an entry its collection's layout is shown on. */
function shownTarget(s: ReturnType<typeof getState>): string | null {
  const state = s.snapshot?.state;
  const at = activeWorkspace(s);
  if (state && (at === 'write' || at === 'preview')) {
    const shown = postShown(state, at, s.post, s.postPreviewAt);
    if (shown.kind === 'page') return shown.pageId;
    if (shown.kind === 'post' && shown.ref) return shown.ref.entryId;
  } else if (!at && s.templateMode && !s.templateMode.archive && s.templateMode.entryId) return s.templateMode.entryId;
  return s.pageId;
}

/** The widths a row was found at, in words: “At phone width”, “At phone and tablet widths”, “At every width”. */
export function widthsWords(viewports: readonly ResponsiveViewport[]): string {
  if (viewports.length === RESPONSIVE_VIEWPORTS.length) return 'At every width';
  const names = RESPONSIVE_VIEWPORTS.filter((v) => viewports.includes(v)).map((v) => responsiveName(v).toLowerCase());
  return names.length === 1 ? `At ${names[0]} width` : `At ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} widths`;
}

/** What a row measured, in words: one sentence when every width measured the same, else each width's own. */
export function measuredWords(row: ResponsiveRow): string {
  const same = row.measures.every((m) => m.message === row.measures[0].message);
  if (same) return `${widthsWords(row.viewports)}: ${row.measures[0].message}`;
  return row.measures.map((m) => `${widthsWords([m.viewport])}: ${m.message}`).join(' ');
}

/**
 * Fix with AI for one finding, at the widths it was found at: asked of its page, or of the whole site for an element of
 * the shared header or footer, which a page's request can't change. An entry's page is its collection's layout, shared
 * by every entry, so what is found on one is asked of the site too, the entry's own words kept.
 */
export function responsiveHandoff(state: ProjectState, pageId: string, row: ResponsiveRow): SeoHandoff | null {
  const page = checkedPage(state, pageId);
  if (!page) return null;
  const on = `the ${page.name} ${page.noun}${page.collection ? ` at ${page.route}` : ''}`;
  const what = RESPONSIVE_KINDS[row.kind].toLowerCase();
  const quote = row.text ? ` (“${row.text.length > 80 ? `${row.text.slice(0, 79).trimEnd()}…` : row.text}”)` : '';
  const widths = row.viewports.length === 1 ? 'that width' : 'those widths';
  const found = `${what}${quote}. ${measuredWords(row)}`;
  // Text only to be looked at has no measured fault to fix.
  const ask = needsLook(row.kind) ? 'Make sure the text reads well, changing it only if it may not,' : null;
  const shell =
    row.ref?.owner.kind === 'shell' && (row.ref.owner.id === 'header' || row.ref.owner.id === 'footer') ? row.ref.owner.id : null;
  if (shell)
    return {
      mode: 'edit',
      scope: 'site',
      text: `In the site ${shell}, as ${on} shows it: ${found} ${ask ?? `Fix it so the ${shell} works`} at ${widths}`
    };
  if (page.collection)
    return {
      mode: 'edit',
      scope: 'site',
      text: `In the ${quoted(page.collection.name)} entry layout, as ${on} shows it: ${found} ${ask ?? 'Fix it so the page works'} at ${widths}, keeping the words of the ${page.noun}`
    };
  return {
    mode: 'edit',
    scope: 'page',
    pageId,
    text: `On ${on}: ${found} ${ask ?? 'Fix it so the page works'} at ${widths}`
  };
}

/** What was asked: the page, as it was named then, and the project's revision. */
type Asked = Pick<CompletedResponsiveCheck, 'workspaceKey' | 'pageId' | 'name' | 'noun' | 'revision'>;

/** The check asked for in this dialog. One that measured the page is kept in the store instead, and shown while idle. */
type Run = { status: 'idle' } | ({ status: 'running' } & Asked) | ({ status: 'failed'; result: ResponsiveCheckResult } & Asked);

/** `onListed`: what it lists may have changed, for the dialog to find the row the author left from again. */
export function ResponsiveLayout({ state, onListed }: { state: ProjectState; onListed(): void }) {
  const headId = useId();
  const pickId = useId();
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const revision = useStore((s) => s.snapshot?.revision ?? 0);
  const local = useStore((s) => !isRemoteShell(s) && !isRemoteOpening(s.snapshot?.workspaceKey));
  const shown = useStore(shownTarget);
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id));
  // The entries the preview has a page for, drafts among them, by collection.
  const groups = useMemo(() => {
    const out = new Map<string, { id: string; name: string; entries: Array<{ id: string; label: string }> }>();
    const titles = new Map<string, Map<string, number>>();
    for (const { collection, entry } of siteEntries(state)) {
      const { id, name } = collection.settings;
      if (!out.has(id)) {
        out.set(id, { id, name, entries: [] });
        titles.set(id, entryTitleCounts(collection));
      }
      const status = { drafts: 'Draft: ', scheduled: 'Scheduled: ', published: '' }[postStatusOf(entry)];
      out.get(id)!.entries.push({ id: entry.id, label: `${status}${entryPickerLabel(collection, entry, titles.get(id))}` });
    }
    return [...out.values()];
  }, [state]);
  const has = (id: string | null): id is string =>
    !!id && (Object.hasOwn(state.pages, id) || groups.some((g) => g.entries.some((e) => e.id === id)));
  const kept = useStore((s) => (s.responsiveCheck?.workspaceKey === s.snapshot?.workspaceKey ? s.responsiveCheck : null));
  const keptPage = kept?.pageId ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  // The page whose findings are listed, so Check again measures that one, wherever the author went to fix them.
  const pageId = has(picked)
    ? picked
    : has(keptPage)
      ? keptPage
      : has(shown)
        ? shown
        : Object.hasOwn(state.pages, state.site.homePageId)
          ? state.site.homePageId
          : (pages[0] ?? null);
  const [run, setRun] = useState<Run>({ status: 'idle' });
  // The check under way, called off when Project health closes or the project does: its answer is then no one's.
  const live = useRef<{ opening: string; asked: number } | null>(null);
  const asked = useRef(0);
  useEffect(
    () => () => {
      const was = live.current;
      live.current = null;
      if (was) void api.project.cancelResponsiveLayout(was.opening);
    },
    []
  );
  // Another project open in the same dialog: what was measured, or is being, is the last one's.
  useEffect(() => {
    const was = live.current;
    if (was && was.opening !== opening) {
      live.current = null;
      void api.project.cancelResponsiveLayout(was.opening);
    }
    setPicked(null);
    setRun((r) => (r.status !== 'idle' && r.workspaceKey !== opening ? { status: 'idle' } : r));
  }, [opening]);

  useEffect(onListed);

  if (!local || !pageId) return null;
  const check = async () => {
    if (!pageId) return;
    const ask = ++asked.current;
    const page = checkedPage(state, pageId);
    const at: Asked = { workspaceKey: opening, pageId, name: page?.name ?? '', noun: page?.noun ?? 'page', revision };
    live.current = { opening, asked: ask };
    setRun({ status: 'running', ...at });
    // Check again asks for this page again, wherever the editor's view goes meanwhile.
    setPicked(pageId);
    let result: ResponsiveCheckResult;
    try {
      result = await api.project.checkResponsiveLayout(opening, pageId);
    } catch (e) {
      result = { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    // A later check, a cancel, the dialog closing or another project: this answer is no one's.
    if (live.current?.asked !== ask || getState().snapshot?.workspaceKey !== opening) return;
    live.current = null;
    if (!result.ok && result.stopped) return setRun({ status: 'idle' });
    // Nothing measured at any width: said, and the last completed check is still the one listed and come back to.
    if (!result.ok || result.widths.every((w) => w.error)) return setRun({ status: 'failed', ...at, result });
    const targets = rowTargets([state, getState().snapshot?.state ?? state], pageId, responsiveRows(result.widths));
    setState({ responsiveCheck: { ...at, result, targets } });
    setRun({ status: 'idle' });
  };
  const cancel = () => {
    const was = live.current;
    live.current = null;
    if (was) void api.project.cancelResponsiveLayout(was.opening);
    setRun({ status: 'idle' });
  };
  const pageOptions = pages.map((id) => (
    <option key={id} value={id}>
      {state.pages[id].title || state.pages[id].route}
    </option>
  ));
  const running = run.status === 'running';
  const done = running ? null : (kept ?? (run.status === 'failed' ? run : null));
  // A later check that measured nothing is said above what the last completed one found.
  const failure = kept && run.status === 'failed' ? run : null;
  const failureWords = failure && {
    lead: `Couldn’t check ${checkedPage(state, failure.pageId)?.name ?? failure.name}.`,
    why: failure.result.ok ? (failure.result.widths.find((w) => w.error)?.error ?? '') : failure.result.message
  };
  const measured = done?.result.ok ? done.result : null;
  const found = measured ? responsiveRows(measured.widths) : [];
  // Problems measured, then text whose contrast couldn't be: the second is for the author to judge, and counts as none.
  const problems = found.filter((r) => !needsLook(r.kind));
  const rows = [...problems, ...found.filter((r) => needsLook(r.kind))];
  const unlisted = measured ? measured.widths.filter((w) => unlistedContrast(w) > 0) : [];
  const toLook = rows.length > problems.length || unlisted.length > 0;
  const failed = measured ? measured.widths.filter((w) => w.error) : [];
  const incomplete = !!measured?.widths.some((w) => w.checks && Object.values(w.checks).some((c) => c?.incomplete));
  // Measured before the project's latest change: it says so, and Check again measures it as it is. Each width says
  // which revision the preview served it at; with none said, the one the check was asked at.
  const served = measured ? measured.widths.flatMap((w) => (typeof w.previewRevision === 'number' ? [w.previewRevision] : [])) : [];
  const stale = !!done && (served.length ? served.some((r) => r !== revision) : done.revision !== revision);
  // The page checked, gone since: its findings are kept for reference, with nowhere to go.
  const checked = done ? checkedPage(state, done.pageId) : null;
  const gone = !!done && !checked;

  /** Show a finding's element at the width it was found at, on the page measured. */
  const show = async (row: ResponsiveRow) => {
    if (!done) return;
    // An entry's page opens in place of the writer: what is being written is saved first, or stays open and says why.
    const dialog = getState().modal;
    const latest = asked.current;
    if (!Object.hasOwn(state.pages, done.pageId)) {
      if (!(await saveOpenPost())) return toast(OPEN_ENTRY_NOT_SAVED, 'error');
      // The dialog closed, or the page checked again, meanwhile: this jump is no longer wanted.
      if (getState().modal !== dialog || asked.current !== latest) return;
    }
    const now = getState().snapshot;
    if (now?.workspaceKey !== done.workspaceKey) return;
    const at = checkedPage(now.state, done.pageId);
    if (!at) return;
    const width = responsiveWidth(row.viewports[0]);
    const el = row.ref && !hasLeft(now.state, done.pageId, row, kept?.targets[row.key]) ? measuredElement(now.state, row.ref) : null;
    // Found at one small size on an element the author can style: shown as choosing that size shows it, with that size
    // styled alone, so a repair made there leaves the desktop as it was (#6975). Anything else only changes the width.
    const preset = findingPreset(row, !!el && !contentMode(now) && !now.readOnly && !selectionLock(now.state, el));
    if (!preset) setViewport(width);
    // A container width being edited on the element shown stays, also where opening its layout selects it again.
    const was = getState();
    const keptScope =
      el && was.selection && refKey(was.selection) === refKey(el) && isContainerScope(was.styleScope) ? was.styleScope : null;
    // An entry's page: its collection's layout on that entry, or, with no element to select or the design locked, the
    // page as visitors see it.
    if (at.collection && (!el || contentMode(now))) {
      setState({ modal: null });
      return void showEntryPage(at.collection.id, done.pageId, width);
    }
    if (!el) return showPage(done.pageId);
    // A shared header's or footer's element is shown on the page it was measured on.
    if (!at.collection && el.owner.kind === 'shell' && getState().pageId !== done.pageId) selectPage(done.pageId, null);
    // One card's part opens on that card alone ("This card"), as a jump to its own styles does.
    if (el.itemPath?.length && el.instancePath.length)
      requestItemReach(itemReachKey(el.owner, el.instancePath[el.instancePath.length - 1], el.itemPath[0]));
    if (at.collection) showEntryElement(el, at.collection.id, done.pageId);
    else showElement(el);
    if (!preset) return;
    // Chosen once the element is: selecting another starts a container width or Desktop alone back at All sizes, and
    // the size is then styled alone, as choosing it there does. A jump that went nowhere only changes the width.
    const landed = getState().selection;
    if (!landed || refKey(landed) !== refKey(el)) return setViewport(width);
    if (keptScope && getState().styleScope !== keptScope) setState({ styleScope: keptScope });
    previewSize(preset, { revealSelection: false });
  };
  // What the live region says once a check ends: found, clean, or not all measured.
  const said = failureWords
    ? `${failureWords.lead} ${failureWords.why}`
    : !done
      ? ''
      : !done.result.ok
        ? `Couldn’t check the page. ${done.result.message}`
        : failed.length === measured!.widths.length
          ? 'Couldn’t measure the page at any width.'
          : `${problems.length ? `${problems.length} layout ${problems.length === 1 ? 'problem' : 'problems'} found` : `No layout problems found${incomplete ? ' in what this check covered' : ''}`}${failed.length ? `, and ${failed.length === 1 ? 'one width' : `${failed.length} widths`} couldn’t be measured` : ''}.${toLook ? ' Some text’s contrast couldn’t be measured, so check it by eye.' : ''}`;

  return (
    <section
      className="health-group responsive-layout quiet"
      aria-labelledby={headId}
      data-group="responsive"
      data-testid="health-responsive"
    >
      <div className="health-group-head">
        <h3 id={headId} tabIndex={-1}>
          Responsive layout {measured && problems.length > 0 && <span className="health-count">{problems.length}</span>}
        </h3>
      </div>
      <p className="health-note">
        <Info aria-hidden="true" />{' '}
        <span>
          Measures a page at phone, tablet and desktop widths for content past the edge of the screen, text cut off, controls too small to
          tap, text too close to its background, and pictures that don’t load. It runs only when you ask.
        </span>
      </p>
      <div className="responsive-actions" role="group" aria-labelledby={headId}>
        <label className="sr-only" htmlFor={pickId}>
          Page to check
        </label>
        <select id={pickId} className="select sm" value={pageId} disabled={running} onChange={(e) => setPicked(e.currentTarget.value)}>
          {groups.length ? <optgroup label="Pages">{pageOptions}</optgroup> : pageOptions}
          {groups.map((g) => (
            <optgroup key={g.id} label={g.name}>
              {g.entries.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {running ? (
          <>
            <button className="btn btn-sm running" aria-disabled="true" onClick={() => {}}>
              <Spinner decorative />
              Checking…
            </button>
            <button className="btn btn-sm btn-ghost" onClick={cancel}>
              Cancel
            </button>
          </>
        ) : (
          <button className="btn btn-sm" onClick={() => void check()}>
            {done?.pageId === pageId ? 'Check again' : 'Check responsive layout'}
          </button>
        )}
      </div>
      <p className="sr-only" role="status">
        {running ? 'Checking the page at phone, tablet and desktop widths.' : said}
      </p>
      {failureWords && (
        <ul className="health-list">
          <HealthRow tone="warn" icon={<TriangleAlert />}>
            <strong>{failureWords.lead}</strong> {failureWords.why}
          </HealthRow>
        </ul>
      )}
      {done && (
        <>
          <p className={`health-note${stale || gone ? ' stale' : ''}`}>
            <Info aria-hidden="true" />{' '}
            <span>
              {gone
                ? done.noun === 'page'
                  ? `The ${done.name} page this check measured has since been deleted.`
                  : `The ${done.name} ${done.noun} this check measured no longer has a page on the site.`
                : `Checked the ${checked!.name} ${checked!.noun}.${stale ? ' The project has changed since, so check again to measure it as it is now.' : ''}`}
            </span>
          </p>
          <ul className="health-list">
            {!done.result.ok ? (
              <HealthRow tone="warn" icon={<TriangleAlert />}>
                <strong>Couldn’t check {checked?.name ?? done.name}.</strong> {done.result.message}
              </HealthRow>
            ) : (
              <>
                {rows.map((row) => {
                  // Its element gone since the check: only the page is left to go to, and nothing to ask the AI to fix.
                  const removed = hasLeft(state, done.pageId, row, kept?.targets[row.key]);
                  const there = !removed && !!row.ref && !!measuredElement(state, row.ref);
                  const fix = removed ? null : offeredFix(offersAi, role, () => responsiveHandoff(state, done.pageId, row));
                  return (
                    <HealthRow
                      key={row.key}
                      item={`responsive:${done.pageId}:${row.key}`}
                      tone={needsLook(row.kind) ? 'quiet' : 'warn'}
                      icon={needsLook(row.kind) ? <Eye /> : <TriangleAlert />}
                      actions={
                        gone ? undefined : (
                          <>
                            <button className="btn btn-sm" onClick={() => void show(row)}>
                              {there ? 'Show on page' : 'Open page'}
                            </button>
                            {fix && (
                              <AiHandoffButton
                                label={needsLook(row.kind) ? 'Review with AI' : 'Fix with AI'}
                                request={() => responsiveHandoff(getState().snapshot?.state ?? state, done.pageId, row)}
                              />
                            )}
                          </>
                        )
                      }
                    >
                      <strong>{RESPONSIVE_KINDS[row.kind]}</strong>
                      {row.text && <> “{row.text}”</>}
                      {row.count && row.count > 1 ? ` (${row.count} places)` : ''}
                      <span className="health-hint">{measuredWords(row)}</span>
                      {removed && !gone && <span className="health-hint">This element is no longer on the page.</span>}
                    </HealthRow>
                  );
                })}
                {unlisted.map((w) => (
                  <HealthRow key={`unlisted-${w.viewport}`} tone="quiet" icon={<Eye />}>
                    <strong>More text to check at {responsiveName(w.viewport).toLowerCase()} width.</strong> The contrast of{' '}
                    {unlistedContrast(w)} more {unlistedContrast(w) === 1 ? 'piece' : 'pieces'} of text couldn’t be measured, more than one
                    check lists.
                  </HealthRow>
                ))}
                {failed.map((w) => (
                  <HealthRow key={`failed-${w.viewport}`} tone="warn" icon={<TriangleAlert />}>
                    <strong>Couldn’t measure at {responsiveName(w.viewport).toLowerCase()} width.</strong> {w.error}
                  </HealthRow>
                ))}
                {rows.length === 0 && failed.length === 0 && !toLook && (
                  <HealthRow tone="quiet" icon={incomplete ? <Info /> : <CircleCheck />}>
                    {incomplete
                      ? 'No layout problems found in what this check covered.'
                      : 'No layout problems found at phone, tablet or desktop width.'}
                  </HealthRow>
                )}
              </>
            )}
          </ul>
          {incomplete && (
            <p className="health-note">
              <Info aria-hidden="true" /> <span>The page has more to measure than one check covers, so some elements weren’t checked.</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}
