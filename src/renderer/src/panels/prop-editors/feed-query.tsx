import type { PropSchema, ProjectState } from '@shared/types';
import { useStore } from '../../store';
import { contentMode } from '../../lib/content-mode';
import { Field } from '../../components/ui';
import { type EntryQuery, entriesLackPages, feedCollection, publishedEntries, pinState, pinnedAlone, termsNamed } from '@shared/entry-feed';
import { entryTitleCounts, entryPickerLabel, findEntry, isScheduledEntry } from '@shared/collections';
import { scheduledMoment } from '@shared/dates';
import { sampleQuery } from '@shared/model';

/** The properties of a post feed's placement that name a collection, its terms and a pinned entry, chosen by name (see FeedQueryField). */
export const FEED_QUERY_PICKS = ['collection', 'category', 'tag', 'entry'] as const;

export type FeedQueryPick = (typeof FEED_QUERY_PICKS)[number];

/**
 * A post feed's collection, category, tag or pinned entry, chosen by name from the project's collections, their terms
 * and their published entries rather than typed as an ID. Empty is the default: the blog (in a layout, the entry's own
 * collection), every category, every tag, the automatic choice. A value that names nothing in the project stays listed,
 * marked as not found, until another is chosen; a pinned entry that cannot show says why.
 */
