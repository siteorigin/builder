/**
 * A collection's settings (#675), as a stack of cards in the dialog (the Site settings treatment): the collection (its
 * name, what one entry is called and what an entry is), its fields, its groupings, then the pages the website has for
 * it, their language, the RSS feed, comments under its entries and what search engines are told. The title's line says, as the Pages sidebar's row
 * does, how many entries it has and where its pages are as saved, then where they will be when the form moves them.
 * Everything changed is saved together, as one step to undo, when the dialog's Save is pressed; the engine's refusal
 * (an address taken, a field a layout shows) is said inside the dialog, at the field it is about where it can be, and
 * the dialog stays open with what was typed.
 *
 * The fields are rows of one list inside their card (a list's items are rows, not cards), each a fold: closed, a row
 * says the field's label, kind with what it is set to, and the name layouts read it by; open, its line says a saved
 * field's kind is fixed, and it holds the field's settings, every control with a visible label, its last yes-or-no
 * settings on one line with its Remove. An open field's line is held at the top of the dialog while its settings scroll
 * under it, so a long list's settings never lose which field they are. Fields move up and down with buttons on the row
 * (their order is the order an entry's form shows them in).
 * A field just added opens, and so does one a refusal is about; a refusal stays said in the footer until the settings
 * are reloaded.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, ExternalLink, Info, Library, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import {
  COLLECTION_FIELD_TYPES,
  MAX_LIST_FIELD_CELLS,
  type Collection,
  type CollectionComments,
  type CollectionFieldSchema,
  type CollectionKind,
  type EntryStructuredFact,
  type EntryStructuredType,
  type EnumProp,
  type ListFieldCellSchema,
  type ListFieldSchema,
  type ProjectState,
  type RssContent
} from '@shared/types';
import {
  ENTRY_FACT_LABELS,
  ENTRY_STRUCTURED_TYPES,
  ENTRY_STRUCTURED_TYPE_LABELS,
  ENTRY_TYPE_FACTS,
  PRICED_TYPES,
  PUBLISHER_ROLES,
  defaultEntryType,
  typePhrase
} from '@shared/entry-structured-data';
import { RECORD_CARD_FACTS, isFactField } from '@shared/entry-feed';
import { api, claimRefusals, commitOps, confirmDialog, getState, useStore } from '../store';
import { ChoiceField, Facts, Field, Modal, SwitchRow, useMenu } from '../components/ui';
import { DisclosureMark } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';
import {
  ADDABLE_CELL_TYPES,
  FIELD_TYPE_LABELS,
  addCell,
  cellProblems,
  draftCardChoice,
  draftCardFields,
  draftChooseCards,
  draftCommentsProblem,
  draftEntryType,
  draftFactFields,
  draftFeedChoice,
  draftFeedNote,
  draftFieldEdit,
  draftInFeed,
  draftKindFeeds,
  draftMappedTypes,
  draftNewComments,
  entryNoun,
  entryNounLower,
  fieldNameFor,
  newFieldRow,
  normalizePrefix,
  retypeCell,
  retypeRow,
  rowCells,
  rowTitleKey,
  rowWithCells,
  titleChoices,
  schemaDraftOf,
  schemaLosses,
  schemaUpdateOp,
  settleDraft,
  type CellRow,
  type CollectionFieldType,
  type FieldRow,
  type ListCellType,
  type SchemaDraft
} from '@shared/content';
import { isImeComposing } from '../lib/ime';
import {
  collectionLanguage,
  collectionTranslationMembers,
  inheritedCollectionLanguage,
  sameLanguage,
  siteLanguage,
  translationGroup
} from '@shared/languages';
import { hasArchivePages, hasDetailPages, isSyncedCollection } from '@shared/collections';
import {
  COMMENT_PASTE_MAX,
  COMMENT_VALUE_MAX,
  checkCollectionComments,
  commentAdapter,
  commentAdapters,
  fillCommentSettings
} from '@shared/comments';
import { bulkReplacementChoices } from '../lib/page-removal';
import {
  chosenIndexPage,
  indexLinksChosen,
  linkPlaces,
  reviewIndexLinks,
  type IndexLinkChoice,
  type IndexLinkReview
} from '../lib/index-links';
import { languageName } from './VisitorText';
import './CollectionSchemaDialog.css';

/** What each kind of entry is, in the words Add collection asks it with ("Each entry is"). */
const KIND_HINTS: Record<CollectionKind, string> = {
  editorial: 'Dated text, written in the distraction-free editor, such as a blog post.',
  structured: 'The fields below, filled in for each one, such as a role, a date and a photo.'
};

/**
 * Where a collection's pages are, as the Pages sidebar's row says it: the index's address, the folder its entries' pages
 * are in when there is no index, or that it only feeds lists.
 */
function placeOf(route: string | undefined, detail: boolean, archive: boolean): string {
  if (!detail) return 'Lists only';
  return route ? (archive ? route : `in ${route}`) : '';
}

/** The names of a saved list field's own fields (its cells), which a new one's name must not take; none for another kind. */
const listFieldsOf = (f: CollectionFieldSchema | undefined) => (f?.type === 'list' ? (f.fields ?? {}) : {});

