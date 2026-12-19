import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, CircleAlert, FolderOpen, TriangleAlert } from 'lucide-react';
import type { CloudCopy, ConflictChoice, FileText as FileContent, ProjectSnapshot, SavedCopy } from '@shared/api';
import { api, getState, toast } from '../../store';
import type { ProjectState } from '@shared/types';
import { cloudCopySubject, DOCUMENT_NAMES } from '../../lib/cloud-copies';
import {
  alignedParts,
  alignedRows,
  conflictPanes,
  fieldChanges,
  fieldsCaption,
  hunkRows,
  hunkStarts,
  mergeDiff,
  duplicateMembers,
  mergedRows,
  mergedText,
  mergeHunks,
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
  type MergedRow,
  type MergeHunk,
  type MergePick,
  type ShownPart
} from '../../lib/conflict-versions';
import { DisclosureMark, Spinner } from '../../components/ui';
import { GENERATED_DIR, defFile } from '@shared/component-paths';
import { instancesOf } from '@engine/tree';
import { plural } from './status';
import { capitalise, Disclosure, HealthRow } from './parts';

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
  reason === 'Generated file was edited outside SiteOrigin Studio. Restore it to resume generation.'
    ? 'Edited outside SiteOrigin Studio, which can’t update this file until it is restored.'
    : reason === 'Changed outside SiteOrigin Studio during an AI run.' ||
        reason === 'Changed outside SiteOrigin Studio during an interrupted AI run.'
      ? 'Changed outside SiteOrigin Studio while an AI request was working on it, so the request’s change to it was set aside, to go under Saved copies whichever version you choose.'
      : reason;

/** Where settling a conflict put the versions not used, said only for those it kept. */
export function keptAs(sides: SavedCopy['side'][]): string {
  const names = { external: 'the edited file', builder: 'SiteOrigin Studio’s version', attempted: 'the AI request’s attempted version' };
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
  restore: 'Putting back SiteOrigin Studio’s version…',
  convert: 'Converting…',
  remove: 'Removing…',
  merge: 'Using the merged version…'
};

/** A version's text, or null when it is not text. */
const textOf = (t: ConflictVersions['builder']) => (t?.state === 'text' ? t.text : null);

/** No difference chosen yet: each keeps SiteOrigin Studio's lines. One list, so the merged file is made once for it. */
const NO_PICKS: Array<MergePick | undefined> = [];

/** What each side of a merge is called, on its card and wherever a pick is said. */
const SIDE_NAMES = { builder: 'SiteOrigin Studio’s version', disk: 'The file on disk' } as const;

/** Where a difference's lines in the merged version come from, said beside its words. */
const SOURCE: Record<MergePick, string> = {
  builder: 'From SiteOrigin Studio’s version',
  disk: 'From the file on disk',
  both: 'Both, SiteOrigin Studio’s first'
};
/** Where a difference not chosen yet takes its lines from, said as plainly: the default, not a choice. */
const NOT_CHOSEN = 'SiteOrigin Studio’s version by default';
/** The same, as the merged file labels a difference: "Difference 1, from the file on disk". */
const MARKED: Record<MergePick | 'none', string> = {
  builder: 'from SiteOrigin Studio’s version',
  disk: 'from the file on disk',
  both: 'both, SiteOrigin Studio’s first',
  none: 'SiteOrigin Studio’s version by default'
};

/** A run of phrases joined as a sentence says them: "a", "a and b", "a, b and c". */
const sayList = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : (items[0] ?? '');

/**
 * How many differences were chosen from each side, and those chosen said as a sentence's run: "2 from the file on
 * disk and 1 with both".
 */
function pickCounts(
  picks: readonly (MergePick | undefined)[],
  count: number
): { chosen: number; said: string; n: Record<MergePick, number> } {
  const n = { builder: 0, disk: 0, both: 0 };
  for (let k = 0; k < count; k++) {
    const p = picks[k];
    if (p) n[p]++;
  }
  const said = sayList(
    [
      n.disk ? `${n.disk} from the file on disk` : '',
      n.builder ? `${n.builder} from SiteOrigin Studio’s version` : '',
      n.both ? `${n.both} with both` : ''
    ].filter(Boolean)
  );
  return { chosen: n.builder + n.disk + n.both, said, n };
}

