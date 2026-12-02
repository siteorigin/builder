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
  // on its way, until the project shows the revision it made (or it is refused), another does nothing.
  const revision = useStore((st) => st.snapshot?.revision ?? 0);
  const [sending, setSending] = useState<{ revision?: number } | null>(null);
  const busy = !!sending && (sending.revision === undefined || revision < sending.revision);
  const commit = (archiveSort: ArchiveSort | null, label: string) => {
    if (busy || !getState().snapshot?.state.collections[collectionId]) return;
    setSending({});
    void commitOps([{ type: 'collection.update', collectionId, archiveSort }], label).then((r) => setSending(r?.ok ? { revision: r.revision } : null));
  };

  const chooseField = (field: string) => {
    if (!field) return sort && commit(null, `List the ${name} index in its own order`);
    const choice = sorts.find((s) => s.key === field);
    if (!choice || field === sort?.field) return;
    commit({ field, direction: 'asc' }, `Sort the ${name} index by ${choice.label}`);
  };

  return (
    <div className="pages-collection-layout" aria-busy={busy || undefined}>
      <div className="pages-collection-size">
        <Field label="Sort entries by" hint={sort ? 'Entries without a value go last. New and edited entries take their place by it.' : 'The order set in the entries list, else newest first.'}>
          <select className="select sm" data-testid={`index-sort-${collectionId}`} value={sort?.field ?? ''} disabled={busy} onChange={(e) => chooseField(e.target.value)}>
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
              disabled={busy}
              onChange={(e) => {
                const direction = e.target.value as ArchiveSort['direction'];
                if (direction !== sort.direction) commit({ field: sort.field, direction }, `Sort the ${name} index ${DIRECTION_LABEL[sort.kind][direction].toLowerCase()}`);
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
