import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, CircleAlert, FolderOpen, TriangleAlert } from 'lucide-react';
import type { CloudCopy, ConflictChoice, FileText as FileContent, ProjectSnapshot, SavedCopy } from '@shared/api';
import { api, getState, toast } from '../../store';
import type { ProjectState } from '@shared/types';
import { cloudCopySubject } from '../../lib/cloud-copies';
import {
  alignedParts,
  alignedRows,
  conflictPanes,
  fieldChanges,
  fieldsCaption,
  hunkRows,
  hunkStarts,
  mergeDiff,
  mergedText,
  mergeHunkLines,
  pairCaption,
  pairDiff,
  sameVersions,
  shownParts,
  shownVersions,
  versusCaption,
  type AlignedRow,
  type ConflictVersions,
  type FieldChange,
  type MergeDiff,
  type MergePick,
  type ShownPart
} from '../../lib/conflict-versions';
import { DisclosureMark, Spinner } from '../../components/ui';
import { GENERATED_DIR, defFile } from '@shared/component-paths';
import { instancesOf } from '@engine/tree';
import { plural } from './status';
import { capitalise, Disclosure, HealthRow } from './parts';

/** The project's own documents, by the names the app uses for them. */
const DOCUMENT_NAMES: Record<string, string> = {
  'siteorigin/site.json': 'Site settings',
  'siteorigin/tokens.json': 'Site styles',
  'siteorigin/assets.json': 'Asset library',
  'siteorigin/theme-lock.json': 'Theme record',
  'siteorigin/brief.json': 'Project brief',
  'siteorigin/tasks.json': 'Project tasks'
};

/** What a conflicted file holds, in the words the user knows it by. The path is shown beside it. */
export function conflictSubject(state: ProjectState, path: string): string {
  // A component's own generated file (a design's, or a theme component's) is named for its component, or, for one no
  // longer in the project, from the file's name: never just "Project file".
  const generated = path.startsWith(`${GENERATED_DIR}/`) && path.endsWith('.svelte');
  const design = generated ? Object.values(state.components).find((d) => defFile(d) === path) : undefined;
  if (design) return `${design.name} component file`;
  if (generated && !path.slice(GENERATED_DIR.length + 1).includes('/'))
    return `${capitalise(path.slice(GENERATED_DIR.length + 1, -'.svelte'.length).replace(/[-_]+/g, ' '))} component file`;
  // A project code component's own file is named for its component too.
  const code = path.startsWith('src/lib/siteorigin/custom/')
    ? Object.values(state.components).find((d) => d.kind === 'code' && d.sourcePath === path)
    : undefined;
  if (code) return `${code.name} code component file`;
  const page = /^siteorigin\/pages\/([^/]+)\.json$/.exec(path)?.[1];
  if (page) return Object.hasOwn(state.pages, page) ? `${state.pages[page].title} page` : 'Page file';
  const component = /^siteorigin\/components\/([^/]+)\//.exec(path)?.[1];
  // One no longer in the project (a saved copy from earlier, say) is named from its path.
  if (component)
    return Object.hasOwn(state.components, component)
      ? `${state.components[component].name} component`
      : `${capitalise(component.replace(/^[a-z]+\./, '').replace(/[-_.]+/g, ' '))} component`;
  if (Object.hasOwn(DOCUMENT_NAMES, path)) return DOCUMENT_NAMES[path];
  const route = /^src\/routes\/(.*)\+page\.svelte$/.exec(path)?.[1];
  const built = route === undefined ? undefined : Object.values(state.pages).find((p) => p.route === `/${route}`);
  if (built) return `${built.title} website file`;
  if (route !== undefined)
    return `${route ? capitalise(route.replace(/\/$/, '').split('/').pop()!.replace(/[-_]+/g, ' ')) : 'Home'} website file`;
  return 'Project file';
}

/** The SHA-256 of text as a file holds it (UTF-8), in hex: the bytes a conversion expects to find on disk. */
async function textDigest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A generated file's reason, without the word "generated". */
const conflictReason = (reason: string) =>
  reason === 'Generated file was edited outside SiteOrigin Builder. Restore it to resume generation.'
    ? 'Edited outside SiteOrigin Builder, which can’t update this file until it is restored.'
    : reason === 'Changed outside SiteOrigin Builder during an AI run.' ||
        reason === 'Changed outside SiteOrigin Builder during an interrupted AI run.'
      ? 'Changed outside SiteOrigin Builder while an AI request was working on it, so the request’s change to it was set aside, to go under Saved copies whichever version you choose.'
      : reason;

/** Where settling a conflict put the versions not used, said only for those it kept. */
export function keptAs(sides: SavedCopy['side'][]): string {
  const names = { external: 'the edited file', builder: 'SiteOrigin Builder’s version', attempted: 'the AI request’s attempted version' };
  const list = [...new Set(sides)].map((side) => names[side]);
  if (!list.length) return '';
  const joined = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0];
  return ` ${capitalise(joined)} ${list.length > 1 ? 'are' : 'is'} under Saved copies.`;
}

/** Why a version of a file is not shown as text. */
const NOT_SHOWN: Record<Exclude<FileContent['state'], 'text'>, string> = {
  missing: 'There is no file.',
  binary: 'This file is not text (a font or an image, say), so it can’t be shown here.',
  'too-large': 'This file is too large to show here.',
  unreadable: 'This file can’t be read.'
};

/** How far a line is indented, in character widths (a tab is two, as code is shown), so a wrapped line hangs under it. */
const indentOf = (line: string) => [...(/^[\t ]*/.exec(line)?.[0] ?? '')].reduce((n, ch) => n + (ch === '\t' ? 2 : 1), 0);

/**
 * One side of a pair laid side by side: the pair's rows (`side` says which line of each is this one's), the parts
 * shown (null: the whole files), the difference reached of `count`, the fields that differ with this side's values,
 * whether the text is shown (the fields can say it all), and how the side's text view joins the pair's (one scroll,
 * rows level).
 */
