import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowRight, FileDown, TriangleAlert } from 'lucide-react';
import type { RecordTable } from '@shared/record-table';
import type { CollectionCsvResult, RecordImportProblem, SheetOmission } from '@shared/api';
import { columnName, recordName } from '@shared/record-table';
import { clipAtWord } from '@shared/clip-text';
import { viewAsRole } from '../lib/view-as';
import {
  fieldsLeftOut,
  fromText,
  planRecordImport,
  RECORD_TITLE_MAX,
  recordImportTargetProblem,
  recordTargets,
  suggestMapping,
  targetLabel,
  type ExistingRecords,
  type NewRecordStatus,
  type RecordImportPlan,
  type RecordMapping,
  type RecordTarget
} from '@pipeline/record-import';
import { api, commitOps, getState, setState, toast, toastHere, undoAction, useStore } from '../store';
import { activeWorkspace } from '../lib/workspace';
import { listOf } from '../lib/list-of';
import { Modal } from '../components/ui';
import { entryNounLower, pluralNoun } from '@shared/content';
import { enterToggles, ReviewDisclosure, ReviewHeading, ReviewJump, ReviewOption, ReviewSummary, summaryGroups } from './ImportReview';
import './ImportReview.css';

/** The problems listed open; the rest are counted, since one fixed in the file often fixes the others like it. */
const PROBLEMS_SHOWN = 12;
/** The new terms named for each grouping; the rest are counted. */
const TERMS_SHOWN = 6;
/** The most records the review names whose titles are shortened: more are counted. */
const SHORTENED_SHOWN = 3;
/** The most cells the review names whose pictures are kept as links: more are counted. */
const PICTURE_LINKS_SHOWN = 3;
/** The most records the review names with a status it doesn't know, each with its status: the rest are counted. */
const OTHER_STATUS_SHOWN = 3;
/** How much of a status the review quotes. */
const STATUS_CHARS = 40;
/** How much of a column's first value the review shows, to say what the column holds. */
const SAMPLE_CHARS = 60;
/** The problems a column's row lists under it; the rest are counted there and listed at the top. */
const COLUMN_PROBLEMS_SHOWN = 3;
/** The people the summary names for each change of status; the rest are counted. */
const STATUS_NAMED = 3;
/** The columns left out that the summary names, each a way to its select; more are named in part and counted. */
const LEFT_OUT_NAMED = 5;

const counted = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A plan with the problems its pictures met as it was imported (#5394), each marked at its column as the plan's own are. */
function withPictureProblems(plan: RecordImportPlan, problems: RecordImportProblem[]): RecordImportPlan {
  const columnProblems = plan.columnProblems.map(() => 0);
  const problemColumn: Record<string, number> = {};
  for (const p of problems)
    if (p.column !== undefined && p.column >= 0 && p.column < columnProblems.length) {
      columnProblems[p.column]++;
      problemColumn[p.message] = p.column;
    }
  return { ...plan, problems: problems.map((p) => p.message), columnProblems, problemColumn, deferred: false };
}

/** Save collection `collectionId` of the project open as `opening` as a spreadsheet, and say where it went. */
export async function exportCollectionCsv(collectionId: string, opening: string): Promise<void> {
  if (getState().snapshot?.workspaceKey !== opening) return;
  const at = activeWorkspace(getState());
  const r = await api.project
    .exportCollectionCsv(opening, collectionId)
    .catch((e: Error): CollectionCsvResult => ({ ok: false, message: e.message }));
  // Said in the project it was asked in, never over the next one.
  if (getState().snapshot?.workspaceKey !== opening) return;
  if (!r.ok) {
    if (r.message) toast(r.message, 'error');
    return;
  }
  const file = r.path?.split(/[\\/]/).pop() ?? 'the file';
  const said = `Exported ${counted(r.entries ?? 0, 'entry', 'entries')} to ${file}.`;
  if (!r.leftOut) {
    toast(said, 'info');
    return;
  }
  // What the file doesn't hold is read at the author's pace: the notice stays until dismissed or they leave (#6274).
  const left = `${said} Not in the file, and kept in this project: ${leftOutText(r.leftOut)}.`;
  // A read-only project has no editable project to export.
  if (getState().snapshot?.readOnly) {
    toastHere(left, at, 'info');
    return;
  }
  toastHere(`${left} To hand those over too, export the editable project.`, at, 'info', {
    label: 'Export files…',
    opening,
    run: () => setState({ modal: { kind: 'export', tab: 'files' } })
  });
}

/** "Portrait (11 pictures) and Body text (in 3 entries)". */
const leftOutText = (leftOut: SheetOmission[]) =>
  listOf(
    leftOut.map(({ label, unit, count }) =>
      unit === 'entry' ? `${label} (in ${counted(count, 'entry', 'entries')})` : `${label} (${counted(count, unit, `${unit}s`)})`
    )
  );

/**
 * A column's first value, as the review shows it beside the column's name: its text as the import reads it (without
 * the apostrophe a spreadsheet keeps a formula-like value off with), cut short.
 */
function sample(table: RecordTable, column: number): string {
  for (const row of table.rows) {
    const v = row[column];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) continue;
    const read = typeof v === 'string' && table.format === 'csv' ? fromText(v) : v;
    const text = (typeof read === 'string' ? read : JSON.stringify(read)).replace(/\s+/g, ' ').trim();
    return text.length > SAMPLE_CHARS ? `${text.slice(0, SAMPLE_CHARS - 1)}…` : text;
  }
  return '';
}

/**
 * How new entries' status is told after their count in the review and its announcements: ", as drafts",
 * ", published", or for a mix ": 3 drafts and 2 published".
 */
function newStatusText(creates: number, published: number, checked = false): string {
  const drafts = creates - published;
  if (!published) return `, as ${drafts === 1 ? 'a draft' : 'drafts'}${checked ? ' to publish once checked' : ''}`;
  if (!drafts) return ', published';
  return `: ${counted(drafts, 'draft', 'drafts')} and ${published.toLocaleString()} published`;
}

/**
 * What importing a file of records into a collection would do (#1917), before anything changes, in the import reviews'
 * order: anything that stops it first; then the facts (how many new entries, as drafts or published; the ones already
 * here, skipped or updated; the columns left out; the file); then every choice, each option saying what it does before
 * it is chosen; then where each column goes (suggested by its name, chosen by the author), with a sample of what it
 * holds and its problems marked beside it. Importing makes one change the author can undo; the plan follows the project
 * as it is while the dialog is open.
 */
