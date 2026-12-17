import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ImageIcon, ScanText } from 'lucide-react';
import { planAltText, type ContentField } from '@shared/find-content';
import { TEXT_LIMITS } from '@shared/text-limits';
import type { ProjectState } from '@shared/types';
import { commitOps, dismissToast, getState, setState, toastWithId, useStore } from '../store';
import { Modal, Segmented } from '../components/ui';
import { BlockedNote } from '../components/BlockedNote';
import { Picture, Thumb } from '../components/AssetPicture';
import { projectBlock } from '../lib/blocked';
import { copyEditing, copyGrant } from '../lib/copy-only';
import { guestBatchProblem, guestHold } from '../lib/find-guest';
import { viewRole } from '../lib/remote-session';
import { savePostIfOpen } from '../lib/post-draft';
import { isImeComposing } from '../lib/ime';
import { altGroups, altName, altPlace, altRows, type AltRow } from '../lib/alt-text-list';
import { openContentMatch } from './FindReplace';
import './AssetsPanel.css';
import './AltTextList.css';

type Filter = 'all' | 'missing';

/** The image being given new words: the words typed, and the row as it was when editing began. */
interface Editing {
  key: string;
  words: string;
  was: { words: string; assetId: string | null; file: string | null; revision: number };
}

/** The file an asset holds now: replacing a picture keeps its id and words, so the id alone doesn't say it is the same picture. */
function fileOf(state: ProjectState | undefined, assetId: string | null): string | null {
  return state && assetId && Object.hasOwn(state.assets.assets, assetId) ? (state.assets.assets[assetId].hash ?? null) : null;
}

/**
 * The review as it was left, for the same project opening: the dialog comes back to its filter, and after an image was
 * opened on its page (#5908), to that image, with any words being written and the descriptions saved along the way.
 */
let kept: {
  workspaceKey: string;
  filter: Filter;
  /** The image opened on its page. */
  at?: string;
  /** Whether the image opened had alt text then: one given words or made decorative on the page counts as done. */
  status?: AltRow['status'];
  /** The words being written then, which may be for another image than the one opened, or its untouched editor. */
  editing?: Editing | null;
  done?: string[];
  /** The notice offering the way back, taken down once the review is back. */
  toast?: number;
} | null = null;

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

/** What saving no words for an image with none says: the words planAltText asks for elsewhere. */
const EMPTY = 'Write what the picture shows, or use Show on page to mark it decorative.';

const stillMissing = (left: number) =>
  left
    ? `${left === 1 ? '1 image still has' : `${left} images still have`} no alt text.`
    : 'Every image has alt text or is marked decorative.';

/**
 * Alt text (#4143): every image the site shows, with its picture, where it is and what it says to a screen reader, or
 * that it is decorative or says nothing. The list narrows to the images with no alt text; an image's words are changed
 * here, one image at a time and one undoable step each, or its field opened in one click. An image whose words can't
 * be changed here says why.
 *
 * It is also one continuous review (#5908): an image being described is shown whole, beside its caption, the pictures
 * around it and its other uses; Save and next moves on to the next image with no alt text, leaving the one just saved
 * in place to check; and an image opened on its page offers the way back to the review as it was left.
 */
