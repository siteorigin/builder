/**
 * What the WordPress imports could not bring (#5797), in the migration scorecard: each page or entry that lost
 * shortcodes, pictures or files, what it lost, the way to it, and Mark resolved once the author has put something of
 * the site's own in its place. A resolved one is kept in a list of its own, where it can be put back to do. Each mark is
 * one change in History, with its Undo in the dialog's footer. Not there at all for an import that brought everything;
 * read-only, it is read and opened but not marked.
 */
import { useId, useMemo, useRef, useState } from 'react';
import { CircleCheck, ImageOff, Puzzle } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { migrationCleanup, type MigrationCleanupRow, type MigrationMediaReason } from '@shared/wordpress-migration';
import { hasMigrationScorecard } from '@generator/migration-parity';
import { useStore } from '../../store';
import { viewRole } from '../../lib/remote-session';
import { openEditorDestination } from '../../lib/open-destination';
import { Segmented } from '../../components/ui';
import { commitWithUndo, Disclosure, HealthRow, showPage, ShowMore, useRowBatches } from './parts';

/**
 * A marked row is about to leave the list, from its place `at`, or `back` (a row's `item`) is to return to it: where focus
 * goes then. Null when neither is to happen after all.
 */
export type CleanupLeaving = (to: { at: number; back?: string } | null) => void;

const NONE: MigrationCleanupRow[] = [];

/** What the project's imports could not bring, done and to do, worked out once for `state`: none while there is no scorecard. */
export function useMigrationCleanup(state: ProjectState | null): MigrationCleanupRow[] {
  const host = useStore((s) => !viewRole(s));
  return useMemo(() => (state && host && hasMigrationScorecard(state) ? migrationCleanup(state) : NONE), [state, host]);
}

/** What each row is found by, in the list and for focus once it has left it. */
export const CLEANUP_ROWS = 'migration-cleanup:';
const rowId = (r: MigrationCleanupRow) => `${r.batchId}:${r.key}:${r.what}`;

type Shown = 'todo' | 'resolved';