/**
 * The merge's tally, over its differences: how many have been chosen and from where, and that any left keep
 * SiteOrigin Studio's lines until they are chosen, so someone coming back can tell a choice from a starting point.
 */
function mergeTally(picks: readonly (MergePick | undefined)[], count: number): string {
  const { chosen, said, n } = pickCounts(picks, count);
  if (count === 1) {
    const pick = picks[0];
    if (!pick) return 'Choose which version to keep. If you leave the choice open, SiteOrigin Studio’s version is used.';
    return pick === 'both'
      ? 'Chosen: both, SiteOrigin Studio’s first.'
      : `Chosen: ${pick === 'disk' ? 'the file on disk' : 'SiteOrigin Studio’s version'}.`;
  }
  if (!chosen)
    return 'Choose which version to keep for each difference. Where you leave the choice open, SiteOrigin Studio’s version is used.';
  // Counted, never read off the list: a difference not chosen yet is a hole in it, which every() would pass over.
  const one = (['disk', 'builder', 'both'] as const).find((p) => n[p] === count);
  if (one)
    return `All ${count} chosen, all ${one === 'disk' ? 'from the file on disk' : one === 'builder' ? 'from SiteOrigin Studio’s version' : 'with both'}.`;
  if (chosen === count) return `All ${count} chosen: ${said}.`;
  const left = count - chosen;
  return `${chosen} of ${count} chosen: ${said}. The other ${left === 1 ? 'one uses' : `${left} use`} SiteOrigin Studio’s version until you choose.`;
}

/** A side's lines, or what stands for them where that side has none in this difference. */
function MergeLines({ lines, id }: { lines: string[]; id: string }) {
  return lines.length ? (
    <span id={id} className="merge-option-code">
      {lines.map((line, i) => (
        <span key={i} className="merge-option-line" style={{ '--indent': `${indentOf(line)}ch` } as CSSProperties}>
          {line || ' '}
        </span>
      ))}
    </span>
  ) : (
    <span id={id} className="merge-option-none">
      Nothing here in this version
    </span>
  );
}

/** Fields set to text, each by its name with its words, as a side's or a result's: never the file's syntax. */
function Fields({ fields, id }: { fields: Array<{ name: string; value: string }>; id?: string }) {
  return fields.length ? (
    <span id={id} className="merge-fields">
      {fields.map((f, i) => (
        <span key={i} className="merge-field">
          <span className="merge-field-name">{f.name}</span> <Words text={f.value} />
        </span>
      ))}
    </span>
  ) : (
    <span id={id} className="merge-option-none">
      Nothing here in this version
    </span>
  );
}

/** A field's text as the merge shows it: the words, or what stands for empty text. */
const Words = ({ text, id }: { text: string; id?: string }) =>
  text.trim() ? (
    <span id={id} className="merge-option-value">
      {text}
    </span>
  ) : (
    <span id={id} className="merge-option-value empty">
      Empty
    </span>
  );

/**
 * One side of a merge's difference as a choice: the card is the radio's label, with the side's name beside the radio
 * and its words or lines under it, so the control sits on the words it keeps. Chosen, it takes the house picked-option
 * face (raised, with an accent ring) and says it is used; the side left out steps back, dashed, and says so in words.
 * Its accessible name is the side's name, and its words describe it.
 */
