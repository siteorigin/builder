/**
 * Form choices from a collection (#3183): a contact form's dropdown or single-choice question whose
 * answers are the entries of one of the site's collections (the workshops on offer, the services a studio runs), kept
 * on the form's placement by the question's row (`InstanceNode.choiceSources`). Each time the site is generated the
 * question offers one choice per entry its query finds, labelled with the field it names, followed by its own extra
 * choices ("Help me choose"), so adding, renaming or filtering out an entry in Content changes the form with it. The
 * website receives plain choices, exactly as if they had been typed in: nothing reads a collection in the visitor's
 * browser.
 *
 * An entry's choice is sent as its label, so whoever reads the answers sees which entry was picked; renaming the entry
 * changes what later answers say. Its ID is the entry's, so a picked choice stays picked while the entries move.
 */
import type {
  ChoiceConnection,
  ChoiceOption,
  Collection,
  ComponentDefinition,
  EntryDoc,
  InstanceNode,
  ProjectState,
  StringProp
} from './types';
import { isBinding } from './types';
import { CURRENT_COLLECTION, isTodayClause, normalizeCollectionQuery, queryCollection, queryEntries } from './collection-query';
import { fieldFitProblem, rowFieldSchema, rowFieldValue, asType } from './collection-rows';
import { isFormDefinition, offersFormChoices } from './form-contract';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/** The form's property that holds its questions. */
export const FORM_FIELDS_PROP = 'fields';

/**
 * The question types whose answers can come from a collection: a dropdown and a single choice. A group of checkboxes is
 * left out: a form service that takes its ticked answers as one text joins them with commas, so an entry whose label
 * holds one could not be told from two entries ticked together.
 */
export const CHOICE_SOURCE_TYPES: readonly string[] = ['select', 'choice'];

/** The label field a new connection starts with. */
export const DEFAULT_CHOICE_LABEL_FIELD = 'title';

/** The prefix of an entry's choice ID: a question's own choices never hold a colon (engine/values.ts normalizeChoices). */
const ENTRY_CHOICE = 'entry:';

/** What the form's code reads a question's choices with, however it is spaced: a copy that still reads them this way takes them from a collection. */
const CHOICES_SOURCE = /\bfunction\s+choicesOf\s*\(\s*field\s*\)/;
/** And what it reads them from: the question's own `options`, where the generator puts a collection's entries. */
const OPTIONS_READ = /\bfield\??\.options\b/;

/** What a choice's label has to be: plain text, as an entry field shows it. */
const LABEL_TARGET: StringProp = { type: 'string', label: 'Choice label', default: '' };

const isChoice = (o: unknown): o is ChoiceOption => {
  const c = o as ChoiceOption;
  return (
    !!c &&
    typeof c === 'object' &&
    !Array.isArray(c) &&
    typeof c.id === 'string' &&
    typeof c.label === 'string' &&
    typeof c.value === 'string'
  );
};

/** Two labels or values whoever reads the answers would take for the same one. */
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A connection read into its canonical form, or null when it is none: a query that is no query, a label field that is
 * not text, or extra choices that are not choices.
 */
export function normalizeChoiceConnection(raw: unknown): ChoiceConnection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { query, labelField, extras } = raw as { query?: unknown; labelField?: unknown; extras?: unknown };
  const q = normalizeCollectionQuery(query);
  if (!q || typeof labelField !== 'string' || !labelField) return null;
  if (extras !== undefined && (!Array.isArray(extras) || !extras.every(isChoice))) return null;
  return {
    query: q,
    labelField,
    ...(Array.isArray(extras) && extras.length ? { extras: extras.map((o) => ({ id: o.id, label: o.label, value: o.value })) } : {})
  };
}

/**
 * Whether a definition's questions can take their answers from a collection: the theme's contact form, which offers
 * choices, or a copy of it (made unique, say) whose code still reads each question's choices from its `options`.
 */
export function takesChoiceSources(def: ComponentDefinition | undefined): boolean {
  if (offersFormChoices(def)) return true;
  if (
    !def ||
    def.kind !== 'code' ||
    !isFormDefinition(def) ||
    !CHOICES_SOURCE.test(def.source ?? '') ||
    !OPTIONS_READ.test(def.source ?? '')
  )
    return false;
  const fields = def.properties[FORM_FIELDS_PROP];
  return (
    fields?.type === 'list' &&
    fields.fields.options?.type === 'choices' &&
    fields.fields.type?.type === 'enum' &&
    fields.fields.type.options.some((o) => CHOICE_SOURCE_TYPES.includes(o.value))
  );
}

