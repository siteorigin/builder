import { useState, useRef, useEffect, useId } from 'react';
import { ArrowUp, ArrowDown, Trash2, Plus } from 'lucide-react';
import type { ChoiceOption, ChoicesProp } from '@shared/types';
import { toast, copyTextAction, useStore, markDraft, type PendingEdit } from '../../store';
import { isImeComposing } from '../../lib/ime';
import { RequiredMark, InfoTip } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { registerUnsent, savesInFlight } from '../../lib/pending';
import { announcementText } from '../../lib/announce';
import { MAX_CHOICES as MAX_CHOICE_ROWS } from '@engine/values';
import { choiceText, type ChoiceAction, staleRename, applyChoiceAction, sameChoice } from '../../lib/choices';
import { moveAnnouncement, countText } from '../../lib/list-editor';
import { useProse } from '../../lib/content-language-context';
import { type ReadValue } from './shared';

const isChoiceRow = (o: unknown): o is ChoiceOption =>
  !!o && typeof o === 'object' && typeof (o as ChoiceOption).id === 'string' && typeof (o as ChoiceOption).label === 'string';

const choiceRows = (value: unknown) => (Array.isArray(value) ? value : []).filter(isChoiceRow);

/** How a choice change ended: saved, refused, or refused because the choice was renamed meanwhile (to `changedTo`). */
type ChoiceDone = boolean | { changedTo: string };

/**
 * A choice's label, edited as a draft: committed on Enter or on leaving it, put back on Escape. A rename says the
 * label it was typed over, so one changed meanwhile (by the AI, or in the file outside the app) is not overwritten.
 * A refused label is not lost either: it stays in the field, unsaved, until the author presses Enter to use it
 * anyway or Escape to keep what the project holds.
 */
function ChoiceLabel({
  choice,
  index,
  describedBy,
  onRename,
  clash,
  onClash,
  onKept
}: {
  choice: ChoiceOption;
  index: number;
  describedBy?: string;
  onRename: (label: string, from: string[]) => Promise<ChoiceDone>;
  clash?: (label: string) => boolean;
  onClash?: (label: string | null) => void;
  onKept?: (on: boolean) => void;
}) {
  const [draft, setDraft] = useState(choice.label);
  const saved = useRef(choice.label);
  saved.current = choice.label;
  const prose = useProse();
  // The label most recently committed here, until the project has it: typing again starts from it.
  const sent = useRef<string | null>(null);
  // From the first keystroke until the commit: the label shown when the author started typing over it, and every label
  // the choice may have when the rename lands without anyone else touching it (the saved one, or one sent from here).
  const from = useRef<{ shown: string; labels: string[] } | null>(null);
  // Follows the project until the author types, so typing always starts from what the project holds.
  useEffect(() => {
    if (from.current === null) setDraft(choice.label);
  }, [choice.label]);
  // A label kept after its rename was refused because the choice changed meanwhile: an unsaved draft, which only
  // Enter (or typing again) commits, and Escape gives up.
  const kept = useRef(false);
  const attempts = useRef(0);
  const draftKey = useId();
  const mounted = useRef(true);
  // A row that goes away takes its unsaved note with it.
  const keptNote = useRef(onKept);
  keptNote.current = onKept;
  useEffect(() => () => keptNote.current?.(false), []);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // A label being typed when a live session ends is offered back to copy (see registerUnsent).
  useEffect(
    () =>
      registerUnsent(() => {
        const over = from.current;
        const text = choiceText(draftRef.current);
        return over && text && text !== over.shown ? { key: draftKey, label: `Edit choice “${over.shown}”`, text } : null;
      }),
    [draftKey]
  );
  // The field closes (its question was collapsed or removed) with a label typed in it that was not saved: the label
  // is offered once more, to copy.
  const offer = (text: string, other?: string) =>
    toast(
      `Your label “${text}” for this choice was not saved${other !== undefined ? `, because the choice became “${other}” while you were typing` : ''}.`,
      'error',
      copyTextAction(text, 'Edit a choice’s label')
    );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const over = from.current;
      const text = choiceText(draftRef.current);
      // Only while a project is open: one that has just closed (a live session ending) kept the label itself.
      if (over && text && text !== over.shown && useStore.getState().snapshot) offer(text, kept.current ? over.shown : undefined);
      markDraft(draftKey, false);
    };
  }, [draftKey]);
  const keep = (on: boolean) => {
    kept.current = on;
    markDraft(draftKey, on);
    onKept?.(on);
  };
  const commit = (explicit: boolean) => {
    const over = from.current;
    if (over === null || (kept.current && !explicit)) return;
    from.current = null;
    keep(false);
    const text = choiceText(draft);
    // An emptied label puts the saved one back: a choice is removed with its own button.
    if (!text || text === over.shown) return setDraft(sent.current ?? saved.current);
    // Another choice already has this label: the row keeps its own, and says why under it.
    if (clash?.(text)) {
      onClash?.(text);
      return setDraft(sent.current ?? saved.current);
    }
    onClash?.(null);
    sent.current = text;
    const attempt = ++attempts.current;
    void onRename(text, over.labels).then((done) => {
      if (sent.current === text) sent.current = null;
      // A newer label was sent from here since: this one was given up for it.
      if (done !== true && attempt !== attempts.current) return;
      if (done === true) {
        // Landed: a label typed since can no longer have been typed over the one this replaced.
        if (from.current && from.current.labels.length > 1)
          from.current = { shown: from.current.shown, labels: from.current.labels.filter((l) => !over.labels.includes(l) || l === text) };
        return;
      }
      if (from.current !== null) return;
      // Refused (the choice was renamed somewhere else while this was typed, say): the label stays here, unsaved,
      // beside whatever the project holds, or is offered to copy once the field has closed. The field may already
      // have followed the project to the newer label: the typed one is put back.
      const now = done === false ? saved.current : done.changedTo;
      if (!mounted.current) return offer(text, done === false ? undefined : now);
      from.current = { shown: now, labels: [now] };
      setDraft(text);
      keep(true);
    });
  };
  // A textarea that grows with its label (see .choices-label), so a long answer is read whole before it is moved or
  // removed; Enter still saves, never a new line.
  return (
    <textarea
      className="input sm choices-label"
      rows={1}
      lang={prose.lang}
      dir={prose.dir}
      value={draft}
      aria-label={`Choice ${index + 1}`}
      aria-describedby={describedBy}
      data-choice-focus={`input-${choice.id}`}
      onChange={(e) => {
        onClash?.(null);
        from.current ??= {
          shown: sent.current ?? saved.current,
          labels: sent.current === null ? [saved.current] : [saved.current, sent.current]
        };
        // Typing again after a refusal is editing again: leaving the field commits, as it always does.
        if (kept.current) keep(false);
        setDraft(e.target.value);
      }}
      onBlur={() => commit(false)}
      onKeyDown={(e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(true);
        } else if (e.key === 'Escape' && from.current !== null) {
          e.preventDefault();
          from.current = null;
          keep(false);
          setDraft(sent.current ?? saved.current);
        }
      }}
    />
  );
}