export function RecordImportDialog({ collectionId, opening, table }: { collectionId: string; opening: string; table: RecordTable }) {
  const uid = useId();
  const [own] = useState(() => getState().modal);
  const onClose = () => {
    if (getState().modal === own) setState({ modal: null });
  };
  const snap = useStore((s) => s.snapshot);
  const state = snap && snap.workspaceKey === opening ? snap.state : undefined;
  const collection = state && Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  // What the columns' names suggest, kept to say which columns were matched by name.
  const [suggested] = useState<RecordMapping>(() =>
    collection ? suggestMapping(collection, table.columns) : table.columns.map(() => null)
  );
  const [mapping, setMapping] = useState<RecordMapping>(suggested);
  const [existing, setExisting] = useState<ExistingRecords>('skip');
  const [newStatus, setNewStatus] = useState<NewRecordStatus>('draft');
  // Whether a Webflow export's items are matched to the entries they were imported as by their IDs (#6271), or by slug alone.
  const [matchItems, setMatchItems] = useState(true);
  const [busy, setBusy] = useState(false);
  // An import downloading its pictures (#5394), by the name Cancel calls it off by.
  const [downloading, setDownloading] = useState<string | null>(null);
  const calledOff = useRef<string | null>(null);
  calledOff.current = downloading;
  // Whether the review was closed meanwhile: an import called off with it says nothing, unless it had already landed.
  const gone = useRef(false);
  // Closed while its pictures download (the project closing, the collection gone): called off with it.
  useEffect(() => {
    // Mounted again (as a development build's strict mode does): open again.
    gone.current = false;
    return () => {
      gone.current = true;
      if (calledOff.current) void api.project.cancelRecordImport(calledOff.current).catch(() => undefined);
    };
  }, []);
  // Viewing the editor as another role (#5206): pictures are downloaded into Assets in the author's own editor only.
  const viewing = useStore(viewAsRole);
  // The pictures the last Import couldn't download, for the plan it was made from: said as that plan's problems.
  const [pictureProblems, setPictureProblems] = useState<{ plan: RecordImportPlan; problems: RecordImportProblem[] } | null>(null);
  // The column that just took another's place, and the one left out by it: said beside it until the next choice.
  const [moved, setMoved] = useState<{ from: number; to: number } | null>(null);
  // What the last choice of a column did, said with the counts it changed.
  const [remapped, setRemapped] = useState('');
  // Whether anything has been chosen yet: the counts it changes are said from then on, never as the review opens.
  const [chosen, setChosen] = useState(false);
  // How the new entries' status read when the review first could say it: a choice that changes it (leaving out the
  // Status column, say) is said again beside the action, where the choice was made.
  const openedNew = useRef<string | null>(null);
  // Once a choice has changed it, it stays said, so changing it back is answered as plainly as changing it was.
  const newChanged = useRef(false);
  // The project it was read for has closed, or the collection has gone: the review goes with it.
  useEffect(() => {
    if (!busy && !collection) onClose();
  });
  // Planned again only when the project or a choice changes, never for anything else the snapshot carries.
  const planned = useMemo(
    () => (state && collection ? planRecordImport(state, collectionId, table, mapping, existing, { newStatus, matchItems }) : null),
    [state, collection, collectionId, table, mapping, existing, newStatus, matchItems]
  );
  // What updating would do, said beside the choice before it is made.
  const updating = useMemo(
    () =>
      existing === 'update'
        ? planned
        : state && collection && planned?.existing && !planned.problems.length
          ? planRecordImport(state, collectionId, table, mapping, 'update', { newStatus, matchItems })
          : null,
    [existing, planned, state, collection, collectionId, table, mapping, newStatus, matchItems]
  );
  // While updating is chosen and something stops it, what skipping would do: a way past problems only updating meets.
  const skipping = useMemo(
    () =>
      existing === 'update' && state && collection && planned?.problems.length
        ? planRecordImport(state, collectionId, table, mapping, 'skip', { newStatus, matchItems })
        : null,
    [existing, planned, state, collection, collectionId, table, mapping, newStatus, matchItems]
  );
  if (!snap || !collection || !planned) return null;
  // In a preview, each column of pictures stops the import, marked at its column, until it is left out.
  const previewed =
    viewing && planned.pictures && !planned.problems.length
      ? [...new Set(planned.records.flatMap((r) => r.pictures ?? []).map((p) => p.column))].map((column) => ({
          message: `${columnName(table, column)}: pictures are downloaded into Assets in Author view only. Leave the column out, or go back to Author view to import them.`,
          column
        }))
      : [];
  // Pictures that couldn't be downloaded stop the import as a cell's problem does, until a choice or the project
  // changes; nothing else stops it then, so it can be tried again.
  const failed = previewed.length ? previewed : pictureProblems?.plan === planned ? pictureProblems.problems : [];
  const plan = failed.length ? withPictureProblems(planned, failed) : planned;
  const retry = !previewed.length && failed.length > 0;
  const name = collection.settings.name;
  const noun = entryNounLower(collection);
  const nouns = pluralNoun(noun);
  const targets = recordTargets(collection);
  // A field or grouping called as another target is told apart by what it is, and by its name or ID.
  const labels = new Map(targets.map((t) => [t, targetLabel(collection, t)]));
  const shown = (t: RecordTarget) => {
    const label = labels.get(t) ?? t;
    if ([...labels.values()].filter((l) => l.toLowerCase() === label.toLowerCase()).length < 2 || !/^(field|terms):/.test(t)) return label;
    return `${label} (${t.startsWith('field:') ? 'field' : 'grouping'} “${t.slice(6)}”)`;
  };
  // Two columns named alike are told apart by their place.
  const columnLabel = (i: number) => {
    const named = columnName(table, i);
    return table.columns.filter((_c, j) => columnName(table, j) === named).length > 1 ? `${named} (column ${i + 1})` : named;
  };
  const statusMapped = mapping.includes('status');
  const leftOut = fieldsLeftOut(collection);
  const blocked = plan.problems.length > 0;
  const nothing = !blocked && !plan.records.length;
  // No choice can change it (a collection that can't take records, a file with none): said, with only a way out.
  const dead = !!recordImportTargetProblem(snap.state, collectionId) || !table.rows.length;
  // Only entries already here change: the review speaks of updating, as the post review does.
  const updatesOnly = !blocked && !plan.creates && plan.updates > 0;
  const verb = updatesOnly ? 'update' : 'import';
  const action = (() => {
    // While something stops it, the counts would be only the rows that could be read: the action is named alone.
    if (planned.problems.length) return 'Import';
    const make = plan.creates ? `Import ${counted(plan.creates, noun, nouns)}` : '';
    if (!plan.updates) return make || 'Import';
    return make ? `${make} and update ${plan.updates.toLocaleString()}` : `Update ${counted(plan.updates, noun, nouns)}`;
  })();
  const choose = (column: number, target: RecordTarget | null) => {
    setChosen(true);
    // A target goes to one column: choosing it here takes it from the one that had it, which says so.
    const from = target ? mapping.findIndex((t, i) => i !== column && t === target) : -1;
    setMoved(from >= 0 ? { from, to: column } : null);
    setRemapped(
      `${columnLabel(column)} ${target ? `goes into ${shown(target)}` : 'is left out'}.${from >= 0 ? ` ${columnLabel(from)} is left out.` : ''}`
    );
    setMapping((m) => m.map((t, i) => (i === column ? target : t === target ? null : t)));
  };
  const pick =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setChosen(true);
      setRemapped('');
      set(v);
    };
  const chooseExisting = pick(setExisting);
  const chooseStatus = pick(setNewStatus);
  const chooseItems = pick(setMatchItems);
  // Enter chooses a radio, as Space and the arrows do.
  const enterChooses = (on: () => void) => (e: KeyboardEvent<HTMLInputElement>) => enterToggles(e, on);
  const run = async () => {
    setBusy(true);
    try {
      let made = { creates: planned.creates, published: planned.published, updates: planned.updates };
      let r: { ok: boolean; entryId?: string; revision: number; workspaceKey: string } | null;
      if (planned.pictures) {
        // Its pictures are downloaded into Assets first (#5394), in the main process, then everything lands as one change.
        const requestId = `records-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        setDownloading(requestId);
        const got = await api.project
          .importRecords({
            opening,
            requestId,
            collectionId,
            table,
            mapping,
            existing,
            newStatus,
            matchItems,
            expectedRevision: snap.revision,
            label: action
          })
          .catch((e: Error) => ({ ok: false as const, message: `The records couldn’t be imported: ${e.message}`, problems: undefined }));
        setDownloading(null);
        if (!got.ok) {
          // Closed meanwhile: a refusal that says something (a save that failed as it was called off) is still said.
          if (gone.current) return void (got.message && toast(got.message, 'error'));
          if (got.problems?.length) setPictureProblems({ plan: planned, problems: got.problems });
          else if (got.message) toast(got.message, 'error');
          return;
        }
        made = got;
        r = got;
      } else {
        // The plan as the dialog shows it, made against this revision: one made since is the project changing meanwhile.
        r = await commitOps(
          planned.records.map((p) => p.op),
          action,
          undefined,
          snap.revision
        );
        // Refused (the project changed meanwhile, which commitOps says): the review stays, planned again as it is now.
        if (!r?.ok) return;
      }
      onClose();
      // In a sentence that goes on, one status reads " as drafts" and a mix sits in brackets: "(1 draft, 2 published)".
      const drafts = made.creates - made.published;
      const status = !made.published
        ? ` as ${drafts === 1 ? 'a draft' : 'drafts'}`
        : !drafts
          ? ' as published'
          : ` (${counted(drafts, 'draft', 'drafts')}, ${made.published.toLocaleString()} published)`;
      const done = [
        made.creates ? `Imported ${counted(made.creates, noun, nouns)}${status}` : '',
        made.updates ? `${made.creates ? 'updated' : 'Updated'} ${counted(made.updates, noun, nouns)}` : ''
      ]
        .filter(Boolean)
        .join(' and ');
      // Pictures in formatted text are links to them now (#6272): said again once it lands, as the review said it.
      const linked = planned.pictureLinks.reduce((n, l) => n + l.pictures, 0);
      toast(
        done
          ? `${done} in ${name}.${linked ? ` ${counted(linked, 'picture in formatted text is', 'pictures in formatted text are')} kept as text, linked to ${linked === 1 ? 'the picture where it has' : 'each picture where it has'} a web address.` : ''}`
          : `Nothing changed in ${name}: its ${nouns} already show those pictures.`,
        'info',
        r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
      );
    } finally {
      setBusy(false);
    }
  };
  // A spreadsheet's rows are numbered as the spreadsheet numbers them, its header row first: the count says so.
  const rows =
    table.format === 'csv'
      ? `${counted(table.rows.length, 'row', 'rows')} below the header`
      : counted(table.rows.length, 'record', 'records');
  // Updating can publish an entry here or take one off the website: said before it is chosen, and as a fact once it is.
  const statusChanges = (p: typeof plan) =>
    [
      p.publishing ? `${counted(p.publishing, `${noun} becomes`, `${nouns} become`)} published` : '',
      p.unpublishing ? `${counted(p.unpublishing, `${noun} becomes a draft`, `${nouns} become drafts`)} again` : ''
    ].filter(Boolean);
  const changing = existing === 'update' ? statusChanges(plan) : [];
  const unchangedText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'stays as it is' : 'stay as they are'}`;
  const outColumns = table.columns.map((_, i) => i).filter((i) => !mapping[i]);
  const inColumns = table.columns.length - outColumns.length;
  const byName = mapping.every((t, i) => !t || t === suggested[i]);
  const inFile = plan.columnProblems.reduce((a, b) => a + b, 0);
  // Leaving a column out is a way past its problems, as fixing the file is, only when every problem is in a column
  // the entries can do without (never Title or Slug).
  const optional =
    inFile === plan.problems.length && plan.columnProblems.every((n, i) => !n || (mapping[i] !== 'title' && mapping[i] !== 'slug'));
  // The terms the file adds, by grouping and name as the post review names its own: a typo in a cell shows here.
  const newTermsText = (() => {
    const by = new Map<string, string[]>();
    for (const r of plan.records) {
      const o = r.op as { type: string; taxonomyId?: string; label?: string };
      if (o.type !== 'collection.createTerm' || !o.taxonomyId) continue;
      const tax = Object.hasOwn(collection.settings.taxonomies ?? {}, o.taxonomyId)
        ? collection.settings.taxonomies![o.taxonomyId]
        : undefined;
      const group = tax?.label ?? o.taxonomyId;
      by.set(group, [...(by.get(group) ?? []), o.label ?? '']);
    }
    return [...by]
      .map(
        ([group, names]) =>
          `${group}: ${names.slice(0, TERMS_SHOWN).join(', ')}${names.length > TERMS_SHOWN ? ` and ${(names.length - TERMS_SHOWN).toLocaleString()} more` : ''}`
      )
      .join('; ');
  })();
  // The records whose titles are shortened to fit (#5634): a few by name, more counted.
  const shortenedText = (() => {
    const rows = plan.shortened;
    const names = rows.map((r, i) => (i ? recordName(table, r).toLowerCase() : recordName(table, r)));
    const which =
      rows.length <= SHORTENED_SHOWN
        ? names.length > 1
          ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
          : (names[0] ?? '')
        : counted(rows.length, table.format === 'csv' ? 'row' : 'record', table.format === 'csv' ? 'rows' : 'records');
    return `${which}, ${rows.length > 1 ? 'each ' : ''}to fit the ${RECORD_TITLE_MAX} characters a title can have`;
  })();
  // The cells of HTML whose pictures are kept as text (#6272), each by its record and field: a few by name, the rest counted.
  const pictureLinksText = (() => {
    const cells = plan.pictureLinks;
    const at = (c: (typeof cells)[number], i: number) => {
      const t = mapping[c.column];
      const record = recordName(table, c.row);
      return `${i ? record.toLowerCase() : record} in ${t ? targetLabel(collection, t) : columnLabel(c.column)}`;
    };
    const named = cells.slice(0, PICTURE_LINKS_SHOWN).map(at);
    const more = cells.length - named.length;
    if (more) named.push(counted(more, 'more cell', 'more cells'));
    const which = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : (named[0] ?? '');
    const pictures = cells.reduce((n, c) => n + c.pictures, 0);
    return `${which}: a formatted text field holds no pictures, so ${pictures === 1 ? 'the picture is' : 'each picture is'} kept as its description and caption where it has them, linked to the picture where it has a web address`;
  })();
  // The records whose status is neither published nor draft (#5641), each a draft: the first few by name with their
  // status, the rest counted.
  const otherStatusText = (() => {
    const rows = plan.otherStatus;
    const at = mapping.indexOf('status');
    const status = (r: number) => {
      const v = table.rows[r]?.[at];
      return clipAtWord((typeof v === 'string' ? (table.format === 'csv' ? fromText(v) : v) : '').replace(/\s+/g, ' '), STATUS_CHARS).text;
    };
    const says = rows
      .slice(0, OTHER_STATUS_SHOWN)
      .map((r, i) => `${i ? recordName(table, r).toLowerCase() : recordName(table, r)} says “${status(r)}”`);
    const more = rows.length - says.length;
    const csv = table.format === 'csv';
    const which = more
      ? `${says.join(', ')} and ${counted(more, csv ? 'more row' : 'more record', csv ? 'more rows' : 'more records')}`
      : says.length > 1
        ? `${says.slice(0, -1).join(', ')} and ${says.at(-1)}`
        : (says[0] ?? '');
    return `${which}, ${rows.length > 1 ? 'each ' : ''}a draft until you publish it`;
  })();
  // Only updating meets these problems: skipping the entries already here is the other way past them, said as one.
  const skipBy =
    skipping && !skipping.problems.length
      ? skipping.creates
        ? `Or skip the ${counted(plan.existing, noun, nouns)} already here: the ${counted(skipping.creates, `new ${noun}`, `new ${nouns}`)} can be imported without ${plan.existing === 1 ? 'it' : 'them'}.`
        : ''
      : '';
  // A problem, its column's name a way to the column's select: by the column the plan (`of`) says it is in.
  const problemLine = (of: { problemColumn: Record<string, number> }) => (p: string, i: number) => {
    const at = Object.hasOwn(of.problemColumn, p) ? of.problemColumn[p] : -1;
    const lead = at >= 0 ? `${p.match(/^(?:Row|Record) \d+, /)?.[0] ?? ''}` : '';
    const name = at >= 0 ? columnName(table, at) : '';
    // One past the first few its column shows is in the column's fold of the rest: opened on the way there.
    const inColumn = at >= 0 ? (columnProblems.get(at) ?? ifUpdating.get(at) ?? []) : [];
    const folded = inColumn.indexOf(p) >= COLUMN_PROBLEMS_SHOWN;
    const unfold = folded
      ? () => {
          const fold = document.getElementById(`${uid}-col-${at}-issues`)?.querySelector('details');
          if (fold) fold.open = true;
        }
      : undefined;
    // Named as the problem names it ("Row 3, Shop: …"): the name is the link, told apart from a twin by its place.
    if (at >= 0 && lead && p.startsWith(`${lead}${name}: `))
      return (
        <li key={i}>
          {lead}
          <ReviewJump to={`${uid}-col-${at}`} label={`${columnLabel(at)}: go to the column`} onJump={unfold}>
            {columnLabel(at)}
          </ReviewJump>
          {p.slice(lead.length + name.length)}
        </li>
      );
    // Named another way ("Row 2 and row 4 both have the slug …"): the column follows it.
    return (
      <li key={i}>
        {p}
        {at >= 0 && (
          <>
            {' '}
            <ReviewJump to={`${uid}-col-${at}`} label={`Go to ${columnLabel(at)}: the column`} onJump={unfold}>
              {`Go to ${columnLabel(at)}`}
            </ReviewJump>
          </>
        )}
      </li>
    );
  };
  // The entries updating changes, by their titles here, with what it does to their status: listed before it is chosen.
  const updated =
    !blocked && updating && !updating.problems.length
      ? updating.records.filter((r) => !r.move && (r.op as { type: string }).type === 'entry.update')
      : [];
  // An entry updating changes: its title here, which way its status goes, and the other details the file changes in it.
  const titleOf = (r: (typeof updated)[number]) => {
    const o = r.op as {
      entryId?: string;
      draft?: boolean;
      title?: unknown;
      slug?: unknown;
      excerpt?: unknown;
      publishedAt?: unknown;
      updatedAt?: unknown;
      authors?: unknown;
      terms?: Record<string, unknown>;
      values?: Record<string, unknown>;
    };
    const e = o.entryId && Object.hasOwn(collection.entries, o.entryId) ? collection.entries[o.entryId] : undefined;
    const details = [
      // A slug sent as it is keeps the entry there under a new title (#6936): no change to it.
      ...(['title', 'slug', 'excerpt', 'publishedAt', 'updatedAt'] as const).filter(
        (k) => o[k] !== undefined && !(k === 'slug' && o.slug === e?.slug)
      ),
      ...(o.authors !== undefined ? (['author'] as const) : []),
      ...Object.keys(o.terms ?? {}).map((t) => `terms:${t}` as const),
      ...[...Object.keys(o.values ?? {}), ...(r.pictures ?? []).map((p) => p.field)].map((f) => `field:${f}` as const)
    ];
    return {
      title: e?.title || o.entryId || '',
      status: o.draft === false ? ('published' as const) : o.draft === true ? ('draft' as const) : null,
      details: [...new Set(details.map((t) => targetLabel(collection, t)))]
    };
  };
  // A change of status as the review marks it: the word says which way, the colour only repeats it.
  const statusBadge = (to: 'published' | 'draft') =>
    to === 'published' ? <span className="badge green">Becomes published</span> : <span className="badge amber">Back to draft</span>;
  // The people whose status updating changes, each way, by their titles here: named in the summary and the footer.
  const toPublished = updated.filter((r) => (r.op as { draft?: boolean }).draft === false).map((r) => titleOf(r).title);
  const toDraft = updated.filter((r) => (r.op as { draft?: boolean }).draft === true).map((r) => titleOf(r).title);
  // Each column's problems, by its place: the plan's own, or while skipping, the ones updating would meet.
  const problemsBy = (of: RecordImportPlan) => {
    const by = new Map<number, string[]>();
    for (const p of of.problems)
      if (Object.hasOwn(of.problemColumn, p)) by.set(of.problemColumn[p], [...(by.get(of.problemColumn[p]) ?? []), p]);
    return by;
  };
  const columnProblems = problemsBy(plan);
  const ifUpdating = existing !== 'update' && !blocked && updating?.problems.length ? problemsBy(updating) : new Map<number, string[]>();
  // A problem as its column's row says it: the column's name is the row's own, so "Row 3, Shop: …" reads "Row 3: …".
  const inColumn = (p: string, at: number) => {
    const lead = p.match(/^(?:Row|Record) \d+, /)?.[0];
    const name = columnName(table, at);
    return lead && p.startsWith(`${lead}${name}: `) ? `${lead.slice(0, -2)}: ${p.slice(lead.length + name.length + 2)}` : p;
  };
  // What a choice changes, said once, as it changes: the column moved, then what the import now does.
  // Who updating publishes and who it takes off the website, by name while there is one each way: the footer shows
  // it, and the polite status says it.
  const namedChanges = (() => {
    const way = (names: string[], one: string, many: string) =>
      names.length === 1 ? `${names[0]} ${one}` : names.length ? `${counted(names.length, noun, nouns)} ${many}` : '';
    return [way(toPublished, 'becomes published', 'become published'), way(toDraft, 'goes back to draft', 'go back to draft')]
      .filter(Boolean)
      .join(' and ');
  })();
  // What the new entries will be, as the review's facts say it: said beside the action once a choice changes it.
  const newText = plan.creates
    ? `${counted(plan.creates, `new ${noun}`, `new ${nouns}`)}${newStatusText(plan.creates, plan.published)}`
    : '';
  if (openedNew.current === null && !blocked) openedNew.current = newText;
  if (chosen && !blocked && openedNew.current !== null && newText !== openedNew.current) newChanged.current = true;
  const newMoved = chosen && !blocked && !!newText && newChanged.current;
  // Why there is nothing to import, said beside the disabled action and by the polite status alike.
  const nothingText = (() => {
    const all = plan.existing === 1 ? `The ${noun} the file names is` : `All ${counted(plan.existing, noun, nouns)} the file names are`;
    if (!plan.existing) return 'Nothing to import.';
    return existing === 'update'
      ? `Nothing to import. ${all} already as the file has ${plan.existing === 1 ? 'it' : 'them'}.`
      : `Nothing new to import. ${all} already here.`;
  })();
  const said = chosen
    ? [
        remapped,
        blocked
          ? `${counted(plan.problems.length, 'problem stops', 'problems stop')} the import.`
          : nothing
            ? nothingText
            : `${[
                plan.creates ? `${counted(plan.creates, `new ${noun}`, `new ${nouns}`)}${newStatusText(plan.creates, plan.published)}` : '',
                plan.existing
                  ? existing === 'skip'
                    ? `${counted(plan.existing, noun, nouns)} already here, skipped`
                    : plan.updates
                      ? `${counted(plan.updates, `${noun} updated`, `${nouns} updated`)}${plan.unchanged ? ` and ${plan.unchanged.toLocaleString()} unchanged` : ''}`
                      : `${counted(plan.existing, noun, nouns)} already as the file has ${plan.existing === 1 ? 'it' : 'them'}`
                  : '',
                plan.newTerms ? counted(plan.newTerms, 'new term', 'new terms') : '',
                plan.shortened.length ? counted(plan.shortened.length, 'title shortened', 'titles shortened') : '',
                plan.pictureLinks.length
                  ? counted(
                      plan.pictureLinks.reduce((n, l) => n + l.pictures, 0),
                      'picture kept as text',
                      'pictures kept as text'
                    )
                  : ''
              ]
                .filter(Boolean)
                .join('; ')}.`.replace(/^./, (c) => c.toUpperCase()),
        !blocked && existing === 'update' && changing.length ? `${namedChanges}.` : ''
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  // The entries a Webflow export's items move, as updating would move them: listed whichever is chosen for the rest.
  const moves = (existing === 'update' ? plan : updating && !updating.problems.length ? updating : null)?.moved ?? [];
  const choices = [
    // Offered only while a new record takes it: one whose status the file leaves blank, or has no column for.
    !blocked && plan.defaulted > 0 && (
      <div key="status" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`${uid}-status-title`}>
          {plan.defaulted < plan.creates
            ? `${plan.defaulted.toLocaleString()} of the ${counted(plan.creates, `new ${noun}`, `new ${nouns}`)}, with no status in the file`
            : statusMapped
              ? `The ${counted(plan.defaulted, `new ${noun}`, `new ${nouns}`)}, with no status in the file`
              : `The ${counted(plan.defaulted, `new ${noun}`, `new ${nouns}`)}`}
        </h4>
        <span className="post-import-options" role="radiogroup" aria-labelledby={`${uid}-status-title`}>
          <ReviewOption
            input={
              <input
                type="radio"
                name={`${uid}-new`}
                checked={newStatus === 'draft'}
                disabled={busy}
                onChange={() => chooseStatus('draft')}
                onKeyDown={enterChooses(() => chooseStatus('draft'))}
                aria-describedby={`${uid}-draft-note`}
                data-testid="record-import-draft"
              />
            }
            label={plan.defaulted === 1 ? 'Import as a draft' : 'Import as drafts'}
            note={`${plan.defaulted === 1 ? 'It stays' : 'They stay'} off the website until you publish ${plan.defaulted === 1 ? 'it' : 'each one'}.`}
            noteId={`${uid}-draft-note`}
          />
          <ReviewOption
            input={
              <input
                type="radio"
                name={`${uid}-new`}
                checked={newStatus === 'published'}
                disabled={busy}
                onChange={() => chooseStatus('published')}
                onKeyDown={enterChooses(() => chooseStatus('published'))}
                aria-describedby={`${uid}-publish-note`}
                data-testid="record-import-publish"
              />
            }
            label="Import as published"
            note={`${plan.defaulted === 1 ? 'It goes' : 'They go'} on the website the next time it is published.`}
            noteId={`${uid}-publish-note`}
          />
        </span>
      </div>
    ),
    plan.existing > 0 && (
      <div key="existing" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`${uid}-existing-title`}>
          {`The ${counted(plan.existing, noun, nouns)} already in ${name}`}
        </h4>
        <span className="post-import-options" role="radiogroup" aria-labelledby={`${uid}-existing-title`}>
          <ReviewOption
            input={
              <input
                type="radio"
                name={`${uid}-existing`}
                checked={existing === 'skip'}
                disabled={busy}
                onChange={() => chooseExisting('skip')}
                onKeyDown={enterChooses(() => chooseExisting('skip'))}
                aria-describedby={`${uid}-skip-note`}
              />
            }
            label={plan.existing === 1 ? 'Skip it' : 'Skip them'}
            note={`The file names ${plan.existing === 1 ? 'it' : 'them'} by slug. ${plan.existing === 1 ? 'It stays' : 'They stay'} as ${plan.existing === 1 ? 'it is' : 'they are'}, with any changes made here.`}
            noteId={`${uid}-skip-note`}
          />
          <ReviewOption
            input={
              <input
                type="radio"
                name={`${uid}-existing`}
                checked={existing === 'update'}
                disabled={busy}
                onChange={() => chooseExisting('update')}
                onKeyDown={enterChooses(() => chooseExisting('update'))}
                aria-describedby={`${uid}-update-note`}
                data-testid="record-import-update"
              />
            }
            label={plan.existing === 1 ? 'Update it from the file' : 'Update them from the file'}
            note={
              <span className="record-import-update-note">
                <span>
                  {table.format === 'csv'
                    ? `The file’s values in the columns chosen below replace ${plan.existing === 1 ? 'its' : 'theirs'}, including any changes made here. A blank cell resets its field to the default, except a blank status or publication date, which stays as it is. A title can’t be blank.`
                    : `The file’s values for the fields chosen below replace ${plan.existing === 1 ? 'its' : 'theirs'}, including any changes made here. A null resets a field to the default and "" empties a text field, except a blank status or publication date, which stays as it is. A title can’t be blank, and a value a record leaves out stays as it is.`}
                </span>
                {/* What would stop updating, said before it is chosen rather than after: listed below. */}
                {existing !== 'update' && updating && updating.problems.length > 0 && (
                  <span className="record-import-update-status record-import-update-problems" data-testid="record-import-update-problems">
                    {`${counted(updating.problems.length, 'problem in those rows would stop', 'problems in those rows would stop')} the import.`}
                  </span>
                )}
                {/* Nothing to bring in: said, so updating is never chosen for a change it can't make. */}
                {updating && !updating.problems.length && !updating.updates && (
                  <span className="record-import-update-status">
                    {`None would change: ${plan.existing === 1 ? 'it is' : 'they are'} already as the file has ${plan.existing === 1 ? 'it' : 'them'}.`}
                  </span>
                )}
                {/* What it would do to their status, said before it is chosen: once it is, the summary names them. */}
                {existing !== 'update' && updating && !updating.problems.length && statusChanges(updating).length > 0 && (
                  <span className="record-import-update-status">
                    {statusChanges(updating)
                      .map((t) => `${t[0].toUpperCase()}${t.slice(1)}.`)
                      .join(' ')}
                  </span>
                )}
              </span>
            }
            noteId={`${uid}-update-note`}
            warn={existing === 'update'}
          />
        </span>
        {existing !== 'update' && updating && updating.problems.length > 0 && (
          // The problems updating would meet, there to read before choosing it.
          <ReviewDisclosure
            className="record-import-updated"
            testId="record-import-update-problem-list"
            summary={`The ${counted(updating.problems.length, 'problem', 'problems')}, if you update ${plan.existing === 1 ? 'it' : 'them'}`}
          >
            <ul className="import-names single">{updating.problems.map(problemLine(updating))}</ul>
          </ReviewDisclosure>
        )}
        {updated.length > 0 && (
          // Which entries updating changes, by their titles here: there to check before choosing it.
          <ReviewDisclosure
            className="record-import-updated"
            testId="record-import-updated"
            summary={
              existing === 'update'
                ? `The ${counted(updated.length, `${noun} updated`, `${nouns} updated`)}`
                : `The ${counted(updated.length, noun, nouns)} updating would change`
            }
          >
            <ul className="import-names single record-import-people">
              {updated.map((r) => {
                const { title, status, details } = titleOf(r);
                return (
                  <li key={r.row} className="record-import-person">
                    <span>{title}</span>
                    <span>
                      {status && (
                        <>
                          <span className="sr-only">, </span>
                          {statusBadge(status)}
                        </>
                      )}
                    </span>
                    <span className="muted">
                      {details.length > 0 && (
                        <>
                          <span className="sr-only">, </span>
                          {details.join(', ')}
                        </>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </ReviewDisclosure>
        )}
      </div>
    ),
    // A Webflow export's items at a new slug (#6271): the entries they were imported as, moved, or new entries beside them.
    // Once matching by slug alone is chosen it stays offered, so a later choice can't hide it while it still applies.
    (plan.itemMoves > 0 || plan.itemConflicts > 0 || !matchItems) && (
      <div key="items" className="post-import-choice">
        <h4 className="post-import-choice-title" id={`${uid}-items-title`}>
          {plan.itemMoves > 0
            ? `The ${counted(plan.itemMoves, noun, nouns)} at a new slug in Webflow`
            : `The ${nouns} the file names by their Webflow item`}
        </h4>
        <span className="post-import-options" role="radiogroup" aria-labelledby={`${uid}-items-title`}>
          <ReviewOption
            input={
              <input
                type="radio"
                name={`${uid}-items`}
                checked={matchItems}
                disabled={busy}
                onChange={() => chooseItems(true)}
                onKeyDown={enterChooses(() => chooseItems(true))}
                aria-describedby={`${uid}-items-match-note`}
                data-testid="record-import-match-items"
              />
            }
            label="Match by Webflow item ID"
            note={
              plan.itemMoves === 1
                ? `It is the ${noun} imported from the same item, kept with its links. Updating moves it to its new slug.`
                : `Each is the ${noun} imported from the same item, kept with its links. Updating moves them to their new slugs.`
            }
            noteId={`${uid}-items-match-note`}
          />
          <ReviewOption
            input={
              <input
                type="radio"
                name={`${uid}-items`}
                checked={!matchItems}
                disabled={busy}
                onChange={() => chooseItems(false)}
                onKeyDown={enterChooses(() => chooseItems(false))}
                aria-describedby={`${uid}-items-slug-note`}
                data-testid="record-import-match-slugs"
              />
            }
            label="Match by slug alone"
            note={
              plan.itemMoves === 1
                ? `A record at a new slug is imported as a new ${noun}, and the ${noun} here stays at the old slug.`
                : `Records at a new slug are imported as new ${nouns}, and the ${nouns} here stay at the old slugs.`
            }
            noteId={`${uid}-items-slug-note`}
            warn={!matchItems && plan.itemMoves > 0}
          />
        </span>
        {moves.length > 0 && (
          // Where each entry moves, and where its old address leads then: there to compare before importing.
          <ReviewDisclosure
            className="record-import-updated"
            testId="record-import-moved"
            summary={
              existing === 'update'
                ? `The ${counted(moves.length, `${noun} moved`, `${nouns} moved`)}`
                : `The ${counted(moves.length, noun, nouns)} updating would move`
            }
          >
            <ul className="import-names single">
              {moves.map((m) => (
                <li key={m.row}>
                  {`${m.title}: `}
                  <code>{m.fromRoute ?? m.from}</code>
                  {' → '}
                  <code>{m.toRoute ?? m.to}</code>
                  {m.kept !== undefined && (
                    <span className="muted">
                      {m.kept ? ', and the old address leads to the new one.' : ', and the old address no longer leads anywhere.'}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </ReviewDisclosure>
        )}
      </div>
    )
  ].filter(Boolean);
  // The footer's status: what stops the import, leading to the columns it is in, or once nothing does, who updating
  // publishes and who it takes off the website. Nothing for an import that only adds.
  const footerStatus = (() => {
    if (busy || dead) return null;
    if (blocked) {
      const at = [...new Set(plan.problems.map((p) => (Object.hasOwn(plan.problemColumn, p) ? plan.problemColumn[p] : -1)))];
      const named = at.every((c) => c >= 0) && at.length <= 3;
      return (
        <>
          <TriangleAlert className="import-review-icon-blocked" aria-hidden="true" />
          <span>
            <ReviewJump
              to={`${uid}-problems`}
              label={`${counted(plan.problems.length, 'problem stops', 'problems stop')} this import: go to the list`}
            >
              {counted(plan.problems.length, 'problem', 'problems')}
            </ReviewJump>
            {` ${plan.problems.length === 1 ? 'stops' : 'stop'} this import`}
            {named && (
              <>
                {', in '}
                {at.map((c, i) => (
                  <Fragment key={c}>
                    {i > 0 && (i === at.length - 1 ? ' and ' : ', ')}
                    <ReviewJump to={`${uid}-col-${c}`} label={`${columnLabel(c)}: go to the column`}>
                      {columnLabel(c)}
                    </ReviewJump>
                  </Fragment>
                ))}
              </>
            )}
            .
          </span>
        </>
      );
    }
    // A choice that leaves nothing to import says so here, beside the action it turns off.
    if (nothing && chosen) return <span>{nothingText}</span>;
    const statusText = existing === 'update' && changing.length ? `${namedChanges}.` : '';
    const text = [statusText, newMoved ? `${newText}.`.replace(/^./, (c) => c.toUpperCase()) : ''].filter(Boolean).join(' ');
    if (!text) return null;
    return (
      <>
        {statusText && toDraft.length > 0 && <TriangleAlert className="import-review-warn" aria-hidden="true" />}
        <span>{text}</span>
      </>
    );
  })();
  return (
    <Modal
      title={`Import into ${name}`}
      icon={blocked ? <TriangleAlert className="import-review-icon-blocked" /> : <FileDown />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        dead ? (
          <button className="btn" onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            {/* What waits on the author, or what importing will do to the people already here: in view wherever the
                column list is scrolled, beside the action it qualifies. Said aloud by the status above, not here. */}
            <span className="post-import-status record-import-status" data-testid="record-import-footer-status">
              {footerStatus}
            </span>
            <span className="post-import-actions record-import-actions">
              <button
                className="btn"
                // While its pictures download, Cancel calls the import off: nothing of it lands.
                onClick={() => {
                  if (downloading) {
                    gone.current = true;
                    void api.project.cancelRecordImport(downloading).catch(() => undefined);
                  }
                  onClose();
                }}
                disabled={busy && !downloading}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                data-testid="record-import-confirm"
                onClick={() => void run()}
                disabled={busy || (blocked && !retry) || nothing}
              >
                {busy
                  ? downloading
                    ? `Downloading ${counted(planned.pictures, 'picture', 'pictures')}…`
                    : updatesOnly
                      ? 'Updating…'
                      : 'Importing…'
                  : retry
                    ? 'Try again'
                    : action}
              </button>
            </span>
          </>
        )
      }
    >
      {blocked && (
        // What stops it, first and in focus: read as the review opens, and its changes said by the polite status below
        // rather than re-read whole at every choice. One problem with no column is said as a sentence, as the post
        // review says its own.
        <div
          className="post-import-problems record-import-problems"
          id={`${uid}-problems`}
          data-testid="record-import-problems"
          tabIndex={-1}
          data-autofocus
        >
          {plan.problems.length === 1 && !inFile && !plan.deferred ? (
            <p className="scope-note danger">
              <TriangleAlert aria-hidden="true" />
              <span>
                {plan.problems[0]}
                {skipBy && ` ${skipBy}`}
              </span>
            </p>
          ) : (
            <div className="scope-note danger">
              <TriangleAlert aria-hidden="true" />
              <div className="record-import-problems-body">
                <p>
                  <strong>{`${counted(plan.problems.length, 'problem stops', 'problems stop')} this import.`}</strong>
                  {inFile > 0 &&
                    ` ${inFile === plan.problems.length ? `${inFile === 1 ? 'It is' : 'Each is'} marked at its column` : `${inFile.toLocaleString()} ${inFile === 1 ? 'is marked at its column' : 'are marked at their columns'}`} below. ${optional ? 'Fix the file and import it again, or leave out a column you don’t need.' : 'Fix the file, then import it again.'}`}
                  {skipBy && ` ${skipBy}`}
                </p>
                <ul>{plan.problems.slice(0, PROBLEMS_SHOWN).map(problemLine(plan))}</ul>
                {plan.deferred && (
                  <p className="record-import-problems-after">The links and formatted text in the file are checked once these are fixed.</p>
                )}
              </div>
            </div>
          )}
          {plan.problems.length > PROBLEMS_SHOWN && (
            <ReviewDisclosure summary={counted(plan.problems.length - PROBLEMS_SHOWN, 'more problem', 'more problems')}>
              <ul className="import-names single">
                {plan.problems.slice(PROBLEMS_SHOWN).map((p, i) => problemLine(plan)(p, PROBLEMS_SHOWN + i))}
              </ul>
            </ReviewDisclosure>
          )}
        </div>
      )}
      <ReviewSummary
        focusFirst={!blocked}
        rows={summaryGroups(
          [
            // What comes in, and where to. While something stops it, the counts would be the rows that could be read.
            !blocked && [
              `New ${nouns}`,
              <span data-testid="record-import-new">
                {plan.creates ? `${plan.creates.toLocaleString()}${newStatusText(plan.creates, plan.published, true)}` : 'None'}
              </span>
            ],
            ['Into', name]
          ],
          [
            // What it changes here.
            !blocked &&
              plan.existing > 0 && [
                'Already here',
                <span data-testid="record-import-existing">
                  {existing === 'update' ? (
                    <>
                      {plan.updates ? (
                        <span className="import-summary-replaced">{counted(plan.updates, `${noun} updated`, `${nouns} updated`)}</span>
                      ) : (
                        `${counted(plan.existing, noun, nouns)}, already as the file has ${plan.existing === 1 ? 'it' : 'them'}`
                      )}
                      {plan.updates > 0 && plan.unchanged > 0 && `, ${unchangedText(plan.unchanged)}`}
                    </>
                  ) : (
                    `${counted(plan.existing, noun, nouns)}, skipped`
                  )}
                </span>
              ],
            // Who goes on the website and who comes off it, by name, each way marked: the changes that matter most.
            !blocked &&
              existing === 'update' &&
              changing.length > 0 && [
                'Status changes',
                <ul className="import-summary-list record-import-status-list" data-testid="record-import-status-changes">
                  {(
                    [
                      ['published', toPublished],
                      ['draft', toDraft]
                    ] as const
                  ).map(
                    ([to, names]) =>
                      names.length > 0 && (
                        <li key={to}>
                          {statusBadge(to)}
                          <span className="sr-only">: </span>
                          <span>
                            {names.length <= STATUS_NAMED
                              ? names.join(', ')
                              : `${names.slice(0, STATUS_NAMED - 1).join(', ')} and ${(names.length - STATUS_NAMED + 1).toLocaleString()} more`}
                          </span>
                        </li>
                      )
                  )}
                </ul>
              ],
            !blocked && plan.newTerms > 0 && ['New terms', <span data-testid="record-import-terms">{newTermsText}</span>],
            // Downloaded into Assets as the import lands (#5394), each address once.
            !blocked &&
              plan.pictures > 0 && [
                'Pictures',
                <span data-testid="record-import-pictures">{`${counted(plan.pictures, 'picture', 'pictures')} to download into Assets`}</span>
              ]
          ],
          [
            // What is lost on the way in.
            outColumns.length > 0 && [
              outColumns.length === 1 ? 'Column left out' : 'Columns left out',
              <span data-testid="record-import-left-out">
                {/* Each by its name, a way to its select; a long list is counted, leading to the first. */}
                {outColumns.length <= LEFT_OUT_NAMED ? (
                  outColumns.map((c, i) => (
                    <Fragment key={c}>
                      {i > 0 && ', '}
                      <ReviewJump to={`${uid}-col-${c}`} label={`${columnLabel(c)} is left out: go to its column`}>
                        {columnLabel(c)}
                      </ReviewJump>
                    </Fragment>
                  ))
                ) : (
                  <ReviewJump to={`${uid}-col-${outColumns[0]}`} label={`${outColumns.length} columns are left out: go to the first`}>
                    {counted(outColumns.length, 'column', 'columns')}
                  </ReviewJump>
                )}
              </span>
            ],
            !blocked &&
              plan.shortened.length > 0 && [
                plan.shortened.length === 1 ? 'Title shortened' : 'Titles shortened',
                <span data-testid="record-import-shortened">{shortenedText}</span>
              ],
            !blocked &&
              plan.pictureLinks.length > 0 && [
                plan.pictureLinks.reduce((n, l) => n + l.pictures, 0) === 1 ? 'Picture kept as text' : 'Pictures kept as text',
                <span data-testid="record-import-picture-links">{pictureLinksText}</span>
              ],
            !blocked &&
              plan.otherStatus.length > 0 && [
                plan.otherStatus.length === 1 ? 'Status not known' : 'Statuses not known',
                <span data-testid="record-import-other-status">{otherStatusText}</span>
              ],
            leftOut.length > 0 && ['Not from the file', `${leftOut.join(', ')}, chosen in the editor`]
          ],
          [
            // Where from.
            ['From', `${table.name} (${rows})`]
          ]
        )}
      >
        {blocked
          ? 'Nothing has been imported.'
          : nothing
            ? existing === 'update'
              ? `Nothing to import: every ${noun} the file names is already in ${name} as the file has it.`
              : plan.existing
                ? updating && !updating.problems.length && !updating.updates
                  ? `Nothing to import: every ${noun} the file names is already in ${name} as the file has it.`
                  : updating?.problems.length
                    ? `Nothing new to import: every ${noun} the file names is already in ${name}, and updating ${plan.existing === 1 ? 'it' : 'them'} would meet the ${counted(updating.problems.length, 'problem', 'problems')} listed below.`
                    : `Nothing new to import: every ${noun} the file names is already in ${name}. Choose to update them below to bring in the file’s changes.`
                : 'Nothing to import: the file has no records.'
            : `Nothing changes until you ${verb}, and you can undo it in one step.`}
      </ReviewSummary>
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
      {!dead && choices.length > 0 && (
        <section className="import-review-group post-import-choices" aria-labelledby={`${uid}-choices`}>
          <ReviewHeading id={`${uid}-choices`}>{blocked || nothing ? 'Choices' : `Before you ${verb}`}</ReviewHeading>
          {choices}
        </section>
      )}
      {!dead && (
        <section className="import-review-group record-import-map" aria-labelledby={`${uid}-columns`}>
          <ReviewHeading id={`${uid}-columns`}>Where each column goes</ReviewHeading>
          <p className="record-import-map-lead" data-testid="record-import-map-lead">
            {(() => {
              // Matched by name while every place is the one the column's name suggested; chosen once any differs.
              const how = (n: number) =>
                byName ? (n === 1 ? 'is matched by name' : 'are matched by name') : n === 1 ? 'has a place' : 'have a place';
              if (inColumns === table.columns.length)
                return table.columns.length === 1 ? `The column ${how(1)}.` : `All ${table.columns.length} columns ${how(2)}.`;
              const out = outColumns.length === 1 ? `${columnLabel(outColumns[0])} is` : `${outColumns.length.toLocaleString()} are`;
              return inColumns
                ? `${inColumns.toLocaleString()} of ${counted(table.columns.length, 'column', 'columns')} ${how(inColumns)}. ${out} left out.`
                : `Every column is left out: choose where at least one goes.`;
            })()}
          </p>
          <div className="record-import-map-head" aria-hidden="true">
            <span className="record-import-head-name">In the file</span>
            <span className="record-import-head-sample">First value</span>
            <span className="record-import-head-select">Goes into</span>
          </div>
          <ul className="record-import-columns">
            {table.columns.map((_, i) => {
              const seen = sample(table, i);
              const out = !mapping[i];
              const id = `${uid}-col-${i}`;
              // Its problems, said where it is chosen: the ones that stop the import, or while skipping, the ones
              // updating would meet, which its link in the choice above leads here to.
              const now = columnProblems.get(i) ?? [];
              const would = now.length ? [] : (ifUpdating.get(i) ?? []);
              const issues = now.length ? now : would;
              // Leaving it out is a way past them, for a column an entry can do without (never Title or Slug).
              const canLeave = now.length > 0 && mapping[i] !== 'title' && mapping[i] !== 'slug';
              const isMoved = moved?.to === i && !mapping[moved.from];
              return (
                <li
                  key={i}
                  className={`record-import-column${out ? ' out' : ''}${now.length ? ' bad' : ''}${would.length ? ' would' : ''}`}
                  data-testid={`record-import-row-${i}`}
                >
                  <div className="record-import-column-name">
                    <label htmlFor={id}>
                      <b>{columnLabel(i)}</b>
                    </label>
                    {/* Its "Leave out" says so to a screen reader; the badge is for the eye scanning the list. */}
                    {out && (
                      <span className="badge" aria-hidden="true">
                        Left out
                      </span>
                    )}
                  </div>
                  <span className="record-import-column-sample" id={`${id}-sample`}>
                    {seen ? (
                      <>
                        {/* The heading above it is for the eye: said, it tells this value from a problem's. */}
                        <span className="sr-only">First value, </span>
                        {`“${seen}”`}
                      </>
                    ) : (
                      `Blank in every ${table.format === 'csv' ? 'row' : 'record'}`
                    )}
                  </span>
                  <span className="record-import-column-to" aria-hidden="true">
                    {!out && <ArrowRight />}
                  </span>
                  <select
                    id={id}
                    className="select"
                    data-testid={`record-import-column-${i}`}
                    value={mapping[i] ?? ''}
                    disabled={busy}
                    aria-invalid={now.length > 0 || undefined}
                    aria-describedby={[`${id}-sample`, issues.length ? `${id}-problems` : '', isMoved ? `${id}-moved` : '']
                      .filter(Boolean)
                      .join(' ')}
                    onChange={(e) => choose(i, (e.target.value || null) as RecordTarget | null)}
                  >
                    <option value="">Leave out</option>
                    {targets.map((t) => (
                      <option key={t} value={t}>
                        {shown(t)}
                      </option>
                    ))}
                  </select>
                  {issues.length > 0 && (
                    <div className="record-import-column-issues" id={`${id}-issues`} data-testid={`record-import-column-problems-${i}`}>
                      <TriangleAlert aria-hidden="true" />
                      <div>
                        {/* What the select is described by: the problems, not the action after them. */}
                        <div id={`${id}-problems`}>
                          {would.length > 0 && (
                            <p className="record-import-column-if">{`If you update the ${counted(plan.existing, noun, nouns)} already here:`}</p>
                          )}
                          <ul>
                            {issues.slice(0, COLUMN_PROBLEMS_SHOWN).map((p) => (
                              <li key={p}>{inColumn(p, i)}</li>
                            ))}
                          </ul>
                        </div>
                        {/* The rest of the column's problems, there to check whether they share a cause. */}
                        {issues.length > COLUMN_PROBLEMS_SHOWN && (
                          <ReviewDisclosure
                            className="record-import-column-more"
                            summary={`${counted(issues.length - COLUMN_PROBLEMS_SHOWN, 'more problem', 'more problems')} in this column`}
                          >
                            <ul>
                              {issues.slice(COLUMN_PROBLEMS_SHOWN).map((p) => (
                                <li key={p}>{inColumn(p, i)}</li>
                              ))}
                            </ul>
                          </ReviewDisclosure>
                        )}
                        {canLeave && (
                          <button
                            type="button"
                            className="link-btn record-import-leave"
                            aria-label={`Leave this column out: ${columnLabel(i)}`}
                            disabled={busy}
                            onClick={() => {
                              choose(i, null);
                              // Its button goes with its problems: the column's select keeps the place to read on from.
                              document.getElementById(id)?.focus();
                            }}
                          >
                            Leave this column out
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {/* Said where the choice was made: the column whose place this one took is left out now. */}
                  {isMoved && moved && (
                    <span className="record-import-column-moved" id={`${id}-moved`}>
                      {`Took this place from ${columnLabel(moved.from)}, which is left out now.`}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </Modal>
  );
}
