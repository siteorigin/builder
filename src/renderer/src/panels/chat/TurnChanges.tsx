import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, RotateCcw } from 'lucide-react';
import type { AiTurnChanges, AiTurnRow, ChatChange, ProjectSnapshot } from '@shared/api';
import type { ApplyResult } from '@shared/ops';
import { itemsUndone } from '@shared/turns';
import { api, getState, revertAiTurn, toast, useStore } from '../../store';
import { appliedCount } from '../../lib/history-steps';
import { FIX_LINES_SHOWN, fixLines } from '../../lib/conflict-versions';
import { canOpen, changeText } from '../../lib/result';
import { isRemoteShell } from '../../lib/remote-session';
import {
  STANDING_LABEL,
  countsText,
  rowChangeText,
  rowCounts,
  rowKindText,
  rowStanding,
  rowTarget,
  turnCounts,
  type LineCounts,
  type RowStanding
} from '../../lib/turn-changes';
import { openChange } from './Locations';
import { Tooltip } from '../../components/Tooltip';
import { useRevealOnOpen } from './layout';

/**
 * What each AI turn changed, as History's step holds it (#4549), with the revision it was read at. What a step changed
 * stays as it was while History holds it, but where each change is in the editor follows the project: a card shown
 * again after the project moved on reads it again, showing what it had meanwhile. Where each change stands now is
 * History's to say, from the snapshot.
 */
const loaded = new Map<string, { changes: AiTurnChanges; revision: number }>();
/** Reads under way, each with the revision it was asked at: a card at a later one asks again rather than wait on it. */
const loading = new Map<string, { run: Promise<void>; revision: number }>();
/** Steps remembered at most, the oldest let go first. */
const KEPT_STEPS = 200;

function useTurnChanges(entryId: string, workspaceKey: string): AiTurnChanges | null {
  const key = `${workspaceKey}\n${entryId}`;
  const [, loadedNow] = useReducer((n: number) => n + 1, 0);
  // A read that failed is tried again once the project moves on; one that answered, when the card is shown again.
  const retry = useStore((s) => (loaded.has(key) ? -1 : (s.snapshot?.revision ?? 0)));
  useEffect(() => {
    const revision = getState().snapshot?.revision ?? 0;
    if (loaded.get(key)?.revision === revision) return;
    let live = true;
    let run = loading.get(key)?.revision === revision ? loading.get(key)!.run : undefined;
    if (!run) {
      const read: Promise<void> = api.project
        .aiTurnChanges(entryId, workspaceKey)
        .then((r) => {
          // Not open as asked is no answer about the step: asked again next time.
          if (r?.state !== 'found' && r?.state !== 'gone') return;
          // Nor does an earlier read that answered last replace a later one.
          if ((loaded.get(key)?.revision ?? -1) > revision) return;
          loaded.delete(key);
          loaded.set(key, { changes: r, revision });
          for (const old of loaded.keys()) if (loaded.size > KEPT_STEPS) loaded.delete(old);
        })
        .catch(() => undefined)
        .finally(() => loading.get(key)?.run === read && loading.delete(key));
      loading.set(key, { run: read, revision });
      run = read;
    }
    void run.then(() => live && loadedNow());
    return () => {
      live = false;
    };
  }, [key, entryId, workspaceKey, retry]);
  return loaded.get(key)?.changes ?? null;
}

/** History as it stands in `snap`, the way a review or revert is checked against it. */
const reviewedAt = (snap: ProjectSnapshot) => ({ revision: snap.revision, history: historyKey(snap.history) });

/** History's steps and where it is among them, as main's historyKey says it. */
const historyKey = (h: ProjectSnapshot['history']) => `${appliedCount(h.entries)}:${h.entries.map((e) => e.id).join(',')}`;

/**
 * An AI turn's changes on its card (#4549): how many, and how many lines they added and took out; a row for each, which
 * opens to show what changed in it and goes to it in the editor; and Undo for each, which takes it back and keeps the
 * turn's others, beside Undo all. With Ask me to keep AI changes on, each change not reviewed yet offers Keep beside
 * Undo, and Keep all beside Undo all. A change that can't be undone on its own (something has changed it since, or
 * another change needs it) opens its review in History, which says why and what can be done instead.
 */
