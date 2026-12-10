import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FileDown, TriangleAlert } from 'lucide-react';
import type { RecordTable } from '@shared/record-table';
import type { RecordImportProblem } from '@shared/api';
import { columnName } from '@shared/record-table';
import { viewAsRole } from '../lib/view-as';
import {
  fieldsLeftOut,
  fromText,
  planRecordImport,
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
import { api, commitOps, getState, setState, toast, undoAction, useStore } from '../store';
import { Modal } from '../components/ui';
import { entryNounLower, pluralNoun } from '@shared/content';
import { enterToggles, ReviewDisclosure, ReviewHeading, ReviewJump, ReviewOption, ReviewSummary, summaryGroups } from './ImportReview';
import './ImportReview.css';

/** The problems listed open; the rest are counted, since one fixed in the file often fixes the others like it. */
const PROBLEMS_SHOWN = 12;
/** The new terms named for each grouping; the rest are counted. */
const TERMS_SHOWN = 6;
/** How much of a column's first value the review shows, to say what the column holds. */
const SAMPLE_CHARS = 60;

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
  const r = await api.project
    .exportCollectionCsv(opening, collectionId)
    .catch((e: Error) => ({ ok: false, message: e.message, path: undefined, entries: undefined }));
  // Said in the project it was asked in, never over the next one.
  if (getState().snapshot?.workspaceKey !== opening) return;
  if (!r.ok) {
    if (r.message) toast(r.message, 'error');
    return;
  }
  const file = r.path?.split(/[\\/]/).pop() ?? 'the file';
  toast(`Exported ${counted(r.entries ?? 0, 'entry', 'entries')} to ${file}.`, 'info');
}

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
  // The project it was read for has closed, or the collection has gone: the review goes with it.
  useEffect(() => {
    if (!busy && !collection) onClose();
  });
  // Planned again only when the project or a choice changes, never for anything else the snapshot carries.
  const planned = useMemo(
    () => (state && collection ? planRecordImport(state, collectionId, table, mapping, existing, { newStatus }) : null),
    [state, collection, collectionId, table, mapping, existing, newStatus]
  );
  // What updating would do, said beside the choice before it is made.
  const updating = useMemo(
    () =>
      existing === 'update'
        ? planned
        : state && collection && planned?.existing && !planned.problems.length
          ? planRecordImport(state, collectionId, table, mapping, 'update', { newStatus })
          : null,
    [existing, planned, state, collection, collectionId, table, mapping, newStatus]
  );
  // While updating is chosen and something stops it, what skipping would do: a way past problems only updating meets.
  const skipping = useMemo(
    () =>
      existing === 'update' && state && collection && planned?.problems.length
        ? planRecordImport(state, collectionId, table, mapping, 'skip', { newStatus })
        : null,
    [existing, planned, state, collection, collectionId, table, mapping, newStatus]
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
      toast(
        done ? `${done} in ${name}.` : `Nothing changed in ${name}: its ${nouns} already show those pictures.`,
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
  const unchangedText = (n: number) => `${counted(n, 'is', 'are')} already as the file has ${n === 1 ? 'it' : 'them'}`;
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
    // Named as the problem names it ("Row 3, Shop: …"): the name is the link, told apart from a twin by its place.
    if (at >= 0 && lead && p.startsWith(`${lead}${name}: `))
      return (
        <li key={i}>
          {lead}
          <ReviewJump to={`${uid}-col-${at}`} label={`${columnLabel(at)}: go to the column`}>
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
            <ReviewJump to={`${uid}-col-${at}`} label={`Go to the ${columnLabel(at)} column`}>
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
      ? updating.records.filter((r) => (r.op as { type: string }).type === 'entry.update')
      : [];
  const titleOf = (op: unknown) => {
    const o = op as { entryId?: string; draft?: boolean };
    const e = o.entryId && Object.hasOwn(collection.entries, o.entryId) ? collection.entries[o.entryId] : undefined;
    return {
      title: e?.title || o.entryId || '',
      status: o.draft === false ? 'becomes published' : o.draft === true ? 'becomes a draft again' : ''
    };
  };
  // What a choice changes, said once, as it changes: the column moved, then what the import now does.
  const said = chosen
    ? [
        remapped,
        blocked
          ? `${counted(plan.problems.length, 'problem stops', 'problems stop')} the import.`
          : nothing
            ? 'Nothing to import.'
            : `${[
                plan.creates ? `${counted(plan.creates, `new ${noun}`, `new ${nouns}`)}${newStatusText(plan.creates, plan.published)}` : '',
                plan.existing
                  ? existing === 'skip'
                    ? `${counted(plan.existing, noun, nouns)} already here, skipped`
                    : plan.updates
                      ? `${counted(plan.updates, `${noun} updated`, `${nouns} updated`)}`
                      : `${counted(plan.existing, noun, nouns)} already as the file has ${plan.existing === 1 ? 'it' : 'them'}`
                  : '',
                plan.newTerms ? counted(plan.newTerms, 'new term', 'new terms') : ''
              ]
                .filter(Boolean)
                .join('; ')}.`.replace(/^./, (c) => c.toUpperCase()),
        !blocked && changing.length ? `${changing.join(' and ')}.`.replace(/^./, (c) => c.toUpperCase()) : ''
      ]
        .filter(Boolean)
        .join(' ')
    : '';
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
                    ? `The file’s value in each column chosen below replaces ${plan.existing === 1 ? 'its' : 'theirs'}, over any changes made here. A blank cell clears its field to its default, though a blank status or publication date stays as it is, and a title can’t be blank.`
                    : `The file’s value for each field chosen below replaces ${plan.existing === 1 ? 'its' : 'theirs'}, over any changes made here. A null clears a field to its default and "" empties a text field, though a blank status or publication date stays as it is, and a title can’t be blank. A value a record leaves out stays as it is.`}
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
                {updating && !updating.problems.length && statusChanges(updating).length > 0 && (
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
            summary={`The ${counted(updating.problems.length, 'problem', 'problems')} updating would meet`}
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
            <ul className="import-names single">
              {updated.map((r) => {
                const { title, status } = titleOf(r.op);
                return (
                  <li key={r.row}>
                    {title}
                    {status && <span className="muted">{`, ${status}`}</span>}
                  </li>
                );
              })}
            </ul>
          </ReviewDisclosure>
        )}
      </div>
    )
  ].filter(Boolean);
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
          </>
        )
      }
    >
      {blocked && (
        // What stops it, first and in focus: read as the review opens, and its changes said by the polite status below
        // rather than re-read whole at every choice. One problem with no column is said as a sentence, as the post
        // review says its own.
        <div className="post-import-problems record-import-problems" data-testid="record-import-problems" tabIndex={-1} data-autofocus>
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
                      {changing.length > 0 && (
                        <span data-testid="record-import-status-changes" className="import-summary-replaced">
                          {`, ${changing.join(' and ')}`}
                        </span>
                      )}
                      {plan.updates > 0 && plan.unchanged > 0 && `; ${unchangedText(plan.unchanged)}`}
                    </>
                  ) : (
                    `${counted(plan.existing, noun, nouns)}, skipped`
                  )}
                </span>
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
                {outColumns.length <= 3 ? (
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
            <span>In the file</span>
            <span>Goes into</span>
          </div>
          <ul className="record-import-columns">
            {table.columns.map((_, i) => {
              const seen = sample(table, i);
              const problems = plan.columnProblems[i] ?? 0;
              const out = !mapping[i];
              const id = `${uid}-col-${i}`;
              return (
                <li key={i} className={`record-import-column${out ? ' out' : ''}${problems ? ' bad' : ''}`}>
                  <div className="record-import-column-name">
                    <label htmlFor={id}>
                      <b>{columnLabel(i)}</b>
                    </label>
                    <span className="import-review-meta" id={`${id}-sample`}>
                      {seen ? `“${seen}”` : `Blank in every ${table.format === 'csv' ? 'row' : 'record'}`}
                    </span>
                    {problems > 0 && (
                      <span className="record-import-column-problem" id={`${id}-problems`}>
                        <TriangleAlert aria-hidden="true" />
                        {`${counted(problems, 'problem', 'problems')} in this column`}
                      </span>
                    )}
                    {/* Said where the choice was made: the column whose place this one took is left out now. */}
                    {moved?.to === i && !mapping[moved.from] && (
                      <span className="record-import-column-moved" id={`${id}-moved`}>
                        {`Took this place from ${columnLabel(moved.from)}, which is left out now.`}
                      </span>
                    )}
                  </div>
                  <select
                    id={id}
                    className="select"
                    data-testid={`record-import-column-${i}`}
                    value={mapping[i] ?? ''}
                    disabled={busy}
                    aria-describedby={[
                      `${id}-sample`,
                      problems ? `${id}-problems` : '',
                      moved?.to === i && !mapping[moved.from] ? `${id}-moved` : ''
                    ]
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
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </Modal>
  );
}
