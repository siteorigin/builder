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
import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ClipboardCopy, Component, CornerDownRight, Ellipsis, Eye, FileCode2, FileText, LayoutTemplate, Library, ListFilter, PanelBottom, PanelTop, Search, Sparkles, SquareDashed, X } from 'lucide-react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { definitionPack } from '@engine/install';
import { versionIndex } from '@shared/component-lineage';
import { api, getState, setState, toast, useStore } from '../store';
import { copiedHere, copyComponent } from '../lib/clipboard';
import { useMenu, type MenuItem } from '../components/ui';
import { componentLibrary, type InstalledEntry, type LibraryEntry } from '../lib/component-library';
import { badgeOf, cardCopy, componentsFilters, componentsKinds, componentsView, definitionActionsOffered, editedNote, reachLine, themeNote, type CardCopy, type ComponentsFilter, type ComponentsGroup } from '../lib/components-view';
import { codeParents, overviewPlaces, showOverviewPlace, type OverviewPlace } from '../lib/component-overview';
import { askAiAboutComponent, openComponentStudio } from '../lib/actions';
import { editWithAiOffered, shellRole } from '../lib/remote-session';
import { useSavedLibrary } from '../lib/use-saved-library';
import { openComponentEntry, pickedEntry } from '../lib/component-open';
import { aiFeaturesOn, aiUnconnected, NO_PROVIDER_NOTE } from '../lib/ai-features';
import { ComponentThumb, SavedComponentThumb } from '../components/ComponentThumb';
import { usePackPreview } from '../components/PackPreview';
import { Tooltip } from '../components/Tooltip';
import { shortcutLabel } from '../lib/shortcut-keys';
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
    <span className="insert-lib-thumb component-thumb" aria-hidden="true" data-pack-preview={file ? pack : undefined} data-thumb={shot ? 'ready' : file ? 'pending' : 'none'}>
      {shot ? <img className="insert-shot" src={shot} alt="" draggable={false} onError={() => setBroken(shot)} /> : <DesignSketch def={def} st={st} />}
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
  if (entry.def.owner === 'project') return <ComponentThumb definitionId={entry.def.id} active={active} fallback={<DesignSketch def={entry.def} st={st} />} />;
  return <PackThumb def={entry.def} st={st} />;
}

/** What going to a place does, as its row's tooltip says it: a page or the shared header or footer shows it on a page. */
const placeAction = (p: OverviewPlace) => (p.owner.kind === 'page' || p.owner.kind === 'shell' ? 'View on page' : p.owner.kind === 'component' ? 'Open that design in Component Studio' : 'Open the layout');

const placeIcon = (p: OverviewPlace) =>
  p.owner.kind === 'shell' ? p.owner.id === 'footer' ? <PanelBottom aria-hidden="true" /> : <PanelTop aria-hidden="true" /> : p.owner.kind === 'component' ? <Component aria-hidden="true" /> : p.owner.kind === 'page' ? <FileText aria-hidden="true" /> : <LayoutTemplate aria-hidden="true" />;

/**
 * Where the selected card's component is used (#3472), as Component Studio's overview lists it: each place a way to
 * its first placement there, the Components tab left open beside it. A guest goes only to the host's pages and the
 * shared parts they show; any other place (a collection's layout, another component's design, the code that places
 * it) stays listed, says why it is out of reach, and goes nowhere.
 */
