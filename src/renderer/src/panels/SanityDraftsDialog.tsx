/**
 * Editing a Sanity source's drafts from Builder (#4651): its documents, then one document's details as its draft holds
 * them (or, with none, as published). Save writes the draft in Sanity, never the published document; Publish, Discard
 * and Unpublish are Sanity's own, each guarded by the revisions shown here, and a change made meanwhile in Sanity Studio
 * is shown, never written over. The collection's entries stay read-only: they follow what is published at each sync.
 * A picture or a file (#4653) is uploaded to Sanity's assets from here, one at a time, and a Save names it.
 */
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type {
  DraftDocument,
  DraftField,
  DraftFieldError,
  DraftFieldSkipped,
  DraftHistoryRow,
  DraftListRow,
  SanityDraftRequest,
  SanityDraftResult
} from '@shared/sanity-drafts';
import { isAssetKind, publishProblems } from '@shared/sanity-drafts';
import { sanityAssetLabel, sanityPreviewUrl } from '@shared/sanity-assets';
import { api, confirmDialog, useStore } from '../store';
import { Field, Modal } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { sourceOfCollection } from '../lib/sources';
import {
  asideOf,
  asideWords,
  leftAside,
  changedKeys,
  draftStatus,
  formText,
  formValue,
  formValues,
  isTextForm,
  putBackValue,
  sameLayout,
  saveValues,
  type AsideValue,
  type FormValue
} from '../lib/sanity-drafts';
import { dayAndTime, fullWhen } from '../lib/when';

type Busy = null | 'list' | 'read' | 'save' | 'publish' | 'discard' | 'unpublish' | 'history' | 'revision' | 'upload';
type Write = 'save' | 'publish' | 'discard' | 'unpublish';
const WRITES: ReadonlySet<Busy> = new Set<Busy>(['save', 'publish', 'discard', 'unpublish']);
/** What is always answered, never dropped for a newer read: a change, and an upload (#4653), which sends a file. */
const KEPT: ReadonlySet<Busy> = new Set<Busy>([...WRITES, 'upload']);

interface Shown {
  document: DraftDocument;
  /** The controls' values as the document holds them: what is changed is told from these. */
  was: Record<string, FormValue>;
}

type Synced = { ok: true } | { ok: false; message: string } | undefined;

/** A detail of an earlier version in words: a picture or a file by what its asset is (#4653). */
const revisionText = (f: DraftField, v: FormValue): string =>
  isAssetKind(f.kind) ? (typeof v === 'string' && v ? sanityAssetLabel(v) : '') : formText(v);

/** How the collection's sync went after a Publish or Unpublish, in words: one not run is said to be needed. */
const syncedWords = (synced: Synced, ran = true) =>
  synced
    ? synced.ok
      ? ' The collection synced.'
      : ` The collection did not sync: ${synced.message}`
    : ran
      ? ''
      : ' Sync the collection for the website to follow.';

