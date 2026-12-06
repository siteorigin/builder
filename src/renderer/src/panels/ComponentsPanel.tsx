/**
 * The Components tab (#3469): every component the site has or can use, in one place. The author's own (with their
 * copies nested under the original), the shared header and footer, the active theme's whole catalogue, and the
 * personal library, each card with its picture, at most one badge and how far it reaches. Choosing a card (a click, or
 * Enter on it) opens it (#3470, lib/component-open): the author's own in Component Studio, the shared header and footer
 * where a page shows them, a theme component on its own over the canvas, read-only; a saved one is only chosen. The
 * arrow keys choose a card without opening it. The card chosen stays drawn pressed beside what it opened. One of the
 * author's own designs (the header and footer's own copies among them) also offers Edit with AI (#3471), which opens it
 * in Component Studio with the chat ready for the request. Copy (#3473), from the card, its menu or ⌘C, copies its
 * component for a Paste on any page, or asks which to copy when the author has a version of their own of a theme's:
 * its header says what is copied while the app holds it.
 *
 * A site-builder library, not Storybook: no prop tables, docs or stories. Hidden in Content mode. A live session's
 * viewer and collaborator browse it read-only (#3472): each project component sketched (the host's thumbnails are
 * drawn on the host's computer), the theme's from this computer's own copy of its pack, where each is used, and a way
 * to each placement on the host's pages; nothing that makes or changes a definition (definitionActionsOffered).
 */
import { useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ClipboardCopy, Component, Ellipsis, FileCode2, FileText, LayoutTemplate, Library, PanelBottom, PanelTop, Search, Sparkles, SquareDashed, X } from 'lucide-react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { definitionPack } from '@engine/install';
import { versionIndex } from '@shared/component-lineage';
import { getState, setState, toast, useStore } from '../store';
import { copiedHere, copyComponent } from '../lib/clipboard';
import { useMenu, type MenuItem } from '../components/ui';
import { componentLibrary, type InstalledEntry, type LibraryEntry } from '../lib/component-library';
import { badgeOf, cardCopy, componentsFilters, componentsView, definitionActionsOffered, editedNote, reachLine, themeNote, type CardCopy, type ComponentsFilter, type ComponentsGroup } from '../lib/components-view';
import { codeParents, overviewPlaces, showOverviewPlace, type OverviewPlace } from '../lib/component-overview';
import { askAiAboutComponent, openComponentStudio } from '../lib/actions';
import { editWithAiOffered, shellRole } from '../lib/remote-session';
import { useSavedLibrary } from '../lib/use-saved-library';
import { openComponentEntry, pickedEntry } from '../lib/component-open';
import { aiFeaturesOn, aiUnconnected, NO_PROVIDER_NOTE } from '../lib/ai-features';
import { ComponentThumb, SavedComponentThumb } from '../components/ComponentThumb';
import { usePackPreview } from '../components/PackPreview';
import { Tooltip } from '../components/Tooltip';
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
  const noProvider = useStore((s) => shellRole(s) === null && aiUnconnected(s.providers));
  const askOn = useStore(editWithAiOffered);
  const { saved } = useSavedLibrary(open);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ComponentsFilter>('all');
  const [themeInUse, setThemeInUse] = useState(false);
  // The card chosen, in the project it was chosen in: another project, or the component gone, chooses nothing.
  const picked = useStore((s) => s.componentsPicked);
  const st = snap?.state;
  const updates = snap?.themeUpdates;
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const library = useMemo(() => (st ? componentLibrary(st, { saved, updates }) : []), [st, saved, updates, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  const filters = componentsFilters(dev);
  // Code leaves the filters with Developer mode: its filter then narrows nothing, and All is the one shown chosen.
  const shownFilter = filters.some((f) => f.id === filter) ? filter : 'all';
  const groups = useMemo(() => (st ? componentsView(library, st, { query: q, filter: shownFilter, themeInUse, developerMode: dev }) : []), [library, st, q, shownFilter, themeInUse, dev]);
  // The author's own versions of each component that has any: what a theme component's card says, and its Copy offers.
  const versions = useMemo(() => (st ? versionIndex(st.components) : new Map()), [st]);
  // The component the app's clipboard holds for a Paste here, said in the header while it does (#3473).
  const copied = useStore((s) => {
    const note = copiedHere(s);
    return note?.kind === 'component' ? note.label : null;
  });
  const menu = useMenu();
  if (!snap || !st) return null;
  const selected = picked && picked.opening === snap.workspaceKey ? (pickedEntry(library, picked.key)?.key ?? null) : null;
  // The cards shown, in order: the one selected among them is the list's one tab stop, else the first.
  const shownKeys = groups.flatMap((g) => g.rows.map((r) => r.entry.key));
  const tabStop = selected && shownKeys.includes(selected) ? selected : shownKeys[0];
  // Choose a card without opening it (the arrow keys, Copy, the card's menu): what it opened stays open.
  const select = (entry: LibraryEntry) => setState({ componentsPicked: { opening: snap.workspaceKey, key: entry.key } });
  // Searched or filtered: the theme group's own In use toggle narrows that group alone.
  const searched = !!q.trim() || shownFilter !== 'all';
  const narrowed = searched || themeInUse;
  const clear = () => {
    setQ('');
    setFilter('all');
    setThemeInUse(false);
  };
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
      <p>You haven’t made any components of your own yet. Make one from scratch, or have the AI build one from what your site already has.</p>
      <div className="cmp-empty-actions">
        <button className="btn btn-sm" disabled={readOnly} onClick={() => setState({ modal: { kind: 'new-component' } })}>
          New component
        </button>
        {aiOn && (
          <button className="btn btn-sm" disabled={readOnly} onClick={askAi}>
            Ask the AI to build one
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
    if (c.kind === 'copy') return [{ label: 'Copy', icon: <ClipboardCopy />, hint: 'Then paste it', onSelect: () => void copyComponent(c.target.definitionId) }];
    const one = c.versions.length === 1;
    return [
      { label: 'Copy original', icon: <ClipboardCopy />, description: `The theme’s ${c.original.name}`, onSelect: () => void copyComponent(c.original.definitionId) },
      ...c.versions.map((v): MenuItem => ({ id: `version:${v.definitionId}`, label: one ? 'Copy your version' : `Copy your version: ${v.name}`, icon: <ClipboardCopy />, description: one ? v.name : undefined, onSelect: () => void copyComponent(v.definitionId) }))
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
  const cardMenu = (entry: LibraryEntry): MenuItem[] => [
    { heading: entry.name },
    ...(opens(entry) ? [{ label: 'Open in Component Studio', icon: <SquareDashed />, onSelect: () => openCard(entry) }] : []),
    ...copyItems(cardCopy(entry, versions))
  ];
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
    return (
      <li key={entry.key} className="cmp-row" data-depth={depth} data-selected={on || undefined} onContextMenu={guest ? undefined : (e) => onCardMenu(e, entry)}>
        <div className="cmp-line">
          <button
            type="button"
            className="cmp-card"
            aria-pressed={on}
            tabIndex={entry.key === tabStop ? 0 : -1}
            data-key={entry.key}
            data-source={entry.source}
            aria-label={[entry.name, theme && `from ${theme}`, badge?.label, reach, edited].filter(Boolean).join(', ')}
            onClick={() => openCard(entry)}
          >
            <span className="insert-lib-pic">
              <CardThumb entry={entry} st={st} active={open} guest={guest} />
            </span>
            <span className="cmp-txt">
              <strong>{entry.name}</strong>
              <small className="cmp-reach">{reach}</small>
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
            </span>
            {badge && (
              <span className={`badge cmp-badge${badge.tone === 'neutral' ? '' : ` ${badge.tone}`}`} data-badge={badge.kind}>
                {badge.label}
              </span>
            )}
          </button>
          {/* Edit with AI (#3471) is reached by Tab from its card. Copy and More are out of the tab order: the selected card
              takes ⌘C, and the context menu key opens the same menu. A guest has none of the three (#3472). */}
          {!guest && (
            <span className="cmp-acts">
              {editable && (
                <Tooltip side="right" label={`Edit ${editable.name} with AI`} state={readOnly ? 'Not while the project is read-only' : undefined}>
                  <button
                    type="button"
                    className="icon-btn sm cmp-ai"
                    aria-label={`Edit ${editable.name} with AI`}
                    data-cmp-ai={editable.id}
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
              <Tooltip side="right" label={copy.kind === 'choose' ? 'Copy…' : 'Copy'} state={copy.kind === 'refused' ? copy.reason : copy.kind === 'choose' ? 'The theme’s original, or your version' : 'Then paste it on any page'}>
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
              <Tooltip side="right" label="More">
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
      const toggle = (
        <button type="button" className="btn btn-sm btn-ghost cmp-in-use" aria-pressed={themeInUse} onClick={() => setThemeInUse(!themeInUse)}>
          In use
        </button>
      );
      // Kept even when nothing in it matches, so its toggle never goes from under the keyboard: it says so instead.
      const none = !searched ? 'None of the theme’s components are in use on this site.' : themeInUse ? 'None of the theme’s components in use match.' : 'None of the theme’s components match.';
      return section(g, g.rows.length ? list(g) : <p className="cmp-note">{none}</p>, toggle);
    }
    return g.rows.length ? section(g, list(g)) : null;
  };
  const list = (g: ComponentsGroup) => (
    <ul className="cmp-list" aria-label={g.label}>
      {g.rows.map((r) => card(r.entry, r.depth))}
    </ul>
  );
  const section = (g: ComponentsGroup, body: ReactNode, action?: ReactNode) => (
    <section key={g.id} className="cmp-group" data-group={g.id} aria-labelledby={`cmp-group-${g.id}`}>
      <div className="cmp-group-head">
        <h4 id={`cmp-group-${g.id}`}>{g.label}</h4>
        {action}
      </div>
      {body}
    </section>
  );

  return (
    <div className="components-panel">
      <div className="panel-head">
        <h3>Components</h3>
        {copied && (
          <Tooltip label={`Copied: ${copied}`} state="Paste it on any page with ⌘V." clipped>
            <span className="cmp-copied" role="status" data-copied>
              <ClipboardCopy aria-hidden="true" />
              <span className="cmp-copied-name">Copied: {copied}</span>
            </span>
          </Tooltip>
        )}
      </div>
      <div className="search cmp-search">
        <Search aria-hidden="true" />
        <input className="input" type="search" placeholder="Search components" aria-label="Search components" value={q} spellCheck={false} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && q && (e.stopPropagation(), setQ(''))} />
        {q && (
          <Tooltip side="right" label="Clear search">
            <button className="icon-btn sm search-clear" aria-label="Clear search" onClick={() => setQ('')}>
              <X />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="segmented cmp-filters" role="group" aria-label="Show">
        {filters.map((f) => (
          <button key={f.id} type="button" aria-pressed={shownFilter === f.id} onClick={() => setFilter(f.id)}>
            <span className="seg-label" data-label={f.label}>
              {f.label}
            </span>
          </button>
        ))}
      </div>
      <div className="panel-body cmp-body" onKeyDown={onListKey}>
        {nothingFound && (
          <div className="cmp-empty" data-empty="search" role="status">
            <p>No components match{q.trim() ? ` “${q.trim()}”` : ''}.</p>
            <div className="cmp-empty-actions">
              <button className="btn btn-sm" onClick={clear}>
                Clear
              </button>
            </div>
          </div>
        )}
        {/* Drawn whether or not anything matched: a group with nothing to show draws nothing, but the theme's, whose
            toggle stays where it was (keeping focus). */}
        {groups.map(group)}
      </div>
      {menu.node}
    </div>
  );
}
