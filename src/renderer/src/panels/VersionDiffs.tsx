import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileText, VersionDiff, VersionReviewItem } from '@shared/api';
import { ChevronRight } from 'lucide-react';
import { api, useStore } from '../store';
import { Disclosure } from '../components/Disclosure';
import { Spinner } from '../components/ui';
import { plural } from '../lib/storage';
import { sideSummary, versionLineDiff } from '../lib/version-diff';

/** What each kind of change is called on its row. */
const CHANGE: Record<VersionReviewItem['change'], { word: string; tone: string }> = {
  back: { word: 'Comes back', tone: 'green' },
  gone: { word: 'Removed', tone: 'red' },
  changed: { word: 'Changed', tone: 'amber' },
  kept: { word: 'Not restored', tone: '' }
};

type Loaded = { state: 'loading' } | { state: 'failed'; message: string } | { state: 'done'; diff: Extract<VersionDiff, { ok: true }> };

/**
 * The files a saved version's review found differing, each opening on how it differs line by line (#4620): read only
 * when opened. Mounted afresh for each review shown (keyed by the caller), and a read that answers once this list has
 * gone (Back, another version, its pages) is dropped, and those still waiting their turn are told not to start.
 * Outside Developer mode the list, with its project paths and raw document lines, is folded away under Technical
 * details, closed, so the plain summary above it leads (#5246).
 */
export function VersionDiffs({ versionId, items, workspaceKey }: { versionId: string; items: VersionReviewItem[]; workspaceKey: string }) {
  const developer = useStore((s) => !!s.settings?.developerMode);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const alive = useRef(true);
  const waiting = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (waiting.current) void api.project.cancelVersionDiffs(workspaceKey).catch(() => undefined);
    };
  }, [workspaceKey]);

  const load = (path: string) => {
    if (loaded[path] && loaded[path].state !== 'failed') return;
    setLoaded((l) => ({ ...l, [path]: { state: 'loading' } }));
    waiting.current++;
    void api.project
      .versionDiff(versionId, path, workspaceKey)
      .catch((e: Error): VersionDiff => ({ ok: false, message: e.message }))
      .then((r) => {
        waiting.current--;
        if (!alive.current) return;
        setLoaded((l) => ({ ...l, [path]: r.ok ? { state: 'done', diff: r } : { state: 'failed', message: r.message } }));
      });
  };

  if (!items.length) return null;
  const lead = items.length === 1 ? 'The file that differs, line by line:' : `The ${items.length} files that differ, line by line:`;
  const list = (
    <ul>
      {items.map((item) => {
        const at = loaded[item.path];
        const change = CHANGE[item.change];
        return (
          <li key={item.path} data-path={item.path}>
            <details onToggle={(e) => e.currentTarget.open && load(item.path)}>
              <summary>
                <ChevronRight className="version-diff-chevron" aria-hidden="true" />
                <span className="version-diff-name">
                  <span>{item.label}</span>
                  {item.label !== item.path && <code className="muted">{item.path}</code>}
                </span>
                <span className={`badge${change.tone ? ` ${change.tone}` : ''}`}>{change.word}</span>
              </summary>
              {item.change === 'kept' && <p className="muted">Restoring leaves this file as it is now.</p>}
              {!at || at.state === 'loading' ? (
                <p className="version-loading">
                  <Spinner decorative /> Reading both versions of the file…
                </p>
              ) : at.state === 'failed' ? (
                <p className="muted" role="alert">
                  It couldn’t be compared: {at.message}{' '}
                  <button type="button" className="link" onClick={() => load(item.path)}>
                    Try again
                  </button>
                </p>
              ) : (
                <FileDiff now={at.diff.now} saved={at.diff.saved} kept={item.change === 'kept'} />
              )}
            </details>
          </li>
        );
      })}
    </ul>
  );
  if (!developer)
    return (
      <section className="version-diffs" data-testid="version-diffs">
        <Disclosure className="version-diffs-details" summary="Technical details">
          <p className="version-review-lead">{lead}</p>
          {list}
        </Disclosure>
      </section>
    );
  return (
    <section className="version-diffs" data-testid="version-diffs" aria-labelledby="version-diffs-head">
      <p id="version-diffs-head" className="version-review-lead">
        {lead}
      </p>
      {list}
    </section>
  );
}

/** A file's text for a diff: a file not there is empty, so all of the other side's lines show as coming or going. */
const textFor = (side: FileText): string | null => (side.state === 'text' ? side.text : side.state === 'missing' ? '' : null);

/** How one file differs: line by line where both sides are text, otherwise what each side holds. `kept`: a file
 *  restoring leaves as it is, so the lines are only what differs, not what restoring does. */
function FileDiff({ now, saved, kept }: { now: FileText; saved: FileText; kept: boolean }) {
  const a = textFor(now);
  const b = textFor(saved);
  const diff = useMemo(() => (a !== null && b !== null ? versionLineDiff(a, b) : null), [a, b]);
  const sides = () => `Your site now has ${sideSummary(now)}, and this version has ${sideSummary(saved)}.`;
  if (now.state === 'missing' && saved.state === 'missing')
    return <p className="muted version-diff-note">Neither your site now nor this version has this file any more.</p>;
  if (!diff || diff.tooLong)
    return (
      <p className="muted version-diff-note">
        {diff ? 'Too many lines to compare line by line.' : 'It isn’t compared line by line.'} {sides()}
      </p>
    );
  if (!diff.rows.some((r) => r.kind === 'removed' || r.kind === 'added'))
    return (
      <p className="muted version-diff-note">
        {now.state !== saved.state
          ? sides()
          : a === b
            ? 'The contents are the same.'
            : 'The lines are the same: only a line break at the end of the file differs.'}
      </p>
    );
  const counts = diff.approximate
    ? 'The file is too long to match line by line, so everything between the first and last difference is marked'
    : kept
      ? `Your site has ${plural(diff.removed, 'line', 'lines')} (−) where this version has ${plural(diff.added, 'line', 'lines')} (+)`
      : `Restoring removes ${plural(diff.removed, 'line', 'lines')} (−) and adds ${plural(diff.added, 'line', 'lines')} (+)`;
  return (
    <>
      <p className="muted version-diff-note">{counts}.</p>
      <ol className="version-diff" aria-label="Line by line">
        {diff.rows.map((row, i) =>
          row.kind === 'skipped' ? (
            <li key={i} className="skipped">
              {plural(row.lines, 'unchanged line', 'unchanged lines')}
            </li>
          ) : (
            <li key={i} className={row.kind}>
              <span className="version-diff-mark" aria-hidden="true">
                {row.kind === 'removed' ? '−' : row.kind === 'added' ? '+' : ' '}
              </span>
              <span className="version-diff-line">
                <span className="sr-only">{row.kind === 'removed' ? 'Removed line' : row.kind === 'added' ? 'Added line' : 'Line'} </span>
                {row.line}
              </span>
              <code>{row.text}</code>
            </li>
          )
        )}
        {diff.hidden > 0 && <li className="more">{plural(diff.hidden, 'more line', 'more lines')} not shown</li>}
      </ol>
    </>
  );
}
