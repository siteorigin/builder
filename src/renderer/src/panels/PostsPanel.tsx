import { entryByline } from '@shared/authors';
import './PostsPanel.css';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Copy,
  Eye,
  FileDown,
  FilePen,
  FileText,
  FileCheck,
  FileUp,
  LayoutTemplate,
  Link2,
  ListChecks,
  MoreHorizontal,
  Newspaper,
  Plug,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Tags,
  Trash2,
  UsersRound,
  X
} from 'lucide-react';
import { api, commitOps, confirmDialog, getState, setState, toast, undoAction, useStore } from '../store';
import { aiHandoffOffered, guestHeld, viewRole } from '../lib/remote-session';
import { Facts, Field, Modal, Segmented, besideSidebar, dialogOpener, useMenu, type MenuItem } from '../components/ui';
import { WindowedRows, type RowBlock, type WindowedRowsApi } from '../components/WindowedRows';
import { Tooltip, untruncated } from '../components/Tooltip';
import { ListPeek, Marked, fold, found, shortDate } from '../components/ListText';
import { Picture } from '../components/AssetPicture';
import { openImport } from './ImportDialog';
import { collectionPages, indexRowId } from '../lib/collection-pages';
import { openCollectionPage, selectCollectionPage } from './collection-preview';
import { openContributors } from './ContributorsDialog';
import { ReviewBadge } from './ReviewInbox';
import { importOffer } from '@pipeline/content-import';
import { isImeComposing } from '../lib/ime';
import {
  POST_LIVE_WORDS,
  postLive,
  siteDelivered,
  POST_SORTS,
  postStatusOf,
  postStatuses,
  formatScheduledTime,
  rowCounts,
  changeDatePlan,
  futureDateWarning,
  websiteUpdate,
  futureDraftNote,
  bulkDeletePlan,
  bulkStatusOps,
  bulkTermOps,
  pickRows,
  MAX_ENTRY_TERMS,
  type TermChange,
  duplicatePostOps,
  filedUnder,
  postAt,
  postCounts,
  postShown,
  postRows,
  postSummarizer,
  listedCollection,
  deleteAsksWhere,
  deleteFingerprint,
  deleteHolds,
  type PostGrouping,
  type PostRef,
  type PostRow,
  type PostSort,
  type PostSummary,
  type PostStatus
} from '../lib/posts';
import { useScheduleTick } from '../lib/schedule-tick';
import { TermsManager, postTaxonomies, termsManagerTitle, termsOf } from './PostTerms';
import { AuthorsManager } from './AuthorsManager';
import { SHOW_AUTHOR_EVENT, takeShownAuthor, type ShowAuthor } from '../lib/open-destination';
import { offersAuthors } from '../lib/bylines';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { EMPTY_LIST_ACTIONS, NO_FIELDS_NOTE, emptyNeedsFields } from '../lib/entry-list';
import { NewEntryForm } from './NewEntryForm';
import {
  OPENING_NOW,
  cancelNewEntry,
  dropEmptyNewEntry,
  newEntryOf,
  newEntryShownAt,
  openSaved,
  startNewEntry,
  takesNewEntry,
  useNewEntryFormShown
} from '../lib/new-entry';
import { SourceStaleBadge, SourceSyncNote } from './SourceSyncNote';
import { exportCollectionCsv } from './RecordImportDialog';
import { importHint, offersEmptyImport } from '../lib/entry-list';
import { detachOps, sourceOfCollection } from '../lib/sources';
import { syncSourceNow, useSyncCooldown } from '../lib/source-sync';
import { boundSite } from '../lib/publish-changes';
import { editsDrafts, sourceFingerprint } from '@shared/sources';
import {
  contentRows,
  entryNoun,
  entryNounLower,
  isReadOnlyCollection,
  previewShowingNote,
  withArticle,
  pluralNoun,
  isArticleCollection
} from '@shared/content';
import {
  contentChoiceCount,
  collectionDesignOffered,
  noteContentChoice,
  openLayout,
  openSeoChat,
  showContentIndex,
  toggleAddCollection
} from '../lib/actions';
import { POSTS_COLLECTION_ID, collectionKind, hasDetailPages, isScheduledEntry } from '@shared/collections';
import type { AssetRecord, Collection, EntryDoc, ImageValue, ProjectState } from '@shared/types';
import { saveOpenPost, savePostIfOpen } from '../lib/post-draft';
import { entryMarkdown } from '@generator/entry-markdown';
import { perfMark, perfOn, perfWork } from '../lib/perf';
import { isCalendarDate, formatCalendarDate, todayDate } from '@shared/dates';

/** A term of a grouping as the list's grouping filter names it in its value: `grouping/term` (neither ID has a slash). */
const groupKeyOf = (taxonomyId: string, termId: string) => `${taxonomyId}/${termId}`;
const groupKeyToFilter = (key: string): PostGrouping | undefined => {
  const at = key.indexOf('/');
  return at > 0 ? { taxonomyId: key.slice(0, at), termId: key.slice(at + 1) } : undefined;
};

/**
 * Whether the status filter's row is too narrow for each count beside its label: the tray's width laid out that way
 * (each option's label, gap, count and padding, the gaps between options, the tray's padding and edge), from widths
 * that are the same in either layout, so the answer never flips back and forth.
 */
function countsNeedStacking(row: HTMLElement): boolean {
  const tray = row.querySelector<HTMLElement>('.segmented');
  if (!tray) return false;
  const px = (v: string) => parseFloat(v) || 0;
  const options = [...tray.querySelectorAll<HTMLElement>('.posts-filter-option')];
  const need = options.reduce((w, o) => {
    const button = getComputedStyle(o.parentElement!);
    const [label, count] = [...o.children] as HTMLElement[];
    return (
      w +
      label.getBoundingClientRect().width +
      px(getComputedStyle(o).columnGap) +
      count.getBoundingClientRect().width +
      px(button.paddingLeft) +
      px(button.paddingRight)
    );
  }, 0);
  const t = getComputedStyle(tray);
  const r = getComputedStyle(row);
  const width =
    need +
    px(t.columnGap) * Math.max(0, options.length - 1) +
    px(t.paddingLeft) +
    px(t.paddingRight) +
    px(t.borderLeftWidth) +
    px(t.borderRightWidth);
  return width > row.clientWidth - px(r.paddingLeft) - px(r.paddingRight) + 0.5;
}

/** Whether a row cuts its title short: past its two lines (none is cut while titles show in full or a find is on). */
/**
 * The picture an entry is shown by in the list and its preview: its featured image, else the first image field it has
 * filled in (a team member's photo, a project's cover). Only a library image with a file; anything else shows none.
 */
export function entryPicture(state: ProjectState, collection: Collection, entryId: string): AssetRecord | null {
  const entry = Object.hasOwn(collection.entries, entryId) ? collection.entries[entryId] : undefined;
  if (!entry) return null;
  const image = (id: string | null | undefined) => {
    const a = id && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : null;
    return a?.kind === 'image' && typeof a.file === 'string' && a.file ? a : null;
  };
  const featured = image(entry.featuredImage);
  if (featured) return featured;
  for (const [name, field] of Object.entries(collection.settings.fields ?? {})) {
    if (field.type !== 'image' || !Object.hasOwn(entry.values ?? {}, name)) continue;
    const found = image((entry.values[name] as ImageValue | undefined)?.assetId);
    if (found) return found;
  }
  return null;
}

/** Whether any entry of a collection has a picture to be shown by (entryPicture's rules), its image fields read once. */
function anyEntryPicture(state: ProjectState, collection: Collection): boolean {
  const assets = state.assets.assets;
  const image = (id: unknown) => {
    const a = typeof id === 'string' && id && Object.hasOwn(assets, id) ? assets[id] : null;
    return !!a && a.kind === 'image' && typeof a.file === 'string' && !!a.file;
  };
  const fields = Object.entries(collection.settings.fields ?? {})
    .filter(([, f]) => f.type === 'image')
    .map(([name]) => name);
  for (const entry of Object.values(collection.entries)) {
    if (!entry) continue;
    if (image(entry.featuredImage)) return true;
    for (const name of fields)
      if (Object.hasOwn(entry.values ?? {}, name) && image((entry.values[name] as ImageValue | undefined)?.assetId)) return true;
  }
  return false;
}

const titleCut = (row: HTMLElement) => {
  const t = row.querySelector<HTMLElement>('.post-title');
  return !!t && t.scrollHeight > t.clientHeight + 1;
};

const isMac = api.platform === 'darwin';
/** The key that picks one more row with a click, or with Space from the keyboard. */
const pickKey = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);

/**
 * Remove a post, letting go of it in the writer only once it is gone. `checked` is what the author confirmed it against
 * (deleteFingerprint): a save landing meanwhile sends it again only while that still holds and the replacement can
 * still take its place, so nothing they were not shown is changed.
 */
async function deletePost(
  ref: PostRef,
  title: string,
  replacement: { replacementPageId?: string; replacementEntryId?: string },
  revision: number,
  checked: string
): Promise<boolean> {
  // The writer lets go of the post itself once it is gone, keeping anything typed meanwhile.
  const ops = [{ type: 'entry.remove' as const, collectionId: ref.collectionId, entryId: ref.entryId, ...replacement }];
  let r = await commitOps(ops, 'Delete post', undefined, revision, { replanStale: true });
  if (r && !r.ok) {
    const now = await api.project.snapshot().catch(() => null);
    const to = replacement.replacementEntryId ?? replacement.replacementPageId;
    const still = (s: NonNullable<typeof now>) => to === undefined || deleteHolds(s.state, ref).choices.some((x) => x.id === to);
    r =
      now && deleteFingerprint(now.state, ref) === checked && still(now)
        ? await commitOps(ops, 'Delete post', undefined, now.revision)
        : null;
    if (!r && now)
      toast('Something now links to or names this post, or what was to take its place has changed. Delete it again to choose.', 'error');
  }
  if (!r?.ok) return false;
  toast(
    `Deleted “${title}”`,
    'info',
    r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
  );
  return true;
}

