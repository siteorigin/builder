/**
 * The Components tab (#3469): every component the site has or can use, in one place. The author's own (with their
 * copies nested under the original), the shared header and footer, the personal library, and the active theme's whole
 * catalogue last, each card with its picture, its name on a line of its own, and under it how far it reaches with at
 * most one badge. Each group's heading stays in view as its cards scroll under it, with how many it shows. Choosing a card (a click, or
 * Enter on it) opens it (#3470, lib/component-open): the author's own in Component Studio, the shared header and footer
 * where a page shows them, a theme component on its own over the canvas, read-only; a saved one is only chosen. The
 * arrow keys choose a card without opening it. The card chosen stays drawn pressed beside what it opened. One of the
 * author's own designs (the header and footer's own copies among them) also offers Edit with AI (#3471), which opens it
 * in Component Studio with the chat ready for the request. Copy (#3473), from the card, its menu or ⌘C, copies its
 * component for a Paste on any page, or asks which to copy when the author has a version of their own of a theme's:
 * the tab's foot says what is copied, and how to paste it, while the app holds it. A card's actions show on hover, focus
 * and selection, in room the card's name gives up for them, never over its words.
 *
 * A site-builder library, not Storybook: no prop tables, docs or stories. Hidden in Content mode. A live session's
 * viewer and collaborator browse it read-only (#3472): each project component sketched (the host's thumbnails are
 * drawn on the host's computer), the theme's from this computer's own copy of its pack, where each is used, and a way
 * to each placement on the host's pages; nothing that makes or changes a definition (definitionActionsOffered).
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode
} from 'react';
import {
  ArrowDown,
  ArrowUpCircle,
  BookmarkPlus,
  ChevronRight,
  ClipboardCopy,
  Code,
  Component,
  Copy,
  CornerDownRight,
  Download,
  Ellipsis,
  Eye,
  FileCode2,
  FileText,
  Info,
  LayoutTemplate,
  Library,
  PanelBottom,
  PanelTop,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  SquareDashed,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme, findSiteTheme } from '@catalogue/index';
import { definitionPack } from '@engine/install';
import { placesOf } from '@engine/tree';
import { dependentsOf } from '@engine/definitions';
import { versionIndex } from '@shared/component-lineage';
import { createComponentTarget } from '@shared/model';
import { api, commitOps, getState, setState, toast, undoAction, useStore, type State } from '../store';
import { copiedHere, copyComponent } from '../lib/clipboard';
import { useMenu, type MenuItem } from '../components/ui';
import { componentLibrary, type InstalledEntry, type LibraryEntry, type SavedEntry } from '../lib/component-library';
import {
  badgeOf,
  cardCopy,
  componentsFilters,
  componentsKinds,
  componentsView,
  definitionActionsOffered,
  editedNote,
  reachLine,
  themeNote,
  type CardCopy,
  type ComponentsFilter,
  type ComponentsGroup,
  type ComponentsSection
} from '../lib/components-view';
import { canDuplicate } from '../lib/duplicate-component';
import {
  carriesAcross,
  exportComponentFile,
  exportSavedFile,
  importComponentFile,
  insertSaved,
  insertSavedAt,
  removeFromLibrary,
  saveToLibrary,
  updateInLibrary
} from '../lib/saved-components';
import type { SavedComponent } from '@shared/api';
import { addWithNotice } from '../lib/insert-notice';
import { beginInsertDrag, watchPress, type InsertDrag } from '../lib/insert-drag';
import { codeParents, overviewPlaces, showOverviewPlace, type OverviewPlace } from '../lib/component-overview';
import { askAiAboutComponent, currentOwner, insert, liveGroup, openComponentStudio } from '../lib/actions';
import { editWithAiOffered, shellRole } from '../lib/remote-session';
import { useSavedLibrary } from '../lib/use-saved-library';
import { closeComponentPreview, componentPreviewShown, openComponentEntry, pickedEntry } from '../lib/component-open';
import { structuralLockWhy } from '../lib/locks';
import { aiFeaturesOn, aiUnconnected, NO_PROVIDER_NOTE } from '../lib/ai-features';
import { ComponentThumb, SavedComponentThumb } from '../components/ComponentThumb';
import { usePackPreview } from '../components/PackPreview';
import { Tooltip } from '../components/Tooltip';
import { shortcutLabel } from '../lib/shortcut-keys';
import { otherReleaseSections } from '../lib/other-release-sections';
import { DesignSketch } from './InsertPanel';
import './ComponentsPanel.css';

/** A theme component's picture: its pack's preview, as Insert shows its sections, or its design sketched while there is none. */
function PackThumb({ def, st }: { def: ComponentDefinition; st: ProjectState }) {
  const pack = definitionPack(st, def);
  const file = findTheme(pack)?.previews?.[def.componentId]?.default;
  const url = usePackPreview(file ? pack : undefined, file);
  const [broken, setBroken] = useState<string | null>(null);
  const shot = url && url !== broken ? url : null;
  return (
    <span
      className="insert-lib-thumb component-thumb"
      aria-hidden="true"
      data-pack-preview={file ? pack : undefined}
      data-thumb={shot ? 'ready' : file ? 'pending' : 'none'}
    >
      {shot ? (
        <img className="insert-shot" src={shot} alt="" draggable={false} onError={() => setBroken(shot)} />
      ) : (
        <DesignSketch def={def} st={st} />
      )}
    </span>
  );
}

/**
 * A card's picture: a project component's thumbnail, the theme's preview for one of the theme's, or a saved one's. A
 * live session's guest sketches the project's own: their thumbnails are drawn by the host's preview, which has none to share.
 */
function CardThumb({ entry, st, active, guest }: { entry: LibraryEntry; st: ProjectState; active: boolean; guest: boolean }) {
  if (entry.source === 'saved')
    return (
      <SavedComponentThumb
        id={entry.saved.id}
        thumb={entry.saved.thumb}
        active={active}
        fallback={
          <span className="saved-blank">
            <Library />
          </span>
        }
      />
    );
  if (entry.def.owner === 'project' && guest)
    return (
      <span className="insert-lib-thumb component-thumb" aria-hidden="true" data-definition-id={entry.def.id} data-thumb="sketch">
        <DesignSketch def={entry.def} st={st} />
      </span>
    );
  if (entry.def.owner === 'project')
    return <ComponentThumb definitionId={entry.def.id} active={active} fallback={<DesignSketch def={entry.def} st={st} />} />;
  return <PackThumb def={entry.def} st={st} />;
}

/** What going to a place does, as its row's tooltip says it: a page or the shared header or footer shows it on a page. */
const placeAction = (p: OverviewPlace) =>
  p.owner.kind === 'page' || p.owner.kind === 'shell'
    ? 'View on page'
    : p.owner.kind === 'component'
      ? 'Open that design in Component Studio'
      : 'Open the layout';

const placeIcon = (p: OverviewPlace) =>
  p.owner.kind === 'shell' ? (
    p.owner.id === 'footer' ? (
      <PanelBottom aria-hidden="true" />
    ) : (
      <PanelTop aria-hidden="true" />
    )
  ) : p.owner.kind === 'component' ? (
    <Component aria-hidden="true" />
  ) : p.owner.kind === 'page' ? (
    <FileText aria-hidden="true" />
  ) : (
    <LayoutTemplate aria-hidden="true" />
  );

/**
 * Where the selected card's component is used (#3472), as Component Studio's overview lists it: each place a way to
 * its placements there, the first then each in turn, the Components tab left open beside it. A guest goes only to the
 * host's pages and the shared parts they show; any other place (a collection's layout, another component's design)
 * stays listed, says why it is out of reach, and goes nowhere. Code that needs it is named: in Developer mode a way to
 * that component's studio, outside it that component, shown in this list. Placed nowhere, the card's own reach line
 * says so and nothing is listed.
 */