function MergeOption({
  side,
  hunk,
  pick,
  name,
  held,
  onPick,
  error
}: {
  side: 'builder' | 'disk';
  hunk: MergeHunk;
  /** The difference's pick, undefined while it is not chosen. */
  pick: MergePick | undefined;
  name: string;
  held: boolean;
  onPick: () => void;
  /** The difference's error, when its pick makes a file that can't be used: said with the radio chosen. */
  error?: string;
}) {
  const ids = useId();
  const used = pick === side || pick === 'both';
  const state = !pick ? '' : used ? ' used' : ' left-out';
  return (
    <label className={`merge-option${state}`}>
      <span className="merge-option-head">
        <input
          type="radio"
          name={name}
          value={side}
          checked={pick === side}
          aria-labelledby={`${ids}-name`}
          aria-describedby={error && pick === side ? `${ids}-words ${error}` : `${ids}-words`}
          aria-disabled={held || undefined}
          onChange={onPick}
        />
        <span id={`${ids}-name`} className="merge-option-name">
          {SIDE_NAMES[side]}
        </span>
        {pick && (
          <span className="merge-option-state">
            {used ? (
              <>
                <Check aria-hidden="true" />
                {pick === 'both' ? (side === 'builder' ? 'Used, first' : 'Used, second') : 'Used'}
              </>
            ) : (
              'Left out'
            )}
          </span>
        )}
      </span>
      {hunk.values ? (
        <Words text={hunk.values[side]} id={`${ids}-words`} />
      ) : hunk.fields ? (
        <Fields fields={hunk.fields[side]} id={`${ids}-words`} />
      ) : (
        <MergeLines lines={hunk[side]} id={`${ids}-words`} />
      )}
    </label>
  );
}

/**
 * The merged version as the file it will be: every line, the unchanged ones folded around the differences, each
 * difference labelled with where its lines came from. Shown on request under the words the merge keeps.
 */
function MergedFile({ rows, picks, id }: { rows: MergedRow[]; picks: readonly (MergePick | undefined)[]; id: string }) {
  const [whole, setWhole] = useState(false);
  const parts = useMemo(() => alignedParts(rows.map((r) => ({ a: null, b: null, hunk: r.hunk }))), [rows]);
  const foldable = parts.some((p) => 'fold' in p);
  const line = (i: number) => {
    const row = rows[i];
    const starts = row.hunk !== null && (i === 0 || rows[i - 1].hunk !== row.hunk);
    // Both's second side is marked where it starts, so the two are told apart in the file too.
    const turns = !starts && row.hunk !== null && row.side !== rows[i - 1].side;
    const pick = row.hunk === null ? 'none' : (picks[row.hunk] ?? 'none');
    const marker = (starts || turns) && (
      <span key={`m${i}`} className={`version-marker merge-file-marker${pick === 'none' ? ' default' : ''}`}>
        {turns
          ? `Difference ${row.hunk! + 1} continues with the file on disk’s lines`
          : `Difference ${row.hunk! + 1}, ${MARKED[pick]}${row.empty ? ', which has nothing here' : ''}`}
      </span>
    );
    if (row.empty) return marker;
    const el = (
      <span
        key={i}
        className={`version-line${row.hunk !== null ? ' changed' : ''}`}
        style={{ '--indent': `${indentOf(row.text)}ch` } as CSSProperties}
      >
        {row.text || ' '}
      </span>
    );
    return marker ? [marker, el] : el;
  };
  return (
    <div className="merge-file">
      {foldable && (
        <button className="version-next merge-file-whole" onClick={() => setWhole(!whole)}>
          {whole ? 'Show changes only' : 'Show whole file'}
        </button>
      )}
      <pre id={id} className="code-view" tabIndex={0} role="group" aria-label="The merged file">
        {(whole ? [{ from: 0, to: rows.length }] : parts).map((part) =>
          'fold' in part ? (
            <span key={`fold-${part.at}`} className="version-fold">
              {foldText(part.fold)}
            </span>
          ) : (
            Array.from({ length: part.to - part.from }, (_, k) => line(part.from + k))
          )
        )}
      </pre>
    </div>
  );
}

