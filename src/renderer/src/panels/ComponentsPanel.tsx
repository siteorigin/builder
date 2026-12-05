/**
 * The Components tab (#3469): every component the site has or can use, in one place. The author's own (with their
 * copies nested under the original), the shared header and footer, the active theme's whole catalogue, and the
 * personal library, each card with its picture, at most one badge and how far it reaches. A card is selected here;
 * what can be done with the one selected comes with the issues that follow (opening it, Edit with AI, Copy).
 *
 * A site-builder library, not Storybook: no prop tables, docs or stories. The host's alone, and hidden in Content mode.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Library, Search, X } from 'lucide-react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { definitionPack } from '@engine/install';
import { setState, useStore } from '../store';
import { componentLibrary, type LibraryEntry } from '../lib/component-library';
import { badgeOf, componentsFilters, componentsView, reachLine, type ComponentsFilter, type ComponentsGroup } from '../lib/components-view';
import { useSavedLibrary } from '../lib/use-saved-library';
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

/** A card's picture: a project component's thumbnail, the theme's preview for one of the theme's, or a saved one's. */
function CardThumb({ entry, st, active }: { entry: LibraryEntry; st: ProjectState; active: boolean }) {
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
  if (entry.def.owner === 'project') return <ComponentThumb definitionId={entry.def.id} active={active} fallback={<DesignSketch def={entry.def} st={st} />} />;
  return <PackThumb def={entry.def} st={st} />;
}

export function ComponentsPanel() {
  const snap = useStore((s) => s.snapshot);
  const open = useStore((s) => s.leftTab === 'components');
  const dev = useStore((s) => !!s.settings?.developerMode);
  const aiOn = useStore(aiFeaturesOn);
  const { saved } = useSavedLibrary(open);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ComponentsFilter>('all');
  const [themeInUse, setThemeInUse] = useState(false);
  // The card selected, in the project it was selected in: another project, or the component gone, selects nothing.
  const [picked, setPicked] = useState<{ opening: string; key: string } | null>(null);
  const st = snap?.state;
  const updates = snap?.themeUpdates;
  const library = useMemo(() => (st ? componentLibrary(st, { saved, updates }) : []), [st, saved, updates]);
  const filters = componentsFilters(dev);
  // Code leaves the filters with Developer mode: its filter then narrows nothing, and All is the one shown chosen.
  const shownFilter = filters.some((f) => f.id === filter) ? filter : 'all';
  const groups = useMemo(() => (st ? componentsView(library, st, { query: q, filter: shownFilter, themeInUse, developerMode: dev }) : []), [library, st, q, shownFilter, themeInUse, dev]);
  if (!snap || !st) return null;
  const selected = picked && picked.opening === snap.workspaceKey && library.some((e) => e.key === picked.key) ? picked.key : null;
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

  // Create component, with Build with AI as its main action: the author names and describes it, and the chat sends the
  // request as one for a new component (componentRequestContext), as Build with AI always does.
  const askAi = () => setState({ modal: { kind: 'new-component', build: true } });

  const ownEmpty = (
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
    return (
      <li key={entry.key} className="cmp-row" data-depth={depth}>
        <button
          type="button"
          className="cmp-card"
          aria-pressed={on}
          data-key={entry.key}
          data-source={entry.source}
          aria-label={[entry.name, badge?.label, reach].filter(Boolean).join(', ')}
          onClick={() => setPicked({ opening: snap.workspaceKey, key: entry.key })}
        >
          <span className="insert-lib-pic">
            <CardThumb entry={entry} st={st} active={open} />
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
      // Narrowed by a search or filter to nothing, the group goes, unless its own toggle is on: it stays to be turned off.
      if (!g.rows.length && searched && !themeInUse) return null;
      return section(g, g.rows.length ? list(g) : <p className="cmp-note">{searched ? 'None of the theme’s components in use match.' : 'None of the theme’s components are in use on this site.'}</p>, toggle);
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
        {nothingFound ? (
          <>
            <div className="cmp-empty" data-empty="search" role="status">
              <p>No components match{q.trim() ? ` “${q.trim()}”` : ''}.</p>
              <div className="cmp-empty-actions">
                <button className="btn btn-sm" onClick={clear}>
                  Clear
                </button>
              </div>
            </div>
            {/* The theme's own toggle stays to be turned off on its own, without clearing the search. */}
            {themeInUse && groups.filter((g) => g.id === 'theme').map(group)}
          </>
        ) : (
          groups.map(group)
        )}
      </div>
    </div>
  );
}