function CardPlaces({
  entry,
  st,
  guest,
  dev,
  reveal
}: {
  entry: InstalledEntry;
  st: ProjectState;
  guest: boolean;
  dev: boolean;
  reveal: (key: string) => void;
}) {
  const { def } = entry;
  const places = useMemo(() => overviewPlaces(st, def, guest), [st, def, guest]);
  const coded = useMemo(() => codeParents(st, def), [st, def]);
  // A place with several placements shows the next of them at each press, from its first.
  const [turn, setTurn] = useState<Record<string, number>>({});
  const studioRefused = 'Component Studio is the host’s in a live session.';
  if (!places.length && !coded.length) return null;
  return (
    <div className="cmp-places" role="group" aria-label={`Where ${entry.name} is used`} data-cmp-places={entry.key}>
      <ul className="cmp-place-list">
        {places.map((p) => {
          const key = `${p.owner.kind}:${p.owner.id}:${p.nodeId}`;
          const at = (turn[key] ?? 0) % p.nodeIds.length;
          const many = p.nodeIds.length > 1;
          const action = many ? `Show placement ${at + 1} of ${p.nodeIds.length}` : placeAction(p);
          // Once stepping, the row says which placement it last showed: "About, 2 of 3 placements".
          const shownAt = turn[key] ? ((turn[key] - 1) % p.nodeIds.length) + 1 : 0;
          const text = many && shownAt ? `${p.place}, ${shownAt} of ${p.nodeIds.length} placements` : p.label;
          const show = () => {
            if (p.unavailable) return toast(p.unavailable, 'info');
            if (showOverviewPlace(def.id, { owner: p.owner, nodeId: p.nodeIds[at] }, 'components'))
              setTurn((t) => ({ ...t, [key]: at + 1 }));
          };
          return (
            <li key={key}>
              <Tooltip side="right" label={text} clipped state={p.unavailable ?? action}>
                <button
                  type="button"
                  className="cmp-place"
                  data-place={key}
                  aria-disabled={p.unavailable ? true : undefined}
                  onClick={show}
                >
                  {placeIcon(p)}
                  <span>{text}</span>
                </button>
              </Tooltip>
            </li>
          );
        })}
        {/* Code that places it has no node of its own for it: in Developer mode the way there is that component's
            studio, the host's alone; outside it, that component is chosen in this list, its code unmentioned. */}
        {coded.map((d) =>
          dev ? (
            <li key={`code:${d.id}`}>
              <Tooltip
                side="right"
                label={`In the code of ${d.name}`}
                clipped
                state={guest ? studioRefused : `Open ${d.name} in Component Studio`}
              >
                <button
                  type="button"
                  className="cmp-place"
                  data-place={`code:${d.id}`}
                  aria-disabled={guest ? true : undefined}
                  onClick={() => (guest ? toast(studioRefused, 'info') : void openComponentStudio(d.id))}
                >
                  <FileCode2 aria-hidden="true" />
                  <span>In the code of {d.name}</span>
                </button>
              </Tooltip>
            </li>
          ) : (
            <li key={`code:${d.id}`}>
              <Tooltip side="right" label={`Used by ${d.name}`} clipped state={`Show ${d.name} in this list`}>
                <button type="button" className="cmp-place" data-place={`code:${d.id}`} onClick={() => reveal(`def:${d.id}`)}>
                  <Component aria-hidden="true" />
                  <span>Used by {d.name}</span>
                </button>
              </Tooltip>
            </li>
          )
        )}
      </ul>
    </div>
  );
}

/**
 * The selection Create component… would act on from this tab (#4160), or null: one layer of what is open (never several
 * selected together), as createComponentTarget and its locks allow, and not while a theme component's preview covers it.
 */
// A heading with its source under it grows a line when the source wraps in a narrow sidebar (#5241): the list keeps
// room for the whole of it, so a card or the catalogue scrolled to lands under it rather than behind it.
function keepHeadRoom(head: HTMLDivElement | null) {
  const body = head?.closest<HTMLElement>('.cmp-body');
  if (!head || !body || typeof ResizeObserver === 'undefined') return;
  const ro = new ResizeObserver(() => body.style.setProperty('--cmp-head-room', `${head.offsetHeight}px`));
  ro.observe(head);
  return () => {
    ro.disconnect();
    body.style.removeProperty('--cmp-head-room');
  };
}

function selectionTarget(s: State) {
  const ref = s.selection;
  const owner = currentOwner(s);
  if (!ref || !s.snapshot || ref.owner.kind !== owner?.kind || ref.owner.id !== owner.id) return null;
  if (liveGroup(s) || componentPreviewShown(s)) return null;
  const target = createComponentTarget(s.snapshot, ref);
  return target && !structuralLockWhy(s.snapshot.state, target) ? target : null;
}

/** The empty Your components group's way to make one of the selection (#4160). It alone follows the selection. */
function CreateFromSelection() {
  const offered = useStore((s) => !!selectionTarget(s));
  if (!offered) return null;
  const create = () => {
    const ref = selectionTarget(getState());
    if (ref) setState({ modal: { kind: 'create-component', ref } });
  };
  return (
    <div className="cmp-empty-actions cmp-empty-from">
      <button type="button" className="btn btn-sm" onClick={create}>
        <Component aria-hidden="true" />
        Create from selection…
      </button>
    </div>
  );
}

