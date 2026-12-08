import { Fragment, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, ImagePlus, TriangleAlert } from 'lucide-react';
import type { ImportReviewRow } from '@shared/api';
import { getState, setState } from '../store';
import { Disclosure, Facts, Modal } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { settleImportReview } from '../lib/import-review';
import { fromFolders } from '../lib/import-folder';
import './ImportReview.css';

const size = (w?: number, h?: number) => (w && h ? `${w.toLocaleString()} × ${h.toLocaleString()}` : '');
/** "2.1 MB", "340 KB", "12 bytes"; an empty file is "0 bytes", never rounded up to look like it holds something. */
const fileSize = (b: number) =>
  b >= 1024 * 1024
    ? `${(b / (1024 * 1024)).toFixed(1)} MB`
    : b >= 1024
      ? `${Math.round(b / 1024)} KB`
      : `${b} ${b === 1 ? 'byte' : 'bytes'}`;
/** "HEIC", "3,024 × 4,032", "2.1 MB": shown as a line of facts, since the sizes hold commas of their own. */
const describe = (r: ImportReviewRow) =>
  // A file that can't be added and could not be read as a picture is not named by the format its name claims.
  [r.action === 'refuse' && !r.width ? '' : r.format, size(r.width, r.height), r.format || r.bytes ? fileSize(r.bytes) : ''].filter(
    Boolean
  );
/** "JPEG at 1,920 × 2,560", or the most it can be when the photo's size could not be read ("JPEG up to 2,560 px"). */
const describeCopy = (c: NonNullable<ImportReviewRow['copy']>) =>
  `${c.format} ${c.width ? `at ${size(c.width, c.height)}` : 'up to 2,560 px'}`;
const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Enter toggles a checkbox once per press, as Space does natively: both keys work on every choice in these reviews. */
export function enterToggles(e: KeyboardEvent<HTMLInputElement>, toggle: () => void) {
  if (e.key !== 'Enter' || e.repeat) return;
  e.preventDefault();
  toggle();
}

/** A group's heading: what happens to the items under it, with how many there are. */
export function ReviewHeading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h3 className="import-review-heading" id={id}>
      {children}
    </h3>
  );
}

/** One row of a review's summary, or nothing (a row a review leaves out). */
export type SummaryRow = [string, ReactNode] | false | null | undefined | 0 | '';

/**
 * The summary's rows in their groups (what comes in, what it changes here, what is lost, where from): each group after
 * the first that has a row opens with a little more space, so the eye finds the losses without reading every label.
 */
export function summaryGroups(...groups: SummaryRow[][]) {
  let before = false;
  return groups.flatMap((g) => {
    const rows = g.filter((r): r is [string, ReactNode] => !!r);
    const out = rows.map((r, i): [string, ReactNode] | [string, ReactNode, 'gap'] => (i === 0 && before ? [r[0], r[1], 'gap'] : r));
    if (rows.length) before = true;
    return out;
  });
}

/**
 * The review's facts, before any list: one row per question the author asks (how many, changed how, where to),
 * label beside value, falling to label above value in a narrow dialog.
 */