/**
 * The two versions merged difference by difference (#4624, #6862). The tally says what has been chosen and from where.
 * Each difference is named by what it changes (a title, a heading) and offers its two sides as cards, each the choice
 * that keeps it, with Both under them; none is chosen until the author chooses, and one left unchosen keeps SiteOrigin
 * Studio's lines. Under them, the page after the merge: each difference's surviving words beside where they came
 * from, the whole merged file on request, and the choice that writes it, saying what it writes. `name`: the radio
 * groups' name.
 */
function MergeEditor({
  merge,
  picks,
  onPick,
  merged,
  shown,
  subject,
  path,
  held,
  name,
  commit
}: {
  merge: MergeDiff;
  picks: readonly (MergePick | undefined)[];
  onPick: (k: number, pick: MergePick) => void;
  merged: string;
  shown: ConflictVersions;
  /** What the file is, in the words the user knows it by ("About page"). */
  subject: string;
  path: string;
  /** A choice is being made: the picks are held until it is done. */
  held: boolean;
  name: string;
  /** The button that writes the merged version, held with `invalid` when it can't be written. */
  commit: (invalid: boolean, describedBy: string) => ReactNode;
}) {
  const ids = useId();
  const hunks = useMemo(() => mergeHunks(merge), [merge]);
  const rows = useMemo(() => mergedRows(merge, picks as MergePick[]), [merge, picks]);
  const [showFile, setShowFile] = useState(false);
  const count = hunks.length;
  const pickOf = (k: number) => picks[k];
  // A project document must still be JSON: a merge that isn't (Both on two last members, say, with no comma between)
  // is said here, naming the differences kept both ways that make it so, before anything is pressed.
  // The differences whose Both makes it so are marked where they were chosen, and the merge isn't written until then.
  // A merge that is JSON but sets one field twice in one place (a field moved and changed, taken from both sides) is
  // held too: the document would keep the last, whatever the result says it kept.
  const invalid = useMemo((): { culprits: Map<number, string>; message: string } | null => {
    if (!path.endsWith('.json')) return null;
    const culprits = new Map<number, string>();
    if (!parses(merged)) {
      // Each Both tried alone, every other Both as SiteOrigin Studio's: those that break the file on their own.
      const base = picks.map((p) => (p === 'both' ? 'builder' : p)) as MergePick[];
      if (parses(mergedText(merge, base)))
        for (const k of hunks.keys())
          if (picks[k] === 'both') {
            const one = [...base];
            one[k] = 'both';
            if (!parses(mergedText(merge, one)))
              culprits.set(k, 'Both together don’t make a file SiteOrigin Studio can read. Choose one version.');
          }
      const named = sayList([...culprits.keys()].map((k) => `difference ${k + 1}`));
      return {
        culprits,
        message: culprits.size
          ? `Choose one version of ${named} first: keeping both doesn’t make a file SiteOrigin Studio can read.`
          : 'These choices don’t make a file SiteOrigin Studio can read. Choose differently for some of the differences, or use one version whole.'
      };
    }
    // Only what the merge makes: a field one version already sets twice is that version's own, written as it was by
    // either whole choice, so a merge equal to it, or keeping it, is never blamed on a pick.
    const own = new Set(
      [textOf(shown.builder), textOf(shown.disk)].flatMap((t) => (t === null ? [] : duplicateMembers(t).map((d) => `${d.path}\0${d.key}`)))
    );
    const lines = rows.filter((r) => !r.empty);
    // What to do, said as the outcome wanted, so either difference can be the one changed and neither is re-chosen
    // for nothing: "Differences 1 and 2 both set the title. Keep it in just one of them."
    const said: string[] = [];
    for (const d of duplicateMembers(merged)) {
      if (own.has(`${d.path}\0${d.key}`)) continue;
      const from = [...new Set(d.lines.map((l) => lines[l]?.hunk).filter((k): k is number => k !== null && k !== undefined))];
      if (!from.length) continue;
      const field = d.name.toLowerCase();
      const nums = from.map((k) => `${k + 1}`);
      said.push(
        from.length > 1
          ? `Differences ${sayList(nums)} each set the ${field}, and the file keeps only one. Keep it in just one of them.`
          : `Difference ${nums[0]} sets the ${field} the file already sets, and the file keeps only one. Choose ${picks[from[0]] === 'disk' ? 'SiteOrigin Studio’s version' : picks[from[0]] === 'both' ? 'one version' : 'the file on disk'} there.`
      );
      for (const k of from) {
        const others = from.filter((o) => o !== k);
        // The choice that leaves one, named: the other side where this difference's own pick sets it again.
        const instead = picks[k] === 'disk' ? 'SiteOrigin Studio’s version' : picks[k] === 'both' ? 'one version' : 'the file on disk';
        culprits.set(
          k,
          others.length
            ? `Difference ${sayList(others.map((o) => `${o + 1}`))} also sets the ${field} here, and the file keeps only one. Choose so just one of them does.`
            : `The file already sets the ${field} here. Choose ${instead} to keep one ${field}.`
        );
      }
    }
    return said.length ? { culprits, message: said.join(' ') } : null;
  }, [path, merged, hunks, picks, merge, rows, shown]);
  const { chosen, n } = pickCounts(picks, count);
  // What is written, by where its differences come from: one not chosen keeps SiteOrigin Studio's lines.
  const differences = (m: number) => `${m} ${m === 1 ? 'difference' : 'differences'}`;
  const written = [
    n.disk ? `${differences(n.disk)} from the file on disk` : '',
    n.builder + count - chosen
      ? `${n.disk ? n.builder + count - chosen : differences(n.builder + count - chosen)} from SiteOrigin Studio’s version`
      : '',
    n.both ? `${n.disk || n.builder + count - chosen ? n.both : differences(n.both)} with both versions` : ''
  ].filter(Boolean);
  const sameAs =
    shown.builder?.state === 'text' && merged === shown.builder.text
      ? 'builder'
      : shown.disk?.state === 'text' && merged === shown.disk.text
        ? 'disk'
        : null;
  const theSubject = Object.hasOwn(DOCUMENT_NAMES, path) ? subject : `the ${subject}`;
  const writes = invalid
    ? invalid.message
    : sameAs === 'disk'
      ? `Every difference is from the file on disk, so this writes the same file as Keep the file on disk. Both whole versions are kept under Saved copies.`
      : sameAs === 'builder'
        ? `${chosen ? 'Every difference is SiteOrigin Studio’s' : 'Nothing is chosen yet'}, so this writes the same file as Use SiteOrigin Studio’s version. Both whole versions are kept under Saved copies.`
        : `Writes ${theSubject} with ${sayList(written)}. Both whole versions are kept under Saved copies.`;
  return (
    <div className="conflict-merge-body">
      <p className="merge-tally" aria-live="polite">
        {mergeTally(picks, count)}
      </p>
      <ol className={`merge-hunks${held ? ' held' : ''}`}>
        {hunks.map((h, k) => {
          const pick = pickOf(k);
          // The difference's error, under the pick it is about: under the cards for a side, under Both for Both.
          const errorId = invalid?.culprits.has(k) ? `${ids}-e${k}` : undefined;
          const error = errorId && (
            <p id={errorId} className="field-error merge-hunk-error" role="alert">
              {invalid!.culprits.get(k)}
            </p>
          );
          return (
            <li key={k}>
              <fieldset className={`merge-hunk${pick ? ' chosen' : ''}`} aria-describedby={errorId}>
                <legend>
                  {(count > 1 || !h.name) && (
                    <span className="merge-hunk-number">
                      Difference {k + 1} of {count}
                    </span>
                  )}{' '}
                  {h.name && <span className="merge-hunk-name">{h.name}</span>}{' '}
                  {!pick && <span className="merge-hunk-status">Not chosen yet</span>}
                </legend>
                <div className="merge-options">
                  {(['builder', 'disk'] as const).map((side) => (
                    <MergeOption
                      key={side}
                      side={side}
                      hunk={h}
                      pick={pick}
                      name={`${name}-${k}`}
                      held={held}
                      onPick={() => onPick(k, side)}
                      error={errorId}
                    />
                  ))}
                </div>
                {pick !== 'both' && error}
                {/* Both only where each side sets something the other doesn't: two lines setting one title would
                    leave the page with one of them, whatever the merge said it kept. */}
                {h.both && (
                  <label className="merge-both">
                    <input
                      type="radio"
                      name={`${name}-${k}`}
                      value="both"
                      checked={pick === 'both'}
                      aria-disabled={held || undefined}
                      aria-describedby={pick === 'both' ? errorId : undefined}
                      onChange={() => onPick(k, 'both')}
                    />
                    Both, SiteOrigin Studio’s first
                  </label>
                )}
                {pick === 'both' && error}
              </fieldset>
            </li>
          );
        })}
      </ol>
      <section className="merge-result" aria-labelledby={`${ids}-title`}>
        <div className="merge-result-head">
          <h4 id={`${ids}-title`} className="merge-result-title">
            The {subject} after the merge
          </h4>
          <button
            className="version-next"
            aria-expanded={showFile}
            aria-controls={showFile ? `${ids}-file` : undefined}
            onClick={() => setShowFile(!showFile)}
          >
            <DisclosureMark />
            Merged file text
          </button>
        </div>
        <dl className="merge-outcome">
          {hunks.map((h, k) => {
            const pick = pickOf(k) ?? 'builder';
            const words = h.values ? (pick === 'both' ? [h.values.builder, h.values.disk] : [h.values[pick]]) : null;
            const lines = pick === 'both' ? [...h.builder, ...h.disk] : h[pick];
            const fields = h.fields && (pick === 'both' ? [...h.fields.builder, ...h.fields.disk] : h.fields[pick]);
            return (
              <div key={k} className={pickOf(k) ? undefined : 'unchosen'}>
                <dt>
                  {h.name ? (
                    <>
                      {count > 1 && <span className="merge-outcome-number">{k + 1}</span>} {h.name}
                    </>
                  ) : (
                    `Difference ${k + 1}`
                  )}
                </dt>
                <dd className="merge-outcome-words">
                  {words ? (
                    words.map((w, i) => <Words key={i} text={w} />)
                  ) : fields ? (
                    fields.length ? (
                      <Fields fields={fields} />
                    ) : (
                      <span className="merge-option-none">Left out</span>
                    )
                  ) : lines.length ? (
                    <MergeLines lines={lines} id={`${ids}-o${k}`} />
                  ) : (
                    <span className="merge-option-none">Left out</span>
                  )}
                </dd>
                <dd className="merge-outcome-source">{pickOf(k) ? SOURCE[pickOf(k)!] : NOT_CHOSEN}</dd>
              </div>
            );
          })}
        </dl>
        {showFile && <MergedFile rows={rows} picks={picks} id={`${ids}-file`} />}
        <div className="merge-commit">
          {commit(!!invalid, `${ids}-writes`)}
          {/* Said where it is made when a difference is to blame; when none is, the line under the button says it. */}
          <span
            id={`${ids}-writes`}
            className={invalid ? 'field-error' : undefined}
            role={invalid && !invalid.culprits.size ? 'alert' : undefined}
          >
            {writes}
          </span>
        </div>
      </section>
    </div>
  );
}

