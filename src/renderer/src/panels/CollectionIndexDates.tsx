/**
 * The Show choice in a collection's Index settings (shared/archive-sort.ts, #4227): every published entry, or only
 * those whose date field is today or later, or before today, on its index, its later pages and its term and author
 * pages, whichever layout the index shows. Offered while the collection has a date field of its own. What it lists is
 * worked out on the day the website is published, and says so.
 */
import './PagesPanel.css';
import { archiveDateFields, archiveDatesOf } from '@shared/archive-sort';
import { entryFieldLabel } from '@shared/entry-fields';
import type { ArchiveDates, CollectionDoc } from '@shared/types';
import { useState } from 'react';
import { commitOps, getState, useStore } from '../store';
import { Field } from '../components/ui';

const SHOW_LABEL: Record<ArchiveDates['show'], string> = { upcoming: 'Today or later', past: 'Before today' };

export function CollectionIndexDates(props: { collectionId: string; name: string; settings: CollectionDoc }) {
  const { collectionId, name, settings } = props;
  const fields = archiveDateFields(settings);
  const dates = archiveDatesOf(settings);
  // Each change replaces the whole setting, so it is made from the one the project shows, one at a time, as the Sort
  // choice's are (CollectionIndexSort): while a change is on its way, until the project shows the revision it made (or
  // it is refused), another does nothing; the other control is disabled, the one just used only says so.
  const revision = useStore((st) => st.snapshot?.revision ?? 0);
  const [sending, setSending] = useState<{ revision?: number; used: string } | null>(null);
  const busy = !!sending && (sending.revision === undefined || revision < sending.revision);
  // A setting a hand edit left that its fields cannot give: shown as such, so choosing every entry clears it.
  const damaged = settings.archiveDates !== undefined && !dates;
  if (!fields.length && !damaged) return null;
  const lock = (key: string) => (!busy ? {} : sending?.used === key ? { 'aria-disabled': true as const } : { disabled: true });
  const labelOf = (field: string) => entryFieldLabel({ settings }, field);
  /** Sends a change made from the setting shown, unless the project already holds another (`make` is given the one it holds). */
  const commit = (used: string, make: (now: ArchiveDates | undefined) => ArchiveDates | null | undefined, label: string) => {
    const snapshot = getState().snapshot;
    const now = snapshot?.state.collections[collectionId]?.settings;
    if (busy || !snapshot || !now || JSON.stringify(now.archiveDates) !== JSON.stringify(settings.archiveDates)) return;
    // Nor from date fields the project no longer has as they were shown: the change is made again from those it has.
    if (JSON.stringify(archiveDateFields(now)) !== JSON.stringify(fields)) return;
    const archiveDates = make(archiveDatesOf(now));
    if (archiveDates === undefined) return;
    setSending({ used });
    // Held to the revision it was made on, so main refuses it when another change landed meanwhile.
    void commitOps([{ type: 'collection.update', collectionId, archiveDates }], label, undefined, snapshot.revision).then((r) =>
      setSending(r?.ok ? { revision: r.revision, used } : null)
    );
  };

  const chooseShow = (value: string) => {
    if (!value)
      return commit('show', () => (settings.archiveDates !== undefined ? null : undefined), `Show every entry on the ${name} index`);
    if (value !== 'upcoming' && value !== 'past') return;
    commit(
      'show',
      (now) => (now?.show === value || !fields.length ? undefined : { field: now?.field ?? fields[0], show: value }),
      value === 'upcoming' ? `Show only upcoming entries on the ${name} index` : `Show only past entries on the ${name} index`
    );
  };

  const field = dates ? labelOf(dates.field) : '';
  return (
    <div className="pages-collection-layout" aria-busy={busy || undefined}>
      <div className="pages-collection-lead">
        <Field
          label="Show"
          hint={
            damaged
              ? 'Its saved choice can’t be used (its date field is gone or isn’t a date, or the choice is damaged), so every published entry is listed.'
              : dates
                ? `Entries whose “${field}” is ${dates.show === 'upcoming' ? 'today or later' : 'before today'}, as of the day the site is published.`
                : 'Every published entry.'
          }
          info={
            dates
              ? `Worked out on the day the site is published or exported: every page of the index, how many pages it has, its term and author pages, and their lines in the sitemap. They stay that way as dates pass: ${dates.show === 'upcoming' ? 'an entry whose date has passed stays listed' : 'an entry whose date has just passed is not listed'} until the site is published again. A preview published live keeps the day it was previewed on. Entries without a “${field}” are left out, and every published entry keeps its own page.`
              : undefined
          }
        >
          <select
            className="select sm"
            data-testid={`index-dates-${collectionId}`}
            value={damaged ? '\0' : (dates?.show ?? '')}
            {...lock('show')}
            onChange={(e) => chooseShow(e.target.value)}
          >
            {damaged && (
              <option value={'\0'} disabled>
                A choice it can’t use
              </option>
            )}
            <option value="">Every entry</option>
            {fields.length > 0 &&
              (['upcoming', 'past'] as const).map((show) => (
                <option key={show} value={show}>
                  {SHOW_LABEL[show]}
                </option>
              ))}
          </select>
        </Field>
      </div>
      {dates && fields.length > 1 && (
        <div className="pages-collection-size">
          <Field label="Date field">
            <select
              className="select sm"
              data-testid={`index-dates-field-${collectionId}`}
              value={dates.field}
              {...lock('field')}
              onChange={(e) => {
                const next = e.target.value;
                if (!fields.includes(next)) return;
                commit(
                  'field',
                  (now) => (now && now.field !== next ? { field: next, show: now.show } : undefined),
                  `Pick the ${name} index’s entries by ${labelOf(next)}`
                );
              }}
            >
              {fields.map((f) => (
                <option key={f} value={f}>
                  {labelOf(f)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </div>
  );
}