/** Why `field` of `collection` cannot label a choice, or null when it can: text, a choice or a number an entry shows. */
export function choiceLabelProblem(collection: Collection, field: string): string | null {
  const schema = rowFieldSchema(collection, field);
  if (!schema || field === 'entryLink')
    return `labels its choices with "${field.slice(0, 60)}", which entries of ${collection.settings.name} do not have.`;
  const misfit = fieldFitProblem(schema, LABEL_TARGET);
  return misfit ? `labels its choices with “${schema.label}”, which is not text a choice can show.` : null;
}

/**
 * What is wrong with a connection, said after the question's name, or null. The query names its collection (a form
 * offers the same answers on every page it is on, so never the page's own) and compares no date with today's (a
 * form's choices are fixed when the site is generated).
 */
export function choiceConnectionProblem(state: ProjectState, raw: unknown): string | null {
  const connection = normalizeChoiceConnection(raw);
  if (!connection)
    return 'takes its choices from a collection by a setting that cannot be read: name its collection, the field that labels each choice, and give each filter a field, an operator and a value.';
  const { query } = connection;
  if (query.collectionId === CURRENT_COLLECTION)
    return 'takes its choices from the collection of the page it is on, which a form cannot: name the collection.';
  if (query.excludeCurrent) return 'leaves out the entry whose page it is on, which a form cannot: its choices are the same on every page.';
  const collection = queryCollection(state, query);
  if (!collection) return `takes its choices from the collection “${query.collectionId.slice(0, 60)}”, which the project does not have.`;
  if ((query.where ?? []).some((c) => isTodayClause(collection, c)))
    return "compares a date with today's, which a form's choices cannot: they are fixed when the site is published. Compare with a date instead.";
  return choiceLabelProblem(collection, connection.labelField);
}

/** One entry's label, as its choice shows it: the field as the entry shows it, on one line. */
function entryLabel(state: ProjectState, collection: Collection, entry: EntryDoc, field: string): string {
  return String(asType('string', rowFieldValue(state, collection, entry, field)) ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The choices a connection offers now: one per entry its query finds that has a label, in the query's order, then its
 * extra choices. An entry whose label another choice already shows is told apart by its address (`slug`), then by
 * its ID. A connection that cannot be read offers its extra choices alone.
 */
export function connectedChoices(state: ProjectState, raw: unknown): ChoiceOption[] {
  const connection = normalizeChoiceConnection(raw);
  if (!connection) return [];
  const extras = connection.extras ?? [];
  const collection = queryCollection(state, connection.query);
  if (!collection || !rowFieldSchema(collection, connection.labelField)) return extras.map((o) => ({ ...o }));
  const taken: string[] = extras.flatMap((o) => [o.label, o.value]);
  const out: ChoiceOption[] = [];
  for (const entry of queryEntries(state, connection.query)) {
    const label = entryLabel(state, collection, entry, connection.labelField);
    if (!label) continue;
    // Told apart by its address, then its ID, then a number, until no other choice shows or sends the same.
    const slug = typeof entry.slug === 'string' && entry.slug ? entry.slug : entry.id;
    const candidates = [label, `${label} (${slug})`, `${label} (${entry.id})`];
    let shown = candidates.find((c) => !taken.some((t) => same(t, c)));
    for (let n = 2; !shown; n++) if (!taken.some((t) => same(t, `${label} (${entry.id} ${n})`))) shown = `${label} (${entry.id} ${n})`;
    taken.push(shown);
    out.push({ id: `${ENTRY_CHOICE}${entry.id}`, label: shown, value: shown });
  }
  return [...out, ...extras.map((o) => ({ ...o }))];
}

/** The connection of one question of a placement, by its row ID, if it has one. */
export function choiceSourceOf(node: Pick<InstanceNode, 'choiceSources'>, itemId: string): ChoiceConnection | undefined {
  const raw = own(node.choiceSources, itemId);
  return raw === undefined ? undefined : (normalizeChoiceConnection(raw) ?? (raw as ChoiceConnection));
}

/**
 * A form's questions as the website shows them: each question of a type that offers choices and is connected to a
 * collection offers the choices it finds now (connectedChoices); every other question is as stored. `value` is the
 * `fields` value the placement gives (its own, or the definition's default). The value is returned as it is when no
 * question is connected, or when the list is bound from outside, which only the placement around it knows.
 */
export function withChoiceSources(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  node: Pick<InstanceNode, 'choiceSources'>,
  prop: string,
  value: unknown
): unknown {
  if (
    prop !== FORM_FIELDS_PROP ||
    !node.choiceSources ||
    typeof node.choiceSources !== 'object' ||
    !Array.isArray(value) ||
    isBinding(value)
  )
    return value;
  if (!takesChoiceSources(def)) return value;
  let changed = false;
  const out = value.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || !CHOICE_SOURCE_TYPES.includes(row.type as string)) return item;
    const raw = own(node.choiceSources, row.id);
    if (raw === undefined) return item;
    changed = true;
    return { ...row, options: connectedChoices(state, raw) };
  });
  return changed ? out : value;
}