export function FeedQueryField({
  prop,
  label,
  value,
  query: own,
  layout,
  state,
  onChange
}: {
  prop: FeedQueryPick;
  label: string;
  value: unknown;
  query: EntryQuery;
  layout?: { collectionId: string; nodeId: string; properties: Record<string, PropSchema> };
  state: ProjectState;
  onChange: (v: string) => void;
}) {
  const current = typeof value === 'string' ? value.trim() : '';
  // In a layout, the terms offered are those of the collection the preview shows: the query as read on its entry.
  const templateMode = useStore((s) => s.templateMode);
  // In Content mode each of these is part of the design: drawn unavailable, the saved choice still shown (#6525).
  const locked = useStore((s) => contentMode(s.snapshot));
  const layoutOf = layout?.collectionId;
  const sampleId = layout && templateMode?.entryId ? templateMode.entryId : undefined;
  const query = (layout && sampleId && sampleQuery(state, layout.collectionId, sampleId, layout.nodeId, layout.properties)) || own;
  const where = layoutOf ? { entry: { collectionId: layoutOf, entryId: sampleId ?? '' } } : {};
  const collection = feedCollection(state, query, where);
  let options: Array<{ value: string; label: string }>;
  let selected = current;
  let hint: string | undefined;
  if (prop === 'collection') {
    const auto = feedCollection(state, { collection: '' }, where);
    const all = Object.values(state.collections ?? {})
      .map((c) => ({ value: c.settings.id, label: c.settings.name }))
      .sort((a, b) => a.label.localeCompare(b.label));
    options = [
      {
        value: '',
        label: !all.length
          ? 'No collection yet'
          : layoutOf
            ? `This entry’s collection${auto ? ` (${auto.settings.name})` : ''}`
            : auto
              ? `The blog (${auto.settings.name})`
              : 'The blog'
      },
      ...all
    ];
  } else if (prop === 'entry') {
    // The collection's published entries, by title (and address where two share one); with no collection, nothing to pin.
    if (!collection && !current) return null;
    const listed = collection ? publishedEntries(state, collection) : [];
    const titles = collection ? entryTitleCounts(collection) : undefined;
    options = [{ value: '', label: 'Automatic' }, ...listed.map((e) => ({ value: e.id, label: entryPickerLabel(collection!, e, titles) }))];
    const pin = pinState(state, { ...query, entry: current }, where);
    if (current && !listed.some((e) => e.id === current)) {
      // A pin that cannot show stays selected, saying why, until another is chosen or it is set back to automatic.
      const found = findEntry(state, current);
      const why = !found
        ? 'no longer exists'
        : found.collection.settings.id !== collection?.settings.id
          ? `in ${found.collection.settings.name}`
          : pin === 'draft'
            ? 'draft'
            : pin === 'unlisted'
              ? 'no page on the site'
              : 'scheduled';
      options.push({ value: current, label: `${found ? `“${found.entry.title}”` : `“${current}”`} (${why})` });
    }
    // When a pin still waiting for its scheduled time is due.
    const pinned = current ? findEntry(state, current)?.entry : undefined;
    const due = pinned && isScheduledEntry(pinned) ? scheduledMoment(pinned.publishAt, state.site.language) : undefined;
    const alone = !!due && !!layoutOf && layoutOf === collection?.settings.id && pinnedAlone(state, layoutOf, current);
    hint =
      pin === 'shown'
        ? 'Shown in place of the automatic choice, whatever the category and tag.'
        : collection && pin !== 'elsewhere' && entriesLackPages(collection)
          ? `The entries in ${collection.settings.name} have no pages of their own, so none can show here.`
          : alone && (pin === 'here' || pin === 'scheduled')
            ? `Scheduled for ${due}, but no other entry will have a page to show it on by then, and its own page leaves it out.`
            : pin === 'here'
              ? due
                ? `Left out on its own page. The layout’s other entries’ pages show it from the first publish after ${due}.`
                : 'Left out on its own page; shown on the layout’s other entries’ pages.'
              : pin === 'scheduled'
                ? `Scheduled for ${due}. The first publish after that includes it. The section is empty until that publish${locked ? '.' : ': to fill it sooner, choose another, or Automatic.'}`
                : current
                  ? `It cannot show here, so the section is empty${locked ? '.' : ': choose another, or Automatic.'}`
                  : collection && !listed.length
                    ? `Nothing in ${collection.settings.name} is published yet.`
                    : undefined;
  } else {
    // With no collection (none at all, or one that is not there) there is nothing to filter: the list above says so
    // and offers the fix.
    if (!collection && !current) return null;
    const taxonomy = prop === 'category' ? 'categories' : 'tags';
    const terms =
      (collection && Object.hasOwn(collection.settings.taxonomies ?? {}, taxonomy)
        ? collection.settings.taxonomies[taxonomy].terms
        : undefined) ?? {};
    options = [
      { value: '', label: prop === 'category' ? 'Every category' : 'Every tag' },
      ...Object.entries(terms).map(([id, t]) => ({ value: id, label: t.label || id }))
    ];
    if (current && collection) {
      // Saved by name, or several at once ("News, Craft"): the one term it names is selected; several stay as written.
      const found = termsNamed(collection, taxonomy, current);
      selected = found.length === 1 ? found[0] : current;
      if (found.length > 1) options.push({ value: current, label: current });
    }
    // Said only of a collection that exists: with none, the list above already says so and offers the fix.
    if (collection && !Object.keys(terms).length)
      hint = `${collection.settings.name} has no ${prop === 'category' ? 'categories' : 'tags'} yet.`;
    // A pinned entry shows whatever this says: it chooses again once the pin is set back to Automatic.
    if (own.entry) hint = `Applies only while Pinned entry is Automatic.${hint ? ` ${hint}` : ''}`;
  }
  if (selected && !options.some((o) => o.value === selected)) options.push({ value: selected, label: `“${selected}” (not found)` });
  // Nothing to choose but the default: drawn unavailable, unless a saved value is still there to be cleared.
  const dead = options.length === 1 && !selected;
  if (locked && !dead) {
    const unlock = `Unlock design editing to change ${prop === 'entry' ? 'the pinned entry' : 'it'}.`;
    hint = hint ? `${hint} ${unlock}` : unlock;
  }
  return (
    <Field label={label} hint={hint}>
      <select
        className="select"
        value={selected}
        data-feed-pick={prop}
        disabled={dead || locked}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
