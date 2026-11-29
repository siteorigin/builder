import { useEffect, useId, useMemo, useState } from 'react';
import { FileDown, TriangleAlert } from 'lucide-react';
import type { RecordTable } from '@shared/record-table';
import { columnName } from '@shared/record-table';
import { fieldsLeftOut, planRecordImport, recordTargets, suggestMapping, targetLabel, type ExistingRecords, type RecordMapping, type RecordTarget } from '@engine/record-import';
import { api, commitOps, getState, toast, undoAction, useStore } from '../store';
import { Modal } from '../components/ui';
import { entryNounLower, pluralNoun, withArticle } from '../lib/content';
import { ReviewHeading, ReviewSummary } from './ImportReview';
import './ImportReview.css';

/** The problems listed open; the rest are counted, since one fixed in the file often fixes the others like it. */
const PROBLEMS_SHOWN = 12;
/** How much of a column's first value the review shows, to say what the column holds. */
const SAMPLE_CHARS = 60;

const counted = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * Choose a spreadsheet (.csv) or JSON file of records for collection `collectionId` of the project open as `opening`
 * and read it: the table to review (RecordImportDialog), or null when there is none (the chooser closed, or the file
 * could not be read, which is said). Nothing changes until the author imports from the review.
 */
export async function chooseRecordFile(collectionId: string, opening: string): Promise<RecordTable | null> {
  if (getState().snapshot?.workspaceKey !== opening || getState().leaving) return null;
  const r = await api.project.readRecordFile(opening, collectionId).catch((e: Error) => ({ ok: false as const, message: e.message }));
  if (getState().snapshot?.workspaceKey !== opening || getState().leaving) return null;
  if (!r.ok) {
    if (r.message) toast(r.message, 'error');
    return null;
  }
  return r.table;
}

/** Save collection `collectionId` of the project open as `opening` as a spreadsheet, and say where it went. */
export async function exportCollectionCsv(collectionId: string, opening: string): Promise<void> {
  if (getState().snapshot?.workspaceKey !== opening) return;
  const r = await api.project.exportCollectionCsv(opening, collectionId).catch((e: Error) => ({ ok: false, message: e.message, path: undefined, entries: undefined }));
  if (!r.ok) {
    if (r.message) toast(r.message, 'error');
    return;
  }
  const file = r.path?.split(/[\\/]/).pop() ?? 'the file';
  toast(`Exported ${counted(r.entries ?? 0, 'entry', 'entries')} to ${file}.`, 'info');
}

/** A column's first value, as the review shows it beside the column's name: its text, cut short. */
function sample(table: RecordTable, column: number): string {
  for (const row of table.rows) {
    const v = row[column];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) continue;
    const text = (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s+/g, ' ').trim();
    return text.length > SAMPLE_CHARS ? `${text.slice(0, SAMPLE_CHARS - 1)}…` : text;
  }
  return '';
}

/**
 * What importing a file of records into a collection would do (#1917), before anything changes: where each column
 * goes (suggested by its name, chosen by the author), how many new entries arrive (as drafts) and how many already here
 * are skipped or updated, and every problem that stops it, by record and column. Importing makes one change the author
 * can undo; the plan follows the project as it is while the dialog is open.
 */
