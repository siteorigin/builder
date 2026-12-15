import { type ReactNode, useId, useRef, useState, useEffect } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ListProp, ProjectState } from '@shared/types';
import { isEntryBinding } from '@shared/types';
import { setState, useStore } from '../../store';
import type { ListPlace } from '../../lib/reveal';
import { announcementText } from '../../lib/announce';
import {
  feedLimit,
  entryQuery,
  choosesEntries,
  ENTRY_QUERY_PROPS,
  entriesLackPages,
  feedCollection,
  listedEntries,
  publishedEntries,
  termsNamed,
  type EntryQuery,
  pinState,
  type PinState,
  hasCollections,
  LEAVE_OUT_PROP,
  placedQuery,
  SKIP_SHOWN_PROP
} from '@shared/entry-feed';
import { findEntry } from '@shared/collections';
import { scheduledMoment } from '@shared/dates';
import { collectionDesignOffered, openPost } from '../../lib/actions';
import { openEditorDestination } from '../../lib/open-destination';
import { contentMode } from '../../lib/content-mode';
import { resolveRef, placedFeedRows, sampleQuery, sampleTree, treeFor } from '@shared/model';
import { propRuleState } from '@shared/prop-rules';

/** Open the Content panel, where a blog or other collection is started. */
function openContentPanel() {
  setState({ leftTab: 'posts' });
}

/** A computed list's row: what it shows, and where selecting it goes. */
export interface ComputedRow {
  id: string;
  title: string;
  meta?: string;
  open: () => void;
}

/** Why a computed list shows nothing here, and the one thing that changes that. */
interface ComputedEmpty {
  text: ReactNode;
  action?: { label: string; run: () => void };
}

/**
 * The rows a computed list shows, each a button that opens where that item is changed, or why it shows none. The
 * count says how many of the items that could show are shown; one row (a featured post) is shown without a number.
 */
export function ComputedRows({
  label,
  rows,
  total,
  source,
  opens,
  rule,
  empty,
  single
}: {
  label: string;
  rows: ComputedRow[];
  total?: number;
  source?: ReactNode;
  opens: string;
  rule: string;
  empty: ComputedEmpty;
  single?: boolean;
}) {
  const labelId = useId();
  const opensId = useId();
  const listRef = useRef<HTMLOListElement>(null);
  // A featured post shows one row, unnumbered; its count still says how many it was chosen from.
  const counted = rows.length > 0 && total !== undefined && (!single || total > 1);
  // What the list shows now, said once each time a setting changes it (never on first showing).
  const summary = rows.length
    ? `${label}:${total === undefined ? '' : ` ${total > rows.length ? `${rows.length} of ${total}` : rows.length} shown.`}${source ? ` ${source}` : ''}`
    : typeof empty.text === 'string'
      ? empty.text
      : '';
  const [said, setSaid] = useState({ text: '', count: 0 });
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSaid((s) => announcementText(summary, s.count) ?? s);
  }, [summary]);
  // An empty state's fix (show every category, say) fills the list in place: focus goes to its first row, where the
  // button it was on was.
  const recovering = useRef(false);
  useEffect(() => {
    if (!recovering.current || !rows.length) return;
    recovering.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) listRef.current?.querySelector<HTMLButtonElement>('.computed-row')?.focus();
  }, [rows.length]);
  return (
    <div className="field computed-list-body">
      <div className="field-label" id={labelId}>
        <span className="grow">{label}</span>
        {counted && (
          <span className="insp-count">
            <span aria-hidden="true">{total !== undefined && total > rows.length ? `${rows.length} of ${total}` : rows.length}</span>
            <span className="sr-only">
              {total !== undefined && total > rows.length ? `${rows.length} shown of ${total}` : `${rows.length} shown`}
            </span>
          </span>
        )}
      </div>
      {source && <p className="computed-source">{source}</p>}
      {rows.length ? (
        <ol ref={listRef} className={`computed-rows${single ? ' single' : ''}`} aria-labelledby={labelId}>
          {rows.map((r, i) => (
            <li key={r.id}>
              {/* Named by its title; its date and where it opens are its description. */}
              <button
                type="button"
                className="computed-row"
                aria-labelledby={`${opensId}-t${i}`}
                aria-describedby={[r.meta ? `${opensId}-m${i}` : '', opensId].filter(Boolean).join(' ')}
                onClick={r.open}
              >
                {!single && (
                  <span className="computed-row-num" aria-hidden="true">
                    {i + 1}
                  </span>
                )}
                <span className="computed-row-text">
                  <span className="computed-row-title" id={`${opensId}-t${i}`}>
                    {r.title}
                  </span>
                  {r.meta && (
                    <span className="computed-row-meta" id={`${opensId}-m${i}`}>
                      {r.meta}
                    </span>
                  )}
                </span>
                <ChevronRight className="computed-row-go" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <div className="computed-empty">
          <p>{empty.text}</p>
          {empty.action && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                recovering.current = true;
                empty.action!.run();
              }}
            >
              {empty.action.label}
            </button>
          )}
        </div>
      )}
      <span className="sr-only" role="status">
        {said.text}
      </span>
      {rows.length > 0 && (
        <p className="computed-opens field-hint">
          <span id={opensId}>{opens}</span> {rule}
        </p>
      )}
    </div>
  );
}

