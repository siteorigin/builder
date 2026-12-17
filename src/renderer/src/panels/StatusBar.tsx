import './StatusBar.css';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Component,
  Ellipsis,
  Handshake,
  Lock,
  Pencil,
  SquareDashed,
  SquarePen,
  TriangleAlert,
  Wrench
} from 'lucide-react';
import { Tooltip } from '../components/Tooltip';
import { selectSlot, setState, useStore } from '../store';
import { refKey } from '@shared/types';
import { breadcrumb, slotTargetPath, type Crumb } from '@shared/breadcrumb';
import { inDefinition } from '@shared/model';
import { slotTargetHolds } from '@shared/slot-target';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { pageCanvasCovered } from '../lib/asset-view';
import { groupCount, liveGroup } from '../lib/actions';
import { PostReadStatus } from './PostReadStatus';
import { KeptTextStatus } from './KeptTextStatus';
import { CanvasBranchStatus } from './CanvasBranchStatus';
import { PageRoomStatus } from './PageRoomStatus';
import { healthDiagnostics, statusTallies } from '../lib/sample-review';
import { HeldStyle } from './StylePaste';
import { useMenu, type MenuItem } from '../components/ui';
import { plural, runtimeInfo, useHealthAnnouncement } from './health/status';
import { showWelcomeNote, useHasWelcome } from '../components/HandoverCard';

/** The class a crumb's button takes: the component being edited everywhere, a placed component, one made in this project. */
const crumbClass = (c: Crumb & { def?: boolean }) =>
  [c.def && 'def', c.component && 'component', c.component === 'custom' && 'custom'].filter(Boolean).join(' ') || undefined;

/**
 * Of the path after its first item, how many of the last items fit beside the first and the `…` button in `room`
 * pixels; every one of them (`Infinity`) when the whole path fits unfolded. `widths` are the items' natural widths in
 * order, `more` the `…` button's and `gap` the space between items. The selection's parent folds last, and only when
 * the selection alone fits beside the first item; when nothing fits, the path folds to the selection if the ancestors
 * that would fold are wider than the `…` button, and the stylesheet's ellipses take the rest.
 */
export function pathFit(widths: number[], more: number, gap: number, room: number): number {
  const span = (ws: number[]) => ws.reduce((a, b) => a + b, 0) + gap * Math.max(0, ws.length - 1);
  const folded = (keep: number) => span([widths[0], more, ...widths.slice(-keep)]);
  // A hair of slack, for widths the browser rounds differently from their sum.
  const fits = (w: number) => w <= room + 0.05;
  if (fits(span(widths))) return Infinity;
  for (let keep = widths.length - 2; keep >= 1; keep--) if (fits(folded(keep))) return keep;
  // Nothing fits. The ancestors shrink and the `…` button does not, so fold to the selection only when the ancestors it
  // holds are wider than the button itself: a short parent squeezes better than the button that would replace it, and
  // a long run of ancestors is better reached through the menu than drawn on top of each other.
  return widths.length > 2 && span(widths) - folded(1) >= more ? 1 : Infinity;
}

/** The most width the selection's item counts for when the path decides what to fold (StatusBar.css). */
const CRUMB_CAP = 360;

/**
 * The selected element's path (#4075). Every item shows while the path fits the room the status bar gives it; when it
 * does not, the items after the first fold into one `…` menu from the top down, so the first item and the selection's
 * own end of the path stay. A hidden copy of the whole path measures each item as it would draw, and the fold follows
 * the window, the side panels and the names as they change.
 */
