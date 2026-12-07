/**
 * Visitor browsing of a collection, as the editor sets it (see shared/collection-browse.ts): what visitors can search,
 * filter and sort by on its index and in each list of it that browses. Shown in the Index settings, and beside a list
 * whose browsing is on.
 */
import './PagesPanel.css';
import { useSyncExternalStore } from 'react';
import type { CollectionBrowse, CollectionDoc } from '@shared/types';
import { MAX_BROWSE_KEYS, browseChoices, storedBrowse, type BrowseFilterKind } from '@shared/collection-browse';
import { commitOps, getState, shownAt, toast, useStore } from '../store';
import { trackApply } from '../lib/pending';
import { SwitchRow } from '../components/ui';

/** What each kind of filter lets visitors do, as the editor says it. */
const FILTER_KIND_HINT: Record<BrowseFilterKind, string> = { choice: 'Pick any', yesno: 'Yes or no', range: 'From and to' };

/** One run of changes to a collection's browsing, saved one at a time: `wanted` is the newest of its choices. */
interface Burst {
  /** The project opening it was made in. */
  opening: string;
  wanted: CollectionBrowse;
  /** The setting its first click was made on. */
  base: CollectionBrowse;
  /** The labels of the choices not yet sent. */
  labels: string[];
}

/**
 * The burst being saved for each collection, whichever panel it was made in: every Visitor browsing panel of that
 * collection (Index settings, a list's) shows its choices and adds to it, and it outlives the panel.
 */
const bursts = new Map<string, Burst>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const changed = () => listeners.forEach((l) => l());

