import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ScanText } from 'lucide-react';
import { planAltText, type ContentField } from '@shared/find-content';
import { TEXT_LIMITS } from '@shared/text-limits';
import { commitOps, getState, setState, useStore } from '../store';
import { Modal, Segmented } from '../components/ui';
import { BlockedNote } from '../components/BlockedNote';
import { Thumb } from '../components/AssetPicture';
import { projectBlock } from '../lib/blocked';
import { copyEditing, copyGrant } from '../lib/copy-only';
import { guestBatchProblem, guestHold } from '../lib/find-guest';
import { shellRole } from '../lib/remote-session';
import { savePostIfOpen } from '../lib/post-draft';
import { isImeComposing } from '../lib/ime';
import { altGroups, altRows, type AltRow } from '../lib/alt-text-list';
import { openContentMatch } from './FindReplace';
import './AssetsPanel.css';
import './AltTextList.css';

type Filter = 'all' | 'missing';

/** The image being given new words: the words typed, and the row as it was when editing began. */
interface Editing {
  key: string;
  words: string;
  was: { words: string; assetId: string | null; revision: number };
}

/** The filter the list was left on, for the same project opening: the dialog comes back to it. */
let kept: { workspaceKey: string; filter: Filter } | null = null;

/**
 * Where a row opens: at its alt text, or for a decorative image, whose words are hidden, at the image itself, where
 * Decorative is turned off. A gallery's photo or a list row's picture opens at the entry's field.
 */
function opensAt(r: AltRow): ContentField {
  if (r.field.alt?.item !== undefined) {
    const { alt: _alt, ...rest } = r.field;
    return rest;
  }
  const dest = r.field.destination;
  if (r.status !== 'decorative' || dest?.kind !== 'prop') return r.field;
  const { control: _control, ...rest } = dest;
  return { ...r.field, destination: rest };
}

/**
 * Alt text (#4143): every image the site shows, with its picture, where it is and what it says to a screen reader, or
 * that it is decorative or says nothing. The list narrows to the images with no alt text; an image's words are changed
 * here, one image at a time and one undoable step each, or its field opened in one click. An image whose words can't
 * be changed here says why.
 */