/** "Client, Year finished and Sector", as a sentence lists them. */
const listed = (words: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(words);

/**
 * The quiet line under the dialog's title, as the Pages sidebar's row says it (#4347): how many entries, and where its
 * pages are, or that it only feeds lists; a synced collection also says where its entries are from. It says the
 * collection as saved: what the form changes is said in the form until Save, so an address refused is never shown here.
 */
function collectionMeta(collection: Collection, sourceName: string | undefined, pending?: string): string {
  const n = Object.keys(collection.entries ?? {}).length;
  const parts = [`${n} ${n === 1 ? 'entry' : 'entries'}`];
  const place = placeOf(collection.settings.route, hasDetailPages(collection.settings), hasArchivePages(collection.settings));
  if (place) parts.push(place);
  if (pending) parts.push(pending);
  if (isSyncedCollection(collection.settings)) parts.push(`Synced from ${sourceName ?? 'an external source'}`);
  return parts.join(', ');
}

export function CollectionSchemaDialog({
  collectionId,
  onClose,
  at,
  opener
}: {
  collectionId: string;
  onClose: () => void;
  /** What focus goes back to, when it was captured as the dialog was asked for (a menu it was chosen in has closed since). */
  opener?: HTMLElement;
  /** Where to open: at its Fields, scrolled to and with Add a field ready, or at A page for each entry. */
  at?: 'fields' | 'pages';
}) {
  const snap = useStore((s) => s.snapshot);
  const collection = snap && Object.hasOwn(snap.state.collections, collectionId) ? snap.state.collections[collectionId] : undefined;
  /** The project this dialog was opened in: a draft is never saved into another. */
  const [opening] = useState(() => snap?.workspaceKey);
  /**
   * The collection as the draft was made from it, and the project's revision then: what Save compares the draft with,
   * and the only revision it is saved at, so nothing changed meanwhile (a term added, a field) is ever written over.
   */
  const [base, setBase] = useState(() => (collection && snap ? { collection, revision: snap.revision } : null));
  const [draft, setDraft] = useState<SchemaDraft | null>(() => (collection ? schemaDraftOf(collection) : null));
  const [error, setError] = useState<string | null>(null);
  /** The collection changed since the draft was made: Save waits for the author to look at it again. */
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  /** A refusal about the collection's address: said at the Address field, which takes focus, with the footer pointing to it. */
  const [addressRefusal, setAddressRefusal] = useState<string | null>(null);
  /** The field rows open for editing, by key: closed, a row is its label, kind and name. */
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  /** A Save was refused for something in the draft: what it is about is marked where it is, until it is put right. */
  const [checked, setChecked] = useState(false);
  /** What becomes of the links to its index as Save turns it off (#6929): nothing until the author says. */
  const [indexChoice, setIndexChoice] = useState<IndexLinkChoice | null>(null);
  /** How many rows were added, for each one's key while its name is not settled. */
  const added = useRef(0);
  const uid = useId();
  const addMenu = useMenu();
  const ready = !!(snap && collection && draft && base);
  /** The links in the way, while the form turns off an index the website has. */
  const indexOff = !!(collection && draft && hasArchivePages(collection.settings) && !(draft.detail && draft.archive));
  const indexLinks = useMemo(
    () => (snap && collection && indexOff ? reviewIndexLinks(snap.state, collectionId) : null),
    [snap, collection, indexOff, collectionId]
  );
  useEffect(() => {
    if (!at || !ready) return;
    const raf = requestAnimationFrame(() => {
      const target = document.getElementById(at === 'fields' ? `${uid}-add-field` : `${uid}-detail`);
      target?.scrollIntoView({ block: 'center' });
      // Add a field takes focus as the dialog opens (data-autofocus); the switch takes it here.
      if (at === 'pages') target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [at, ready, uid]);
  if (!snap || !collection || !draft || !base || snap.workspaceKey !== opening) return null;
  const state = snap.state;
  // Only records with an index have cards of facts; a choice already made is kept while the index is off.
  const hasCards = draft.kind === 'structured' && draft.detail && draft.archive;
  const cards = draftCardFields(draft);
  // A refusal stays said while it still holds: one made stale by a change elsewhere goes only when the settings reload.
  const set = (patch: Partial<SchemaDraft>) => {
    setDraft({ ...draft, ...patch });
    if (stale) return;
    setError(null);
    // A refused address stays said, at its field and in the footer, until the address or whether entries have pages
    // changes: another edit (or another refusal put right) leaves it.
    if ('route' in patch || 'detail' in patch) setAddressRefusal(null);
  };
  /** Move field `i` by `step`, keeping focus on the button that moved it. */
  const move = (i: number, step: -1 | 1) => {
    const j = i + step;
    if (j < 0 || j >= draft.fields.length) return;
    const fields = [...draft.fields];
    [fields[i], fields[j]] = [fields[j], fields[i]];
    set({ fields });
    const rowKey = fields[j].key ?? fields[j].name;
    // At the end it moved to, its button there is disabled: the other one takes focus.
    const dir =
      (j === 0 && step === -1) || (j === fields.length - 1 && step === 1) ? (step === -1 ? 'down' : 'up') : step === -1 ? 'up' : 'down';
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-move="${CSS.escape(`${rowKey}:${dir}`)}"]`)?.focus());
  };
  const setField = (i: number, row: FieldRow) => set(draftFieldEdit(draft, i, row));
  const keyOf = (f: FieldRow) => f.key ?? f.name;
  const toggle = (rowKey: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(rowKey)) next.add(rowKey);
      return next;
    });
  /** Remove field `i`; focus goes to its neighbour's row, or to Add a field when it was the last. */
  const removeField = (i: number) => {
    const rest = draft.fields.filter((_, j) => j !== i);
    const near = rest[i] ?? rest[i - 1];
    set({ fields: rest });
    requestAnimationFrame(() =>
      (near
        ? document.querySelector<HTMLElement>(`[data-row="${CSS.escape(keyOf(near))}"] .cs-field-toggle`)
        : document.getElementById(`${uid}-add-field`)
      )?.focus()
    );
  };
  const collections = Object.values(state.collections)
    .map((c) => c.settings)
    .sort((a, b) => a.name.localeCompare(b.name));

  /** Start again from the collection as it is now: what was typed here goes. */
  const reload = () => {
    const now = getState().snapshot;
    const c = now && Object.hasOwn(now.state.collections, collectionId) ? now.state.collections[collectionId] : undefined;
    if (!now || !c) return onClose();
    setBase({ collection: c, revision: now.revision });
    setDraft(schemaDraftOf(c));
    setStale(false);
    setError(null);
    setAddressRefusal(null);
    setChecked(false);
    setIndexChoice(null);
    // The Reload button goes with the refusal: editing resumes at the name.
    requestAnimationFrame(() => document.getElementById(`${uid}-name`)?.focus());
  };
  /** Whether the collection's settings are still as the draft was made from (its entries and the rest of the project aside). */
  const sameSettings = (latest: Collection | undefined) =>
    !!latest && JSON.stringify(latest.settings) === JSON.stringify(base.collection.settings);
  const changedMeanwhile = () => {
    setStale(true);
    setError(
      `${base.collection.settings.name}’s settings were changed elsewhere while these were open, so they can’t be saved over them. Reloading shows the new settings and discards what you changed here.`
    );
    // Save is disabled under the focus that pressed it: Reload, the way on, takes it.
    requestAnimationFrame(() => document.getElementById(`${uid}-reload`)?.focus());
  };

  const save = async () => {
    const now = getState().snapshot;
    if (!now || now.workspaceKey !== opening || !Object.hasOwn(now.state.collections, collectionId)) return onClose();
    // A change elsewhere in the project (an entry added, a page edited) leaves what this draft was made from as it was:
    // the draft is saved on top of it. Only a change to the collection's own settings (a term added, a field) asks for
    // a reload, so nothing changed meanwhile is ever written over.
    let at = base;
    if (now.revision !== base.revision) {
      const latest = now.state.collections[collectionId];
      if (!sameSettings(latest)) return changedMeanwhile();
      at = { collection: latest, revision: now.revision };
      setBase(at);
    }
    const c = at.collection;
    // A name cleared would be kept as it was without a word: it is refused, marked and focused, as a field's label is.
    const settled = draft.name.trim() ? settleDraft(c, draft) : 'A collection needs a name.';
    if (typeof settled === 'string') {
      // What it refuses is in a field or a grouping: the rows it can be about open and are marked, and the first takes
      // focus, so the cause is in sight and the next keystrokes put it right.
      const about = draft.fields.filter((f) => !f.schema.label.trim() || (f.schema.type === 'list' && cellProblems(f).size)).map(keyOf);
      if (about.length) setOpen((o) => new Set([...o, ...about]));
      setChecked(true);
      requestAnimationFrame(() => {
        // The row comes into view from its head, so what the refusal is about (the field's name, kind and layout name)
        // is on screen with the control; then the control takes focus where it is.
        const el = document.querySelector<HTMLElement>('.cs [aria-invalid="true"]');
        (el?.closest('.cs-field, .cs-group') ?? el?.closest('.field'))?.scrollIntoView({ block: 'nearest' });
        el?.focus({ preventScroll: true });
        // A field taller than the body (a list field's sub-field) can leave the control out of sight, or under its
        // field's line held at the top: it comes first, clear of that line (the body's scroll padding leaves room).
        const body = el?.closest('.modal-body')?.getBoundingClientRect();
        const held = el?.closest('.cs-field')?.querySelector(':scope > .cs-field-head')?.getBoundingClientRect();
        const at = el?.getBoundingClientRect();
        const top = Math.max(body?.top ?? 0, held && held.top <= (body?.top ?? 0) + 1 ? held.bottom + 4 : 0);
        if (body && at && (at.top < top || at.bottom > body.bottom)) el?.scrollIntoView({ block: 'nearest' });
      });
      return setError(settled);
    }
    const op = schemaUpdateOp(c, settled);
    if (!op) return onClose();
    const losses = schemaLosses(c, settled);
    if (losses.length) {
      const ok = await confirmDialog({
        title: 'Remove what the entries hold?',
        body: `Saving removes ${losses.join('; ')}.`,
        confirmLabel: 'Save and remove',
        danger: true,
        icon: 'delete',
        subject: c.settings.name,
        details: [{ kind: 'undo', text: 'You can undo it.' }]
      });
      if (!ok) return;
      // Another project opened while the question was open: nothing of this draft is its.
      const after = getState().snapshot;
      if (!after || after.workspaceKey !== opening) return onClose();
      // Changed while the question was open: what it said may no longer be all that goes. A change elsewhere is saved on
      // top of, as above, while what it asked about is still all that goes.
      if (after.revision !== at.revision) {
        const latest = after.state.collections[collectionId];
        if (!latest || !sameSettings(latest) || schemaLosses(latest, settled).join() !== losses.join()) return changedMeanwhile();
        at = { collection: latest, revision: after.revision };
        setBase(at);
      }
    }
    // With the settings, in the one change: the links go where the author said, read against the links there are now.
    if (op.pages?.archive === false && hasArchivePages(at.collection.settings)) {
      const chosen = indexLinksChosen(getState().snapshot!.state, collectionId, indexChoice);
      if (chosen) op.indexLinks = chosen;
    }
    setBusy(true);
    let refused: string | null = null;
    // A refusal that names the links in the way is not about a field, whatever words their names hold.
    let linksHold = false;
    // Only at the revision the draft was checked against: a change made meanwhile is never written over.
    const r = await claimRefusals(
      (e) => {
        refused = e.message;
        const details = e.details as { references?: number; locked?: boolean; synced?: boolean } | undefined;
        linksHold = !!(details?.references || details?.locked || details?.synced);
        return true;
      },
      () => commitOps([op], `Change ${c.settings.name} settings`, undefined, at.revision)
    );
    // At once: a refusal below focuses what it is about, which the form held still (inert) would not let it.
    flushSync(() => setBusy(false));
    if (r?.ok) return onClose();
    // Set by the sink while the commit ran, which control flow analysis cannot see.
    const said = refused as string | null;
    // The engine refuses an address taken, too deep or the Home page's by naming it: said at the Address field, in view
    // and focused, so the next keystrokes put it right.
    if (said && !linksHold && draft.detail && /\baddress\b/i.test(said)) {
      setAddressRefusal(said);
      setError(null);
      // Pages comes into view from its title, which the footer names, with the field; then the field takes focus.
      requestAnimationFrame(() => {
        const input = document.getElementById(`${uid}-route`);
        input?.closest('.cs-part')?.scrollIntoView({ block: 'nearest' });
        const body = input?.closest('.modal-body')?.getBoundingClientRect();
        const at = input?.closest('.field')?.getBoundingClientRect();
        if (body && at && (at.top < body.top || at.bottom > body.bottom)) input?.closest('.field')?.scrollIntoView({ block: 'nearest' });
        input?.focus({ preventScroll: true });
      });
    } else if (said) {
      setError(said);
      // The links in the way are listed under Pages, with what can become of them.
      // Save was disabled under the focus that pressed it: the first choice there takes it, or the list of links alone.
      if (linksHold)
        requestAnimationFrame(() => {
          const el = document.getElementById(`${uid}-index-links`);
          el?.scrollIntoView({ block: 'nearest' });
          (el?.querySelector<HTMLElement>('[role="switch"]') ?? el)?.focus({ preventScroll: true });
        });
    } else if (getState().snapshot?.revision !== at.revision && !sameSettings(getState().snapshot?.state.collections[collectionId]))
      changedMeanwhile();
    else setError('The settings could not be saved.');
  };

  const addField = (type: CollectionFieldType) => {
    const label = FIELD_TYPE_LABELS[type];
    const key = `new-${++added.current}`;
    // The new field opens, and its label takes focus, so the next keystrokes name it.
    setOpen((o) => new Set(o).add(key));
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-row="${key}"] .cs-field-body input`)?.select());
    set({
      fields: [...draft.fields, newFieldRow(type, label, collectionId, key)]
    });
  };
  const addGrouping = () => {
    const key = `new-${++added.current}`;
    // The new grouping's name takes focus, so the next keystrokes name it.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-group="${key}"] input`)?.select());
    set({ taxonomies: [...draft.taxonomies, { id: '', label: 'Grouping', added: true, key }] });
  };
  /** Remove grouping `i`; focus goes to its neighbour's name, or to Add a grouping when it was the last. */
  const removeGrouping = (i: number) => {
    const rest = draft.taxonomies.filter((_, j) => j !== i);
    const near = rest[i] ?? rest[i - 1];
    set({ taxonomies: rest });
    requestAnimationFrame(() =>
      (near
        ? document.querySelector<HTMLElement>(`[data-group="${CSS.escape(near.key ?? near.id)}"] input`)
        : document.getElementById(`${uid}-add-group`)
      )?.focus()
    );
  };

  // The name each new field will be saved under, made from its label the way Save makes it (settleDraft).
  const previews = new Map<string, string>();
  const taken = new Set([...draft.fields.filter((f) => !f.added).map((f) => f.name), ...Object.keys(collection.settings.fields ?? {})]);
  for (const f of draft.fields) {
    if (!f.added || !f.schema.label.trim()) continue;
    const name = fieldNameFor(f.schema.label.trim(), taken);
    taken.add(name);
    previews.set(keyOf(f), name);
  }
  // The address as Save will take it, for the hints that show it: none while it is refused or is Home's.
  const typedRoute = normalizePrefix(draft.route);
  const shownRoute = !addressRefusal && typedRoute && typedRoute !== '/' ? typedRoute : '';
  const footerError = error ?? (addressRefusal ? 'The address can’t be used. Choose another under Pages.' : null);
  // Where the pages will be once saved, said after the saved collection's line when the form has changed it.
  const savedPlace = placeOf(collection.settings.route, hasDetailPages(collection.settings), hasArchivePages(collection.settings));
  const draftPlace = draft.detail && !shownRoute ? null : placeOf(shownRoute, draft.detail, draft.archive);
  const pending = !stale && draftPlace && draftPlace !== savedPlace ? `${draftPlace} when saved` : undefined;
  const sourceId = collection.settings.sourceId;
  const sources = state.sources ?? {};
  const sourceName = sourceId && Object.hasOwn(sources, sourceId) ? sources[sourceId].name : undefined;
  // The fields on the index cards, by label, in the order the cards show them (the fields' order).
  const labelOf = (f: FieldRow) => f.schema.label.trim() || 'Untitled field';
  const chosen = draft.fields.filter((f) => cards?.includes(keyOf(f))).map(labelOf);
  const facts = draft.fields.filter((f) => isFactField(f.schema));
  const kindNoun = draft.kind === 'structured' ? 'entries made of fields' : 'articles';
  // What one entry is called as the form has it, kind and all, before it is saved.
  const nounOf = (singularName: string) => ({ settings: { ...collection.settings, singularName, kind: draft.kind } });

  return (
    <Modal
      title={`${collection.settings.name} settings`}
      subtitle={collectionMeta(collection, sourceName, pending)}
      icon={
        <span className="cs-glyph" aria-hidden="true">
          <Library />
        </span>
      }
      onClose={onClose}
      opener={opener}
      busy={busy}
      wide
      // A draft can hold many fields' edits: only Cancel, Close and Escape end it.
      dismissOnBackdrop={false}
      footer={
        <>
          {footerError && (
            <p className="field-error cs-error" role="alert">
              {footerError}
            </p>
          )}
          <span className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {/* Save can't go on over settings changed elsewhere: reloading them is the way on, so it takes Save's place. */}
          {stale ? (
            <button id={`${uid}-reload`} className="btn btn-primary" onClick={reload} disabled={busy}>
              Reload settings
            </button>
          ) : (
            <button className="btn btn-primary" onClick={() => void save()} disabled={busy} data-testid="schema-save">
              {busy ? 'Saving…' : 'Save'}
            </button>
          )}
        </>
      }
    >
      {/* While Save runs, the form holds still: what is saved is what was there when Save was pressed. */}
      <div className="cs" inert={busy || undefined} aria-busy={busy || undefined}>
        <section className="cs-part" aria-labelledby={`${uid}-what`}>
          <h3 id={`${uid}-what`}>Collection</h3>
          <div className="cs-row">
            <Field label="Name" controlId={`${uid}-name`} error={checked && !draft.name.trim() ? 'A collection needs a name.' : undefined}>
              <input
                id={`${uid}-name`}
                className="input"
                maxLength={80}
                value={draft.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            </Field>
            <Field
              label="One entry is called"
              controlId={`${uid}-singular`}
              hint={`Shown as “New ${entryNounLower(nounOf(draft.singularName))}”.`}
            >
              <input
                id={`${uid}-singular`}
                className="input"
                maxLength={80}
                placeholder={entryNoun(nounOf(''))}
                value={draft.singularName}
                onChange={(e) => set({ singularName: e.target.value })}
              />
            </Field>
          </div>
          {/* Asked as Add collection asks it, in its order and words. */}
          <ChoiceField<CollectionKind>
            label="Each entry is"
            hint={KIND_HINTS[draft.kind]}
            value={draft.kind}
            onChange={(kind) => set({ kind })}
            options={[
              { value: 'structured', label: 'A set of fields' },
              { value: 'editorial', label: 'An article' }
            ]}
          />
          <SwitchRow
            checked={draft.hasBody}
            onChange={(hasBody) => set({ hasBody })}
            label="Entries have text of their own"
            hint={
              draft.hasBody
                ? 'Each entry has text of its own besides its fields. Turning it off needs every entry’s text cleared first.'
                : 'Entries are made of their fields only.'
            }
          />
        </section>
        <section className="cs-part" aria-labelledby={`${uid}-fields`}>
          <h3 id={`${uid}-fields`}>Fields</h3>
          <p className="cs-note">
            {draft.fields.length
              ? 'Each entry fills these in, in this order.'
              : 'No custom fields yet. Add one for each thing every entry states, such as a role or a price.'}
          </p>
          {/* The built-in picture is not among these fields, so where cards get theirs is said here (#4124). */}
          <p className="cs-note" data-card-picture-note="">
            {draft.kind === 'structured'
              ? `A record’s card picture is its Featured image, chosen under Cards and lists in its form, else the first Image field filled in on that record${draft.detail ? ', and its shared links use it unless it has a sharing image of its own' : ''}. One Image field is enough for a record’s photo.`
              : `An article’s card picture is its Featured image, chosen in its details${draft.detail ? ', and its shared links use it unless it has a sharing image of its own' : ''}: it needs no Image field.`}
          </p>
          {draft.fields.length > 0 && (
            // One head over the rows' columns, instead of the same words on every row.
            <div className="cs-fields-head" aria-hidden="true">
              <span />
              <span>Field</span>
              <span>Kind</span>
              <span>Name in layouts</span>
            </div>
          )}
          {draft.fields.length > 0 && (
            <ol className="cs-fields">
              {draft.fields.map((f, i) => {
                const rowKey = keyOf(f);
                const sch = f.schema;
                const name = calledAt(
                  draft.fields.map((x) => x.schema.label || x.name),
                  i,
                  'field'
                );
                const isOpen = open.has(rowKey);
                const bodyId = `${uid}-field-${i}`;
                const summary = fieldSummary(f, collections);
                const preview = previews.get(rowKey);
                const onCards = !!cards?.includes(rowKey);
                // Said apart from the summary, so a long summary never cuts them off, and kept while the row is open.
                const flags = [f.added && 'New', hasCards && onCards && 'On cards'].filter((x): x is string => !!x);
                // After a refused Save, a row says what is wrong with it even folded, beside its kind.
                const problem = !checked
                  ? undefined
                  : !f.schema.label.trim()
                    ? 'Needs a label'
                    : f.schema.type === 'list' && cellProblems(f).size
                      ? 'A field in it needs attention'
                      : undefined;
                const cardsFull = !onCards && !!cards && cards.length >= RECORD_CARD_FACTS;
                return (
                  <li
                    key={rowKey}
                    className="cs-field"
                    data-field={f.name || undefined}
                    data-row={rowKey}
                    data-open={isOpen ? '' : undefined}
                  >
                    <div className="cs-field-head">
                      <button
                        type="button"
                        className="cs-field-toggle"
                        aria-expanded={isOpen}
                        aria-controls={isOpen ? bodyId : undefined}
                        onClick={() => toggle(rowKey)}
                      >
                        <DisclosureMark />
                        <span className="cs-field-title" id={`${bodyId}-title`}>
                          {f.schema.label || 'Untitled field'}
                        </span>
                        <span className="cs-field-kind">
                          <span className="badge">{FIELD_TYPE_LABELS[f.schema.type]}</span>
                          {/* Open, a saved field says beside its kind that the kind stays: its settings say the rest. */}
                          {isOpen && !f.added ? (
                            <span className="cs-field-sum">Kind is fixed</span>
                          ) : (
                            summary && !isOpen && <span className="cs-field-sum">{summary}</span>
                          )}
                          {flags.length > 0 && <Facts className="cs-field-flags">{flags}</Facts>}
                          {problem && !isOpen && <span className="field-error cs-field-problem">{problem}</span>}
                        </span>
                        {f.added ? (
                          // A new field's name, as Save will make it from its label: quieter, as it is not settled yet.
                          <span className="cs-field-key is-new">
                            <span className="sr-only">Name in layouts: </span>
                            {preview ? (
                              <>
                                <code>{preview}</code>
                                <span className="sr-only">, when saved</span>
                              </>
                            ) : (
                              'Named when saved'
                            )}
                          </span>
                        ) : (
                          <span className="cs-field-key">
                            <span className="sr-only">Name in layouts: </span>
                            <code>{f.name}</code>
                          </span>
                        )}
                      </button>
                      <span className="cs-field-tools">
                        <Tooltip label="Move up" state={i === 0 ? 'It is the first field' : undefined}>
                          <button
                            type="button"
                            className="icon-btn sm"
                            aria-label={`Move ${name} up`}
                            disabled={i === 0}
                            data-move={`${rowKey}:up`}
                            onClick={() => move(i, -1)}
                          >
                            <ArrowUp />
                          </button>
                        </Tooltip>
                        <Tooltip label="Move down" state={i === draft.fields.length - 1 ? 'It is the last field' : undefined}>
                          <button
                            type="button"
                            className="icon-btn sm"
                            aria-label={`Move ${name} down`}
                            disabled={i === draft.fields.length - 1}
                            data-move={`${rowKey}:down`}
                            onClick={() => move(i, 1)}
                          >
                            <ArrowDown />
                          </button>
                        </Tooltip>
                      </span>
                      {/* Drawn while an open field's line is held at the top, so its settings go under a straight rule. */}
                      <span className="cs-field-rule" aria-hidden="true" />
                    </div>
                    {isOpen && (
                      <div className="cs-field-body" id={bodyId} role="group" aria-labelledby={`${bodyId}-title`}>
                        <FieldSettings
                          row={f}
                          name={name}
                          keyName={f.added ? preview : f.name}
                          savedCells={f.added ? [] : Object.keys(listFieldsOf(collection.settings.fields?.[f.name]))}
                          labelError={checked && !f.schema.label.trim() ? 'A field needs a label.' : undefined}
                          checked={checked}
                          collectionId={collectionId}
                          collections={collections}
                          onChange={(row) => setField(i, row)}
                        />
                        {/* The field's last yes-or-no settings share the line Remove is on, rather than a line of their own. */}
                        <div className="cs-field-foot">
                          <div className="cs-field-foot-start">
                            {sch.type === 'string' && (
                              <label className="cs-check">
                                <input
                                  type="checkbox"
                                  checked={!!sch.multiline}
                                  onChange={(e) => setField(i, { ...f, schema: { ...sch, multiline: e.target.checked || undefined } })}
                                />
                                <span>Several lines</span>
                              </label>
                            )}
                            {hasCards && cards && isFactField(f.schema) && (
                              <label className="cs-check">
                                <input
                                  type="checkbox"
                                  aria-label={`Show on index cards: ${f.schema.label || 'Untitled field'}`}
                                  aria-describedby={cardsFull ? `${bodyId}-full` : undefined}
                                  checked={onCards}
                                  disabled={cardsFull}
                                  onChange={(e) => set(draftCardChoice(draft, rowKey, e.target.checked))}
                                />
                                <span>
                                  Show on index cards
                                  {cardsFull && (
                                    <>
                                      {' '}
                                      <span className="cs-check-why" id={`${bodyId}-full`}>
                                        (cards show {listed(chosen)} already, {RECORD_CARD_FACTS} at most)
                                      </span>
                                    </>
                                  )}
                                </span>
                              </label>
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost btn-danger cs-remove"
                            aria-label={
                              (f.schema.label || f.name).trim()
                                ? `Remove ${sch.type === 'list' ? 'list' : 'field'} ${name}`
                                : `Remove ${name}`
                            }
                            onClick={() => removeField(i)}
                          >
                            {/* A list's says it is the whole list, not the field of a row above it. */}
                            <Trash2 aria-hidden="true" /> {sch.type === 'list' ? 'Remove list' : 'Remove field'}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          <button
            id={`${uid}-add-field`}
            data-autofocus={at === 'fields' ? '' : undefined}
            className="btn btn-sm cs-add"
            {...addMenu.triggerProps()}
            onClick={(e) =>
              addMenu.openAt(
                e.currentTarget,
                COLLECTION_FIELD_TYPES.map((t) => ({ label: FIELD_TYPE_LABELS[t], onSelect: () => addField(t) })),
                'Add a field'
              )
            }
          >
            <Plus aria-hidden="true" /> Add a field
          </button>
          {addMenu.node}
        </section>
        <section className="cs-part" aria-labelledby={`${uid}-groups`}>
          <h3 id={`${uid}-groups`}>Groupings</h3>
          <p className="cs-note">
            Ways of filing entries, such as categories or departments. Their terms are added in the list of entries.
          </p>
          {draft.taxonomies.length > 0 && (
            // The column's name, which each row's input carries in its own name (“Name of grouping 1”).
            <div className="cs-groups-head" id={`${uid}-group-name`}>
              Name
            </div>
          )}
          {draft.taxonomies.length > 0 && (
            <ul className="cs-groups" aria-label="Groupings">
              {draft.taxonomies.map((t, i) => (
                <li key={t.key ?? t.id} className="cs-group" data-group={t.key ?? t.id}>
                  <input
                    className="input"
                    aria-labelledby={`${uid}-group-name ${uid}-group-${i}-of`}
                    aria-invalid={checked && !t.label.trim() ? true : undefined}
                    aria-describedby={checked && !t.label.trim() ? `${uid}-group-${i}-error` : undefined}
                    maxLength={60}
                    value={t.label}
                    onChange={(e) =>
                      set({
                        taxonomies: draft.taxonomies.map((x, j) => (j === i ? { ...x, label: e.target.value } : x))
                      })
                    }
                  />
                  <Tooltip label="Remove grouping">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove ${t.label || t.id || `grouping ${i + 1}`}`}
                      onClick={() => removeGrouping(i)}
                    >
                      <Trash2 />
                    </button>
                  </Tooltip>
                  <span hidden id={`${uid}-group-${i}-of`}>
                    of grouping {i + 1}
                  </span>
                  {checked && !t.label.trim() && (
                    <p className="field-error cs-group-error" id={`${uid}-group-${i}-error`}>
                      A grouping needs a name.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" id={`${uid}-add-group`} className="btn btn-sm cs-add" onClick={addGrouping}>
            <Plus aria-hidden="true" /> Add a grouping
          </button>
        </section>
        <section className="cs-part" aria-labelledby={`${uid}-pages`}>
          <h3 id={`${uid}-pages`}>Pages</h3>
          {/* Off and on again keeps the listing as it was: Save turns it off with the entries' pages (schemaUpdateOp). */}
          <SwitchRow
            id={`${uid}-detail`}
            checked={draft.detail}
            onChange={(detail) => set({ detail })}
            label="A page for each entry"
            hint={
              draft.detail
                ? 'Each entry has a page at its own address.'
                : `Off, entries have no address of their own: other pages show them.${hasArchivePages(collection.settings) ? ' Saving also removes the page listing them.' : ''}`
            }
          />
          {draft.detail && (
            <>
              {/* The address comes first under the switch it belongs to, at the width of the dialog's other single fields. */}
              <div className="cs-row">
                <Field
                  label="Address"
                  controlId={`${uid}-route`}
                  error={addressRefusal ?? undefined}
                  hint={
                    shownRoute
                      ? `Each entry’s address starts with it, such as ${shownRoute}an-entry/.`
                      : 'Each entry’s address starts with it.'
                  }
                >
                  <input
                    id={`${uid}-route`}
                    className="input"
                    maxLength={200}
                    spellCheck={false}
                    value={draft.route}
                    onChange={(e) => set({ route: e.target.value })}
                  />
                </Field>
              </div>
              <SwitchRow
                checked={draft.archive}
                onChange={(archive) => set({ archive })}
                label="A page listing them all"
                hint={
                  shownRoute
                    ? `At ${shownRoute}, with a page for each term of its groupings.`
                    : 'At the address above, once it is one that can be used, with a page for each term of its groupings.'
                }
              />
              {/* Only some visitors may see it (#5515): its entries, index and archives, with the site's password. */}
              <SwitchRow
                checked={draft.passwordProtected === true}
                onChange={(on) => set({ passwordProtected: on })}
                label="Require a password"
                hint={
                  draft.passwordProtected
                    ? 'Visitors need the site’s password (set under Site visibility) to open its pages. Lists on public pages leave its entries out, and only a site exported as a Node.js server checks the password.'
                    : 'Off, its pages are as public as the rest of the site.'
                }
              />
              {hasCards && (
                <div className="cs-sub">
                  <SwitchRow
                    checked={!!cards}
                    onChange={(on) => set(draftChooseCards(draft, on))}
                    label="Choose the facts on index cards"
                    hint={
                      (cards
                        ? `Up to ${RECORD_CARD_FACTS}, shown in field order. A card leaves out a fact its entry doesn’t have.`
                        : `Off, each card shows the first ${RECORD_CARD_FACTS} facts its record has to show, in field order, so cards can differ.`) +
                      (collection.settings.archiveTemplate
                        ? ' The index has its own design: this applies to the ready-made cards only.'
                        : '')
                    }
                  />
                  {cards && !facts.length && (
                    <p className="cs-fact">
                      None of the fields can be on a card yet. Text (on one line), Number, Choice, Date and Entries of a collection fields
                      can.
                    </p>
                  )}
                  {/* Chosen here or in each field's settings: the same choice, so either place stays true. */}
                  {cards && facts.length > 0 && (
                    <fieldset className="cs-card-facts">
                      <legend>
                        On each card{' '}
                        <span className="cs-card-count">
                          {cards.length} of {RECORD_CARD_FACTS}
                        </span>
                      </legend>
                      <div className="cs-card-choices">
                        {facts.map((f) => {
                          const k = keyOf(f);
                          const on = cards.includes(k);
                          return (
                            <label key={k} className="cs-check">
                              <input
                                type="checkbox"
                                checked={on}
                                disabled={!on && cards.length >= RECORD_CARD_FACTS}
                                onChange={(e) => set(draftCardChoice(draft, k, e.target.checked))}
                              />{' '}
                              {labelOf(f)}
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                  )}
                </div>
              )}
            </>
          )}
          {indexLinks && indexLinks.links.length + indexLinks.archives.length > 0 && (
            <IndexLinks
              id={`${uid}-index-links`}
              state={state}
              name={collection.settings.name}
              review={indexLinks}
              choice={indexChoice?.key === indexLinks.key ? indexChoice : null}
              onChange={(choice) => {
                setIndexChoice(choice);
                if (!stale) setError(null);
              }}
            />
          )}
        </section>
        {draft.detail && <CollectionLanguage collection={collection} draft={draft} set={set} uid={uid} />}
        {draft.detail && (
          <section className="cs-part" aria-labelledby={`${uid}-feed`}>
            <h3 id={`${uid}-feed`}>RSS feed</h3>
            {/* Records such as staff or listings stay out of the blog's feed unless the author puts them in: left to the kind,
                or chosen for this collection either way. */}
            <ChoiceField<'kind' | 'on' | 'off'>
              label="In the feed"
              hint={
                draft.rss === undefined
                  ? `Automatic: ${kindNoun} are ${draftKindFeeds(draft) ? 'listed in' : 'left out of'} the site’s rss.xml.`
                  : draft.rss
                    ? 'Each published entry is listed in the site’s rss.xml, whatever its kind.'
                    : 'Left out of the site’s rss.xml, whatever its kind.'
              }
              value={draft.rss === undefined ? 'kind' : draft.rss ? 'on' : 'off'}
              onChange={(v) => set(v === 'kind' ? { rss: undefined } : draftFeedChoice(v === 'on'))}
              options={[
                { value: 'kind', label: 'Automatic' },
                { value: 'on', label: 'Listed' },
                { value: 'off', label: 'Left out' }
              ]}
            />
            {/* Readers who read posts in their feed reader get the whole article; others a summary that leads to the page. */}
            {draftInFeed(draft) && draft.hasBody && (
              <ChoiceField<RssContent>
                label="Feed items carry"
                hint={
                  draft.rssContent === 'full'
                    ? `Each item holds the whole ${draft.kind === 'structured' ? 'entry' : 'article'}, its links and pictures at their full addresses, so it can be read in a feed reader.`
                    : 'Each item holds the entry’s summary, and readers open its page to read on.'
                }
                value={draft.rssContent}
                onChange={(rssContent) => set({ rssContent })}
                options={[
                  { value: 'summary', label: 'A summary' },
                  { value: 'full', label: draft.kind === 'structured' ? 'The full text' : 'The full article' }
                ]}
              />
            )}
            {/* The feed's file is made only once the site has a full address to give its entries (#3139). */}
            {draftFeedNote(draft, state.site) && (
              <p className="scope-note info cs-feed-note" data-feed-inactive="">
                <Info aria-hidden="true" />
                <span>{draftFeedNote(draft, state.site)}</span>
              </p>
            )}
          </section>
        )}
        {/* Offered with entry pages once SiteOrigin Studio has a provider; comments the draft has are always shown, so a
            problem Save finds in them is in sight. */}
        {((draft.detail && commentAdapters().length > 0) || draft.comments) && (
          <CommentSettings collection={collection} draft={draft} set={set} checked={checked} />
        )}
        {draft.detail && <SearchEngineSettings collection={collection} draft={draft} set={set} />}
      </div>
    </Modal>
  );
}

/**
 * The links in the way of turning the index off (#6929), under the switch that does: each by its words and where it is,
 * with what becomes of it, and the two things the author can choose, both off until they do: point the links at a
 * page, Home to begin with, and take the menu items out of the menus. Links to its terms' and authors' archives, which go
 * with the index, are listed on their own: they are changed where they are.
 */
function IndexLinks({
  id,
  state,
  name,
  review,
  choice,
  onChange
}: {
  id: string;
  state: ProjectState;
  name: string;
  review: IndexLinkReview;
  choice: IndexLinkChoice | null;
  onChange: (choice: IndexLinkChoice) => void;
}) {
  const { links, archives, key } = review;
  const now = choice ?? { key, point: false, remove: false };
  const pageId = chosenIndexPage(state, now);
  const pages = bulkReplacementChoices(state, []);
  const places = linkPlaces(state, [...links.map((l) => l.use), ...archives]);
  const menu = links.filter((l) => l.removable).length;
  const titled = (pid: string) => {
    // Pages that share a title are told apart by their address.
    const { title, route } = state.pages[pid];
    const same = (o: string) => o !== pid && state.pages[o].title.trim().toLowerCase() === title.trim().toLowerCase();
    return pages.some(same) ? `${title} (${route})` : title;
  };
  const count = (n: number) => `${n} link${n === 1 ? '' : 's'}`;
  const becomes = (removable: boolean) =>
    now.remove && removable ? 'Leaves the menu' : pageId ? `Will open ${titled(pageId)}` : 'Needs a page to open';
  const list = (rows: Array<{ where: string; label: string; then?: string }>, labelledBy: string) => (
    <ul className="cs-links" aria-labelledby={labelledBy} tabIndex={rows.length > 6 ? 0 : undefined}>
      {rows.map((r, i) => (
        <li key={i}>
          <span className="cs-links-where">{r.where}</span>
          <span className="cs-links-label">“{r.label}”</span>
          {r.then && <span className="cs-links-then">{r.then}</span>}
        </li>
      ))}
    </ul>
  );
  return (
    <div id={id} className="cs-index-links" data-index-links="" tabIndex={-1}>
      {links.length > 0 && (
        <>
          <div>
            <div className="cs-part-title">Links to the index</div>
            <p className="cs-note" id={`${id}-to`}>
              {count(links.length)} {links.length === 1 ? 'goes' : 'go'} to the {name} index. Choose what happens to{' '}
              {links.length === 1 ? 'it' : 'them'} before turning the index off.
            </p>
          </div>
          {list(
            links.map(({ use, removable }, i) => ({ where: places[i], label: use.label, then: becomes(removable) })),
            `${id}-to`
          )}
          <SwitchRow
            checked={now.point}
            onChange={(point) => onChange({ ...now, point, pageId: now.pageId ?? state.site.homePageId })}
            label="Point the links at another page"
            hint="Saving changes them with the settings. Their words stay as they are."
          />
          {now.point && (
            <div className="cs-row">
              <Field
                label="Page they open"
                controlId={`${id}-page`}
                error={pageId ? undefined : 'The page chosen is no longer published. Choose another.'}
              >
                <select
                  id={`${id}-page`}
                  className="select"
                  value={pageId ?? ''}
                  onChange={(e) => onChange({ ...now, pageId: e.target.value })}
                >
                  {!pageId && (
                    <option value="" disabled>
                      Choose a page…
                    </option>
                  )}
                  {pages.map((p) => (
                    <option key={p} value={p}>
                      {titled(p)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {menu > 0 && (
            <SwitchRow
              checked={now.remove}
              onChange={(remove) => onChange({ ...now, remove })}
              label={menu === 1 ? 'Take the menu item out' : 'Take the menu items out'}
              hint={`${menu === 1 ? 'The header or footer menu loses its item' : `The header and footer menus lose ${menu} items`} for the index instead of pointing ${menu === 1 ? 'it' : 'them'} at a page.`}
            />
          )}
        </>
      )}
      {archives.length > 0 && (
        <>
          <div>
            <div className="cs-part-title">Links to its archives</div>
            <p className="cs-note" id={`${id}-archives`}>
              {count(archives.length)} {archives.length === 1 ? 'goes' : 'go'} to the pages of its terms or authors, which go with the
              index. Change {archives.length === 1 ? 'it where it is' : 'them where they are'} before turning the index off.
            </p>
          </div>
          {list(
            archives.map((use, i) => ({ where: places[links.length + i], label: use.label })),
            `${id}-archives`
          )}
        </>
      )}
    </div>
  );
}

/**
 * Comments under each entry's page (#5768, shared/comments.ts): a provider from those on offer, its settings, whether
 * visitors click to load them, and on or off. Off keeps the provider and its settings for when they are turned on
 * again; Remove takes them away. Comments a hand edit left with a provider SiteOrigin Studio doesn't have say so, with
 * Remove the way on. A setting's problem is said at its control once it has a value, and for every setting once Save
 * was pressed; Save refuses only comments changed here (draftCommentsProblem).
 */
function CommentSettings({
  collection,
  draft,
  set,
  checked
}: {
  collection: Collection;
  draft: SchemaDraft;
  set: (patch: Partial<SchemaDraft>) => void;
  checked: boolean;
}) {
  const uid = useId();
  const c = draft.comments;
  const adapter = c ? commentAdapter(c.provider) : undefined;
  // Comments with no provider on offer are said as the diagnostics say them, from what is saved while the draft has left
  // it as it is; a known provider's settings are checked as the dialog has them, so each problem is said at its control.
  const saved = collection.settings.comments;
  const unchanged = !!c && JSON.stringify(c) === JSON.stringify(schemaDraftOf(collection).comments);
  const check = c ? checkCollectionComments(!adapter && unchanged && saved !== undefined ? saved : c) : null;
  const bad = check && !check.ok ? check : null;
  const changed = !!draftCommentsProblem(collection, draft);
  const fieldError = (key: string) =>
    bad?.field === `settings.${key}` && ((checked && changed) || !!c?.settings[key]?.trim()) ? bad.message : undefined;
  const patch = (p: Partial<CollectionComments>) => c && set({ comments: { ...c, ...p } });
  return (
    <section className="cs-part" aria-labelledby={`${uid}-comments`} data-comments="">
      <h3 id={`${uid}-comments`}>Comments</h3>
      {!c ? (
        <SwitchRow
          checked={false}
          onChange={(on) => on && set({ comments: draftNewComments() })}
          label="Comments under each entry"
          hint="Visitors can comment on each entry’s page, through a comment service you choose."
        />
      ) : (
        <>
          {adapter ? (
            <>
              <SwitchRow
                checked={c.enabled}
                onChange={(enabled) => patch({ enabled })}
                label="Comments under each entry"
                hint={
                  c.enabled
                    ? 'Each entry’s page shows comments.'
                    : 'Turned off. The provider and its settings are kept for when you turn them on again.'
                }
              />
              <Field label="Provider" controlId={`${uid}-provider`}>
                <select
                  id={`${uid}-provider`}
                  className="select cs-half"
                  value={c.provider}
                  onChange={(e) => patch({ provider: e.target.value, settings: {} })}
                >
                  {commentAdapters().map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </Field>
              {adapter.warning && (
                <p className="scope-note" data-comments-warning="">
                  <Info aria-hidden="true" />
                  <span>{adapter.warning}</span>
                </p>
              )}
              {adapter.setup && (
                <div>
                  <button
                    data-external-link
                    type="button"
                    className="link-btn"
                    onClick={() => void api.app.openExternal(adapter.setup!.url)}
                  >
                    {adapter.setup.label} <ExternalLink size={12} aria-hidden />
                  </button>
                </div>
              )}
              {adapter.fields.map((f) => {
                const error = fieldError(f.key);
                const warning = f.options?.find((o) => o.value === c.settings[f.key])?.warning;
                const control = (
                  <Field label={f.label} controlId={`${uid}-${f.key}`} hint={f.hint} error={error}>
                    {f.options ? (
                      <select
                        id={`${uid}-${f.key}`}
                        className="select cs-half"
                        aria-describedby={warning ? `${uid}-${f.key}-warning` : undefined}
                        aria-invalid={error ? true : undefined}
                        value={c.settings[f.key] || f.options[0].value}
                        onChange={(e) => patch({ settings: { ...c.settings, [f.key]: e.target.value } })}
                      >
                        {/* A value a hand edit left that isn't one of them, so the menu shows what is saved. */}
                        {!!c.settings[f.key] && !f.options.some((o) => o.value === c.settings[f.key]) && (
                          <option value={c.settings[f.key]}>{c.settings[f.key]}</option>
                        )}
                        {f.options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={`${uid}-${f.key}`}
                        className="input"
                        spellCheck={false}
                        autoCapitalize="off"
                        placeholder={f.placeholder}
                        maxLength={f.paste || adapter.fill ? COMMENT_PASTE_MAX : (f.max ?? COMMENT_VALUE_MAX)}
                        aria-invalid={error ? true : undefined}
                        value={c.settings[f.key] ?? ''}
                        onChange={(e) =>
                          patch({
                            settings: fillCommentSettings(adapter, {
                              ...c.settings,
                              [f.key]: f.paste?.(e.target.value) ?? e.target.value
                            })
                          })
                        }
                      />
                    )}
                  </Field>
                );
                return (
                  <Fragment key={f.key}>
                    {control}
                    {warning && (
                      <div className="scope-note site" id={`${uid}-${f.key}-warning`} data-comments-warning={f.key}>
                        <TriangleAlert aria-hidden="true" />
                        <span>{warning}</span>
                      </div>
                    )}
                  </Fragment>
                );
              })}
              <SwitchRow
                checked={c.clickToLoad}
                onChange={(clickToLoad) => patch({ clickToLoad })}
                label="Load on a click"
                hint={
                  c.clickToLoad
                    ? 'Nothing of the provider loads until a visitor asks to see the comments.'
                    : 'Comments load with the page for every visitor who opens it.'
                }
              />
            </>
          ) : (
            <p className="scope-note danger" role="alert" data-comments-unusable="">
              <Info aria-hidden="true" />
              <span>{`${bad?.message ?? ''} Entries’ pages show no comments until you remove these.`.trim()}</span>
            </p>
          )}
          <div>
            <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={() => set({ comments: null })}>
              <Trash2 aria-hidden="true" /> Remove comments
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * What each entry's page tells search engines it is about (#1913): a type for every entry, and for that type and each
 * one an entry is set to instead, the field each of its facts is read from. A fact read from no field is left unsaid;
 * a type that needs one (a product's price) is written only once it is there.
 */
function SearchEngineSettings({
  collection,
  draft,
  set
}: {
  collection: Collection;
  draft: SchemaDraft;
  set: (patch: Partial<SchemaDraft>) => void;
}) {
  const uid = useId();
  const kindType = defaultEntryType({ id: collection.settings.id, kind: draft.kind });
  const type = draftEntryType(collection, draft);
  const mapped = draftMappedTypes(collection, draft);
  const priced = mapped.some((t) => PRICED_TYPES.has(t));
  const offered = mapped.some((t) => PUBLISHER_ROLES[t]);
  const pick = (t: (typeof mapped)[number], fact: string, key: string) =>
    set({ factFields: { ...draft.factFields, [t]: { ...draft.factFields[t], [fact]: key || undefined } } });
  // The field a fact is read from, while it is still one that can state it: a field removed or changed since reads as none.
  const readFrom = (t: (typeof mapped)[number], fact: EntryStructuredFact) => {
    const key = draft.factFields[t]?.[fact];
    return key && draftFactFields(draft, fact).some((o) => o.key === key) ? key : '';
  };
  // A product is written only for an entry with a price, in the collection's currency: what is still missing is said.
  const wanting =
    type === 'Product'
      ? [
          !readFrom('Product', 'price') && 'its price is read from a field',
          !/^[a-z]{3}$/i.test(draft.currency.trim()) && 'the currency is set'
        ].filter((w): w is string => !!w)
      : [];
  const productNote = type !== 'Product' ? '' : wanting.length ? `, once ${listed(wanting)} below` : ', for each entry that has a price';
  return (
    <section className="cs-part" aria-labelledby={`${uid}-seo`}>
      <h3 id={`${uid}-seo`}>Search engines</h3>
      <Field
        label="Each entry’s page is about"
        controlId={`${uid}-type`}
        hint={
          type === 'WebPage'
            ? 'Search engines are told only that it is a web page.'
            : `Search engines are told it is ${typePhrase(type)}, named by its title${productNote}. An entry can be set to another type in its search settings.`
        }
      >
        <select
          id={`${uid}-type`}
          className="select cs-half"
          value={draft.entryType}
          onChange={(e) => set({ entryType: e.target.value as EntryStructuredType | '' })}
        >
          <option value="">{`As its kind says (${ENTRY_STRUCTURED_TYPE_LABELS[kindType]})`}</option>
          {ENTRY_STRUCTURED_TYPES.map((t) => (
            <option key={t} value={t}>
              {ENTRY_STRUCTURED_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>
      {mapped.map((t) => (
        <fieldset key={t} className="cs-facts" data-facts={t}>
          <legend>
            {mapped.length > 1 || t !== type ? `${ENTRY_STRUCTURED_TYPE_LABELS[t]} facts, read from fields` : 'Facts read from fields'}
          </legend>
          <div className="cs-row">
            {ENTRY_TYPE_FACTS[t].map((fact) => {
              const options = draftFactFields(draft, fact);
              const id = `${uid}-${t}-${fact}`;
              return (
                <Field key={fact} label={ENTRY_FACT_LABELS[fact]} controlId={id}>
                  <select
                    id={id}
                    className="select"
                    value={readFrom(t, fact)}
                    onChange={(e) => pick(t, fact, e.target.value)}
                    disabled={!options.length}
                  >
                    <option value="">{options.length ? 'Not stated' : 'No field can state it'}</option>
                    {options.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
              );
            })}
          </div>
        </fieldset>
      ))}
      {(priced || offered) && (
        // What the entries offer, for the whole collection: a part of its own under the facts read from fields.
        <div className="cs-offers" role="group" aria-labelledby={`${uid}-offers`}>
          <div className="cs-part-title" id={`${uid}-offers`}>
            {priced && offered ? 'Prices and who offers them' : priced ? 'Prices' : 'Who offers them'}
          </div>
          {priced && (
            <Field label="Prices are in" controlId={`${uid}-currency`} hint="A three-letter currency code, such as USD, EUR or ZAR.">
              <input
                id={`${uid}-currency`}
                className="input cs-currency"
                maxLength={3}
                spellCheck={false}
                autoCapitalize="characters"
                value={draft.currency}
                onChange={(e) => set({ currency: e.target.value })}
              />
            </Field>
          )}
          {offered && (
            <SwitchRow
              checked={draft.byPublisher}
              onChange={(byPublisher) => set({ byPublisher })}
              label="The entries are the site publisher’s own"
              hint="When on, search engines are told the publisher sells the products, provides the services and courses, and organizes the events. Leave it off when they are other people’s."
            />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * What a closed field row says after its kind, leading with what an entry gets from it: what the kind is set to (a
 * range, the option chosen by default, the collection it names, the field titling a list's rows) and then how many.
 * Whether it is new or on the index cards is said apart, as flags. Nothing when there is nothing to add.
 */
function fieldSummary(row: FieldRow, collections: Array<{ id: string; name: string }>): string {
  const s = row.schema;
  const parts: string[] = [];
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (s.type === 'string' && s.multiline) parts.push('Several lines');
  if (s.type === 'date' && s.time) parts.push('With a time of day');
  if (s.type === 'number' && (s.min !== undefined || s.max !== undefined))
    parts.push(
      s.min !== undefined && s.max !== undefined ? `${s.min} to ${s.max}` : s.min !== undefined ? `From ${s.min}` : `Up to ${s.max}`
    );
  if (s.type === 'enum') {
    const chosen = s.options.find((o) => o.value === s.default)?.label.trim();
    parts.push(chosen ? `${chosen} by default, of ${s.options.length}` : count(s.options.length, 'option'));
  }
  if (s.type === 'reference') {
    const name = collections.find((c) => c.id === s.collection)?.name;
    if (name) parts.push(s.multiple ? `Several of ${name}` : name);
  }
  if (s.type === 'list') {
    const titled = rowCells(row)
      .find((c) => (c.key ?? c.name) === rowTitleKey(row))
      ?.schema.label.trim();
    parts.push(count(rowCells(row).length, 'field') + (titled ? `, titled by ${titled}` : ''));
  }
  return parts.join(', ');
}

/** One field's settings: its label (its name follows it until saved), kind, and what that kind takes, each labelled. */
/**
 * What one of a run of things (a collection's fields, a row's fields, a choice's options) is called to assistive
 * technology: its words, or its place when it has none or shares them with another, so two such controls are still told
 * apart while a draft is being put right ("Room (field 3)").
 */
function calledAt(labels: string[], i: number, noun: string): string {
  const words = labels[i]?.trim() ?? '';
  if (!words) return `${noun} ${i + 1}`;
  const shared = labels.filter((l) => l.trim().toLowerCase() === words.toLowerCase()).length > 1;
  return shared ? `${words} (${noun} ${i + 1})` : words;
}

function FieldSettings({
  row,
  name,
  keyName,
  savedCells,
  checked,
  collectionId,
  collections,
  onChange,
  labelError
}: {
  row: FieldRow;
  /** What the field is called to assistive technology, told apart from another of the same label. */
  name: string;
  /** The name layouts read the field by: its own once saved, or the one Save will make from its label. */
  keyName?: string;
  /** A saved list field's own fields, as saved: a new one is never named as one of them. */
  savedCells: string[];
  /** Whether Save has been pressed: a list's own fields are marked from then on, not while they are typed. */
  checked: boolean;
  collectionId: string;
  collections: Array<{ id: string; name: string }>;
  onChange: (row: FieldRow) => void;
  /** Why a refused Save was refused, when it is this field's label. */
  labelError?: string;
}) {
  const uid = useId();
  const s = row.schema;
  const put = (schema: CollectionFieldSchema) => onChange({ ...row, schema });
  // Label and hint always share the first row; what the kind takes (its kind while new, a range, the collection it
  // names) has a row of its own under them, so every field reads the same way down the list.
  const kindSettings = row.added || s.type === 'number' || s.type === 'reference' || s.type === 'date';
  return (
    <div className="cs-field-settings">
      <div className="cs-field-grid">
        {/* Where a label is changed, what layouts read it by is said: the label is not its name in layouts. */}
        <Field
          label="Label"
          controlId={`${uid}-label`}
          error={labelError}
          hint={
            row.added ? (
              keyName ? (
                <>
                  Layouts will read it as <code>{keyName}</code> once saved.
                </>
              ) : (
                'Layouts will read it by a name made from the label when saved.'
              )
            ) : (
              keyName && (
                <>
                  Layouts read it as <code>{keyName}</code>, whatever the label says.
                </>
              )
            )
          }
        >
          <input
            id={`${uid}-label`}
            className="input"
            maxLength={80}
            value={s.label}
            onChange={(e) =>
              onChange({
                ...row,
                schema: { ...s, label: e.target.value } as CollectionFieldSchema
              })
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeComposing(e)) e.preventDefault();
            }}
          />
        </Field>
        <Field label="Hint (optional)" controlId={`${uid}-hint`}>
          <input
            id={`${uid}-hint`}
            className="input"
            maxLength={300}
            placeholder="Shown under the field"
            value={s.description ?? ''}
            onChange={(e) =>
              put({
                ...s,
                description: e.target.value || undefined
              } as CollectionFieldSchema)
            }
          />
        </Field>
      </div>
      {kindSettings && (
        <div className="cs-field-grid">
          {row.added && (
            <div className="cs-wide">
              <Field label="Kind" controlId={`${uid}-kind`} hint="It can change until the field is saved.">
                <select
                  id={`${uid}-kind`}
                  className="select"
                  value={s.type}
                  onChange={(e) => onChange(retypeRow(row, e.target.value as CollectionFieldType, collectionId))}
                >
                  {COLLECTION_FIELD_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {FIELD_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {s.type === 'number' &&
            (['min', 'max'] as const).map((k) => (
              <Field key={k} label={k === 'min' ? 'Smallest' : 'Largest'} controlId={`${uid}-${k}`}>
                <input
                  id={`${uid}-${k}`}
                  className="input"
                  type="number"
                  placeholder="Any"
                  value={s[k] ?? ''}
                  onChange={(e) => {
                    const v = e.target.value === '' ? undefined : Number(e.target.value);
                    put({ ...s, [k]: Number.isFinite(v) ? v : undefined });
                  }}
                />
              </Field>
            ))}
          {s.type === 'date' && (
            <div className="cs-wide">
              {/* A time can be added to a saved field at any time: each entry's day stays, its time to be filled in. */}
              <label className="cs-check">
                <input
                  type="checkbox"
                  checked={!!s.time}
                  onChange={(e) => {
                    const { time: _time, ...rest } = s;
                    void _time;
                    // Off, a default with a time keeps its day once saved (settleSchema), and on again its time.
                    put(e.target.checked ? { ...rest, time: true } : rest);
                  }}
                />
                <span>
                  Include a time <span className="cs-check-why">(such as when an event starts; entries sort by it to the minute)</span>
                </span>
              </label>
            </div>
          )}
          {s.type === 'reference' && (
            <div className="cs-wide">
              {/* A saved reference keeps whether it names one entry or several: said under the collection it names; while
                  it is new, the choice is made there, with when it stops being one. */}
              <Field
                label="Links to entries of"
                controlId={`${uid}-ref`}
                hint={row.added ? undefined : `${s.multiple ? 'Several entries' : 'One entry'} at a time, as set when the field was added.`}
              >
                <select
                  id={`${uid}-ref`}
                  className="select"
                  value={s.collection}
                  onChange={(e) => put({ ...s, collection: e.target.value })}
                >
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              {row.added && (
                <label className="cs-check cs-ref-several">
                  <input
                    type="checkbox"
                    checked={!!s.multiple}
                    onChange={(e) =>
                      put({
                        ...s,
                        multiple: e.target.checked || undefined,
                        default: e.target.checked ? [] : ''
                      })
                    }
                  />
                  <span>
                    Can name several entries <span className="cs-check-why">(it stays as chosen once the field is saved)</span>
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
      )}
      {s.type === 'enum' && <EnumOptions schema={s} onChange={put} owner={name} />}
      {s.type === 'list' && <ListCells row={row} listName={name} savedCells={savedCells} checked={checked} onChange={onChange} />}
    </div>
  );
}

/**
 * A choice's options: one row each, the option, whether it is the default, and its remove button (a cross, as the
 * property editor's options have, so it is never taken for a field's bin).
 */
function EnumOptions({
  schema: s,
  onChange: put,
  owner,
  caption = 'Options'
}: {
  schema: EnumProp;
  onChange: (schema: EnumProp) => void;
  /** Which field the options are of, said to assistive technology when several fields have them. */ owner?: string;
  /** What the column of options is headed, and the group named: its field's name where several fields have options. */
  caption?: string;
}) {
  const uid = useId();
  const optionInput = (value: string) => document.querySelector<HTMLInputElement>(`[data-option="${CSS.escape(`${uid}:${value}`)}"] input`);
  const called = (i: number) =>
    calledAt(
      s.options.map((o) => o.label),
      i,
      'option'
    );
  return (
    <div className="cs-options" role="group" aria-labelledby={`${uid}-opts`}>
      <div className="cs-option cs-option-cols">
        <span id={`${uid}-opts`}>{caption}</span>
        <span id={`${uid}-default`}>Default</span>
        <span />
      </div>
      {s.options.map((o, i) => (
        <div key={o.value} className="cs-option" data-option={`${uid}:${o.value}`}>
          <input
            className="input"
            aria-label={`Option ${i + 1}${owner ? ` of ${owner}` : ''}`}
            maxLength={80}
            value={o.label}
            onChange={(e) =>
              put({
                ...s,
                options: s.options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x))
              })
            }
          />
          {/* The whole cell under Default chooses it, not only the radio's own circle. */}
          <label className="cs-option-default">
            <input
              type="radio"
              name={`${uid}-default`}
              aria-label={`Default${owner ? ` of ${owner}` : ''}: ${called(i)}`}
              checked={s.default === o.value}
              onChange={() => put({ ...s, default: o.value })}
            />
          </label>
          <Tooltip label="Remove option" state={s.options.length <= 1 ? 'Keep at least one option' : undefined}>
            <button
              className="icon-btn sm"
              aria-label={`Remove ${o.label.trim() ? `option ${called(i)}` : called(i)}${owner ? ` from ${owner}` : ''}`}
              disabled={s.options.length <= 1}
              onClick={() => {
                const options = s.options.filter((_, j) => j !== i);
                // Focus goes to its neighbour's option, so the keyboard keeps its place in the list.
                const near = options[i] ?? options[i - 1];
                requestAnimationFrame(() => optionInput(near.value)?.focus());
                put({
                  ...s,
                  options,
                  default: s.default === o.value ? options[0].value : s.default
                });
              }}
            >
              <X />
            </button>
          </Tooltip>
        </div>
      ))}
      {s.options.length <= 1 && <p className="cs-fact">A choice needs at least one option.</p>}
      <button
        className="btn btn-sm btn-ghost cs-add-inline"
        aria-label={owner ? `Add an option to ${owner}` : undefined}
        onClick={() => {
          // A value of its own for now, which no saved option has: the one it is saved under is made from its label.
          const taken = new Set(s.options.map((o) => o.value));
          let n = s.options.length + 1;
          while (taken.has(`~${n}`)) n++;
          // The new option's words take focus, so the next keystrokes name it.
          requestAnimationFrame(() => optionInput(`~${n}`)?.select());
          put({
            ...s,
            options: [...s.options, { value: `~${n}`, label: `Option ${n}` }]
          });
        }}
      >
        <Plus aria-hidden="true" /> Add an option
      </button>
    </div>
  );
}

/**
 * A list field's rows (#2939): what one row is called, which of its fields titles it, and the fields each row fills in.
 * A saved field keeps its kind and its name, as a collection's own fields do; a new one is named after its label when
 * saved, and its kind can change until then. Removing a saved one is said before the settings are saved, if entries hold it.
 * Everything about one row sits in one region, drawn as the writer's open row is (#6843), so the list's own settings and
 * its Remove are outside it; a field's own settings (a choice's options, Several lines) hang under it on a guide.
 */
function ListCells({
  row,
  listName,
  savedCells,
  checked,
  onChange
}: {
  row: FieldRow;
  /** What the list field is called to assistive technology, as its own Move and Remove say it. */
  listName: string;
  savedCells: string[];
  checked: boolean;
  onChange: (row: FieldRow) => void;
}) {
  const uid = useId();
  const s = row.schema as ListFieldSchema;
  const cells = rowCells(row);
  // The name each new field of a row will be saved under, made from its label as Save makes it.
  const previews = new Map<string, string>();
  const taken = new Set([...cells.filter((c) => !c.added).map((c) => c.name), ...savedCells]);
  for (const c of cells) {
    if (!c.added || !c.schema.label.trim()) continue;
    const name = fieldNameFor(c.schema.label.trim(), taken);
    taken.add(name);
    previews.set(c.key ?? c.name, name);
  }
  // Said once Save has been pressed, as a field's own label is: not while a label is being typed over.
  const problems = checked ? cellProblems(row) : new Map<string, string>();
  // What one row is called, as the writer's Add button says it ("Add workshop"), for the words about each row.
  const rowNoun = (s.itemLabel.trim() || 'Item').toLowerCase();
  const title = rowTitleKey(row);
  const keyOf = (c: CellRow) => c.key ?? c.name;
  const setCell = (i: number, next: CellRow) =>
    onChange(
      rowWithCells(
        row,
        cells.map((c, j) => (j === i ? next : c))
      )
    );
  const move = (i: number, step: -1 | 1) => {
    const j = i + step;
    if (j < 0 || j >= cells.length) return;
    const next = [...cells];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(rowWithCells(row, next));
    const key = keyOf(next[j]);
    // At the end it moved to, its button there is disabled: the other one takes focus.
    const dir =
      (j === 0 && step === -1) || (j === next.length - 1 && step === 1) ? (step === -1 ? 'down' : 'up') : step === -1 ? 'up' : 'down';
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cell-move="${CSS.escape(`${uid}:${key}:${dir}`)}"]`)?.focus());
  };
  /** Remove cell `i`; focus goes to its neighbour's label, so the keyboard keeps its place in the list. */
  const remove = (i: number) => {
    const rest = cells.filter((_, j) => j !== i);
    const near = rest[i] ?? rest[i - 1];
    if (near)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(`${uid}:${keyOf(near)}`)}"] input`)?.focus()
      );
    onChange(rowWithCells(row, rest));
  };
  const add = () => {
    const next = addCell(row);
    const key = keyOf(rowCells(next).at(-1)!);
    // The new field's label takes focus, so the next keystrokes name it.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-cell="${CSS.escape(`${uid}:${key}`)}"] input`)?.select());
    onChange(next);
  };
  return (
    <div className="cs-list" role="group" aria-label={`Each ${rowNoun} of ${listName}`}>
      <div className="cs-field-grid cs-row-settings">
        <Field label="One row is called" controlId={`${uid}-item`} hint={`Shown as “Add ${rowNoun}”.`}>
          <input
            id={`${uid}-item`}
            className="input"
            maxLength={40}
            placeholder="Item"
            value={s.itemLabel}
            onChange={(e) => onChange({ ...row, schema: { ...s, itemLabel: e.target.value } })}
          />
        </Field>
        <Field label="A row’s title is" controlId={`${uid}-title`}>
          <select
            id={`${uid}-title`}
            className="select"
            value={title}
            onChange={(e) => {
              // Changed in place, so choosing the title it had again leaves the field as it was.
              const next = { ...s };
              if (e.target.value) next.titleField = e.target.value;
              else delete next.titleField;
              onChange({ ...row, schema: next });
            }}
          >
            <option value="">Its position (“{s.itemLabel.trim() || 'Item'} 1”)</option>
            {titleChoices(row).map((c, _, choices) => {
              // Two fields of the same label, or two with none, are told apart by their place among the row's fields.
              const at = cells.findIndex((x) => keyOf(x) === keyOf(c));
              const untitled = choices.filter((x) => !x.schema.label.trim()).length;
              return (
                <option key={keyOf(c)} value={keyOf(c)}>
                  {c.schema.label.trim()
                    ? calledAt(
                        cells.map((x) => x.schema.label),
                        at,
                        'field'
                      )
                    : untitled > 1
                      ? `Untitled (field ${at + 1})`
                      : 'Untitled field'}
                </option>
              );
            })}
          </select>
        </Field>
      </div>
      {/* What the rows hold, then one head over its columns, as a choice's options have, instead of a label on every row. */}
      <div className="cs-cells-title" id={`${uid}-cells`}>
        Fields in each {rowNoun}
      </div>
      <div className="cs-cell-head cs-cells-head" aria-hidden="true">
        <span>Label</span>
        <span>Kind</span>
        <span>Name in layouts</span>
      </div>
      {problems.get('') && (
        <p className="field-error" role="alert">
          {problems.get('')}
        </p>
      )}
      <ol className="cs-cells" aria-labelledby={`${uid}-cells`}>
        {cells.map((c, i) => {
          const key = keyOf(c);
          const cell = c.schema;
          // Named by its position while it has no label or shares one, so two such fields and their buttons are told apart.
          const name = calledAt(
            cells.map((x) => x.schema.label),
            i,
            'field'
          );
          const put = (schema: ListFieldCellSchema) => setCell(i, { ...c, schema });
          const id = `${uid}-${key}`;
          return (
            <li key={key} className="cs-cell" data-cell={`${uid}:${key}`}>
              <div className="cs-cell-group" role="group" aria-label={cell.label.trim() ? name : `Field ${i + 1}`}>
                <div className="cs-cell-head">
                  <Field controlId={`${id}-label`} error={problems.get(key)}>
                    <input
                      id={`${id}-label`}
                      className="input"
                      aria-label={`Label of field ${i + 1} in ${listName}`}
                      maxLength={80}
                      value={cell.label}
                      onChange={(e) => put({ ...cell, label: e.target.value } as ListFieldCellSchema)}
                      onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && e.preventDefault()}
                    />
                  </Field>
                  {c.added ? (
                    <Field controlId={`${id}-kind`}>
                      <select
                        id={`${id}-kind`}
                        className="select"
                        aria-label={`Kind of ${name}`}
                        value={cell.type}
                        onChange={(e) => put(retypeCell(cell, e.target.value as ListCellType))}
                      >
                        {ADDABLE_CELL_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {FIELD_TYPE_LABELS[t]}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : (
                    <span className="cs-cell-kind">
                      <span className="badge">{FIELD_TYPE_LABELS[cell.type]}</span>
                    </span>
                  )}
                  <span className={`cs-cell-kind cs-field-key${c.added ? ' is-new' : ''}`}>
                    {c.added ? (
                      <>
                        <span className="sr-only">Name in layouts: </span>
                        {previews.get(key) ? (
                          <>
                            <code>{previews.get(key)}</code>
                            <span className="sr-only">, when saved</span>
                          </>
                        ) : (
                          'Named when saved'
                        )}
                      </>
                    ) : (
                      <>
                        <span className="sr-only">Name in layouts: </span>
                        <code>{c.name}</code>
                      </>
                    )}
                  </span>
                  <span className="cs-cell-tools">
                    <Tooltip label="Move up" state={i === 0 ? 'It is the first field' : undefined}>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Move ${name} up in ${listName}`}
                        disabled={i === 0}
                        data-cell-move={`${uid}:${key}:up`}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </button>
                    </Tooltip>
                    <Tooltip label="Move down" state={i === cells.length - 1 ? 'It is the last field' : undefined}>
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Move ${name} down in ${listName}`}
                        disabled={i === cells.length - 1}
                        data-cell-move={`${uid}:${key}:down`}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </button>
                    </Tooltip>
                    <Tooltip label={`Remove field from each ${rowNoun}`} state={cells.length <= 1 ? 'Keep at least one field' : undefined}>
                      <button
                        type="button"
                        className="icon-btn sm cs-cell-remove"
                        aria-label={`Remove ${name} from ${listName}`}
                        disabled={cells.length <= 1}
                        onClick={() => remove(i)}
                      >
                        <Trash2 />
                      </button>
                    </Tooltip>
                  </span>
                </div>
                {/* What this field of the row takes hangs under it on a guide, so it never reads as another field of the row. */}
                {cell.type === 'string' && (
                  <div className="cs-cell-own">
                    <label className="cs-check">
                      <input
                        type="checkbox"
                        aria-label={`Several lines: ${name}`}
                        checked={!!cell.multiline}
                        onChange={(e) => put({ ...cell, multiline: e.target.checked || undefined })}
                      />{' '}
                      Several lines
                    </label>
                  </div>
                )}
                {cell.type === 'enum' && (
                  <div className="cs-cell-own">
                    <EnumOptions schema={cell} onChange={put} owner={`${name} in ${listName}`} caption={`Options for ${name}`} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {/* Under the last field, where the new one appears: it is added to every row. */}
      {cells.length < MAX_LIST_FIELD_CELLS && (
        <button
          type="button"
          className="btn btn-sm btn-ghost cs-add-inline"
          aria-label={`Add a field to each ${rowNoun} of ${listName}`}
          onClick={add}
        >
          <Plus aria-hidden="true" /> Add a field to each {rowNoun}
        </button>
      )}
      {/* Said once under the rows, as a saved field of the collection says it beside its kind. */}
      {cells.some((c) => !c.added) && <p className="cs-fact">A saved field keeps its kind and its name in layouts.</p>}
      {cells.length <= 1 && <p className="cs-fact">A list needs at least one field.</p>}
    </div>
  );
}

/**
 * The language a collection's pages are in, and its versions in other languages (#2126), in a card of their own: its own
 * language, or the one its address gives it, as a short code with the language it names beside it (as Site settings has
 * the site's); then the collections it is linked with as translations, or one to link it with.
 */
function CollectionLanguage({
  collection,
  draft,
  set,
  uid
}: {
  collection: Collection;
  draft: SchemaDraft;
  set: (patch: Partial<SchemaDraft>) => void;
  uid: string;
}) {
  const state = useStore((s) => s.snapshot?.state);
  if (!state) return null;
  const own = collection.settings;
  const group = translationGroup(own);
  const peers = group ? collectionTranslationMembers(state, group).filter((c) => c.settings.id !== own.id) : [];
  // What it is in while it names no language: the translated Home's its address (as typed) is under, else the site's.
  const inherited = inheritedCollectionLanguage(state, { route: normalizePrefix(draft.route) });
  const typed = draft.language.trim();
  const where = sameLanguage(inherited, siteLanguage(state.site)) ? 'the site’s language' : 'the language of the Home its address is under';
  const named = (c: Collection) => `${c.settings.name} (${languageName(collectionLanguage(state, c.settings))})`;
  const candidates = Object.values(state.collections)
    .filter((c) => c.settings.id !== own.id && (hasDetailPages(c.settings) || hasArchivePages(c.settings)))
    .sort((a, b) => a.settings.name.localeCompare(b.settings.name));
  // The link is made between the collections' indexes: until each has a page listing them, it waits.
  const target = candidates.find((c) => c.settings.id === draft.linkTo);
  const othersListed = peers.length ? peers.every((c) => hasArchivePages(c.settings)) : !target || hasArchivePages(target.settings);
  const linkSays =
    draft.archive && othersListed
      ? 'each index names the others for search engines, and the site’s language switcher, where it shows one, leads between them.'
      : 'once each has a page listing them, each index names the others for search engines and the site’s language switcher, where it shows one, leads between them.';
  return (
    <section className="cs-part" aria-labelledby={`${uid}-lang`}>
      <h3 id={`${uid}-lang`}>Language and translation</h3>
      <Field
        label="Language"
        controlId={`${uid}-language`}
        hint={typed ? languageName(typed) : `${languageName(inherited)}, ${where}`}
        info={`A code such as “ar” or “en-AU” gives its pages a language of their own. Left empty, they are in ${languageName(inherited)}, ${where}.`}
      >
        <input
          id={`${uid}-language`}
          className="input cs-lang"
          maxLength={20}
          spellCheck={false}
          placeholder={inherited}
          value={draft.language}
          onChange={(e) => set({ language: e.target.value })}
        />
      </Field>
      {peers.length ? (
        <SwitchRow
          checked={!draft.unlink}
          onChange={(on) => set({ unlink: !on })}
          label={`Linked with ${peers.map(named).join(', ')}`}
          hint={draft.unlink ? 'Saving unlinks it from them.' : `${linkSays[0].toUpperCase()}${linkSays.slice(1)}`}
        />
      ) : (
        <Field label="Translation of" controlId={`${uid}-translation`} hint={`The same collection in another language: ${linkSays}`}>
          <select
            id={`${uid}-translation`}
            className="select cs-half"
            value={draft.linkTo}
            onChange={(e) => set({ linkTo: e.target.value })}
          >
            <option value="">None</option>
            {candidates.map((c) => (
              <option key={c.settings.id} value={c.settings.id}>
                {named(c)}
              </option>
            ))}
          </select>
        </Field>
      )}
    </section>
  );
}