export function SanityDraftsDialog({
  collectionId,
  opening,
  documentId,
  onClose
}: {
  collectionId: string;
  opening: string;
  /** A document to open at once (an entry's own), rather than the list. */
  documentId?: string;
  onClose: () => void;
}) {
  const snap = useStore((s) => s.snapshot);
  const source = snap ? sourceOfCollection(snap.state, collectionId) : undefined;
  const readOnly = !!snap?.readOnly;
  const uid = useId();
  const [busy, setBusy] = useState<Busy>(null);
  const [rows, setRows] = useState<DraftListRow[] | null>(null);
  const [fields, setFields] = useState<DraftField[]>([]);
  const [skipped, setSkipped] = useState<DraftFieldSkipped[]>([]);
  const [shown, setShown] = useState<Shown | null>(null);
  const [form, setForm] = useState<Record<string, FormValue>>({});
  const [errors, setErrors] = useState<DraftFieldError[]>([]);
  /** What the dialog says now: a failure, a conflict, or what was done. */
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string; retry?: boolean; aside?: boolean; upload?: string } | null>(
    null
  );
  /**
   * The author's own changes, set aside when the document changed in Sanity meanwhile: kept until put back or let go,
   * across later saves and conflicts, and Publish waits for them.
   */
  const [aside, setAside] = useState<Record<string, AsideValue> | null>(null);
  const [history, setHistory] = useState<DraftHistoryRow[] | null>(null);
  const [viewing, setViewing] = useState<Extract<SanityDraftResult, { kind: 'revision' }> | null>(null);
  /** The files uploaded here, by their assets' IDs: each named as the author knows it. */
  const [uploadedNames, setUploadedNames] = useState<Record<string, string>>({});
  /** The upload under way, by detail key: set before it is asked, so a second click never starts another. */
  const uploading = useRef<string | null>(null);
  /** The detail an upload is under way for, as the form shows it. */
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  /** The document shown now, as an answer that comes later sees it. */
  const shownNow = useRef<Shown | null>(null);
  useEffect(() => {
    shownNow.current = shown;
  }, [shown]);
  /** Only the newest read's answer is used: one asked before is dropped when it comes. A change's answer always is. */
  const asked = useRef(0);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );

  const ask = async (request: SanityDraftRequest, what: Exclude<Busy, null>): Promise<SanityDraftResult | null> => {
    if (!source) return null;
    const write = KEPT.has(what);
    const n = write ? asked.current : ++asked.current;
    setBusy(what);
    try {
      const r = await api.project
        .sanityDraft(source.id, request, opening)
        .catch((e: Error): SanityDraftResult => ({ ok: false, code: 'failed', message: e.message }));
      // A read stopped for a newer one says nothing.
      if (!r.ok && r.code === 'stopped') return null;
      return alive.current && (write || n === asked.current) ? r : null;
    } finally {
      if (alive.current && (write || n === asked.current)) setBusy(null);
    }
  };

  const show = (document: DraftDocument, f: DraftField[] = fields) => {
    const was = formValues(f, document.draft ?? document.published);
    setShown({ document, was });
    setForm(was);
    setErrors([]);
    setViewing(null);
  };

  const list = async () => {
    setNotice(null);
    const r = await ask({ kind: 'list' }, 'list');
    if (!r) return;
    if (!r.ok) return setNotice({ tone: 'error', text: r.message });
    if (r.kind !== 'list') return;
    setRows(r.rows);
    setFields(r.fields);
    setSkipped(r.skipped);
  };

  /** Read a document and show it; with `keep`, the changes set aside stay to put back. */
  const open = async (id: string, keep = false) => {
    setNotice(null);
    if (!keep) setAside(null);
    setHistory(null);
    const r = await ask({ kind: 'read', id }, 'read');
    if (!r) return;
    if (!r.ok && r.code === 'missing') {
      // No longer in Sanity (its last version discarded, say): nothing of it stays shown.
      setShown(null);
      setAside(null);
      setRows((rs) => rs?.filter((x) => x.id !== id) ?? null);
      return setNotice({ tone: 'info', text: 'That document is no longer in Sanity.' });
    }
    // Read again after a change, and failed: it can be tried again.
    if (!r.ok) return setNotice({ tone: 'error', text: r.message, retry: keep && shown?.document.id === id });
    if (r.kind !== 'read') return;
    setFields(r.fields);
    setSkipped(r.skipped);
    show(r.document, r.fields);
  };

  useEffect(() => {
    if (documentId) void open(documentId);
    else void list();
    // Once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The form's own changes, set aside (with any set aside before) so a refresh never loses them. */
  const setMineAside = () => {
    if (!shown) return;
    const mine = changedKeys(fields, form, shown.was).filter((k) => !shown.document.locked.includes(k));
    if (mine.length)
      setAside((a) => ({ ...(a ?? {}), ...Object.fromEntries(mine.map((k) => [k, asideOf(form[k], shown.was[k], a?.[k])])) }));
  };

  /** A change refused or unanswered: the document as it is now replaces the form, and the author's own edits are kept aside. */
  const refused = (r: Extract<SanityDraftResult, { ok: false }>) => {
    // Not read again, the form keeps the author's edits as they are, until it is.
    if (r.document && shown) {
      setMineAside();
      show(r.document);
    }
    setErrors(r.errors ?? []);
    setNotice({
      tone: 'error',
      text: `${r.message}${syncedWords(r.synced)}`,
      // Not read again: the form stays as it was until it is.
      retry: r.document === null
    });
  };

  const committed = (r: Extract<SanityDraftResult, { kind: 'committed' }>, done: string) => {
    setHistory(null);
    const syncs = r.action === 'publish' || r.action === 'unpublish';
    const synced = syncs ? syncedWords(r.synced, false) : '';
    if (r.gone && shown) {
      // Its only version discarded: the document is gone from Sanity.
      const id = shown.document.id;
      setShown(null);
      setAside(null);
      setRows((rs) => rs?.filter((x) => x.id !== id) ?? null);
      return setNotice({ tone: 'info', text: done });
    }
    if (r.document) show(r.document);
    setNotice({
      tone: syncs && r.synced?.ok !== true ? 'error' : 'info',
      text: r.document ? `${done}${synced}` : `${done} It could not be read again.${synced}`,
      retry: !r.document
    });
  };

  if (!source || !snap) return null;
  const doc = shown?.document;
  const dirty = shown ? changedKeys(fields, form, shown.was).filter((k) => !doc!.locked.includes(k)) : [];
  const writing = WRITES.has(busy);
  /** Why Publish waits, while it does. */
  const publishWait = dirty.length
    ? 'Save the draft before publishing it.'
    : aside
      ? 'Put back or let go of your set-aside changes first.'
      : undefined;
  const errorOf = (key: string) => errors.find((e) => e.key === key)?.message;
  const title = (d: DraftDocument) => {
    const t = (d.draft ?? d.published)?.title;
    return typeof t === 'string' && t.trim() ? t : 'Untitled document';
  };
  /** Whether the dialog still shows document `id` after a question: it may have been closed or moved on meanwhile. */
  const still = (id: string) => alive.current && shown?.document.id === id;

  const act = async (what: Write, request: SanityDraftRequest, done: string) => {
    const r = await ask(request, what);
    if (!r) return;
    if (!r.ok) return refused(r);
    if (r.kind === 'committed') committed(r, done);
  };

  const save = async () => {
    if (!shown || !doc) return;
    const v = saveValues(fields, form, shown.was, doc.locked);
    if ('errors' in v) return setErrors(v.errors);
    setErrors([]);
    await act(
      'save',
      { kind: 'save', id: doc.id, base: doc.revisions, values: v.values },
      'The draft is saved in Sanity. Publish it for the website to show it.'
    );
  };

  const publish = async () => {
    if (!doc || !doc.draft) return;
    // Said here first, as Publish would say it.
    const problems = publishProblems(
      fields.filter((f) => !doc.locked.includes(f.key)),
      doc.draft
    );
    if (problems.length) {
      setErrors(problems);
      return setNotice({ tone: 'error', text: 'It cannot be published yet: put right the details marked.' });
    }
    const ok = await confirmDialog({
      title: 'Publish this draft?',
      body: 'Its published document in Sanity becomes this draft, wherever Sanity’s content is shown. The collection then syncs, so the website shows it at its next publish.',
      confirmLabel: 'Publish',
      icon: 'publish',
      subject: title(doc)
    });
    if (!ok || !still(doc.id)) return;
    await act('publish', { kind: 'publish', id: doc.id, base: doc.revisions }, 'Published in Sanity.');
  };

  const discard = async () => {
    if (!doc || !doc.draft) return;
    const only = !doc.revisions.published;
    const ok = await confirmDialog({
      title: only ? 'Delete this draft?' : 'Discard unpublished changes?',
      body: only
        ? 'It is not published, so discarding its draft deletes the document from Sanity.'
        : 'Its draft is deleted in Sanity. The published document stays as it is.',
      confirmLabel: only ? 'Delete draft' : 'Discard changes',
      tone: 'danger',
      icon: 'discard',
      subject: title(doc),
      details: [
        only
          ? { kind: 'undo', text: 'Sanity keeps its history: the document can be restored in Sanity Studio.' }
          : { kind: 'undo', text: 'Sanity keeps its history: an earlier draft can be restored from History.' }
      ]
    });
    if (!ok || !still(doc.id)) return;
    await act(
      'discard',
      { kind: 'discard', id: doc.id, base: doc.revisions },
      only ? 'The draft is deleted from Sanity.' : 'The unpublished changes are discarded.'
    );
  };

  const unpublish = async () => {
    if (!doc || !doc.revisions.published) return;
    const ok = await confirmDialog({
      title: 'Unpublish this document?',
      body: 'Its published document is taken down in Sanity, wherever Sanity’s content is shown. It stays as a draft, to publish again later.',
      confirmLabel: 'Unpublish',
      tone: 'caution',
      icon: 'warning',
      subject: title(doc),
      details: [
        {
          kind: 'risk',
          text: 'Its entry becomes a draft as the collection syncs, so the website no longer shows it once it is published.'
        },
        {
          kind: 'keep',
          text: doc.revisions.draft ? 'Its draft stays as it is, with its unpublished changes.' : 'Its details stay in its draft.'
        }
      ]
    });
    if (!ok || !still(doc.id)) return;
    await act('unpublish', { kind: 'unpublish', id: doc.id, base: doc.revisions }, 'Unpublished in Sanity.');
  };

  const loadHistory = async () => {
    if (!doc) return;
    setViewing(null);
    const r = await ask({ kind: 'history', id: doc.id }, 'history');
    if (!r) return;
    if (!r.ok) return setNotice({ tone: 'error', text: r.message });
    if (r.kind === 'history') setHistory(r.rows);
  };

  const view = async (row: DraftHistoryRow) => {
    if (!doc) return;
    const r = await ask({ kind: 'revision', id: doc.id, variant: row.variant, revision: row.revision }, 'revision');
    if (!r) return;
    if (!r.ok) return setNotice({ tone: 'error', text: r.message });
    if (r.kind === 'revision') setViewing(r);
  };

  /**
   * A revision's details into the form, to save as the draft: a detail it did not have is emptied, and one it held in a
   * shape this cannot show (or that is not edited here now) is left as it is.
   */
  const restore = async () => {
    if (!viewing?.details || !doc) return;
    const id = doc.id;
    const from = viewing;
    if (dirty.length) {
      const ok = await confirmDialog({
        title: 'Replace your changes?',
        body: 'The form’s unsaved changes are replaced by the earlier version’s details.',
        confirmLabel: 'Replace',
        tone: 'caution',
        icon: 'replace'
      });
      if (!ok || !still(id)) return;
    }
    const details = from.details!;
    const back: Record<string, FormValue> = {};
    /** Texts whose kept blocks (pictures, code) are not the ones the draft holds now: their words are not restored here. */
    const elsewhere: string[] = [];
    /**
     * Pictures and files (#4653) stay as the draft holds them: an earlier version's asset would go back without its own
     * description, caption, crop and hotspot, and one it did not have would take out the picture there now.
     */
    const media: string[] = [];
    for (const f of fields) {
      if (isAssetKind(f.kind) && !doc.locked.includes(f.key)) {
        // Back to what the draft holds, the form's own change to it replaced as the others are, whatever the earlier
        // version held there.
        const saved = shown?.was[f.key] ?? '';
        back[f.key] = saved;
        if (from.locked.includes(f.key) || formValue(f, Object.hasOwn(details, f.key) ? details[f.key] : null) !== saved)
          media.push(f.label);
        continue;
      }
      if (doc.locked.includes(f.key) || from.locked.includes(f.key)) continue;
      const v = formValue(f, Object.hasOwn(details, f.key) ? details[f.key] : null);
      const now = form[f.key];
      if (isTextForm(v) && isTextForm(now) && !sameLayout(v, now)) elsewhere.push(f.label);
      // Its words, with the kept blocks named as the draft holds them now.
      else back[f.key] = isTextForm(v) && isTextForm(now) ? { runs: v.runs, kept: now.kept } : v;
    }
    setForm((f) => ({ ...f, ...back }));
    setViewing(null);
    setNotice({
      tone: 'info',
      text: `The earlier version is in the form. Save the draft to keep it.${
        elsewhere.length
          ? ` ${elsewhere.join(', ')} is left as it is: the pictures, code or other blocks in it have changed since, so restore it in Sanity Studio.`
          : ''
      }${media.length ? ` ${media.join(', ')} is left as it is now: restore an earlier picture or file in Sanity Studio.` : ''}`
    });
  };

  /**
   * A file the author chooses, uploaded to Sanity for picture or file detail `f` (#4653), and put in the form for a Save
   * to name: one upload at a time, and a failure said beside the detail.
   */
  const uploadTo = async (f: DraftField) => {
    if (!doc || uploading.current !== null || busy !== null) return;
    const id = doc.id;
    uploading.current = f.key;
    setUploadingKey(f.key);
    try {
      const r = await ask({ kind: 'upload', id, key: f.key }, 'upload');
      // Closed, or another document shown meanwhile: the asset waits in Sanity, unnamed.
      if (!r || !alive.current || shownNow.current?.document.id !== id) return;
      if (!r.ok) {
        if (r.code === 'canceled') return;
        setErrors((es) => [...es.filter((e) => e.key !== f.key), { key: f.key, message: r.message }]);
        return;
      }
      if (r.kind !== 'uploaded' || r.key !== f.key) return;
      setForm((x) => ({ ...x, [f.key]: r.ref }));
      setUploadedNames((n) => ({ ...n, [r.ref]: r.name }));
      setErrors((es) => es.filter((e) => e.key !== f.key));
      setNotice({
        tone: 'info',
        text: `${r.name} is uploaded to Sanity. Save the draft for ${f.label} to show it.`,
        upload: f.key
      });
    } finally {
      uploading.current = null;
      if (alive.current) setUploadingKey(null);
    }
  };

  /** A picture or a file: what it holds now (a picture previewed), with Upload or Replace, and Remove. */
  const assetControl = (f: DraftField) => {
    const id = `${uid}-${f.key}`;
    const locked = doc!.locked.includes(f.key);
    const held = form[f.key];
    const ref = typeof held === 'string' ? held : '';
    const preview = f.kind === 'image' && ref ? sanityPreviewUrl(ref, source!.config.projectId ?? '', source!.config.dataset ?? '') : null;
    const error = errorOf(f.key);
    const picture = f.kind === 'image';
    const hint = locked
      ? 'It holds what can only be edited in Sanity Studio.'
      : picture
        ? 'A new picture keeps this one’s description and caption, and clears its crop and hotspot. Remove takes out the picture and keeps its description and caption.'
        : undefined;
    const name = ref ? uploadedNames[ref] : undefined;
    return (
      <div key={f.key} className="sdr-field" data-testid={`sanity-draft-field-${f.key}`}>
        <Field label={`${f.label}${f.required ? ' (needed to publish)' : ''}`} controlId={`${id}-upload`} hint={hint}>
          <div className="sdr-asset" aria-busy={uploadingKey === f.key ? true : undefined}>
            {ref ? (
              <>
                {preview && <img className="sdr-asset-preview" src={preview} alt="" data-testid="sanity-draft-preview" />}
                <p className="sdr-asset-label" data-testid="sanity-draft-asset">
                  {sanityAssetLabel(ref)}
                  {name ? `, uploaded from ${name}` : ''}
                </p>
              </>
            ) : (
              <p className="sdr-quiet">{picture ? 'No picture.' : 'No file.'}</p>
            )}
            <div className="sdr-asset-actions">
              <button
                type="button"
                id={`${id}-upload`}
                className="btn btn-sm"
                disabled={locked || readOnly || busy !== null}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-e` : undefined}
                onClick={() => void uploadTo(f)}
                data-testid="sanity-draft-upload"
              >
                {uploadingKey === f.key ? 'Uploading…' : ref ? 'Replace…' : 'Upload…'}
              </button>
              {ref && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={locked || readOnly || busy !== null}
                  onClick={() => {
                    setForm((x) => ({ ...x, [f.key]: '' }));
                    setErrors((es) => es.filter((e) => e.key !== f.key));
                    // What an upload said for it no longer holds.
                    setNotice((n) => (n?.upload === f.key ? null : n));
                  }}
                  data-testid="sanity-draft-remove"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        </Field>
        {error && (
          <p className="sdr-error" id={`${id}-e`} role="alert">
            {error}
          </p>
        )}
      </div>
    );
  };

  const control = (f: DraftField) => {
    if (f.kind === 'richtext') return textControl(f);
    if (isAssetKind(f.kind)) return assetControl(f);
    const id = `${uid}-${f.key}`;
    const locked = doc!.locked.includes(f.key);
    const held = form[f.key];
    const value = typeof held === 'string' ? held : '';
    const set = (v: FormValue) => setForm((x) => ({ ...x, [f.key]: v }));
    const error = errorOf(f.key);
    const hint = locked ? 'It holds what can only be edited in Sanity Studio.' : f.kind === 'date' ? 'Written YYYY-MM-DD.' : undefined;
    const common = {
      id,
      className: 'input',
      disabled: locked || readOnly,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error ? `${id}-e` : undefined
    };
    const choices: Array<[string, string]> =
      f.kind === 'boolean'
        ? [
            ['yes', 'Yes'],
            ['no', 'No']
          ]
        : (f.options ?? []).map((o) => [o, o]);
    return (
      <div key={f.key} className="sdr-field" data-testid={`sanity-draft-field-${f.key}`}>
        <Field label={`${f.label}${f.required ? ' (needed to publish)' : ''}`} controlId={id} hint={hint}>
          {f.kind === 'paragraph' ? (
            <textarea {...common} rows={3} value={value} onChange={(e) => set(e.target.value)} />
          ) : f.kind === 'enum' || f.kind === 'boolean' ? (
            <select {...common} value={value} onChange={(e) => set(e.target.value)}>
              <option value="">Not set</option>
              {choices.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
              {/* A value the collection no longer offers is still shown, to be changed. */}
              {f.kind === 'enum' && value && !choices.some(([v]) => v === value) && <option value={value}>{value}</option>}
            </select>
          ) : (
            <input
              {...common}
              inputMode={f.kind === 'number' ? 'decimal' : undefined}
              value={value}
              onChange={(e) => set(e.target.value)}
            />
          )}
        </Field>
        {error && (
          <p className="sdr-error" id={`${id}-e`}>
            {error}
          </p>
        )}
      </div>
    );
  };

  /** A document's text: a box for each run of its words, and in between, each block it keeps as it is. */
  const textControl = (f: DraftField) => {
    const id = `${uid}-${f.key}`;
    const locked = doc!.locked.includes(f.key);
    const held = form[f.key];
    const value = isTextForm(held) ? held : { runs: [''], kept: [] };
    const error = errorOf(f.key);
    const setRun = (i: number, text: string) =>
      setForm((x) => {
        const was = x[f.key];
        return isTextForm(was) ? { ...x, [f.key]: { ...was, runs: was.runs.map((r, n) => (n === i ? text : r)) } } : x;
      });
    const hint = locked
      ? 'Either it holds what only Sanity Studio edits, or it is empty and the source does not say its text is Portable Text, which starting one here needs.'
      : 'Written as text: **bold**, *italic*, `code`, and [words](https://example.com) for a link. Start a line with ## for a heading, > for a quote, or - or 1. for a list item, two spaces in for each level deeper. Pictures, code and blocks of other kinds stay as they are.';
    return (
      <div key={f.key} className="sdr-field" data-testid={`sanity-draft-field-${f.key}`}>
        <Field label={f.label} controlId={locked ? undefined : `${id}-0`} hint={hint}>
          {locked ? (
            <p className="sdr-quiet">Edited in Sanity Studio.</p>
          ) : (
            <div className="sdr-runs">
              {value.runs.map((run, i) => (
                <Fragment key={i}>
                  <textarea
                    id={`${id}-${i}`}
                    className="input sdr-run"
                    rows={!run && i > 0 && i < value.runs.length - 1 ? 1 : Math.min(16, Math.max(3, run.split('\n').length + 1))}
                    value={run}
                    disabled={readOnly}
                    placeholder={i > 0 ? 'Words after it' : undefined}
                    aria-label={i > 0 ? `${f.label}, part ${i + 1}, after ${value.kept[i - 1].label}` : undefined}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={[`${id}-0-note`, error ? `${id}-e` : ''].filter(Boolean).join(' ')}
                    onChange={(e) => setRun(i, e.target.value)}
                    data-testid="sanity-draft-run"
                  />
                  {i < value.kept.length && (
                    <div className="sdr-kept" role="note" data-testid="sanity-draft-kept">
                      <span className="sdr-kept-label">{value.kept[i].label}</span>
                      <span className="sdr-quiet">Kept as it is. Edit it in Sanity Studio.</span>
                    </div>
                  )}
                </Fragment>
              ))}
            </div>
          )}
        </Field>
        {error && (
          <p className="sdr-error" id={`${id}-e`}>
            {error}
          </p>
        )}
      </div>
    );
  };

  const statusLine = notice ? (
    <p
      className={`sdr-notice${notice.tone === 'error' ? ' is-error' : ''}`}
      role={notice.tone === 'error' ? 'alert' : 'status'}
      data-testid="sanity-draft-notice"
    >
      {notice.text}
      {notice.retry && doc && (
        <>
          {' '}
          <button type="button" className="link-btn" disabled={busy !== null} onClick={() => (setMineAside(), void open(doc.id, true))}>
            Read it again
          </button>
        </>
      )}
    </p>
  ) : null;

  /**
   * The set-aside changes back into the form, those it can edit now: one to a detail the document now holds in a shape
   * edited only in Sanity Studio stays aside, to let go of.
   */
  /** What a set-aside change would go back into the form as now, or null when it cannot: shown only now, or held differently. */
  const backOf = (k: string): FormValue | null =>
    aside && doc && Object.hasOwn(aside, k) && !doc.locked.includes(k) && fields.some((f) => f.key === k)
      ? putBackValue(aside[k], form[k])
      : null;
  const putBack = () => {
    if (!aside || !doc) return;
    // A document's text goes back only into the same layout of kept blocks it was edited in, and only the runs the
    // author changed: the others stay as Sanity holds them now.
    const back: Record<string, FormValue> = {};
    const left: Record<string, AsideValue> = {};
    for (const [k, v] of Object.entries(aside)) {
      const value = backOf(k);
      if (value === null) left[k] = v;
      else {
        back[k] = value;
        const rest = leftAside(v);
        if (rest) left[k] = rest;
      }
    }
    setForm((f) => ({ ...f, ...back }));
    setAside(Object.keys(left).length ? left : null);
    if (Object.keys(left).length)
      setNotice({
        tone: 'info',
        aside: true,
        text: `${Object.keys(left)
          .map((k) => fields.find((f) => f.key === k)?.label ?? k)
          .join(', ')} cannot all go back in: the document now holds it differently, so copy the words below and add them in Sanity Studio.`
      });
  };

  const asideLine = aside && doc && (
    <p className="sdr-notice" role="status" data-testid="sanity-draft-aside">
      Your changes to{' '}
      {Object.keys(aside)
        .map((k) => fields.find((f) => f.key === k)?.label ?? k)
        .join(', ')}{' '}
      are set aside.{' '}
      <button type="button" className="link-btn" disabled={busy !== null || readOnly} onClick={putBack}>
        Put them back
      </button>{' '}
      <button
        type="button"
        className="link-btn"
        disabled={busy !== null}
        onClick={() => {
          setAside(null);
          setNotice((n) => (n?.aside ? null : n));
        }}
      >
        Let them go
      </button>
    </p>
  );
  /** Set-aside words of a text that cannot go back into it as it is now: shown, to copy into Sanity Studio. */
  const copyOf = (k: string): string => {
    const v = aside?.[k];
    if (!v || typeof v !== 'object') return '';
    return backOf(k) === null ? asideWords(v) : (v.earlier ?? '');
  };
  const stranded = aside && doc ? fields.filter((f) => !!copyOf(f.key)) : [];
  const strandedWords = stranded.map((f) => (
    <Field key={f.key} label={`Your words set aside from ${f.label}`} controlId={`${uid}-aside-${f.key}`}>
      <textarea
        className="input sdr-run"
        readOnly
        rows={Math.min(12, Math.max(3, copyOf(f.key).split('\n').length + 1))}
        value={copyOf(f.key)}
        data-testid="sanity-draft-aside-words"
      />
    </Field>
  ));

  const listView = (
    <>
      <p className="sdr-intro">
        The documents “{source.name}” reads, as their drafts stand in Sanity. Open one to edit its draft, then publish it: the collection’s
        entries follow what is published.
      </p>
      {statusLine}
      {rows === null ? (
        busy === 'list' && <p className="sdr-quiet">Reading the documents from Sanity…</p>
      ) : rows.length === 0 ? (
        <p className="sdr-quiet">The source’s query finds no documents.</p>
      ) : (
        <ul className="sdr-list" aria-label="Documents" data-testid="sanity-draft-list">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" className="sdr-row" onClick={() => void open(r.id)} disabled={busy !== null}>
                <span className="sdr-row-title">{r.title.trim() || 'Untitled document'}</span>
                <span className={`badge${r.draft ? ' post-status' : ''}`}>{draftStatus(r)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const documentView = doc && (
    <>
      <div className="sdr-head">
        {!documentId && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy !== null}
            onClick={() => (setShown(null), setNotice(null), setHistory(null), setAside(null), void list())}
          >
            All documents
          </button>
        )}
        <span className="badge" data-testid="sanity-draft-status">
          {draftStatus({ published: !!doc.revisions.published, draft: !!doc.revisions.draft })}
        </span>
      </div>
      {statusLine}
      {asideLine}
      {strandedWords}
      {!doc.draft && (
        <p className="sdr-quiet">
          It has no draft: saving a change makes one from the published document, which stays as it is until published.
        </p>
      )}
      <fieldset className="sdr-form" disabled={busy !== null}>
        <legend className="sr-only">Its details</legend>
        {fields.map(control)}
      </fieldset>
      {skipped.length > 0 && (
        <p className="sdr-quiet">Edited in Sanity Studio only: {skipped.map((s) => `${s.label} (${s.why})`).join('; ')}.</p>
      )}
      <section className="sdr-history" aria-labelledby={`${uid}-h`}>
        <h3 id={`${uid}-h`}>History</h3>
        {history === null ? (
          <button type="button" className="btn btn-sm" onClick={() => void loadHistory()} disabled={busy !== null}>
            {busy === 'history' ? 'Reading…' : 'Show earlier versions'}
          </button>
        ) : history.length === 0 ? (
          <p className="sdr-quiet">Sanity has no earlier versions of it.</p>
        ) : (
          <ul className="sdr-list" aria-label="Earlier versions">
            {history.map((h) => (
              <li key={`${h.variant}:${h.revision}`}>
                <Tooltip state={fullWhen(h.at)}>
                  <button type="button" className="sdr-row" onClick={() => void view(h)} disabled={busy !== null}>
                    <time dateTime={h.at}>{dayAndTime(h.at)}</time>
                    <span className="sdr-quiet">{h.variant === 'draft' ? 'Draft' : 'Published'}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        )}
        {viewing && (
          <div className="sdr-revision" data-testid="sanity-draft-revision">
            <p>{viewing.variant === 'draft' ? 'The draft' : 'The published document'} as it was:</p>
            {viewing.details === null ? (
              <p className="sdr-quiet">That change removed it, so there is nothing to restore.</p>
            ) : (
              <>
                <dl>
                  {fields.map((f) => (
                    <div key={f.key}>
                      <dt>{f.label}</dt>
                      <dd>
                        {viewing.locked.includes(f.key)
                          ? 'Not shown here'
                          : viewing.details && Object.hasOwn(viewing.details, f.key)
                            ? revisionText(f, formValue(f, viewing.details[f.key])) || '—'
                            : '—'}
                      </dd>
                    </div>
                  ))}
                </dl>
                <button type="button" className="btn btn-sm" onClick={() => void restore()} disabled={readOnly || busy !== null}>
                  Restore into the draft
                </button>
              </>
            )}
          </div>
        )}
      </section>
    </>
  );

  return (
    <Modal
      wide
      title={doc ? title(doc) : `${source.name}: Sanity drafts`}
      onClose={onClose}
      busy={writing}
      dismissOnBackdrop={false}
      footer={
        doc ? (
          <>
            <div className="grow" />
            <button
              type="button"
              className="btn"
              onClick={() => void discard()}
              disabled={readOnly || busy !== null || !doc.draft}
              data-testid="sanity-draft-discard"
            >
              {busy === 'discard' ? 'Discarding…' : doc.revisions.published ? 'Discard changes' : 'Delete draft'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void unpublish()}
              disabled={readOnly || busy !== null || !doc.revisions.published}
              data-testid="sanity-draft-unpublish"
            >
              {busy === 'unpublish' ? 'Unpublishing…' : 'Unpublish'}
            </button>
            <button
              type="button"
              className={`btn${dirty.length ? ' btn-primary' : ''}`}
              onClick={() => void save()}
              disabled={readOnly || busy !== null || !dirty.length}
              data-testid="sanity-draft-save"
            >
              {busy === 'save' ? 'Saving…' : 'Save draft'}
            </button>
            <Tooltip state={publishWait} silent={!publishWait}>
              <button
                type="button"
                className={`btn${dirty.length ? '' : ' btn-primary'}`}
                onClick={() => void publish()}
                disabled={readOnly || busy !== null || !doc.draft || dirty.length > 0 || !!aside}
                data-testid="sanity-draft-publish"
              >
                {busy === 'publish' ? 'Publishing…' : 'Publish'}
              </button>
            </Tooltip>
          </>
        ) : (
          <>
            <div className="grow" />
            <button type="button" className="btn" onClick={() => void (documentId ? open(documentId) : list())} disabled={busy !== null}>
              {busy === 'list' || busy === 'read' ? 'Reading…' : 'Read again'}
            </button>
            <button type="button" className="btn" onClick={onClose} disabled={writing}>
              Close
            </button>
          </>
        )
      }
    >
      <div className="sdr" data-testid="sanity-drafts">
        {readOnly && <p className="sdr-quiet">The project is open read-only, so its drafts are only shown.</p>}
        {doc ? (
          documentView
        ) : busy === 'read' ? (
          <p className="sdr-quiet">Reading the document from Sanity…</p>
        ) : documentId ? (
          statusLine
        ) : (
          listView
        )}
      </div>
    </Modal>
  );
}
