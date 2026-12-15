import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Archive, Check, FolderOpen, X } from 'lucide-react';
import type { FileText as FileContent, SavedCopy } from '@shared/api';
import { Tooltip } from '../../components/Tooltip';
import { api, toast } from '../../store';
import type { ProjectState } from '@shared/types';
import { savedCopyDay, savedCopyLabel } from '../../lib/conflict-versions';
import { DisclosureMark, Spinner } from '../../components/ui';
import { conflictSubject, VersionText } from './conflicts';
import { HealthGroup, HealthRow, CopyButton } from './parts';

export function SavedCopies({
  copies,
  state,
  dir,
  readOnly
}: {
  copies: SavedCopy[];
  state: ProjectState;
  dir: string;
  readOnly: boolean;
}) {
  // Taken off in this dialog: `focus` when the focus was on the row as it went, so Undo carries it on.
  const [taken, setTaken] = useState<Array<{ copy: SavedCopy; focus: boolean }>>([]);
  // Put back by Undo: that row takes the focus Undo had.
  const [back, setBack] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  // Said afresh each time, even when the words are the same as the last: the region is emptied first.
  const say = (text: string) => {
    setSaid('');
    requestAnimationFrame(() => setSaid(text));
  };
  const shownTaken = taken.filter((t) => !copies.some((c) => c.id === t.copy.id));
  if (!copies.length && !shownTaken.length) return null;
  const now = Date.now();
  const days: Array<{ day: string; copies: SavedCopy[] }> = [];
  for (const c of [...copies, ...shownTaken.map((t) => t.copy)].sort((a, b) => b.savedAt - a.savedAt)) {
    const day = savedCopyDay(c.savedAt, now);
    const last = days[days.length - 1];
    if (last?.day === day) last.copies.push(c);
    else days.push({ day, copies: [c] });
  }
  return (
    <HealthGroup
      title="Saved copies"
      count={copies.length}
      tone="quiet"
      anchor="saved"
      note={`The versions not used when a file was changed in two places, and documents found missing from the project folder. Saved files stay in this project’s recovery folder${readOnly ? '.' : ', even after you take them off this list.'}`}
      // Outside the list: what Remove and Undo did is said, not listed.
      after={
        <span className="sr-only" role="status">
          {said}
        </span>
      }
    >
      {days.map((d) => (
        <li key={d.day} className="health-place saved-day">
          <h4>{d.day}</h4>
          <ul>
            {d.copies.map((c) => {
              const t = shownTaken.find((x) => x.copy === c);
              return t ? (
                <TakenCopyRow
                  key={c.id}
                  copy={c}
                  state={state}
                  dir={dir}
                  focus={t.focus}
                  readOnly={readOnly}
                  // Asked for before the answer: the list can put the copy back first, and its row takes the focus then.
                  onUndoing={(hadFocus) => setBack(hadFocus ? c.id : null)}
                  onUndone={(ok) => {
                    if (!ok) return setBack(null);
                    setTaken((list) => list.filter((x) => x.copy.id !== c.id));
                    say(`${conflictSubject(state, c.path)}, ${whichInSentence(c)}, is back on the list.`);
                  }}
                />
              ) : (
                <SavedCopyRow
                  key={c.id}
                  copy={c}
                  state={state}
                  dir={dir}
                  readOnly={readOnly}
                  autoFocus={back === c.id}
                  // Taken before the answer: the list can drop the copy first, and its Undo row takes its place (and the
                  // focus) as it goes, with no moment between them.
                  onTaking={(focus) => {
                    // A focus hand-off asked for by an earlier Undo of this copy is spent.
                    setBack(null);
                    setTaken((list) => [...list.filter((x) => x.copy.id !== c.id), { copy: c, focus }]);
                  }}
                  onTaken={(ok) =>
                    ok
                      ? say(`${conflictSubject(state, c.path)}, ${whichInSentence(c)}, is off the list.`)
                      : setTaken((list) => list.filter((x) => x.copy.id !== c.id))
                  }
                />
              );
            })}
          </ul>
        </li>
      ))}
    </HealthGroup>
  );
}

/** A saved copy's source in the middle of a sentence: "the file as edited outside SiteOrigin Studio". */
const whichInSentence = (c: SavedCopy) => savedCopyLabel(c).replace(/^The /, 'the ');

/**
 * A copy just taken off the list, said in its place with Undo. Undo takes the focus when the row had it as it went,
 * and an Undo that fails stays, with why, to try again.
 */
