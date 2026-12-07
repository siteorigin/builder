import type { EditOperation, OperationType } from '../ops';
import type { CollectionFieldSchema } from '../types';

/**
 * A live session's Copy Editor: a client who changes the words and pictures on the site's pages and nothing else. It
 * edits the text of a page's own text elements, and the properties a design marks `copyEditable` (its copy, its
 * pictures) on the components placed on a page and the copy of the items of their lists (#2191), the cell text and
 * column names of a table a design marks (#3457), a page's search title and description, and the words of a
 * collection's entries (#2187): their prose and search text, in entries it writes as drafts too. It never changes what
 * is on a page or how it is arranged, which items a list has, a table's rows, columns, alignment or links, the
 * structure of the shared header and footer, a design, the site's styles or settings, a collection's settings or which
 * entries are published, the asset library, or where a contact form sends its messages.
 *
 * This is the half of the policy that reads only the operations, so it can turn an edit away before anything runs. The
 * host's check against the project (engine/copy-editor.ts) holds every operation, and the project the batch would
 * leave, to the rest.
 */
export const COPY_EDITOR_OPERATIONS = [
  'node.setContent',
  'instance.setProp',
  'instance.editTable',
  'page.update',
  'entry.create',
  'entry.update'
] as const satisfies readonly OperationType[];

/** The table steps a copy editor may take (#3457): one cell's words, and one column's name. */
export const COPY_EDITOR_TABLE_ACTIONS = ['setCell', 'renameColumn'] as const;

/** What a step of each kind names beyond the table it changes: setCell a cell and its words, renameColumn a column and its name. */
const TABLE_STEP_FIELDS: Record<(typeof COPY_EDITOR_TABLE_ACTIONS)[number], readonly string[]> = {
  setCell: ['rowId', 'columnId', 'value'],
  renameColumn: ['columnId', 'value']
};

const TABLE_HOST = 'Only the host can change a table’s rows, columns, alignment or imports.';

/**
 * The longest cell a copy editor sends, as its text form (engine/table.ts TABLE_LIMITS.cellSource, which refuses any
 * longer), or as spans written out, with room for each span's marks and link. Held here, before the engine reads it,
 * so a step the host never granted costs it no more than one cell's reading.
 */
export const COPY_EDITOR_CELL_SOURCE = 2000;
const COPY_EDITOR_CELL_SPANS = COPY_EDITOR_CELL_SOURCE * 4;

/** The page settings a copy editor may change: what search results and link previews show of it (#2187). */
export const COPY_EDITOR_PAGE_FIELDS = ['seoTitle', 'description'] as const;

/**
 * The details of an entry a copy editor may write (#2187): its words, the description of the picture it already has,
 * its search title and description, and its custom fields of written words (copyEditableField). Never its address,
 * dates, whether it is published, its pictures, its groupings, or how search engines treat it.
 */
export const COPY_EDITOR_ENTRY_FIELDS = [
  'title',
  // Names written out; never which authors of the directory it credits (guestEntryChange).
  'authors',
  'excerpt',
  'body',
  // One picture of the text's words alone (#4143): less than the whole text, which it may write.
  'bodyPicture',
  'featuredImageAlt',
  'values',
  'seoTitle',
  'description'
] as const;

/** Whether a copy editor may write a custom field of this kind: words, plain or rich, never a date or anything else. */
export const copyEditableField = (schema: CollectionFieldSchema | undefined): boolean =>
  schema?.type === 'richtext' || (schema?.type === 'string' && schema.format === undefined);

/** How deep a value is looked into for a binding: rich text is blocks of runs of spans, a link value one more. */
const MAX_VALUE_DEPTH = 8;

/** Whether a value carries a binding (`$prop`, `$item`, `$entry`, `$state`, `$query`...) anywhere in it. */
export function carriesBinding(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object') return false;
  if (depth > MAX_VALUE_DEPTH) return true;
  if (Array.isArray(value)) return value.some((v) => carriesBinding(v, depth + 1));
  return Object.keys(value).some((k) => k.startsWith('$') || carriesBinding((value as Record<string, unknown>)[k], depth + 1));
}

/** The fields an operation sets, beyond what names its target. */
const fieldsOf = (op: object, ...target: string[]) =>
  Object.keys(op).filter((k) => k !== 'type' && !target.includes(k) && (op as Record<string, unknown>)[k] !== undefined);

