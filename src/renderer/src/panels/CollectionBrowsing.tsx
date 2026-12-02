/**
 * Visitor browsing of a collection, as the editor sets it (see shared/collection-browse.ts): what visitors can search,
 * filter and sort by on its index and in each list of it that browses. Shown in the Index settings, and beside a list
 * whose browsing is on.
 */
import './PagesPanel.css';
import { useRef, useState } from 'react';
import type { CollectionBrowse, CollectionDoc } from '@shared/types';
import { MAX_BROWSE_KEYS, browseChoices, storedBrowse, type BrowseFilterKind } from '@shared/collection-browse';
import { commitOps, getState, shownAt, toast } from '../store';
import { trackApply } from '../lib/pending';
import { SwitchRow } from '../components/ui';

/** What each kind of filter lets visitors do, as the editor says it. */
const FILTER_KIND_HINT: Record<BrowseFilterKind, string> = { choice: 'Pick any', yesno: 'Yes or no', range: 'From and to' };

/** One run of changes to a collection's browsing, saved one at a time: `wanted` is the newest of its choices. */
interface Burst {
  collectionId: string;
  wanted: CollectionBrowse;
  /** The labels of the choices not yet sent. */
  labels: string[];
}

const same = (a: CollectionBrowse | undefined, b: CollectionBrowse | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/** A collection's browsing as the project shows it now, or null when the collection is gone. */
function savedSettings(collectionId: string): CollectionDoc | null {
  return getState().snapshot?.state.collections[collectionId]?.settings ?? null;
}

/**
 * Saves a burst's choices one change at a time (#3057): each change replaces the whole setting, so the next is sent
 * only once the project shows the one before it, carrying every choice made meanwhile. It stops when a change is
 * refused, or when the setting changes elsewhere meanwhile (an Undo, the AI, a collaborator), rather than overwrite it,
 * and says so when that leaves choices unsaved. It runs on when the panel closes, so no choice is lost by leaving it.
 */
async function saveBurst(burst: Burst, name: string, done: () => void): Promise<void> {
  const { collectionId } = burst;
  const opening = getState().snapshot?.workspaceKey;
  // Saving and leaving the project wait for the whole burst, gaps between its saves included.
  let landed!: () => void;
  trackApply(new Promise((resolve) => (landed = () => resolve({ ok: true }))));
  const unsaved = (why: string) => {
    if (burst.labels.length) toast(`Some of your visitor browsing choices for ${name} were not saved: ${why}`, 'error');
  };
  try {
    let sent: CollectionBrowse | undefined;
    for (let first = true; ; first = false) {
      const s = getState().snapshot;
      const settings = savedSettings(collectionId);
      if (!s || !settings || s.workspaceKey !== opening) return;
      const saved = storedBrowse(settings);
      if (!first && !same(saved, sent)) return unsaved('the collection changed meanwhile.');
      // Fields the collection no longer offers are left out.
      const next = storedBrowse({ ...settings, browse: burst.wanted });
      if (same(next, saved)) return;
      const label = burst.labels.length === 1 ? burst.labels[0] : `Change visitor browsing for ${name}`;
      burst.labels = [];
      // After the first, held to the revision checked here, so main refuses it if the setting changed since.
      const r = await commitOps([{ type: 'collection.update', collectionId, browse: next ?? null }], label, undefined, first ? undefined : s.revision);
      // Refused (and said so): the choices made meanwhile were made on top of it, so they go too.
      if (!r?.ok) return unsaved('the change before them was refused.');
      sent = next;
      if (!(await shownAt(r.revision, r.workspaceKey))) return unsaved('the project did not show the change before them.');
    }
  } finally {
    landed();
    done();
  }
}

/**
 * What visitors can do with a collection's entries, in their own browser: search their titles, excerpts and card facts,
 * filter by its groupings and its choice, reference, yes/no and number fields, and sort by its title, date and text, number and date
 * fields. `note` says where they can (every page of its index, a list), and `legend` names it.
 */
export function CollectionBrowsing(props: { collectionId: string; name: string; settings: CollectionDoc; note: string; legend?: string }) {
  const { collectionId, name, settings, note, legend = 'Visitor browsing' } = props;
  const { filters, sorts } = browseChoices(settings);
  // Each click shows at once and is never dropped (#3057): a change made while one is being saved waits for it, and goes
  // with every other choice made meanwhile (saveBurst). Until the burst ends, the controls show its newest choices.
  const burst = useRef<Burst | null>(null);
  const [shown, setShown] = useState<{ burst: Burst; wanted: CollectionBrowse } | null>(null);
  const mine = shown && shown.burst.collectionId === collectionId ? shown : null;
  const now = mine?.wanted ?? storedBrowse(settings) ?? {};
  const commit = (change: (was: CollectionBrowse) => CollectionBrowse, label: string) => {
    const wanted = storedBrowse({ ...settings, browse: change(now) }) ?? {};
    if (same(wanted, now)) return;
    const running = burst.current?.collectionId === collectionId ? burst.current : null;
    if (running) {
      running.wanted = wanted;
      running.labels.push(label);
      setShown({ burst: running, wanted });
      return;
    }
    const b: Burst = { collectionId, wanted, labels: [label] };
    burst.current = b;
    setShown({ burst: b, wanted });
    void saveBurst(b, name, () => {
      if (burst.current === b) burst.current = null;
      setShown((was) => (was?.burst === b ? null : was));
    });
  };
  // Each list keeps the order the fields are offered in.
  const toggle = (list: 'filters' | 'sort', offered: Array<{ key: string }>, key: string, on: boolean, label: string) =>
    commit((was) => ({ ...was, [list]: offered.map((c) => c.key).filter((k) => (k === key ? on : (was[list] ?? []).includes(k))) }), label);
  // At the most a list takes, the fields not chosen wait until one is unticked.
  const full = (list: 'filters' | 'sort', key: string) => (now[list] ?? []).length >= MAX_BROWSE_KEYS && !(now[list] ?? []).includes(key);
  return (
    <fieldset className="pages-collection-browse" aria-busy={mine ? true : undefined}>
      <legend>{legend}</legend>
      <p className="pages-collection-note">{note}</p>
      <SwitchRow
        checked={!!now.search}
        label="Search"
        hint="Visitors search the entries’ titles, excerpts and categories, the facts the index’s ready-made cards show, and the options they can filter by."
        onChange={(on) => commit((was) => ({ ...was, search: on }), on ? `Let visitors search the ${name} index` : `Stop letting visitors search the ${name} index`)}
      />
      <fieldset className="pages-collection-checks">
        <legend>Filters</legend>
        {filters.length ? (
          <ul>
            {filters.map((f) => (
              <li key={f.key}>
                <label>
                  <input
                    type="checkbox"
                    checked={(now.filters ?? []).includes(f.key)}
                    disabled={full('filters', f.key)}
                    onChange={(e) => toggle('filters', filters, f.key, e.target.checked, e.target.checked ? `Let visitors filter ${name} by ${f.label}` : `Stop letting visitors filter ${name} by ${f.label}`)}
                  />
                  <span className="grow">{f.label}</span>
                  <span className="pages-collection-kind">{FILTER_KIND_HINT[f.kind]}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pages-collection-note">Add a grouping, or a choice, reference, yes/no or number field, to filter by.</p>
        )}
      </fieldset>
      <fieldset className="pages-collection-checks">
        <legend>Sorting</legend>
        <ul>
          {sorts.map((f) => (
            <li key={f.key}>
              <label>
                <input
                  type="checkbox"
                  checked={(now.sort ?? []).includes(f.key)}
                  disabled={full('sort', f.key)}
                  onChange={(e) => toggle('sort', sorts, f.key, e.target.checked, e.target.checked ? `Let visitors sort ${name} by ${f.label}` : `Stop letting visitors sort ${name} by ${f.label}`)}
                />
                <span className="grow">{f.label}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
    </fieldset>
  );
}
