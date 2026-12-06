import { useEffect, useId, useMemo, useState } from 'react';
import { FileDown, TriangleAlert } from 'lucide-react';
import type { RecordTable } from '@shared/record-table';
import { columnName } from '@shared/record-table';
import {
  fieldsLeftOut,
  planRecordImport,
  recordTargets,
  suggestMapping,
  targetLabel,
  type ExistingRecords,
  type NewRecordStatus,
  type RecordMapping,
  type RecordTarget
} from '@pipeline/record-import';
import { api, commitOps, getState, setState, toast, undoAction, useStore } from '../store';
import { Modal } from '../components/ui';
import { entryNounLower, pluralNoun, withArticle } from '@shared/content';
import { ReviewHeading, ReviewSummary } from './ImportReview';
import './ImportReview.css';

/** The problems listed open; the rest are counted, since one fixed in the file often fixes the others like it. */
const PROBLEMS_SHOWN = 12;
/** How much of a column's first value the review shows, to say what the column holds. */
const SAMPLE_CHARS = 60;

const counted = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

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

/** How a new entry's status is told in the review and the toast: "3 drafts and 2 published". */
function newStatusText(creates: number, published: number): string {
  const drafts = creates - published;
  if (!published) return drafts === 1 ? 'a draft' : 'drafts';
  if (!drafts) return 'published';
  return `${counted(drafts, 'draft', 'drafts')} and ${published.toLocaleString()} published`;
}