function CardPlaces({ entry, st, guest }: { entry: InstalledEntry; st: ProjectState; guest: boolean }) {
  const { def } = entry;
  const places = useMemo(() => overviewPlaces(st, def, guest), [st, def, guest]);
  const coded = useMemo(() => codeParents(st, def), [st, def]);
  const studioRefused = 'Component Studio is the host’s in a live session.';
  return (
    <div className="cmp-places" role="group" aria-label={`Where ${entry.name} is used`} data-cmp-places={entry.key}>
      {places.length || coded.length ? (
        <ul className="cmp-place-list">
          {places.map((p) => (
            <li key={`${p.owner.kind}:${p.owner.id}:${p.nodeId}`}>
              <Tooltip side="right" label={p.label} clipped state={p.unavailable ?? placeAction(p)}>
                <button
                  type="button"
                  className="cmp-place"
                  data-place={`${p.owner.kind}:${p.owner.id}:${p.nodeId}`}
                  aria-disabled={p.unavailable ? true : undefined}
                  onClick={() => (p.unavailable ? toast(p.unavailable, 'info') : void showOverviewPlace(def.id, p, 'components'))}
                >
                  {placeIcon(p)}
                  <span>{p.label}</span>
                </button>
              </Tooltip>
            </li>
          ))}
          {/* Code that places it has no node of its own for it: the way there is that component's studio, the host's alone. */}
          {coded.map((d) => (
            <li key={`code:${d.id}`}>
              <Tooltip side="right" label={`In the code of ${d.name}`} clipped state={guest ? studioRefused : `Open ${d.name} in Component Studio`}>
                <button type="button" className="cmp-place" data-place={`code:${d.id}`} aria-disabled={guest ? true : undefined} onClick={() => (guest ? toast(studioRefused, 'info') : void openComponentStudio(d.id))}>
                  <FileCode2 aria-hidden="true" />
                  <span>In the code of {d.name}</span>
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      ) : (
        <p className="cmp-note">Not placed anywhere yet.</p>
      )}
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
  const { saved } = useSavedLibrary(open);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ComponentsFilter>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  const showId = useId();
  const keysId = useId();
  const [themeInUse, setThemeInUse] = useState(false);
  // The card chosen, in the project it was chosen in: another project, or the component gone, chooses nothing.
  const picked = useStore((s) => s.componentsPicked);
  const st = snap?.state;
  const updates = snap?.themeUpdates;
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const library = useMemo(() => (st ? componentLibrary(st, { saved, updates }) : []), [st, saved, updates, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  const filters = componentsFilters(dev);
  const kinds = useMemo(() => componentsKinds(library), [library]);
  // Code leaves the filters with Developer mode, and a kind with its last component: its filter then narrows nothing,
  // and All is the one shown chosen.
  const shownFilter = filters.some((f) => f.id === filter) || kinds.some((k) => k.id === filter) ? filter : 'all';
  // The theme group's own In use toggle is moot while Show already narrows by use: it goes, and narrows nothing.
  const themeToggle = shownFilter !== 'used' && shownFilter !== 'unused';
  const themeNarrowed = themeToggle && themeInUse;
  const groups = useMemo(() => (st ? componentsView(library, st, { query: q, filter: shownFilter, themeInUse: themeNarrowed, developerMode: dev }) : []), [library, st, q, shownFilter, themeNarrowed, dev]);
  // The author's own versions of each component that has any: what a theme component's card says, and its Copy offers.
  const versions = useMemo(() => (st ? versionIndex(st.components) : new Map()), [st]);
  // The component the app's clipboard holds for a Paste here, said at the tab's foot while it does (#3473).
  const copiedNote = useStore((s) => {
    const note = copiedHere(s);
    return note?.kind === 'component' ? note : null;
  });
  const copied = copiedNote?.label ?? null;
  // What a card opened is still showing: a theme component's preview, or Component Studio entered from the tab.
  const previewing = useStore((s) => (s.componentPreview && s.componentPreview.opening === s.snapshot?.workspaceKey ? s.componentPreview.id : null));
  const studioOn = useStore((s) => s.definitionMode?.definitionId ?? null);
  const menu = useMenu();
  const copyKeys = shortcutLabel('⌘C', api.platform);
  const menuKeys = shortcutLabel('⇧F10', api.platform);
  if (!snap || !st) return null;
  const selected = picked && picked.opening === snap.workspaceKey ? (pickedEntry(library, picked.key)?.key ?? null) : null;
  // The cards shown, in order: the one selected among them is the list's one tab stop, else the first.
  const shownKeys = groups.flatMap((g) => g.rows.map((r) => r.entry.key));
  const tabStop = selected && shownKeys.includes(selected) ? selected : shownKeys[0];
  // Choose a card without opening it (the arrow keys, Copy, the card's menu): what it opened stays open.
  const select = (entry: LibraryEntry) => setState({ componentsPicked: { opening: snap.workspaceKey, key: entry.key } });
  // Searched or filtered: the theme group's own In use toggle narrows that group alone.
  const searched = !!q.trim() || shownFilter !== 'all';
  const narrowed = searched || themeNarrowed;
  // Clearing keeps the keyboard in the search, where the next words go, as the control that cleared it goes.
  const clear = () => {
    setQ('');
    setFilter('all');
    setThemeInUse(false);
    searchRef.current?.focus();
  };
  const clearQuery = () => {
    setQ('');
    searchRef.current?.focus();
  };
  // What Clear resets, said on it: the search, or the search and the filters too.
  const clearLabel = shownFilter !== 'all' || themeNarrowed ? (q.trim() ? 'Clear search and filters' : 'Clear filters') : 'Clear search';
  const ownGroup = groups.find((g) => g.id === 'own');
  const noOwn = ownGroup?.total === 0;
  const nothingFound = narrowed && groups.every((g) => !g.rows.length);
  const readOnly = !!snap.readOnly;
  // A live session's guest browses the host's components and changes none of them.
  const guest = !definitionActionsOffered(snap);

  // Create component, with Build with AI as its main action: the author names and describes it, and the chat sends the
  // request as one for a new component (componentRequestContext), as Build with AI always does.
  const askAi = () => setState({ modal: { kind: 'new-component', build: true } });

  const ownEmpty = guest ? (
    <div className="cmp-empty" data-empty="own">
      <p>This site has no components of its own yet.</p>
    </div>
  ) : (
    <div className="cmp-empty" data-empty="own">
      <p>You haven’t made any components of your own yet.</p>
      <div className="cmp-empty-actions">
        <button className="btn btn-sm" disabled={readOnly} onClick={() => setState({ modal: { kind: 'new-component' } })}>
          New component
        </button>
        {aiOn && (
          <button className="btn btn-sm" disabled={readOnly} onClick={askAi}>
            Build with AI
          </button>
        )}
      </div>
      {aiOn && noProvider && <p className="muted cmp-empty-note">{NO_PROVIDER_NOTE}</p>}
    </div>
  );

  // Copy's items for a card: the one Copy, both choices when the author has a version of their own of a theme's, or Copy
  // unavailable with why.
  const copyItems = (c: CardCopy): MenuItem[] => {
    if (c.kind === 'refused') return [{ label: 'Copy', icon: <ClipboardCopy />, disabled: true, description: c.reason }];
    if (c.kind === 'copy') return [{ label: 'Copy', icon: <ClipboardCopy />, shortcut: '⌘C', onSelect: () => void copyComponent(c.target.definitionId) }];
    const one = c.versions.length === 1;
    return [
      { label: 'Copy original', icon: <ClipboardCopy />, description: `The theme’s ${c.original.name}`, onSelect: () => void copyComponent(c.original.definitionId) },
      // Its name, unless it is the theme's own name again: then what sets it apart.
      ...c.versions.map((v): MenuItem => ({ id: `version:${v.definitionId}`, label: one ? 'Copy your version' : `Copy your version: ${v.name}`, icon: <ClipboardCopy />, description: one ? (v.name === c.original.name ? 'Your edited copy' : v.name) : undefined, onSelect: () => void copyComponent(v.definitionId) }))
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
  const openAction = (entry: LibraryEntry): string | null => (opens(entry) ? 'Open in Component Studio' : entry.source === 'theme' || entry.source === 'catalog' ? 'Preview' : entry.source === 'shell' ? 'Show on the page' : null);
  const openItem = (entry: LibraryEntry): MenuItem[] => {
    const label = openAction(entry);
    return label ? [{ label, icon: opens(entry) ? <SquareDashed /> : <Eye />, shortcut: '↩', onSelect: () => openCard(entry) }] : [];
  };
  // Edit with AI, as the card's own button offers it (see `editable` in card), is in its menu too.
  const askItem = (entry: LibraryEntry): MenuItem[] => {
    const def = askOn && !guest && entry.source !== 'catalog' && entry.source !== 'saved' && entry.def.owner === 'project' && (entry.kind === 'managed' || dev) ? entry.def : null;
    return def ? [{ label: 'Edit with AI', icon: <Sparkles />, disabled: readOnly, description: readOnly ? 'Not while the project is read-only' : undefined, onSelect: () => askAiAboutComponent(def.id) }] : [];
  };
  const cardMenu = (entry: LibraryEntry): MenuItem[] => [{ heading: entry.name }, ...openItem(entry), ...askItem(entry), ...copyItems(cardCopy(entry, versions))];
  const entryOf = (el: Element | null) => {
    const key = el?.closest<HTMLElement>('.cmp-card')?.dataset.key;
    return key ? library.find((e) => e.key === key) : undefined;
  };
  // The list's keys, on a card: the arrows, Home and End move the selection through the cards shown, Enter opens the
  // selected one, ⌘C copies it (never the page's selection), and the context menu key or Shift+F10 opens its menu. A
  // live session's guest has no Copy and no menu (#3472): ⌘C on a card copies nothing, the page's selection neither.
  const onListKey = (e: KeyboardEvent<HTMLElement>) => {
    const cardEl = (e.target as HTMLElement).closest<HTMLElement>('.cmp-card');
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
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('.cmp-card')];
    const i = cards.indexOf(cardEl);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? cards.length - 1 : e.key === 'ArrowDown' ? Math.min(cards.length - 1, i + 1) : Math.max(0, i - 1);
    e.preventDefault();
    const next = cards[n];
    const to = entryOf(next);
    if (!next || !to || n === i) return;
    select(to);
    next.focus();
  };
  const onCardMenu = (e: MouseEvent<HTMLElement>, entry: LibraryEntry) => {
    e.preventDefault();
    select(entry);
    menu.open(e.clientX, e.clientY, cardMenu(entry), entry.name, e.currentTarget.querySelector<HTMLElement>('.cmp-card') ?? undefined);
  };

  const card = (entry: LibraryEntry, depth: 0 | 1) => {
    const badge = badgeOf(entry);
    const reach = reachLine(entry);
    const edited = editedNote(entry, versions);
    const theme = themeNote(entry, st);
    const on = entry.key === selected;
    // Edit with AI: a design of the project's own, the AI can change and Component Studio can show (code only in
    // Developer mode, as its source is edited there). The theme's own designs stay read-only, and a live session's guest
    // changes no definition and has no Component Studio (#3472), whatever AI the host has allowed it on the page.
    const editable = askOn && !guest && entry.source !== 'catalog' && entry.source !== 'saved' && entry.def.owner === 'project' && (entry.kind === 'managed' || dev) ? entry.def : null;
    const copy = cardCopy(entry, versions);
    // The room the actions take at the end of the card's last line while they show: each button 24px and a 2px gap.
    const acts = guest ? 0 : editable ? 3 : 2;
    const style = acts ? ({ '--cmp-acts': `${acts * 26 + 2}px` } as CSSProperties) : undefined;
    // Whether what this card opens is showing now, said on it, so the one open reads apart from the one chosen.
    const shownNow = entry.source === 'saved' ? null : (entry.source === 'theme' || entry.source === 'catalog') && previewing === entry.def.id ? 'Previewing' : entry.source === 'own' && studioOn === entry.def.id ? 'In Component Studio' : null;
    const action = openAction(entry);
    return (
      <li key={entry.key} className="cmp-row" data-depth={depth} data-selected={on || undefined} style={style} onContextMenu={guest ? undefined : (e) => onCardMenu(e, entry)}>
        <div className="cmp-line">
          {/* A copy one step in under its original, marked as Insert's library marks one. */}
          {depth === 1 && <CornerDownRight className="cmp-branch" aria-hidden="true" />}
          {/* What opening the card does, in the words its menu uses, with its key; and whatever the card cuts short, said
              whole (WCAG 1.4.13). The list's other keys are taught once, at its foot (below). */}
          <Tooltip side="right" label={entry.name} clipped=".cmp-name, .cmp-edited, .cmp-badge, .cmp-reach" state={action ?? undefined} keys={action ? '↩' : undefined}>
            <button
              type="button"
              className="cmp-card"
              aria-pressed={on}
              tabIndex={entry.key === tabStop ? 0 : -1}
              data-key={entry.key}
              data-source={entry.source}
              aria-label={[entry.name, theme && `from ${theme}`, shownNow, badge?.label, reach, edited].filter(Boolean).join(', ')}
              aria-describedby={guest ? undefined : keysId}
              onClick={() => openCard(entry)}
            >
              <span className="insert-lib-pic">
                <CardThumb entry={entry} st={st} active={open} guest={guest} />
              </span>
              {/* The name; the theme it came from, where the site mixes themes; what the author has of a theme
                  component's own; what is open and the one badge; then the reach line, last, which the actions end on
                  while they show. */}
              <span className="cmp-txt">
                <strong className="cmp-name">{entry.name}</strong>
                {theme && (
                  <small className="cmp-theme" data-theme-source>
                    {theme}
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
          {!guest && (
            <span className="cmp-acts">
              {editable && (
                <Tooltip side="right" label={`Edit ${editable.name} with AI`} state={readOnly ? 'Not while the project is read-only' : undefined}>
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
              <Tooltip side="right" label={copy.kind === 'choose' ? 'Copy…' : 'Copy'} keys={copy.kind === 'refused' ? undefined : '⌘C'} state={copy.kind === 'refused' ? copy.reason : copy.kind === 'choose' ? 'The theme’s original, or your version' : 'Then paste it on any page'}>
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
              <Tooltip side="right" label="More" keys="⇧F10">
                <button type="button" className="icon-btn sm cmp-more" tabIndex={-1} {...menu.triggerProps(`more-${entry.key}`)} aria-label={`More for ${entry.name}`} onClick={(e) => (select(entry), menu.openAt(e.currentTarget, cardMenu(entry), entry.name, { returnTo: cardOf(e.currentTarget) }))}>
                  <Ellipsis />
                </button>
              </Tooltip>
            </span>
          )}
        </div>
        {on && 'usage' in entry && <CardPlaces entry={entry} st={st} guest={guest} />}
      </li>
    );
  };

  const group = (g: ComponentsGroup): ReactNode => {
    // A group the site has nothing in is left out, except Your components, which offers to make one.
    if (g.id === 'own' && noOwn) return searched ? null : section(g, ownEmpty);
    if (!g.total) return null;
    if (g.id === 'theme') {
      const toggle = themeToggle && (
        <Tooltip side="right" state={themeInUse ? 'Showing only the theme components this site uses' : 'Show only the theme components this site uses'}>
          <button type="button" className="btn btn-sm btn-ghost cmp-in-use" aria-pressed={themeInUse} onClick={() => setThemeInUse(!themeInUse)}>
            <ListFilter aria-hidden="true" />
            In use
          </button>
        </Tooltip>
      );
      // Kept even when nothing in it matches, so its toggle never goes from under the keyboard. Its own note says so,
      // unless the whole tab already does.
      const none = nothingFound ? null : !searched ? 'None of the theme’s components are in use on this site.' : themeNarrowed ? 'None of the theme’s components in use match.' : 'None of the theme’s components match.';
      return section(g, g.rows.length ? list(g) : none && <p className="cmp-note">{none}</p>, toggle);
    }
    return g.rows.length ? section(g, list(g)) : null;
  };
  const list = (g: ComponentsGroup) => (
    <ul className="cmp-list" aria-label={g.label}>
      {g.rows.map((r) => card(r.entry, r.depth))}
    </ul>
  );
  // A group's heading stays at the top of the list while its cards scroll under it, with how many it shows: all of
  // them, or how many of how many while the search or a filter narrows it.
  const section = (g: ComponentsGroup, body: ReactNode, action?: ReactNode) => {
    const shown = g.id === 'own' && noOwn ? null : g.rows.length === g.total ? `${g.total}` : `${g.rows.length} of ${g.total}`;
    return (
      <section key={g.id} className="cmp-group" data-group={g.id} aria-labelledby={`cmp-group-${g.id}`}>
        <div className="cmp-group-head">
          <div className="cmp-group-bar">
            <h4 id={`cmp-group-${g.id}`}>
              <span className="cmp-group-label">{g.label}</span>
              {shown && (
                <span className="cmp-count" data-count>
                  <span className="sr-only">, </span>
                  {shown}
                </span>
              )}
            </h4>
            {action}
          </div>
        </div>
        {body}
      </section>
    );
  };

  const pasteKeys = shortcutLabel('⌘V', api.platform);
  // Which of two components of one name it holds, as Copy's choice said it: the author's edited copy, or the theme's.
  const copiedWhich = copiedNote ? sameNameWhich(copiedNote.definitionId, copiedNote.label, versions, library) : null;
  return (
    <div className="components-panel">
      <div className="panel-head">
        <h3>Components</h3>
      </div>
      {/* Search and Show stay put above the list (as in Assets), with a divider the cards scroll under. */}
      <div className="cmp-tools">
        <div className={`search cmp-search${q ? ' has-query' : ''}`}>
          <Search aria-hidden="true" />
          <input ref={searchRef} className="input" type="search" placeholder="Search components" aria-label="Search components" value={q} spellCheck={false} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && q && (e.stopPropagation(), setQ(''))} />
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
          <select id={showId} className={`select sm${shownFilter === 'all' ? '' : ' active'}`} value={shownFilter} onChange={(e) => setFilter(e.target.value as ComponentsFilter)}>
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
      </div>
      <div className="panel-body cmp-body" onKeyDown={onListKey}>
        {nothingFound && (
          <div className="cmp-empty" data-empty="search" role="status">
            <p>No components match{q.trim() ? ` “${q.trim()}”` : ''}.</p>
            <div className="cmp-empty-actions">
              <button className="btn btn-sm" onClick={clear}>
                {clearLabel}
              </button>
            </div>
          </div>
        )}
        {/* Drawn whether or not anything matched: a group with nothing to show draws nothing, but the theme's, whose
            toggle stays where it was (keeping focus). */}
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
      {/* What the app's clipboard holds for a Paste (#3473), said in full at the tab's foot while it does. */}
      {copied && (
        <p className="cmp-copied" role="status" data-copied>
          <ClipboardCopy aria-hidden="true" />
          <span className="cmp-copied-text">
            <span className="cmp-copied-name">
              Copied {copied}
              {copiedWhich && <span className="cmp-copied-which"> ({copiedWhich})</span>}
            </span>
            <span className="cmp-copied-hint">Paste on any page · {pasteKeys}</span>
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
function sameNameWhich(id: string, name: string, versions: ReadonlyMap<string, readonly { id: string; name: string }[]>, library: readonly LibraryEntry[]): string | null {
  if ((versions.get(id) ?? []).some((v) => v.name === name)) return 'the theme’s original';
  for (const [themeId, own] of versions) {
    if (!own.some((v) => v.id === id)) continue;
    const theme = library.find((e) => e.source !== 'saved' && e.def.id === themeId);
    return theme?.name === name ? 'your edited copy' : null;
  }
  return null;
}