export function ComponentsPanel() {
  const snap = useStore((s) => s.snapshot);
  const open = useStore((s) => s.leftTab === 'components');
  const dev = useStore((s) => !!s.settings?.developerMode);
  const aiOn = useStore(aiFeaturesOn);
  const noProvider = useStore((s) => shellRole(s) === null && aiUnconnected(s.providers, s.settings?.ai.provider));
  const askOn = useStore(editWithAiOffered);
  // A live session's viewer adds nothing to the page.
  const viewer = useStore((s) => shellRole(s) === 'viewer');
  const { saved, library: savedLibrary } = useSavedLibrary(open);
  // Whether the personal library has been read for this project: until then an empty one isn't known to be empty.
  const savedKnown = !!savedLibrary && savedLibrary.opening === snap?.workspaceKey;
  // One insert from a card at a time; and a press on a card that became a drag onto the page opens nothing on release.
  const adding = useRef(false);
  const dragged = useRef(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ComponentsFilter>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  const showId = useId();
  const keysId = useId();
  const catKeysId = useId();
  // The catalogue's categories the author has opened (#3469): closed at first, so the theme reads as its shape.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  // The category row the arrow keys last stopped on, the list's one tab stop until a card is chosen.
  const [stopAt, setStopAt] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const showRef = useRef<HTMLSelectElement>(null);
  // The card chosen, in the project it was chosen in: another project, or the component gone, chooses nothing.
  const picked = useStore((s) => s.componentsPicked);
  const st = snap?.state;
  const updates = snap?.themeUpdates;
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const library = useMemo(() => (st ? componentLibrary(st, { saved, updates }) : []), [st, saved, updates, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  // Its sections from another release of their theme that the theme update can't bring onto the one installed (#4997):
  // without copy editing or outlines, which Project health's Updates says, so the way there stays with no update due.
  // Read from the components and theme lock alone, which an edit of a page leaves as they were (as the feed does the
  // updates while they read the same), so typing on a page works none of it out again.
  const components = st?.components;
  const themeLock = st?.themeLock;
  const strandedCount = useMemo(
    () => (components && themeLock && updates ? otherReleaseSections({ components, themeLock }, updates).held.length : 0),
    [components, themeLock, updates, loadedPacks] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const filters = componentsFilters(dev);
  const kinds = useMemo(() => componentsKinds(library), [library]);
  // Code leaves the filters with Developer mode, and a kind with its last component: its filter then narrows nothing,
  // and All is the one shown chosen.
  const shownFilter = filters.some((f) => f.id === filter) || kinds.some((k) => k.id === filter) ? filter : 'all';
  const groups = useMemo(
    () => (st ? componentsView(library, st, { query: q, filter: shownFilter, developerMode: dev }) : []),
    [library, st, q, shownFilter, dev]
  );
  // The author's own versions of each component that has any: what a theme component's card says, and its Copy offers.
  const versions = useMemo(() => (st ? versionIndex(st.components) : new Map()), [st]);
  // The component the app's clipboard holds for a Paste here, said at the tab's foot while it does (#3473).
  const copiedNote = useStore((s) => {
    const note = copiedHere(s);
    return note?.kind === 'component' ? note : null;
  });
  const copied = copiedNote?.label ?? null;
  // What a card opened is still showing: a theme component's preview, or Component Studio entered from the tab.
  const previewing = useStore((s) =>
    s.componentPreview && s.componentPreview.opening === s.snapshot?.workspaceKey ? s.componentPreview.id : null
  );
  const studioOn = useStore((s) => s.definitionMode?.definitionId ?? null);
  const menu = useMenu();
  const copyKeys = shortcutLabel('⌘C', api.platform);
  const menuKeys = shortcutLabel('⇧F10', api.platform);
  const selected = snap && picked && picked.opening === snap.workspaceKey ? (pickedEntry(library, picked.key)?.key ?? null) : null;
  // Searched or filtered: every category of the theme's catalogue shows what it matched.
  const narrowed = !!q.trim() || shownFilter !== 'all';
  // A card chosen inside a catalogue category, however it was chosen (a click on a search result, the arrows, another
  // panel), keeps its category open once the search goes; only when the choice changes, so a category the author closes
  // stays closed. A card chosen also takes back the tab stop from a category row.
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (selected === handled.current) return;
    handled.current = selected;
    if (!selected) return;
    setStopAt(null);
    const sec = groups.find((g) => g.sections)?.sections?.find((x) => x.id !== 'site' && x.rows.some((r) => r.entry.key === selected))?.id;
    if (sec) setOpened((now) => (now.has(sec) ? now : new Set(now).add(sec)));
  }, [selected, groups]);
  // Where the author was browsing, kept as they scroll the whole list. A search or filter starts at its first result;
  // when it ends, the list returns there, or to the card chosen during it.
  const browseTop = useRef(0);
  const wasNarrowed = useRef(narrowed);
  const chosenBefore = useRef<string | null>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (wasNarrowed.current === narrowed || !body) return;
    wasNarrowed.current = narrowed;
    if (narrowed) {
      chosenBefore.current = selected;
      body.scrollTop = 0;
      return;
    }
    const chosen =
      selected && selected !== chosenBefore.current
        ? body.querySelector<HTMLElement>(`.cmp-card[data-key="${CSS.escape(selected)}"]`)
        : null;
    if (chosen) chosen.scrollIntoView({ block: 'center' });
    else body.scrollTop = browseTop.current;
  }, [narrowed, selected]);
  // Each new search or filter starts at its first result.
  useLayoutEffect(() => {
    if (narrowed && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [q, filter]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!snap || !st) return null;
  const isOpen = (sec: ComponentsSection) => sec.id === 'site' || narrowed || opened.has(sec.id);
  // The cards shown, in order, and the catalogue's category rows between them.
  const shownKeys = groups.flatMap((g) =>
    (g.sections ? g.sections.filter(isOpen).flatMap((sec) => sec.rows) : g.rows).map((r) => r.entry.key)
  );
  const categoryIds = narrowed
    ? []
    : (groups.find((g) => g.sections)?.sections ?? []).filter((sec) => sec.id !== 'site').map((sec) => sec.id);
  // The list's one tab stop: a category row the arrows stopped on; else the chosen card, the first card, or the first category.
  const toggleStop = stopAt && categoryIds.includes(stopAt) ? stopAt : !shownKeys.length ? (categoryIds[0] ?? null) : null;
  const tabStop = toggleStop ? undefined : selected && shownKeys.includes(selected) ? selected : shownKeys[0];
  // Choose a card without opening it (the arrow keys, Copy, the card's menu): what it opened stays open.
  const select = (entry: LibraryEntry) => {
    setStopAt(null);
    setState({ componentsPicked: { opening: snap.workspaceKey, key: entry.key } });
  };
  // Show another component the tab lists and put focus on it: a search or filter that hides it ends first.
  const reveal = (key: string) => {
    if (!shownKeys.includes(key) && !groups.some((g) => g.rows.some((r) => r.entry.key === key))) (setQ(''), setFilter('all'));
    setStopAt(null);
    setState({ componentsPicked: { opening: snap.workspaceKey, key } });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>(`.cmp-card[data-key="${CSS.escape(key)}"]`)?.focus())
    );
  };
  const toggleSection = (id: string, open?: boolean) =>
    setOpened((now) => {
      const next = new Set(now);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  // Ending a search or filter from a button that then goes: the keyboard goes to the search, or to Show.
  const clearQuery = () => {
    setQ('');
    searchRef.current?.focus();
  };
  const showAll = () => {
    setFilter('all');
    showRef.current?.focus();
  };
  const ownGroup = groups.find((g) => g.id === 'own');
  const noOwn = ownGroup?.total === 0;
  const nothingFound = narrowed && groups.every((g) => !g.rows.length);
  const readOnly = !!snap.readOnly;
  // A live session's guest browses the host's components and changes none of them.
  const guest = !definitionActionsOffered(snap);
  /**
   * Whether a card is added to the page from here (#6828): the site's own components and the personal library's, code
   * ones only in Developer mode, never by a live session's viewer nor while the project is read-only. A saved one comes
   * into the project as it is added, which a guest leaves to the host.
   */
  const insertable = (entry: LibraryEntry) =>
    !readOnly &&
    !viewer &&
    (entry.source === 'own' ? dev || entry.kind === 'managed' : entry.source === 'saved' ? !guest && (dev || !entry.saved.code) : false);
  /** Add a card's component where Insert puts one now (beside or after what is selected), selected and said with an Undo.
   *  A theme component's preview over the page goes first, so the page shows it arriving. */
  const insertCard = (entry: LibraryEntry, tile?: HTMLElement) => {
    if (adding.current || !insertable(entry)) return;
    let run: Parameters<typeof addWithNotice>[1];
    if (entry.source === 'saved') {
      const one = entry.saved;
      run = (landed) => insertSaved(one, tile, landed);
    } else if (entry.source === 'own') {
      const def = entry.def;
      run = (landed) => insert({ definitionId: def.id }, def.name, tile, false, landed);
    } else return;
    adding.current = true;
    closeComponentPreview();
    void addWithNotice(entry.name, run).finally(() => (adding.current = false));
  };
  /** A saved card's drag: placed by its role, and imported where it is dropped, planned on the project the drag began on. */
  const savedDrag = (entry: SavedEntry, tile: HTMLElement): InsertDrag => {
    const one = entry.saved;
    return {
      spec: {},
      name: entry.name,
      tile,
      saved: {
        role: one.role,
        drop: (place, planned) => {
          adding.current = true;
          void addWithNotice(entry.name, (landed) => insertSavedAt(one, place, tile, landed, planned)).finally(
            () => (adding.current = false)
          );
        }
      }
    };
  };
  /** A press on a card that can be added (or its Insert) that moves is dragged onto the page, as an Insert tile is. A
   *  saved one is imported and placed where it is dropped, as one change. */
  const dragCard = (entry: LibraryEntry) => {
    // What the drag carries, worked out from the card's kind before the press, where it is still known.
    const carry =
      entry.source === 'own'
        ? (tile: HTMLElement): InsertDrag => ({ spec: { definitionId: entry.def.id }, name: entry.def.name, tile })
        : entry.source === 'saved'
          ? (tile: HTMLElement) => savedDrag(entry, tile)
          : null;
    return carry && insertable(entry)
      ? {
          onPointerDown: (e: PointerEvent<HTMLElement>) => {
            const tile = e.currentTarget;
            watchPress(e, (at) => {
              if (adding.current) return;
              const drag = carry(tile);
              // The page under a theme component's preview is the one it goes on: shown before it is aimed at.
              closeComponentPreview();
              if (!beginInsertDrag(drag, at)) return;
              dragged.current = true;
              window.getSelection()?.removeAllRanges();
            });
          },
          onDragStart: (e: DragEvent<HTMLElement>) => e.preventDefault()
        }
      : {};
  };
  /** Whether a click ends a drag onto the page: then it does nothing more. A keyboard's click never does. */
  const endsDrag = (e: MouseEvent<HTMLElement>) => {
    if (e.detail === 0) return false;
    const was = dragged.current;
    dragged.current = false;
    return was;
  };
  // A saved one's own copy in this project, as the project has it now (#2205): what Update in library takes from.
  const updateFrom = (one: SavedComponent) => {
    const source = one.source ? getState().snapshot?.state.components[one.source] : undefined;
    return carriesAcross(source) && (dev || source.kind !== 'code') ? source : undefined;
  };
  const theme = findSiteTheme(st);
  const updateCount = updates?.available.length ?? 0;
  const matched = groups.reduce((n, g) => n + g.rows.length, 0);
  const filterLabel = (f: ComponentsFilter) => [...filters, ...kinds].find((x) => x.id === f)?.label ?? '';
  // What a search or filter found, said by the one status line the tab keeps mounted, so a screen reader hears each;
  // it names what was searched for, so a new search with the same count is heard as new.
  const found = !narrowed
    ? ''
    : `${!matched ? 'No components' : `${matched} ${matched === 1 ? 'component' : 'components'}`}${q.trim() ? ` ${matched === 1 ? 'matches' : 'match'} “${q.trim()}”` : ' shown'}${shownFilter !== 'all' ? ` in ${filterLabel(shownFilter)}` : ''}.`;

  // Creating one (#3469): New component opens Create component, where the author starts blank or describes it for the
  // AI to build. Build with AI opens the same dialog with that as its main action (the chat sends the request as one
  // for a new component, componentRequestContext), and from a search that found nothing it starts with what was searched for.
  const newComponent = () => setState({ modal: { kind: 'new-component' } });
  const buildWithAi = (name?: string) => setState({ modal: { kind: 'new-component', build: true, ...(name ? { name } : {}) } });

  const ownEmpty = guest ? (
    <div className="cmp-empty" data-empty="own">
      <p>This site has no components of its own yet.</p>
    </div>
  ) : (
    <div className="cmp-empty" data-empty="own">
      <p>
        {aiOn
          ? 'Make a design you can reuse on any page. Start blank, or describe it and the AI builds it.'
          : 'Make a design you can reuse on any page.'}
      </p>
      {/* The most common way in: what is already built on a page (#4160). A read-only project offers no such command. */}
      {!readOnly && (
        <p>
          Already built it? Right-click the section or group on the page or in Layers and choose <b>Create component</b>.
        </p>
      )}
      <CreateFromSelection />
      <div className="cmp-empty-actions cmp-empty-pair">
        <button className="btn btn-sm" disabled={readOnly} onClick={newComponent}>
          <Plus aria-hidden="true" />
          {aiOn ? 'Start blank' : 'New component'}
        </button>
        {aiOn && (
          <button className="btn btn-sm" disabled={readOnly} onClick={() => buildWithAi()}>
            <Sparkles aria-hidden="true" />
            Build with AI
          </button>
        )}
      </div>
      {aiOn && noProvider && <p className="muted cmp-empty-note">{NO_PROVIDER_NOTE}</p>}
    </div>
  );

  // The personal library, with nothing kept in it yet: how a component is kept for every project.
  const savedEmpty = (
    <div className="cmp-empty" data-empty="saved">
      <p>
        <b>Keep a component for every project.</b> Choose <b>Save to personal library</b> in its menu, and it appears here in every project
        you open.
      </p>
    </div>
  );

  // Copy's items for a card: the one Copy, both choices when the author has a version of their own of a theme's, or Copy
  // unavailable with why.
  const copyItems = (c: CardCopy): MenuItem[] => {
    if (c.kind === 'refused') return [{ label: 'Copy', icon: <ClipboardCopy />, disabled: true, description: c.reason }];
    if (c.kind === 'copy')
      return [{ label: 'Copy', icon: <ClipboardCopy />, shortcut: '⌘C', onSelect: () => void copyComponent(c.target.definitionId) }];
    const one = c.versions.length === 1;
    return [
      {
        label: 'Copy original',
        icon: <ClipboardCopy />,
        description: `The theme’s ${c.original.name}`,
        onSelect: () => void copyComponent(c.original.definitionId)
      },
      // Its name, unless it is the theme's own name again: then what sets it apart.
      ...c.versions.map((v): MenuItem => ({
        id: `version:${v.definitionId}`,
        label: one ? 'Copy your version' : `Copy your version: ${v.name}`,
        icon: <ClipboardCopy />,
        description: one ? (v.name === c.original.name ? 'Your edited copy' : v.name) : undefined,
        onSelect: () => void copyComponent(v.definitionId)
      }))
    ];
  };
  // One of the author's own opens in Component Studio, the host's alone in a live session (#3472), which its menu says.
  // Opening a card (#3470) is the same from its click, Enter or that menu: a guest's is only chosen, or taken to the
  // shared header or footer on the host's page.
  const opens = (entry: LibraryEntry) => entry.source === 'own' && !guest;
  const openCard = (entry: LibraryEntry) => openComponentEntry(entry);
  // Copy from the card's button or ⌘C: at once, or the choice of which, under the card; a refusal says why.
  const copyCard = (entry: LibraryEntry, at: HTMLElement) => {
    const c = cardCopy(entry, versions);
    if (c.kind === 'refused') return void toast(c.reason, 'info');
    if (c.kind === 'copy') return void copyComponent(c.target.definitionId);
    menu.openAt(at, copyItems(c), `Copy ${entry.name}`, { returnTo: cardOf(at) });
  };
  // The card a control of its row belongs to, which keeps the keyboard (its arrows and ⌘C) once a menu closes.
  const cardOf = (el: HTMLElement) => el.closest('.cmp-row')?.querySelector<HTMLElement>('.cmp-card') ?? el;
  // The menu names what opening the card does: Component Studio for the author's own, the read-only preview for the
  // theme's, the page that shows it for the header and footer. A saved one opens nothing.
  const openAction = (entry: LibraryEntry): string | null =>
    opens(entry)
      ? 'Open in Component Studio'
      : entry.source === 'theme' || entry.source === 'catalog'
        ? 'Preview'
        : entry.source === 'shell'
          ? 'Show on the page'
          : null;
  const openItem = (entry: LibraryEntry): MenuItem[] => {
    const label = openAction(entry);
    return label ? [{ label, icon: opens(entry) ? <SquareDashed /> : <Eye />, shortcut: '↩', onSelect: () => openCard(entry) }] : [];
  };
  // Edit with AI, as the card's own button offers it (see `editable` in card), is in its menu too.
  const askItem = (entry: LibraryEntry): MenuItem[] => {
    const def =
      askOn &&
      !guest &&
      entry.source !== 'catalog' &&
      entry.source !== 'saved' &&
      entry.def.owner === 'project' &&
      (entry.kind === 'managed' || dev)
        ? entry.def
        : null;
    return def
      ? [
          {
            label: 'Edit with AI',
            icon: <Sparkles />,
            disabled: readOnly,
            description: readOnly ? 'Not while the project is read-only' : undefined,
            onSelect: () => askAiAboutComponent(def.id)
          }
        ]
      : [];
  };
  // Deleting one of the author's own: at once when nothing uses it, with one Undo; else the review of what uses it (#663),
  // as Insert's menu does. Checked again when chosen: something may have placed it since the menu opened.
  const deleteComponent = async (def: ComponentDefinition) => {
    const now = getState().snapshot;
    if (!now) return;
    if (placesOf(now.state, def.id).length || dependentsOf(now.state, def.id).length)
      return void setState({ modal: { kind: 'removal-review', opening: now.workspaceKey, definitionId: def.id } });
    const r = await commitOps([{ type: 'component.remove', definitionId: def.id }], `Delete component ${def.name}`);
    if (!r || getState().snapshot?.workspaceKey !== r.workspaceKey) return;
    toast(`Deleted ${def.name}`, 'info', undoAction(r));
  };
  /** Insert, in a card's menu, for a card that can be added to the page. */
  const insertItem = (entry: LibraryEntry): MenuItem[] =>
    insertable(entry) ? [{ label: 'Insert', icon: <Plus />, hint: 'Beside what is selected', onSelect: () => insertCard(entry) }] : [];
  const duplicate = (def: ComponentDefinition) =>
    setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } });
  // A card's menu manages it where it is: opening it and Edit with AI, then what it can become (renamed, duplicated, an
  // editable copy of a theme's), Copy, and for the author's own and the personal library, removing it, set apart.
  const cardMenu = (entry: LibraryEntry): MenuItem[] => {
    const head: MenuItem = { heading: entry.name };
    const copy = copyItems(cardCopy(entry, versions));
    if (entry.source === 'own') {
      const def = entry.def;
      const used = entry.usage.status !== 'unused';
      return [
        head,
        ...openItem(entry),
        ...askItem(entry),
        {
          label: 'Rename…',
          icon: <Pencil />,
          disabled: readOnly,
          onSelect: () => setState({ modal: { kind: 'rename-component', definitionId: def.id } })
        },
        ...insertItem(entry),
        ...(canDuplicate(def, dev) ? [{ label: 'Duplicate…', icon: <Copy />, disabled: readOnly, onSelect: () => duplicate(def) }] : []),
        ...copy,
        { label: 'Save to personal library', icon: <BookmarkPlus />, hint: 'For every project', onSelect: () => void saveToLibrary(def) },
        { label: 'Export component…', icon: <Download />, hint: 'As a file', onSelect: () => void exportComponentFile(def) },
        { separator: true },
        {
          id: 'delete',
          label: used ? 'Delete component…' : 'Delete component',
          icon: <Trash2 />,
          danger: true,
          disabled: readOnly,
          hint: used ? 'In use' : undefined,
          onSelect: () => void deleteComponent(def)
        }
      ];
    }
    if (entry.source === 'theme' || entry.source === 'catalog' || entry.source === 'shell') {
      const def = entry.def;
      const update = 'update' in entry && entry.update?.status === 'available';
      return [
        head,
        ...openItem(entry),
        ...askItem(entry),
        // A copy of a code component is code to edit, so outside Developer mode it isn't offered.
        ...(entry.source !== 'shell' && canDuplicate(def, dev)
          ? [
              {
                label: 'Make an editable copy…',
                icon: <Copy />,
                disabled: readOnly,
                hint: entry.source === 'theme' && entry.reach.placements > 0 ? 'Nothing placed moves to it' : undefined,
                onSelect: () => duplicate(def)
              }
            ]
          : []),
        ...(update
          ? [
              {
                label: 'Review theme updates…',
                icon: <RefreshCw />,
                onSelect: () => setState({ modal: { kind: 'health', section: 'updates' } })
              }
            ]
          : []),
        ...copy
      ];
    }
    // A saved one: added to the page from here (a code one only in Developer mode), and the library is managed here too.
    if (entry.source !== 'saved') return [head, ...copy];
    const one = entry.saved;
    const update = updateFrom(one);
    return [
      head,
      ...insertItem(entry),
      {
        label: 'Rename…',
        icon: <Pencil />,
        hint: 'In your library',
        onSelect: () => setState({ modal: { kind: 'rename-saved', id: one.id, digest: one.digest, name: one.name } })
      },
      ...(update
        ? [
            {
              label: 'Update in library',
              icon: <RefreshCw />,
              hint: `From this project’s ${update.name}`,
              // Checked again when chosen: the component may have been deleted, or turned into code, since the menu opened.
              onSelect: () => {
                const now = updateFrom(one);
                if (now) void updateInLibrary(one, now.id);
              }
            }
          ]
        : []),
      { label: 'Export component…', icon: <Download />, hint: 'As a file', onSelect: () => void exportSavedFile(one) },
      ...copy,
      { separator: true },
      {
        label: 'Remove from personal library',
        icon: <Trash2 />,
        danger: true,
        hint: 'Projects keep their copies',
        onSelect: () => void removeFromLibrary(one)
      }
    ];
  };
  const entryOf = (el: Element | null) => {
    const key = el?.closest<HTMLElement>('.cmp-card')?.dataset.key;
    return key ? library.find((e) => e.key === key) : undefined;
  };
  // The list's keys, on a card: the arrows, Home and End move the selection through the cards shown, Enter opens the
  // selected one, ⌘C copies it (never the page's selection), and the context menu key or Shift+F10 opens its menu. A
  // live session's guest has no Copy and no menu (#3472): ⌘C on a card copies nothing, the page's selection neither.
  const onListKey = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    // A category's row in the arrows' sequence: Right opens it (or, open, goes to its first card), Left closes it.
    const toggle = target.closest<HTMLElement>('.cmp-section-toggle');
    if (toggle && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const id = toggle.dataset.section;
      if (id && e.key === 'ArrowRight' && toggle.getAttribute('aria-expanded') === 'true') {
        const first = toggle.closest('.cmp-section')?.querySelector<HTMLElement>('.cmp-card') ?? null;
        const to = entryOf(first);
        e.preventDefault();
        if (first && to) (select(to), first.focus());
        return;
      }
      if (id && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        return void toggleSection(id, e.key === 'ArrowRight');
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) move(e, toggle);
      return;
    }
    const cardEl = target.closest<HTMLElement>('.cmp-card');
    const entry = entryOf(cardEl);
    if (!cardEl || !entry) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      e.stopPropagation();
      select(entry);
      return guest ? undefined : copyCard(entry, cardEl);
    }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      if (guest) return;
      select(entry);
      return menu.openAt(cardEl, cardMenu(entry), entry.name);
    }
    if (mod || e.altKey || e.shiftKey) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      select(entry);
      return openCard(entry);
    }
    if (e.key === 'ArrowLeft') {
      // Left from a card in an open category goes to that category's row, from where Left closes it.
      const head = cardEl.closest('.cmp-section')?.querySelector<HTMLElement>('.cmp-section-toggle');
      if (head) (e.preventDefault(), head.focus());
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    move(e, cardEl);
  };
  // The arrows, Home and End through the cards shown and the catalogue's category rows between them: a card reached is
  // chosen (not opened), a category row only focused.
  const move = (e: KeyboardEvent<HTMLElement>, from: HTMLElement) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('.cmp-card, .cmp-section-toggle')];
    const i = items.indexOf(from);
    const n =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : e.key === 'ArrowDown'
            ? Math.min(items.length - 1, i + 1)
            : Math.max(0, i - 1);
    e.preventDefault();
    const next = items[n];
    if (!next || n === i) return;
    const to = next.classList.contains('cmp-card') ? entryOf(next) : undefined;
    if (to) select(to);
    else if (next.dataset.section) setStopAt(next.dataset.section);
    next.focus();
  };
  const onCardMenu = (e: MouseEvent<HTMLElement>, entry: LibraryEntry) => {
    e.preventDefault();
    select(entry);
    menu.open(e.clientX, e.clientY, cardMenu(entry), entry.name, e.currentTarget.querySelector<HTMLElement>('.cmp-card') ?? undefined);
  };

  const card = (entry: LibraryEntry, depth: 0 | 1) => {
    const badge = badgeOf(entry, dev);
    // One placed nowhere but needed by another component's code names what needs it, rather than calling it code.
    const needers = 'usage' in entry && entry.usage.status === 'needed' ? dependentsOf(st, entry.def.id) : [];
    const reach = needers.length ? `Used by ${needers[0].name}${needers.length > 1 ? ` +${needers.length - 1}` : ''}` : reachLine(entry);
    const edited = editedNote(entry, versions);
    const from = themeNote(entry, st);
    const on = entry.key === selected;
    // Edit with AI: a design of the project's own, the AI can change and Component Studio can show (code only in
    // Developer mode, as its source is edited there). The theme's own designs stay read-only, and a live session's guest
    // changes no definition and has no Component Studio (#3472), whatever AI the host has allowed it on the page.
    const editable =
      askOn &&
      !guest &&
      entry.source !== 'catalog' &&
      entry.source !== 'saved' &&
      entry.def.owner === 'project' &&
      (entry.kind === 'managed' || dev)
        ? entry.def
        : null;
    const copy = cardCopy(entry, versions);
    // The room the actions take at the end of the card's last line while they show: each button 24px and a 2px gap.
    const adds = insertable(entry);
    const acts = (guest ? 0 : editable ? 3 : 2) + (adds ? 1 : 0);
    const style = acts ? ({ '--cmp-acts': `${acts * 26 + 2}px` } as CSSProperties) : undefined;
    // Whether what this card opens is showing now, said on it, so the one open reads apart from the one chosen.
    const shownNow =
      entry.source === 'saved'
        ? null
        : (entry.source === 'theme' || entry.source === 'catalog') && previewing === entry.def.id
          ? 'Previewing'
          : entry.source === 'own' && studioOn === entry.def.id
            ? 'In Component Studio'
            : null;
    const action = openAction(entry);
    return (
      <li
        key={entry.key}
        className="cmp-row"
        data-depth={depth}
        data-selected={on || undefined}
        style={style}
        onContextMenu={guest ? undefined : (e) => onCardMenu(e, entry)}
      >
        <div className="cmp-line">
          {/* A copy one step in under its original, marked as Insert's library marks one. */}
          {depth === 1 && <CornerDownRight className="cmp-branch" aria-hidden="true" />}
          {/* What opening the card does, in the words its menu uses, with its key; and whatever the card cuts short, said
              whole (WCAG 1.4.13). The list's other keys are taught once, at its foot (below). */}
          <Tooltip
            side="right"
            label={entry.name}
            clipped=".cmp-name, .cmp-edited, .cmp-badge, .cmp-reach"
            state={action ?? undefined}
            keys={action ? '↩' : undefined}
          >
            <button
              type="button"
              className="cmp-card"
              aria-pressed={on}
              tabIndex={entry.key === tabStop ? 0 : -1}
              data-key={entry.key}
              data-source={entry.source}
              aria-label={[entry.name, from && `from ${from}`, shownNow, badge?.label, reach, edited].filter(Boolean).join(', ')}
              aria-describedby={guest ? undefined : keysId}
              onFocus={() => setStopAt(null)}
              {...dragCard(entry)}
              onClick={(e) => !endsDrag(e) && openCard(entry)}
            >
              <span className="insert-lib-pic">
                <CardThumb entry={entry} st={st} active={open} guest={guest} />
              </span>
              {/* The name; the theme it came from, where the site mixes themes; what the author has of a theme
                  component's own; what is open and the one badge; then the reach line, last, which the actions end on
                  while they show. */}
              <span className="cmp-txt">
                <strong className="cmp-name">{entry.name}</strong>
                {from && (
                  <small className="cmp-theme" data-theme-source>
                    {from}
                  </small>
                )}
                {edited && (
                  <small className="cmp-edited" data-edited>
                    {edited}
                  </small>
                )}
                {(shownNow || badge) && (
                  <span className="cmp-tags">
                    {shownNow && (
                      <span className="cmp-open" data-open>
                        {shownNow === 'Previewing' ? <Eye aria-hidden="true" /> : <SquareDashed aria-hidden="true" />}
                        {shownNow}
                      </span>
                    )}
                    {badge && (
                      <span className={`badge cmp-badge${badge.tone === 'neutral' ? '' : ` ${badge.tone}`}`} data-badge={badge.kind}>
                        {badge.label}
                      </span>
                    )}
                  </span>
                )}
                <small className="cmp-reach" data-used={'usage' in entry && entry.usage.status !== 'unused' ? true : undefined}>
                  {reach}
                </small>
              </span>
            </button>
          </Tooltip>
          {/* Edit with AI (#3471) is reached by Tab from the list's one card that takes Tab, as the rest of its card's
              actions are by its keys. Copy and More are out of the tab order: the selected card takes ⌘C, and the
              context menu key opens the same menu. They show under the pointer, while one of them has the keyboard or
              its menu is open, and always where there is no pointer to hover; a card chosen or focused keeps its
              words whole. A guest has none of the three (#3472). */}
          {(!guest || adds) && (
            <span className="cmp-acts">
              {/* Insert (#6828): adds it where Insert puts one now, or dragged, wherever it is dropped on the page. Reached
                  by Tab from the card that takes Tab, as Edit with AI is. */}
              {adds && (
                <Tooltip side="right" label={`Insert ${entry.name}`} state="Beside what is selected, or drag it onto the page">
                  <button
                    type="button"
                    className="icon-btn sm cmp-insert"
                    aria-label={`Insert ${entry.name}`}
                    data-cmp-insert={entry.key}
                    tabIndex={entry.key === tabStop ? 0 : -1}
                    {...dragCard(entry)}
                    onClick={(e) => {
                      if (endsDrag(e)) return;
                      select(entry);
                      insertCard(entry, e.currentTarget);
                    }}
                  >
                    <Plus aria-hidden="true" />
                  </button>
                </Tooltip>
              )}
              {!guest && editable && (
                <Tooltip
                  side="right"
                  label={`Edit ${editable.name} with AI`}
                  state={readOnly ? 'Not while the project is read-only' : undefined}
                >
                  <button
                    type="button"
                    className="icon-btn sm cmp-ai"
                    aria-label={`Edit ${editable.name} with AI`}
                    data-cmp-ai={editable.id}
                    tabIndex={entry.key === tabStop ? 0 : -1}
                    disabled={readOnly}
                    onClick={() => {
                      // Gone, or no longer the project's own, since the list was drawn: nothing to open.
                      const def = getState().snapshot?.state.components[editable.id];
                      if (def?.owner === 'project') askAiAboutComponent(def.id);
                    }}
                  >
                    <Sparkles aria-hidden="true" />
                  </button>
                </Tooltip>
              )}
              {!guest && (
                <Tooltip
                  side="right"
                  label={copy.kind === 'choose' ? 'Copy…' : 'Copy'}
                  keys={copy.kind === 'refused' ? undefined : '⌘C'}
                  state={
                    copy.kind === 'refused'
                      ? copy.reason
                      : copy.kind === 'choose'
                        ? 'The theme’s original, or your version'
                        : 'Then paste it on any page'
                  }
                >
                  <button
                    type="button"
                    className="icon-btn sm cmp-copy"
                    tabIndex={-1}
                    aria-label={`Copy ${entry.name}`}
                    aria-disabled={copy.kind === 'refused' || undefined}
                    {...(copy.kind === 'choose' ? menu.triggerProps(`copy-${entry.key}`) : {})}
                    onClick={(e) => {
                      select(entry);
                      // A copy at once leaves the keyboard on the card; a choice opens a menu, which hands it back there.
                      if (copy.kind !== 'choose') cardOf(e.currentTarget).focus();
                      if (copy.kind !== 'refused') copyCard(entry, e.currentTarget);
                    }}
                  >
                    <ClipboardCopy />
                  </button>
                </Tooltip>
              )}
              {!guest && (
                <Tooltip side="right" label="More" keys="⇧F10">
                  <button
                    type="button"
                    className="icon-btn sm cmp-more"
                    tabIndex={-1}
                    {...menu.triggerProps(`more-${entry.key}`)}
                    aria-label={`More for ${entry.name}`}
                    onClick={(e) => (
                      select(entry),
                      menu.openAt(e.currentTarget, cardMenu(entry), entry.name, { returnTo: cardOf(e.currentTarget) })
                    )}
                  >
                    <Ellipsis />
                  </button>
                </Tooltip>
              )}
            </span>
          )}
        </div>
        {on && 'usage' in entry && <CardPlaces entry={entry} st={st} guest={guest} dev={dev} reveal={reveal} />}
      </li>
    );
  };

  const list = (label: string, rows: ComponentsGroup['rows']) => (
    <ul className="cmp-list" aria-label={label}>
      {rows.map((r) => card(r.entry, r.depth))}
    </ul>
  );
  const count = (n: ReactNode) => (
    <span className="cmp-count" data-count>
      <span className="sr-only">, </span>
      {n}
    </span>
  );
  // The theme group: what the site has from the theme, then the rest of its catalogue a category at a time, each closed
  // until opened. While a search or filter narrows the list, each category shows its matches under a plain heading.
  const themeBody = (g: ComponentsGroup) => {
    const sections = g.sections ?? [];
    const site = sections.find((sec) => sec.id === 'site');
    const categories = sections.filter((sec) => sec.id !== 'site');
    const more = categories.reduce((n, sec) => n + sec.rows.length, 0);
    const label = (sec: ComponentsSection) => `${g.label}: ${sec.label}`;
    // While narrowed, the categories are the sections' own headings, so there is no level between; a lone "On this
    // site" heading under the group's says nothing more and is left out.
    const lone = narrowed && !categories.length;
    return (
      <>
        {site && (
          <div className="cmp-section" data-section="site">
            {!lone && (
              <h5 className="cmp-section-head">
                {site.label}
                {count(site.rows.length)}
              </h5>
            )}
            {list(label(site), site.rows)}
          </div>
        )}
        {categories.length > 0 && !narrowed && (
          <h5 className="cmp-section-head cmp-more-head" data-cmp-more>
            {theme ? `More from ${theme.name}` : 'More from the theme'}
            {count(more)}
          </h5>
        )}
        {categories.map((sec) => {
          const shown = isOpen(sec);
          const id = `cmp-sec-${sec.id.replace(/[^a-z0-9-]/gi, '-')}`;
          return (
            <div key={sec.id} className="cmp-section" data-section={sec.id} data-open={shown || undefined}>
              {narrowed ? (
                <h5 className="cmp-section-head">
                  {sec.label}
                  {count(sec.rows.length)}
                </h5>
              ) : (
                <button
                  type="button"
                  className="cmp-section-toggle"
                  data-section={sec.id}
                  aria-describedby={catKeysId}
                  tabIndex={sec.id === toggleStop ? 0 : -1}
                  onFocus={() => setStopAt(sec.id)}
                  aria-expanded={shown}
                  aria-controls={shown ? id : undefined}
                  onClick={() => toggleSection(sec.id)}
                >
                  <ChevronRight aria-hidden="true" />
                  <span>{sec.label}</span>
                  {count(sec.rows.length)}
                </button>
              )}
              {shown && <div id={id}>{list(label(sec), sec.rows)}</div>}
            </div>
          );
        })}
      </>
    );
  };
  // Which theme's catalogue the theme group offers, and the way to the themes this computer has: in the group's pinned
  // heading, so it stays named while the catalogue scrolls under it. The name takes the author to that catalogue.
  const jumpToCatalogue = () => {
    const body = bodyRef.current;
    body?.querySelector<HTMLElement>('[data-cmp-more]')?.scrollIntoView({ block: 'start' });
    const first = body?.querySelector<HTMLElement>('.cmp-section-toggle');
    if (first?.dataset.section) (setStopAt(first.dataset.section), first.focus({ preventScroll: true }));
  };
  const catalogueShown = !narrowed && groups.some((g) => g.sections?.some((sec) => sec.id !== 'site'));
  const themeName = theme?.name ?? 'your site’s theme';
  const sourceName = (
    <>
      From <strong>{themeName}</strong>
    </>
  );
  const themeSource = (
    <div className="cmp-source" data-theme-name={theme?.id}>
      {catalogueShown ? (
        <Tooltip side="right" label={`Go to the rest of ${themeName}`}>
          <button
            type="button"
            className="cmp-source-name cmp-source-jump"
            aria-description={`Go to the rest of ${themeName}`}
            onClick={jumpToCatalogue}
          >
            {sourceName}
            <ArrowDown aria-hidden="true" />
          </button>
        </Tooltip>
      ) : (
        <span className="cmp-source-name">{sourceName}</span>
      )}
      {!guest && (
        <button
          type="button"
          className="btn btn-sm btn-ghost cmp-source-act"
          onClick={() => setState({ modal: { kind: 'settings', tab: 'themes' } })}
        >
          Manage themes
        </button>
      )}
    </div>
  );

  // Write a component by hand (#4120): offered where the Code filter finds none.
  const newCodeButton = (
    <button
      type="button"
      className="btn btn-sm"
      data-cmp-new-code
      disabled={readOnly}
      onClick={() => setState({ modal: { kind: 'new-code' } })}
    >
      <Code aria-hidden="true" />
      New code component
    </button>
  );
  const group = (g: ComponentsGroup): ReactNode => {
    // The theme's code components can fill the Code filter while the site has none of its own: said, with the way in.
    // A copy of the header or footer in code is the site's own too, listed in its own group.
    const ownCode = () => library.some((e) => e.kind === 'code' && e.source !== 'saved' && e.def.owner === 'project');
    if (g.id === 'own' && shownFilter === 'code' && !q.trim() && !nothingFound && !guest && !ownCode())
      return section(
        g,
        <div className="cmp-empty" data-empty="code">
          <p>This site has no code components of its own.</p>
          <div className="cmp-empty-actions">{newCodeButton}</div>
        </div>
      );
    // A group the site has nothing in is left out, except Your components, which offers to make one, and the personal
    // library, which says how to keep one for every project.
    if (g.id === 'own' && noOwn) return narrowed ? null : section(g, ownEmpty);
    if (g.id === 'saved' && !g.total && !guest) return narrowed || !savedKnown ? null : section(g, savedEmpty);
    if (!g.rows.length) return null;
    if (g.id === 'theme') return section(g, themeBody(g), themeSource);
    return section(g, list(g.label, g.rows));
  };
  // A group's heading stays at the top of the list while its cards scroll under it, with how many it shows: all of
  // them, or how many of how many while the search or a filter narrows it. The theme's also names the theme.
  const section = (g: ComponentsGroup, body: ReactNode, sub?: ReactNode) => {
    const shown =
      (g.id === 'own' || g.id === 'saved') && !g.rows.length
        ? null
        : g.rows.length === g.total
          ? `${g.total}`
          : `${g.rows.length} of ${g.total}`;
    return (
      <section key={g.id} className="cmp-group" data-group={g.id} aria-labelledby={`cmp-group-${g.id}`}>
        <div className="cmp-group-head" ref={sub ? keepHeadRoom : undefined}>
          <div className="cmp-group-bar">
            <h4 id={`cmp-group-${g.id}`}>
              <span className="cmp-group-label">{g.label}</span>
              {shown && count(shown)}
            </h4>
          </div>
          {sub}
        </div>
        {body}
      </section>
    );
  };
  // What the empty list says, by what narrowed it: the words searched for, the filter, or both.
  const filterWords = (f: ComponentsFilter) => (f === 'used' ? 'in use' : f === 'unused' ? 'unused' : f === 'ai' ? 'made with AI' : '');
  const kindName = filterLabel(shownFilter).toLowerCase();
  const noneFound = !q.trim()
    ? shownFilter === 'code'
      ? 'This site has no code components.'
      : shownFilter.startsWith('kind:')
        ? `No ${kindName} components here.`
        : `No components are ${filterWords(shownFilter)} on this site.`
    : shownFilter === 'all'
      ? `No components match “${q.trim()}”.`
      : `No ${shownFilter === 'used' ? 'components in use' : shownFilter === 'unused' ? 'unused components' : shownFilter === 'ai' ? 'components made with AI' : `${kindName} components`} match “${q.trim()}”.`;
  // Build with AI where the author has said what they want: the words searched for, or the AI filter they chose.
  const offerAi = aiOn && !guest && (!!q.trim() || shownFilter === 'ai');
  const aiName = q.trim().length > 24 ? `${q.trim().slice(0, 23)}…` : q.trim();

  const pasteKeys = shortcutLabel('⌘V', api.platform);
  // Which of two components of one name it holds, as Copy's choice said it: the author's edited copy, or the theme's.
  const copiedWhich = copiedNote ? sameNameWhich(copiedNote.definitionId, copiedNote.label, versions, library) : null;
  return (
    // Every press starts afresh: a drag released over the page gives its card no click, so what it left is cleared here
    // rather than swallowing the next click on another card.
    <div className="components-panel" onPointerDownCapture={() => (dragged.current = false)}>
      <div className="panel-head">
        <h3>Components</h3>
        {/* Two ways to make one, side by side: described for the AI to build, or started blank. Both open Create component. */}
        {!guest && aiOn && (
          <Tooltip
            label="Build a component with AI"
            state={readOnly ? 'Not while the project is read-only' : 'Describe it, and the AI builds it'}
          >
            <button
              type="button"
              className="icon-btn sm cmp-new"
              aria-label="Build a component with AI"
              data-cmp-build
              disabled={readOnly}
              onClick={() => buildWithAi()}
            >
              <Sparkles aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        {!guest && (
          <Tooltip
            label="New component"
            state={readOnly ? 'Not while the project is read-only' : aiOn ? 'Start one blank, or build it with AI' : undefined}
          >
            <button
              type="button"
              className="icon-btn sm cmp-new"
              aria-label="New component"
              data-cmp-new
              disabled={readOnly}
              onClick={newComponent}
            >
              <Plus aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        {!guest && (
          <Tooltip label="Import component" state={readOnly ? 'Not while the project is read-only' : 'From a component file'}>
            <button
              type="button"
              className="icon-btn sm cmp-new"
              aria-label="Import component"
              data-cmp-import
              disabled={readOnly}
              onClick={() => void importComponentFile()}
            >
              <Upload aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
      {/* Search and Show stay put above the list (as in Assets), with a divider the cards scroll under. */}
      <div className="cmp-tools">
        <div className={`search cmp-search${q ? ' has-query' : ''}`}>
          <Search aria-hidden="true" />
          <input
            ref={searchRef}
            className="input"
            type="search"
            placeholder="Search components"
            aria-label="Search components"
            value={q}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && q && (e.stopPropagation(), setQ(''))}
          />
          {q && (
            <Tooltip side="right" label="Clear search" keys="⎋">
              <button className="icon-btn sm search-clear" aria-label="Clear search" onClick={clearQuery}>
                <X />
              </button>
            </Tooltip>
          )}
        </div>
        {/* One labelled menu, on one line at any width the rail allows (Assets' Sort row): a filter in force reads in
            full ink and semibold, All quieter, as an unset field does. */}
        <div className="cmp-show">
          <label htmlFor={showId}>Show</label>
          <select
            ref={showRef}
            id={showId}
            className={`select sm${shownFilter === 'all' ? '' : ' active'}`}
            value={shownFilter}
            onChange={(e) => setFilter(e.target.value as ComponentsFilter)}
          >
            {filters.map((f) => (
              <option key={f.id} value={f.id}>
                {f.id === 'all' ? 'All components' : f.label}
              </option>
            ))}
            {kinds.length > 1 && (
              <optgroup label="By kind">
                {kinds.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        {/* The theme's updates, wherever the list is scrolled or whatever narrows it: the way to review them. With none
            due, the components that lost copy editing to a theme update and can't take its release lead there too. */}
        {!guest && (updateCount > 0 || strandedCount > 0) && (
          <button
            type="button"
            className="cmp-updates"
            data-cmp-updates
            aria-label={
              updateCount > 0
                ? `${updateCount === 1 ? '1 theme update' : `${updateCount} theme updates`}: review`
                : `${strandedCount === 1 ? '1 component' : `${strandedCount} components`} without copy editing or outlines: review`
            }
            onClick={() => setState({ modal: { kind: 'health', section: 'updates' } })}
          >
            {updateCount > 0 ? <ArrowUpCircle aria-hidden="true" /> : <Info aria-hidden="true" />}
            <span>
              {updateCount > 0
                ? updateCount === 1
                  ? '1 theme update'
                  : `${updateCount} theme updates`
                : `${strandedCount === 1 ? '1 component' : `${strandedCount} components`} without copy editing`}
            </span>
            <span className="cmp-updates-go">Review</span>
          </button>
        )}
      </div>
      <p className="sr-only" role="status">
        {found}
      </p>
      <div
        ref={bodyRef}
        className="panel-body cmp-body"
        onKeyDown={onListKey}
        onScroll={(e) => !narrowed && (browseTop.current = e.currentTarget.scrollTop)}
      >
        {nothingFound && (
          <div className="cmp-empty" data-empty="search">
            <p>{noneFound}</p>
            <div className="cmp-empty-actions">
              {q.trim() && (
                <button className="btn btn-sm" onClick={clearQuery}>
                  Clear search
                </button>
              )}
              {shownFilter !== 'all' && (
                <button className="btn btn-sm" onClick={showAll}>
                  {q.trim() ? 'Clear filter' : 'Show all'}
                </button>
              )}
              {shownFilter === 'code' && !guest && newCodeButton}
              {offerAi && (
                <button className="btn btn-sm" disabled={readOnly} onClick={() => buildWithAi(q.trim() || undefined)}>
                  <Sparkles aria-hidden="true" />
                  {aiName ? `Build “${aiName}” with AI` : 'Build with AI'}
                </button>
              )}
            </div>
          </div>
        )}
        {groups.map(group)}
      </div>
      {/* The list's keys, said once at its foot while the keyboard is in the list (and to a screen reader on every card):
          the arrows choose, Enter opens, ⌘C copies, Shift+F10 opens the card's menu, Tab reaches Edit with AI. */}
      {!guest && (
        <p className="cmp-keys" id={keysId}>
          <span>
            <kbd className="kbd">↑</kbd>
            <kbd className="kbd">↓</kbd> choose
          </span>
          <span>
            <kbd className="kbd">{shortcutLabel('↩', api.platform)}</kbd> open
          </span>
          <span>
            <kbd className="kbd">{copyKeys}</kbd> copy
          </span>
          <span>
            <kbd className="kbd">{menuKeys}</kbd> more
          </span>
        </p>
      )}
      {/* On a catalogue category's row, its own keys instead. */}
      <p className="cmp-keys cmp-keys-cat" id={catKeysId}>
        <span>
          <kbd className="kbd">↑</kbd>
          <kbd className="kbd">↓</kbd> move
        </span>
        <span>
          <kbd className="kbd">→</kbd> open
        </span>
        <span>
          <kbd className="kbd">←</kbd> close
        </span>
      </p>
      {/* What the app's clipboard holds for a Paste (#3473), said in full at the tab's foot while it does. */}
      {copied && (
        <p className="cmp-copied" role="status" data-copied>
          <ClipboardCopy aria-hidden="true" />
          <span className="cmp-copied-text">
            <span className="cmp-copied-name">
              Copied {copied}
              {copiedWhich && <span className="cmp-copied-which"> ({copiedWhich})</span>}
            </span>
            <span className="cmp-copied-hint">Paste on any page with {pasteKeys}</span>
          </span>
        </p>
      )}
      {menu.node}
    </div>
  );
}

/**
 * Which component of a name two share the clipboard holds: "your edited copy" for the author's version of a theme
 * component that kept the theme's name, "the theme’s original" for that theme component; null when the name is its own.
 */
function sameNameWhich(
  id: string,
  name: string,
  versions: ReadonlyMap<string, readonly { id: string; name: string }[]>,
  library: readonly LibraryEntry[]
): string | null {
  if ((versions.get(id) ?? []).some((v) => v.name === name)) return 'the theme’s original';
  for (const [themeId, own] of versions) {
    if (!own.some((v) => v.id === id)) continue;
    const theme = library.find((e) => e.source !== 'saved' && e.def.id === themeId);
    return theme?.name === name ? 'your edited copy' : null;
  }
  return null;
}