export function ReviewSummary({
  rows,
  children,
  focusFirst
}: {
  rows: Array<[string, ReactNode] | [string, ReactNode, 'gap'] | false | null | undefined>;
  children?: ReactNode;
  focusFirst?: boolean;
}) {
  return (
    // `focusFirst`: the dialog opens on its facts, not on a control further down that would scroll them away.
    <div className="import-summary" {...(focusFirst ? { tabIndex: -1, 'data-autofocus': true } : {})}>
      <dl>
        {/* A row marked 'gap' opens a group of rows, with a little more space above it. */}
        {rows
          .filter((r): r is [string, ReactNode] | [string, ReactNode, 'gap'] => !!r)
          .map(([label, value, gap]) => (
            <div key={label} className={gap ? 'import-summary-gap' : undefined}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {children && <p className="import-summary-note">{children}</p>}
    </div>
  );
}

/**
 * A count in the summary that leads to its list further down (a loss, what to check): the summary's own ink, marked as a
 * way there by its underline. Going there scrolls the list's heading into view and puts focus on it to read on from.
 */
export function ReviewJump({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className="link-btn import-summary-jump"
      aria-label={label}
      onClick={() => {
        const el = document.getElementById(to);
        if (!el) return;
        // A heading or row is made focusable to read on from; a control keeps its own place in the Tab order.
        if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
        el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        el.focus({ preventScroll: true });
      }}
    >
      {children}
    </button>
  );
}

/**
 * One option of a choice in a review, and what it does, said before it is chosen: the control and its words, then a note
 * in line with the words. `warn` marks a chosen option that overwrites what is here, with the warning mark in the indent.
 */
export function ReviewOption({
  input,
  label,
  note,
  noteId,
  warn = false
}: {
  input: ReactNode;
  label: ReactNode;
  note: ReactNode;
  noteId: string;
  warn?: boolean;
}) {
  return (
    <span className={`post-import-option${warn ? ' warn' : ''}`}>
      <label>
        {input} {label}
      </label>
      <span className="post-import-option-note" id={noteId}>
        {warn && <TriangleAlert className="import-review-warn" aria-hidden="true" />}
        {note}
      </span>
    </span>
  );
}

/** A list too long to show at once, behind a counted summary that says what it holds. */
export function ReviewDisclosure({
  summary,
  icon,
  className,
  children,
  testId
}: {
  summary: ReactNode;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Disclosure
      className={`import-disclosure${className ? ` ${className}` : ''}`}
      testId={testId}
      summary={
        <>
          {icon}
          <span>{summary}</span>
        </>
      }
    >
      {children}
    </Disclosure>
  );
}

function Row({ r, folder, copy, onCopy }: { r: ImportReviewRow; folder: string; copy: boolean; onCopy: (on: boolean) => void }) {
  const id = useId();
  return (
    <li className={`import-review-row import-file-row ${r.action}`} data-testid="import-review-row">
      <div className="import-review-name">
        <b id={`${id}-name`}>{r.name}</b>
        <span className="muted" id={`${id}-facts`}>
          <Facts>{describe(r)}</Facts>
        </span>
        {/* Only where another file has the same name: its folder tells them apart. */}
        {folder && (
          <span className="import-review-from">
            <Tooltip label={r.path}>
              <span className="muted" id={`${id}-from`}>
                From {folder}
              </span>
            </Tooltip>
          </span>
        )}
      </div>
      {r.action === 'convert' && r.copy && (
        <p className="import-review-what">
          <ArrowRight aria-hidden="true" /> <span>Becomes a {describeCopy(r.copy)}, turned the right way up.</span>
        </p>
      )}
      {r.action === 'offer' && r.copy && r.copyOnly && (
        // No choice to make: a ticked control that can't be unticked would only look like one.
        <p className="import-review-what">
          <ArrowRight aria-hidden="true" />
          <span>
            Added as a web-sized copy: {describeCopy(r.copy)}.{' '}
            <span className="muted">The original is over 25 MB, too large to add as it is.</span>
          </span>
        </p>
      )}
      {r.action === 'offer' && r.copy && !r.copyOnly && (
        // The one choice in a row, in the reviews' option grammar: the box and its words, then what unticking does.
        <span className="post-import-option import-file-choice">
          <label>
            <input
              type="checkbox"
              checked={copy}
              onChange={(e) => onCopy(e.target.checked)}
              aria-labelledby={`${id}-choice ${id}-name${folder ? ` ${id}-from` : ''}`}
              onKeyDown={(e) => enterToggles(e, () => onCopy(!copy))}
              aria-describedby={`${id}-facts ${id}-else`}
            />{' '}
            <span id={`${id}-choice`}>Add a web-sized copy instead: {describeCopy(r.copy)}</span>
          </label>
          <span className="post-import-option-note" id={`${id}-else`}>
            Unticked, the original is added as it is.
          </span>
        </span>
      )}
      {r.action === 'refuse' && (
        <p className="import-review-what import-review-refused">
          <span>Can’t be added: {r.reason}</span>
        </p>
      )}
    </li>
  );
}

/**
 * What an import will add, shown before anything is converted or written: each HEIC photo or TIFF image becomes a JPEG or PNG copy, each
 * large photo can be added as a web-sized copy instead, and a file that can't be added says what to do. The facts
 * come first (how many are added, changed and left out, and where they come from); then every file chosen is named, in
 * one of three groups: a size to choose, changed on the way in, and can't be added. The author's own files stay where
 * they are. Confirming adds them; any other way out adds nothing.
 */
export function ImportReviewModal({ id, rows }: { id: number; rows: ImportReviewRow[] }) {
  const uid = useId();
  const [copies, setCopies] = useState(() => new Set(rows.filter((r) => r.action === 'offer').map((r) => r.path)));
  // Whether a copy has been ticked or unticked: the counts it changes are said from then on, never as the review opens.
  const [toggled, setToggled] = useState(false);
  // Gone without an answer (another dialog, the project closed), it is dismissed by reviewImport's watch on the store.
  const [own] = useState(() => getState().modal);
  const close = (answer: Set<string> | null) => {
    settleImportReview(id, answer);
    if (getState().modal === own) setState({ modal: null });
  };
  const changed = rows.filter((r) => r.action === 'convert' || r.action === 'offer');
  // The one decision first: large photos the author can take as a web-sized copy or as they are.
  const choices = changed.filter((r) => r.action === 'offer' && !r.copyOnly);
  const fixed = changed.filter((r) => !choices.includes(r));
  const plain = rows.filter((r) => r.action === 'import');
  const folderLabels = fromFolders(rows.map((r) => r.path));
  // A file's folder is said only where another file chosen has its name, to tell them apart (#1699).
  const names = new Map<string, number>();
  for (const r of rows) names.set(r.name.toLowerCase(), (names.get(r.name.toLowerCase()) ?? 0) + 1);
  const folderOf = (r: ImportReviewRow) => ((names.get(r.name.toLowerCase()) ?? 0) > 1 ? (folderLabels[rows.indexOf(r)] ?? '') : '');
  const refused = rows.filter((r) => r.action === 'refuse');
  const adding = rows.length - refused.length;
  const toggle = (path: string, on: boolean) => {
    setToggled(true);
    setCopies((s) => {
      const next = new Set(s);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  };
  const converted = changed.filter((r) => r.action === 'convert').length;
  const copied = changed.filter((r) => r.action === 'offer' && (r.copyOnly || copies.has(r.path))).length;
  const asIs = adding - converted - copied;
  const title = !adding
    ? rows.length === 1
      ? 'This file can’t be added'
      : 'These files can’t be added'
    : rows.length === 1
      ? 'Add this photo'
      : `Review ${rows.length} files`;
  // "converted to JPEG" only when every converted photo's copy is known to be one (a see-through HEIC or TIFF may be a PNG).
  const toJpeg = changed.every((r) => r.action !== 'convert' || r.copy?.format === 'JPEG');
  // The copies' format too, when they share one: "1 web-sized JPEG copy" says it is a JPEG as the conversion does.
  const copyFormats = new Set(changed.filter((r) => r.action === 'offer' && (r.copyOnly || copies.has(r.path))).map((r) => r.copy?.format));
  const copyFormat = copyFormats.size === 1 ? [...copyFormats][0] : undefined;
  const changes = [
    converted ? `${converted.toLocaleString()} converted${toJpeg ? ' to JPEG' : ''}` : '',
    copied
      ? count(copied, `web-sized ${copyFormat ? `${copyFormat} ` : ''}copy`, `web-sized ${copyFormat ? `${copyFormat} ` : ''}copies`)
      : ''
  ].filter(Boolean);
  const refusedId = `${uid}-refused`;
  // What ticking or unticking a copy changes, said once, as it changes.
  const said =
    adding && toggled
      ? [
          count(adding, 'file', 'files'),
          changes.length ? changes.join(', ') : '',
          asIs ? `${asIs.toLocaleString()} as ${asIs === 1 ? 'it is' : 'they are'}` : ''
        ]
          .filter(Boolean)
          .join(', ')
          .replace(', ', ': ')
      : '';
  return (
    <Modal
      title={title}
      icon={adding ? <ImagePlus /> : <TriangleAlert className="import-review-icon-blocked" />}
      onClose={() => close(null)}
      wide
      footer={
        adding ? (
          <>
            <button className="btn" onClick={() => close(null)}>
              Cancel
            </button>
            <button className="btn btn-primary" data-testid="import-review-add" onClick={() => close(copies)}>
              {adding === 1 ? 'Add 1 file to Assets' : `Add ${adding} files to Assets`}
            </button>
          </>
        ) : (
          <button className="btn" onClick={() => close(null)}>
            Close
          </button>
        )
      }
    >
      <ReviewSummary
        focusFirst
        rows={summaryGroups(
          [
            // What comes in, and in what form.
            ['Added to Assets', adding ? count(adding, 'file', 'files') : 'Nothing'],
            // Kept while there are photos to change, so the rows below never move under the pointer.
            changed.length > 0 && ['Changed on the way in', changes.length ? changes.join(' and ') : 'None'],
            // Only beside what changes: alone, it would say again what Added to Assets says.
            adding > 0 &&
              changed.length > 0 &&
              (asIs > 0 || choices.length > 0) && [
                asIs === 1 || (!asIs && adding === 1) ? 'Added as it is' : 'Added as they are',
                asIs ? count(asIs, 'file', 'files') : 'None'
              ]
          ],
          [
            // What is lost on the way in.
            refused.length > 0 && [
              'Left out',
              <span className="import-summary-loss">
                {adding ? (
                  <ReviewJump to={refusedId} label={`${count(refused.length, 'file', 'files')} left out: go to the list that says why`}>
                    {count(refused.length, 'file', 'files')}
                  </ReviewJump>
                ) : (
                  count(refused.length, 'file', 'files')
                )}
              </span>
            ]
          ]
        )}
      >
        {adding
          ? `Your ${rows.length === 1 ? 'original stays' : 'originals stay'} on this computer, unchanged, and nothing is added until you confirm.`
          : `Nothing has been added. ${rows.length === 1 ? 'Fix the file' : 'Fix each file'} as it says below, then add it again.`}
      </ReviewSummary>
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
      {choices.length > 0 && (
        <section className="import-review-group" aria-labelledby={`${uid}-choices`}>
          <ReviewHeading id={`${uid}-choices`}>
            {choices.length === 1 ? 'Choose a size for this photo' : `Choose a size for these ${choices.length} photos`}
          </ReviewHeading>
          <ul className="import-review import-file-rows">
            {choices.map((r) => (
              <Row key={r.path} r={r} folder={folderOf(r)} copy={copies.has(r.path)} onCopy={(on) => toggle(r.path, on)} />
            ))}
          </ul>
        </section>
      )}
      {refused.length > 0 && (
        <section className="import-review-group" aria-labelledby={refusedId}>
          <ReviewHeading id={refusedId}>
            <TriangleAlert className={`import-review-refused-mark${adding ? '' : ' blocked'}`} aria-hidden="true" />
            {adding ? count(refused.length, 'file left out', 'files left out') : count(refused.length, 'file to fix', 'files to fix')}
          </ReviewHeading>
          <ul className="import-review import-file-rows">
            {refused.map((r) => (
              <Row key={r.path} r={r} folder={folderOf(r)} copy={false} onCopy={() => undefined} />
            ))}
          </ul>
        </section>
      )}
      {fixed.length > 0 && (
        <section className="import-review-group" aria-labelledby={`${uid}-changed`}>
          <ReviewHeading id={`${uid}-changed`}>
            {fixed.length === 1 ? '1 file changes automatically' : `${fixed.length} files change automatically`}
          </ReviewHeading>
          <ul className="import-review import-file-rows">
            {fixed.map((r) => (
              <Row key={r.path} r={r} folder={folderOf(r)} copy={copies.has(r.path)} onCopy={(on) => toggle(r.path, on)} />
            ))}
          </ul>
        </section>
      )}
      {plain.length > 0 && plain.length <= 4 && (
        <p className="import-review-rest import-file-rest">
          {/* "Other" only follows files listed above it. */}
          {plain.length === 1
            ? `${changed.length || refused.length ? 'One other file' : 'One file'} is added as it is: `
            : `${plain.length} ${changed.length || refused.length ? 'other files' : 'files'} are added as they are: `}
          {plain.map((r, i) => {
            const folder = folderOf(r);
            return (
              <Fragment key={r.path}>
                {i > 0 && (i === plain.length - 1 ? ' and ' : ', ')}
                <b>{r.name}</b>
                {folder && <span className="muted">{` (from ${folder})`}</span>}
              </Fragment>
            );
          })}
          .
        </p>
      )}
      {plain.length > 4 && (
        // Every name is there to check, for a batch too long to list in a sentence.
        <ReviewDisclosure
          className="import-review-group import-review-all"
          testId="import-review-all"
          summary={`${plain.length} ${changed.length || refused.length ? 'other files are' : 'files are'} added as they are`}
        >
          <ul className="import-names">
            {plain.map((r) => {
              const folder = folderOf(r);
              return (
                <li key={r.path}>
                  {r.name}
                  {folder && <span className="muted">{` (from ${folder})`}</span>}
                </li>
              );
            })}
          </ul>
        </ReviewDisclosure>
      )}
    </Modal>
  );
}
