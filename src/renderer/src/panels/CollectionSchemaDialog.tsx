/**
 * A collection's settings (#675): what it is called and holds, the custom fields and groupings its entries fill in,
 * then the pages the website has for it and what search engines are told. Everything changed is saved together, as one
 * step to undo, when the dialog's Save is pressed; the engine's refusal (an address taken, a field a layout shows) is
 * said inside the dialog, which stays open with what was typed.
 *
 * The fields are a list of rows that open (a fold each, as the component property editor's are): closed, a row says
 * the field's label, kind and the name layouts read it by; open, it holds the field's settings, every control with a
 * visible label, and its Remove. Fields move up and down with buttons on the row (their order is the order an entry's
 * form shows them in). A field just added opens, and so does one a refusal is about; a refusal stays said in the
 * footer until the settings are reloaded.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Info, Plus, Trash2 } from 'lucide-react';
import {
  COLLECTION_FIELD_TYPES,
  MAX_LIST_FIELD_CELLS,
  type Collection,
  type CollectionFieldSchema,
  type CollectionKind,
  type EntryStructuredType,
  type EnumProp,
  type ListFieldCellSchema,
  type ListFieldSchema,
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
import { claimRefusals, commitOps, confirmDialog, getState, useStore } from '../store';
import { ChoiceField, Field, Modal, SwitchRow, useMenu } from '../components/ui';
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
  draftEntryType,
  draftFactFields,
  draftFeedChoice,
  draftFeedNote,
  draftFieldEdit,
  draftInFeed,
  draftKindFeeds,
  draftMappedTypes,
  entryNoun,
  entryNounLower,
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
import { hasArchivePages, hasDetailPages } from '@shared/collections';
import { languageName } from './VisitorText';
import './CollectionSchemaDialog.css';

const KIND_HINTS: Record<CollectionKind, string> = {
  editorial: 'Dated pieces written in a distraction-free editor, such as blog posts.',
  structured: 'Entries made of fields, such as team members or projects.'
};

export function CollectionSchemaDialog({
  collectionId,
  onClose,
  at
}: {
  collectionId: string;
  onClose: () => void;
  /** Where to open: at its Fields, scrolled to and with Add a field ready. */
  at?: 'fields';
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
  /** The field rows open for editing, by key: closed, a row is its label, kind and name. */
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  /** A Save was refused for something in the draft: what it is about is marked where it is, until it is put right. */
  const [checked, setChecked] = useState(false);
  /** How many rows were added, for each one's key while its name is not settled. */
  const added = useRef(0);
  const uid = useId();
  const addMenu = useMenu();
  const ready = !!(snap && collection && draft && base);
  useEffect(() => {
    if (at !== 'fields' || !ready) return;
    const raf = requestAnimationFrame(() => {
      const add = document.getElementById(`${uid}-add-field`);
      add?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(raf);
  }, [at, ready, uid]);
  if (!snap || !collection || !draft || !base || snap.workspaceKey !== opening) return null;
  const state = snap.state;
  // Only records with an index have cards of facts; a choice already made is kept while the index is off.
  const hasCards = draft.kind === 'structured' && draft.detail && draft.archive;
  const cards = draftCardFields(draft);
  // A refusal stays said while it still holds: one made stale by a change elsewhere goes only when the settings reload.
  const set = (patch: Partial<SchemaDraft>) => (setDraft({ ...draft, ...patch }), !stale && setError(null));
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
    const settled = draft.name.trim() ? settleDraft(c, draft) : 'The collection needs a name.';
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
        el?.closest('.cs-field, .cs-group')?.scrollIntoView({ block: 'nearest' });
        el?.focus({ preventScroll: true });
        // A card taller than the body (a list field's sub-field) can leave the control out of sight: it comes first.
        const body = el?.closest('.modal-body')?.getBoundingClientRect();
        const at = el?.getBoundingClientRect();
        if (body && at && (at.top < body.top || at.bottom > body.bottom)) el?.scrollIntoView({ block: 'nearest' });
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
    setBusy(true);
    let refused: string | null = null;
    // Only at the revision the draft was checked against: a change made meanwhile is never written over.
    const r = await claimRefusals(
      (e) => ((refused = e.message), true),
      () => commitOps([op], `Change ${c.settings.name} settings`, undefined, at.revision)
    );
    setBusy(false);
    if (r?.ok) return onClose();
    if (refused) setError(refused);
    else if (getState().snapshot?.revision !== at.revision && !sameSettings(getState().snapshot?.state.collections[collectionId]))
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

  return (
    <Modal
      title={`${collection.settings.name} settings`}
      onClose={onClose}
      busy={busy}
      wide
      // A draft can hold many fields' edits: only Cancel, Close and Escape end it.
      dismissOnBackdrop={false}
      footer={
        <>
          {error && (
            <p className="field-error cs-error" role="alert">
              {error}
            </p>
          )}
          {stale && (
            <button id={`${uid}-reload`} className="btn" onClick={reload} disabled={busy}>
              Reload settings
            </button>
          )}
          <span className="grow" />
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={busy || stale} data-testid="schema-save">
            Save
          </button>
        </>
      }
    >
      <div className="cs">
        <section className="cs-part" aria-labelledby={`${uid}-what`}>
          <h3 id={`${uid}-what`}>What it holds</h3>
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
              hint={`Shown as “New ${entryNounLower({ settings: { ...collection.settings, singularName: draft.singularName } })}”.`}
            >
              <input
                id={`${uid}-singular`}
                className="input"
                maxLength={80}
                placeholder={entryNoun({ settings: { ...collection.settings, singularName: '' } })}
                value={draft.singularName}
                onChange={(e) => set({ singularName: e.target.value })}
              />
            </Field>
          </div>
          <ChoiceField<CollectionKind>
            label="Kind"
            hint={KIND_HINTS[draft.kind]}
            value={draft.kind}
            onChange={(kind) => set({ kind })}
            options={[
              { value: 'editorial', label: 'Articles' },
              { value: 'structured', label: 'Records' }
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
              ? 'Each entry fills these in, in this order. A saved field keeps its kind: to change it, remove the field and add another.'
              : 'No custom fields yet. Add one for each thing every entry states, such as a role or a price.'}
          </p>
          {/* The built-in picture is not among these fields, so where cards get theirs is said here (#4124). */}
          <p className="cs-note" data-card-picture-note="">
            {draft.kind === 'structured'
              ? `A record’s card picture is its Featured image, chosen under Cards and lists in its form, else the first Image field filled in on that record${draft.detail ? ', and its shared links use it unless it has a sharing image of its own' : ''}. One Image field is enough for a record’s photo.`
              : `An article’s card picture is its Featured image, chosen in its details${draft.detail ? ', and its shared links use it unless it has a sharing image of its own' : ''}: it needs no Image field.`}
          </p>
          {draft.fields.length > 0 && (
            // One head over the rows' columns, as a choice's options have, instead of the same words on every row.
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
                const name = f.schema.label || f.name || 'this field';
                const isOpen = open.has(rowKey);
                const bodyId = `${uid}-field-${i}`;
                const summary = fieldSummary(f, collections, hasCards && !!cards?.includes(rowKey));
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
                        <span className="cs-field-title">{f.schema.label || 'Untitled field'}</span>
                        <span className="cs-field-kind">
                          <span className="badge">{FIELD_TYPE_LABELS[f.schema.type]}</span>
                          {summary && <span className="cs-field-sum">{summary}</span>}
                        </span>
                        {f.added ? (
                          <span className="cs-field-key">Named when saved</span>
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
                    </div>
                    {isOpen && (
                      <div className="cs-field-body" id={bodyId}>
                        <FieldSettings
                          row={f}
                          labelError={checked && !f.schema.label.trim() ? 'A field needs a label.' : undefined}
                          collectionId={collectionId}
                          collections={collections}
                          onChange={(row) => setField(i, row)}
                        />
                        <div className="cs-field-foot">
                          {hasCards && cards && isFactField(f.schema) && (
                            <label className="cs-check">
                              <input
                                type="checkbox"
                                aria-label={`Show on index cards: ${f.schema.label || 'Untitled field'}`}
                                aria-describedby={
                                  !cards.includes(rowKey) && cards.length >= RECORD_CARD_FACTS ? `${bodyId}-full` : undefined
                                }
                                checked={cards.includes(rowKey)}
                                disabled={!cards.includes(rowKey) && cards.length >= RECORD_CARD_FACTS}
                                onChange={(e) => set(draftCardChoice(draft, rowKey, e.target.checked))}
                              />{' '}
                              Show on index cards
                              {!cards.includes(rowKey) && cards.length >= RECORD_CARD_FACTS && (
                                <span className="cs-check-why" id={`${bodyId}-full`}>
                                  · A card shows {RECORD_CARD_FACTS} at most: untick another field first
                                </span>
                              )}
                            </label>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost btn-danger cs-remove"
                            aria-label={`Remove field ${name}`}
                            onClick={() => removeField(i)}
                          >
                            <Trash2 aria-hidden="true" /> Remove field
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
            <ul className="cs-groups" aria-label="Groupings">
              {draft.taxonomies.map((t, i) => (
                <li key={t.key ?? t.id} className="cs-group" data-group={t.key ?? t.id}>
                  <input
                    className="input"
                    aria-label={`Name of grouping ${i + 1}`}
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
            checked={draft.detail}
            onChange={(detail) => set({ detail })}
            label="A page for each entry"
            hint={
              draft.detail
                ? 'Each entry has a page at its own address.'
                : `Off, entries have no address of their own: other pages show them.${draft.archive ? ' Saving also removes the page listing them.' : ''}`
            }
          />
          {draft.detail && (
            <>
              <CollectionLanguage
                collection={collection}
                draft={draft}
                set={set}
                uid={uid}
                listing={
                  <>
                    <SwitchRow
                      checked={draft.archive}
                      onChange={(archive) => set({ archive })}
                      label="A page listing them all"
                      hint={`At ${normalizePrefix(draft.route) || '/'}, with a page for each term of its groupings.`}
                    />
                    {hasCards && (
                      <div className="cs-sub">
                        <SwitchRow
                          checked={!!cards}
                          onChange={(on) => set(draftChooseCards(draft, on))}
                          label="Choose the facts on index cards"
                          hint={
                            (cards
                              ? `${cards.length} of ${RECORD_CARD_FACTS} chosen, with “Show on index cards” in a field’s settings, under Fields. A card leaves out a fact its entry doesn’t have.`
                              : `Off, each card shows the first ${RECORD_CARD_FACTS} facts its record has to show, in field order, so cards can differ.`) +
                            (collection.settings.archiveTemplate
                              ? ' The index has its own design: this applies to the ready-made cards only.'
                              : '')
                          }
                        />
                      </div>
                    )}
                  </>
                }
                address={
                  <Field
                    label="Address"
                    controlId={`${uid}-route`}
                    hint={`Each entry’s address starts with it, such as ${draft.route.replace(/\/?$/, '/')}an-entry/.`}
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
                }
              />
              {/* Records such as staff or listings stay out of the blog's feed unless the author puts them in: left to the kind,
                  or chosen for this collection either way. */}
              <ChoiceField<'kind' | 'on' | 'off'>
                label="In the RSS feed"
                hint={
                  draft.rss === undefined
                    ? draftKindFeeds(draft)
                      ? `${draft.kind === 'structured' ? 'Records' : 'Articles'} are listed in the site’s rss.xml unless you leave them out here.`
                      : `${draft.kind === 'structured' ? 'Records' : 'Articles'} are left out of the site’s rss.xml unless you list them here.`
                    : draft.rss
                      ? 'Each published entry is listed in the site’s rss.xml, whatever its kind.'
                      : 'Left out of the site’s rss.xml, whatever its kind.'
                }
                value={draft.rss === undefined ? 'kind' : draft.rss ? 'on' : 'off'}
                onChange={(v) => set(v === 'kind' ? { rss: undefined } : draftFeedChoice(v === 'on'))}
                options={[
                  { value: 'kind', label: `As ${draft.kind === 'structured' ? 'records' : 'articles'} are` },
                  { value: 'on', label: 'Listed' },
                  { value: 'off', label: 'Left out' }
                ]}
              />
              {/* Readers who read posts in their feed reader get the whole article; others a summary that leads to the page. */}
              {draftInFeed(draft) && draft.hasBody && (
                <div className="cs-sub">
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
                </div>
              )}
              {/* The feed's file is made only once the site has a full address to give its entries (#3139). */}
              {snap && draftFeedNote(draft, snap.state.site) && (
                <p className="scope-note info cs-feed-note" data-feed-inactive="">
                  <Info aria-hidden="true" />
                  <span>{draftFeedNote(draft, snap.state.site)}</span>
                </p>
              )}
            </>
          )}
        </section>
        {draft.detail && <SearchEngineSettings collection={collection} draft={draft} set={set} />}
      </div>
    </Modal>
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
  return (
    <section className="cs-part" aria-labelledby={`${uid}-seo`}>
      <h3 id={`${uid}-seo`}>Search engines</h3>
      <Field
        label="Each entry’s page is about"
        controlId={`${uid}-type`}
        hint={
          type === 'WebPage'
            ? 'Search engines are told only that it is a web page.'
            : `Search engines are told it is ${typePhrase(type)}, named by its title${type === 'Product' && !draft.currency.trim() ? ', once an entry has a price and the currency is set below' : ''}. An entry can be set to another type in its search settings.`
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
          <legend>{mapped.length > 1 || t !== type ? `${ENTRY_STRUCTURED_TYPE_LABELS[t]} fields` : 'Read from fields'}</legend>
          <div className="cs-row">
            {ENTRY_TYPE_FACTS[t].map((fact) => {
              const options = draftFactFields(draft, fact);
              const id = `${uid}-${t}-${fact}`;
              return (
                <Field key={fact} label={ENTRY_FACT_LABELS[fact]} controlId={id}>
                  <select
                    id={id}
                    className="select"
                    value={draft.factFields[t]?.[fact] ?? ''}
                    onChange={(e) => pick(t, fact, e.target.value)}
                    disabled={!options.length && !draft.factFields[t]?.[fact]}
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
      {priced && (
        <Field label="Prices are in" controlId={`${uid}-currency`} hint="A three-letter currency code, such as USD, EUR or ZAR.">
          <input
            id={`${uid}-currency`}
            className="input cs-currency"
            placeholder="USD"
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
    </section>
  );
}

/**
 * What a closed field row says after its kind: what the kind is set to (a range, how many options, the collection it
 * names, how many fields a row holds), and whether it is on the index cards. Nothing when there is nothing to add.
 */
function fieldSummary(row: FieldRow, collections: Array<{ id: string; name: string }>, onCards: boolean): string {
  const s = row.schema;
  const parts: string[] = [];
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (s.type === 'string' && s.multiline) parts.push('Several lines');
  if (s.type === 'number' && (s.min !== undefined || s.max !== undefined))
    parts.push(
      s.min !== undefined && s.max !== undefined ? `${s.min} to ${s.max}` : s.min !== undefined ? `From ${s.min}` : `Up to ${s.max}`
    );
  if (s.type === 'enum') parts.push(count(s.options.length, 'option'));
  if (s.type === 'reference') {
    const name = collections.find((c) => c.id === s.collection)?.name;
    if (name) parts.push(s.multiple ? `Several of ${name}` : name);
  }
  if (s.type === 'list') parts.push(count(rowCells(row).length, 'field'));
  if (onCards) parts.push('On index cards');
  return parts.join(' · ');
}

/** One field's settings: its label (its name follows it until saved), kind, and what that kind takes, each labelled. */
function FieldSettings({
  row,
  collectionId,
  collections,
  onChange,
  labelError
}: {
  row: FieldRow;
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
  const kindSettings = row.added || s.type === 'number' || s.type === 'reference';
  return (
    <div className="cs-field-settings">
      <div className="cs-field-grid">
        <Field label="Label" controlId={`${uid}-label`} error={labelError}>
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
            <Field label="Kind" controlId={`${uid}-kind`}>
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
          {s.type === 'reference' && (
            <div className="cs-wide">
              {/* A saved reference keeps whether it names one entry or several: said under the collection it names. */}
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
            </div>
          )}
        </div>
      )}
      {s.type === 'string' && (
        <label className="cs-check">
          <input type="checkbox" checked={!!s.multiline} onChange={(e) => put({ ...s, multiline: e.target.checked || undefined })} />{' '}
          Several lines
        </label>
      )}
      {s.type === 'reference' && row.added && (
        <label className="cs-check">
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
          />{' '}
          Can name several entries
        </label>
      )}
      {s.type === 'enum' && <EnumOptions schema={s} onChange={put} owner={s.label.trim() || 'this field'} />}
      {s.type === 'list' && <ListCells row={row} onChange={onChange} />}
    </div>
  );
}

/** A choice's options: one row each, the option, whether it is the default, and its remove button. */
function EnumOptions({
  schema: s,
  onChange: put,
  owner
}: {
  schema: EnumProp;
  onChange: (schema: EnumProp) => void;
  /** Which field the options are of, said to assistive technology when several fields have them. */ owner?: string;
}) {
  const uid = useId();
  const optionInput = (value: string) => document.querySelector<HTMLInputElement>(`[data-option="${CSS.escape(`${uid}:${value}`)}"] input`);
  return (
    <div className="cs-options" role="group" aria-labelledby={`${uid}-opts`}>
      <div className="cs-option cs-option-cols">
        <span id={`${uid}-opts`}>Options</span>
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
          <span className="cs-option-default">
            <input
              type="radio"
              name={`${uid}-default`}
              aria-label={`Default${owner ? ` of ${owner}` : ''}: ${o.label || `option ${i + 1}`}`}
              checked={s.default === o.value}
              onChange={() => put({ ...s, default: o.value })}
            />
          </span>
          <Tooltip label="Remove option" state={s.options.length <= 1 ? 'Keep at least one option' : undefined}>
            <button
              className="icon-btn sm"
              aria-label={`Remove option ${o.label}${owner ? ` from ${owner}` : ''}`}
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
              <Trash2 />
            </button>
          </Tooltip>
        </div>
      ))}
      {s.options.length <= 1 && <p className="cs-fact">A choice needs at least one option.</p>}
      <button
        className="btn btn-sm btn-ghost cs-add-inline"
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
 */
function ListCells({ row, onChange }: { row: FieldRow; onChange: (row: FieldRow) => void }) {
  const uid = useId();
  const s = row.schema as ListFieldSchema;
  const cells = rowCells(row);
  const problems = cellProblems(row);
  const listName = s.label || 'this list';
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
    <div className="cs-list">
      <div className="cs-field-grid">
        <Field label="One row is called" controlId={`${uid}-item`} hint={`Shown as “Add ${(s.itemLabel.trim() || 'Item').toLowerCase()}”.`}>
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
            {titleChoices(row).map((c) => (
              <option key={keyOf(c)} value={keyOf(c)}>
                {c.schema.label.trim() || 'Untitled field'}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {/* One head over the columns, as a choice's options have, instead of a label on every row. */}
      <div className="cs-cell-head cs-cells-head" aria-hidden="true">
        <span>Fields in each row</span>
        <span>Kind</span>
        <span>Name in layouts</span>
      </div>
      <span hidden id={`${uid}-cells`}>
        Fields in each row
      </span>
      {problems.get('') && (
        <p className="field-error" role="alert">
          {problems.get('')}
        </p>
      )}
      <ol className="cs-cells" aria-labelledby={`${uid}-cells`}>
        {cells.map((c, i) => {
          const key = keyOf(c);
          const cell = c.schema;
          const name = cell.label.trim() || 'this field';
          const put = (schema: ListFieldCellSchema) => setCell(i, { ...c, schema });
          const id = `${uid}-${key}`;
          return (
            <li key={key} className="cs-cell" data-cell={`${uid}:${key}`}>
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
                <span className="cs-cell-kind cs-field-key">
                  {c.added ? (
                    'Named when saved'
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
                  <Tooltip label="Remove field" state={cells.length <= 1 ? 'Keep at least one field' : undefined}>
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
              {cell.type === 'string' && (
                <label className="cs-check">
                  <input
                    type="checkbox"
                    aria-label={`Several lines: ${name}`}
                    checked={!!cell.multiline}
                    onChange={(e) => put({ ...cell, multiline: e.target.checked || undefined })}
                  />{' '}
                  Several lines
                </label>
              )}
              {cell.type === 'enum' && <EnumOptions schema={cell} onChange={put} owner={`${name} in ${listName}`} />}
            </li>
          );
        })}
      </ol>
      {cells.length <= 1 && <p className="cs-fact">A list needs at least one field.</p>}
      {cells.length < MAX_LIST_FIELD_CELLS && (
        <button type="button" className="btn btn-sm btn-ghost cs-add-inline" onClick={add}>
          <Plus aria-hidden="true" /> Add a field to {listName}
        </button>
      )}
    </div>
  );
}

/**
 * The language a collection's pages are in, and its versions in other languages (#2126): its own language, or the one
 * its address gives it; linked with the collections it is a translation of, or a collection to link it with. The
 * language shares a row with the address it follows from, and the listing page's settings come between them and the
 * collection's other languages.
 */
function CollectionLanguage({
  collection,
  draft,
  set,
  uid,
  address,
  listing
}: {
  collection: Collection;
  draft: SchemaDraft;
  set: (patch: Partial<SchemaDraft>) => void;
  uid: string;
  address: ReactNode;
  listing: ReactNode;
}) {
  const state = useStore((s) => s.snapshot?.state);
  if (!state)
    return (
      <>
        {address}
        {listing}
      </>
    );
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
  return (
    <>
      <div className="cs-row">
        {address}
        <Field
          label="Language"
          controlId={`${uid}-language`}
          hint={
            typed
              ? `Its pages are in ${languageName(typed)}. Empty, they are in ${languageName(inherited)}, ${where}.`
              : `Empty, its pages are in ${languageName(inherited)}, ${where}. A code such as “ar” or “en-AU” sets one of its own.`
          }
        >
          <input
            id={`${uid}-language`}
            className="input"
            maxLength={20}
            spellCheck={false}
            placeholder={inherited}
            value={draft.language}
            onChange={(e) => set({ language: e.target.value })}
          />
        </Field>
      </div>
      {listing}
      {peers.length ? (
        <SwitchRow
          checked={!draft.unlink}
          onChange={(on) => set({ unlink: !on })}
          label={`Linked with ${peers.map(named).join(', ')}`}
          hint="Its index names each version for search engines, and the language switcher leads between them. Off, it is unlinked."
        />
      ) : (
        <Field
          label="Translation of"
          controlId={`${uid}-translation`}
          hint="The same collection in another language: each index names the other for search engines, and the language switcher leads between them."
        >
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
    </>
  );
}