export function MigrationCleanup({
  rows,
  readOnly,
  said,
  leaving
}: {
  rows: MigrationCleanupRow[];
  readOnly: boolean;
  said: (text: string, undo?: () => void) => void;
  leaving: CleanupLeaving;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const batches = useRowBatches();
  const [shown, setShown] = useState<Shown>('todo');
  const [busy, setBusy] = useState(false);
  if (!rows.length) return null;
  const todo = rows.filter((r) => !r.resolved);
  const list = shown === 'todo' ? todo : rows.filter((r) => r.resolved);
  const limit = batches.limit(shown);
  const counts: Record<Shown, number> = { todo: todo.length, resolved: rows.length - todo.length };
  const mark = (r: MigrationCleanupRow, at: number) => {
    if (busy) return;
    setBusy(true);
    leaving({ at });
    const resolved = !r.resolved;
    const what = r.what === 'shortcodes' ? 'shortcodes' : 'missing media';
    void commitWithUndo(
      [{ type: 'wordpressMigration.resolve', batchId: r.batchId, key: r.key, what: r.what, resolved }],
      resolved ? `Resolve the ${what} of ${r.title}` : `Reopen the ${what} of ${r.title}`,
      {
        done: resolved ? `Marked the ${what} of “${r.title}” as resolved.` : `The ${what} of “${r.title}” are to do again.`,
        undone: resolved ? `The ${what} of “${r.title}” are to do again.` : `The ${what} of “${r.title}” are resolved again.`
      },
      said,
      () => {
        // Back in the list it left, which may not be the one shown now.
        setShown(shown);
        leaving({ at, back: `${CLEANUP_ROWS}${rowId(r)}` });
      }
    )
      .then((made) => made || leaving(null))
      .finally(() => setBusy(false));
  };
  return (
    <div ref={root} className="migration-cleanup" data-testid="migration-cleanup">
      <h4 id={`${id}-head`}>Shortcodes and media to replace</h4>
      <p className="health-note">
        {todo.length
          ? [...new Set(todo.map((r) => GUIDANCE[r.what])), 'Then mark it resolved.'].join(' ')
          : 'Everything the import couldn’t bring is marked as resolved.'}
      </p>
      <div className="migration-bar">
        <Segmented<Shown>
          radio
          labelledBy={`${id}-head`}
          value={shown}
          onChange={setShown}
          options={(['todo', 'resolved'] as const).map((o) => ({
            value: o,
            label: (
              <>
                {SHOWN_NAMES[o]} <span className="migration-count">{counts[o].toLocaleString('en')}</span>
              </>
            )
          }))}
        />
      </div>
      {list.length === 0 ? (
        <p className="health-note">{shown === 'todo' ? 'Nothing is left to do.' : 'Nothing is marked as resolved yet.'}</p>
      ) : (
        <ul className="health-list" aria-label={SHOWN_NAMES[shown]}>
          {list.slice(0, limit).map((r, i) => (
            <CleanupRow key={rowId(r)} row={r} busy={busy} onMark={readOnly ? undefined : () => mark(r, i)} />
          ))}
          {list.length > limit && (
            <ShowMore
              label="Show more items"
              shown={limit}
              total={list.length}
              onMore={() => batches.more(shown, () => root.current?.querySelectorAll<HTMLElement>('.health-row')[limit])}
            />
          )}
        </ul>
      )}
    </div>
  );
}

/** What to do about each kind, said while there is one to do. */
const GUIDANCE: Record<MigrationCleanupRow['what'], string> = {
  shortcodes:
    'A plugin’s shortcodes don’t work outside WordPress: open the page or entry and put a section, form or embed where each one was.',
  missing: 'Some pictures or files couldn’t be brought: open the page or entry and add them again.'
};

const SHOWN_NAMES: Record<Shown, string> = { todo: 'To do', resolved: 'Resolved' };

/** How many missing pictures and files a row names before the rest are folded. */
const MISSING_SHOWN = 3;

/** One page's or entry's shortcodes, or its pictures and files: what was lost, the way there, and its mark. */
function CleanupRow({ row: r, busy, onMark }: { row: MigrationCleanupRow; busy: boolean; onMark?: () => void }) {
  const page = r.target.kind === 'page';
  const open = () => {
    if (r.target.kind === 'page') showPage(r.target.pageId);
    else openEditorDestination({ kind: 'entry', collectionId: r.target.collectionId, entryId: r.target.entryId, field: 'title' });
  };
  const rest = r.missing.slice(MISSING_SHOWN);
  return (
    <HealthRow
      tone={r.resolved ? 'quiet' : 'warn'}
      icon={r.resolved ? <CircleCheck /> : r.what === 'shortcodes' ? <Puzzle /> : <ImageOff />}
      item={`${CLEANUP_ROWS}${rowId(r)}`}
      actions={
        <>
          <button className="btn btn-sm" onClick={open}>
            {page ? 'Open page' : 'Open entry'}
          </button>
          {onMark && (
            <button className="btn btn-sm" aria-disabled={busy || undefined} onClick={onMark}>
              {r.resolved ? 'Reopen' : 'Mark resolved'}
            </button>
          )}
        </>
      }
      details={
        rest.length > 0 && (
          <Disclosure
            label={`Show ${rest.length.toLocaleString('en')} more`}
            summaryLabel={`Show ${rest.length} more missing from ${r.title}`}
          >
            <MissingList missing={rest} />
          </Disclosure>
        )
      }
    >
      <strong>{r.title}</strong> <span className="badge">{page ? 'Page' : 'Entry'}</span>
      {r.what === 'shortcodes' ? (
        <span className="health-hint">
          {r.shortcodes.length === 1 ? 'Lost the shortcode ' : 'Lost the shortcodes '}
          {r.shortcodes.map((s, i) => (
            <span key={s}>
              {i > 0 && ', '}
              <code dir="ltr">[{s}]</code>
            </span>
          ))}
          .
        </span>
      ) : (
        <>
          <span className="health-hint">{missingCount(r.missing)}</span>
          <MissingList missing={r.missing.slice(0, MISSING_SHOWN)} />
        </>
      )}
    </HealthRow>
  );
}

function MissingList({ missing }: { missing: MigrationCleanupRow['missing'] }) {
  return (
    <ul className="migration-missing">
      {missing.map((m) => {
        // A featured picture the export names by its attachment alone.
        const attachment = /^attachment:(.+)$/.exec(m.ref)?.[1];
        return (
          <li key={`${m.reason}:${m.file ? 1 : 0}:${m.ref}`}>
            {attachment ? `Its featured picture (attachment ${attachment})` : <code dir="ltr">{m.ref}</code>} {REASONS[m.reason]}
          </li>
        );
      })}
    </ul>
  );
}

/** Why a picture or file did not come, after its name. */
const REASONS: Record<MigrationMediaReason, string> = {
  'not-found': 'was not among the import’s files.',
  'download-failed': 'could not be downloaded.',
  refused: 'could not be added to Assets.',
  missing: 'was not included in the import.'
};

/** How many of each did not come: "2 pictures and a file are missing." */
function missingCount(missing: MigrationCleanupRow['missing']): string {
  const files = missing.filter((m) => m.file).length;
  const said = [
    [missing.length - files, 'picture'],
    [files, 'file']
  ].flatMap(([n, one]) => (n ? [n === 1 ? `1 ${one}` : `${n.toLocaleString('en')} ${one}s`] : []));
  return `${said.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing.`;
}