function TakenCopyRow({
  copy: c,
  state,
  dir,
  focus,
  readOnly,
  onUndoing,
  onUndone
}: {
  copy: SavedCopy;
  state: ProjectState;
  dir: string;
  focus: boolean;
  readOnly: boolean;
  onUndoing: (hadFocus: boolean) => void;
  onUndone: (ok: boolean) => void;
}) {
  const [undoing, setUndoing] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  // Carries on the focus its row had as it went, unless the focus has gone somewhere else meanwhile.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (focus && (!active || active === document.body || active.classList.contains('health-summary'))) undoRef.current?.focus();
  }, [focus]);
  const textId = useId();
  const undo = async () => {
    if (undoing) return;
    // Asked before the list changes: the row put back can replace this one before the answer arrives.
    onUndoing(document.activeElement === undoRef.current);
    setUndoing(true);
    setFailed(null);
    const r = await api.project.restoreSavedCopy(c.id).catch((e: Error) => ({ ok: false, message: e.message }));
    setUndoing(false);
    onUndone(r.ok);
    if (!r.ok) setFailed(r.message ?? 'That saved copy couldn’t be put back on the list.');
  };
  const time = new Date(c.savedAt).toLocaleTimeString(undefined, { timeStyle: 'short' });
  return (
    <HealthRow
      tone="quiet"
      icon={<Check />}
      actions={
        <>
          {/* Read-only since (another copy of the app took the project): nothing can be written, so no Undo. */}
          {!readOnly && (
            <button
              ref={undoRef}
              className={`btn btn-sm${undoing ? ' running' : ''}`}
              aria-disabled={undoing || undefined}
              aria-describedby={textId}
              onClick={() => void undo()}
            >
              {undoing && <Spinner decorative />}
              {undoing ? 'Putting back…' : failed ? 'Try Undo again' : 'Undo'}
            </button>
          )}
          {/* The row says its file is still in the recovery folder: the way there stays. */}
          {!c.removed && (
            <button className="btn btn-sm btn-ghost" aria-describedby={textId} onClick={() => void api.projects.reveal(`${dir}/${c.file}`)}>
              <FolderOpen aria-hidden="true" />
              Show in folder
            </button>
          )}
        </>
      }
      details={
        failed ? (
          <p className="health-hint health-refused" role="alert">
            {failed}
          </p>
        ) : undefined
      }
    >
      <span className="saved-taken" id={textId}>
        <strong>{conflictSubject(state, c.path)}</strong>, {whichInSentence(c)} ({time}), is off the list.
        {!c.removed && ' Its file is still in the recovery folder.'}
        {readOnly && ' It can be put back once the project is editable.'}
      </span>
    </HealthRow>
  );
}

function SavedCopyRow({
  copy: c,
  state,
  dir,
  readOnly,
  autoFocus,
  onTaking,
  onTaken
}: {
  copy: SavedCopy;
  state: ProjectState;
  dir: string;
  readOnly: boolean;
  autoFocus: boolean;
  onTaking: (focus: boolean) => void;
  onTaken: (ok: boolean) => void;
}) {
  const [content, setContent] = useState<FileContent | 'loading' | null>(null);
  const [removing, setRemoving] = useState(false);
  const asked = useRef(0);
  const actionsRef = useRef<HTMLDivElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  // Put back by Undo, which had the focus: it carries on from this row's first action.
  useLayoutEffect(() => {
    if (autoFocus) actionsRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [autoFocus]);
  const which = savedCopyLabel(c);
  const subject = conflictSubject(state, c.path);
  const at = new Date(c.savedAt);
  const time = at.toLocaleTimeString(undefined, { timeStyle: 'short' });
  const full = at.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
  const view = async () => {
    // Held while the copy is read: a second press would drop the read.
    if (content === 'loading') return;
    const ask = ++asked.current;
    if (content) return setContent(null);
    setContent('loading');
    const r = await api.project.readSavedCopy(c.id).catch((e: Error) => ({ ok: false as const, message: e.message, content: undefined }));
    if (ask !== asked.current) return;
    if (!r.ok || !r.content) {
      setContent(null);
      return toast(r.message ?? 'That saved copy could not be read.', 'error');
    }
    setContent(r.content);
  };
  const dismiss = async () => {
    if (removing) return;
    onTaking(document.activeElement === removeRef.current);
    setRemoving(true);
    const r = await api.project.dismissSavedCopy(c.id).catch((e: Error) => ({ ok: false, message: e.message }));
    setRemoving(false);
    onTaken(r.ok);
    if (!r.ok) toast(r.message ?? 'That saved copy could not be removed from the list.', 'error');
  };
  const shown = content && content !== 'loading' ? content : null;
  return (
    <HealthRow
      tone="quiet"
      icon={<Archive />}
      // Found again by its file: a receipt's way here lands on the newest copy of it.
      item={`saved:${c.path}`}
      details={
        <>
          {/* No group at all when it would hold nothing (a copy with no file, read-only). */}
          {(!c.removed || !readOnly) && (
            <div
              ref={actionsRef}
              className="health-inline-actions"
              role="group"
              aria-label={`${subject}, ${whichInSentence(c)}, saved ${full}`}
            >
              {!c.removed && (
                <button
                  className={`btn btn-sm${content === 'loading' ? ' running' : ''}`}
                  aria-expanded={!!shown}
                  aria-disabled={content === 'loading' || undefined}
                  onClick={() => void view()}
                >
                  {content === 'loading' ? <Spinner decorative /> : <DisclosureMark />}
                  {content === 'loading' ? 'Opening…' : shown ? 'Hide copy' : 'View copy'}
                </button>
              )}
              {!c.removed && (
                <button className="btn btn-sm btn-ghost" onClick={() => void api.projects.reveal(`${dir}/${c.file}`)}>
                  <FolderOpen aria-hidden="true" />
                  Show in folder
                </button>
              )}
              {!readOnly && (
                // Held, not disabled, while it runs: focus stays on it until the row goes.
                // The only action a copy with no file has: a button in full, where View copy would be.
                <button
                  ref={removeRef}
                  className={`btn btn-sm${c.removed ? '' : ' btn-ghost'}${removing ? ' running' : ''}`}
                  aria-disabled={removing || undefined}
                  onClick={() => void dismiss()}
                >
                  {removing ? <Spinner decorative /> : <X aria-hidden="true" />}
                  {removing ? 'Removing from list…' : 'Remove from list'}
                </button>
              )}
            </div>
          )}
          {shown && (
            <>
              <div className="versions">
                <VersionText label={`The saved copy of the ${subject}`} version={shown} hideLabel />
              </div>
              {shown.state === 'text' && <CopyButton text={shown.text} label="Copy text" />}
            </>
          )}
        </>
      }
    >
      <strong>{subject}.</strong> {which}, saved at{' '}
      <Tooltip label={full}>
        <time dateTime={at.toISOString()}>{time}</time>
      </Tooltip>
      .{c.removed && ' There’s no file to open.'}
      <span className="health-path">{c.path}</span>
    </HealthRow>
  );
}