/** A list of names as said: the first three, and "and more" past them. */
const someOf = (names: string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and more' : ''}`;

/**
 * Deleting a post that other places link to or name: the author chooses where those links (and its old addresses kept
 * working) go instead, a page or another post, so readers of a replaced article reach its successor. References to it
 * from other entries take another entry of its own collection in its place (#1461); with none to offer, or with one
 * held by a synced collection, it says what has to change first and deletes nothing.
 */
function DeletePostDialog({ target, onClose }: { target: PostRef; onClose: () => void }) {
  const snap = useStore((s) => s.snapshot);
  const uid = useId();
  const state = snap?.state;
  // The choice and what it was made against: once the links, addresses or references change, it is made again, so a
  // choice made for links never quietly takes the place of a reference that arrived since.
  const [choice, setChoice] = useState(() => ({
    to: state && !deleteHolds(state, target).references ? `page:${state.site.homePageId}` : '',
    against: state ? deleteFingerprint(state, target) : ''
  }));
  const [busy, setBusy] = useState(false);
  const e = state && postAt(state, target);
  if (!state || !e) return null;
  const holds = deleteHolds(state, target);
  const checked = deleteFingerprint(state, target);
  const c = state.collections[target.collectionId];
  const noun = entryNounLower(c);
  const { links, linkedFrom, kept, references, referencedFrom, synced, choices } = holds;
  const value = choice.against === checked && choices.some((x) => `${x.kind}:${x.id}` === choice.to) ? choice.to : '';
  const groups = [...new Set(choices.map((x) => x.group))].map((g) => ({ name: g, choices: choices.filter((x) => x.group === g) }));
  // Nothing can take its place: a synced holder cannot be changed here, and a reference wants another entry of its own.
  const stuck = synced
    ? `${synced} is synced from an external source, so its entries are read-only here. Change it in the source, or detach that collection, then delete this ${noun}.`
    : references > 0 && choices.length === 0
      ? `Only another ${noun} of ${c.settings.name} can take its place, and there is none${links || kept ? ' published' : ''}. ${links || kept ? 'Publish or add' : 'Add'} one, or remove ${references === 1 ? 'the reference' : 'the references'} from ${referencedFrom.length === 1 ? 'that entry' : 'those entries'}, then delete it.`
      : null;
  const confirm = async () => {
    if (!value) return;
    const [kind, id] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
    // Checked again now: a destination that has become a draft (or gone) since it was chosen is chosen again.
    const now = getState().snapshot;
    if (!now) return;
    if (
      deleteFingerprint(now.state, target) !== checked ||
      !deleteHolds(now.state, target).choices.some((x) => x.kind === kind && x.id === id)
    )
      return toast(
        deleteFingerprint(now.state, target) === checked
          ? 'That destination can no longer take its place. Choose another.'
          : 'What points to it has changed. Choose again.',
        'error'
      );
    setBusy(true);
    const done = await deletePost(
      target,
      e.title,
      kind === 'entry' ? { replacementEntryId: id } : { replacementPageId: id },
      now.revision,
      checked
    );
    setBusy(false);
    if (done) onClose();
  };
  // What points to it, then what takes its place.
  const said: string[] = [];
  if (references) said.push(`is named by ${someOf(referencedFrom)} (${references === 1 ? 'one reference' : `${references} references`})`);
  if (links) said.push(`is linked from ${someOf(linkedFrom)} (${links === 1 ? 'one link' : `${links} links`})`);
  if (kept) said.push(`has ${kept === 1 ? 'an old address' : `${kept} old addresses`} kept working for visitors`);
  const what = [
    references ? (references === 1 ? 'that reference' : 'those references') : '',
    links ? (links === 1 ? 'that link' : 'those links') : '',
    kept ? (kept === 1 ? 'its old address' : 'its old addresses') : ''
  ].filter(Boolean);
  const named = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : (what[0] ?? '');
  const one = what.length === 1 && (references === 1 || links === 1 || kept === 1);
  return (
    <Modal
      title={`Delete this ${noun}?`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-danger-fill" onClick={() => void confirm()} disabled={busy || !value || !!stuck}>
            Delete {noun}
          </button>
        </>
      }
    >
      <p>
        <strong>{e.title}</strong>{' '}
        {said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : (said[0] ?? 'is no longer linked to or named')}.{' '}
        {stuck ??
          (named
            ? `${named.charAt(0).toUpperCase()}${named.slice(1)} ${one ? 'goes' : 'go'} here instead:`
            : 'Choose what takes its place:')}
      </p>
      {!stuck && (
        <Field label={references ? 'Replace it with' : links ? 'Send its links to' : 'Send visitors to'} controlId={`${uid}-to`}>
          <select id={`${uid}-to`} className="select" value={value} onChange={(ev) => setChoice({ to: ev.target.value, against: checked })}>
            {!value && (
              <option value="" disabled>
                {references ? `Choose ${withArticle(noun)}` : 'Choose a page or entry'}
              </option>
            )}
            {groups.map((g) => (
              <optgroup key={g.name} label={g.name}>
                {g.choices.map((x) => (
                  <option key={`${x.kind}:${x.id}`} value={`${x.kind}:${x.id}`}>
                    {x.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
      )}
      {!stuck && <p className="posts-note">You can undo it.</p>}
    </Modal>
  );
}

/** One entry's Publication date, changed from the list without opening it (#3031). `onApply` is true once the dialog is done. */
function ChangeDateDialog({
  target,
  onApply,
  onClose
}: {
  target: { collectionId: string; entryId: string; date: string };
  onApply: (date: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const snap = useStore((s) => s.snapshot);
  const [value, setValue] = useState(target.date);
  const [busy, setBusy] = useState(false);
  const c = snap && Object.hasOwn(snap.state.collections, target.collectionId) ? snap.state.collections[target.collectionId] : undefined;
  const entry = c && Object.hasOwn(c.entries, target.entryId) ? c.entries[target.entryId] : undefined;
  const noun = entryNounLower(c);
  const today = todayDate();
  const valid = isCalendarDate(value);
  const site = useStore(boundSite);
  const warning =
    entry && valid
      ? futureDateWarning(
          { draft: entry.draft, publishedAt: value, publishAt: entry.publishAt },
          noun,
          snap?.state.site.language,
          today,
          site
        )
      : null;
  const draftNote =
    entry && valid ? futureDraftNote({ draft: entry.draft, publishedAt: value, publishAt: entry.publishAt }, noun, today) : null;
  const apply = async () => {
    if (busy || !valid) return;
    setBusy(true);
    const done = await onApply(value);
    setBusy(false);
    if (done) onClose();
  };
  return (
    <Modal
      title="Change date"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void apply()} disabled={busy || !valid || value === target.date}>
            Change date
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void apply();
        }}
      >
        <p className="posts-note">{entry?.title ?? ''}</p>
        <Field
          label="Publication date"
          error={valid ? undefined : 'Enter a real date.'}
          hint={
            <>
              {warning && <span className="field-warning">{warning} </span>}
              {draftNote ?? `A date in the past backdates the ${noun}.`} The date alone schedules nothing (Publish at, in the {noun}’s
              details, does), and changing it does not publish a draft.
            </>
          }
        >
          <input
            type="date"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={busy}
            data-testid="change-date-input"
          />
        </Field>
      </form>
    </Modal>
  );
}

/**
 * The categories and tags of several picked posts (#1507): each term checked when every one of them is filed under it,
 * part-checked when some are, and left as it is until changed. Apply files every one under the terms checked and takes
 * every one out of those cleared, as one change.
 */
function BulkTermsDialog({
  collectionId,
  ids,
  onApply,
  onClose
}: {
  collectionId: string;
  ids: string[];
  onApply: (changes: TermChange[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const snap = useStore((s) => s.snapshot);
  const [want, setWant] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const c = snap && Object.hasOwn(snap.state.collections, collectionId) ? snap.state.collections[collectionId] : undefined;
  if (!c) return null;
  const entries = ids.flatMap((id) => (Object.hasOwn(c.entries, id) ? [c.entries[id]] : []));
  const n = entries.length;
  const noun = entryNounLower(c);
  const key = (tax: string, term: string) => `${tax}\u0000${term}`;
  const filed = (tax: string, term: string) => entries.filter((e) => Array.isArray(e.terms?.[tax]) && e.terms[tax].includes(term)).length;
  const groups = postTaxonomies(c).map((t) => ({ ...t, terms: termsOf(c, t.id).map((x) => ({ ...x, count: filed(t.id, x.id) })) }));
  const changes: TermChange[] = groups.flatMap((g) =>
    g.terms.flatMap((x) => {
      const k = key(g.id, x.id);
      if (!Object.hasOwn(want, k)) return [];
      const on = want[k];
      return (on && x.count === n) || (!on && x.count === 0) ? [] : [{ taxonomyId: g.id, termId: x.id, on }];
    })
  );
  const apply = async () => {
    if (!changes.length || busy) return;
    setBusy(true);
    const done = await onApply(changes);
    setBusy(false);
    if (done) onClose();
  };
  return (
    <Modal
      title={`${termsManagerTitle(c)} of ${n} ${n === 1 ? noun : pluralNoun(noun)}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void apply()} disabled={busy || !changes.length}>
            Apply
          </button>
        </>
      }
    >
      <p className="posts-note">Checked: every one is filed under it. Part-checked: some are, and stay as they are unless you change it.</p>
      <div className="posts-bulk-terms">
        {groups.map((g) => (
          <fieldset key={g.id} className="posts-bulk-group">
            <legend>{g.label}</legend>
            {g.terms.length === 0 && <p className="posts-note">None yet.</p>}
            {g.terms.map((x) => {
              const k = key(g.id, x.id);
              const set = Object.hasOwn(want, k) ? want[k] : undefined;
              const mixed = set === undefined && x.count > 0 && x.count < n;
              const checked = set ?? x.count === n;
              return (
                <label key={x.id} className="posts-bulk-term">
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-checked={mixed ? 'mixed' : checked}
                    ref={(el) => {
                      if (el) el.indeterminate = mixed;
                    }}
                    disabled={busy}
                    // One some are filed under goes on for all, off for all, then back to as it is.
                    onChange={() =>
                      setWant((w) => {
                        const partial = x.count > 0 && x.count < n;
                        if (partial && set === false) {
                          const { [k]: _gone, ...rest } = w;
                          return rest;
                        }
                        return { ...w, [k]: mixed ? true : !checked };
                      })
                    }
                  />
                  <span className="grow">{x.label}</span>
                  <span className="posts-bulk-count">{mixed ? `${x.count} of ${n}` : ''}</span>
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
    </Modal>
  );
}

/** The order the list was last shown in, for this window. */
let lastSort: PostSort = 'newest';
/** Whether the list shows each title in full rather than in two lines, as chosen last (in the collection's options). */
let lastFullTitles = false;

/** The preview banner's note: for the entry the canvas shows (a visitor's link may have gone on to another), a draft said to be one. */
function previewBanner(state: ProjectState, post: PostRef, at: string | null): string {
  const shown = postShown(state, 'preview', post, at);
  const entry = shown.kind === 'post' && shown.ref ? shown : null;
  return previewShowingNote(state.collections[(entry?.ref ?? post).collectionId], !!entry?.draft);
}

/** True while the button's own label shows whole (the header drops it to an icon when narrow), so a tooltip would repeat it. */
const labelFits = (el: HTMLElement) => {
  const label = el.querySelector<HTMLElement>('.posts-head-label');
  return !!label && label.offsetParent !== null && untruncated(label);
};

/**
 * What matched, when it is not in the title: the byline, the address, the excerpt, the post's own text, a term it is
 * filed under or a field's value (each of the last two after its name), from a little before the first match so the
 * words are in view on a narrow row. `text` is the same words, for the row's description.
 */
function findReason(r: PostRow, words: string[]): { node: React.ReactNode; text: string } | null {
  if (!words.length || !r.matched || r.matched === 'title' || !r.matchedText) return null;
  const full = r.matchedText;
  // In characters (as found() counts them): from a word or folder boundary at most 16 before the first hit, never past
  // it, so the hit stays inside the two lines a 200px row shows.
  const chars = [...full];
  const hit = Math.max(0, found(full, words).indexOf(true));
  let from = 0;
  const LEAD = 16;
  if (hit > LEAD) {
    const stop = r.matched === 'route' ? '/' : ' ';
    const b = chars.slice(hit - LEAD, hit).indexOf(stop);
    from = b >= 0 ? hit - LEAD + b + (r.matched === 'route' ? 0 : 1) : hit - LEAD;
  }
  const shown = chars.slice(from).join('');
  const lead = r.matched === 'author' ? 'By ' : r.matchedLabel ? `${r.matchedLabel}: ` : '';
  const said =
    r.matched === 'author'
      ? 'By'
      : r.matched === 'route'
        ? 'Address'
        : r.matched === 'excerpt'
          ? 'Excerpt'
          : r.matched === 'body'
            ? 'Text'
            : (r.matchedLabel ?? 'Field');
  return {
    node: (
      <>
        {lead}
        {from > 0 && '…'}
        <Marked text={shown} words={words} />
      </>
    ),
    text: `${said}: ${full}`
  };
}

/** An article's byline and opening words, as its card shows them and its row's description says them. What a find
 *  matched is said once, by its reason; the rest follows. */
function articleWordsOf(byline: string, e: EntryDoc | undefined, matched?: string): string[] {
  const excerpt = e?.excerpt?.trim();
  return [
    matched !== 'author' && byline && `By ${byline}`,
    matched !== 'excerpt' && excerpt && (excerpt.length > 160 ? `${excerpt.slice(0, 157).trimEnd()}…` : excerpt)
  ].filter(Boolean) as string[];
}

/** What a row of the Posts list does when it is clicked, keyed or asks for its options: the panel's own, as it is now. */
interface RowActions {
  click: (e: React.MouseEvent<HTMLDivElement>, r: PostRow) => void;
  keyDown: (e: React.KeyboardEvent<HTMLDivElement>, r: PostRow) => void;
  menu: (at: HTMLElement | { x: number; y: number; row: HTMLElement }, r: PostRow) => void;
}

/** A post as the windowed list lays it out: its row, and its place in the list. */
interface PostShape {
  key: string;
  kind: string;
  size: string;
  r: PostRow;
  i: number;
}

interface PostListRowProps {
  r: PostRow;
  /** Its place in the list, from 1, and how many the list holds: the list draws only the rows near its view. */
  pos: number;
  count: number;
  /** The entry, for an article's byline and opening words in the row's description. */
  entry: EntryDoc | undefined;
  /** Its byline as visitors read it (entryByline), '' for none: an author's new name draws the row again. */
  byline: string;
  current: boolean;
  /** Some posts are picked: the picked ones are the selection, not the open one. */
  picking: boolean;
  isPicked: boolean;
  menuOpen: boolean;
  /** The list's one tab stop. */
  tabbable: boolean;
  dated: boolean;
  language: string | undefined;
  /**
   * This year, read when the panel is drawn: a date in it is shown without its year, so a row is drawn again when the
   * year turns, as every row was with each change to the project before rows kept their drawing.
   */
  year: number;
  summary: PostSummary | undefined;
  /**
   * Out of drafts but not on the website yet: the next site publish carries it (postLive's `queued`). The row says so,
   * so a ready post is never taken for a live one.
   */
  queued: boolean;
  pic: AssetRecord | null;
  devUrl: string | null;
  /** What the find marks, folded. */
  words: string[];
  readOnly: boolean;
  optionsLabel: string;
  actions: RowActions;
}

/** A row is the same while every prop is, its post's row and the find's words by what they hold. */
const sameRow = (a: PostListRowProps, b: PostListRowProps): boolean => {
  for (const k of Object.keys(a) as Array<keyof PostListRowProps>) {
    if (k === 'r' || k === 'words' || k === 'summary') continue;
    if (a[k] !== b[k]) return false;
  }
  const [x, y] = [a.r, b.r];
  return (
    x.id === y.id &&
    x.title === y.title &&
    x.date === y.date &&
    x.draft === y.draft &&
    x.scheduled === y.scheduled &&
    x.route === y.route &&
    x.matched === y.matched &&
    x.matchedText === y.matchedText &&
    x.matchedLabel === y.matchedLabel &&
    a.words.length === b.words.length &&
    a.words.every((w, i) => w === b.words[i]) &&
    // Summaries are made again for any change to the project: the same words are the same summary.
    a.summary?.text === b.summary?.text &&
    a.summary?.spoken === b.summary?.spoken
  );
};

/** A row's options button: the same while the find's words change under it. */
const RowMore = memo(function RowMore({
  label,
  title,
  menuOpen,
  onMenu
}: {
  label: string;
  title: string;
  menuOpen: boolean;
  onMenu: (at: HTMLElement) => void;
}) {
  return (
    <span className="actions">
      <Tooltip label={label} keys="Shift+F10">
        <button
          className="icon-btn sm hover-only"
          tabIndex={-1}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`${title} options`}
          // The button is for the pointer; anything that hands it focus (a menu or dialog closing) hands it
          // on to the row, where the row's keys work.
          onFocus={(e) => e.currentTarget.closest<HTMLElement>('[role="option"]')?.focus()}
          onClick={(e) => (e.stopPropagation(), onMenu(e.currentTarget))}
        >
          <MoreHorizontal />
        </button>
      </Tooltip>
    </span>
  );
});

/** A row's picture or icon: the same while the find's words change under it. */
const RowGlyph = memo(function RowGlyph({
  isPicked,
  pic,
  devUrl,
  dated
}: {
  isPicked: boolean;
  pic: AssetRecord | null;
  devUrl: string | null;
  dated: boolean;
}) {
  const glyph = dated ? <Newspaper /> : <FileText />;
  return isPicked ? <Check /> : pic ? <Picture a={pic} devUrl={devUrl} lazy fallback={glyph} /> : glyph;
});

/** One post in the list, drawn again only when what it shows changes (a list of hundreds is drawn for every change). */
const PostListRow = memo(function PostListRow({
  r,
  pos,
  count,
  entry,
  byline,
  current,
  picking,
  isPicked,
  menuOpen,
  tabbable,
  dated,
  language,
  summary,
  queued,
  pic,
  devUrl,
  words,
  readOnly,
  optionsLabel,
  actions
}: PostListRowProps) {
  const date = dated && r.date ? shortDate(r.date, language) : null;
  // The row's name says the date with its year, which the row itself leaves out for this year's.
  const status = [
    r.draft ? 'draft' : r.scheduled ? 'scheduled' : queued && POST_LIVE_WORDS.queued.toLowerCase(),
    dated && r.date && shortDate(r.date, language, { withYear: true })
  ]
    .filter(Boolean)
    .join(', ');
  const cls = ['list-item', 'post-row', r.draft && 'draft', current && 'selected', isPicked && 'picked', menuOpen && 'menu-open']
    .filter(Boolean)
    .join(' ');
  const why = findReason(r, words);
  const meta = r.draft || r.scheduled || queued || !!date || !!summary;
  // On a dated row (or a record with facts) the … sits at the end of the Draft and date (or facts) line, so the title keeps the row's whole width;
  // a row with no such line keeps it in a slot of its own.
  // The row as it is now, for the options button, which is drawn again only when what it shows changes.
  const latest = useRef(r);
  latest.current = r;
  const onMenu = useCallback((at: HTMLElement) => actions.menu(at, latest.current), [actions]);
  const more = <RowMore label={optionsLabel} title={r.title} menuOpen={menuOpen} onMenu={onMenu} />;
  return (
    <div
      className={cls}
      role="option"
      data-post={r.id}
      data-row={r.id}
      aria-posinset={pos}
      aria-setsize={count}
      // Picked rows are the selection once one is picked; until then the open entry is.
      aria-selected={picking ? isPicked : current}
      aria-current={current || undefined}
      aria-label={status ? `${r.title}, ${status}` : r.title}
      // What the preview card shows the eye, said once: the byline and opening words (an article's), the address.
      aria-description={
        [
          summary?.spoken,
          why?.text,
          ...(dated ? articleWordsOf(byline, entry, r.matched) : []),
          r.matched === 'route' ? undefined : r.route
        ]
          .filter(Boolean)
          .join('. ') || undefined
      }
      aria-keyshortcuts="Shift+F10"
      tabIndex={tabbable ? 0 : -1}
      // Shift's click picks rows, never the page's text between them.
      onMouseDown={(e) => !readOnly && e.shiftKey && e.preventDefault()}
      onClick={(e) => actions.click(e, r)}
      onKeyDown={(e) => actions.keyDown(e, r)}
      onContextMenu={(e) => {
        e.preventDefault();
        actions.menu({ x: e.clientX, y: e.clientY, row: e.currentTarget }, r);
      }}
    >
      <span className={`post-glyph${pic ? ' pictured' : ''}`} aria-hidden="true">
        <RowGlyph isPicked={isPicked} pic={pic} devUrl={devUrl} dated={dated} />
      </span>
      <span className="post-text">
        <span className="post-title">
          <Marked text={r.title} words={words} />
        </span>
        {meta && (
          <span className="post-meta">
            {r.draft && <span className="badge post-status">Draft</span>}
            {r.scheduled && <span className="badge post-status">Scheduled</span>}
            {queued && !r.draft && !r.scheduled && <span className="badge post-status">{POST_LIVE_WORDS.queued}</span>}
            {date && <time dateTime={r.date}>{date}</time>}
            {summary && <span className="post-summary">{summary.text}</span>}
            {more}
          </span>
        )}
        {why && <span className="post-found">{why.node}</span>}
      </span>
      {!meta && more}
    </div>
  );
}, sameRow);

/**
 * The Content panel (#675): the project's collections (a blog, a team, projects…), each with its entries found by their
 * words and sorted by date or title, each marked Draft or Published. Choosing one opens it in the writer beside the
 * panel; New <entry> asks for a title and opens the new draft.
 */
export function PostsPanel() {
  const snap = useStore((s) => s.snapshot);
  // Edit with AI on an entry, where the AI takes requests (AI features on, #3385).
  const editsWithAi = useStore(aiHandoffOffered);
  const post = useStore((s) => s.post);
  const previewing = useStore((s) => s.postView === 'preview');
  const previewAt = useStore((s) => s.postPreviewAt);
  /** The collection the list was turned to: in the store, since the toolbar, Inspector, composer and writer name it too. */
  const listed = useStore((s) => s.contentCollection);
  /** The sidebar's top level, the project's collections, rather than one collection's entries. */
  const atIndex = useStore((s) => s.contentIndex);
  /**
   * The centre lists the shown collection's entries (EntryList, mounted in the writer's place): an empty one's
   * explanation and actions are its own there, and the sidebar keeps a quiet status, as with no collection (#5230).
   */
  const centreLists = useStore((s) => !!s.snapshot && s.entryListShown === s.snapshot.workspaceKey);
  const [query, setQuery] = useState('');
  const [sort, setSortState] = useState<PostSort>(lastSort);
  const [fullTitles, setFullTitlesState] = useState(lastFullTitles);
  /** The new entry being named (lib/new-entry), and whether its form shows here: else the main list shows it. */
  const draft = useStore(newEntryOf);
  const adding = useStore(newEntryShownAt) === 'sidebar';
  // Create draft is the one filled action while a new entry's form is in sight: Back to writing steps back with it.
  const naming = useNewEntryFormShown();
  const title = draft?.title ?? '';
  /**
   * A new or copied entry on its way: no New begins another meanwhile, nor takes focus from what is typed ahead for it
   * (`waitOpen`: still focusable, so a press on it never moves focus, as a disabled button's does).
   */
  const entryOpening = useStore((s) => !!s.postOpening);
  const waitOpen = entryOpening
    ? { 'aria-disabled': true as const, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault() }
    : { 'aria-disabled': undefined, onMouseDown: undefined };
  const [deleting, setDeleting] = useState<PostRef | null>(null);
  const [status, setStatus] = useState<PostStatus>('all');
  /** The term the list is narrowed to, as `grouping/term` (groupKey); empty for every post. */
  const [group, setGroup] = useState('');
  const [managing, setManaging] = useState(false);
  const [schema, setSchema] = useState<string | null>(null);
  /** Where Collection settings opens: at its Fields from an empty list that has none. */
  const [schemaAt, setSchemaAt] = useState<'fields' | undefined>(undefined);
  // Add a collection, from the Content level's head: it shows in the writer's wide pane (#5231), never this narrow one.
  const addingCollection = useStore((s) => !!s.contentAdding);
  const canDesign = useStore(collectionDesignOffered);
  /** The site's authors (#4331), open in their dialog. */
  // The site's authors, open at one of them when Find (or another finding) asked for that author (#4332).
  const [authorsOpen, setAuthorsOpen] = useState<boolean | ShowAuthor>(() => takeShownAuthor() ?? false);
  useEffect(() => {
    const show = (e: Event) => {
      if (takeShownAuthor()) setAuthorsOpen((e as CustomEvent<ShowAuthor>).detail);
    };
    window.addEventListener(SHOW_AUTHOR_EVENT, show);
    return () => window.removeEventListener(SHOW_AUTHOR_EVENT, show);
  }, []);
  /** A Sanity source's drafts (#4651), or one document's when `documentId` is given. */
  const openDrafts = (collectionId: string, documentId?: string) => {
    const opening = getState().snapshot?.workspaceKey;
    if (opening) setState({ modal: { kind: 'sanity-drafts', collectionId, opening, ...(documentId ? { documentId } : {}) } });
  };
  /** Connect external source for a collection: the editor's own dialog, which Chat opens too (#1964). */
  const setConnecting = (collectionId: string) => {
    const opening = getState().snapshot?.workspaceKey;
    if (opening) setState({ modal: { kind: 'source-settings', collectionId, opening } });
  };
  /** Held from the moment Import is asked for until it opens, while the entry being written is saved: it opens once. */
  const importing = useRef(false);
  /** The collection whose source is syncing now, however the sync was asked for: said under the head until it is done. */
  const sourceSyncing = useStore((s) => s.sourceSyncing);
  const syncing = sourceSyncing && sourceSyncing.opening === snap?.workspaceKey ? sourceSyncing.collectionId : null;
  /** The head's menu: the collection's options. */
  const menu = useMenu();
  /** A post's options, from its … button, a right-click or Shift+F10; `rowMenuFor` is the post it is open for. */
  const rowMenu = useMenu();
  const [rowMenuFor, setRowMenuFor] = useState<string | null>(null);
  /**
   * The posts picked with Shift or Cmd/Ctrl to change together (#1507), by ID; null while none has been, when the open
   * post is the list's selection. `anchor` is where a Shift range starts: the row last clicked or picked on its own.
   */
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const anchor = useRef<string | null>(null);
  const pickedNow = useRef<{
    collectionId: string | null;
    ids: string[];
    shown: string[];
    query: string;
    sort: PostSort;
    filter: { status: PostStatus; grouping?: PostGrouping };
  }>({ collectionId: null, ids: [], shown: [], query: '', sort: 'newest', filter: { status: 'all' } });
  /** The picked posts' categories and tags being changed, in a dialog. */
  const [filing, setFiling] = useState<string[] | null>(null);
  /** One entry's date being changed, in a dialog, with the date it showed when it opened. */
  const [dating, setDating] = useState<{ collectionId: string; entryId: string; date: string } | null>(null);
  /** A change to the picked posts on its way: one at a time. */
  const bulkBusy = useRef(false);
  /** A filing from the dialog on its way: its own change may take its posts out of the list (a category filter). */
  const filingNow = useRef(false);
  /** The row keyboard focus last sat on, which keeps the list's one tab stop. */
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  /** What holds the list (its rows, and the card beside them). */
  const listRef = useRef<HTMLDivElement>(null);
  /** The panel's body, which scrolls the list with what sits above it. */
  const bodyRef = useRef<HTMLDivElement>(null);
  const rowsApi = useRef<WindowedRowsApi | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const headOptions = useRef<HTMLButtonElement>(null);
  /**
   * The row keyboard focus is on, whose whole title and address show beside the list while it cuts them short (as in
   * Pages). Escape puts the card away until focus moves to another row.
   */
  const [peek, setPeek] = useState<{ id: string; hover?: boolean } | null>(null);
  // Pictures come from the local preview server, as the library's do; until it runs, rows show their glyph.
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  /** The pointer resting on a row: its card shows after a moment, as a tooltip would. */
  const hoverPeek = useRef<number | undefined>(undefined);
  /** The moment between leaving a row and reaching its card, so the card can be pointed at and read (WCAG 1.4.13). */
  const peekGrace = useRef<number | undefined>(undefined);
  /** Where the pointer last moved in the list (a row, its …, or between rows): a card follows movement, never a list
   *  redrawn under a pointer standing still. */
  const hoverOn = useRef<string | null>(null);
  /** Whether a row has a card to show (set where the list is drawn): a picture, words, or a title it cuts short. */
  const hasCard = useRef<(id: string, row: HTMLElement) => boolean>(() => true);
  const rowHandlers = useRef<RowActions>(null!);
  const rowActions = useMemo<RowActions>(
    () => ({
      click: (e, r) => rowHandlers.current.click(e, r),
      keyDown: (e, r) => rowHandlers.current.keyDown(e, r),
      menu: (at, r) => rowHandlers.current.menu(at, r)
    }),
    []
  );
  useEffect(
    () => () => {
      window.clearTimeout(hoverPeek.current);
      window.clearTimeout(peekGrace.current);
    },
    []
  );
  // While a card shows, Escape puts it away wherever focus is (the writer, the find), and does nothing else: a row's
  // own Escape (picks, the find) comes after. A menu or dialog open over it has Escape first.
  useEffect(() => {
    if (!peek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role="menu"], [role="dialog"]')) return;
      // Only a card on screen takes Escape; one waiting (or with nothing to show) leaves it to whatever has focus.
      const card = document.querySelector<HTMLElement>('.list-peek');
      if (!card || card.style.visibility === 'hidden') return;
      if (!peek.hover && (e.target as HTMLElement | null)?.closest?.('[role="option"]')) return;
      e.stopPropagation();
      e.preventDefault();
      window.clearTimeout(hoverPeek.current);
      setPeek(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [peek]);
  // Up to Content's collections and back: no card carries over.
  useEffect(() => {
    window.clearTimeout(hoverPeek.current);
    window.clearTimeout(peekGrace.current);
    hoverOn.current = null;
    setPeek(null);
  }, [atIndex]);
  /** The pointer left the row and its card: the card goes, unless it reaches the card in the moment between. */
  const leavePeek = () => {
    window.clearTimeout(hoverPeek.current);
    window.clearTimeout(peekGrace.current);
    peekGrace.current = window.setTimeout(() => setPeek((p) => (p?.hover ? keyboardPeek() : p)), 300);
  };
  const headAdd = useRef<HTMLButtonElement>(null);
  const typeahead = useRef({ text: '', at: 0 });
  /** Counts each choice of what the panel shows, so one still saving the open entry never undoes a later one. */
  const navigation = useRef(0);
  /** A choice made here, counted here and for a change Chat is still opening (#1963), which gives way to it. */
  const nextChoice = () => {
    noteContentChoice();
    return ++navigation.current;
  };
  /** Chooses, and returns whether another choice has been made since, here, in Chat or in the command menu. */
  const choosing = () => {
    const seq = nextChoice();
    const choice = contentChoiceCount();
    return () => seq !== navigation.current || choice !== contentChoiceCount();
  };
  const findInput = useRef<HTMLInputElement>(null);
  const uid = useId();
  // An entry opened from elsewhere (the SEO view, Assets, an import) shows its own collection's list.
  // An entry opened from anywhere shows its collection's entries, never the collections above them.
  useEffect(() => {
    if (post?.collectionId) setState({ contentCollection: post.collectionId, contentIndex: false });
  }, [post?.collectionId, post?.entryId]);
  // Whether the list's body is scrolled from its top, for the hairline under the find and filters (as in Pages).
  const [scrolled, setScrolled] = useState(false);
  const state = snap?.state;
  const collection = state ? listedCollection(state, listed, post) : undefined;
  // Another collection shown, whatever showed it (the Content level, or a change opened from a Chat result card, #1963):
  // its list starts unfiltered, since the search and filters were chosen for the last one.
  const listedId = collection?.settings.id;
  const listedBefore = useRef(listedId);
  useEffect(() => {
    if (listedBefore.current === listedId) return;
    listedBefore.current = listedId;
    window.clearTimeout(hoverPeek.current);
    hoverOn.current = null;
    setPeek(null);
    setGroup('');
    setStatus('all');
    setQuery('');
  }, [listedId]);
  // What a jump from a section on the page asks of the list once it shows that collection (#3018), taken once: its
  // drafts. A jump's new entry is begun as one (lib/new-entry), whose form the main list shows.
  const request = useStore((s) => s.contentRequest);
  useEffect(() => {
    const now = getState().snapshot?.workspaceKey;
    if (!request) return;
    if (request.opening !== now) return void setState({ contentRequest: null });
    if (request.collectionId !== listedId) return;
    setState({ contentRequest: null });
    setGroup('');
    setQuery('');
    setStatus('drafts');
  }, [request?.seq, listedId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The date dialog goes with the collection it was opened for: with none shown, it is not kept to come back later.
  useEffect(() => {
    if (dating && !collection) setDating(null);
  }, [dating, collection]);
  // Every grouping with terms to choose (categories, tags, the collection's own), each a group of the filter's options.
  const filterGroups = (collection ? postTaxonomies(collection) : [])
    .map((g) => ({ ...g, terms: termsOf(collection, g.id) }))
    .filter((g) => g.terms.length > 0);
  // A term renamed, deleted or undone away, or one of another collection, filters nothing.
  const groupKey = filterGroups.some((g) => g.terms.some((t) => groupKeyOf(g.id, t.id) === group)) ? group : '';
  const grouping = groupKeyToFilter(groupKey);
  // What the filter is called, by the groupings it offers ("categories and tags").
  const filterNames = filterGroups.map((g) => g.label);
  const filterTitle = (
    filterNames.length > 1 ? `${filterNames.slice(0, -1).join(', ')} and ${filterNames.at(-1)}` : (filterNames[0] ?? '')
  ).toLowerCase();
  // Forgotten once gone (deleted, undone away), so a later category given the same address is never chosen on its own;
  // one renamed to is kept while the project's copy with it is on its way.
  const known = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ids = new Set(filterGroups.flatMap((g) => g.terms.map((t) => groupKeyOf(g.id, t.id))));
    if (group && !ids.has(group) && known.current.has(group)) setGroup('');
    known.current = ids;
  });
  const projectCollections = state?.collections;
  const projectAuthors = state?.authors;
  // Made again once a scheduled post's time comes (#5504): it leaves Scheduled for Published.
  const scheduleTick = useScheduleTick();
  const rows = useMemo(
    () =>
      collection
        ? postRows(collection, query, sort, { status, grouping: groupKeyToFilter(groupKey) }, projectCollections, {
            authors: projectAuthors
          })
        : [],
    [collection, projectCollections, projectAuthors, query, sort, status, groupKey, scheduleTick]
  );
  /** Each listed post's place in the list. */
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r.id, i])), [rows]);
  // With timing marks on (scripts/perf), each list of rows as it is committed, with the find it was made for.
  useLayoutEffect(() => {
    if (perfOn) perfMark('posts.listed', { chars: query.length, rows: rows.length, sort });
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // A record's facts under its title (#2869), read for the rows the list draws (and the card), each once while the
  // project is the same, so a find, sort or scroll only looks them up; an article's line is its date.
  const summaryOf = useMemo(() => {
    if (!state || !collection) return (): PostSummary | undefined => undefined;
    const summary = postSummarizer(state, collection);
    const seen = new Map<string, PostSummary | undefined>();
    return (id: string) => {
      if (!seen.has(id)) seen.set(id, summary(id));
      return seen.get(id);
    };
  }, [state, collection]);
  // Each entry's picture, read for the rows drawn and kept until the library or the collection changes (entryPicture
  // reads nothing else).
  const assets = state?.assets;
  const pictureOf = useMemo(() => {
    const seen = new Map<string, AssetRecord | null>();
    return (id: string): AssetRecord | null => {
      if (!state || !collection) return null;
      if (!seen.has(id)) seen.set(id, entryPicture(state, collection, id));
      return seen.get(id) ?? null;
    };
  }, [assets, collection]); // eslint-disable-line react-hooks/exhaustive-deps
  // Entries shown by their pictures: once any entry has one, every row keeps a picture's room, so titles share one edge,
  // and keep it while a find or filter narrows the list (the column never moves under the eye). Looked for until one
  // is found, without working out each entry's picture.
  const pictured = useMemo(() => !!state && !!collection && anyEntryPicture(state, collection), [assets, collection]); // eslint-disable-line react-hooks/exhaustive-deps
  // A pick is of the posts shown: another collection or project starts again, and a post a filter or find hides (or
  // one deleted, or undone away) is let go of, so nothing hidden is ever changed with the rest.
  const pickScope = `${snap?.workspaceKey ?? ''}:${collection?.settings.id ?? ''}`;
  useEffect(() => {
    setPicked(null);
    setFiling(null);
    anchor.current = null;
  }, [pickScope]);
  // The categories and tags of posts no longer all picked (one deleted, or hidden by a change elsewhere) are not asked
  // about: the dialog closes and says why.
  useEffect(() => {
    if (!filing || filingNow.current) return;
    const shown = new Set(rows.map((r) => r.id));
    if (filing.some((id) => !picked?.has(id) || !shown.has(id))) {
      setFiling(null);
      toast(`The ${pluralNoun(entryNounLower(collection))} picked changed, so nothing was filed. Choose again.`, 'error');
    }
  }, [filing, picked, rows, collection]);
  useEffect(() => {
    if (!picked?.size) return;
    const shown = new Set(rows.map((r) => r.id));
    if ([...picked].some((id) => !shown.has(id))) {
      const left = [...picked].filter((id) => shown.has(id));
      setPicked(left.length ? new Set(left) : null);
    }
  }, [rows, picked]);
  // When the open entry changes (from here, the SEO view, an import), its row is brought into view without taking
  // focus from the writer; scrolling the list by hand in between is left alone.
  // An entry opened while a filter hides its row lets go of just the filters that hide it, so the open entry is always
  // in the list; choosing a filter while it is open is left alone.
  const shownId = collection?.settings.id;
  const reveal = useRef<string | null>(null);
  useEffect(() => {
    if (!post?.entryId) return void (reveal.current = null);
    reveal.current = post.entryId;
    if (!collection || post.collectionId !== collection.settings.id || rows.some((r) => r.id === post.entryId)) return;
    const e = Object.hasOwn(collection.entries, post.entryId) ? collection.entries[post.entryId] : undefined;
    if (!e) return;
    // Under another status than the list shows (a draft, scheduled for later #5504, or published): every post then.
    if (status !== 'all' && postStatusOf(e) !== status) setStatus('all');
    if (grouping && !filedUnder(e, grouping)) setGroup('');
    if (query.trim() && !postRows(collection, query, sort, {}, state?.collections, state ?? {}).some((r) => r.id === post.entryId))
      setQuery('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post?.entryId, shownId]);
  // Its row is then brought into view without taking focus from the writer, once the list shows it; scrolling the list
  // by hand in between is left alone. A frame after the commit, once the windowed list has measured the rows it drew
  // (the spacers above a far row can still grow in the commit that draws it), and put in the page if it is not there.
  const revealFrame = useRef(0);
  useEffect(() => {
    // The entry to reveal now: a frame asked for by an earlier render gives way to it.
    const id = reveal.current;
    cancelAnimationFrame(revealFrame.current);
    revealFrame.current = 0;
    if (!id || !listRef.current?.offsetParent || !rowIndex.has(id)) return;
    revealFrame.current = requestAnimationFrame(() => {
      revealFrame.current = 0;
      if (reveal.current !== id || !listRef.current?.offsetParent) return;
      const row = rowsApi.current?.reveal(id);
      if (!row) return;
      reveal.current = null;
      row.scrollIntoView({ block: 'nearest' });
    });
  });
  useEffect(() => () => cancelAnimationFrame(revealFrame.current), []);
  // A form opened from the head or its menu comes into view at the top of the list, wherever the list was scrolled.
  useEffect(() => {
    if (adding) formRef.current?.scrollIntoView({ block: 'nearest' });
  }, [adding]);
  /** Said once when the last filter goes, whichever control cleared it; the polite region is otherwise quiet then. */
  const [restored, setRestored] = useState(false);
  const isFiltered = !!query.trim() || status !== 'all' || !!groupKey;
  const wasFiltered = useRef(false);
  useEffect(() => {
    setRestored(wasFiltered.current && !isFiltered);
    wasFiltered.current = isFiltered;
  }, [isFiltered, query, status, groupKey]);
  // Said for that moment only: another collection, or a post added or deleted, is not the filter coming off.
  const total = collection ? Object.keys(collection.entries).length : 0;
  const shownKey = collection?.settings.id;
  useEffect(() => setRestored(false), [shownKey, total]);
  // The status filter puts each count under its label when its row has no room for them side by side, whatever the
  // sidebar's width and however long the counts: measured when the row resizes and after every render (counts change).
  const [stackCounts, setStackCounts] = useState(false);
  const filters = useRef<HTMLDivElement | null>(null);
  const filtersSeen = useRef<ResizeObserver | null>(null);
  const fitFilters = () => filters.current && setStackCounts(countsNeedStacking(filters.current));
  const fitFiltersNow = useRef(fitFilters);
  fitFiltersNow.current = fitFilters;
  const filtersRef = useCallback((el: HTMLDivElement | null) => {
    filtersSeen.current?.disconnect();
    filters.current = el;
    filtersSeen.current = el ? new ResizeObserver(() => fitFiltersNow.current()) : null;
    if (el) filtersSeen.current!.observe(el);
  }, []);
  useLayoutEffect(() => {
    fitFiltersNow.current();
  });
  // A live session's guest (#2187) writes entries and adds drafts (never while its editing is paused, nor as a viewer),
  // and sorts and finds them; the collections themselves, imports, groupings, publishing and deleting are the host's.
  const role = useStore(viewRole);
  const held = useStore(guestHeld);
  /** The seconds before its source may be synced from here again (#4558): asked before anything can return early. */
  const cooldown = useSyncCooldown(state && collection ? sourceOfCollection(state, collection.settings.id)?.id : undefined);
  if (!snap || !state) return null;
  const all = collection ? Object.keys(collection.entries).length : 0;
  // The status filter counts what the other filters leave (the words found, the term chosen), so a pill never
  // promises more rows than choosing it shows.
  const counts = !collection
    ? { all: 0, published: 0, scheduled: 0, drafts: 0 }
    : query.trim() || grouping
      ? rowCounts(postRows(collection, query, sort, { grouping }, state.collections, state))
      : postCounts(collection);
  const filtered = !!query.trim() || status !== 'all' || !!groupKey;
  const collections = contentRows(state);
  const language = state.site.language;
  const isBlog = collection?.settings.id === POSTS_COLLECTION_ID;
  const noun = entryNounLower(collection);
  // Where a count is said, the collection's own noun: "posts", "essays", "advisors", "properties" ("entries" with none).
  const plural = (n: number) => (n === 1 ? noun : pluralNoun(noun));
  const guest = role !== null;
  const synced = isReadOnlyCollection(collection);
  // A project open read-only (another window has it, or it is a copy) changes nothing, whoever is looking.
  const readOnly = synced || guest || !!snap.readOnly;
  // A copy editor's read-only state carries its grant, and the grant still adds entries (#2187); a pause is `held`.
  const canDraft =
    !synced && !held && !(snap.readOnly && !snap.readOnly.copyOnly) && (!guest || role === 'collaborator' || role === 'copy-editor');
  // What the new-entry form makes, named as the collection it was opened for, whichever the list shows by now.
  const formTarget = !draft
    ? collection
    : Object.hasOwn(state.collections, draft.collectionId)
      ? state.collections[draft.collectionId]
      : undefined;
  const dated = collectionKind(collection?.settings) === 'editorial';
  /** The list's rows as the windowed list lays them out: rows of one size are about one height until drawn. */
  const shapes = useMemo(
    () =>
      rows.map((r, i): PostShape => ({
        key: r.id,
        kind: 'post',
        size: `${fullTitles ? 'full' : 'cut'}:${r.draft || (dated && r.date) ? 'meta' : 'plain'}:${r.matched ? 'found' : ''}`,
        r,
        i
      })),
    [rows, dated, fullTitles]
  );
  const groupings = collection ? postTaxonomies(collection) : [];
  // Import (#3695) takes into any collection that is the project's to write, or that can still take an export's pages
  // (Posts): posts from WordPress or a Markdown folder into one of articles, records into one of records. With none, the
  // import makes Posts. The files are the project's own computer's (#1964): never a guest's, nor a project open read-only.
  const offer = collection ? importOffer(state, { collectionId: collection.settings.id }) : null;
  const canImport = !guest && !snap.readOnly && (!collection || !offer!.refused || (!synced && !!offer!.note));
  const setSort = (s: PostSort) => {
    lastSort = s;
    setSortState(s);
  };
  const setFullTitles = (on: boolean) => {
    lastFullTitles = on;
    setFullTitlesState(on);
  };

  /** Show another collection's entries, once the entry being written is saved; the writer lets go of it. */
  const choose = async (id: string) => {
    // Choosing the one shown is a choice too: a switch still saving the open entry gives way to it.
    const overtaken = choosing();
    const from = document.activeElement;
    // The Add a collection form belongs to the collections level, and is left with it.
    if (getState().contentAdding) setState({ contentAdding: 0 });
    if (id === collection?.settings.id) {
      setState({ contentIndex: false });
      return focusLevel(from);
    }
    const workspaceKey = getState().snapshot?.workspaceKey;
    const currentPost = getState().post;
    if (currentPost && currentPost.collectionId !== id) {
      if (!(await openSaved())) return;
      // Something else chosen meanwhile, or another project opened: that choice stands.
      if (overtaken() || getState().snapshot?.workspaceKey !== workspaceKey) return;
      // Let go of the entry and show the collection in one change, so nothing names the old one in between.
      setState({ post: null, postView: 'write', postReveal: null, contentCollection: id, contentIndex: false });
    } else setState({ contentCollection: id, contentIndex: false });
    setGroup('');
    setStatus('all');
    setQuery('');
    // A form with a title typed keeps it, still for the collection it was opened for (its heading says which).
    dropEmptyNewEntry();
    focusLevel(from);
  };
  /**
   * Into a collection's entries from the collections above them: focus goes to the list's row (or, with none, its first
   * action), once it has drawn, unless the author has put it somewhere else meanwhile.
   */
  const focusLevel = (from: Element | null) =>
    requestAnimationFrame(() => {
      // Put somewhere else meanwhile (the command menu, another panel): it stays there.
      const now = document.activeElement;
      if (now && now !== document.body && now !== from) return;
      const panel = document.querySelector('.posts-panel');
      // One put away with the sidebar (a collection shown as a table takes its width: #5308) is passed over.
      const shown = (el: HTMLElement | null | undefined) => (el && el.getClientRects().length ? el : null);
      (
        shown(panel?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')) ??
        shown(panel?.querySelector<HTMLElement>('.posts-empty .btn')) ??
        // An empty one's actions are the centre's while it lists it.
        shown(document.querySelector<HTMLElement>(EMPTY_LIST_ACTIONS)) ??
        // The table in the sidebar's place: its way in.
        shown(document.querySelector<HTMLElement>('.post-writer-holder:not([hidden]) .entry-table [tabindex="0"]')) ??
        shown(panel?.querySelector<HTMLElement>('.posts-head-add, .posts-back'))
      )?.focus();
    });
  /** Open a post, once the one being written is saved; never over text that could not be (the writer says why). */
  const open = async (entryId: string) => {
    if (!collection) return;
    const overtaken = choosing();
    if (post?.entryId === entryId && post.collectionId === collection.settings.id) return setState({ postView: 'write' });
    const workspaceKey = getState().snapshot?.workspaceKey;
    if (!(await openSaved())) return;
    if (overtaken() || getState().snapshot?.workspaceKey !== workspaceKey) return;
    setState({ post: { collectionId: collection.settings.id, entryId }, postView: 'write', postReveal: null });
  };

  /** Edit with AI…: the entry opens as Open does (the one being written is saved first, or kept), then the chat takes it. */
  const editWithAi = async (entryId: string) => {
    if (!collection) return;
    const collectionId = collection.settings.id;
    await open(entryId);
    const now = getState().post;
    if (now?.collectionId === collectionId && now.entryId === entryId)
      void openSeoChat({ mode: 'edit', scope: 'entry', collectionId, entryId, text: '' });
  };

  const duplicate = async (entryId: string) => {
    if (!collection) return;
    // One entry opens at a time: what is typed for a new one meanwhile is never taken from it.
    if (getState().postOpening) return void toast(OPENING_NOW, 'info');
    // Opening the copy is a choice made now: another made while it saves (an entry, a collection) wins over it.
    const seq = nextChoice();
    const ref = { collectionId: collection.settings.id, entryId };
    const workspaceKey = getState().snapshot?.workspaceKey;
    // Until the copy opens, the writer keeps the entry before it, which takes nothing typed (#1394).
    const opening = { label: 'Opening the copy…' };
    setState({ postOpening: opening });
    // Still the one the writer waits for, in the project it was asked for in.
    const mine = () => getState().postOpening === opening && getState().snapshot?.workspaceKey === workspaceKey;
    try {
      // The copy opens in the writer: whatever it holds is saved first (and the copy has the latest words of its own).
      if (!(await openSaved()) || !mine()) return;
      const s = getState().snapshot;
      const plan = s && duplicatePostOps(s.state, ref);
      if (!plan) return;
      const r = await commitOps(plan.ops, `Duplicate ${noun}`);
      if (!r) return;
      // Filters that would hide the copy (a draft at a new address) let go of it once it opens; a find it matches stays.
      if (!(await openSaved()) || seq !== navigation.current || !mine()) return;
      setState({ post: plan.ref, postView: 'write', postReveal: null, postOpening: null });
      toast(
        `Duplicated as a draft: “${postAt(getState().snapshot!.state, plan.ref)?.title ?? 'copy'}”`,
        'info',
        r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
      );
    } finally {
      if (getState().postOpening === opening) setState({ postOpening: null });
    }
  };

  /**
   * Open Import (#3695) for the collection shown (Posts, made by the import, while there is none), once the entry being
   * written is saved: what it reads is reviewed there.
   */
  const startImport = async () => {
    // Asked for in this project, of this collection: saving the open entry first changes neither.
    const target = { collectionId: collection?.settings.id ?? null };
    const opening = snap.workspaceKey;
    // What focus goes back to, before saving lets a menu Import was chosen in go.
    const opener = dialogOpener();
    if (importing.current) return;
    importing.current = true;
    try {
      if (await openSaved()) openImport(target, opening, opener);
    } finally {
      importing.current = false;
    }
  };
  /** Save structured collection `collectionId` as a spreadsheet, with the entry being written saved first. */
  const exportRecords = async (collectionId: string) => {
    const opening = snap.workspaceKey;
    if (await openSaved()) await exportCollectionCsv(collectionId, opening);
  };

  /**
   * Copy an article as Markdown with its front matter, once what the writer holds of it is saved, so the copy is what
   * is on screen. Said either way, and only in the project it was asked in; a copy says its pictures' files are not in it.
   */
  const copyMarkdown = async (collectionId: string, entryId: string) => {
    const opening = snap.workspaceKey;
    const here = () => getState().snapshot?.workspaceKey === opening;
    const saved = await savePostIfOpen({ collectionId, entryId });
    if (!here()) return;
    if (!saved)
      return void toast('This entry has a change that could not be saved, so it was not copied. Save it, then copy it again.', 'error');
    let md: ReturnType<typeof entryMarkdown>;
    try {
      md = entryMarkdown(getState().snapshot!.state, collectionId, entryId);
    } catch {
      return void toast('This entry could not be written as Markdown.', 'error');
    }
    if (!md) return void toast('That entry is no longer in the project.', 'error');
    // A clipboard that throws rather than refusing is said the same way.
    const { text } = md;
    const copied = await Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(
        () => true,
        () => false
      );
    if (!here()) return;
    if (!copied) return void toast('The Markdown could not be copied. Try again.', 'error');
    toast(md.mediaOmitted ? 'Copied as Markdown. Image files are not included.' : 'Copied as Markdown.', 'success');
  };

  /** Sync a collection's source now, and say what changed; the panel says it is syncing until it is done. */
  const syncNow = (collectionId: string, sourceId: string, name: string) => syncSourceNow(collectionId, sourceId, name);

  /** Detach a collection from its source: its entries become local ones, and the source's settings go. */
  const detach = async (collectionId: string) => {
    const was = getState().snapshot;
    const now = was?.state;
    const c = now && Object.hasOwn(now.collections, collectionId) ? now.collections[collectionId] : undefined;
    const source = now && sourceOfCollection(now, collectionId);
    if (!was || !now || !c || (!source && c.settings.sourceId === undefined)) return;
    const ok = await confirmDialog({
      title: 'Detach to local collection?',
      body: source
        ? `Its entries stay as they are and become ones you edit here. “${source.name}” and its settings are removed, so changes made in the source no longer reach them.`
        : 'Its entries stay as they are and become ones you edit here. The source its settings named is no longer in the project.',
      confirmLabel: 'Detach',
      tone: 'caution',
      icon: 'unlock',
      subject: c.settings.name,
      details: [{ kind: 'undo', text: 'You can undo it.' }]
    });
    if (!ok) return;
    // Only what was asked about: the same project, and the same source.
    const fresh = getState().snapshot;
    if (!fresh || fresh.workspaceKey !== was.workspaceKey) return;
    const cNow = Object.hasOwn(fresh.state.collections, collectionId) ? fresh.state.collections[collectionId] : undefined;
    if (
      sourceFingerprint(sourceOfCollection(fresh.state, collectionId)) !== sourceFingerprint(source) ||
      cNow?.settings.sourceId !== c.settings.sourceId
    )
      return toast('The collection’s source changed meanwhile. Look at it again before detaching it.', 'error');
    const r = await commitOps(
      detachOps(fresh.state, collectionId),
      source ? `Detach ${c.settings.name} from “${source.name}”` : `Detach ${c.settings.name}`,
      undefined,
      fresh.revision
    );
    if (r?.ok)
      toast(
        `${c.settings.name} is a local collection now: its entries are edited here.`,
        'info',
        r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
      );
  };

  /** What can be done with a collection's external source, as items of its options menu. */
  const sourceItems = (collectionId: string): MenuItem[] => {
    const c = state.collections[collectionId];
    const source = sourceOfCollection(state, collectionId);
    // Synced from a source the project has no settings for: it can only be detached.
    const orphan = !source && c.settings.sourceId !== undefined;
    // A project open read-only changes nothing: each change is there, unavailable, and says why.
    const locked = (item: MenuItem): MenuItem =>
      snap.readOnly && 'onSelect' in item ? { ...item, disabled: true, description: 'The project is open read-only.' } : item;
    if (orphan)
      return [
        locked({
          label: 'Detach to local collection',
          icon: <Plug />,
          description: 'Its source is no longer in the project. Keep its entries here, to edit them in the app.',
          onSelect: () => void detach(collectionId)
        })
      ];
    if (source)
      return [
        { heading: `Synced from ${source.name}` },
        {
          label: syncing === collectionId ? 'Syncing…' : 'Sync now',
          icon: <Plug />,
          description: snap.readOnly
            ? 'The project is open read-only.'
            : syncing && syncing !== collectionId
              ? 'Another collection is syncing: this one can sync once it is done.'
              : 'Bring in what changed in the source.',
          disabled: !!syncing || !!snap.readOnly,
          onSelect: () => void syncNow(collectionId, source.id, source.name)
        },
        // Its drafts edited from here (#4651): read and changed in Sanity, never in the collection.
        ...(editsDrafts(source)
          ? [
              {
                label: 'Sanity drafts…',
                description: guest
                  ? 'In a live session, the host edits its Sanity drafts.'
                  : 'Edit, publish and unpublish its documents in Sanity.',
                disabled: guest,
                onSelect: () => openDrafts(collectionId)
              }
            ]
          : []),
        { label: 'Source settings…', onSelect: () => setConnecting(collectionId) },
        locked({
          label: 'Detach to local collection',
          description: 'Keep its entries here, to edit them in the app. A collection with entries cannot be connected to a source again.',
          onSelect: () => void detach(collectionId)
        })
      ];
    if (!canDesign) return [];
    return [
      {
        label: 'Connect external source…',
        icon: <Plug />,
        description: Object.keys(c.entries).length
          ? 'Only an empty collection can be connected: its first sync brings in every entry.'
          : 'Keep it in sync with a CMS, sheet, feed or API.',
        disabled: Object.keys(c.entries).length > 0,
        onSelect: () => setConnecting(collectionId)
      }
    ];
  };

  /** The layout every entry's page is shown with, on the canvas, once the entry being written is saved. */
  const editLayout = async (id: string) => {
    if (!(await saveOpenPost())) return;
    openLayout(id, post?.collectionId === id ? post.entryId : undefined);
  };

  /** Delete a post. One that is linked to or named asks what takes its place (see DeletePostDialog). */
  const remove = async (entryId: string) => {
    if (!collection) return;
    const s = getState().snapshot;
    const e = s && postAt(s.state, { collectionId: collection.settings.id, entryId });
    if (!s || !e) return;
    // Text the open post could not save is part of it: dealt with first, so an Undo of the delete brings back all of it.
    if (post?.entryId === entryId && !(await openSaved())) return;
    if (deleteAsksWhere(s.state, { collectionId: collection.settings.id, entryId }))
      return setDeleting({ collectionId: collection.settings.id, entryId });
    const ok = await confirmDialog({
      title: `Delete this ${noun}?`,
      body: `The ${noun} and everything it holds are removed from the project.`,
      confirmLabel: `Delete ${noun}`,
      danger: true,
      icon: 'delete',
      subject: e.title,
      details: [{ kind: 'undo', text: 'You can undo it.' }]
    });
    if (!ok) return;
    // Linked to, named or given an old address while the question was open: where those go is asked first.
    const now = getState().snapshot;
    if (!now) return;
    if (deleteAsksWhere(now.state, { collectionId: collection.settings.id, entryId }))
      return setDeleting({ collectionId: collection.settings.id, entryId });
    void deletePost(
      { collectionId: collection.settings.id, entryId },
      e.title,
      {},
      now.revision,
      deleteFingerprint(now.state, { collectionId: collection.settings.id, entryId })
    );
  };

  /** The picked posts shown, in the list's order: what the selection's actions change. */
  const chosen = picked ? rows.filter((r) => picked.has(r.id)).map((r) => r.id) : [];
  // What the panel shows and has picked as of its last render, for an action that waited (a save, a question) to see
  // whether it still acts on what is picked.
  pickedNow.current = {
    collectionId: collection?.settings.id ?? null,
    ids: chosen,
    shown: rows.map((r) => r.id),
    query,
    sort,
    filter: { status, ...(grouping ? { grouping } : {}) }
  };
  /**
   * Pick with Shift (the range from the anchor) or Cmd/Ctrl (one more, or one less), as in a file manager. The first
   * pick starts from the open post, the list's selection until then. A pick is a choice too: an entry still opening
   * from an earlier click gives way to it.
   */
  const pick = (id: string, how: 'range' | 'toggle') => {
    if (readOnly) return;
    nextChoice();
    // From the pick and the list as they are when it lands (a menu opened earlier asks after both have moved on).
    const shown = pickedNow.current.shown;
    const open = getState().post;
    const start = open && open.collectionId === pickedNow.current.collectionId && shown.includes(open.entryId) ? open.entryId : null;
    const from = anchor.current && shown.includes(anchor.current) ? anchor.current : start;
    if (how === 'toggle' || !from) anchor.current = id;
    setPicked((was) => {
      // Emptied by hand, it stays an empty pick: the open post is let go of too, as asked.
      return pickRows(shown, was ?? new Set(start ? [start] : []), from, id, how);
    });
  };
  /** Every post the list shows now, as found and filtered. */
  const pickAll = () => {
    if (readOnly || !rows.length) return;
    nextChoice();
    anchor.current = rows[0].id;
    setPicked(new Set(rows.map((r) => r.id)));
  };
  const unpick = () => {
    setPicked(null);
    anchor.current = null;
  };
  /**
   * The project to change the picked posts in, once the open post is saved when it is one of them (an Undo then brings
   * back all of it); null when it could not be, or the list moved on to another collection or project meanwhile.
   */
  const ready = async (ids: string[]) => {
    if (!collection || !ids.length) return null;
    const collectionId = collection.settings.id;
    const workspaceKey = getState().snapshot?.workspaceKey;
    const p = getState().post;
    if (p && p.collectionId === collectionId && ids.includes(p.entryId) && !(await openSaved())) return null;
    const s = getState().snapshot;
    if (
      !s ||
      s.workspaceKey !== workspaceKey ||
      !Object.hasOwn(s.state.collections, collectionId) ||
      isReadOnlyCollection(s.state.collections[collectionId])
    )
      return null;
    if (!stillPicked(ids, collectionId)) return null;
    return { s, collectionId, workspaceKey };
  };
  /**
   * Whether the list still shows the collection asked about, with just those posts picked: a post a filter hid, one
   * picked or let go of, or another collection shown meanwhile means the author is asked to choose again.
   */
  const stillPicked = (ids: string[], collectionId: string) => {
    const now = pickedNow.current;
    // As the project is now, too, with the list's find and filters: a panel put away draws nothing meanwhile.
    const g = getState();
    const live = g.snapshot?.state;
    const listedNow = live ? listedCollection(live, g.contentCollection, g.post)?.settings.id : undefined;
    const c =
      live && listedNow === collectionId && Object.hasOwn(live.collections, collectionId) ? live.collections[collectionId] : undefined;
    const shown = new Set(c ? postRows(c, now.query, now.sort, now.filter, live?.collections, live ?? {}).map((r) => r.id) : []);
    const same =
      now.collectionId === collectionId && now.ids.length === ids.length && ids.every((id) => now.ids.includes(id) && shown.has(id));
    if (!same) toast(`The ${pluralNoun(noun)} picked changed meanwhile, so nothing was changed. Choose again.`, 'error');
    return same;
  };
  /** Run a change to the picked posts, one at a time. */
  const bulk = async (work: () => Promise<unknown>) => {
    if (bulkBusy.current) return;
    bulkBusy.current = true;
    try {
      await work();
    } finally {
      bulkBusy.current = false;
    }
  };
  const many = (n: number) => `${n} ${plural(n)}`;
  const undoOf = (r: { entryId?: string; revision: number; workspaceKey: string }) =>
    r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined;
  /** The shown project, still the one asked about. */
  const sameProject = (workspaceKey: string | undefined) => {
    const now = getState().snapshot;
    return now && now.workspaceKey === workspaceKey ? now : null;
  };

  /**
   * Publish the picked posts, or move them to drafts, as one change. Drafts dated after today are asked about first,
   * as Publish asks of one (#1115); what is sent is checked to be what was asked about.
   */
  const bulkStatus = (ids: string[], draft: boolean) =>
    bulk(async () => {
      const at = await ready(ids);
      if (!at) return;
      const today = todayDate();
      let s = at.s;
      let plan = bulkStatusOps(s.state, at.collectionId, ids, draft, today);
      if (!plan.ops.length) return;
      const n = plan.ops.length;
      if (plan.future.length) {
        const k = plan.future.length;
        const { inNext } = websiteUpdate(boundSite(getState()));
        const ok = await confirmDialog({
          title: `Add ${many(n)} to the next publish?`,
          body: `${k === 1 ? `“${plan.future[0].title}” is` : `${k} of them are`} dated after today. Nothing holds ${k === 1 ? 'it' : 'them'} back until then: added now, ${k === 1 ? 'it is' : 'they are'} included ${inNext}.`,
          confirmLabel: 'Add them now',
          tone: 'neutral',
          icon: 'warning',
          subject: someOf(plan.future.map((f) => f.title)),
          details: [{ kind: 'undo', text: 'You can undo it.' }]
        });
        if (!ok) return;
        const now = sameProject(at.workspaceKey);
        if (!now || !stillPicked(ids, at.collectionId)) return;
        const again = bulkStatusOps(now.state, at.collectionId, ids, draft, today);
        if (JSON.stringify(again) !== JSON.stringify(plan))
          return void toast(`Those ${pluralNoun(noun)} changed meanwhile, so none was added. Add them again to check them.`, 'error');
        s = now;
        plan = again;
      }
      const r = await commitOps(plan.ops, draft ? `Move ${many(n)} to drafts` : `Add ${many(n)} to next publish`, undefined, s.revision);
      if (!r?.ok) return;
      // Said of the host the project publishes to now, if any (#3068); the action stays Undo.
      const when = websiteUpdate(boundSite(getState()));
      const site = boundSite(getState());
      // Those scheduled for later (#5504) wait for their times, whatever the next publish does.
      const waiting = plan.scheduled;
      toast(
        draft
          ? `Moved ${many(n)} to drafts: they come off the website ${when.at}.`
          : waiting === n
            ? `Scheduled ${many(n)}: the website leaves each out until its time, and the first publish after that includes it.`
            : `Added ${many(n)} to the next publish: ${site ? `they go live ${when.from}` : `they are included ${when.inNext}`}${waiting ? `, but for ${waiting} scheduled for later, which wait for their times` : ''}.`,
        'success',
        undoOf(r)
      );
    });

  /**
   * Change one entry's Publication date, the date only (#3031). The open entry is saved first when it is the one changed;
   * another open entry is left alone, and its own saves land beside this change. True when the dialog is done: the date
   * changed, or it could not be and said why. A date that is not valid keeps it open.
   */
  const changeDate = async (target: { collectionId: string; entryId: string; date: string }, next: string): Promise<boolean> => {
    let done = false;
    await bulk(async () => {
      const workspaceKey = getState().snapshot?.workspaceKey;
      const p = getState().post;
      if (p && p.collectionId === target.collectionId && p.entryId === target.entryId && !(await openSaved())) return;
      for (let attempt = 0; attempt < 2; attempt++) {
        const s = getState().snapshot;
        if (!s || s.workspaceKey !== workspaceKey) return void (done = true);
        if (s.readOnly || guestNow())
          return void (toast('The project is read-only here, so the date was not changed.', 'error'), (done = true));
        const plan = changeDatePlan(s.state, target, target.date, next, noun);
        if (!plan.ok) {
          toast(plan.reason, 'error');
          return void (done = plan.kind === 'gone');
        }
        if (plan.unchanged) return void (done = true);
        const r = await commitOps(plan.ops, `Change ${noun} date`, undefined, s.revision, { replanStale: true });
        if (!r) return;
        if (!r.ok) {
          // The renderer's copy of the project may trail the one that refused: planned again only once it has moved on.
          for (let wait = 0; wait < 20 && getState().snapshot?.revision === s.revision; wait++)
            await new Promise((res) => setTimeout(res, 100));
          continue;
        }
        done = true;
        const fresh = postAt(getState().snapshot?.state ?? s.state, target);
        // Scheduled (#5504), it waits for its time whatever its date.
        const waits = !!fresh && isScheduledEntry(fresh);
        const ahead = !waits && fresh && fresh.draft === false && next > todayDate();
        const when = websiteUpdate(boundSite(getState()));
        toast(
          ahead
            ? `Changed the date. It isn’t a draft, so it is still ${when.inNext}, dated ${formatCalendarDate(next, language)}. ${when.schedule}`
            : waits
              ? `Changed the ${noun}’s date to ${formatCalendarDate(next, language)}. It is still scheduled for ${formatScheduledTime(fresh.publishAt, language)}.`
              : `Changed the ${noun}’s date to ${formatCalendarDate(next, language)}.`,
          ahead ? 'info' : 'success',
          undoOf(r)
        );
        return;
      }
      toast(`The project changed meanwhile, so the date was not changed. Try again.`, 'error');
    });
    return done;
  };
  /** The date dialog for one entry, with the date as it is stored now (a save the menu waited for has landed). */
  const openDateDialog = (collectionId: string, entryId: string) => {
    const s = getState().snapshot;
    const e =
      s && !s.readOnly && !guestNow() && !isReadOnlyCollection(s.state.collections[collectionId])
        ? postAt(s.state, { collectionId, entryId })
        : undefined;
    if (!e) return void toast(`The ${noun} can no longer have its date changed.`, 'error');
    setDating({ collectionId, entryId, date: e.publishedAt ?? '' });
  };
  /** Whether a live session's shell is a guest now: the host's dates are not theirs to change. */
  const guestNow = () => viewRole(getState()) !== null;

  /** File the picked posts under terms, or take them out of them, as one change. True once it is made (or needs none). */
  const bulkTerms = async (ids: string[], changes: TermChange[]): Promise<boolean> => {
    let done = false;
    filingNow.current = true;
    await bulk(async () => {
      const at = await ready(ids);
      if (!at) return;
      const { ops, full } = bulkTermOps(at.s.state, at.collectionId, ids, changes);
      // Every one is filed as asked, or none is: one already at the most it can hold says so, and the dialog stays.
      if (full.length)
        return void toast(
          `${someOf(full)} would be filed under more than ${MAX_ENTRY_TERMS} of one grouping, the most ${withArticle(noun)} can have. Check fewer, or clear some.`,
          'error'
        );
      if (!ops.length) return void (done = true);
      const r = await commitOps(ops, `File ${many(ops.length)}`, undefined, at.s.revision);
      if (!r?.ok) return;
      done = true;
      toast(
        `Changed the ${termsManagerTitle(state.collections[at.collectionId]).toLowerCase()} of ${many(ops.length)}.`,
        'success',
        undoOf(r)
      );
    }).finally(() => (filingNow.current = false));
    return done;
  };

  /**
   * Delete the picked posts with one question and as one change (one Undo). Those linked to or named elsewhere ask what
   * takes their place, so they stay, picked, to delete one at a time; the question says so. What is deleted is checked
   * to be what was asked about.
   */
  const bulkDelete = (ids: string[]) =>
    bulk(async () => {
      const at = await ready(ids);
      if (!at) return;
      const plan = bulkDeletePlan(at.s.state, at.collectionId, ids);
      const h = plan.held.length;
      const heldSaid = `${h === 1 ? `“${plan.held[0].title}” is` : `${someOf(plan.held.map((x) => x.title))} are`} linked to or named elsewhere`;
      if (!plan.free.length)
        return void toast(
          `${heldSaid}, so ${h === 1 ? 'it asks' : 'each asks'} what takes ${h === 1 ? 'its' : 'their'} place. Delete ${h === 1 ? 'it' : 'them one at a time'} from ${h === 1 ? 'its' : 'their'} options.`,
          'error'
        );
      const n = plan.free.length;
      const ok = await confirmDialog({
        title: `Delete ${many(n)}?`,
        body: `The ${plural(n)} and everything ${n === 1 ? 'it holds is' : 'they hold are'} removed from the project.`,
        confirmLabel: `Delete ${many(n)}`,
        danger: true,
        icon: 'delete',
        subject: someOf(plan.free.map((f) => f.title)),
        details: [
          ...(h
            ? [
                {
                  kind: 'keep' as const,
                  text: `${h === 1 ? 'One stays' : `${h} stay`}: ${heldSaid}. Delete ${h === 1 ? 'it' : 'each'} on its own to choose what takes its place.`
                }
              ]
            : []),
          { kind: 'undo', text: 'You can undo it.' }
        ]
      });
      if (!ok) return;
      const now = sameProject(at.workspaceKey);
      if (!now || !stillPicked(ids, at.collectionId)) return;
      const again = bulkDeletePlan(now.state, at.collectionId, ids);
      if (JSON.stringify(again.free) !== JSON.stringify(plan.free))
        return void toast(
          `What links to or names those ${pluralNoun(noun)} changed meanwhile, so none was deleted. Delete them again to check.`,
          'error'
        );
      const r = await commitOps(again.ops, `Delete ${many(n)}`, undefined, now.revision);
      if (!r?.ok) return;
      // The ones that stay are still picked, to delete one at a time: the deleted ones go from the pick as they go from
      // the list, leaving whatever else was picked meanwhile.
      toast(`Deleted ${many(n)}`, 'info', undoOf(r));
    });

  /** What can be done with the picked posts, as items of a menu. */
  const bulkItems = (ids: string[]): MenuItem[] => {
    const n = ids.length;
    const s = getState().snapshot?.state ?? state;
    const drafts = collection ? bulkStatusOps(s, collection.settings.id, ids, false).ops.length : 0;
    const published = collection ? bulkStatusOps(s, collection.settings.id, ids, true).ops.length : 0;
    return [
      { heading: `${many(n)} selected` },
      {
        label: drafts && drafts < n ? `Add ${drafts} ${drafts === 1 ? 'draft' : 'drafts'} to next publish` : 'Add to next publish',
        icon: <FileCheck />,
        disabled: !drafts,
        description: drafts ? undefined : `None of them is a draft.`,
        onSelect: () => void bulkStatus(ids, false)
      },
      {
        label: published && published < n ? `Move ${published} to drafts` : 'Move to drafts',
        icon: <FilePen />,
        disabled: !published,
        description: published ? undefined : 'Every one of them is a draft.',
        onSelect: () => void bulkStatus(ids, true)
      },
      ...(groupings.length > 0
        ? [
            {
              label: `${termsManagerTitle(collection!)}…`,
              icon: <Tags />,
              description: 'File them under one, or take them out of it.',
              onSelect: () => setFiling(ids)
            }
          ]
        : []),
      { separator: true },
      ...(n < rows.length ? [{ label: `Select all ${rows.length} shown`, icon: <ListChecks />, onSelect: pickAll }] : []),
      { label: 'Clear selection', onSelect: unpick },
      { separator: true },
      { label: `Delete ${many(n)}…`, icon: <Trash2 />, danger: true, onSelect: () => void bulkDelete(ids) }
    ];
  };

  // The collection by its own name: a renamed blog is called what it was renamed to, everywhere.
  const heading = collection?.settings.name ?? 'Content';
  // Folded as the list finds; a query of accents alone folds to nothing and finds nothing to mark.
  const needle = fold(query.trim());
  const words = needle ? [needle] : [];
  const finding = words.length > 0;
  const tabStop = focusedRow && rowIndex.has(focusedRow) ? focusedRow : post && rowIndex.has(post.entryId) ? post.entryId : rows[0]?.id;
  /** A row, only if it is drawn now. */
  const rowEl = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-post="${CSS.escape(id)}"]`);
  /** A row, put in the page first if the list has left it out (not while React renders or runs effects). */
  const rowAt = (id: string) => rowsApi.current?.reveal(id) ?? rowEl(id) ?? null;
  /** The post whose row has the focus, by its place in the list (-1 for none). */
  const focusedIndex = () => {
    const id = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="option"]')?.dataset.post;
    return id ? (rowIndex.get(id) ?? -1) : -1;
  };
  /** Keyboard focus on a row: its card beside the list shows while its title is cut short (past its two lines). */
  const showPeek = (row: HTMLElement | null) =>
    setPeek(row?.matches(':focus-visible') && hasCard.current(row.dataset.post!, row) ? { id: row.dataset.post! } : null);
  /** The row keyboard focus is on, while it shows (its preview comes back when the pointer leaves another). */
  const keyboardPeek = () => {
    const row = listRef.current?.querySelector<HTMLElement>('[role="option"]:focus-visible');
    return row?.dataset.post && hasCard.current(row.dataset.post, row) ? { id: row.dataset.post } : null;
  };
  const source = collection ? sourceOfCollection(state, collection.settings.id) : undefined;
  /** Attached to a source the project no longer has: it can only be detached, as its options say. */
  const orphaned = !!collection && !source && collection.settings.sourceId !== undefined;
  /** Syncing this collection from its source: not once it was detached meanwhile. */
  const syncingHere = !!collection && syncing === collection.settings.id && !!source && !orphaned;
  /** Connected to a source whose first sync hasn't brought entries in: the entries come from the source, so no manual Add or Import is offered (#3187). */
  const connectedUnsynced = !!source && !orphaned && !synced;
  /** The head's New button resumes a titled form typed for another collection, and says so. */
  const resumes = adding && !!title.trim() && !!formTarget && formTarget !== collection;

  /** From the site preview back to the writer: focus goes to the writer's Preview in site, where it left from. */
  const backToWriting = () => {
    setState({ postView: 'write' });
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      (document.querySelector<HTMLElement>('.post-preview-btn') ?? document.querySelector<HTMLElement>('.post-title-input'))?.focus();
    });
  };

  /**
   * Open the new-entry form for the collection shown, under the head that opened it. A title typed is resumed as it is,
   * for the collection it was opened for, never turned into another's: here, from the main list's form too.
   */
  const openForm = () => {
    if (collection) startNewEntry(collection.settings.id, 'sidebar');
  };
  const cancelAdd = () => {
    cancelNewEntry();
    // To the New button, the empty list's own add (the head has none while it shows), or the options button where the
    // shown collection has neither (a synced one).
    requestAnimationFrame(() =>
      (
        headAdd.current ??
        document.querySelector<HTMLElement>('.posts-panel .posts-empty .btn') ??
        document.querySelector<HTMLElement>(EMPTY_LIST_ACTIONS) ??
        headOptions.current
      )?.focus()
    );
  };

  /** The collection's options: its order, its groupings, imports, settings, layout and source. */
  const openOptions = (el: HTMLElement) => {
    if (!collection) return;
    const id = collection.settings.id;
    // Synced from a source, or once was (its source gone): its source's own group, at the end.
    const linked = !!sourceOfCollection(state, id) || collection.settings.sourceId !== undefined;
    // What comes in and goes out, after its settings and before how the list is shown (#5458): a one-time copy and a
    // collection kept in step sit together, to be chosen between. The host's, never a guest's.
    const bringIn: MenuItem[] = guest
      ? []
      : [
          // One Import for every kind of file (#3695): a collection that can take none says why.
          ...(canImport
            ? [
                {
                  label: 'Import…',
                  icon: <FileDown />,
                  description: offer?.note ?? importHint(collection),
                  disabled: !!offer?.refused,
                  onSelect: () => void startImport()
                }
              ]
            : []),
          ...(linked ? [] : sourceItems(id)),
          ...(!dated
            ? [
                {
                  label: 'Export as a spreadsheet (.csv)…',
                  icon: <FileUp />,
                  description: readOnly
                    ? `Every ${noun}, to read in a spreadsheet.`
                    : `Every ${noun}, to edit in a spreadsheet and import again.`,
                  onSelect: () => void exportRecords(id)
                }
              ]
            : [])
        ];
    // A listing is still reachable from the collection while one entry is open in the writer.
    const page = collectionPages(state).get(indexRowId(id));
    const items: MenuItem[] = [
      ...(page
        ? [
            {
              label: 'View collection page',
              icon: <Eye />,
              hint: page.route,
              onSelect: () => void openCollectionPage(id)
            }
          ]
        : []),
      ...(canDesign
        ? [
            {
              label: 'Collection settings…',
              icon: <Settings2 />,
              description: 'Fields, groupings and pages.',
              onSelect: () => void openSaved().then((ok) => ok && (setSchemaAt(undefined), setSchema(id)))
            },
            ...(page
              ? [
                  {
                    label: 'Edit index',
                    icon: <LayoutTemplate />,
                    description: 'The page that lists this collection’s entries.',
                    onSelect: () => void selectCollectionPage(id)
                  }
                ]
              : []),
            {
              label: 'Edit entry layout',
              icon: <LayoutTemplate />,
              description: hasDetailPages(collection.settings)
                ? `The layout every ${noun}’s page is shown with.`
                : 'Turn on entry pages in Collection settings to edit their layout.',
              disabled: !hasDetailPages(collection.settings),
              onSelect: () => void editLayout(id)
            }
          ]
        : []),
      ...(guest
        ? []
        : ([
            {
              label: 'Contributor links…',
              icon: <Link2 />,
              description: `Personal links for writers to draft ${pluralNoun(noun)} and pages.`,
              onSelect: () => openContributors(id)
            },
            { separator: true }
          ] as MenuItem[])),
      ...(bringIn.length ? [...bringIn, { separator: true } as MenuItem] : []),
      { heading: 'Sort' },
      ...POST_SORTS.map((s) => ({ label: s.label, checked: sort === s.id, onSelect: () => setSort(s.id) })),
      { separator: true },
      {
        label: 'Show full titles',
        checked: fullTitles,
        toggle: true,
        description: 'Every title whole, rather than in two lines.',
        onSelect: () => setFullTitles(!fullTitles)
      }
    ];
    if (!guest) {
      const more: MenuItem[] = [
        ...(!readOnly && rows.length > 1
          ? [
              {
                label: `Select all ${rows.length} shown`,
                icon: <ListChecks />,
                description: `To add them to the next publish, move them to drafts, file or delete them together. Shift+click or ${isMac ? '⌘' : 'Ctrl+'}click picks some.`,
                onSelect: pickAll
              }
            ]
          : []),
        ...(groupings.length > 0 && canDesign && !synced
          ? [
              {
                label: `${termsManagerTitle(collection)}…`,
                icon: <Tags />,
                description: `Add, rename or delete ${termsManagerTitle(collection).toLowerCase()}.`,
                onSelect: () => setManaging(true)
              }
            ]
          : [])
      ];
      if (more.length) items.push({ separator: true }, ...more);
      const source = linked ? sourceItems(id) : [];
      if (source.length) items.push({ separator: true }, ...source);
    }
    menu.openAt(el, items, `${heading} options`);
  };

  /** The Sanity document an entry was synced from, when its source's drafts are edited here and this computer holds it (#4651). */
  const draftOf = (entryId: string): string | undefined => {
    if (!collection || guest) return undefined;
    const source = sourceOfCollection(state, collection.settings.id);
    const e = Object.hasOwn(collection.entries, entryId) ? collection.entries[entryId] : undefined;
    return editsDrafts(source) && e?.source?.sourceId === source!.id ? e.source.externalId : undefined;
  };

  /** A post's options, at its … button or where the pointer or keyboard asked for them. */
  const postMenu = (at: HTMLElement | { x: number; y: number; row: HTMLElement }, r: PostRow) => {
    const current = post?.entryId === r.id && post.collectionId === collection?.settings.id;
    // One of several picked: what is done to them all, as a file manager offers.
    const several = !readOnly && chosen.length > 1 && chosen.includes(r.id);
    const isPicked = chosen.includes(r.id);
    // Picking from the menu too, for a keyboard where ⌘Space is the system's.
    const pickItem: MenuItem[] = readOnly
      ? []
      : [
          {
            label: isPicked ? `Deselect ${noun}` : `Select ${noun}`,
            icon: <ListChecks />,
            description: isPicked ? undefined : 'To act on it with others.',
            onSelect: () => pick(r.id, 'toggle')
          }
        ];
    const own: MenuItem[] = [
      { label: current ? 'Open (already open)' : `Open ${noun}`, disabled: current, onSelect: () => void open(r.id) },
      // An article's words and details, for drafts, published and synced ones alike.
      ...(isArticleCollection(collection)
        ? [{ label: 'Copy as Markdown', icon: <ClipboardCopy />, onSelect: () => void copyMarkdown(collection!.settings.id, r.id) }]
        : []),
      ...(draftOf(r.id) ? [{ label: 'Edit Sanity draft…', onSelect: () => openDrafts(collection!.settings.id, draftOf(r.id)!) }] : []),
      ...(readOnly
        ? []
        : [
            // The entry opens in the writer and the chat becomes an edit of it alone, the message box ready.
            ...(editsWithAi ? [{ label: 'Edit with AI…', icon: <Sparkles />, onSelect: () => void editWithAi(r.id) }] : []),
            { label: 'Duplicate as draft', icon: <Copy />, onSelect: () => void duplicate(r.id) },
            { label: 'Change date…', icon: <CalendarDays />, onSelect: () => openDateDialog(collection!.settings.id, r.id) }
          ])
    ];
    // Delete stands apart at the end, after picking, so the destructive command is never the one next to Select.
    const removal: MenuItem[] = readOnly
      ? []
      : [{ separator: true }, { label: `Delete ${noun}…`, icon: <Trash2 />, danger: true, onSelect: () => void remove(r.id) }];
    const picking: MenuItem[] = pickItem.length ? [{ separator: true }, ...pickItem] : [];
    // Of several picked: what is done to them all first, then this one's own commands (Delete asks what takes the
    // place of one that is linked to, which deleting them all leaves). Opened for a post other than the open one, the
    // menu names it first, since the open one keeps the stronger highlight in the list.
    const items: MenuItem[] = several
      ? [...bulkItems(chosen), { separator: true }, { heading: r.title }, ...own, ...picking, ...removal]
      : [...(current ? [] : [{ heading: r.title } as MenuItem]), ...own, ...picking, ...removal];
    setRowMenuFor(r.id);
    const label = several ? `${many(chosen.length)} selected` : `${r.title} options`;
    // Focus goes back to the row when the menu closes, put in the page again if the list let it go meanwhile (a change
    // elsewhere moved it far from the view).
    const back = () => {
      const row = rowIndex.has(r.id) ? rowAt(r.id) : null;
      // Focus comes back without scrolling: the row is brought into view first.
      row?.scrollIntoView({ block: 'nearest' });
      return row;
    };
    // Past the sidebar's edge level with the row, where there is room, so it covers none of the rows it acts on: from
    // its … button, a right-click or the keyboard alike, as a page's row menu opens.
    if (at instanceof HTMLElement) rowMenu.openAt(at, items, label, { beside: true, returnTo: () => (at.isConnected ? at : back()) });
    else {
      const beside = besideSidebar(at.row, '[data-post]');
      rowMenu.open(beside.x, beside.y, items, label, () => (at.row.isConnected ? at.row : back()), { beside: true });
    }
  };

  // Type-ahead: printable keys jump to the next entry whose title starts with what was typed (as in Pages).
  const typeAhead = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey || e.key === ' ') return false;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.isContentEditable) return false;
    const ta = typeahead.current;
    const now = Date.now();
    ta.text = now - ta.at > 700 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
    ta.at = now;
    // Over every post the list holds, drawn or not.
    const cur = focusedIndex();
    const repeat = ta.text.length > 1 && [...ta.text].every((c) => c === ta.text[0]);
    const needle = fold(repeat ? ta.text[0] : ta.text);
    const start = needle.length > 1 ? Math.max(0, cur) : cur + 1;
    for (let k = 0; k < rows.length; k++) {
      const i = (start + k) % rows.length;
      if (fold(rows[i].title).startsWith(needle)) {
        e.preventDefault();
        // Focus only: opening is Enter or Space, so typing never saves and swaps the post being written.
        if (i !== cur) rowAt(rows[i].id)?.focus();
        return true;
      }
    }
    return true;
  };

  const onFindKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown' && rows.length) {
      e.preventDefault();
      rowAt(finding || !tabStop ? rows[0].id : tabStop)?.focus();
    } else if (e.key === 'Enter' && finding && rows.length) {
      e.preventDefault();
      void open(rows[0].id);
    } else if (e.key === 'Escape' && query) {
      e.stopPropagation();
      setQuery('');
    }
  };

  const importButton = canImport && (
    <Tooltip label="Import" skip={labelFits}>
      {/* Named for itself: a narrow panel shows only its icon. */}
      <button
        className="btn btn-sm btn-ghost posts-head-menu"
        data-testid="posts-import"
        aria-haspopup="dialog"
        aria-label="Import…"
        onClick={() => void startImport()}
      >
        <FileDown aria-hidden="true" /> <span className="posts-head-label">Import…</span>
      </button>
    </Tooltip>
  );

  // The site's authors (#4331), for the host, once the site has posts to credit them on (a blog, a news collection) or
  // has authors already: an authorless brochure site never meets them.
  const authorCount = Object.keys(state?.authors?.authors ?? {}).length;
  const showsAuthors = !guest && !!state && offersAuthors(state);
  const authorsEntry = showsAuthors && (
    <ul className="list content-collections content-authors" aria-label="Site">
      <li>
        <button className="list-item content-collection" data-authors="" onClick={() => setAuthorsOpen(true)}>
          <span className="post-glyph" aria-hidden="true">
            <UsersRound />
          </span>
          <span className="post-text">
            <span className="post-title">Authors</span>
            <span className="post-meta">
              {authorCount ? `${authorCount} ${authorCount === 1 ? 'author' : 'authors'}` : 'No authors yet'}
            </span>
          </span>
          <ChevronRight className="content-collection-go" aria-hidden="true" />
        </button>
      </li>
    </ul>
  );
  const authorsDialog = authorsOpen && (
    <AuthorsManager
      key={typeof authorsOpen === 'object' ? `${authorsOpen.authorId}:${authorsOpen.field ?? ''}` : 'list'}
      start={typeof authorsOpen === 'object' ? authorsOpen : undefined}
      onClose={() => {
        setAuthorsOpen(false);
        // Back to Authors in Content's list, or, over a collection's entries, to the panel's first control.
        requestAnimationFrame(() =>
          (
            document.querySelector<HTMLElement>('.posts-panel [data-authors]') ??
            document.querySelector<HTMLElement>('.posts-panel button:not([disabled])')
          )?.focus()
        );
      }}
    />
  );

  // No collection yet: the centre offers the starters; the sidebar keeps its header, neutral status and host-only Import.
  if (!collection)
    return (
      <div className="posts-panel">
        <div className="panel-head">
          <h3>Content</h3>
          {importButton}
          {menu.node}
        </div>
        <div className="panel-body">
          <p className="posts-note">No collections yet.</p>
          {authorsEntry}
        </div>
        {authorsDialog}
      </div>
    );

  // A structured collection with no fields yet: Add fields leads its empty state, as its note says to (#5230).
  const addFieldsFirst = canDesign && !isBlog && emptyNeedsFields(collection, canDraft, connectedUnsynced);
  const addFieldsButton = (
    <button
      className="btn btn-sm btn-primary"
      data-testid="posts-add-fields-empty"
      aria-haspopup="dialog"
      onClick={() => void openSaved().then((ok) => ok && (setSchemaAt('fields'), setSchema(collection.settings.id)))}
    >
      <Settings2 aria-hidden="true" /> Add fields
    </button>
  );

  // Content's top level: the project's collections, each opening its entries. The one the entries were last shown for
  // (or the open entry's) is the current one, where Back from its entries comes to.
  if (atIndex)
    return (
      <div className="posts-panel posts-index">
        <div className="panel-head">
          <h3>Content</h3>
          {!guest && <ReviewBadge entries />}
          {canDesign && (
            <Tooltip label="Add a collection" skip={labelFits}>
              <button
                className="btn btn-sm btn-ghost posts-head-add"
                aria-label="Add a collection"
                aria-expanded={addingCollection}
                onClick={() => void toggleAddCollection()}
              >
                <Plus aria-hidden="true" /> <span className="posts-head-label">Add collection</span>
              </button>
            </Tooltip>
          )}
          {menu.node}
        </div>
        <div className="panel-body">
          {previewing && post && (
            <div className="posts-previewing" role="status">
              <span>{previewBanner(state, post, previewAt)}</span>
              <button className={`btn btn-sm${naming ? '' : ' btn-primary'}`} onClick={backToWriting}>
                <ArrowLeft aria-hidden="true" /> Back to writing
              </button>
            </div>
          )}
          <ul className="list content-collections" aria-label="Collections">
            {collections.map((c) => {
              const col = state.collections[c.id];
              const page = collectionPages(state).get(indexRowId(c.id));
              const n = postCounts(col);
              const nounOf = entryNounLower(col);
              // The open entry's collection, as Pages marks it; with none open, focus says where Back came from.
              const current = post?.collectionId === c.id;
              const facts = `${n.all ? `${n.all} ${n.all === 1 ? nounOf : pluralNoun(nounOf)}` : `No ${pluralNoun(nounOf)} yet`}${
                n.drafts > 0 ? `, including ${n.drafts} ${n.drafts === 1 ? 'draft' : 'drafts'}` : ''
              }`;
              return (
                <li key={c.id}>
                  <button
                    className={`list-item content-collection${current ? ' current' : ''}${page ? ' has-page' : ''}`}
                    data-collection={c.id}
                    aria-current={current ? 'true' : undefined}
                    onClick={() => void choose(c.id)}
                  >
                    <span className="post-glyph" aria-hidden="true">
                      {isArticleCollection(col) ? <Newspaper /> : <FileText />}
                    </span>
                    <span className="post-text">
                      <span className="post-title">{c.name}</span>
                      <span className="post-meta">
                        {c.synced && (
                          <>
                            <span className="badge">Synced</span>{' '}
                          </>
                        )}
                        {facts}
                      </span>
                    </span>
                    <ChevronRight className="content-collection-go" aria-hidden="true" />
                  </button>
                  {page && (
                    <Tooltip side="right" label={`View ${page.title} page`} state={page.route}>
                      <button
                        type="button"
                        className="icon-btn sm content-collection-view"
                        aria-label={`View ${page.title} page`}
                        onClick={() => void openCollectionPage(c.id)}
                      >
                        <Eye aria-hidden="true" />
                      </button>
                    </Tooltip>
                  )}
                </li>
              );
            })}
          </ul>
          {authorsEntry}
        </div>
        {authorsDialog}
      </div>
    );

  // Find, and the filters, once the list is long enough to need them, or while one is in use: a short list is read
  // whole, and its Draft badges say its state. By the collection's whole count, so finding never hides its own field.
  const totals = postCounts(collection);
  /** The entry open in the writer, when it is this collection's: its row never shows a card. */
  const openId = post?.collectionId === collection.settings.id ? post.entryId : null;
  hasCard.current = (id, row) => {
    if (id === openId) return false;
    const e = collection.entries[id];
    return !!pictureOf(id) || !!(dated ? e?.excerpt?.trim() : summaryOf(id)?.text) || titleCut(row);
  };
  // A row's handlers, as the panel has them now: the rows (PostListRow, memoized) call them through rowActions, which
  // never changes, so a row is drawn again only when what it shows changes.
  rowHandlers.current = {
    click: (e, r) => {
      if (!readOnly && (e.shiftKey || pickKey(e))) {
        e.currentTarget.focus({ preventScroll: true });
        return pick(r.id, e.shiftKey ? 'range' : 'toggle');
      }
      // A plain click opens the entry, the selection again, and the start of a later range.
      unpick();
      anchor.current = r.id;
      window.clearTimeout(hoverPeek.current);
      setPeek(null);
      void open(r.id);
    },
    keyDown: (e, r) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === ' ' && !readOnly && pickKey(e)) (e.preventDefault(), pick(r.id, 'toggle'));
      else if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), unpick(), (anchor.current = r.id), void open(r.id));
      // Escape lets go of the picked posts first.
      else if (e.key === 'Escape' && picked?.size) (e.stopPropagation(), unpick());
      // Escape puts away a card that shows (the row cut short); a find's whole titles show none, so it leaves the find.
      else if (e.key === 'Escape' && finding) {
        // Escape leaves the find and keeps this row, now in its place in the whole list (its card goes too).
        e.stopPropagation();
        setPeek(null);
        setQuery('');
        requestAnimationFrame(() => {
          const row = rowAt(r.id);
          row?.scrollIntoView({ block: 'nearest' });
          row?.focus({ preventScroll: true });
        });
      } else if (e.key === 'Escape' && peek && peek.id !== openId) (e.stopPropagation(), setPeek(null));
      else if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        e.preventDefault();
        const b = e.currentTarget.getBoundingClientRect();
        setPeek(null);
        postMenu({ x: b.left + 24, y: b.bottom, row: e.currentTarget }, r);
      }
    },
    menu: (at, r) => postMenu(at, r)
  };
  /** ↑/↓ to the post before or after, Home/End to the list's first or last, over every post it holds, drawn or not.
   *  Focus only: opening is Enter or Space. Modified arrows belong to picking. */
  const stepKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
    const i = focusedIndex();
    const n =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? rows.length - 1
          : e.key === 'ArrowDown'
            ? Math.min(rows.length - 1, i + 1)
            : Math.max(0, i - 1);
    if (!rows[n] || n === i) return;
    e.preventDefault();
    rowAt(rows[n].id)?.focus();
  };
  const listBlocks: Array<RowBlock<PostShape>> = [
    {
      key: 'posts',
      rows: shapes,
      props: {
        id: `${uid}-list`,
        className: `list posts-list${finding ? ' finding' : ''}${fullTitles ? ' full-titles' : ''}${pictured ? ' pictured' : ''}`,
        role: 'listbox',
        'aria-multiselectable': readOnly ? undefined : true,
        'aria-label': finding ? `${heading} matching “${query.trim()}”` : heading,
        'aria-description': `Type a title to jump to it. Enter opens it; Shift+F10 opens its options.${readOnly ? '' : ` Shift+Up or Down picks a range, ${isMac ? '⌘' : 'Ctrl+'}Space picks one more, ${isMac ? '⌘' : 'Ctrl+'}A picks every one shown.`}`,
        hidden: !rows.length,
        onFocus: (e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
          setFocusedRow(row?.dataset.post ?? null);
          showPeek(row);
        },
        onBlur: (e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPeek((p) => (p?.hover ? p : null));
        },
        // An entry's preview shows beside the sidebar when the pointer rests on its row, as it does for keyboard focus;
        // once one shows, the next row's replaces it at once. The row's … is a control of its own, with its tooltip.
        onPointerMove: (e) => {
          if (e.pointerType !== 'mouse') return;
          const target = e.target as HTMLElement;
          const row = target.closest<HTMLElement>('[role="option"]');
          const id = row?.dataset.post;
          const over = target.closest('.actions');
          const at = !row || !id ? '' : over ? `${id} …` : id;
          if (hoverOn.current === at) return;
          hoverOn.current = at;
          window.clearTimeout(hoverPeek.current);
          // Between rows, or crossing the list's edge on the way to the card: the same moment's grace as leaving it.
          if (!row || !id) return leavePeek();
          window.clearTimeout(peekGrace.current);
          // Over the row's … (its own tooltip): no card from either source. The open entry (its writer is beside it)
          // and a row with nothing to add show none, and leave a keyboard row's card be.
          if (over) return setPeek(null);
          if (id === openId || !hasCard.current(id, row)) return setPeek((p) => (p?.hover ? null : p));
          if (peek?.hover && peek.id === id) return;
          const warm = !!peek?.hover && peek.id !== openId;
          const show = () => row.isConnected && row.matches(':hover') && setPeek({ id, hover: true });
          if (warm) show();
          else hoverPeek.current = window.setTimeout(show, 450);
        },
        onPointerLeave: () => {
          hoverOn.current = null;
          leavePeek();
        },
        onKeyDown: (e) => {
          const t = e.target as HTMLElement;
          const onRow = t.getAttribute('role') === 'option';
          if (onRow && !readOnly && pickKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a')
            return void (e.preventDefault(), pickAll());
          if (onRow && !readOnly && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            // Focus moves on, and the range runs from the anchor (the row it started on) to the row it reaches: over
            // every post the list holds, drawn or not.
            e.preventDefault();
            const i = rowIndex.get(t.dataset.post ?? '') ?? -1;
            const next = i < 0 ? undefined : rows[e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1)];
            if (!next) return;
            if (!anchor.current || !rowIndex.has(anchor.current)) anchor.current = t.dataset.post ?? null;
            rowAt(next.id)?.focus();
            pick(next.id, 'range');
            return;
          }
          if (!typeAhead(e)) stepKeys(e);
        }
      }
    }
  ];
  const year = new Date().getFullYear();
  const delivered = siteDelivered(snap.publishStatus, snap.unexported);
  const optionsLabel = `${entryNoun(collection)} options`;
  /** One post's row, as the windowed list draws it: what it shows is worked out only for the rows drawn. */
  const drawRow = ({ r, i }: PostShape) => {
    const entry = Object.hasOwn(collection.entries, r.id) ? collection.entries[r.id] : undefined;
    return (
      <PostListRow
        r={r}
        pos={i + 1}
        count={rows.length}
        entry={entry}
        byline={dated ? entryByline(state ?? {}, entry) : ''}
        current={post?.entryId === r.id && post.collectionId === collection.settings.id}
        picking={!!picked}
        isPicked={!!picked?.has(r.id)}
        menuOpen={rowMenu.isOpen && rowMenuFor === r.id}
        tabbable={r.id === tabStop}
        dated={dated}
        language={language}
        year={year}
        summary={dated ? undefined : summaryOf(r.id)}
        queued={delivered && !r.draft && !r.scheduled && postLive(r.id, false, snap.publishStatus, snap.unexported, false) === 'queued'}
        pic={pictureOf(r.id)}
        devUrl={devUrl}
        words={words}
        readOnly={readOnly}
        optionsLabel={optionsLabel}
        actions={rowActions}
      />
    );
  };
  const showFind = all >= 6 || !!query;
  const kinds = [totals.published, totals.scheduled, totals.drafts].filter((n) => n > 0).length;
  // Scheduled posts (#5504) are always worth finding, however few the posts.
  const showStatus = (all >= 4 && kinds > 1) || (kinds > 1 && totals.scheduled > 0) || status !== 'all';
  const showGroups = filterGroups.length > 0 && (all >= 4 || !!groupKey);

  return (
    <div className="posts-panel">
      <div className="panel-head posts-head">
        {/* Up to Content's collections, in the band the Content level's title sits in. Named for what it shows rather than
            "Content", which the writer's breadcrumb beside it says for a way up that closes the open entry: this one keeps it. */}
        <div className="posts-head-nav">
          <Tooltip
            state={
              post
                ? `Show all collections. The open ${post.collectionId === collection.settings.id ? entryNounLower(collection) : 'entry'} stays open.`
                : 'Show all collections'
            }
          >
            <button className="btn btn-sm btn-ghost posts-back" onClick={() => void showContentIndex(false)}>
              <ChevronLeft aria-hidden="true" /> Browse collections
            </button>
          </Tooltip>
        </div>
        <div className="posts-head-main">
          <Tooltip label={heading} skip={untruncated}>
            <h3 className="ellipsis">{heading}</h3>
          </Tooltip>
          {!guest && <ReviewBadge collectionId={collection.settings.id} />}
          <SourceStaleBadge
            attached={synced && !!source && !orphaned}
            status={
              source && !orphaned && Object.hasOwn(snap.sourceSyncStatus ?? {}, source.id) ? snap.sourceSyncStatus![source.id] : undefined
            }
          />
          {!canDraft || (!all && !resumes) ? (
            synced ? (
              <span className="badge posts-readonly">Read-only</span>
            ) : null
          ) : (
            <Tooltip
              label={resumes ? 'Continue draft' : `New ${noun}`}
              state={resumes ? `New ${entryNounLower(formTarget)} in ${formTarget!.settings.name}` : undefined}
              skip={labelFits}
            >
              <button
                ref={headAdd}
                className="btn btn-sm btn-ghost posts-head-add"
                aria-expanded={adding}
                aria-controls={adding ? `${uid}-add` : undefined}
                aria-label={resumes ? `Continue draft: new ${entryNounLower(formTarget)} in ${formTarget!.settings.name}` : `New ${noun}`}
                {...waitOpen}
                onClick={() => !entryOpening && (adding && !title.trim() ? cancelAdd() : openForm())}
              >
                <Plus aria-hidden="true" /> <span className="posts-head-label">{resumes ? 'Continue draft' : `New ${noun}`}</span>
              </button>
            </Tooltip>
          )}
          {/* The collection's options, beside the name they act on. */}
          <Tooltip label={`${heading} options`} state={canDesign ? 'Settings, layout, sort and import' : 'Sort and display options'}>
            <button
              ref={headOptions}
              className="icon-btn sm posts-head-options"
              aria-label={`${heading} options`}
              {...menu.triggerProps('options')}
              data-testid={`collection-options-${collection.settings.id}`}
              onClick={(e) => openOptions(e.currentTarget)}
            >
              <MoreHorizontal />
            </button>
          </Tooltip>
        </div>
        {menu.node}
      </div>
      {(synced || syncingHere || source) && (
        <SourceSyncNote
          name={orphaned ? undefined : source?.name}
          attached={synced}
          orphaned={orphaned}
          syncing={syncingHere}
          status={
            source && !orphaned && Object.hasOwn(snap.sourceSyncStatus ?? {}, source.id) ? snap.sourceSyncStatus![source.id] : undefined
          }
          canSync={!syncing && !snap.readOnly && !guest}
          cooldown={cooldown}
          onSync={
            source && !orphaned && !snap.readOnly && !guest ? () => void syncNow(collection.settings.id, source.id, source.name) : undefined
          }
        />
      )}
      {(showFind || showStatus || showGroups) && (
        <div className="posts-tools">
          {showFind && (
            <div className={`search posts-find${query ? ' has-query' : ''}`}>
              <Search aria-hidden="true" />
              <input
                ref={findInput}
                className="input"
                placeholder={`Find among ${all} ${plural(all)}`}
                aria-label={`Find ${withArticle(noun)} by its words, groupings or fields`}
                aria-controls={`${uid}-list`}
                value={query}
                spellCheck={false}
                // Emptied, its Escape steps back or leaves Content (Editor's key handler).
                data-escape-exits
                onChange={
                  perfOn
                    ? (e) => perfWork('posts.findKey', () => setQuery(e.target.value), { chars: e.target.value.length })
                    : (e) => setQuery(e.target.value)
                }
                onKeyDown={onFindKey}
              />
              {query && (
                <Tooltip label="Clear">
                  <button
                    className="icon-btn sm search-clear"
                    aria-label="Clear find"
                    onClick={() => (setQuery(''), findInput.current?.focus())}
                  >
                    <X />
                  </button>
                </Tooltip>
              )}
            </div>
          )}
          {(showStatus || showGroups) && (
            <div ref={filtersRef} className={`posts-filters${stackCounts ? ' stacked' : ''}`}>
              {showStatus && (
                <Segmented
                  radio
                  label={`Show ${plural(2)}`}
                  value={status}
                  onChange={setStatus}
                  options={postStatuses(totals, status).map((s) => ({
                    value: s.id,
                    label: (
                      // Each count beside its label, or under it when the row has no room for that (countsNeedStacking); both
                      // reserve their chosen (bold) width, so choosing a filter never moves its neighbours.
                      <span className="posts-filter-option">
                        <span className="seg-label" data-label={s.label}>
                          {s.label}
                        </span>{' '}
                        <span className="seg-label posts-filter-count" data-label={String(counts[s.id])}>
                          {counts[s.id]}
                        </span>
                      </span>
                    )
                  }))}
                />
              )}
              {showGroups && (
                // One term of any grouping: each grouping a group of options when there are several.
                <select
                  className="select sm posts-category"
                  aria-label={`Filter by ${filterTitle}`}
                  value={groupKey}
                  // Closed, its Escape steps back or leaves Content, as the find beside it does once empty.
                  data-escape-exits
                  onChange={(e) => setGroup(e.target.value)}
                >
                  <option value="">All {filterTitle}</option>
                  {filterGroups.length === 1
                    ? filterGroups[0].terms.map((t) => (
                        <option key={t.id} value={groupKeyOf(filterGroups[0].id, t.id)}>
                          {t.label}
                        </option>
                      ))
                    : filterGroups.map((g) => (
                        <optgroup key={g.id} label={g.label}>
                          {g.terms.map((t) => (
                            <option key={t.id} value={groupKeyOf(g.id, t.id)}>
                              {t.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                </select>
              )}
            </div>
          )}
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {filtered
          ? rows.length
            ? `${rows.length} of ${all} ${plural(all)}`
            : `No ${noun} matches`
          : restored
            ? `All ${all} ${plural(all)} shown`
            : ''}
      </span>
      {/* Mounted before a sync starts, so its start is said; the note under the head is for the eye. */}
      <span className="sr-only" role="status">
        {syncingHere ? `Syncing ${heading} from ${source?.name ?? 'its source'}…` : ''}
      </span>
      {schema && <CollectionSchemaDialog collectionId={schema} at={schemaAt} onClose={() => setSchema(null)} />}
      {managing && (
        <TermsManager
          collectionId={collection.settings.id}
          onClose={() => setManaging(false)}
          onRenamed={(tax, from, to) => group === groupKeyOf(tax, from) && setGroup(groupKeyOf(tax, to))}
        />
      )}
      {deleting && <DeletePostDialog target={deleting} onClose={() => setDeleting(null)} />}
      {dating && <ChangeDateDialog target={dating} onApply={(d) => changeDate(dating, d)} onClose={() => setDating(null)} />}
      {filing && (
        <BulkTermsDialog
          collectionId={collection.settings.id}
          ids={filing}
          onApply={(changes) => bulkTerms(filing, changes)}
          onClose={() => setFiling(null)}
        />
      )}
      <div
        ref={bodyRef}
        className={`panel-body${scrolled ? ' scrolled' : ''}`}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
      >
        {adding && draft && (
          <div ref={formRef}>
            <NewEntryForm
              draft={draft}
              target={formTarget}
              shown={collection}
              // Never into one synced from a source meanwhile: its title stays in view, to cancel.
              canDraft={canDraft && takesNewEntry(state, formTarget)}
              place="sidebar"
              id={`${uid}-add`}
              onCancel={cancelAdd}
            />
          </div>
        )}
        {previewing && post && (
          <div className="posts-previewing" role="status">
            <span>{previewBanner(state, post, previewAt)}</span>
            <button className={`btn btn-sm${naming ? '' : ' btn-primary'}`} onClick={backToWriting}>
              <ArrowLeft aria-hidden="true" /> Back to writing
            </button>
          </div>
        )}
        {!all && !adding && centreLists && <p className="posts-note">No {pluralNoun(noun)} yet.</p>}
        {!all && !adding && !centreLists && (
          <div className="posts-empty">
            <p>
              {isBlog
                ? `Write articles, news and updates. Each ${noun} gets a page of its own on the site.`
                : addFieldsFirst
                  ? `No ${pluralNoun(noun)} yet. ${NO_FIELDS_NOTE}`
                  : `No ${pluralNoun(noun)} yet.`}
            </p>
            {/* Fields first where the note asks for them first; the first entry is then the other way in. */}
            {addFieldsFirst && addFieldsButton}
            {canDraft && !connectedUnsynced && (
              <button
                className={`btn btn-sm${addFieldsFirst ? '' : ' btn-primary'}`}
                {...waitOpen}
                onClick={() => !entryOpening && openForm()}
              >
                <Plus aria-hidden="true" /> {isBlog ? `Write the first ${noun}` : `Add the first ${noun}`}
              </button>
            )}
            {/* Offered only where something can come in: the options' Import… says why when nothing can. */}
            {offersEmptyImport(state, collection, { guest, readOnlyProject: !!snap.readOnly }) && (
              <Tooltip state={importHint(collection)}>
                <button
                  className="btn btn-sm"
                  data-testid="posts-import-empty"
                  aria-haspopup="dialog"
                  aria-label={`Import into ${collection.settings.name}…`}
                  onClick={() => void startImport()}
                >
                  <FileDown aria-hidden="true" /> Import…
                </button>
              </Tooltip>
            )}
            {/* An empty collection is the one a source can be connected to (#5458): offered beside Import, so a one-time
                copy and a collection kept in sync are chosen between where the choice is made. */}
            {canDesign && !connectedUnsynced && collection.settings.sourceId === undefined && (
              <Tooltip state="Keep it in sync with a CMS, sheet, feed or API">
                <button
                  className="btn btn-sm"
                  data-testid="posts-connect-empty"
                  aria-haspopup="dialog"
                  onClick={() => setConnecting(collection.settings.id)}
                >
                  <Plug aria-hidden="true" /> Connect external source…
                </button>
              </Tooltip>
            )}
            {groupings.length > 0 && canDesign && !synced && (
              <Tooltip state={`Add, rename or delete ${termsManagerTitle(collection).toLowerCase()}`}>
                <button className="btn btn-sm btn-ghost" aria-haspopup="dialog" onClick={() => setManaging(true)}>
                  <Tags aria-hidden="true" /> {termsManagerTitle(collection)}
                </button>
              </Tooltip>
            )}
          </div>
        )}
        {all > 0 && filtered && !rows.length && (
          <div className="posts-none">
            <p>
              {query.trim() && status === 'all' && !groupKey
                ? `No ${noun} has “${query.trim()}” in its words, groupings or fields.`
                : `No ${noun} matches these filters.`}
            </p>
            {(status !== 'all' || groupKey || query.trim()) && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  setStatus('all');
                  setGroup('');
                  setQuery('');
                  // Back to the find, or (a list too short for one) to the list it shows again.
                  if (findInput.current) findInput.current.focus();
                  else requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus());
                }}
              >
                Show all {plural(2)}
              </button>
            )}
          </div>
        )}
        {rows.length > 0 && (finding || !!groupKey || sort !== 'newest') && (
          // What narrows or orders the list beyond what the filter row shows: the count found, and a sort other than
          // newest first (chosen in the options menu).
          <p className="posts-count" aria-hidden="true">
            {[
              (finding || groupKey) && `${rows.length} of ${all} ${plural(all)}`,
              sort !== 'newest' &&
                `${finding || groupKey ? 'sorted' : 'Sorted'} by ${POST_SORTS.find((s) => s.id === sort)!.label.toLowerCase()}`
            ]
              .filter(Boolean)
              .join(', ')}
          </p>
        )}
        {!readOnly && chosen.length > 0 && (
          <div className="posts-picked" role="group" aria-label={`${many(chosen.length)} selected`}>
            <span className="posts-picked-count" aria-live="polite">
              {chosen.length} selected
            </span>
            <button
              className="btn btn-sm"
              {...rowMenu.triggerProps('bulk')}
              data-testid="posts-bulk-actions"
              onClick={(e) => (setRowMenuFor(null), rowMenu.openAt(e.currentTarget, bulkItems(chosen), `${many(chosen.length)} selected`))}
            >
              Actions <ChevronDown aria-hidden="true" />
            </button>
            <Tooltip label="Clear selection">
              <button className="icon-btn md" aria-label="Clear selection" onClick={unpick}>
                <X />
              </button>
            </Tooltip>
          </div>
        )}
        <div className="posts-list-wrap" ref={listRef}>
          <WindowedRows
            scroller={bodyRef}
            blocks={listBlocks}
            row={drawRow}
            keep={[tabStop, openId, rowMenu.isOpen ? rowMenuFor : null, peek?.id]}
            api={rowsApi}
          />
          {(() => {
            // The open entry is in the writer beside it already: its row shows no preview.
            const r = peek && !rowMenu.isOpen && peek.id !== openId ? rows[rowIndex.get(peek.id) ?? -1] : undefined;
            if (!r) return null;
            const entry = collection.entries[r.id];
            const pic = pictureOf(r.id);
            const when = dated && r.date ? shortDate(r.date, language, { withYear: true }) : null;
            const credits = entryByline(state ?? {}, entry);
            const author = dated && credits ? `By ${credits}` : '';
            const meta = (
              <>
                <span className="badge">
                  {POST_LIVE_WORDS[postLive(r.id, r.draft, snap?.publishStatus, snap?.unexported, false, r.scheduled)]}
                </span>
                {(when || author) && (
                  <Facts>
                    {when ?? ''}
                    {author}
                  </Facts>
                )}
              </>
            );
            const text = (dated ? entry?.excerpt?.trim() : summaryOf(r.id)?.text) || undefined;
            // A portrait (taller than wide) is framed taller and from its top, so a face is never cut at the brow.
            const tall = !!pic?.width && !!pic.height && pic.height > pic.width;
            return (
              <ListPeek
                key={r.id}
                row={() => rowEl(r.id)}
                // A card only where it adds to the row: a picture, words, or the title the row cuts short.
                cut={(row) => hasCard.current(r.id, row)}
                title={r.title}
                route={r.route}
                media={pic ? <Picture a={pic} devUrl={devUrl} lazy /> : undefined}
                mediaShape={tall ? 'tall' : 'wide'}
                meta={meta}
                text={text}
                onPointerEnter={() => window.clearTimeout(peekGrace.current)}
                onPointerLeave={leavePeek}
              />
            );
          })()}
        </div>
      </div>
      {rowMenu.node}
      {/* Authors opened from elsewhere (Find's Open) while a collection's entries show: its dialog, over them. */}
      {authorsDialog}
    </div>
  );
}