export interface PaneDiff {
  side: 'a' | 'b';
  rows: AlignedRow[];
  parts: ShownPart[] | null;
  step: number;
  count: number;
  /** Marks the difference reached, when there is more than one to step through. */
  marked: boolean;
  fields: ShownField[] | null;
  hidden: boolean;
  /** The id of this side's text, for the bar's File text fold to name what it shows. */
  textId: string;
  view: (el: HTMLPreElement | null) => void;
  onScroll: (side: 'a' | 'b', top: number) => void;
}

/** A field one version sets differently from the other, with this version's value. */
type ShownField = { label: string; value: string };

/** Unchanged lines folded away, said in their place. */
const foldText = (n: number) => `${n} unchanged line${n === 1 ? '' : 's'}`;

/** The fields a version sets differently, by name, each with its value here: what the choice comes down to. */
function VersionFields({ fields }: { fields: ShownField[] }) {
  return (
    <dl className="version-fields">
      {fields.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * One version of a file, as read-only text, or why it is not shown. One side of a pair (`pane`) is laid out row for row
 * with the other: each difference with a few lines around it and the unchanged lines between folded to a count (or the
 * whole files, when asked), a line only the other side has left as an empty row so the lines after it stay level, the
 * lines that differ marked (a bar and a tint), and the difference the pair's bar has reached labelled where it starts
 * and scrolled into view, in both at once. When the two differ only in fields the editor names (a page's title, say),
 * those fields and their values lead, and the text waits until asked for. Compared alone (`against`, named `versus`),
 * it does the same for itself, with its own way to the whole file. Alone (a saved copy), the caption counts its lines.
 * `hideLabel`: named by what holds it, so the caption shows only how it differs.
 */
export function VersionText({
  label,
  version,
  against,
  versus,
  pane,
  hideLabel
}: {
  label: string;
  version: FileContent | undefined;
  against?: FileContent;
  versus?: string;
  pane?: PaneDiff;
  hideLabel?: boolean;
}) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const labelId = useId();
  const textId = useId();
  const text = version?.state === 'text' ? version.text : null;
  const other = against?.state === 'text' ? against.text : null;
  const lines = useMemo(() => (text === null ? [] : text.split('\n')), [text]);
  const own = useMemo(() => (!pane && text !== null && other !== null ? pairDiff(text, other) : null), [pane, text, other]);
  const ownFields = useMemo(() => (own && text !== null && other !== null ? fieldChanges(other, text) : null), [own, text, other]);
  const [whole, setWhole] = useState(false);
  const [showText, setShowText] = useState(false);
  const ownFolded = useMemo(() => (own ? shownParts(own, 'a', lines.length) : null), [own, lines.length]);
  const ownStarts = useMemo(() => (own ? hunkStarts(own, 'a', lines.length) : []), [own, lines.length]);
  const parts = pane ? pane.parts : whole ? null : ownFolded;
  const hidden = pane ? pane.hidden : !!ownFields && !showText;
  const fields = pane ? pane.fields : (ownFields?.map((f) => ({ label: f.label, value: f.b })) ?? null);
  // Alone, it brings its first difference into view; a pair's panes are brought there together (usePair).
  useLayoutEffect(() => {
    if (!pane && !hidden && ownStarts.length) scrollToLine(preRef.current, `[data-line="${ownStarts[0]}"]`, 0);
  }, [pane, hidden, ownStarts, parts]);
  const count = pane
    ? null
    : own
      ? ownFields
        ? `Differs from ${versus ?? 'the other version'} in its ${fieldNames(ownFields)}`
        : versusCaption(own, versus ?? 'the other version')
      : text !== null && !against
        ? plural(lines.length, 'line')
        : null;
  const foldable = !!ownFolded?.some((p) => 'fold' in p);
  const indent = (i: number) => ({ '--indent': `${indentOf(lines[i])}ch` }) as CSSProperties;
  /** A line of this version, alone or compared with one: its own marks, a rule where the other has lines it lacks. */
  const ownLine = (i: number) => {
    const diff = own?.a;
    const changed = diff?.changed.has(i);
    const gap = diff?.gaps.has(i) ? ' gap-before' : i === lines.length - 1 && diff?.gaps.has(lines.length) ? ' gap-after' : '';
    return (
      <span key={i} data-line={i} className={`version-line${changed ? ' changed' : ''}${gap}`} style={indent(i)}>
        {gap === ' gap-before' && <span className="sr-only">Lines only in the other version go here. </span>}
        {changed && <span className="sr-only">Changed: </span>}
        {lines[i] || ' '}
        {gap === ' gap-after' && <span className="sr-only"> Lines only in the other version follow.</span>}
      </span>
    );
  };
  /**
   * A row of a pair: this side's line there, or an empty row where only the other side has lines. The difference
   * reached is labelled above its first row, on both sides, so it is told apart by more than its colour.
   */
  const pairRow = (p: PaneDiff, r: number) => {
    const row = p.rows[r];
    const i = row[p.side];
    const current = p.marked && row.hunk === p.step;
    const marker = current && (r === 0 || p.rows[r - 1].hunk !== row.hunk) && (
      <span key={`m${r}`} className="version-marker">
        Difference {p.step + 1} of {p.count}
      </span>
    );
    const line =
      i === null ? (
        <span key={`r${r}`} data-row={r} className={`version-line filler${current ? ' current' : ''}`}>
          {(r === 0 || p.rows[r - 1][p.side] !== null) && <span className="sr-only">Lines only in the other version go here.</span>}
        </span>
      ) : (
        <span
          key={`r${r}`}
          data-row={r}
          className={`version-line${row.hunk !== null ? ' changed' : ''}${current ? ' current' : ''}`}
          style={indent(i)}
        >
          {row.hunk !== null && <span className="sr-only">Changed: </span>}
          {lines[i] || ' '}
        </span>
      );
    return marker ? [marker, line] : line;
  };
  const extent = pane ? pane.rows.length : lines.length;
  return (
    <figure className="version-pane">
      <figcaption>
        <span id={labelId} className={hideLabel ? 'sr-only' : undefined}>
          {label}
        </span>
        {count && (
          <span className="version-count">
            {count}
            {/* The text, when the fields lead, is a fold; shown, it has its own way to the whole file. */}
            {!hidden && foldable && (
              <button className="version-next" aria-describedby={labelId} onClick={() => setWhole(!whole)}>
                {whole ? 'Show changes only' : 'Show whole file'}
              </button>
            )}
            {ownFields && (
              <button
                className="version-next"
                aria-describedby={labelId}
                aria-expanded={showText}
                aria-controls={showText ? textId : undefined}
                onClick={() => setShowText(!showText)}
              >
                <DisclosureMark />
                File text
              </button>
            )}
          </span>
        )}
      </figcaption>
      {/* After the caption, not in it: the figure is named by its caption, not by every value it holds. */}
      {fields && <VersionFields fields={fields} />}
      {hidden ? null : text !== null ? (
        <pre
          ref={(el) => {
            preRef.current = el;
            pane?.view(el);
          }}
          id={pane?.textId ?? textId}
          className="code-view"
          tabIndex={0}
          role="group"
          aria-labelledby={labelId}
          onScroll={pane ? (e) => pane.onScroll(pane.side, e.currentTarget.scrollTop) : undefined}
        >
          {(parts ?? [{ from: 0, to: extent }]).map((part) =>
            'fold' in part ? (
              <span key={`fold-${part.at}`} className="version-fold">
                {foldText(part.fold)}
              </span>
            ) : (
              Array.from({ length: part.to - part.from }, (_, k) => (pane ? pairRow(pane, part.from + k) : ownLine(part.from + k)))
            )
          )}
        </pre>
      ) : (
        <p className="version-missing">
          {version ? NOT_SHOWN[version.state as Exclude<FileContent['state'], 'text'>] : 'This file can’t be read.'}
        </p>
      )}
    </figure>
  );
}

/** The fields that differ, named in a sentence: "title", "title and description". */
const fieldNames = (fields: FieldChange[]) => {
  const names = [...new Set(fields.map((f) => f.label.toLowerCase()))];
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
};

/**
 * Scrolls a version's text to a line (or a pair's row), a couple of lines above it showing. The first difference, when it
 * is already in view from the top, is shown from the top: nothing above it is hidden. The scroll it settled on.
 */
function scrollToLine(pre: HTMLPreElement | null, selector: string, step: number): number | null {
  const found = pre?.querySelector<HTMLElement>(selector);
  if (!pre || !found) return null;
  // From the difference's label, when it has one; two lines of text above, by the text's own line height (a wrapped
  // line is taller than one).
  const line = found.previousElementSibling?.classList.contains('version-marker') ? (found.previousElementSibling as HTMLElement) : found;
  const lh = parseFloat(getComputedStyle(pre).lineHeight) || line.offsetHeight;
  pre.scrollTop = step === 0 && found.offsetTop + found.offsetHeight <= pre.clientHeight * 0.6 ? 0 : Math.max(0, line.offsetTop - 2 * lh);
  return pre.scrollTop;
}

/** Past this many rows (both panes read and written once each), a pair's rows are not levelled after wrapping. */
const LEVEL_LIMIT = 20000;

/**
 * Two versions compared once, for the panes side by side: their lines as rows (each difference padded to its longer
 * side), the parts shown, one step through the differences, one way to the whole files, and one scroll. A row that
 * wraps on one side is as tall on the other, so the two read level all the way down. When they differ only in fields
 * the editor names, those lead and the text is shown on request. Null until both are text.
 */
export function usePair(a: FileContent | undefined, b: FileContent | undefined) {
  const ta = a?.state === 'text' ? a.text : null;
  const tb = b?.state === 'text' ? b.text : null;
  const pair = useMemo(() => {
    if (ta === null || tb === null) return null;
    const diff = pairDiff(ta, tb);
    const rows = alignedRows(diff, ta.split('\n').length, tb.split('\n').length);
    return { diff, rows, starts: hunkRows(rows), folded: alignedParts(rows), fields: fieldChanges(ta, tb) };
  }, [ta, tb]);
  const [step, setStep] = useState(0);
  const [whole, setWhole] = useState(false);
  const [showText, setShowText] = useState(false);
  const textIds = useId();
  useEffect(() => setStep(0), [pair]);
  const views = useRef<{ a: HTMLPreElement | null; b: HTMLPreElement | null }>({ a: null, b: null });
  const level = () => {
    const { a: va, b: vb } = views.current;
    if (!va || !vb || !va.isConnected || !vb.isConnected) return;
    const ra = va.querySelectorAll<HTMLElement>('[data-row]');
    const rb = vb.querySelectorAll<HTMLElement>('[data-row]');
    if (ra.length !== rb.length || ra.length > LEVEL_LIMIT) return;
    // Written all at once after reading all at once: one layout, not one per row.
    for (const el of [...ra, ...rb]) el.style.minHeight = '';
    const heights = [...ra].map((el, k) => Math.max(el.offsetHeight, rb[k].offsetHeight));
    heights.forEach((h, k) => {
      ra[k].style.minHeight = `${h}px`;
      rb[k].style.minHeight = `${h}px`;
    });
  };
  useLayoutEffect(level, [pair, whole, showText]);
  // Both panes brought to the difference reached, after levelling: one scroll, so the rows beside each other match.
  useLayoutEffect(() => {
    const { a: va, b: vb } = views.current;
    if (!pair?.starts.length || !va?.isConnected) return;
    const top = scrollToLine(va, `[data-row="${pair.starts[Math.min(step, pair.starts.length - 1)]}"]`, step);
    if (vb?.isConnected && top !== null) vb.scrollTop = top;
  }, [pair, whole, step, showText]);
  // Levelled again when the panes change width (a narrower window wraps differently).
  useEffect(() => {
    const { a: va, b: vb } = views.current;
    if (!pair || !va?.isConnected || !vb?.isConnected) return;
    let width = [va.clientWidth, vb.clientWidth].join();
    const watch = new ResizeObserver(() => {
      const now = [va.clientWidth, vb.clientWidth].join();
      if (now !== width) ((width = now), level());
    });
    watch.observe(va);
    watch.observe(vb);
    return () => watch.disconnect();
  }, [pair, whole, showText]);
  if (!pair) return null;
  const { diff, rows, folded, fields } = pair;
  const count = diff.hunks.length;
  const hidden = !!fields && !showText;
  const onScroll = (side: 'a' | 'b', top: number) => {
    const other = views.current[side === 'a' ? 'b' : 'a'];
    if (other && Math.abs(other.scrollTop - top) >= 1) other.scrollTop = top;
  };
  const pane = (side: 'a' | 'b'): PaneDiff => ({
    side,
    rows,
    parts: whole ? null : folded,
    step,
    count,
    marked: count > 1,
    fields: fields?.map((f) => ({ label: f.label, value: side === 'a' ? f.a : f.b })) ?? null,
    hidden,
    textId: `${textIds}-${side}`,
    view: (el) => (views.current[side] = el),
    onScroll
  });
  return {
    diff,
    fields,
    step,
    whole,
    showText,
    foldable: folded.some((p) => 'fold' in p),
    next: () => count && setStep((step + 1) % count),
    previous: () => count && setStep((step - 1 + count) % count),
    toggleWhole: () => setWhole(!whole),
    toggleText: () => setShowText(!showText),
    a: pane('a'),
    b: pane('b')
  };
}

/**
 * What a compared pair has in common, said once across both panes: how they differ (`which`: what the two are
 * called; by field, when the fields say it all), the way back and forth through the differences, with the one reached
 * said, the way to the whole files, and, when the fields lead, the way to the text itself.
 */
export function DiffBar({ pair, which }: { pair: NonNullable<ReturnType<typeof usePair>>; which?: string }) {
  const id = useId();
  const count = pair.diff.hunks.length;
  const textShown = !pair.fields || pair.showText;
  return (
    <div className="versions-bar">
      <span id={id}>{pair.fields ? fieldsCaption(pair.fields, which) : pairCaption(pair.diff, which)}</span>
      {textShown && count > 1 && !pair.diff.a.approximate && (
        <span className="versions-steps" role="group" aria-labelledby={id}>
          <button className="version-next" aria-label="Previous difference" onClick={pair.previous}>
            <ArrowUp aria-hidden="true" />
            Previous
          </button>
          <span className="version-step" aria-live="polite">
            <span className="sr-only">Difference </span>
            {pair.step + 1} of {count}
          </span>
          <button className="version-next" aria-label="Next difference" onClick={pair.next}>
            Next
            <ArrowDown aria-hidden="true" />
          </button>
        </span>
      )}
      <span className="versions-tools">
        {textShown && pair.foldable && (
          <button className="version-next" onClick={pair.toggleWhole}>
            {pair.whole ? 'Show changes only' : 'Show whole files'}
          </button>
        )}
        {pair.fields && (
          <button
            className="version-next"
            aria-expanded={pair.showText}
            aria-controls={pair.showText ? `${pair.a.textId} ${pair.b.textId}` : undefined}
            onClick={pair.toggleText}
          >
            <DisclosureMark />
            File text
          </button>
        )}
      </span>
    </div>
  );
}

/** What a choice is doing while it runs, said on its button (keeping a deleted file says so: RUNNING_DELETED). */
const RUNNING: Record<ConflictChoice, string> = {
  keep: 'Keeping the file on disk…',
  restore: 'Putting back SiteOrigin Builder’s version…',
  convert: 'Converting…',
  remove: 'Removing…',
  merge: 'Using the merged version…'
};

/** No difference picked yet: each takes SiteOrigin Builder's lines. One list, so the merged file is made once for it. */
const NO_PICKS: MergePick[] = [];

/** What each pick of a merge's difference is called, in the order offered. */
const MERGE_PICKS: Array<{ pick: MergePick; label: string }> = [
  { pick: 'builder', label: 'SiteOrigin Builder’s' },
  { pick: 'disk', label: 'The file on disk’s' },
  { pick: 'both', label: 'Both' }
];

/** One side's lines of a merge's difference, or what stands for them where that side has none there. */
function MergeSide({ label, lines }: { label: string; lines: string[] }) {
  return (
    <figure className="version-pane">
      <figcaption>{label}</figcaption>
      {lines.length ? (
        <pre className="code-view" tabIndex={0} aria-label={label}>
          {lines.map((line, i) => (
            <span key={i} className="version-line changed" style={{ '--indent': `${indentOf(line)}ch` } as CSSProperties}>
              {line || ' '}
            </span>
          ))}
        </pre>
      ) : (
        <p className="version-missing">No lines here.</p>
      )}
    </figure>
  );
}

/**
 * The two versions merged difference by difference (#4624): each difference with SiteOrigin Builder's lines and the
 * file on disk's side by side, and a choice of either or both; under them the merged file as it will be, compared with
 * the file on disk, made again on every pick. `name`: the radio groups' name.
 */
function MergeEditor({
  merge,
  picks,
  onPick,
  merged,
  disk,
  held,
  name
}: {
  merge: MergeDiff;
  picks: readonly MergePick[];
  onPick: (k: number, pick: MergePick) => void;
  merged: string;
  disk: FileContent | undefined;
  /** A choice is being made: the picks are held until it is done. */
  held: boolean;
  name: string;
}) {
  const hunks = useMemo(() => mergeHunkLines(merge), [merge]);
  return (
    <div className="conflict-merge-body">
      <ol className="merge-hunks">
        {hunks.map((h, k) => (
          <li key={k}>
            <fieldset className="merge-hunk">
              <legend>
                Difference {k + 1} of {hunks.length}
              </legend>
              <div className="merge-sides">
                <MergeSide label="SiteOrigin Builder’s version" lines={h.builder} />
                <MergeSide label="The file on disk" lines={h.disk} />
              </div>
              <div className="merge-picks">
                <span className="merge-picks-label">Use</span>
                {MERGE_PICKS.map(({ pick, label }) => (
                  <label key={pick}>
                    <input
                      type="radio"
                      name={`${name}-${k}`}
                      value={pick}
                      checked={(picks[k] ?? 'builder') === pick}
                      aria-disabled={held || undefined}
                      onChange={() => onPick(k, pick)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
      <VersionText label="The merged version" version={{ state: 'text', text: merged }} against={disk} versus="the file on disk" />
    </div>
  );
}
const RUNNING_DELETED = 'Keeping the file deleted…';

/** A code component whose file was deleted outside the app, still in the project (#1540), with how many placements it has. */
export function deletedCodeOf(state: ProjectState, c: ProjectSnapshot['conflicts'][number]): { name: string; placements: number } | null {
  const id = c.deletedCode?.definitionId;
  const def = id && Object.hasOwn(state.components, id) ? state.components[id] : undefined;
  return def && def.sourcePath === c.path ? { name: def.name, placements: instancesOf(state, def.id).length } : null;
}

/**
 * A file in conflict: what it is and what happened, then each choice beside what it does and where the other version
 * goes. Compared, each version sits in the card of the choice that uses it, with the lines that differ marked. Both
 * choices weigh the same: whichever version is not used is kept under Saved copies. A conflict an AI request's
 * rollback left also shows what the request tried to save, for inspection only, in a fold that says it is kept too.
 */
export function ConflictRow({
  conflict: c,
  state,
  dir,
  busy,
  settling,
  readOnly,
  codeEnabled,
  recoveryNote,
  onResolve
}: {
  conflict: ProjectSnapshot['conflicts'][number];
  state: ProjectState;
  dir: string;
  busy: boolean;
  /** This row's choice is the one running. */
  settling: boolean;
  readOnly: boolean;
  /** Developer mode: a design's edited file can become a code component only with it on. */
  codeEnabled: boolean;
  /** The band's line saying the version not used is kept: every choice is described by it too. */
  recoveryNote: string;
  /**
   * `diskDeleted`: the file on disk was found deleted (from the start, or on comparing), so keeping it keeps it deleted.
   * `check` gives what a conversion or a merge expects to find on disk, and a merge's file; `onRefused` is told a
   * refusal of the choices that show their own (`changed`: the file on disk is no longer the one compared).
   */
  onResolve: (
    choice: ConflictChoice,
    check?: () => Promise<false | { expect?: string; content?: string }>,
    onRefused?: (message: string, changed?: boolean) => void,
    diskDeleted?: boolean
  ) => void;
}) {
  // An older snapshot without a kind: generated conflicts were the ones whose reason says so.
  const kind = c.kind ?? (c.reason.startsWith('Generated') ? 'generated' : 'canonical');
  const [versions, setVersions] = useState<ConflictVersions | 'loading' | null>(null);
  // Only the latest request's reply is shown; hiding the versions drops one still on its way.
  const asked = useRef(0);
  const subject = conflictSubject(state, c.path);
  const ids = useId();
  // Why the edited file did not become a code component, said beside that choice until another is made.
  const [refused, setRefused] = useState<string | null>(null);
  // Why the merged version was not used, said under the merge until another choice is made.
  const [mergeRefused, setMergeRefused] = useState<string | null>(null);
  const compareRef = useRef<HTMLButtonElement>(null);
  // The versions were shown but couldn't be read again before a choice: say so here, and choose nothing.
  const [recheck, setRecheck] = useState(false);
  // The choice pressed, said on its button while it runs.
  const [pending, setPending] = useState<ConflictChoice | null>(null);
  useEffect(() => {
    if (!busy) setPending(null);
  }, [busy]);
  const load = async () => {
    const ask = ++asked.current;
    setRecheck(false);
    setVersions('loading');
    const r = await api.project
      .compareConflict(c.path)
      .catch((e: Error) => ({ ok: false as const, message: e.message, builder: undefined, disk: undefined, attempted: undefined }));
    if (ask !== asked.current) return;
    if (!r.ok) {
      setVersions(null);
      return toast(r.message ?? 'The versions could not be read.', 'error');
    }
    setVersions(shownVersions(r));
  };
  const compare = () => {
    // Held while this row's choice is checked against the versions shown, and while the versions are being read.
    if (settling || versions === 'loading') return;
    if (!versions) return void load();
    ++asked.current;
    setRecheck(false);
    // A merge's refusal was of the versions hidden now: it goes with them.
    setMergeRefused(null);
    setVersions(null);
  };
  // Choices wait for versions still loading. With the versions shown, a choice is made against them: they are read
  // again first (the dialog held meanwhile), and one that changed, or can't be read, is shown and nothing is chosen.
  const held = busy || versions === 'loading';
  const choose = (choice: ConflictChoice) => {
    if (held) return;
    setRefused(null);
    setMergeRefused(null);
    const shown = versions;
    // A merge is made of the versions shown, as picked when it is chosen.
    const content = choice === 'merge' ? merged : null;
    if (choice === 'merge' && (content === null || !shown)) return;
    setPending(choice);
    const onRefused =
      choice === 'convert'
        ? setRefused
        : choice === 'merge'
          ? (message: string, changed?: boolean) => {
              setMergeRefused(message);
              // Saved again since it was compared: the versions are read again, to merge afresh. The merge goes while
              // they are read, so focus carries on from the row's Compare control.
              if (changed) {
                compareRef.current?.focus();
                void load();
              }
            }
          : undefined;
    if (!shown) return onResolve(choice, undefined, onRefused, diskDeleted);
    const check = async (): Promise<false | { expect?: string; content?: string }> => {
      const ask = ++asked.current;
      const opening = getState().snapshot?.workspaceKey;
      const r = await api.project.compareConflict(c.path).catch(() => null);
      // Only for the project it was asked in, and only the latest ask.
      if (ask !== asked.current || getState().snapshot?.workspaceKey !== opening) return false;
      if (!r?.ok) {
        setRecheck(true);
        return false;
      }
      if (!sameVersions(shown, shownVersions(r))) {
        setVersions(shownVersions(r));
        toast('The file changed since you compared the versions. Look again, then choose.', 'info');
        return false;
      }
      setRecheck(false);
      // A conversion or a merge takes exactly the file compared: read again just before, any other bytes there are refused.
      if (choice === 'merge' && shown.disk?.state === 'text' && content !== null)
        return { expect: await textDigest(shown.disk.text), content };
      return choice === 'convert' && shown.disk?.state === 'text' ? { expect: await textDigest(shown.disk.text) } : {};
    };
    onResolve(choice, check, onRefused, diskDeleted);
  };
  const shown = versions && versions !== 'loading' ? versions : null;
  const panes = shown ? conflictPanes(kind, shown) : [];
  // The two versions merged difference by difference (#4624), when both are text that can be matched line by line;
  // anything else is settled whole. Each difference starts as SiteOrigin Builder's.
  const merge = useMemo(() => (shown && !c.deletedCode ? mergeDiff(kind, shown) : null), [shown, kind, c.deletedCode]);
  // The picks belong to the differences they were made for: versions read again start afresh, in the same render.
  const [draft, setDraft] = useState<{ merge: MergeDiff | null; picks: MergePick[] }>({ merge: null, picks: [] });
  const picks = draft.merge === merge ? draft.picks : NO_PICKS;
  const merged = useMemo(() => (merge ? mergedText(merge, picks) : null), [merge, picks]);
  // SiteOrigin Builder's version and the file on disk, compared once: both panes mark the same differences, and the
  // bar above them counts and steps through them for both.
  const pair = usePair(shown?.builder, shown?.disk);
  /** A version, compared with the one it would replace (the other choice's), its differing lines marked. */
  // A component's own generated file is made from its component, not from the pages that place it.
  const componentFile = kind === 'generated' && c.path.startsWith(`${GENERATED_DIR}/`);
  const pane = (key: 'builder' | 'disk' | 'attempted') => {
    const p = panes.find((x) => x.key === key);
    if (!p) return null;
    // Named by the fold that holds it: its caption says only how it differs.
    if (key === 'attempted')
      return (
        <VersionText
          label="What the AI request tried to save"
          version={p.version}
          against={shown?.builder}
          versus="SiteOrigin Builder’s version"
          hideLabel
        />
      );
    return (
      <VersionText
        label={componentFile && key === 'builder' ? 'SiteOrigin Builder’s version, made from the component' : p.label}
        version={p.version}
        against={key === 'disk' ? shown?.builder : shown?.disk}
        pane={(key === 'builder' ? pair?.a : pair?.b) ?? undefined}
      />
    );
  };
  // The group's note says the version not used is kept under Saved copies; a choice says so only when there is none.
  // The file was deleted outside (known from the start, or found on comparing): keeping "the file on disk" keeps it deleted.
  const diskDeleted = !!c.diskMissing || shown?.disk?.state === 'missing';
  const noDisk = diskDeleted ? ' There’s no edited file on disk to save.' : '';
  const keepDoes = c.builderMissing
    ? 'Adds the file to the project as it is now. SiteOrigin Builder had no earlier version to save.'
    : diskDeleted
      ? 'The file was deleted outside SiteOrigin Builder, and this keeps it deleted.'
      : 'Uses the file as it was edited outside SiteOrigin Builder.';
  const restoreDoes =
    kind === 'generated'
      ? c.builderMissing
        ? `Removes the file, which your pages no longer make.${noDisk}`
        : componentFile
          ? `Makes the file again from its component.${noDisk} To keep a change, make it in the component.`
          : `Makes the file again from your pages.${noDisk} To keep a change, make it in the page or in a code component.`
      : c.builderMissing
        ? `Removes the file, which SiteOrigin Builder’s version doesn’t have.${noDisk}`
        : `${c.aiRun ? 'Uses the version from before the AI request.' : 'Puts back the version you had in SiteOrigin Builder.'}${noDisk}`;
  // A code component's file deleted outside the app (#1540): put back, or the component removed with its placements.
  const deleted = deletedCodeOf(state, c);
  const removeLabel = deleted
    ? deleted.placements
      ? `Remove ${deleted.name} and its ${deleted.placements === 1 ? 'placement' : `${deleted.placements} placements`}`
      : `Remove ${deleted.name}`
    : '';
  // What an AI request tried to save: not a choice, so it sits below them, across the row, named once by its fold,
  // with where it goes beside that name.
  const attempted = shown?.attempted !== undefined && (
    <div className="versions attempted">
      <Disclosure
        label={
          <span>
            The version the AI request tried to save
            {shown.attempted?.state !== 'unreadable' && <span className="health-fold-aside"> (to compare only, not a choice)</span>}
          </span>
        }
      >
        {pane('attempted')}
      </Disclosure>
    </div>
  );
  const button = (choice: ConflictChoice, label: string, unavailable = false) => {
    const running = settling && pending === choice;
    return (
      // Held, not disabled, while a choice is being made: focus stays where it was. The one running keeps its ink.
      <button
        className={`btn btn-sm${running ? ' running' : ''}`}
        aria-disabled={held || unavailable || undefined}
        aria-describedby={`${ids}-${choice}`}
        onClick={() => !unavailable && choose(choice)}
      >
        {running ? (
          <>
            <Spinner decorative />
            {choice === 'keep' && diskDeleted && !c.builderMissing ? RUNNING_DELETED : RUNNING[choice]}
          </>
        ) : (
          label
        )}
      </button>
    );
  };
  return (
    <HealthRow
      tone="danger"
      icon={<CircleAlert />}
      item={`conflict:${c.path}`}
      actions={
        <>
          <button
            ref={compareRef}
            className={`btn btn-sm${versions === 'loading' ? ' running' : ''}`}
            aria-expanded={!!shown}
            aria-disabled={settling || versions === 'loading' || undefined}
            onClick={() => void compare()}
          >
            {versions === 'loading' ? <Spinner decorative /> : <DisclosureMark />}
            {versions === 'loading' ? 'Reading versions…' : shown ? 'Hide versions' : 'Compare versions'}
          </button>
          {/* A file that is gone (a deleted code component's, or one deleted outside) is shown by its folder. */}
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => void api.projects.reveal(`${dir}/${deleted || diskDeleted ? c.path.slice(0, c.path.lastIndexOf('/')) : c.path}`)}
          >
            <FolderOpen aria-hidden="true" />
            Show in folder
          </button>
        </>
      }
      details={
        <>
          {/* The path runs the row's full width, under the actions, so a long one wraps less. */}
          <span className="health-path">{c.path}</span>
          {recheck && (
            <p className="health-hint health-recheck" role="status">
              The versions couldn’t be read again to check they haven’t changed.{' '}
              <button
                className="btn btn-sm"
                onClick={() => {
                  // This note goes once the versions are read again: carry on from the row's Compare control.
                  compareRef.current?.focus();
                  void load();
                }}
              >
                Compare again
              </button>
            </p>
          )}
          {/* Read-only, the versions can be compared, and the group's note says how a choice becomes possible. */}
          {readOnly ? (
            shown && (
              <div className="versions">
                {/* Nothing to choose here yet: the two are just "the versions". */}
                {pair && <DiffBar pair={pair} />}
                {pane('builder')}
                {pane('disk')}
                {attempted}
              </div>
            )
          ) : (
            <>
              <div
                className={`health-choices${shown ? ' compared' : ''}`}
                role="group"
                aria-label={
                  deleted
                    ? `Put back the ${subject}, or remove ${deleted.name}`
                    : kind === 'generated'
                      ? c.convert
                        ? `Restore or convert the ${subject}`
                        : `Restore the ${subject}`
                      : `Choose a version of the ${subject}`
                }
                aria-describedby={deleted ? undefined : recoveryNote}
              >
                {pair && !deleted && <DiffBar pair={pair} which={shown?.attempted !== undefined ? 'The two choices' : undefined} />}
                {deleted ? (
                  <>
                    <div className="health-choice">
                      {pane('builder')}
                      {button('restore', 'Put the file back')}
                      <span id={`${ids}-restore`}>Puts back the code SiteOrigin Builder last loaded for {deleted.name}.</span>
                    </div>
                    <div className="health-choice">
                      {button('remove', removeLabel)}
                      <span id={`${ids}-remove`}>
                        {deleted.placements
                          ? `Removes ${deleted.name} from the project, with everything in its placements. Undo puts them back.`
                          : `Removes ${deleted.name} from the project. Undo puts it back.`}
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    {/* SiteOrigin Builder's version first on every row, the version from outside beside it. */}
                    <div className="health-choice">
                      {pane('builder')}
                      {button(
                        'restore',
                        c.builderMissing ? 'Use SiteOrigin Builder’s version (remove the file)' : 'Use SiteOrigin Builder’s version'
                      )}
                      <span id={`${ids}-restore`}>{restoreDoes}</span>
                    </div>
                    {kind === 'canonical' && (
                      <div className="health-choice">
                        {pane('disk')}
                        {button('keep', diskDeleted && !c.builderMissing ? 'Keep the file deleted' : 'Keep the file on disk')}
                        <span id={`${ids}-keep`}>{keepDoes}</span>
                      </div>
                    )}
                  </>
                )}
                {kind === 'generated' && c.convert ? (
                  <div className="health-choice">
                    {pane('disk')}
                    {/* Shown without Developer mode too, held, with why: a choice left out would say nothing. */}
                    {button('convert', 'Convert to code component', !codeEnabled)}
                    <span id={`${ids}-convert`}>
                      {codeEnabled
                        ? 'Makes the edited file a code component that this component’s placements use.'
                        : 'Custom code needs Developer mode. Turn it on in App settings to make the edited file a code component.'}
                    </span>
                    {refused && (
                      <p className="health-hint health-refused" role="alert">
                        {refused}
                      </p>
                    )}
                  </div>
                ) : (
                  // A generated file with one way back: its edit is still shown, beside the choice that replaces it, and
                  // says why it is not a choice of its own.
                  kind === 'generated' &&
                  shown && (
                    <div className="health-choice view-only">
                      {pane('disk')}
                      <span>
                        {componentFile
                          ? 'Shown to compare only: a component’s file is made from the component.'
                          : 'Shown to compare only: a website file is made from your pages.'}
                        {!diskDeleted && ' Restoring it keeps this edited file under Saved copies.'}
                      </span>
                    </div>
                  )
                )}
              </div>
              {merge && merged !== null && (
                <div className="versions conflict-merge">
                  <Disclosure label="Merge the two, difference by difference">
                    <MergeEditor
                      merge={merge}
                      picks={picks}
                      onPick={(k, pick) => {
                        if (held) return;
                        setMergeRefused(null);
                        const next = [...picks];
                        next[k] = pick;
                        setDraft({ merge, picks: next });
                      }}
                      merged={merged}
                      disk={shown?.disk}
                      held={held}
                      name={`${ids}-merge`}
                    />
                    <div className="health-choice merge-choice">
                      {button('merge', 'Use the merged version')}
                      <span id={`${ids}-merge`}>
                        Writes the merged version to the file. The file on disk and SiteOrigin Builder’s version are kept under Saved
                        copies.
                      </span>
                    </div>
                  </Disclosure>
                </div>
              )}
              {/* Under the merge, not in its fold: a merge refused because the file changed is said while the versions
                  are read again, and after. */}
              {mergeRefused && (
                <p className="health-hint health-refused merge-refused" role="alert">
                  {mergeRefused}
                </p>
              )}
              {attempted}
            </>
          )}
        </>
      }
    >
      <strong>{subject}.</strong> {conflictReason(c.reason)}
    </HealthRow>
  );
}

/**
 * A cloud drive's conflict copy of a project document (#3836): what it is a copy of, then a choice of the original or
 * the copy, each beside what it does. Compared, each version sits in the card of the choice that keeps it, with the
 * lines that differ marked; a choice made then is checked against the copy compared, and one that changed since is
 * refused. Whichever version is not kept stays in the project: the original under Saved copies, the copy in the
 * recovery folder.
 */
export function CloudCopyRow({
  copy: c,
  state,
  dir,
  readOnly,
  note,
  busy,
  onSettling,
  onSettled
}: {
  copy: CloudCopy;
  state: ProjectState;
  dir: string;
  readOnly: boolean;
  note: string;
  /** A decision is being made in the dialog (this one or another): the choices are held until it is done. */
  busy: boolean;
  /** A choice is being made (true), or one did not go through (false): focus carries on from this row's place. */
  onSettling: (going: boolean) => void;
  /** What was done, said in the dialog's receipt; `savedOriginal`: the original went under Saved copies. */
  onSettled: (text: string, savedOriginal: boolean) => void;
}) {
  const [versions, setVersions] = useState<{ original: FileContent; copy: FileContent; token?: string } | 'loading' | null>(null);
  const [pending, setPending] = useState<'original' | 'copy' | null>(null);
  // Only the latest request's reply is shown; hiding the versions drops one still on its way.
  const asked = useRef(0);
  const ids = useId();
  const subject = cloudCopySubject(state, c);
  const load = async () => {
    const ask = ++asked.current;
    setVersions('loading');
    const r = await api.project
      .compareCloudCopy(c.path)
      .catch((e: Error) => ({ ok: false as const, message: e.message, original: undefined, copy: undefined, token: undefined }));
    if (ask !== asked.current) return;
    if (!r.ok || !r.original || !r.copy) {
      setVersions(null);
      return toast(r.message ?? 'The versions could not be read.', 'error');
    }
    setVersions({ original: r.original, copy: r.copy, token: r.token });
  };
  const compare = () => {
    if (pending || versions === 'loading') return;
    if (!versions) return void load();
    ++asked.current;
    setVersions(null);
  };
  const shown = versions && versions !== 'loading' ? versions : null;
  // Compared once, so both panes mark the same differences and one bar steps through them.
  const pair = usePair(shown?.original, shown?.copy);
  const held = busy || !!pending || versions === 'loading';
  const choose = async (choice: 'original' | 'copy') => {
    if (held) return;
    setPending(choice);
    const opening = getState().snapshot?.workspaceKey ?? '';
    // The versions compared are the ones chosen between: either changed since is refused, and compared again.
    const expect = shown?.token;
    onSettling(true);
    const r = await api.project
      .resolveCloudCopy(c.path, choice, { expect, opening })
      .catch((e: Error) => ({ ok: false as const, message: e.message, movedTo: undefined, saved: undefined }));
    setPending(null);
    if (!r.ok) {
      onSettling(false);
      if (shown) void load();
      return toast(r.message ?? 'The copy could not be settled.', 'error');
    }
    const where = r.movedTo ? ` The copy was moved to ${r.movedTo}.` : '';
    const kept = r.saved ? ' The version it replaced is under Saved copies.' : '';
    onSettled(
      r.message ?? (choice === 'copy' ? `Kept the copy of the ${subject}.${where}${kept}` : `Kept the ${subject} as it was.${where}`),
      !!r.saved
    );
  };
  const button = (choice: 'original' | 'copy', label: string) => (
    // Held, not disabled, while a choice is being made: focus stays where it was.
    <button
      className={`btn btn-sm${pending === choice ? ' running' : ''}`}
      aria-disabled={held || undefined}
      aria-describedby={`${ids}-${choice}`}
      onClick={() => void choose(choice)}
    >
      {pending === choice ? (
        <>
          <Spinner decorative />
          {choice === 'copy' ? 'Keeping the copy…' : 'Keeping the original…'}
        </>
      ) : (
        label
      )}
    </button>
  );
  const originalPane = shown && (
    <VersionText label="Original, in the project" version={shown.original} against={shown.copy} pane={pair?.a ?? undefined} />
  );
  const copyPane = shown && <VersionText label="Cloud copy" version={shown.copy} against={shown.original} pane={pair?.b ?? undefined} />;
  return (
    <HealthRow
      tone="warn"
      icon={<TriangleAlert />}
      item={`cloud:${c.path}`}
      actions={
        <>
          <button
            className={`btn btn-sm${versions === 'loading' ? ' running' : ''}`}
            aria-expanded={!!shown}
            aria-disabled={!!pending || versions === 'loading' || undefined}
            onClick={compare}
          >
            {versions === 'loading' ? <Spinner decorative /> : <DisclosureMark />}
            {versions === 'loading' ? 'Reading versions…' : shown ? 'Hide versions' : 'Compare versions'}
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => void api.projects.reveal(`${dir}/${c.path}`)}>
            <FolderOpen aria-hidden="true" />
            Show in folder
          </button>
        </>
      }
      details={
        <>
          <span className="health-path">{c.path}</span>
          {/* Read-only, the versions can be compared, and the group's note says how a choice becomes possible. */}
          {readOnly ? (
            shown && (
              <div className="versions">
                {pair && <DiffBar pair={pair} />}
                {originalPane}
                {copyPane}
              </div>
            )
          ) : (
            <div
              className={`health-choices${shown ? ' compared' : ''}`}
              role="group"
              aria-label={`Keep the original or the copy of the ${subject}`}
              aria-describedby={note}
            >
              {pair && <DiffBar pair={pair} />}
              <div className="health-choice">
                {originalPane}
                {button('original', c.originalMissing ? 'Leave it out' : 'Keep the original')}
                <span id={`${ids}-original`}>
                  {c.originalMissing ? 'Keeps the project without it, as it is now.' : 'Keeps the project as it is.'} The copy goes to the
                  project’s recovery folder.
                </span>
              </div>
              <div className="health-choice">
                {copyPane}
                {button('copy', c.originalMissing ? 'Put the copy back' : 'Keep the copy')}
                <span id={`${ids}-copy`}>
                  {c.originalMissing
                    ? 'Adds the copy to the project, as a step Undo takes back. The copy file goes to the recovery folder.'
                    : 'Uses the copy in place of the original, as a step Undo takes back. The original goes to Saved copies, and the copy file to the recovery folder.'}
                </span>
              </div>
            </div>
          )}
        </>
      }
    >
      {/* The band says what a cloud drive did; the row names what it did it to, and an original gone since. */}
      <strong>{subject}.</strong>
      {c.originalMissing && ' The original was removed after the drive made this copy.'}
    </HealthRow>
  );
}

/**
 * The versions not used when conflicts were settled: still there to read, find in the folder, or take off the list.
 * Listed newest first under the day each was saved, so a copy from an earlier day says which day. A copy taken off
 * the list while the dialog is open leaves a line in its place with Undo, until it is put back or the dialog closes.
 */