/** Whether text is JSON. */
const parses = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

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
  // anything else is settled whole. Each difference starts as SiteOrigin Studio's.
  const merge = useMemo(() => (shown && !c.deletedCode ? mergeDiff(kind, shown) : null), [shown, kind, c.deletedCode]);
  // The picks belong to the two texts they were made for: hidden and compared again, the same texts keep them, so a
  // merge half chosen can be put aside; either text changed, they start afresh, in the same render. A difference
  // with no pick is one not chosen yet: it keeps SiteOrigin Studio's lines, and says it is not chosen.
  const [draft, setDraft] = useState<{ builder: string | null; disk: string | null; picks: Array<MergePick | undefined> }>({
    builder: null,
    disk: null,
    picks: []
  });
  const picks = merge && shown && draft.builder === textOf(shown.builder) && draft.disk === textOf(shown.disk) ? draft.picks : NO_PICKS;
  const merged = useMemo(() => (merge ? mergedText(merge, picks as MergePick[]) : null), [merge, picks]);
  const mergeChosen = picks.filter(Boolean).length;
  // SiteOrigin Studio's version and the file on disk, compared once: both panes mark the same differences, and the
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
          versus="SiteOrigin Studio’s version"
          hideLabel
        />
      );
    return (
      <VersionText
        label={componentFile && key === 'builder' ? 'SiteOrigin Studio’s version, made from the component' : p.label}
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
    ? 'Adds the file to the project as it is now. SiteOrigin Studio had no earlier version to save.'
    : diskDeleted
      ? 'The file was deleted outside SiteOrigin Studio, and this keeps it deleted.'
      : 'Uses the file as it was edited outside SiteOrigin Studio.';
  const restoreDoes =
    kind === 'generated'
      ? c.builderMissing
        ? `Removes the file, which your pages no longer make.${noDisk}`
        : componentFile
          ? `Makes the file again from its component.${noDisk} To keep a change, make it in the component.`
          : `Makes the file again from your pages.${noDisk} To keep a change, make it in the page or in a code component.`
      : c.builderMissing
        ? `Removes the file, which SiteOrigin Studio’s version doesn’t have.${noDisk}`
        : `${c.aiRun ? 'Uses the version from before the AI request.' : 'Puts back the version you had in SiteOrigin Studio.'}${noDisk}`;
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
  const button = (choice: ConflictChoice, label: string, unavailable = false, describedBy = `${ids}-${choice}`) => {
    const running = settling && pending === choice;
    return (
      // Held, not disabled, while a choice is being made: focus stays where it was. The one running keeps its ink.
      <button
        className={`btn btn-sm${running ? ' running' : ''}`}
        aria-disabled={held || unavailable || undefined}
        aria-describedby={describedBy}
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
                      <span id={`${ids}-restore`}>Puts back the code SiteOrigin Studio last loaded for {deleted.name}.</span>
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
                    {/* SiteOrigin Studio's version first on every row, the version from outside beside it. */}
                    <div className="health-choice">
                      {pane('builder')}
                      {button(
                        'restore',
                        c.builderMissing ? 'Use SiteOrigin Studio’s version (remove the file)' : 'Use SiteOrigin Studio’s version'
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
              {merge && merged !== null && shown && (
                <div className="versions conflict-merge">
                  <Disclosure
                    label={
                      <span>
                        Merge the two versions of {Object.hasOwn(DOCUMENT_NAMES, c.path) ? subject : `the ${subject}`}, difference by
                        difference
                        {mergeChosen > 0 && (
                          <span className="health-fold-aside">
                            {' '}
                            ({mergeChosen} of {merge.hunks.length} chosen)
                          </span>
                        )}
                      </span>
                    }
                  >
                    <MergeEditor
                      merge={merge}
                      picks={picks}
                      onPick={(k, pick) => {
                        if (held) return;
                        setMergeRefused(null);
                        const next = [...picks];
                        next[k] = pick;
                        setDraft({ builder: textOf(shown.builder), disk: textOf(shown.disk), picks: next });
                      }}
                      merged={merged}
                      shown={shown}
                      subject={subject}
                      path={c.path}
                      held={held}
                      name={`${ids}-merge`}
                      commit={(invalid, describedBy) => button('merge', 'Use the merged version', invalid, describedBy)}
                    />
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
      r.message ??
        (choice === 'copy'
          ? `Kept the copy of the ${subject}.${where}${kept}`
          : c.originalMissing
            ? `Left the copy out of the project.${where}`
            : `Kept the original of the ${subject}.${where}`),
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