/** A date and a byline as a row's quiet second line: "21 Nov 2026 by Ana Ruiz", or either alone. */
export const rowMeta = (date?: string, byline?: string) => {
  const d = date?.trim();
  const b = byline?.trim();
  return d && b ? `${d} by ${b}` : d || b || undefined;
};

/**
 * A computed list (a post feed): what it shows where it is placed, and where each of those things is changed. It holds nothing of its own to edit; `setProp` changes the placement's other settings,
 * so an empty list can offer the one change that fills it (show every category, use the blog).
 */
export function ComputedList({
  name,
  schema,
  state,
  place,
  setProps
}: {
  name: string;
  schema: ListProp;
  state: ProjectState;
  place?: ListPlace;
  setProps?: (patch: Record<string, unknown>, label: string) => void;
}) {
  const limit = feedLimit(schema);
  // In Content mode what a feed shows is part of the design: an empty one says so and offers no change of it (#6525).
  const locked = useStore((s) => contentMode(s.snapshot));
  // Whether Collection settings can be opened here: not in Content mode, a guest's editor or a read-only project.
  const settingsOffered = useStore(collectionDesignOffered);
  const node = place ? resolveRef(state, place.ref).node : undefined;
  const instance = node?.kind === 'instance' ? node : undefined;
  const properties = (instance && state.components[instance.definitionId]?.properties) || {};
  const props = (instance?.props ?? {}) as Record<string, unknown>;
  // In a collection's layout, the rows of the entry the canvas shows it on.
  const templateMode = useStore((s) => s.templateMode);
  const inLayout = place?.ref.owner.kind === 'template';
  const sample =
    templateMode && inLayout && !place!.ref.instancePath.length ? { entryId: templateMode.entryId, nodeId: place!.ref.nodeId } : undefined;
  // The placement itself when it is on its page or layout, not inside a design: a feed there may leave out what the
  // feeds above it list (#5748).
  const placementId = place && !place.ref.instancePath.length ? place.ref.nodeId : undefined;
  const raw = placedFeedRows(state, schema, place?.ref.owner, properties, props, sample, placementId) as unknown as Array<{
    id: string;
    title: string;
    date?: string;
    dateLabel?: string;
    byline?: string;
    excerpt?: string;
  }>;
  const single = limit === 1;
  if (schema.feed === 'entries') {
    // In a layout, the entry the canvas shows it on: the rows, the count and the summary all read the query as the
    // placement reads it there (a category read from that entry, say).
    const layoutId = inLayout ? place!.ref.owner.id : undefined;
    const shown = layoutId && sample?.entryId ? sampleQuery(state, layoutId, sample.entryId, sample.nodeId, properties) : undefined;
    const chosen = shown ?? entryQuery(properties, props);
    // A layout read of the entry with no entry to read it on: the rows are every entry's, so no count is given.
    const unread = !!layoutId && !shown && ENTRY_QUERY_PROPS.some((k) => choosesEntries(properties, k) && isEntryBinding(props[k]));
    const where = layoutId ? { entry: { collectionId: layoutId, entryId: sample?.entryId ?? '' } } : {};
    // Less what the feeds placed above it list, where it asks to and its page is known (#5748): the count, the fixes
    // and the summary all read it so.
    const pageTree =
      !chosen.skipShown || !place || place.ref.owner.kind === 'component'
        ? undefined
        : layoutId
          ? sample?.entryId
            ? sampleTree(state, layoutId, sample.entryId)
            : undefined
          : treeFor(state, place.ref.owner);
    const query = placedQuery(state, pageTree, placementId, chosen, where);
    const collection = feedCollection(state, query, where);
    const named = collection?.settings.name ?? 'the blog';
    // Every entry that could show here, before the placement's own number and the list's limit; and the same with the
    // entry this layout page shows put back, which tells a filter matching only that entry from one matching nothing.
    const total = collection ? listedEntries(state, { ...query, count: undefined }, where).entries.length : 0;
    const withHere =
      collection && layoutId
        ? listedEntries(state, { ...query, count: undefined }, { entry: { collectionId: layoutId, entryId: '' } }).entries.length
        : total;
    const published = collection ? publishedEntries(state, collection).length : 0;
    const fallback = feedCollection(state, { collection: '' }, where);
    const rows: ComputedRow[] = raw.map((r) => ({
      id: r.id,
      title: r.title,
      meta: rowMeta(r.dateLabel, r.byline),
      open: () => {
        // Each row's own collection: one read from the entry a layout is shown on can be another.
        const found = findEntry(state, r.id);
        if (found) void openPost(found.collection.settings.id, r.id);
      }
    }));
    // A filter by the names its terms have now, as the selects show them; a value naming no term, as it was written.
    const termWords = (taxonomy: 'categories' | 'tags', wanted: string) => {
      const terms =
        collection && Object.hasOwn(collection.settings.taxonomies ?? {}, taxonomy)
          ? collection.settings.taxonomies[taxonomy].terms
          : undefined;
      const ids = collection && wanted ? termsNamed(collection, taxonomy, wanted) : [];
      return ids.length ? ids.map((id) => `“${terms?.[id]?.label || id}”`).join(' or ') : `“${wanted}”`;
    };
    const missingTerm = (taxonomy: 'categories' | 'tags', wanted: string) =>
      !!collection && !!wanted && !termsNamed(collection, taxonomy, wanted).length;
    const inWords = query.category ? `in ${termWords('categories', query.category)}` : '';
    const taggedWords = query.tag ? `tagged ${termWords('tags', query.tag)}` : '';
    // A filter read from each entry (in a layout) is changed in Entry content, never cleared from here.
    const bound = (prop: string) => isEntryBinding(props[prop]);
    // How many could show with `patch` applied: a fix is offered only when it would fill the list.
    const after = (patch: Partial<EntryQuery>) =>
      collection ? listedEntries(state, { ...query, ...patch, count: undefined }, where).entries.length : 0;
    const fix = (patch: Partial<EntryQuery>, words: string): ComputedEmpty['action'] =>
      setProps && after(patch) > 0 && !Object.keys(patch).some(bound) ? { label: words, run: () => setProps(patch, words) } : undefined;
    const another = 'Publish another entry to fill it.';
    // The feed's own collection, never whichever one Content showed last (#6499).
    const openCollection: ComputedEmpty['action'] = collection && {
      label: `Open ${named}`,
      run: () => openEditorDestination({ kind: 'collection', collectionId: collection.settings.id })
    };
    const unlockToChange = (text: string, what: string) => `${text} Unlock design editing to change ${what}.`;
    const filterFix = (patch: Partial<EntryQuery>, words: string, text: string): ComputedEmpty => {
      const action = fix(patch, words);
      if (action) {
        if (!locked) return { text, action };
        const filter = 'category' in patch && 'tag' in patch ? 'filters' : 'category' in patch ? 'category filter' : 'tag filter';
        return { text: unlockToChange(text, `the ${filter}`) };
      }
      // Clearing it would not help: in a layout, the page's own entry is all there is; or the filter is read from each
      // entry.
      if (Object.keys(patch).some(bound)) return { text: `${text} That filter is read from each entry, in Entry content.` };
      return { text: `${text} ${another}`, action: openCollection };
    };
    const both = !!(query.category && query.tag);
    // A pinned entry stands in for the automatic choice: when it cannot show, the list is empty for that reason alone.
    const pin = pinState(state, query, where);
    const pinned = query.entry ? findEntry(state, query.entry) : undefined;
    const pinWords: Partial<Record<PinState, string>> = {
      missing: 'The pinned entry no longer exists.',
      elsewhere: `The pinned entry, “${pinned?.entry.title}”, is in ${pinned?.collection.settings.name}, not ${named}.`,
      draft: `The pinned entry, “${pinned?.entry.title}”, is a draft. Publish it to show it here.`,
      unlisted: `The pinned entry, “${pinned?.entry.title}”, has no page on the site.`,
      here: 'The pinned entry is the one this page shows, and a list leaves that one out.',
      scheduled: `The pinned entry, “${pinned?.entry.title}”, is scheduled for ${scheduledMoment(pinned?.entry.publishAt, state.site.language)}. The first publish after that includes it.`
    };
    // A term the collection lacks: in Content mode no published entry can bring it back, only a change of the filter.
    const missingTermFix = (patch: Partial<EntryQuery>, words: string, text: string): ComputedEmpty =>
      locked && !Object.keys(patch).some(bound)
        ? { text: unlockToChange(text, `the ${'category' in patch ? 'category' : 'tag'} filter`) }
        : filterFix(patch, words, text);
    // Every entry it could show is one a feed above it lists, which it leaves out (#5748): showing them here too fills it.
    const skippedAll =
      !!query.except?.length &&
      !!collection &&
      listedEntries(state, { ...query, except: undefined }, where, Number.isFinite(limit) ? limit : undefined).entries.length > 0;
    const skippedEmpty: ComputedEmpty = {
      text: 'Every entry it could show is already listed by a section above it, and this list leaves those out.',
      ...(setProps && !locked && !bound(SKIP_SHOWN_PROP)
        ? { action: { label: 'Show them here too', run: () => setProps({ [SKIP_SHOWN_PROP]: false }, 'Show entries shown above') } }
        : {})
    };
    if (locked && !bound(SKIP_SHOWN_PROP)) skippedEmpty.text = `${skippedEmpty.text} Unlock design editing to show them here too.`;
    // The one entry it leaves out by its link is the only one it could show (#6717): clearing that fills it.
    const leaveOutTitle = query.leaveOut && !query.entry ? findEntry(state, query.leaveOut)?.entry.title?.trim() : undefined;
    const leftOutAll =
      !!query.leaveOut &&
      !query.entry &&
      !!collection &&
      listedEntries(state, { ...query, leaveOut: undefined }, where, Number.isFinite(limit) ? limit : undefined).entries.length > 0;
    // One it must leave out (a required link) can only be changed to another, never cleared.
    const placedDef = instance ? state.components[instance.definitionId] : undefined;
    const leaveOutRequired =
      (Object.hasOwn(properties, LEAVE_OUT_PROP) && properties[LEAVE_OUT_PROP]?.required === true) ||
      (!!placedDef && propRuleState(placedDef, { props, variants: instance?.variants }).requiredByRule(LEAVE_OUT_PROP) === true);
    const leftOutEmpty: ComputedEmpty = {
      text: `The only entry it could show${leaveOutTitle ? `, “${leaveOutTitle}”,` : ''} is the one it leaves out.`,
      ...(setProps && !locked && !bound(LEAVE_OUT_PROP) && !leaveOutRequired
        ? {
            action: {
              label: 'Show it here too',
              run: () => setProps({ [LEAVE_OUT_PROP]: { type: 'none', target: '' } }, 'Show the entry left out')
            }
          }
        : {})
    };
    if (leaveOutRequired) leftOutEmpty.text = `${leftOutEmpty.text} Choose another entry for it to leave out, or publish another entry.`;
    else if (locked && !bound(LEAVE_OUT_PROP)) leftOutEmpty.text = `${leftOutEmpty.text} Unlock design editing to show it here too.`;
    // Entries are ready, but with no pages of their own no pin, filter or publishing brings one here. A pin or filter
    // that would keep the list empty even with them is named too.
    const pagesOff = !!collection && pin !== 'elsewhere' && entriesLackPages(collection);
    const pagesOffText = [
      `The entries in ${named} have no pages of their own, which this list needs.`,
      settingsOffered
        ? `Turn on “A page for each entry” in the Collection settings of ${named}. To keep them without pages, use a section whose list shows a collection instead.`
        : `“A page for each entry” is off in the Collection settings of ${named}.${locked ? ' Unlock design editing to turn it on.' : ''}`,
      ...(pin === 'draft' ? [`The pinned entry, “${pinned?.entry.title}”, is also a draft.`] : []),
      ...(pin === 'missing' ? [pinWords.missing] : []),
      ...(pin === 'none' && missingTerm('categories', query.category) ? [`${named} also has no category called “${query.category}”.`] : []),
      ...(pin === 'none' && missingTerm('tags', query.tag) ? [`${named} also has no tag called “${query.tag}”.`] : [])
    ].join(' ');
    // What else it leaves out, for the line under its rows.
    const skips = !!query.skipShown && !query.entry;
    const leftOut = [
      ...(inLayout ? ['the entry whose page shows the list'] : []),
      ...(skips ? ['the entries listed by sections above it'] : []),
      ...(leaveOutTitle ? [`“${leaveOutTitle}”, which it is set to leave out`] : [])
    ];
    const empty: ComputedEmpty = !hasCollections(state)
      ? locked
        ? { text: 'This site has no blog or other collection yet. Unlock design editing to start one.' }
        : {
            text: 'This site has no blog or other collection yet. Start one in Content.',
            action: { label: 'Open Content', run: openContentPanel }
          }
      : !collection
        ? isEntryBinding(props.collection)
          ? { text: `There is no collection called “${query.collection}”. The collection is read from each entry, in Entry content.` }
          : locked
            ? { text: `There is no collection called “${query.collection}”. Unlock design editing to choose a collection.` }
            : setProps && fallback && listedEntries(state, { ...query, collection: '', count: undefined }, where).entries.length > 0
              ? {
                  text: `There is no collection called “${query.collection}”.`,
                  action: {
                    label: `Use ${fallback.settings.name} instead`,
                    run: () => setProps({ collection: '' }, `Show ${fallback.settings.name}`)
                  }
                }
              : { text: `There is no collection called “${query.collection}”. Choose one under Which entries.` }
        : pagesOff
          ? { text: pagesOffText, ...(settingsOffered ? { action: openCollection } : {}) }
          : pinWords[pin]
            ? // Its own recovery: publishing another entry never brings back the one pinned.
              bound('entry')
              ? { text: `${pinWords[pin]} The pinned entry is read from each entry, in Entry content.` }
              : locked
                ? {
                    text: unlockToChange(pinWords[pin]!, 'the pinned entry'),
                    // A draft or scheduled pin is brought back in its post's details, which Content mode allows.
                    ...((pin === 'draft' || pin === 'scheduled') && pinned
                      ? { action: { label: 'Open in Content', run: () => void openPost(pinned.collection.settings.id, pinned.entry.id) } }
                      : {})
                  }
                : setProps
                  ? {
                      text: `${pinWords[pin]} ${pin === 'scheduled' ? 'To fill the section sooner, choose' : 'Choose'} another under Pinned entry, or use the automatic choice.`,
                      action: { label: 'Use automatic', run: () => setProps({ entry: '' }, 'Use automatic') }
                    }
                  : {
                      text: `${pinWords[pin]} ${pin === 'scheduled' ? 'To fill the section sooner, choose' : 'Choose'} another under Pinned entry, or Automatic.`
                    }
            : missingTerm('categories', query.category)
              ? missingTermFix({ category: '' }, 'Show every category', `${named} has no category called “${query.category}”.`)
              : missingTerm('tags', query.tag)
                ? missingTermFix({ tag: '' }, 'Show every tag', `${named} has no tag called “${query.tag}”.`)
                : skippedAll
                  ? skippedEmpty
                  : leftOutAll
                    ? leftOutEmpty
                    : !published
                      ? {
                          text: Object.keys(collection.entries).length
                            ? `Nothing in ${named} is published yet. Drafts don’t show.`
                            : `${named} has no entries yet.`,
                          action: openCollection
                        }
                      : withHere > 0 &&
                          (query.category || query.tag) &&
                          fix(both ? { category: '', tag: '' } : query.category ? { category: '' } : { tag: '' }, 'x')
                        ? filterFix(
                            both ? { category: '', tag: '' } : query.category ? { category: '' } : { tag: '' },
                            both ? 'Clear both filters' : query.category ? 'Show every category' : 'Show every tag',
                            `The only published entry ${[inWords, taggedWords].filter(Boolean).join(' and ')} is the one this page shows, and a list leaves that one out.`
                          )
                        : withHere > 0
                          ? {
                              text: `The only published entry${query.category || query.tag ? ` ${[inWords, taggedWords].filter(Boolean).join(' and ')}` : ` in ${named}`} is the one this page shows, and a list leaves that one out. ${another}`,
                              action: openCollection
                            }
                          : query.category || query.tag
                            ? filterFix(
                                both ? { category: '', tag: '' } : query.category ? { category: '' } : { tag: '' },
                                both ? 'Clear both filters' : query.category ? 'Show every category' : 'Show every tag',
                                `${named} has nothing published ${[inWords, taggedWords].filter(Boolean).join(' and ')}.`
                              )
                            : {
                                text: `Nothing in ${named} can show here. ${another}`,
                                action: openCollection
                              };
    const filters = [inWords, taggedWords].filter(Boolean).join(', ');
    // A layout with no entry to show it on: which entries appear depends on that entry, so none are listed as if they did.
    const unresolved = !!layoutId && !shown;
    if (unresolved)
      return (
        <div className="field computed-list" data-list={name}>
          <ComputedRows
            label={schema.label}
            rows={[]}
            opens=""
            rule=""
            empty={{
              text: 'Which entries show here depends on the entry the layout is shown for. Choose an entry to preview the layout on, and they are listed here.'
            }}
          />
        </div>
      );
    const order = collection?.settings.entryOrder;
    const ordered = Array.isArray(order) && raw.some((r) => typeof r.id === 'string' && order.includes(r.id));
    return (
      <div className="field computed-list" data-list={name}>
        <ComputedRows
          label={schema.label}
          rows={rows}
          total={unread ? undefined : total}
          single={single}
          // Said only of a collection that exists: with none, the box below says what is wrong. With nothing to show,
          // only where it fills from: the box names the filter.
          source={
            !collection
              ? undefined
              : pin !== 'none' && raw.length
                ? `Shows the pinned entry, from ${named}.`
                : !raw.length
                  ? `Fills itself from ${named}.`
                  : single
                    ? `Fills itself with the ${ordered ? 'first' : 'newest'} published entry of ${named}${filters ? ` ${filters}` : ''}.`
                    : `Fills itself from ${named}${filters ? `, ${filters}` : ''}, ${ordered ? 'in collection order' : 'newest first'}.`
          }
          opens={single ? 'Select the entry to open it in Content.' : 'Select one to open it in Content.'}
          rule={`Drafts are left out${leftOut.length ? `, and so ${skips || leftOut.length > 1 ? 'are' : 'is'} ${leftOut.join(' and ')}` : ''}.`}
          empty={empty}
        />
      </div>
    );
  }
  // A feed this version does not have (a hand edit) fills nothing; Project health reports it (FEED_INVALID).
  return (
    <p className="faint insp-note">
      “{schema.label}” fills itself from a feed this version does not have, so it shows nothing. Project health says what to change.
    </p>
  );
}