export function TurnChanges({
  runId,
  entryId,
  workspaceKey,
  changes,
  conflicted,
  latest,
  sourceNote,
  onUndoTurn,
  onReview,
  actionsSlot
}: {
  runId: string;
  /** The turn's History step. */
  entryId: string;
  workspaceKey: string;
  /** What the turn said it changed: where each element it changed is, for opening a change at it. */
  changes: readonly ChatChange[];
  /** The turn ended in a conflict and kept its changes for the author to review. */
  conflicted: boolean;
  /** Undo all on a turn that is History's newest step: History's own Undo, which Redo puts back. */
  latest: boolean;
  /** Another design owns this turn. Show the diff and where it came from, without controls for changing it here. */
  sourceNote?: ReactNode;
  onUndoTurn: () => void;
  onReview: (entryId: string, items?: string[]) => void;
  /**
   * The card's row of actions, where Keep all and Undo all go beside Continue (#6772): the decision about the whole
   * turn is made in one place. Without it they stay at the head of the list.
   */
  actionsSlot?: HTMLElement | null;
}) {
  const got = useTurnChanges(entryId, workspaceKey);
  const history = useStore((s) => s.snapshot?.history);
  const canChange = useStore((s) => !s.snapshot?.readOnly) && !sourceNote;
  const ask = useStore((s) => !!s.settings?.ai.askToKeepChanges) && !sourceNote;
  // The host's alone: a guest's grant may not reach every change, and History is the host's.
  const locked = useStore((s) => !s.snapshot || s.snapshot.aiBusy || !!s.snapshot.readOnly || isRemoteShell(s));
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const headId = useId();
  const rows = got?.state === 'found' ? got.rows : null;
  const undone = itemsUndone(runId, history);
  const kept = history?.entries.find((e) => e.id === entryId)?.kept ?? [];
  const standing = (row: AiTurnRow) => rowStanding(row.key, { undone, kept, ask });
  const left = rows?.filter((r) => standing(r) !== 'undone') ?? [];
  const pending = left.filter((r) => standing(r) === 'pending');
  const wholeOnly = got?.state === 'found' ? got.wholeOnly : undefined;
  const counts = rows ? turnCounts(rows) : null;
  // Each row's toggle, which keeps focus once the row's own buttons go.
  const toggles = useRef(new Map<string, HTMLElement>());
  const head = useRef<HTMLSpanElement>(null);

  /** What went wrong, said; a change that can't go back on its own opens its review, which says why. */
  const refused = (r: ApplyResult, items?: string[]) => {
    const code = r.error?.code;
    if (code === 'CONFLICT' && !r.error?.recoverable) return onReview(entryId, items);
    if (code === 'STALE_REVISION') return toast('The project changed just then. Try again.', 'info');
    toast(r.error?.message ?? 'That change could not be undone.', 'error');
  };

  const undo = async (items: AiTurnRow[] | null) => {
    const snap = getState().snapshot;
    if (!snap || busy) return;
    const keys = items?.map((r) => r.key);
    // A change that goes back only with the whole turn is reviewed in History, as the whole turn. A new step would
    // leave the changes History can redo no longer redoable: History's review says so first.
    if (items?.some((r) => r.wholeTurn) || (!items && wholeOnly)) return onReview(entryId);
    if (snap.history.canRedo) return onReview(entryId, keys);
    // Taking back the last of the turn: the card reads as undone, without this list, so focus goes to the card.
    const last = !items || left.every((r) => items.includes(r));
    const card = head.current?.closest<HTMLElement>('.result-card');
    const list = head.current?.closest<HTMLElement>('.turn-changes');
    setBusy(true);
    try {
      const r = await revertAiTurn(entryId, reviewedAt(snap), snap, keys);
      if (!r.ok) return refused(r, keys);
      setSaid(items?.length === 1 ? `Undone: ${items[0].name}. The turn’s other changes stay.` : 'The turn’s changes were undone.');
      // Its buttons have gone: focus stays on the row, or the list, or the card once the list goes with them.
      // Only while focus has not gone elsewhere meanwhile.
      const lost = () => !document.activeElement || document.activeElement === document.body || !!list?.contains(document.activeElement);
      if (last)
        requestAnimationFrame(() => card?.isConnected && lost() && card.querySelector<HTMLElement>('button:not(:disabled)')?.focus());
      else if (items?.length === 1) toggles.current.get(items[0].key)?.focus();
      else head.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const undoAll = () => {
    // The newest step whole, as Undo takes it: Redo puts it back. Otherwise what is left of it, on its own.
    if (latest && !undone.size) return onUndoTurn();
    void undo(null);
  };

  /** Keeps `items`, or with `all` every change not undone, in one write however many a turn made. */
  const keep = async (items: AiTurnRow[], all = false) => {
    if (busy || !items.length) return;
    setBusy(true);
    try {
      // History as this card shows it, not as the store may have it already: a change shown as undone may be back.
      const shown = history ? historyKey(history) : undefined;
      const r = await api.project.keepAiTurnChanges(entryId, all ? null : items.map((i) => i.key), workspaceKey, shown);
      if (!r.ok) return toast(r.message ?? 'Those changes could not be kept.', 'error');
      setSaid(items.length === 1 ? `Kept: ${items[0].name}.` : 'The turn’s changes were kept.');
      if (items.length === 1) toggles.current.get(items[0].key)?.focus();
      else head.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const off = locked || busy;
  const label = conflicted && !ask ? 'Changes kept' : 'Changes';
  const keepAll = ask && pending.length > 0 && (
    <button className="btn btn-sm" disabled={off} onClick={() => void keep(pending, true)}>
      <Check aria-hidden="true" /> Keep all
    </button>
  );
  const undoAllButton = (
    <button className="btn btn-sm" disabled={off} onClick={undoAll}>
      <RotateCcw aria-hidden="true" /> Undo all
    </button>
  );
  // Beside Continue, Undo all comes first, so the choice between them stays one pair however the row wraps.
  const actions = canChange && (!rows || left.length > 0) && (
    <span className="turn-changes-actions">
      {actionsSlot ? (
        <>
          {undoAllButton}
          {keepAll}
        </>
      ) : (
        <>
          {keepAll}
          {undoAllButton}
        </>
      )}
    </span>
  );
  return (
    <div className="turn-changes" role="group" aria-labelledby={headId}>
      <div className="turn-changes-head">
        <span id={headId} ref={head} tabIndex={-1} className="result-label">
          {/* Kept despite the conflict, unless the author is asked to keep each. */}
          {rows ? `${rows.length} ${rows.length === 1 ? 'change' : 'changes'}${conflicted && !ask ? ' kept' : ''}` : label}
        </span>
        {counts && <Counts counts={counts} />}
        {actions && !actionsSlot && actions}
      </div>
      {actions && actionsSlot && createPortal(actions, actionsSlot)}
      {/* History no longer holds the step's changes: the turn's own record of them is listed instead, so what Undo all
          takes back, and what Continue keeps, is still said (#6772). */}
      {got?.state === 'gone' && (
        <>
          {changes.length > 0 && (
            <ul className="changes" aria-label="Changes">
              {changes.map((c, i) => {
                const { label: text } = changeText(c);
                return (
                  <li key={i}>
                    {canOpen(c) ? (
                      <button className="change-link" onClick={() => openChange(c)}>
                        <span className="change-label">{text}</span>
                        <ChevronRight className="change-go" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="change-label">{text}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="result-hint">
            {canChange && (!rows || left.length > 0)
              ? 'History no longer holds the details of these changes. Undo all still takes them back together.'
              : 'History no longer holds the details of these changes.'}
          </p>
        </>
      )}
      {rows && rows.length > 0 && (
        <ul className="turn-rows" aria-label={label}>
          {rows.map((row) => (
            <TurnRow
              key={row.key}
              row={row}
              standing={standing(row)}
              elsewhere={!!sourceNote}
              canChange={canChange}
              target={rowTarget(row, changes)}
              whole={!!row.wholeTurn}
              off={off}
              toggleRef={(el) => (el ? toggles.current.set(row.key, el) : toggles.current.delete(row.key))}
              onUndo={() => void undo([row])}
              onKeep={() => void keep([row])}
            />
          ))}
        </ul>
      )}
      {sourceNote && (
        <p className="result-hint" data-turn-original>
          {sourceNote}
        </p>
      )}
      <span className="sr-only" role="status">
        {said}
      </span>
    </div>
  );
}

/** "+3 −1", read out in words. Nothing when no lines were counted. */
function Counts({ counts }: { counts: LineCounts }) {
  if (!counts.added && !counts.removed) return null;
  return (
    <span className="turn-counts">
      <span className="sr-only">{countsText(counts)}</span>
      <span aria-hidden="true">
        {counts.added > 0 && <span className="turn-added">+{counts.added}</span>}
        {counts.removed > 0 && <span className="turn-removed">−{counts.removed}</span>}
      </span>
    </span>
  );
}

function TurnRow({
  row,
  standing,
  elsewhere,
  canChange,
  target,
  whole,
  off,
  toggleRef,
  onUndo,
  onKeep
}: {
  row: AiTurnRow;
  standing: RowStanding;
  elsewhere: boolean;
  canChange: boolean;
  target: ChatChange | undefined;
  /** It goes back only with the whole turn. */
  whole: boolean;
  off: boolean;
  toggleRef: (el: HTMLElement | null) => void;
  onUndo: () => void;
  onKeep: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const diffId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  // What it changed opens under the row, scrolled into view when it would open out of sight.
  useRevealOnOpen(opened, toggle);
  const gone = standing === 'undone';
  // A change that changed one thing, with no code to compare, says that thing on its row (#6772): "Link in Header:
  // added “Pricing”" rather than "Changed", with nothing more to open.
  const one = !row.text && row.kind !== 'endpoint' && row.changes.length === 1 ? rowChangeText(row.changes[0], row.name) : null;
  const parts = (
    <>
      {/* Spaces between the parts keep the row's name in words; the row's layout spaces them on screen. */}
      <span className="turn-row-name">{row.name}</span> <span className="turn-row-kind">{one ?? rowKindText(row)}</span>{' '}
      <Counts counts={rowCounts(row)} />{' '}
      {/* Where the change stands is plain status, the neutral badge: green is the shared header and footer's. */}
      {!elsewhere &&
        (standing !== 'pending' ? (
          <span className="badge turn-row-state">{STANDING_LABEL[standing]}</span>
        ) : (
          <span className="sr-only">{STANDING_LABEL[standing]}</span>
        ))}
    </>
  );
  return (
    <li className={`turn-row ${standing}`}>
      <div className="turn-row-head">
        {one ? (
          // Focus comes back here once its own buttons go, as it does to a row that opens.
          <span ref={toggleRef} tabIndex={-1} className="turn-row-toggle turn-row-plain">
            {parts}
          </span>
        ) : (
          <button
            ref={(el) => {
              toggle.current = el;
              toggleRef(el);
            }}
            className="turn-row-toggle"
            aria-expanded={opened}
            aria-controls={diffId}
            onClick={() => setOpened(!opened)}
          >
            <ChevronRight className="caret" aria-hidden="true" />
            {parts}
          </button>
        )}
        <span className="turn-row-actions">
          {!gone && target && canOpen(target) && (
            <button className="btn btn-sm turn-row-open" aria-label={`Open ${row.name}`} onClick={() => openChange(target)}>
              Open
            </button>
          )}
          {canChange && standing === 'pending' && (
            <button className="btn btn-sm" disabled={off} aria-label={`Keep ${row.name}`} onClick={onKeep}>
              Keep
            </button>
          )}
          {canChange && !gone && (
            <Tooltip state={whole ? 'Goes back only with the whole turn: opens the review in History.' : undefined}>
              <button className="btn btn-sm btn-ghost" disabled={off} aria-label={`Undo ${row.name}`} onClick={onUndo}>
                Undo
              </button>
            </Tooltip>
          )}
        </span>
      </div>
      {!one && (
        <div id={diffId} className="turn-row-diff" hidden={!opened}>
          {opened && (
            <>
              {row.text && <CodeDiff text={row.text} name={row.name} />}
              {(!row.text || row.kind === 'endpoint' || row.changes.length > 1) && (
                <ul className="turn-row-changes" aria-label={`What changed in ${row.name}`}>
                  {row.changes.map((c, i) => (
                    <li key={i}>{rowChangeText(c, row.name)}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** Lines shown at first and added by each Show more. */
const MORE_LINES = FIX_LINES_SHOWN;

/** A change's code, line by line: each run of lines taken out, then what was put in, with the unchanged lines folded. */
function CodeDiff({ text, name }: { text: { before: string; after: string }; name: string }) {
  const [shown, setShown] = useState(FIX_LINES_SHOWN);
  const { lines, more, approximate } = fixLines(text.before, text.after, shown);
  if (!lines.length) return <p className="result-hint">The code reads the same.</p>;
  return (
    <>
      {approximate && (
        <p className="result-hint">Too long to compare line by line: every line from its first change to its last is listed.</p>
      )}
      <ol className="turn-diff" aria-label={`Code changes in ${name}`}>
        {lines.map((l, k) => (
          <li key={k} className={`${l.kind}${l.gap && k > 0 ? ' gap' : ''}`}>
            <span className="turn-diff-mark" aria-hidden="true">
              {l.kind === 'removed' ? '−' : '+'}
            </span>
            <span className="sr-only">{l.kind === 'removed' ? `Taken out, line ${l.line}: ` : `Added, line ${l.line}: `}</span>
            <span className="turn-diff-line" aria-hidden="true">
              {l.line}
            </span>
            <code>{l.text || ' '}</code>
          </li>
        ))}
        {more > 0 && (
          <li className="more">
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShown((n) => n + MORE_LINES)}>
              {`Show ${Math.min(more, MORE_LINES)} more of ${more} ${approximate ? '' : 'changed '}line${more === 1 ? '' : 's'}`}
            </button>
          </li>
        )}
      </ol>
    </>
  );
}