export function RecordImportDialog({ collectionId, opening, table, onClose }: { collectionId: string; opening: string; table: RecordTable; onClose: () => void }) {
  const uid = useId();
  const snap = useStore((s) => s.snapshot);
  const collection = snap && snap.workspaceKey === opening && Object.hasOwn(snap.state.collections, collectionId) ? snap.state.collections[collectionId] : undefined;
  const [mapping, setMapping] = useState<RecordMapping>(() => (collection ? suggestMapping(collection, table.columns) : table.columns.map(() => null)));
  const [existing, setExisting] = useState<ExistingRecords>('skip');
  const [busy, setBusy] = useState(false);
  // The project it was read for has closed, or the collection has gone: the review goes with it.
  useEffect(() => {
    if (!busy && !collection) onClose();
  });
  const plan = useMemo(() => (snap && collection ? planRecordImport(snap.state, collectionId, table, mapping, existing) : null), [snap, collection, collectionId, table, mapping, existing]);
  if (!snap || !collection || !plan) return null;
  const name = collection.settings.name;
  const noun = entryNounLower(collection);
  const nouns = pluralNoun(noun);
  const targets = recordTargets(collection);
  const leftOut = fieldsLeftOut(collection);
  const blocked = plan.problems.length > 0;
  const nothing = !blocked && !plan.records.length;
  const action = (() => {
    const make = plan.creates ? `Import ${counted(plan.creates, noun, nouns)}` : '';
    if (!plan.updates) return make || 'Import';
    return make ? `${make} and update ${plan.updates.toLocaleString()}` : `Update ${counted(plan.updates, noun, nouns)}`;
  })();
  const choose = (column: number, target: RecordTarget | null) =>
    // A target goes to one column: choosing it here takes it from the one that had it.
    setMapping((m) => m.map((t, i) => (i === column ? target : t === target ? null : t)));
  const run = async () => {
    setBusy(true);
    try {
      // The plan as the dialog shows it, made against this revision: one made since is the project changing meanwhile.
      const r = await commitOps(
        plan.records.map((p) => p.op),
        action,
        undefined,
        snap.revision
      );
      if (!r?.ok) return;
      onClose();
      const done = [plan.creates ? `Imported ${counted(plan.creates, noun, nouns)} as ${plan.creates === 1 ? 'a draft' : 'drafts'}` : '', plan.updates ? `${plan.creates ? 'updated' : 'Updated'} ${counted(plan.updates, noun, nouns)}` : ''].filter(Boolean).join(' and ');
      toast(`${done} in ${name}.`, 'info', r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined);
    } finally {
      setBusy(false);
    }
  };
  const alreadyLabel = `${counted(plan.existing, `record names ${withArticle(noun)}`, `records name ${nouns}`)} already in ${name}, by slug`;
  return (
    <Modal
      title={`Import into ${name}`}
      icon={blocked ? <TriangleAlert className="import-review-icon-blocked" /> : <FileDown />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" data-testid="record-import-confirm" onClick={() => void run()} disabled={busy || blocked || nothing}>
            {busy ? 'Importing…' : action}
          </button>
        </>
      }
    >
      <ReviewSummary
        focusFirst
        rows={[
          ['From', `${table.name} · ${counted(table.rows.length, table.format === 'csv' ? 'row' : 'record', table.format === 'csv' ? 'rows' : 'records')}`],
          ['Into', name],
          [`New ${nouns}`, plan.creates ? `${plan.creates.toLocaleString()}, as drafts to publish once checked` : 'None'],
          plan.existing > 0 && [
            'Already here',
            <>
              <span data-testid="record-import-existing">
                {alreadyLabel}
                {existing === 'update' && plan.unchanged ? ` (${counted(plan.unchanged, 'is', 'are')} already as the file has ${plan.unchanged === 1 ? 'it' : 'them'})` : ''}.
              </span>
              <span className="post-import-existing" role="radiogroup" aria-label={`What to do with the ${nouns} already in ${name}`}>
                <label>
                  <input type="radio" name={`${uid}-existing`} checked={existing === 'skip'} disabled={busy} onChange={() => setExisting('skip')} /> Leave them as they are
                </label>
                <label>
                  <input type="radio" name={`${uid}-existing`} checked={existing === 'update'} disabled={busy} onChange={() => setExisting('update')} data-testid="record-import-update" /> Update them from the file
                </label>
              </span>
            </>
          ],
          leftOut.length > 0 && ['Not from the file', `${leftOut.join(', ')}: ${leftOut.length === 1 ? 'it is' : 'they are'} chosen in the editor.`]
        ]}
      >
        {existing === 'update' && plan.existing > 0
          ? 'Updating changes only the columns chosen below: a blank cell clears what it holds. Nothing changes until you import, and you can undo the import in one step.'
          : 'Nothing changes until you import, and you can undo the import in one step.'}
      </ReviewSummary>
      {blocked && (
        <section className="import-review-group post-import-problems" data-testid="record-import-problems" role="alert">
          {plan.problems.slice(0, PROBLEMS_SHOWN).map((p, i) => (
            <p key={i} className="scope-note danger">
              <TriangleAlert aria-hidden="true" />
              <span>{p}</span>
            </p>
          ))}
          {plan.problems.length > PROBLEMS_SHOWN && <p className="import-review-rest">And {counted(plan.problems.length - PROBLEMS_SHOWN, 'other problem', 'other problems')} like these. Fix them in the file, then import it again.</p>}
        </section>
      )}
      <section className="import-review-group" aria-labelledby={`${uid}-columns`}>
        <ReviewHeading id={`${uid}-columns`}>What each column holds</ReviewHeading>
        <ul className="record-import-columns">
          {table.columns.map((_, i) => {
            const label = columnName(table, i);
            const seen = sample(table, i);
            return (
              <li key={i} className="record-import-column">
                <label htmlFor={`${uid}-col-${i}`} className="record-import-column-name">
                  <b>{label}</b>
                  {seen && <span className="import-review-meta">{seen}</span>}
                </label>
                <select id={`${uid}-col-${i}`} className="select" data-testid={`record-import-column-${i}`} value={mapping[i] ?? ''} disabled={busy} onChange={(e) => choose(i, (e.target.value || null) as RecordTarget | null)}>
                  <option value="">Leave out</option>
                  {targets.map((t) => (
                    <option key={t} value={t}>
                      {targetLabel(collection, t)}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
      </section>
    </Modal>
  );
}
