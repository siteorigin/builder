/**
 * The Components tab (#3469): every component the site has or can use, in one place. The author's own (with their
 * copies nested under the original), the shared header and footer, the active theme's whole catalogue, and the
 * personal library, each card with its picture, at most one badge and how far it reaches. Choosing a card opens it
 * (#3470, lib/component-open): the author's own in Component Studio, the shared header and footer where a page shows
 * them, a theme component on its own over the canvas, read-only; a saved one is only chosen. The card chosen stays
 * drawn pressed beside what it opened. One of the author's own designs (the header and footer's own copies among
 * them) also offers Edit with AI (#3471), which opens it in Component Studio with the chat ready for the request.
 *
 * A site-builder library, not Storybook: no prop tables, docs or stories. Hidden in Content mode. A live session's
 * viewer and collaborator browse it read-only (#3472): each project component sketched (the host's thumbnails are
 * drawn on the host's computer), the theme's from this computer's own copy of its pack, where each is used, and a way
 * to each placement on the host's pages; nothing that makes or changes a definition (definitionActionsOffered).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Component, FileCode2, FileText, LayoutTemplate, Library, PanelBottom, PanelTop, Search, Sparkles, X } from 'lucide-react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { definitionPack } from '@engine/install';
import { getState, setState, toast, useStore } from '../store';
import { componentLibrary, type InstalledEntry, type LibraryEntry } from '../lib/component-library';
import { badgeOf, componentsFilters, componentsView, definitionActionsOffered, reachLine, type ComponentsFilter, type ComponentsGroup } from '../lib/components-view';
import { codeParents, overviewPlaces, showOverviewPlace, type OverviewPlace } from '../lib/component-overview';
import { askAiAboutComponent, openComponentStudio } from '../lib/actions';
import { editWithAiOffered } from '../lib/remote-session';
import { useSavedLibrary } from '../lib/use-saved-library';
import { openComponentEntry, pickedEntry } from '../lib/component-open';
import { aiFeaturesOn } from '../lib/ai-features';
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
  const askOn = useStore(editWithAiOffered);
  const { saved } = useSavedLibrary(open);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ComponentsFilter>('all');
  const [themeInUse, setThemeInUse] = useState(false);
  // The card chosen, in the project it was chosen in: another project, or the component gone, chooses nothing.
  const picked = useStore((s) => s.componentsPicked);
  const st = snap?.state;
  const updates = snap?.themeUpdates;
  const library = useMemo(() => (st ? componentLibrary(st, { saved, updates }) : []), [st, saved, updates]);
  const filters = componentsFilters(dev);
  // Code leaves the filters with Developer mode: its filter then narrows nothing, and All is the one shown chosen.
  const shownFilter = filters.some((f) => f.id === filter) ? filter : 'all';
  const groups = useMemo(() => (st ? componentsView(library, st, { query: q, filter: shownFilter, themeInUse, developerMode: dev }) : []), [library, st, q, shownFilter, themeInUse, dev]);
  if (!snap || !st) return null;
  const selected = picked && picked.opening === snap.workspaceKey ? (pickedEntry(library, picked.key)?.key ?? null) : null;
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
    </div>
  );

  const card = (entry: LibraryEntry, depth: 0 | 1) => {
    const badge = badgeOf(entry);
    const reach = reachLine(entry);
    const on = entry.key === selected;
    // Edit with AI: a design of the project's own, the AI can change and Component Studio can show (code only in
    // Developer mode, as its source is edited there). The theme's own designs stay read-only, and a live session's guest
    // changes no definition and has no Component Studio (#3472), whatever AI the host has allowed it on the page.
    const editable = askOn && !guest && entry.source !== 'catalog' && entry.source !== 'saved' && entry.def.owner === 'project' && (entry.kind === 'managed' || dev) ? entry.def : null;
    return (
      <li key={entry.key} className="cmp-row" data-depth={depth} data-selected={on || undefined}>
        <button
          type="button"
          className="cmp-card"
          aria-pressed={on}
          data-key={entry.key}
          data-source={entry.source}
          aria-label={[entry.name, badge?.label, reach].filter(Boolean).join(', ')}
          onClick={() => openComponentEntry(entry)}
        >
          <span className="insert-lib-pic">
            <CardThumb entry={entry} st={st} active={open} guest={guest} />
          </span>
          <span className="cmp-txt">
            <strong>{entry.name}</strong>
            <small className="cmp-reach">{reach}</small>
          </span>
          {badge && (
            <span className={`badge cmp-badge${badge.tone === 'neutral' ? '' : ` ${badge.tone}`}`} data-badge={badge.kind}>
              {badge.label}
            </span>
          )}
        </button>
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
      <div className="panel-body cmp-body">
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
    </div>
  );
}
