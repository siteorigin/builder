import './EntryList.css';
import { useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { FileText, Newspaper, Plus, Search, X } from 'lucide-react';
import type { Collection } from '@shared/types';
import { getState, useStore } from '../store';
import { isCalendarDate } from '@shared/dates';
import { sourceOfCollection } from '@shared/sources';
import { Segmented, rovingKeys } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { Marked, found, fold, shortDate } from '../components/ListText';
import { Picture } from '../components/AssetPicture';
import { isImeComposing } from '../lib/ime';
import { POST_STATUSES, postSummaries, type PostRow, type PostStatus } from '../lib/posts';
import { entryNounLower, isArticleCollection, isReadOnlyCollection, pluralNoun } from '../lib/content';
import { emptyCollectionNote, emptyCollectionTitle, entryListCountLine, entryListNoMatch, entryListView } from '../lib/entry-list';
import { askNewEntry } from '../lib/collection-jumps';
import { openInContent } from '../lib/actions';
import { entryPicture } from './PostsPanel';

/** What a find matched besides the title, in the words of the field it matched ("Role: Director", "By Ana Lima"). */
function matchLine(r: PostRow, words: string[]): { node: React.ReactNode; text: string } | null {
  if (!words.length || !r.matched || r.matched === 'title' || !r.matchedText) return null;
  const full = r.matchedText;
  // From a word (or folder) boundary a little before the first hit, so the hit is on the line however long the text.
  const chars = [...full];
  const hit = Math.max(0, found(full, words).indexOf(true));
  const LEAD = 16;
  let from = 0;
  if (hit > LEAD) {
    const stop = r.matched === 'route' ? '/' : ' ';
    const b = chars.slice(hit - LEAD, hit).indexOf(stop);
    from = b >= 0 ? hit - LEAD + b + (r.matched === 'route' ? 0 : 1) : hit - LEAD;
  }
  const lead = r.matched === 'author' ? 'By ' : r.matchedLabel ? `${r.matchedLabel}: ` : r.matched === 'route' ? 'Address: ' : r.matched === 'excerpt' ? 'Excerpt: ' : r.matched === 'body' ? 'Text: ' : '';
  return {
    node: (
      <>
        {lead}
        {from > 0 && '…'}
        <Marked text={chars.slice(from).join('')} words={words} />
      </>
    ),
    text: `${lead}${full}`
  };
}

/**
 * A collection's entries in the Content workspace's main area while none is open: the sidebar's list made roomy, with
 * each entry's picture, status and date, a find and a status filter, and New <entry> where the sidebar offers it.
 * Choosing an entry opens it as the sidebar does (lib/actions openInContent); an empty collection says how to start.
 * Keyed by the collection (PostWriter), so another collection starts unfiltered, as the sidebar's list does.
 */
export function EntryList({ collection, canAdd }: { collection: Collection; canAdd: boolean }) {
  const state = useStore((s) => s.snapshot?.state);
  // Pictures come from the local preview server, as the sidebar's do; until it runs, rows show their glyph.
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<PostStatus>('all');
  const uid = useId();
  const findInput = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = collection.settings.id;
  /** The row keyboard focus last sat on, which keeps the list's one tab stop. */
  const [focused, setFocused] = useState<string | null>(null);
  const collections = state?.collections;
  const view = useMemo(() => entryListView(collection, query, status, collections), [collection, query, status, collections]);
  const summaries = useMemo(() => (state ? postSummaries(state, collection, Object.keys(collection.entries)) : new Map()), [state, collection]);
  if (!state) return null;

  const language = state.site.language;
  const dated = isArticleCollection(collection);
  const noun = entryNounLower(collection);
  const plural = pluralNoun(noun);
  // Synced, or connected to a source whose first sync hasn't come in yet: its entries come from there, never added here.
  const fromSource = isReadOnlyCollection(collection) || !!sourceOfCollection(state, id);
  const canNew = canAdd && !fromSource;
  const total = view.totals.all;
  const needle = fold(query.trim());
  const words = needle ? [needle] : [];
  const Glyph = dated ? Newspaper : FileText;
  const tabStop = view.rows.some((r) => r.id === focused) ? focused : view.rows[0]?.id;
  /**
   * Open an entry as the sidebar does. The list goes once it opens, taking the focused row or find with it: focus goes
   * on to the entry's title, unless it was put somewhere else meanwhile.
   */
  const open = (entryId: string) => {
    const from = document.activeElement;
    void openInContent(id, entryId).then((opened) => {
      if (!opened) return;
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now !== from && now.isConnected) return;
        const s = getState();
        if (s.post?.entryId !== entryId) return;
        document.querySelector<HTMLElement>('.post-writer:not([hidden]) .post-title-input')?.focus();
      });
    });
  };
  const clear = () => {
    setQuery('');
    setStatus('all');
    findInput.current?.focus();
  };
  const onFindKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown' || (e.key === 'Enter' && needle && view.rows.length)) {
      // Into the list: the first entry found (Enter opens it straight away, as a find's first answer).
      e.preventDefault();
      if (e.key === 'Enter') return open(view.rows[0].id);
      listRef.current?.querySelector<HTMLElement>('[role="option"]')?.focus();
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
    }
  };
  const newButton = canNew && (
    <button type="button" className="btn btn-primary entry-list-new" onClick={() => void askNewEntry(id)}>
      <Plus aria-hidden="true" /> New {noun}
    </button>
  );

  return (
    <div className="post-scroll entry-list-scroll">
      <section className="entry-list" aria-labelledby={`${uid}-title`}>
        <header className="entry-list-head">
          <div className="entry-list-heading">
            <h2 id={`${uid}-title`}>{collection.settings.name}</h2>
            {total > 0 && <p className="entry-list-count">{entryListCountLine(collection, view.totals)}</p>}
          </div>
          {total > 0 && newButton}
        </header>
        {total === 0 ? (
          <div className="entry-list-empty">
            <span className="entry-list-empty-ico" aria-hidden="true">
              <Glyph />
            </span>
            <h3>{emptyCollectionTitle(collection)}</h3>
            <p>{emptyCollectionNote(collection, canAdd, fromSource)}</p>
            {newButton}
          </div>
        ) : (
          <>
            <div className="entry-list-tools">
              <div className={`search entry-list-find${query ? ' has-query' : ''}`}>
                <Search aria-hidden="true" />
                <input
                  ref={findInput}
                  className="input"
                  type="text"
                  placeholder={`Find among ${total} ${total === 1 ? noun : plural}`}
                  aria-label={`Find ${plural} by title, address or fields`}
                  aria-controls={view.rows.length ? `${uid}-list` : undefined}
                  value={query}
                  spellCheck={false}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onFindKey}
                />
                {query && (
                  <Tooltip label="Clear">
                    <button type="button" className="icon-btn sm search-clear" aria-label="Clear find" onClick={() => (setQuery(''), findInput.current?.focus())}>
                      <X />
                    </button>
                  </Tooltip>
                )}
              </div>
              {view.showStatus && (
                <Segmented
                  radio
                  label={`Show ${plural}`}
                  value={status}
                  onChange={setStatus}
                  options={POST_STATUSES.map((s) => ({
                    value: s.id,
                    name: `${s.label}, ${view.counts[s.id]}`,
                    label: (
                      <span className="entry-list-filter">
                        <span className="seg-label" data-label={s.label}>
                          {s.label}
                        </span>
                        <span className="entry-list-filter-count">{view.counts[s.id]}</span>
                      </span>
                    )
                  }))}
                />
              )}
            </div>
            <p className="sr-only" role="status">
              {view.filtered ? (view.rows.length ? `${view.rows.length} ${view.rows.length === 1 ? noun : plural} shown` : entryListNoMatch(collection, query, status)) : ''}
            </p>
            {view.rows.length === 0 ? (
              <div className="entry-list-nomatch">
                <Search aria-hidden="true" />
                <p>{entryListNoMatch(collection, query, status)}</p>
                <button type="button" className="btn btn-sm" onClick={clear}>
                  {query.trim() && status !== 'all' ? 'Clear find and filter' : query.trim() ? 'Clear find' : `Show all ${plural}`}
                </button>
              </div>
            ) : (
              <div
                ref={listRef}
                id={`${uid}-list`}
                className="entry-list-rows"
                role="listbox"
                aria-label={collection.settings.name}
                onKeyDown={(e) => {
                  const t = e.target as HTMLElement;
                  // Up from the first entry goes back to the find.
                  if (e.key === 'ArrowUp' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && t === listRef.current?.querySelector('[role="option"]')) {
                    e.preventDefault();
                    return findInput.current?.focus();
                  }
                  rovingKeys(e, 'option', { follow: false });
                }}
              >
                {view.rows.map((r) => {
                  const entry = Object.hasOwn(collection.entries, r.id) ? collection.entries[r.id] : undefined;
                  const pic = entryPicture(state, collection, r.id);
                  const why = matchLine(r, words);
                  const updated = isCalendarDate(entry?.updatedAt) ? entry.updatedAt : null;
                  // An article is dated by its publication; a record by when it was last revised, where it says. Only a
                  // real calendar day is shown: one written wrong by hand is left out, never a crash.
                  const when = dated && isCalendarDate(r.date) ? { at: r.date, text: shortDate(r.date, language, { withYear: true }), label: '' } : updated ? { at: updated, text: shortDate(updated, language, { withYear: true }), label: 'Updated ' } : null;
                  const excerpt = dated ? entry?.excerpt?.trim() : undefined;
                  const second = why?.node ?? (dated ? excerpt : summaries.get(r.id)?.text);
                  const spoken = [r.draft ? 'draft' : 'published', when && `${when.label}${when.text}`.toLowerCase()].filter(Boolean).join(', ');
                  return (
                    <div
                      key={r.id}
                      className={`entry-list-row${r.draft ? ' draft' : ''}`}
                      role="option"
                      aria-selected={false}
                      data-entry={r.id}
                      aria-label={`${r.title}, ${spoken}`}
                      aria-description={[why?.text ?? (dated ? excerpt : summaries.get(r.id)?.spoken), r.matched === 'route' ? undefined : r.route].filter(Boolean).join('. ') || undefined}
                      tabIndex={r.id === tabStop ? 0 : -1}
                      onFocus={() => setFocused(r.id)}
                      onClick={() => open(r.id)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), open(r.id));
                        // Escape leaves the find and keeps this row, now in its place in the whole list.
                        else if (e.key === 'Escape' && query) {
                          e.preventDefault();
                          e.stopPropagation();
                          setQuery('');
                          requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(r.id)}"]`)?.focus());
                        }
                      }}
                    >
                      <span className={`entry-list-thumb${pic ? ' pictured' : ''}`} aria-hidden="true">
                        {pic ? <Picture a={pic} devUrl={devUrl} lazy fallback={<Glyph />} /> : <Glyph />}
                      </span>
                      <span className="entry-list-text">
                        <span className="entry-list-title">
                          <Marked text={r.title} words={words} />
                        </span>
                        {second && <span className={`entry-list-sub${why ? ' found' : ''}`}>{second}</span>}
                        {!second && r.route && <span className="entry-list-sub route">{r.route}</span>}
                      </span>
                      <span className="entry-list-meta">
                        <span className={`badge ${r.draft ? 'amber' : 'green'}`}>{r.draft ? 'Draft' : 'Published'}</span>
                        {when && (
                          <time className="entry-list-date" dateTime={when.at}>
                            {when.label}
                            {when.text}
                          </time>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