const same = (a: CollectionBrowse | undefined, b: CollectionBrowse | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/** A collection's browsing as the project shows it now, or null when the collection is gone. */
function savedSettings(collectionId: string): CollectionDoc | null {
  return getState().snapshot?.state.collections[collectionId]?.settings ?? null;
}

/**
 * The last save of each collection's browsing main acknowledged, by opening: the next burst waits until the project
 * shows it, so one made on the project shown before, after a wait that ran out, never undoes it.
 */
const acknowledged = new Map<string, { opening: string; revision: number }>();

/**
 * Saves a burst's choices one change at a time (#3057): each change replaces the whole setting, so the next is sent
 * only once the project shows the one before it, carrying every choice made meanwhile. It stops when a change is
 * refused, or when the setting changes elsewhere meanwhile (an Undo, the AI, a collaborator), rather than overwrite it,
 * and says so when that leaves choices unsaved. It runs on when the panel closes, so no choice is lost by leaving it.
 */
async function saveBurst(collectionId: string, burst: Burst, name: string): Promise<void> {
  const { opening } = burst;
  // Saving and leaving the project wait for the whole burst, gaps between its saves included, and hear of any choice
  // it could not save.
  let lost: string | undefined;
  let landed!: () => void;
  trackApply(new Promise((resolve) => (landed = () => resolve(lost ? { ok: false, message: lost } : { ok: true }))));
  const unsaved = (why: string) => {
    if (!burst.labels.length) return;
    lost = `Some of your visitor browsing choices for ${name} were not saved: ${why}`;
    toast(lost, 'error');
  };
  try {
    const before = acknowledged.get(collectionId);
    // Held to the revision it waited for, so it never overwrites what came after either.
    let waited = false;
    if (before?.opening === opening) {
      waited = (getState().snapshot?.revision ?? 0) < before.revision;
      if (!(await shownAt(before.revision, opening))) return unsaved('the project did not show the change before them.');
    }
    let sent: CollectionBrowse | undefined;
    for (let first = true; ; first = false) {
      const s = getState().snapshot;
      if (!s || s.workspaceKey !== opening) return;
      const settings = savedSettings(collectionId);
      if (!settings) return unsaved('the collection was removed.');
      const saved = storedBrowse(settings);
      // Fields the collection no longer offers are left out, as its panels no longer offer them.
      const next = storedBrowse({ ...settings, browse: burst.wanted });
      if (same(next, saved)) return;
      // Made on a setting other than the one shown now: the clicks would undo the change between.
      if (!same(saved, first ? burst.base : sent)) return unsaved('the collection changed meanwhile.');
      const label = burst.labels.length === 1 ? burst.labels[0] : `Change visitor browsing for ${name}`;
      burst.labels = [];
      // After the first, held to the revision checked here, so main refuses it if the setting changed since.
      const r = await commitOps(
        [{ type: 'collection.update', collectionId, browse: next ?? null }],
        label,
        undefined,
        first && !waited ? undefined : s.revision
      );
      // Refused (and said so): the choices made meanwhile were made on top of it, so they go too.
      if (!r?.ok) return unsaved('the change before them was refused.');
      acknowledged.set(collectionId, { opening, revision: r.revision });
      sent = next;
      if (!(await shownAt(r.revision, opening))) return unsaved('the project did not show the change before them.');
    }
  } finally {
    if (bursts.get(collectionId) === burst) bursts.delete(collectionId);
    changed();
    landed();
  }
}

/**
 * What visitors can do with a collection's entries, in their own browser: search their titles, excerpts and card facts,
 * filter by its groupings and its choice, reference, yes/no and number fields, and sort by its title, date and text, number and date
 * fields. `note` says where they can (every page of its index, a list), and `legend` names it (as a heading, with
 * `heading`, where it is one of a form's headed groups). `searchScope` is what its search looks through: every
 * published entry on an index, the entries a list shows on one.
 */
export function CollectionBrowsing(props: {
  collectionId: string;
  name: string;
  settings: CollectionDoc;
  note: string;
  legend?: string;
  heading?: boolean;
  searchScope?: string;
}) {
  const { collectionId, name, settings, note, legend = 'Visitor browsing', heading, searchScope = 'every published entry' } = props;
  const { filters, sorts } = browseChoices(settings);
  // Each click shows at once and is never dropped (#3057): a change made while one is being saved waits for it, and goes
  // with every other choice made meanwhile (saveBurst). Until the burst ends, the controls show its newest choices.
  const opening = useStore((st) => st.snapshot?.workspaceKey ?? '');
  // Each click replaces `wanted`, so the panels showing it draw again.
  const wanted = useSyncExternalStore(subscribe, () => bursts.get(collectionId)?.wanted);
  const live = () => {
    const b = bursts.get(collectionId);
    return b && b.opening === opening ? b : null;
  };
  const now = (wanted && live()?.wanted) || (storedBrowse(settings) ?? {});
  const commit = (change: (was: CollectionBrowse) => CollectionBrowse, label: string) => {
    const burst = live();
    const was = burst?.wanted ?? storedBrowse(settings) ?? {};
    const next = storedBrowse({ ...settings, browse: change(was) }) ?? {};
    if (same(next, was)) return;
    if (burst) {
      burst.wanted = next;
      burst.labels.push(label);
    } else {
      const b: Burst = { opening, wanted: next, base: was, labels: [label] };
      bursts.set(collectionId, b);
      void saveBurst(collectionId, b, name);
    }
    changed();
  };
  // Each list keeps the order the fields are offered in.
  const toggle = (list: 'filters' | 'sort', offered: Array<{ key: string }>, key: string, on: boolean, label: string) =>
    commit((was) => ({ ...was, [list]: offered.map((c) => c.key).filter((k) => (k === key ? on : (was[list] ?? []).includes(k))) }), label);
  // At the most a list takes, the fields not chosen wait until one is unticked.
  const full = (list: 'filters' | 'sort', key: string) => (now[list] ?? []).length >= MAX_BROWSE_KEYS && !(now[list] ?? []).includes(key);
  // Said when it holds back a field, so a field that cannot be ticked is explained.
  const capped = (list: 'filters' | 'sort', offered: number) => offered > MAX_BROWSE_KEYS && (now[list] ?? []).length >= MAX_BROWSE_KEYS;
  const cap = <p className="pages-collection-note">Up to {MAX_BROWSE_KEYS} at once: untick one to choose another.</p>;
  return (
    <fieldset className="pages-collection-browse" aria-busy={wanted && live() ? true : undefined}>
      <legend>{heading ? <h5 className="pages-index-head">{legend}</h5> : legend}</legend>
      <p className="pages-collection-note">{note}</p>
      <SwitchRow
        checked={!!now.search}
        label="Search"
        info={`A search box over ${searchScope}: their titles, excerpts and categories, the facts ready-made cards show, and the options visitors can filter by. Not their full text.`}
        onChange={(on) =>
          commit(
            (was) => ({ ...was, search: on }),
            on ? `Let visitors search the ${name} index` : `Stop letting visitors search the ${name} index`
          )
        }
      />
      <fieldset className="pages-collection-checks">
        <legend>Filters</legend>
        {filters.length ? (
          <>
            <ul>
              {filters.map((f) => (
                <li key={f.key}>
                  <label>
                    <input
                      type="checkbox"
                      checked={(now.filters ?? []).includes(f.key)}
                      disabled={full('filters', f.key)}
                      onChange={(e) =>
                        toggle(
                          'filters',
                          filters,
                          f.key,
                          e.target.checked,
                          e.target.checked
                            ? `Let visitors filter ${name} by ${f.label}`
                            : `Stop letting visitors filter ${name} by ${f.label}`
                        )
                      }
                    />
                    <span className="grow">{f.label}</span>
                    <span className="pages-collection-kind">{FILTER_KIND_HINT[f.kind]}</span>
                  </label>
                </li>
              ))}
            </ul>
            {capped('filters', filters.length) && cap}
          </>
        ) : (
          <p className="pages-collection-note">Add categories, tags or fields in Collection settings first.</p>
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
                  onChange={(e) =>
                    toggle(
                      'sort',
                      sorts,
                      f.key,
                      e.target.checked,
                      e.target.checked ? `Let visitors sort ${name} by ${f.label}` : `Stop letting visitors sort ${name} by ${f.label}`
                    )
                  }
                />
                <span className="grow">{f.label}</span>
              </label>
            </li>
          ))}
        </ul>
        {capped('sort', sorts.length) && cap}
      </fieldset>
    </fieldset>
  );
}