/**
 * The answers to a single-choice question: each one's label, what it is sent as, its place and a way to remove it,
 * then a box to add the next. Each change names its choice by id and waits for the one before it to land, then
 * applies to the set as the project holds it at that moment (`read`), on that revision (lib/choices). So a change
 * made right after another, such as a move just after a rename, never undoes it; one the project refuses never takes
 * the next with it; one built before something else changed the project (Undo, the AI) is refused, not replayed over
 * it; and changes still waiting when the question is closed are still made. While the AI is working every change is
 * refused, as moving a list item is.
 */
export function ChoicesEditor({
  schema,
  value,
  onChange,
  read,
  label,
  error
}: {
  schema: ChoicesProp;
  value: unknown;
  onChange: (v: unknown, edit?: PendingEdit) => unknown;
  read?: () => ReadValue | undefined;
  label?: string;
  error?: string;
}) {
  const choices = choiceRows(value);
  const labelId = useId();
  const hintId = useId();
  const prose = useProse();
  const addId = useId();
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState('');
  // A choice being added when a live session ends is offered back to copy (see registerUnsent).
  const adding = useRef(draft);
  adding.current = draft;
  useEffect(
    () =>
      registerUnsent(() =>
        adding.current.trim() ? { key: addId, label: `Add a choice${label ? ` to ${label}` : ''}`, text: adding.current } : null
      ),
    [addId, label]
  );
  // A rename refused because another choice has that label: which row, and the label it was refused.
  const [clashAt, setClashAt] = useState<{ id: string; label: string } | null>(null);
  // The choice whose label was refused and kept as an unsaved draft: its note says how to use it or give it up.
  const [keptAt, setKeptAt] = useState<ReadonlySet<string>>(new Set());
  // A duplicate the author was told about stops being one once the other choice is renamed or removed.
  const labelsKey = choices.map((c) => c.label).join('\u0000');
  useEffect(() => {
    setProblem('');
    setClashAt(null);
  }, [labelsKey]);
  const rootRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef(choices);
  shownRef.current = choices;
  const queue = useRef<Array<{ action: ChoiceAction; done: (ok: ChoiceDone) => void }>>([]);
  const busy = useRef(false);
  const refocus = useRef<{ target: string; fallback: string } | null>(null);
  const pump = () => {
    while (!busy.current && queue.current.length) {
      // Read once every save on its way has landed (the question's label, say), so the set and revision are current.
      if (read && savesInFlight()) {
        setTimeout(pump, 25);
        return;
      }
      const { action, done } = queue.current.shift()!;
      // The project's new state reaches the store before its reply, so this is the set the last change made.
      const now = read?.();
      const saved = now ? choiceRows(now.value) : shownRef.current;
      const stale = staleRename(saved, action);
      if (stale && action.kind === 'rename')
        toast(
          `That choice became “${stale.label}” while you were typing, so it was not renamed to “${action.label}”. Your label is still in the field: press Enter to use it, or Escape to keep “${stale.label}”.`,
          'error'
        );
      const next = applyChoiceAction(saved, action);
      if (!next) {
        done(stale && action.kind === 'rename' ? { changedTo: stale.label } : false);
        continue;
      }
      busy.current = true;
      void Promise.resolve(onChange(next, now ? { operations: [], expectedRevision: now.revision } : undefined))
        .then(
          (r) => r !== null,
          () => false
        )
        .then((ok) => {
          busy.current = false;
          // Refused because the project moved on as it was written: a rename whose choice was renamed meanwhile says so.
          const late = !ok && action.kind === 'rename' && read ? staleRename(choiceRows(read()?.value), action) : undefined;
          done(late ? { changedTo: late.label } : ok);
          pump();
        });
    }
  };
  const act = (action: ChoiceAction) =>
    new Promise<ChoiceDone>((done) => {
      queue.current.push({ action, done });
      pump();
    });
  const ids = choices.map((c) => c.id).join(',');
  useEffect(() => {
    const to = refocus.current;
    if (!to) return;
    refocus.current = null;
    // Only where focus was lost with the change (a moved or removed row), never away from where the author went.
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const find = (key: string) => rootRef.current?.querySelector<HTMLElement>(`[data-choice-focus="${CSS.escape(key)}"]`);
    const target = find(to.target);
    (target && !(target as HTMLButtonElement).disabled ? target : find(to.fallback))?.focus();
  }, [ids]);
  const shown = label ?? schema.label;
  const full = choices.length >= MAX_CHOICE_ROWS;
  const add = () => {
    const text = choiceText(draft);
    if (!text || full) return;
    if (choices.some((c) => sameChoice(c.label, text))) {
      setProblem(`“${text}” is already a choice.`);
      // Add goes disabled with the problem: focus goes to the box that fixes it.
      requestAnimationFrame(() => document.getElementById(addId)?.focus());
      return;
    }
    setProblem('');
    setDraft('');
    // Add disables as the box empties: from the button, focus goes back to the box for the next choice.
    if (document.activeElement !== document.getElementById(addId)) requestAnimationFrame(() => document.getElementById(addId)?.focus());
    // A refused choice comes back to the box, unless something else has been typed there since.
    void act({ kind: 'add', label: text }).then((ok) => {
      if (!ok) setDraft((d) => d || text);
    });
  };
  // A move is announced once it lands, as a list item's is.
  const [said, setSaid] = useState({ text: '', count: 0 });
  const move = (c: ChoiceOption, by: -1 | 1) => {
    const direction = by < 0 ? 'up' : 'down';
    // At the end of the list the arrow it was on goes unavailable: focus moves to the other arrow, so reordering
    // never turns into typing in the label.
    refocus.current = { target: `${direction}-${c.id}`, fallback: `${by < 0 ? 'down' : 'up'}-${c.id}` };
    void act({ kind: 'move', id: c.id, by }).then((ok) => {
      if (!ok) return;
      // Where it landed, in the order the project now holds (a queued change may have moved others first).
      const now = read?.();
      const order = now ? choiceRows(now.value) : shownRef.current;
      const at = order.findIndex((x) => x.id === c.id);
      if (at >= 0) setSaid((s) => announcementText(moveAnnouncement(`“${c.label}”`, at, order.length), s.count) ?? s);
    });
  };
  const remove = (c: ChoiceOption, i: number) => {
    const after = choices[i + 1] ?? choices[i - 1];
    refocus.current = { target: after ? `input-${after.id}` : 'add', fallback: 'add' };
    void act({ kind: 'remove', id: c.id }).then((ok) => {
      if (!ok) return;
      const left = (read ? choiceRows(read()?.value) : shownRef.current.filter((x) => x.id !== c.id)).length;
      setSaid((s) => announcementText(`Removed “${c.label}”. ${left === 1 ? '1 choice' : `${left} choices`} left.`, s.count) ?? s);
    });
  };
  return (
    <div
      className="field choices-editor"
      role="group"
      aria-labelledby={`${labelId} ${labelId}-count`}
      aria-describedby={[error ? `${hintId}-error` : '', schema.description ? hintId : ''].filter(Boolean).join(' ') || undefined}
      ref={rootRef}
    >
      {/* The group is named by its label and its count; what the answers are for is the same for every question, so it
          waits behind the info button beside the label and the answers come first. */}
      <div className="field-head choices-head">
        <div className="field-label" id={labelId}>
          {shown}
          {schema.required && <RequiredMark />}
        </div>
        {schema.description && <InfoTip label={shown}>{schema.description}</InfoTip>}
        <span className="insp-count">
          <span aria-hidden="true">{countText(choices.length, MAX_CHOICE_ROWS)}</span>
          <span className="sr-only" id={`${labelId}-count`}>{`${choices.length} of at most ${MAX_CHOICE_ROWS} choices`}</span>
        </span>
      </div>
      {choices.length > 0 ? (
        <ol className="choices-list">
          {choices.map((c, i) => {
            const name = `“${c.label}”`;
            return (
              <li key={c.id} className="choices-row">
                <div className="choices-row-controls">
                  <ChoiceLabel
                    choice={c}
                    index={i}
                    describedBy={
                      [
                        clashAt?.id === c.id ? `${hintId}-clash` : '',
                        keptAt.has(c.id) ? `${hintId}-kept-${c.id}` : '',
                        c.value !== c.label ? `${hintId}-${i}` : ''
                      ]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    clash={(text) => choices.some((o) => o.id !== c.id && sameChoice(o.label, text))}
                    onClash={(text) => setClashAt(text ? { id: c.id, label: text } : null)}
                    onKept={(on) =>
                      setKeptAt((now) => {
                        if (now.has(c.id) === on) return now;
                        const next = new Set(now);
                        if (on) next.add(c.id);
                        else next.delete(c.id);
                        return next;
                      })
                    }
                    onRename={(text, from) => act({ kind: 'rename', id: c.id, label: text, from })}
                  />
                  {/* Named as a question's own moves are, so the two levels' buttons say the same things. A move's tooltip
                    opens away from where it goes, so the answer it passes stays in sight; all clear the answer's own row. */}
                  <Tooltip label="Move choice up" side="bottom" align="end">
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`Move ${name} up`}
                      data-choice-focus={`up-${c.id}`}
                      disabled={i === 0}
                      onClick={() => move(c, -1)}
                    >
                      <ArrowUp />
                    </button>
                  </Tooltip>
                  <Tooltip label="Move choice down" side="top" align="end">
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`Move ${name} down`}
                      data-choice-focus={`down-${c.id}`}
                      disabled={i === choices.length - 1}
                      onClick={() => move(c, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </Tooltip>
                  <Tooltip label="Remove choice" side="top" align="end">
                    <button
                      type="button"
                      className="icon-btn sm list-editor-remove"
                      aria-label={`Remove ${name}`}
                      onClick={() => remove(c, i)}
                    >
                      <Trash2 />
                    </button>
                  </Tooltip>
                </div>
                {clashAt?.id === c.id && (
                  <div className="field-error" id={`${hintId}-clash`} role="alert">
                    “{clashAt.label}” is already a choice, so this one keeps its name.
                  </div>
                )}
                {keptAt.has(c.id) && (
                  <div className="field-hint" id={`${hintId}-kept-${c.id}`}>
                    Not saved. Press Enter to save it, or Escape to keep the label the project has.
                  </div>
                )}
                {/* Renaming keeps what the choice is sent as, so answers to it stay together. */}
                {c.value !== c.label && (
                  <div className="field-hint" id={`${hintId}-${i}`}>
                    Sent as “{c.value}”
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="field-hint insp-note choices-none">No choices yet. Add at least two.</p>
      )}
      {choices.length === 1 && <p className="field-hint insp-note">Add one more, so a visitor has a choice to make.</p>}
      <div className="choices-add">
        <input
          className="input sm"
          id={addId}
          data-choice-focus="add"
          lang={prose.lang}
          dir={prose.dir}
          value={draft}
          placeholder="Add a choice"
          aria-label="New choice"
          aria-invalid={problem ? true : undefined}
          readOnly={full}
          aria-describedby={problem ? `${addId}-problem` : full ? `${addId}-full` : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            setProblem('');
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || isImeComposing(e)) return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className="btn btn-sm" onClick={add} disabled={full || !draft.trim() || !!problem}>
          <Plus /> Add
        </button>
      </div>
      {problem && (
        <div className="field-error" id={`${addId}-problem`} role="alert">
          {problem}
        </div>
      )}
      {full && (
        <p className="field-hint insp-note choices-full-note" id={`${addId}-full`}>
          All {MAX_CHOICE_ROWS} choices are in use. Remove one to add another.
        </p>
      )}
      {error && (
        <div className="field-error" id={`${hintId}-error`}>
          {error}
        </div>
      )}
      {schema.description && (
        <span className="sr-only" id={hintId}>
          {schema.description}
        </span>
      )}
      <span className="sr-only" role="status">
        {said.text}
      </span>
    </div>
  );
}