function SelectionPath({ crumbs, count }: { crumbs: Array<Crumb & { def?: boolean }>; count: string | null }) {
  const menu = useMenu();
  /** The parent elements the open menu offers, as of this render, and the path it was opened from. */
  const parentRows = useRef<MenuItem[]>([]);
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLOListElement>(null);
  /** The path's item that last had focus, so focus can follow it into the `…` button when it folds away. */
  const focused = useRef<HTMLElement | null>(null);
  const [fit, setFit] = useState(Infinity);
  const measure = useCallback(() => {
    const nav = navRef.current;
    const list = measureRef.current;
    if (!nav || !list) return;
    const [more, ...items] = [...list.children].map((el) => el.getBoundingClientRect().width);
    // The count of layers selected together shares the path's room.
    const tally = nav.querySelector<HTMLElement>(':scope > .crumbs-count');
    const style = tally && getComputedStyle(tally);
    const taken = tally && style ? tally.getBoundingClientRect().width + parseFloat(style.marginLeft) + parseFloat(style.marginRight) : 0;
    const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
    const room = nav.getBoundingClientRect().width - taken;
    const keep = pathFit(items, more, gap, room);
    // The fold is decided with the selection's item at its capped measure, so one long excerpt never folds ancestors
    // away; whatever room the kept items then leave is the selection's to fill, so it is cut only where the bar ends.
    const n = items.length;
    const before = keep === Infinity || n <= 2 ? items.slice(0, -1) : [items[0], more, ...items.slice(n - keep, -1)];
    const used = before.reduce((a, b) => a + b, 0) + gap * before.length;
    nav.style.setProperty('--crumb-room', `${Math.max(CRUMB_CAP, Math.floor(room - used))}px`);
    setFit(keep);
  }, []);
  // A path of two has nothing to fold.
  const keep = crumbs.length > 2 ? Math.max(1, Math.min(fit, crumbs.length - 1)) : crumbs.length - 1;
  const hidden = crumbs.slice(1, crumbs.length - keep);
  const shown = hidden.length ? [crumbs[0], null, ...crumbs.slice(-keep)] : crumbs;
  // The selection's own item says its excerpt unshortened, so the room the bar has decides where it is cut (the room
  // the kept items leave it, measure above); the ancestors, which give way first, keep the short names Layers' rows show.
  const named = (c: Crumb, i: number) => (i === crumbs.length - 1 ? (c.long ?? c.label) : c.label);
  // What each item selects as well as how it draws: a new selection whose names match the old still renews the buttons.
  const pathKey = crumbs.map((c, i) => `${c.ref ? refKey(c.ref) : ''}\u0000${named(c, i)}\u0000${crumbClass(c) ?? ''}`).join('\u0001');
  // Measured before the browser paints, so a new selection never shows a frame folded for the old one.
  useLayoutEffect(measure, [measure, pathKey, count]);
  // The window, a side panel, the count beside the path or a font that loads late (which can change one name's width
  // and not the whole path's) changes the room or the widths.
  useEffect(() => {
    const nav = navRef.current;
    if (typeof ResizeObserver === 'undefined' || !nav || !measureRef.current) return;
    const observer = new ResizeObserver(() => measure());
    for (const el of [nav, ...measureRef.current.children, nav.querySelector(':scope > .crumbs-count')]) if (el) observer.observe(el);
    return () => observer.disconnect();
  }, [measure, pathKey, count]);
  /** Where focus goes from the path when what had it is gone: the `…` button, else the selection's own item. */
  const pathFocus = () =>
    navRef.current?.querySelector<HTMLElement>(':scope > ol:not(.crumbs-measure) button.more') ??
    navRef.current?.querySelector<HTMLElement>('[aria-current]') ??
    null;
  const folded = hidden.length;
  const lastPath = useRef(pathKey);
  useLayoutEffect(() => {
    const samePath = lastPath.current === pathKey;
    lastPath.current = pathKey;
    const was = focused.current;
    if (!was || was.isConnected) return;
    // Gone either way: a later fold must not take focus back for it.
    focused.current = null;
    // A focused item that folded away (the path itself unchanged) hands focus to the `…` button that now holds it,
    // never to the page's body. A new selection's path is select()'s to focus, or whatever chose it.
    const active = document.activeElement;
    if (samePath && (!active || active === document.body)) pathFocus()?.focus();
  }, [folded, pathKey]);
  // Selecting a crumb can shorten the path under the focused button: keep focus on the path's current item,
  // or, when the page itself was chosen and the path is gone, on the page preview.
  const select = (c: Crumb) => {
    const nav = navRef.current;
    // A slot on the way is picked for Insert, as its row in Layers is; anything else is selected.
    if (c.target) selectSlot({ ...c.target });
    else setState({ selection: c.ref });
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!nav || !(nav.contains(active) || !active || active === document.body)) return;
      (nav.querySelector<HTMLElement>('[aria-current]') ?? document.querySelector<HTMLElement>('main.canvas'))?.focus();
    });
  };
  // The open parent-elements menu reads this each render, so it offers the path as it is now, never an element an
  // edit has since moved or removed; when the path no longer needs the menu, its button goes and the menu closes.
  parentRows.current = hidden.map((h, i): MenuItem => ({
    id: h.ref ? refKey(h.ref) : String(i),
    label: h.label,
    icon: h.component ? <Component /> : isSlotCrumb(h) ? <SquareDashed /> : undefined,
    hint: h.component === 'custom' ? 'Custom' : undefined,
    onSelect: () => select(h)
  }));
  return (
    <>
      <nav
        className="crumbs grow"
        // A path ending at a slot picked for Insert leads to where the next thing goes, not to a selection.
        aria-label={crumbs[crumbs.length - 1]?.target ? 'Where Insert adds' : 'Selected element'}
        ref={navRef}
        onFocus={(e) => (focused.current = e.target as HTMLElement)}
        // Focus moved on (a click elsewhere, a Tab out) rather than its item folding away.
        onBlur={(e) => {
          if ((e.target as HTMLElement).isConnected && !e.currentTarget.contains(e.relatedTarget as Node | null)) focused.current = null;
        }}
      >
        <ol>
          {shown.map((c, i) => (
            // Keyed by what each item selects, so the overflow button is never reused as a crumb.
            <li key={c ? (c.ref ? refKey(c.ref) : 'start') : 'more'}>
              {i > 0 && <ChevronRight aria-hidden="true" />}
              {c ? (
                <Tooltip side="top" label={c.full}>
                  <button
                    className={crumbClass(c)}
                    aria-current={i === shown.length - 1 ? 'location' : undefined}
                    aria-label={c.full !== c.label ? c.full : undefined}
                    onClick={() => select(c)}
                  >
                    {/* A placed component's boundary, plum when it was made in this project; a place for content
                        its dashed square, as in Layers (#6066). */}
                    {c.component && <Component className="crumb-mark" aria-hidden="true" />}
                    {isSlotCrumb(c) && <SquareDashed className="crumb-mark" aria-hidden="true" />}
                    {i === shown.length - 1 ? named(c, crumbs.length - 1) : c.label}
                  </button>
                </Tooltip>
              ) : (
                <Tooltip side="top" label={hidden.map((h) => h.label).join(' › ')}>
                  <button
                    className="more"
                    {...menu.triggerProps()}
                    aria-label={`${hidden.length} more parent elements`}
                    onClick={(e) =>
                      // The path can unfold under the open menu and take this button with it: focus then returns to the
                      // selection's own item.
                      menu.openAt(e.currentTarget, () => parentRows.current, 'Parent elements', { returnTo: pathFocus })
                    }
                  >
                    <Ellipsis />
                  </button>
                </Tooltip>
              )}
            </li>
          ))}
        </ol>
        {/* The whole path as it would draw unfolded, out of sight, of the pointer and of assistive tech: the `…` button
            first, then each item, so each can be measured whatever the fold. */}
        <ol className="crumbs-measure" ref={measureRef} aria-hidden="true" inert>
          <li>
            <ChevronRight />
            <button className="more" tabIndex={-1}>
              <Ellipsis />
            </button>
          </li>
          {crumbs.map((c, i) => (
            <li key={i}>
              {i > 0 && <ChevronRight />}
              <button
                className={[crumbClass(c), i === crumbs.length - 1 && 'current'].filter(Boolean).join(' ') || undefined}
                tabIndex={-1}
              >
                {c.component && <Component className="crumb-mark" />}
                {isSlotCrumb(c) && <SquareDashed className="crumb-mark" />}
                {named(c, i)}
              </button>
            </li>
          ))}
        </ol>
        {count && <span className="crumbs-count">{count} selected</span>}
      </nav>
      {menu.node}
    </>
  );
}