export function AltTextModal({ missing }: { missing?: boolean }) {
  const snap = useStore((s) => s.snapshot);
  const [workspace] = useState(() => snap?.workspaceKey);
  const [own] = useState(() => getState().modal);
  // Coming back from the page: the review as it was left there.
  const [back] = useState(() => (kept && kept.workspaceKey === workspace && kept.at ? kept : null));
  const role = useStore(viewRole);
  const grant = copyGrant(snap);
  const runStatus = useStore((s) => s.runStatus);
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const sameOpening = !!snap && snap.workspaceKey === workspace;
  const state = sameOpening ? snap.state : undefined;
  const [filter, setFilter] = useState<Filter>(() => (missing ? 'missing' : kept && kept.workspaceKey === workspace ? kept.filter : 'all'));
  const [editing, setEditing] = useState<Editing | null>(() => back?.editing ?? null);
  // The images described in this review: they stay in the list of those without alt text, saved, to be checked.
  // Back from the page, the image opened is among them: one finished there shows as done from the first render.
  const [done, setDone] = useState<ReadonlySet<string>>(
    () => new Set([...(back?.done ?? []), ...(back?.at && back.status === 'none' ? [back.at] : [])])
  );
  // The editor as it is now, for a save that waited on the writer.
  const editRef = useRef(editing);
  editRef.current = editing;
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  /** Words written for a picture that was replaced on the page while they waited, offered back rather than lost. */
  const [aside, setAside] = useState<{ key: string; name: string; words: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // An image being opened: an entry's waits for the writer to save the post open in it, and nothing else opens meanwhile.
  const [opening, setOpening] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  /**
   * The row to focus once the list shows the change just saved (the project at `revision` or later): its Edit, or when
   * the change took it out of the list, the next row's. Back from the page, the row that was opened.
   */
  const focusAfter = useRef<{ key: string; next: string | null; revision: number } | null>(
    back?.at && !back.editing ? { key: back.at, next: null, revision: 0 } : null
  );
  /**
   * After a save, once the project shows it: what to say, and after an image's first words, `from` is the image to
   * move on from, to the next one with none as the list stands then.
   */
  const openAfter = useRef<{ from: string | null; revision: number; saved: string } | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  /** The field to take focus back once a save it was waiting on is refused. */
  const focusField = useRef<string | null>(null);
  const summaryId = useId();
  const errorId = useId();
  const hintId = useId();

  // A live session's guest: what its role can't change is held, with why.
  const rows = useMemo(() => {
    if (!state) return [];
    const all = altRows(state, { wholeText: role === 'copy-editor' });
    if (!role || role === 'viewer') return all;
    return all.map((r) => {
      const hold = r.held ? undefined : guestHold(state, r.field, 'text', role, grant);
      return hold ? { ...r, held: hold } : r;
    });
  }, [state, role, grant]);
  const none = rows.filter((r) => r.status === 'none').length;
  const described = rows.filter((r) => done.has(r.key) && r.status === 'described').length;
  const madeDecorative = rows.filter((r) => done.has(r.key) && r.status === 'decorative').length;
  const groups = useMemo(() => altGroups(rows, filter === 'missing', done), [rows, filter, done]);
  const order = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const shown = order.length;
  // A copy editor changes words while the project is otherwise read-only; anyone else waits for it, or for the AI.
  const readOnly = snap?.readOnly && !copyEditing(snap) ? { reason: snap.readOnly.reason } : null;
  const block = projectBlock({ readOnly, aiBusy: snap?.aiBusy }, 'change alt text', runStatus);
  const editingRow = editing ? rows.find((r) => r.key === editing.key) : undefined;
  // Words typed and not saved: another image isn't opened over them.
  const dirty = !!editing && editing.words !== editing.was.words;
  /**
   * The next image to describe after `key`: the next one shown with no alt text, else the first before it. An image the
   * list no longer shows is placed where the site has it.
   */
  const nextAfter = (key: string): AltRow | null => {
    const list = order.some((r) => r.key === key) ? order : rows;
    const i = list.findIndex((r) => r.key === key);
    const later = [...list.slice(i + 1), ...list.slice(0, Math.max(i, 0))];
    return later.find((r) => r.key !== key && r.status === 'none' && !r.held && order.includes(r)) ?? null;
  };
  // Writing an image's first words moves on to the next image that has none; changing words already there doesn't.
  const next = editingRow?.status === 'none' ? nextAfter(editingRow.key) : null;
  /** An image as the review names it, with its page when that is not the page of the image being described. */
  const nameOf = (r: AltRow, from?: AltRow) =>
    `${altName(state, r)}${from && from.field.where !== r.field.where ? ` on ${r.field.where}` : ''}`;
  /** An image named in full, for a control's name: the name, the section and the page. */
  const fullName = (r: AltRow) => `${altName(state, r)} in ${r.field.section} on ${r.field.where}`;

  useEffect(() => {
    if (workspace) kept = { workspaceKey: workspace, filter };
  }, [workspace, filter]);
  // Back in the review, its way back is no longer offered.
  useEffect(() => {
    if (back?.toast !== undefined) dismissToast(back.toast);
  }, [back]);
  // Back from the page, the review takes in what was done there. Words being written come back only to the image they
  // were for, as it was: the same picture, still to be described here, not given words, made decorative or held on the
  // page meanwhile. The image opened, described or made decorative there, counts as done, and the review moves on.
  const checkedBack = useRef(false);
  useEffect(() => {
    if (checkedBack.current || !back?.at || !rows.length) return;
    checkedBack.current = true;
    const draft = back.editing;
    const drafted = draft ? rows.find((r) => r.key === draft.key) : undefined;
    const replaced =
      !!draft && !!drafted && (drafted.assetId !== draft.was.assetId || fileOf(snap?.state, drafted.assetId) !== draft.was.file);
    const keepDraft =
      !!draft && !!drafted && !replaced && drafted.words === draft.was.words && drafted.status !== 'decorative' && !drafted.held;
    if (draft && !keepDraft) {
      setEditing(null);
      // Words written for a picture replaced on the page are not shown beside the new one, nor lost: they are offered.
      if (replaced && drafted && draft.words.trim() && draft.words !== draft.was.words)
        setAside({ key: drafted.key, name: altName(state, drafted), words: draft.words });
    }
    const row = rows.find((r) => r.key === back.at);
    const finished = !!row && back.status === 'none' && row.status !== 'none';
    if (finished)
      setSaid(`${altName(state, row)} ${row.status === 'decorative' ? 'is marked decorative' : 'has alt text'}. ${stillMissing(none)}`);
    // Words still being written keep the keyboard.
    if (keepDraft) return;
    const then = finished ? nextAfter(row.key) : null;
    if (then && !block) edit(then);
    else if (finished) focusAfter.current = { key: row.key, next: null, revision: 0 };
    else if (draft) focusAfter.current = { key: draft.key, next: null, revision: 0 };
  }, [back, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // Escape anywhere in the dialog, while an image is being described, leaves the editor rather than the dialog (the next
  // Escape closes it), its Close button included; one ending a composition is the IME's.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const at = editRef.current;
      if (e.key !== 'Escape' || !at || e.isComposing || e.keyCode === 229) return;
      const dialog = listRef.current?.closest('.modal');
      // Focus that fell out of the dialog (onto the page behind it) still counts as in it, as the dialog treats it.
      // So does a notice's dismiss button, which the dialog's Tab order takes in after its own controls.
      const inside =
        e.target instanceof Element ? !!dialog?.contains(e.target) || !!e.target.closest('.toast-dismiss') : e.target === document;
      const fellOut = e.target === document.body;
      if (!dialog || !(inside || fellOut) || e.defaultPrevented) return;
      e.preventDefault();
      if (!busyRef.current) cancel(at.key);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // An image the editor was open for that the site no longer has (removed, the project closed) takes the editor with
  // it. One only the filter hides keeps its draft (#5726): it comes back with the row.
  useEffect(() => {
    if (editing && rows.length && !rows.some((r) => r.key === editing.key)) setEditing(null);
  }, [rows, editing]);
  const hiddenEdit = editing && !groups.some((g) => g.rows.some((r) => r.key === editing.key)) ? editing : null;
  // The image being described is kept in view, the whole card where it fits.
  useEffect(() => {
    if (!editing) return;
    listRef.current
      ?.querySelector(`[data-row="${CSS.escape(editing.key)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [editing?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // After a save, focus goes back to the row's Edit, or, when the row left the list, to the next row, or the filter.
  // After Save and next, the next image's editor opens once the list shows the save.
  useEffect(() => {
    const field = focusField.current;
    if (field && !busy) {
      focusField.current = null;
      document.getElementById(field)?.focus();
    }
    const then = openAfter.current;
    if (then && (snap?.revision ?? 0) >= then.revision) {
      openAfter.current = null;
      // The next image as the list stands now: one described or held meanwhile is passed over.
      const from = then.from ? rows.find((r) => r.key === then.from) : undefined;
      const row = then.from && !block ? nextAfter(then.from) : null;
      const left = rows.filter((r) => r.status === 'none').length;
      if (row) {
        edit(row);
        setSaid(`${then.saved} ${stillMissing(left)} Next is ${nameOf(row, from)}.`);
        return;
      }
      setSaid(`${then.saved} ${stillMissing(left)}`);
      // The last image described, the review is done: focus goes to closing it, not to editing what was just saved.
      if (then.from && !left) {
        focusAfter.current = null;
        listRef.current?.closest('.modal')?.querySelector<HTMLElement>('.modal-head .icon-btn')?.focus();
        return;
      }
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
  function edit(r: AltRow) {
    // A save's focus still to come is not taken from the field this opens.
    focusAfter.current = null;
    setError(null);
    setEditing({
      key: r.key,
      words: r.words,
      was: { words: r.words, assetId: r.assetId, file: fileOf(snap?.state, r.assetId), revision: snap?.revision ?? 0 }
    });
  }
  const cancel = (key: string) => {
    setEditing(null);
    setError(null);
    focusAfter.current = { key, next: null, revision: 0 };
  };
  const open = (r: AltRow) => {
    if (busy || opening || !workspace) return;
    // The review as it is, for coming back to: the filter, this image, the words being written, what was saved.
    // Only words actually written are kept: an editor opened and left untouched gives way to the image opened.
    // Words actually written are kept, and so is the editor of the image opened itself; another, untouched, is not.
    const now = editRef.current;
    const written = !!now && now.words !== now.was.words;
    const draft = now && (written || now.key === r.key) ? now : null;
    const keptAt = written ? (rows.find((x) => x.key === now!.key) ?? r) : r;
    const leaving = { workspaceKey: workspace, filter, at: r.key, status: r.status, editing: draft, done: [...done] };
    const offerBack = () => {
      const toast = toastWithId(
        `The alt text review is kept at ${altName(state, keptAt)}${written ? ', with your words' : ''}.`,
        'info',
        {
          label: 'Back to alt text',
          run: () => setState({ modal: { kind: 'alt-text', missing: leaving.filter === 'missing' } }),
          opening: workspace
        },
        true
      );
      kept = { ...leaving, toast };
    };
    const went = openContentMatch(opensAt(r));
    // An image that couldn't be opened leaves the dialog as it is, saying why; one that was offers the way back.
    if (!went) {
      if (getState().modal !== own) offerBack();
      return;
    }
    setOpening(true);
    void went.then((ok) => ok && getState().modal !== own && offerBack()).finally(() => setOpening(false));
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
      const row = altRows(now.state, { wholeText: role === 'copy-editor' }).find((r) => r.key === at.key);
      if (!row) return setError('That image is no longer on the site.');
      // Checked against the image as the editor opened on it: one changed since is shown again before anything is saved.
      // A picture in a post's text is known by its place among the text's pictures, which an edit there can move.
      const moved =
        row.words !== at.was.words ||
        row.assetId !== at.was.assetId ||
        fileOf(now.state, row.assetId) !== at.was.file ||
        (row.field.entry?.field === 'pictureAlt' && now.revision !== at.was.revision);
      if (moved) {
        // Words written for a picture since changed (or another picture now in its place) are not saved on it unseen:
        // the field shows it as it is now. A picture in a post's text that only may have moved keeps what was typed.
        const same = row.words === at.was.words && row.assetId === at.was.assetId && fileOf(now.state, row.assetId) === at.was.file;
        const was = { words: row.words, assetId: row.assetId, file: fileOf(now.state, row.assetId), revision: now.revision };
        // Unless the editor was left meanwhile (the filter changed): it isn't opened again.
        if (getState().modal !== own || editRef.current?.key !== at.key) return;
        setEditing({ ...at, words: same ? at.words : row.words, was });
        return setError(
          same
            ? 'The post changed while you were editing. Check this is still the picture, then save again.'
            : 'This image changed while you were editing, so its words are shown as they are now. Change them, then save again.'
        );
      }
      // Saving no words for an image that has none says what it needs, in this dialog's words, rather than closing as if
      // it were done.
      if (row.status === 'none' && !at.words.trim()) return setError(EMPTY);
      const plan = planAltText(now.state, row.field, at.words);
      if (plan.error) return setError(plan.error);
      if (!plan.operations.length) {
        focusField.current = null;
        return cancel(at.key);
      }
      const refused = guestBatchProblem(now.state, plan, role, grant);
      if (refused) return setError(refused);
      const where = `${altName(now.state, row)} on ${row.field.where}`;
      const done_ = await commitOps(plan.operations, `Change the alt text of ${where}`, undefined, now.revision);
      if (getState().snapshot?.workspaceKey !== workspace) return;
      if (!done_) return setError('The alt text could not be saved. Try again.');
      focusField.current = null;
      if (row.status === 'none') setDone((d) => new Set(d).add(at.key));
      setEditing(null);
      setError(null);
      setSaid('');
      // Focus goes back to the row (or the next, in case the change takes this one out of the list), unless the next
      // image to describe opens instead: an image's first words move on to the next with none.
      const keys = order.map((r) => r.key);
      focusAfter.current = {
        key: at.key,
        next: keys[keys.indexOf(at.key) + 1] ?? keys[keys.indexOf(at.key) - 1] ?? null,
        revision: done_.revision
      };
      openAfter.current = {
        from: row.status === 'none' ? at.key : null,
        revision: done_.revision,
        saved: `Saved the alt text of ${where}.`
      };
    } finally {
      setBusy(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Alt text is one line: Enter saves (and moves on), and Shift+Enter adds no line either.
    if (e.key === 'Enter' && !isImeComposing(e)) {
      e.preventDefault();
      if (!e.shiftKey) void save();
    }
  };
  const choose = (v: Filter) => {
    // Not while a save is in flight: its refusal is shown in the editor, which the filter could hide.
    if (busy) return;
    setFilter(v);
    setSaid('');
  };

  // What this review has done, the two outcomes kept apart: a picture marked decorative was not described.
  const thisReview = [described ? `${described} described` : '', madeDecorative ? `${madeDecorative} marked decorative` : '']
    .filter(Boolean)
    .join(' and ')
    .concat(described || madeDecorative ? ' in this review' : '');
  const summary = !state
    ? 'This project is no longer open.'
    : !rows.length
      ? 'The site shows no images yet.'
      : filter === 'missing'
        ? none
          ? `${thisReview ? `${thisReview}. ` : ''}${none === 1 ? '1 image has' : `${none} images have`} no alt text, so a screen reader can't say what ${none === 1 ? 'it shows' : 'they show'}.`
          : `Every image has alt text or is marked decorative${thisReview ? `. ${thisReview}` : ''}.`
        : `${rows.length === 1 ? '1 image' : `${rows.length} images`} on the site, and what each says to a screen reader.`;

  /** The image being described, shown whole beside what the page says about it and the words being written. */
  const writing = (r: AltRow, ed: Editing) => {
    if (!state) return null;
    const asset = r.assetId && Object.hasOwn(state.assets.assets, r.assetId) ? state.assets.assets[r.assetId] : null;
    const place = altPlace(state, r, rows);
    const inputId = `alt-list-${r.key}`;
    const at = place.neighbours.findIndex((n) => n.key === r.key);
    // A large gallery shows the pictures either side of this one, its place among all of them said in words.
    const from = Math.max(0, Math.min(at - 3, place.neighbours.length - 7));
    const nearby = place.neighbours.slice(from, from + 7);
    const nextName = next ? nameOf(next, r) : null;
    return (
      <div className="alt-write">
        <figure className="alt-write-figure">
          <div
            className={`alt-write-frame${asset?.width && asset.height ? ' sized' : ''}`}
            // The picture's shape is known before it loads, so the card doesn't grow under the reader.
            style={
              asset?.width && asset.height
                ? ({ aspectRatio: `${asset.width} / ${asset.height}`, '--alt-ar': asset.width / asset.height } as CSSProperties)
                : undefined
            }
          >
            {asset ? <Picture a={asset} devUrl={devUrl} maxHeight={480} /> : <ImageIcon className="asset-noimg" aria-hidden="true" />}
          </div>
          {place.caption && place.caption !== place.name && (
            <figcaption id={`${inputId}-caption`} className="alt-write-caption">
              <span className="alt-write-key">Beside it on the page</span>
              <span>{place.caption}</span>
            </figcaption>
          )}
        </figure>
        <div className="alt-write-side">
          <div className="alt-write-title">
            <span className="alt-list-name">
              {place.name} {/* Its name is the caption visitors read under it: said once, with where it is seen. */}
              {place.caption === place.name && <span className="badge">Its caption on the page</span>}
            </span>
            <span className="alt-list-where">
              {place.heading ? `${r.field.section} “${place.heading}”` : r.field.section} on {r.field.where}
            </span>
          </div>
          {place.neighbours.length > 1 && (
            <div className="alt-write-strip">
              <ol aria-hidden="true">
                {nearby.map((n) => {
                  const a = n.assetId && Object.hasOwn(state.assets.assets, n.assetId) ? state.assets.assets[n.assetId] : null;
                  return (
                    <li key={n.key} data-current={n.key === r.key || undefined} data-status={n.status}>
                      <Thumb a={a} devUrl={devUrl} />
                    </li>
                  );
                })}
              </ol>
              <span className="alt-write-key">
                {at + 1} of {place.neighbours.length} in this section
              </span>
            </div>
          )}
          {place.others.map((o) => (
            <p key={o.key} id={`${inputId}-also-${o.key}`} className="alt-write-also">
              The same picture is on {o.field.where} as {altName(state, o)}
              {o.status === 'described' ? (
                <>
                  , where it says <q>{o.words}</q>{' '}
                  {ed.words.trim() !== o.words && (
                    <button
                      type="button"
                      className="link-btn"
                      disabled={busy}
                      onClick={() => {
                        // The words are copied to be checked, and the field keeps the keyboard: nothing is saved yet.
                        setEditing({ ...ed, words: o.words });
                        setError(null);
                        requestAnimationFrame(() => document.getElementById(inputId)?.focus());
                      }}
                    >
                      Use the same words
                    </button>
                  )}
                </>
              ) : o.status === 'decorative' ? (
                ', where it is decorative.'
              ) : (
                ', with no alt text yet.'
              )}
            </p>
          ))}
          <label className="alt-write-label" htmlFor={inputId}>
            Alt text<span className="sr-only">{` of ${place.name} on ${r.field.where}`}</span>
          </label>
          <textarea
            id={inputId}
            className="input"
            rows={3}
            autoFocus
            placeholder="What the image shows"
            maxLength={TEXT_LIMITS.imageAlt}
            value={ed.words}
            readOnly={busy}
            aria-invalid={!!error || undefined}
            // What the page already says about it is read with the field, as it is seen beside it.
            aria-describedby={[
              error ? errorId : '',
              place.caption && place.caption !== place.name ? `${inputId}-caption` : '',
              ...place.others.map((o) => `${inputId}-also-${o.key}`),
              hintId
            ]
              .filter(Boolean)
              .join(' ')}
            onChange={(e) => {
              setEditing({ ...ed, words: e.target.value.replace(/\s*\n\s*/g, ' ') });
              setError(null);
            }}
            onKeyDown={onKeyDown}
          />
          <div className="alt-write-meta">
            <span id={hintId}>{next ? 'Enter to save and go to the next image, Esc to cancel' : 'Enter to save, Esc to cancel'}</span>
            <span className="alt-write-count" aria-hidden="true">
              {ed.words.length} / {TEXT_LIMITS.imageAlt}
            </span>
          </div>
          {error && (
            <p id={errorId} className="alt-list-error" role="alert">
              {error}
            </p>
          )}
          <div className="alt-write-actions">
            <button className="btn btn-sm btn-primary" disabled={busy || !!block} onClick={() => void save()}>
              {next ? 'Save and next' : 'Save'}
            </button>
            <button className="btn btn-sm" disabled={busy} onClick={() => cancel(r.key)}>
              Cancel
            </button>
            <button className="btn btn-sm alt-write-open" disabled={busy || opening} onClick={() => open(r)}>
              Show on page
            </button>
          </div>
          {nextName && <p className="alt-write-next">Next is {nextName}.</p>}
        </div>
      </div>
    );
  };

  return (
    <Modal title="Alt text" icon={<ScanText />} wide onClose={close} busy={busy} describedBy={summaryId} dismissOnBackdrop={!dirty}>
      <div className="alt-list">
        <div className="alt-list-head">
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
        </div>
        {block && <BlockedNote block={block} />}
        {aside && (
          <p className="alt-list-summary alt-list-aside" role="status">
            The picture in {aside.name} was replaced on the page, so the words you wrote for the last one were set aside:{' '}
            <q>{aside.words}</q>{' '}
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={() => {
                const row = rows.find((x) => x.key === aside.key);
                setAside(null);
                if (!row) return;
                // Put back on purpose, beside the new picture, to be read against it before saving.
                edit(row);
                setEditing((e) => (e && e.key === row.key ? { ...e, words: aside.words } : e));
              }}
            >
              Use them for the new picture
            </button>
          </p>
        )}
        {hiddenEdit && (
          <p className="alt-list-summary" role="status">
            An edit is open on an image this filter hides.{' '}
            <button className="btn btn-sm" onClick={() => choose('all')}>
              Show all images
            </button>
          </p>
        )}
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
                  const saved = done.has(r.key) && r.status !== 'none';
                  if (open_ && editing)
                    return (
                      <li key={r.key} className="alt-list-row writing" data-row={r.key} data-status={r.status}>
                        {writing(r, editing)}
                      </li>
                    );
                  return (
                    <li key={r.key} className="alt-list-row" data-row={r.key} data-status={r.status} data-saved={saved || undefined}>
                      <Thumb a={asset} devUrl={devUrl} />
                      <div className="alt-list-main">
                        <span className="alt-list-title">
                          <span className="alt-list-name">{altName(state, r)}</span>
                          <span className="alt-list-where">{r.field.section}</span>
                          {saved && <span className="badge green">Saved</span>}
                        </span>
                        {r.status === 'described' ? (
                          <q className="alt-list-words">{r.words}</q>
                        ) : (
                          <span className="alt-list-state">{r.status === 'decorative' ? 'Decorative' : 'No alt text'}</span>
                        )}
                        {r.status === 'decorative' && <span className="alt-list-note">A screen reader passes over it.</span>}
                        {r.held && r.status !== 'decorative' && <span className="alt-list-note">{r.held}</span>}
                      </div>
                      <div className="alt-list-actions">
                        {!r.held && r.status !== 'decorative' && (
                          <button
                            className="btn btn-sm"
                            disabled={busy || opening || !!block || dirty}
                            aria-label={`Edit the alt text of ${fullName(r)}`}
                            onClick={() => edit(r)}
                          >
                            Edit
                          </button>
                        )}
                        <button
                          className="btn btn-sm"
                          disabled={busy || opening}
                          aria-label={`Show on page, ${fullName(r)}`}
                          onClick={() => open(r)}
                        >
                          Show on page
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        {state && filter === 'missing' && !shown && rows.length > 0 && !hiddenEdit && (
          <button className="btn btn-sm" onClick={() => choose('all')}>
            Show all images
          </button>
        )}
      </div>
    </Modal>
  );
}
