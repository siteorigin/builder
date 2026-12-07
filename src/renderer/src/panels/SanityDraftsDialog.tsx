/**
 * Editing a Sanity source's drafts from Builder (#4651): its documents, then one document's details as its draft holds
 * them (or, with none, as published). Save writes the draft in Sanity, never the published document; Publish, Discard
 * and Unpublish are Sanity's own, each guarded by the revisions shown here, and a change made meanwhile in Sanity Studio
 * is shown, never written over. The collection's entries stay read-only: they follow what is published at each sync.
 */
import { useEffect, useId, useRef, useState } from 'react';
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
import { publishProblems } from '@shared/sanity-drafts';
import { api, confirmDialog, useStore } from '../store';
import { Field, Modal, Switch } from '../components/ui';
import { sourceOfCollection } from '../lib/sources';
import { changedKeys, draftStatus, formValues, saveValues, type FormValue } from '../lib/sanity-drafts';
import { dayAndTime, fullWhen } from '../lib/when';

type Busy = null | 'list' | 'read' | 'save' | 'publish' | 'discard' | 'unpublish' | 'history' | 'revision';

interface Shown {
  document: DraftDocument;
  /** The controls' values as the document holds them: what is changed is told from these. */
  was: Record<string, FormValue>;
}

/** The words for a removal policy, said when Unpublish takes an entry off the website. */
const REMOVAL_WORDS = {
  unpublish: 'Its entry becomes a draft at the next sync, so it leaves the website.',
  remove: 'Its entry is removed from the collection at the next sync, so it leaves the website.',
  keep: 'Its entry stays on the website: this source keeps entries whose documents go.'
} as const;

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
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  /** The author's own changes, set aside when the document changed in Sanity meanwhile: they can be put back. */
  const [aside, setAside] = useState<Record<string, FormValue> | null>(null);
  const [history, setHistory] = useState<DraftHistoryRow[] | null>(null);
  const [viewing, setViewing] = useState<Extract<SanityDraftResult, { kind: 'revision' }> | null>(null);
  /** Only the newest answer is used: one asked before is dropped when it comes. */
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
    const n = ++asked.current;
    setBusy(what);
    try {
      const r = await api.project
        .sanityDraft(source.id, request, opening)
        .catch((e: Error): SanityDraftResult => ({ ok: false, code: 'failed', message: e.message }));
      return alive.current && n === asked.current ? r : null;
    } finally {
      if (alive.current && n === asked.current) setBusy(null);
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

  const open = async (id: string) => {
    setNotice(null);
    setAside(null);
    setHistory(null);
    const r = await ask({ kind: 'read', id }, 'read');
    if (!r) return;
    if (!r.ok) return setNotice({ tone: 'error', text: r.message });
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

  /** A change refused or unanswered: the document as it is now replaces the form, and the author's own edits are kept aside. */
  const refused = (r: Extract<SanityDraftResult, { ok: false }>) => {
    if (r.document && shown) {
      const mine = changedKeys(fields, form, shown.was);
      setAside(mine.length ? Object.fromEntries(mine.map((k) => [k, form[k]])) : null);
      show(r.document);
    }
    setErrors(r.errors ?? []);
    setNotice({ tone: 'error', text: r.message });
  };

  const committed = (r: Extract<SanityDraftResult, { kind: 'committed' }>, done: string) => {
    setAside(null);
    setHistory(null);
    if (r.document) show(r.document);
    else if (r.action === 'discard' && shown && !shown.document.revisions.published) {
      // Never published, and its draft discarded: the document is gone.
      setShown(null);
      setRows((rs) => rs?.filter((x) => x.id !== shown.document.id) ?? null);
    }
    const synced = r.synced && !r.synced.ok ? ` The collection did not sync: ${r.synced.message}` : '';
    setNotice({
      tone: synced ? 'error' : 'info',
      text:
        r.document || r.action === 'discard' ? `${done}${synced}` : `${done} It could not be read again: open it again to see it.${synced}`
    });
  };

  if (!source || !snap) return null;
  const doc = shown?.document;
  const dirty = shown ? changedKeys(fields, form, shown.was).filter((k) => !doc!.locked.includes(k)) : [];
  const errorOf = (key: string) => errors.find((e) => e.key === key)?.message;
  const title = (d: DraftDocument) => {
    const t = (d.draft ?? d.published)?.title;
    return typeof t === 'string' && t.trim() ? t : 'Untitled document';
  };

  const save = async () => {
    if (!shown || !doc) return;
    const v = saveValues(fields, form, shown.was, doc.locked);
    if ('errors' in v) return setErrors(v.errors);
    setErrors([]);
    const r = await ask({ kind: 'save', id: doc.id, base: doc.revisions, values: v.values }, 'save');
    if (!r) return;
    if (!r.ok) return refused(r);
    if (r.kind === 'committed') committed(r, 'The draft is saved in Sanity. Publish it for the website to show it.');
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
      body: `Its published document in Sanity becomes this draft, wherever Sanity's content is shown. The collection then syncs, so the website follows at its next publish.`,
      confirmLabel: 'Publish',
      icon: 'publish',
      subject: title(doc)
    });
    if (!ok) return;
    const r = await ask({ kind: 'publish', id: doc.id, base: doc.revisions }, 'publish');
    if (!r) return;
    if (!r.ok) return refused(r);
    if (r.kind === 'committed') committed(r, 'Published in Sanity, and the collection synced.');
  };

  const discard = async () => {
    if (!doc || !doc.draft) return;
    const never = !doc.revisions.published;
    const ok = await confirmDialog({
      title: never ? 'Delete this draft?' : 'Discard unpublished changes?',
      body: never
        ? 'It was never published, so discarding its draft deletes the document from Sanity.'
        : 'Its draft is deleted in Sanity. The published document stays as it is.',
      confirmLabel: never ? 'Delete draft' : 'Discard changes',
      tone: 'danger',
      icon: 'discard',
      subject: title(doc),
      details: [{ kind: 'undo', text: 'Sanity keeps its history: an earlier draft can be restored from History.' }]
    });
    if (!ok) return;
    const r = await ask({ kind: 'discard', id: doc.id, base: doc.revisions }, 'discard');
    if (!r) return;
    if (!r.ok) return refused(r);
    if (r.kind === 'committed') committed(r, never ? 'The draft is deleted from Sanity.' : 'The unpublished changes are discarded.');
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
        { kind: 'risk', text: REMOVAL_WORDS[source.removal ?? 'unpublish'] },
        { kind: 'keep', text: 'Its details stay in its draft.' }
      ]
    });
    if (!ok) return;
    const r = await ask({ kind: 'unpublish', id: doc.id, base: doc.revisions }, 'unpublish');
    if (!r) return;
    if (!r.ok) return refused(r);
    if (r.kind === 'committed') committed(r, 'Unpublished in Sanity, and the collection synced.');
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

  /** A revision's details into the form, to save as the draft: details it did not have are emptied. */
  const restore = () => {
    if (!viewing?.details) return;
    const back = formValues(fields, viewing.details);
    setForm((f) => ({ ...f, ...Object.fromEntries(fields.filter((x) => !doc?.locked.includes(x.key)).map((x) => [x.key, back[x.key]])) }));
    setViewing(null);
    setNotice({ tone: 'info', text: 'The earlier version is in the form. Save the draft to keep it.' });
  };

  const control = (f: DraftField) => {
    const id = `${uid}-${f.key}`;
    const locked = doc!.locked.includes(f.key);
    const value = form[f.key];
    const set = (v: FormValue) => setForm((x) => ({ ...x, [f.key]: v }));
    const error = errorOf(f.key);
    const hint = locked ? 'It holds what can only be edited in Sanity Studio.' : f.kind === 'date' ? 'Written YYYY-MM-DD.' : undefined;
    const common = {
      id,
      disabled: locked || readOnly,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error ? `${id}-e` : undefined
    };
    return (
      <div key={f.key} className="sdr-field" data-testid={`sanity-draft-field-${f.key}`}>
        {f.kind === 'boolean' ? (
          <div className="sdr-switch">
            <span id={`${id}-l`}>{f.label}</span>
            <Switch checked={value === true} onChange={set} labelledBy={`${id}-l`} id={id} disabled={locked || readOnly} />
          </div>
        ) : (
          <Field label={`${f.label}${f.required ? ' (needed to publish)' : ''}`} controlId={id} hint={hint}>
            {f.kind === 'paragraph' ? (
              <textarea {...common} className="input" rows={3} value={String(value ?? '')} onChange={(e) => set(e.target.value)} />
            ) : f.kind === 'enum' ? (
              <select {...common} className="input" value={String(value ?? '')} onChange={(e) => set(e.target.value)}>
                <option value="">None</option>
                {(f.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input
                {...common}
                className="input"
                inputMode={f.kind === 'number' ? 'decimal' : undefined}
                value={String(value ?? '')}
                onChange={(e) => set(e.target.value)}
              />
            )}
          </Field>
        )}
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
      {aside && (
        <>
          {' '}
          <button type="button" className="link-btn" onClick={() => (setForm((f) => ({ ...f, ...aside })), setAside(null))}>
            Put back your changes
          </button>
        </>
      )}
    </p>
  ) : null;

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
            onClick={() => (setShown(null), setNotice(null), setHistory(null), void list())}
          >
            All documents
          </button>
        )}
        <span className="badge" data-testid="sanity-draft-status">
          {draftStatus({ published: !!doc.revisions.published, draft: !!doc.revisions.draft })}
        </span>
      </div>
      {statusLine}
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
                <button type="button" className="sdr-row" onClick={() => void view(h)} disabled={busy !== null}>
                  <time dateTime={h.at} title={fullWhen(h.at)}>
                    {dayAndTime(h.at)}
                  </time>
                  <span className="sdr-quiet">{h.variant === 'draft' ? 'Draft' : 'Published'}</span>
                </button>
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
                      <dd>{viewing.details && Object.hasOwn(viewing.details, f.key) ? String(viewing.details[f.key]) : '—'}</dd>
                    </div>
                  ))}
                </dl>
                <button type="button" className="btn btn-sm" onClick={restore} disabled={readOnly || busy !== null}>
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
      busy={busy === 'save' || busy === 'publish' || busy === 'discard' || busy === 'unpublish'}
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
            <button
              type="button"
              className={`btn${dirty.length ? '' : ' btn-primary'}`}
              onClick={() => void publish()}
              disabled={readOnly || busy !== null || !doc.draft || dirty.length > 0}
              title={dirty.length ? 'Save the draft before publishing it.' : undefined}
              data-testid="sanity-draft-publish"
            >
              {busy === 'publish' ? 'Publishing…' : 'Publish'}
            </button>
          </>
        ) : (
          <>
            <div className="grow" />
            <button type="button" className="btn" onClick={() => void list()} disabled={busy !== null}>
              {busy === 'list' ? 'Reading…' : 'Read again'}
            </button>
            <button type="button" className="btn" onClick={onClose}>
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