/** A slot in the path, picked for Insert or selected by its empty box on the page: marked as Layers marks it (#6066). */
const isSlotCrumb = (c: Crumb) => !!c.target || c.ref?.slot !== undefined;

export function StatusBar() {
  const snap = useStore((s) => s.snapshot);
  const runtime = useStore((s) => s.runtime);
  const selection = useStore((s) => s.selection);
  const layerSet = useStore((s) => s.layerSet);
  // A slot picked in Layers for Insert has a path too, ending at the slot (#6066).
  const slotTarget = useStore((s) => s.slotTarget);
  const pageId = useStore((s) => s.pageId);
  const dev = useStore((s) => !!s.settings?.developerMode);
  // Development theme folders named at launch (#3781): said in the bar for as long as they are loaded.
  const devThemeDirs = useStore((s) => s.packs.devDirs);
  const pageIssue = useStore((s) => s.previewIssue);
  const stylesOpen = useStore((s) => s.rightTab === 'styles' && s.dockOpen);
  const definitionMode = useStore((s) => s.definitionMode);
  // The post writer or the SEO view covers the canvas, or Assets is widened over it: no path leads to what is selected
  // under it (#578, #700, #5228).
  const covered = useStore(pageCanvasCovered);
  const frameReady = useStore((s) => s.frameReady);
  // The toolbar says when a conflict appears or clears.
  const announce = useHealthAnnouncement(() => true, undefined, true);
  // The preview's button becomes text once it recovers: if it had focus, the Project health count takes it.
  const previewHadFocus = useRef(false);
  const problemsRef = useRef<HTMLButtonElement>(null);
  const previewActionable = useStore(
    (s) => !s.openingPage && ['broken', 'stopped', 'unavailable'].includes(runtimeInfo(s.runtime, s.previewIssue, s.frameReady).phase)
  );
  // While the canvas outlines the project's first page, the preview's line says it is starting, then its page opening.
  const openingPage = useStore((s) => s.openingPage);
  // The page as it last rendered stands in for it instead (#1766): the line says the preview is starting until it takes
  // over, as the canvas's progress over the picture does (#4403).
  const keptPageShown = useStore((s) => s.keptPageShown);
  // The project's findings with the starter's sample contact details not kept on purpose, as Project health lists them.
  const diagnostics = useStore((s) => healthDiagnostics(s.snapshot?.state, s.snapshot?.diagnostics, s.keptSamples));
  // A handed-over project's welcome note (#2406, #5930), one click away for as long as the project has one.
  const welcome = useHasWelcome();
  useLayoutEffect(() => {
    if (previewActionable || !previewHadFocus.current) return;
    previewHadFocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) problemsRef.current?.focus();
  }, [previewActionable]);
  if (!snap) return null;
  // Problems = document errors plus file conflicts and a failed save, so this never says "No problems" while the toolbar
  // shows either.
  // The project's diagnostics already list each conflict (code CONFLICT); count each one once.
  // The project's first page on its way: a start, never a pause, and the page opening once the preview is running (#3767).
  const info = runtimeInfo(runtime, pageIssue, frameReady);
  // With the page as it last rendered in its place, the preview is starting until the page takes over (#1766).
  // A new project's website tools being set up under its starter's page (#3832) say so.
  const { dot, label, broken, phase } = openingPage
    ? {
        ...info,
        dot: 'busy',
        label:
          info.phase === 'opening' && !keptPageShown ? 'Opening page' : runtime.state === 'preparing' ? info.label : 'Starting preview',
        phase: 'starting' as const
      }
    : info;
  const errors =
    diagnostics.filter((d) => d.severity === 'error' && d.code !== 'CONFLICT').length +
    snap.conflicts.length +
    (broken ? 1 : 0) +
    (snap.saveFailure ? 1 : 0);
  // The placeholders a starter came with are the author's to replace before the site goes out, not a fault (#3763):
  // one calm "Review before publishing" after the warnings, in neutral ink and with no count, so a brand-new site never
  // opens under warning triangles and a real warning keeps the colour to itself. Project health has the counts.
  const tallies = statusTallies(diagnostics, snap);
  const review = tallies.review;
  // A cloud drive's conflict copy (#3836) is the author's to settle, so it counts with the warnings Project health lists it under.
  const warnings = tallies.warnings + (snap.cloudCopies?.length ?? 0);
  // While editing a component everywhere, the path starts at the component (plum), never at a page: its
  // overview, then the design's own layers down to the selection.
  const def = definitionMode && !covered ? snap.state.components[definitionMode.definitionId] : undefined;
  const crumbs: Array<Crumb & { def?: boolean }> = def
    ? selection && inDefinition(selection, def.id)
      ? breadcrumb(snap.state, selection).map((c, i) => (i ? c : { ...c, def: true }))
      : [{ label: def.name, full: def.name, ref: null, def: true }]
    : selection && !stylesOpen && !covered
      ? breadcrumb(snap.state, selection)
      : !selection && slotTarget && !stylesOpen && !covered && slotTargetHolds(snap.state, slotTarget)
        ? slotTargetPath(snap.state, slotTarget)
        : [];
  // Several layers selected together in Layers: the path is the selection's, and the count says the rest come too.
  const picked = crumbs.length ? liveGroup({ snapshot: snap, selection, layerSet, pageId, definitionMode }) : null;
  const openHealth = () => setState({ modal: { kind: 'health' } });
  // A working or starting preview is only reported; one that failed, stopped or can't run leads to what to do about it.
  const actionable = phase === 'broken' || phase === 'stopped' || phase === 'unavailable';
  return (
    <footer className="status-bar">
      {actionable ? (
        <Tooltip side="top" state="Open Project health">
          <button
            className={`row preview-status${broken ? ' error' : ''}`}
            onClick={openHealth}
            onFocus={() => (previewHadFocus.current = true)}
            onBlur={() => (previewHadFocus.current = false)}
          >
            {broken ? <CircleAlert aria-hidden="true" /> : <span className={`status-dot ${dot}`} aria-hidden="true" />}
            {label}
            <ChevronRight className="go" aria-hidden="true" />
          </button>
        </Tooltip>
      ) : (
        <span className="row preview-status">
          <span className={`status-dot ${dot}`} aria-hidden="true" />
          {label}
        </span>
      )}
      <KeptTextStatus />
      <PostReadStatus />
      {snap.readOnly && (
        <>
          <span className="status-sep" aria-hidden="true" />
          {isRemoteOpening(snap.workspaceKey) || snap.readOnly.copyOnly ? (
            // The host's project in a live session (#766), or a copy editor's the author views it as (#5206): its health is
            // the host's; the reason is all there is to say.
            // A copy editor (#1318) edits its words and pictures, unless editing is paused.
            <Tooltip side="top" state={snap.readOnly.reason}>
              <span className="read-only">
                {snap.readOnly.copyOnly && !snap.readOnly.copyOnly.paused ? (
                  <>
                    <Pencil aria-hidden="true" />
                    Copy editing
                  </>
                ) : (
                  <>
                    <Lock aria-hidden="true" />
                    Read-only
                  </>
                )}
              </span>
            </Tooltip>
          ) : (
            <Tooltip side="top" state={`${snap.readOnly.reason} Open Project health for what you can do.`}>
              <button className="read-only" onClick={openHealth}>
                <Lock aria-hidden="true" />
                Read-only
                <ChevronRight className="go" aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </>
      )}
      {/* The forked conversation's design the canvas shows (#5406), said with the chat closed too. */}
      <CanvasBranchStatus />
      {devThemeDirs.length > 0 && (
        <>
          <span className="status-sep" aria-hidden="true" />
          <Tooltip
            side="top"
            state={`Development themes are read from ${devThemeDirs.join(', ')}. A release there takes the place of the app’s own release with its ID, never of a theme installed in Settings. Open App settings › Themes to reload them.`}
          >
            <button className="dev-themes" onClick={() => setState({ modal: { kind: 'settings', tab: 'themes' } })}>
              <Wrench aria-hidden="true" />
              Development themes
              <ChevronRight className="go" aria-hidden="true" />
            </button>
          </Tooltip>
        </>
      )}
      {crumbs.length > 0 && <span className="status-sep" aria-hidden="true" />}
      {crumbs.length > 0 ? (
        <SelectionPath crumbs={crumbs} count={picked ? groupCount(picked) : null} />
      ) : (
        <span className="grow" aria-hidden="true" />
      )}
      <HeldStyle />
      {/* Hide sidebar and fit page (#6781), beside the path that keeps the selection's branch in view while the list is away. */}
      <PageRoomStatus />
      {/* The note this project was handed over with (#5930): read again where the client is, without a settings path to
          remember. A live session's guest has the host's project, whose note is the host's. */}
      {welcome && !isRemoteOpening(snap.workspaceKey) && (
        <Tooltip side="top" state="Read the note left with this project">
          <button className="welcome-note" onClick={showWelcomeNote}>
            <Handshake aria-hidden="true" />
            Welcome note
          </button>
        </Tooltip>
      )}
      {/* Each severity keeps its own glyph and words, so both can be picked out at a glance; red rests only on problems. */}
      <Tooltip side="top" label="Project health" state="Open Project health to check this project for problems">
        <button ref={problemsRef} className={`problems${errors ? ' error' : warnings ? ' warn' : ''}`} onClick={openHealth}>
          {errors > 0 && (
            <span className="tally error">
              <CircleAlert aria-hidden="true" />
              {plural(errors, 'problem')}
            </span>
          )}
          {errors > 0 && warnings > 0 && <span className="sr-only">, </span>}
          {warnings > 0 && (
            <span className="tally warn">
              <TriangleAlert aria-hidden="true" />
              {plural(warnings, 'warning')}
            </span>
          )}
          {(errors > 0 || warnings > 0) && review && <span className="sr-only">, </span>}
          {review && (
            <span className="tally sample">
              <SquarePen aria-hidden="true" />
              Review before publishing
            </span>
          )}
          {!errors && !warnings && !review && (
            <span className="tally ok">
              <CircleCheck aria-hidden="true" />
              No problems
            </span>
          )}
          <ChevronRight className="go" aria-hidden="true" />
        </button>
      </Tooltip>
      <span className="sr-only" role="status">
        {announce}
      </span>
      {dev && (
        <Tooltip side="top" label="Document revision">
          <span className="faint">rev {snap.revision}</span>
        </Tooltip>
      )}
    </footer>
  );
}

export { HealthModal } from './health/HealthModal';
