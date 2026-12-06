/**
 * The Sort choice in a collection's Index settings (shared/archive-sort.ts, #3116): the field its index and term
 * archives list its published entries by, and which way, or the collection's own order. Whichever layout the index
 * shows, ready-made or its own.
 */
import './PagesPanel.css';
import { browseChoices } from '@shared/collection-browse';
import { archiveSortOf } from '@shared/archive-sort';
import type { ArchiveSort, CollectionDoc } from '@shared/types';
import { useState } from 'react';
import { commitOps, getState, useStore } from '../store';
import { Field } from '../components/ui';

/** Each direction, as a field of that kind reads it. */
const DIRECTION_LABEL = {
  text: { asc: 'A to Z', desc: 'Z to A' },
  number: { asc: 'Smallest first', desc: 'Largest first' },
  date: { asc: 'Earliest first', desc: 'Latest first' }
} as const;

export function CollectionIndexSort(props: { collectionId: string; name: string; settings: CollectionDoc }) {
  const { collectionId, name, settings } = props;
  const { sorts } = browseChoices(settings);
  const sort = archiveSortOf(settings);
  // Each change replaces the whole sort, so it is made from the one the project shows, one at a time: while a change is
  // on its way, until the project shows the revision it made (or it is refused), another does nothing. Meanwhile the
  // other control is disabled; the one just used only says so (aria-disabled), since disabling it would take its focus.
  const revision = useStore((st) => st.snapshot?.revision ?? 0);
  const [sending, setSending] = useState<{ revision?: number; used: string } | null>(null);
  const busy = !!sending && (sending.revision === undefined || revision < sending.revision);
  // A sort a hand edit left that its fields cannot give: shown as such, so choosing the collection order clears it.
  const damaged = settings.archiveSort !== undefined && !sort;
  /** Sends a change made from the sort shown, unless the project already holds another (`make` is given the one it holds). */
  const lock = (key: string) => (!busy ? {} : sending?.used === key ? { 'aria-disabled': true as const } : { disabled: true });
  const commit = (used: string, make: (now: ReturnType<typeof archiveSortOf>) => ArchiveSort | null | undefined, label: string) => {
    // Read as the project has it now: a change made from a panel drawn before the last one landed is not sent.
    const snapshot = getState().snapshot;
    const now = snapshot?.state.collections[collectionId]?.settings;
    if (busy || !snapshot || !now || JSON.stringify(now.archiveSort) !== JSON.stringify(settings.archiveSort)) return;
    const archiveSort = make(archiveSortOf(now));
    if (archiveSort === undefined) return;
    setSending({ used });
    // Held to the revision it was made on, so main refuses it when another change (one this panel sent before it was
    // closed and opened again, an Undo, the AI) landed meanwhile, rather than undo that change.
    void commitOps([{ type: 'collection.update', collectionId, archiveSort }], label, undefined, snapshot.revision).then((r) =>
      setSending(r?.ok ? { revision: r.revision, used } : null)
    );
  };

  const chooseField = (field: string) => {
    if (!field)
      return commit('field', () => (settings.archiveSort !== undefined ? null : undefined), `List the ${name} index in its own order`);
    const choice = sorts.find((s) => s.key === field);
    if (choice)
      commit(
        'field',
        (now) => (field === now?.field ? undefined : { field, direction: 'asc' }),
        `Sort the ${name} index by ${choice.label}`
      );
  };

  return (
    <div className="pages-collection-layout" aria-busy={busy || undefined}>
      <div className="pages-collection-lead">
        <Field
          label="Sort entries by"
          hint={
            damaged
              ? 'Its saved field is gone or can’t be sorted by, so entries keep the collection order.'
              : sort
                ? 'Entries without a value go last.'
                : 'The order set in the entries list; newest first if none is set.'
          }
          info={
            sort && !damaged
              ? 'New and edited entries are placed by it on the index, its term pages and the design’s entry lists.'
              : undefined
          }
        >
          <select
            className="select sm"
            data-testid={`index-sort-${collectionId}`}
            value={damaged ? '\0' : (sort?.field ?? '')}
            {...lock('field')}
            onChange={(e) => chooseField(e.target.value)}
          >
            {damaged && (
              <option value={'\0'} disabled>
                A field it cannot sort by
              </option>
            )}
            <option value="">Collection order</option>
            {sorts.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {sort && (
        <div className="pages-collection-size">
          <Field label="Direction">
            <select
              className="select sm"
              data-testid={`index-sort-direction-${collectionId}`}
              value={sort.direction}
              {...lock('direction')}
              onChange={(e) => {
                const direction = e.target.value as ArchiveSort['direction'];
                commit(
                  'direction',
                  (now) => (now && now.field === sort.field && now.direction !== direction ? { field: now.field, direction } : undefined),
                  `Sort the ${name} index ${DIRECTION_LABEL[sort.kind][direction].toLowerCase()}`
                );
              }}
            >
              {(['asc', 'desc'] as const).map((d) => (
                <option key={d} value={d}>
                  {DIRECTION_LABEL[sort.kind][d]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </div>
  );
}