/**
 * Why a Copy Editor may not make this edit, from the operation alone, or null when the project still has to decide
 * (engine/copy-editor.ts). Only the own content of a page, the header or the footer: the text of a text element, one
 * whole property of a placed component, or one field of one item of its list (never a whole item, or an object's
 * field), to a written value, never a binding. A page's search title and description. An entry's words and search
 * text (COPY_EDITOR_ENTRY_FIELDS), and a new entry only as a draft, under the ID the editor gave it, so the host can
 * tell it from every other.
 */
export function copyEditorOperationProblem(op: EditOperation): string | null {
  if (!(COPY_EDITOR_OPERATIONS as readonly string[]).includes(op.type)) return `A copy editor cannot make "${op.type.slice(0, 60)}" edits.`;
  if (op.type === 'page.update') {
    const fields = fieldsOf(op, 'pageId');
    if (!fields.length) return 'A copy editor changes a page’s search title and description.';
    const other = fields.filter((k) => !(COPY_EDITOR_PAGE_FIELDS as readonly string[]).includes(k));
    return other.length ? `Only the host can change a page’s ${other.join(', ').slice(0, 120)}.` : null;
  }
  if (op.type === 'entry.create' || op.type === 'entry.update') {
    const create = op.type === 'entry.create';
    if (create && op.entryId === undefined) return 'A copy editor’s new entry names its ID.';
    // A new entry is a draft already: saying so is no change.
    const fields = fieldsOf(op, 'collectionId', 'entryId').filter((k) => !(create && k === 'draft' && op.draft === true));
    const other = fields.filter((k) => !(COPY_EDITOR_ENTRY_FIELDS as readonly string[]).includes(k));
    if (other.includes('draft')) return 'Only the host can publish or unpublish an entry.';
    if (other.length) return `Only the host can change an entry’s ${other.join(', ').slice(0, 120)}.`;
    if (carriesBinding(op.body) || carriesBinding(op.values))
      return 'A copy editor writes text and pictures, never a connection to other content.';
    return null;
  }
  if (op.type !== 'node.setContent' && op.type !== 'instance.setProp' && op.type !== 'instance.editTable')
    return 'A copy editor changes only text and pictures.';
  if (op.owner.kind !== 'page' && !(op.owner.kind === 'shell' && (op.owner.id === 'header' || op.owner.id === 'footer')))
    return 'A copy editor changes only what is on the site’s pages, its header and its footer.';
  if (op.type === 'instance.editTable') return tableStepProblem(op);
  if (op.type === 'node.setContent' && op.field !== 'text') return 'A copy editor changes only the words of a text element.';
  // One field of one item of a list (#2191), named by both; never a whole item, or one field of an object.
  if (
    op.type === 'instance.setProp' &&
    (op.itemId !== undefined || op.field !== undefined) &&
    !(typeof op.itemId === 'string' && op.itemId && typeof op.field === 'string' && op.field)
  )
    return 'A copy editor changes a component’s own text and pictures, or one field of a list’s item, never a group’s whole.';
  if (carriesBinding(op.value)) return 'A copy editor writes text and pictures, never a connection to other content.';
  return null;
}

/**
 * Why a Copy Editor may not take this step on a table, from the step alone (#3457): only one cell's words, named by its
 * row and column, or one column's name, named by its ID, with nothing else a step can carry (a position, new rows, an
 * import's mode). Whether the words keep the cell's links is the host's to check against the table (engine/copy-editor.ts).
 */
function tableStepProblem(op: Extract<EditOperation, { type: 'instance.editTable' }>): string | null {
  if (!(COPY_EDITOR_TABLE_ACTIONS as readonly string[]).includes(op.action)) return TABLE_HOST;
  const action = op.action as (typeof COPY_EDITOR_TABLE_ACTIONS)[number];
  if (fieldsOf(op, 'owner', 'nodeId', 'prop', 'action').some((k) => !TABLE_STEP_FIELDS[action].includes(k))) return TABLE_HOST;
  const named = (id: unknown) => typeof id === 'string' && id.length > 0;
  if (action === 'setCell' && (!named(op.rowId) || !named(op.columnId) || (typeof op.value !== 'string' && !Array.isArray(op.value))))
    return 'A copy editor rewords one cell of a table, named by its row and column.';
  if (action === 'renameColumn' && (!named(op.columnId) || typeof op.value !== 'string'))
    return 'A copy editor renames one column of a table, named by its ID.';
  if (typeof op.value === 'string' ? op.value.length > COPY_EDITOR_CELL_SOURCE : JSON.stringify(op.value).length > COPY_EDITOR_CELL_SPANS)
    return 'A copy editor’s cell or column name is too long.';
  if (carriesBinding(op.value)) return 'A copy editor writes text and pictures, never a connection to other content.';
  return null;
}