export function AltTextModal({ missing }: { missing?: boolean }) {
  const snap = useStore((s) => s.snapshot);
  const [workspace] = useState(() => snap?.workspaceKey);
  const [own] = useState(() => getState().modal);
  const role = useStore(shellRole);
  const grant = copyGrant(snap);
  const runStatus = useStore((s) => s.runStatus);
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const sameOpening = !!snap && snap.workspaceKey === workspace;
  const state = sameOpening ? snap.state : undefined;
  const [filter, setFilter] = useState<Filter>(() => (missing ? 'missing' : kept && kept.workspaceKey === workspace ? kept.filter : 'all'));
  const [editing, setEditing] = useState<Editing | null>(null);
  // The editor as it is now, for a save that waited on the writer.
  const editRef = useRef(editing);
  editRef.current = editing;
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  // An image being opened: an entry's waits for the writer to save the post open in it, and nothing else opens meanwhile.
  const [opening, setOpening] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  /**
   * The row to focus once the list shows the change just saved (the project at `revision` or later): its Edit, or when
   * the change took it out of the list, the next row's.
   */
  const focusAfter = useRef<{ key: string; next: string | null; revision: number } | null>(null);
  /** The field to take focus back once a save it was waiting on is refused. */
  const focusField = useRef<string | null>(null);
  const summaryId = useId();
  const errorId = useId();

  // A live session's guest: what its role can't change is held, with why.
  const rows = useMemo(() => {
    if (!state) return [];
    const all = altRows(state);
    if (!role || role === 'viewer') return all;
    return all.map((r) => {
      const hold = r.held ? undefined : guestHold(state, r.field, 'text', role, grant);
      return hold ? { ...r, held: hold } : r;
    });
  }, [state, role, grant]);
  const none = rows.filter((r) => r.status === 'none').length;
  const groups = useMemo(() => altGroups(rows, filter === 'missing'), [rows, filter]);
  const shown = groups.reduce((n, g) => n + g.rows.length, 0);
  // A copy editor changes words while the project is otherwise read-only; anyone else waits for it, or for the AI.
  const readOnly = snap?.readOnly && !copyEditing(snap) ? { reason: snap.readOnly.reason } : null;
  const block = projectBlock({ readOnly, aiBusy: snap?.aiBusy }, 'change alt text', runStatus);

  useEffect(() => {
    if (workspace) kept = { workspaceKey: workspace, filter };
  }, [workspace, filter]);
  // An image the editor was open for that has gone (removed, or the project closed) takes the editor with it.
  useEffect(() => {
    if (editing && !rows.some((r) => r.key === editing.key)) setEditing(null);
  }, [rows, editing]);
  // After a save, focus goes back to the row's Edit, or, when the row left the list, to the next row, or the filter.
  useEffect(() => {
    const field = focusField.current;
    if (field && !busy) {
      focusField.current = null;
      document.getElementById(field)?.focus();
    }
    const at = focusAfter.current;
    if (!at || (snap?.revision ?? 0) < at.revision) return;
    focusAfter.current = null;
    const list = listRef.current;
    const button = (key: string | null) =>
      key ? list?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"] button:not([disabled])`) : null;
    (button(at.key) ?? button(at.next) ?? filterRef.current?.querySelector<HTMLElement>('[aria-checked="true"]'))?.focus();
  });

  const close = () => {
    if (getState().modal === own) setState({ modal: null });
  };
  const edit = (r: AltRow) => {
    // A save's focus still to come is not taken from the field this opens.
    focusAfter.current = null;
    setError(null);
    setSaid('');
    setEditing({ key: r.key, words: r.words, was: { words: r.words, assetId: r.assetId, revision: snap?.revision ?? 0 } });
  };
  const cancel = (key: string) => {
    setEditing(null);
    setError(null);
    focusAfter.current = { key, next: null, revision: 0 };
  };
  const open = (r: AltRow) => {
    if (busy || opening) return;
    const went = openContentMatch(opensAt(r));
    if (!went) return;
    setOpening(true);
    void went.finally(() => setOpening(false));
  };

  const save = async () => {
    if (!editing || busy || block) return;
    const at = editing;
    // Refused, the field takes focus back once it can be typed in again.
    focusField.current = `alt-list-${at.key}`;
    // A post open in the writer is saved first, so its words and this change don't overtake each other.
    const before = getState().snapshot;
    const entry = before && rows.find((r) => r.key === at.key)?.field.entry;
    setBusy(true);
    try {
      if (entry && !(await savePostIfOpen({ collectionId: entry.collectionId, entryId: entry.entryId }).catch(() => false)))
        return setError('The post open in the writer could not be saved, so this was not changed. Try again.');
      const now = getState().snapshot;
      if (!now || now.workspaceKey !== workspace) return;
      const row = altRows(now.state).find((r) => r.key === at.key);
      if (!row) return setError('That image is no longer on the site.');
      // Checked against the image as the editor opened on it: one changed since is shown again before anything is saved.
      // A picture in a post's text is known by its place among the text's pictures, which an edit there can move.
      const moved =
        row.words !== at.was.words ||
        row.assetId !== at.was.assetId ||
        (row.field.entry?.field === 'pictureAlt' && now.revision !== at.was.revision);
      if (moved) {
        // Words written for a picture since changed (or another picture now in its place) are not saved on it unseen:
        // the field shows it as it is now. A picture in a post's text that only may have moved keeps what was typed.
        const same = row.words === at.was.words && row.assetId === at.was.assetId;
        const was = { words: row.words, assetId: row.assetId, revision: now.revision };
        // Unless the editor was left meanwhile (the filter changed): it isn't opened again.
        if (getState().modal !== own || editRef.current?.key !== at.key) return;
        setEditing({ ...at, words: same ? at.words : row.words, was });
        return setError(
          same
            ? 'The post changed while you were editing. Check this is still the picture, then save again.'
            : 'This image changed while you were editing, so its words are shown as they are now. Change them, then save again.'
        );
      }
      const plan = planAltText(now.state, row.field, at.words);
      if (plan.error) return setError(plan.error);
      if (!plan.operations.length) {
        focusField.current = null;
        return cancel(at.key);
      }
      const refused = guestBatchProblem(now.state, plan, role, grant);
      if (refused) return setError(refused);
      const where = `${row.label} on ${row.field.where}`;
      const done = await commitOps(plan.operations, `Change the alt text of ${where}`, undefined, now.revision);
      if (getState().snapshot?.workspaceKey !== workspace) return;
      if (!done) return setError('The alt text could not be saved. Try again.');
      // The row after this one, in case the change takes this one out of the list.
      const order = groups.flatMap((g) => g.rows.map((r) => r.key));
      focusField.current = null;
      focusAfter.current = {
        key: at.key,
        next: order[order.indexOf(at.key) + 1] ?? order[order.indexOf(at.key) - 1] ?? null,
        revision: done.revision
      };
      setEditing(null);
      setError(null);
      setSaid(`Saved the alt text of ${where}.`);
    } finally {
      setBusy(false);
    }
  };
  // Escape, in the field or on its buttons, leaves the editor, not the dialog; one ending a composition is the IME's.
  const onEditorKeyDown = (e: KeyboardEvent<HTMLDivElement>, key: string) => {
    if (e.key !== 'Escape' || isImeComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!busy) cancel(key);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Alt text is one line: Enter saves.
    if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
      e.preventDefault();
      void save();
    }
  };
  const choose = (v: Filter) => {
    setFilter(v);
    setSaid('');
    // An image being given words that the filter hides leaves its editor.
    if (editing && v === 'missing' && rows.find((r) => r.key === editing.key)?.status !== 'none') {
      setEditing(null);
      setError(null);
    }
  };

  const summary = !state
    ? 'This project is no longer open.'
    : !rows.length
      ? 'The site shows no images yet.'
      : filter === 'missing'
        ? none
          ? `${none === 1 ? '1 image has' : `${none} images have`} no alt text, so a screen reader names nothing for ${none === 1 ? 'it' : 'them'}.`
          : 'Every image has alt text or is marked decorative.'
        : `${rows.length === 1 ? '1 image' : `${rows.length} images`} on the site, and what each says to a screen reader.`;

  return (
    <Modal title="Alt text" icon={<ScanText />} wide onClose={close} busy={busy} describedBy={summaryId}>
      <div className="alt-list">
        {state && rows.length > 0 && (
          <div ref={filterRef}>
            <Segmented
              radio
              label="Show images"
              value={filter}
              onChange={choose}
              options={[
                {
                  value: 'all' as const,
                  label: (
                    <>
                      All images <span className="alt-list-count">{rows.length}</span>
                    </>
                  )
                },
                {
                  value: 'missing' as const,
                  label: (
                    <>
                      No alt text <span className="alt-list-count">{none}</span>
                    </>
                  )
                }
              ]}
            />
          </div>
        )}
        <p id={summaryId} className="alt-list-summary">
          {summary}
        </p>
        {block && <BlockedNote block={block} />}
        <p className="sr-only" role="status">
          {said}
        </p>
        <div ref={listRef} className="alt-list-groups">
          {groups.map((g) => (
            <section key={g.key} className="alt-list-group" aria-label={g.where}>
              <h3>
                {g.where} <span className="alt-list-reach">{g.reach}</span>
              </h3>
              <ul>
                {g.rows.map((r) => {
                  const asset = state && r.assetId && Object.hasOwn(state.assets.assets, r.assetId) ? state.assets.assets[r.assetId] : null;
                  const open_ = editing?.key === r.key;
                  const inputId = `alt-list-${r.key}`;
                  return (
                    <li key={r.key} className="alt-list-row" data-row={r.key} data-status={r.status}>
                      <Thumb a={asset} devUrl={devUrl} />
                      <div className="alt-list-main">
                        <span className="alt-list-label">{r.label}</span>
                        {open_ ? (
                          <div className="alt-list-edit" onKeyDown={(e) => onEditorKeyDown(e, r.key)}>
                            <label className="sr-only" htmlFor={inputId}>
                              Alt text of {r.label} on {r.field.where}
                            </label>
                            <textarea
                              id={inputId}
                              className="input"
                              rows={2}
                              autoFocus
                              maxLength={TEXT_LIMITS.imageAlt}
                              value={editing.words}
                              readOnly={busy}
                              aria-invalid={!!error || undefined}
                              aria-describedby={error ? errorId : undefined}
                              onChange={(e) => {
                                setEditing({ ...editing, words: e.target.value.replace(/\s*\n\s*/g, ' ') });
                                setError(null);
                              }}
                              onKeyDown={onKeyDown}
                            />
                            {error && (
                              <p id={errorId} className="alt-list-error" role="alert">
                                {error}
                              </p>
                            )}
                            <div className="alt-list-actions">
                              <button className="btn btn-sm btn-primary" disabled={busy || !!block} onClick={() => void save()}>
                                Save
                              </button>
                              <button className="btn btn-sm" disabled={busy} onClick={() => cancel(r.key)}>
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {r.status === 'described' ? (
                              <q className="alt-list-words">{r.words}</q>
                            ) : (
                              <span className="alt-list-state">{r.status === 'decorative' ? 'Decorative' : 'No alt text'}</span>
                            )}
                            {r.status === 'decorative' && <span className="alt-list-note">A screen reader passes over it.</span>}
                            {r.held && r.status !== 'decorative' && <span className="alt-list-note">{r.held}</span>}
                          </>
                        )}
                      </div>
                      {!open_ && (
                        <div className="alt-list-actions">
                          {!r.held && r.status !== 'decorative' && (
                            <button
                              className="btn btn-sm"
                              disabled={busy || opening || !!block || !!editing}
                              aria-label={`Edit the alt text of ${r.label} on ${r.field.where}`}
                              onClick={() => edit(r)}
                            >
                              Edit
                            </button>
                          )}
                          <button
                            className="btn btn-sm"
                            disabled={busy || opening}
                            aria-label={`Open ${r.label} on ${r.field.where}`}
                            onClick={() => open(r)}
                          >
                            Open
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        {state && filter === 'missing' && !shown && rows.length > 0 && (
          <button className="btn btn-sm" onClick={() => choose('all')}>
            Show all images
          </button>
        )}
      </div>
    </Modal>
  );
}