/**
 * What importing a file of records into a collection would do (#1917), before anything changes: where each column
 * goes (suggested by its name, chosen by the author), how many new entries arrive (drafts, or published as their
 * status or the author's choice says) and how many already here are skipped or updated, and every problem that stops
 * it, by record and column. Importing makes one change the author can undo; the plan follows the project as it is
 * while the dialog is open.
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
  const [mapping, setMapping] = useState<RecordMapping>(() =>
    collection ? suggestMapping(collection, table.columns) : table.columns.map(() => null)
  );
  const [existing, setExisting] = useState<ExistingRecords>('skip');
  const [newStatus, setNewStatus] = useState<NewRecordStatus>('draft');
  const [busy, setBusy] = useState(false);
  // The project it was read for has closed, or the collection has gone: the review goes with it.
  useEffect(() => {
    if (!busy && !collection) onClose();
  });
  // Planned again only when the project or a choice changes, never for anything else the snapshot carries.
  const plan = useMemo(
    () => (state && collection ? planRecordImport(state, collectionId, table, mapping, existing, { newStatus }) : null),
    [state, collection, collectionId, table, mapping, existing, newStatus]
  );
  if (!snap || !collection || !plan) return null;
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
  const statusMapped = mapping.includes('status');
  // Updating can publish an entry here or take one off the website: said, since the review shows no entry by name.
  const changing = [
    plan.publishing ? `publishes ${counted(plan.publishing, noun, nouns)}` : '',
    plan.unpublishing ? `makes ${counted(plan.unpublishing, `${noun} a draft`, `${nouns} drafts`)} again` : ''
  ].filter(Boolean);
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
      // Refused (the project changed meanwhile, which commitOps says): the review stays, planned again as it is now.
      if (!r?.ok) return;
      onClose();
      const done = [
        plan.creates ? `Imported ${counted(plan.creates, noun, nouns)} as ${newStatusText(plan.creates, plan.published)}` : '',
        plan.updates ? `${plan.creates ? 'updated' : 'Updated'} ${counted(plan.updates, noun, nouns)}` : ''
      ]
        .filter(Boolean)
        .join(' and ');
      toast(
        `${done} in ${name}.`,
        'info',
        r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
      );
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
          <button
            className="btn btn-primary"
            data-testid="record-import-confirm"
            onClick={() => void run()}
            disabled={busy || blocked || nothing}
          >
            {busy ? 'Importing…' : action}
          </button>
        </>
      }
    >
      <ReviewSummary
        focusFirst
        rows={[
          [
            'From',
            `${table.name} · ${counted(table.rows.length, table.format === 'csv' ? 'row' : 'record', table.format === 'csv' ? 'rows' : 'records')}`
          ],
          ['Into', name],
          [
            `New ${nouns}`,
            plan.creates ? (
              <>
                <span data-testid="record-import-new" aria-live="polite">
                  {plan.creates.toLocaleString()},{' '}
                  {plan.published ? `as ${newStatusText(plan.creates, plan.published)}` : 'as drafts to publish once checked'}.
                </span>
                {/* Offered only while a new record takes it: one whose status the file leaves blank, or has no column for. */}
                {plan.defaulted > 0 && (
                  <span
                    className="post-import-existing"
                    role="radiogroup"
                    aria-label={statusMapped ? `New ${nouns} whose status is blank` : `New ${nouns}`}
                  >
                    <label>
                      <input
                        type="radio"
                        name={`${uid}-new`}
                        checked={newStatus === 'draft'}
                        disabled={busy}
                        onChange={() => setNewStatus('draft')}
                        data-testid="record-import-draft"
                      />{' '}
                      {statusMapped ? 'Blank status: draft' : 'Import as drafts'}
                    </label>
                    <label>
                      <input
                        type="radio"
                        name={`${uid}-new`}
                        checked={newStatus === 'published'}
                        disabled={busy}
                        onChange={() => setNewStatus('published')}
                        data-testid="record-import-publish"
                      />{' '}
                      {statusMapped ? 'Blank status: published' : 'Import published'}
                    </label>
                  </span>
                )}
              </>
            ) : (
              'None'
            )
          ],
          plan.existing > 0 && [
            'Already here',
            <>
              <span data-testid="record-import-existing">
                {alreadyLabel}
                {existing === 'update' && plan.unchanged
                  ? ` (${counted(plan.unchanged, 'is', 'are')} already as the file has ${plan.unchanged === 1 ? 'it' : 'them'})`
                  : ''}
                .
              </span>
              {existing === 'update' && changing.length > 0 && (
                <span data-testid="record-import-status-changes"> Updating {changing.join(' and ')}, as the file’s status says.</span>
              )}
              <span className="post-import-existing" role="radiogroup" aria-label={`What to do with the ${nouns} already in ${name}`}>
                <label>
                  <input
                    type="radio"
                    name={`${uid}-existing`}
                    checked={existing === 'skip'}
                    disabled={busy}
                    onChange={() => setExisting('skip')}
                  />{' '}
                  Leave them as they are
                </label>
                <label>
                  <input
                    type="radio"
                    name={`${uid}-existing`}
                    checked={existing === 'update'}
                    disabled={busy}
                    onChange={() => setExisting('update')}
                    data-testid="record-import-update"
                  />{' '}
                  Update them from the file
                </label>
              </span>
            </>
          ],
          plan.newTerms > 0 && [
            'New terms',
            <span data-testid="record-import-terms">
              {counted(plan.newTerms, 'term', 'terms')} the file names, added to {name}.
            </span>
          ],
          leftOut.length > 0 && [
            'Not from the file',
            `${leftOut.join(', ')}: ${leftOut.length === 1 ? 'it is' : 'they are'} chosen in the editor.`
          ]
        ]}
      >
        {existing === 'update' && plan.existing > 0
          ? 'Updating changes only the columns chosen below: a blank cell clears its excerpt, field, author, revision date or terms, and leaves a status or publication date as it is (a title can’t be blank). Nothing changes until you import, and you can undo the import in one step.'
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
          {plan.problems.length > PROBLEMS_SHOWN && (
            <p className="import-review-rest">
              And {counted(plan.problems.length - PROBLEMS_SHOWN, 'other problem', 'other problems')} like these. Fix them in the file, then
              import it again.
            </p>
          )}
        </section>
      )}
      <section className="import-review-group" aria-labelledby={`${uid}-columns`}>
        <ReviewHeading id={`${uid}-columns`}>What each column holds</ReviewHeading>
        <ul className="record-import-columns">
          {table.columns.map((_, i) => {
            const named = columnName(table, i);
            // Two columns named alike are told apart by their place.
            const label = table.columns.filter((_c, j) => columnName(table, j) === named).length > 1 ? `${named} (column ${i + 1})` : named;
            const seen = sample(table, i);
            return (
              <li key={i} className="record-import-column">
                <label htmlFor={`${uid}-col-${i}`} className="record-import-column-name">
                  <b>{label}</b>
                  {seen && <span className="import-review-meta">{seen}</span>}
                </label>
                <select
                  id={`${uid}-col-${i}`}
                  className="select"
                  data-testid={`record-import-column-${i}`}
                  value={mapping[i] ?? ''}
                  disabled={busy}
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
    </Modal>
  );
}
