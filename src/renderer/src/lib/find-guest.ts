import type { CopyOnlyGrant } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ProjectState, RichText } from '@shared/types';
import { isTextBlock } from '@shared/richtext';
import type { GuestRole } from '@shared/live/limits';
import { checkEditBatch } from '@shared/live/capabilities';
import { HOST_PUBLISHED_ENTRY, publishedEntryEdit } from '@engine/guest-edits';
import { copyBatchProblem } from './copy-only';
import { storedFieldValue, type ContentField, type ContentMatch } from '@shared/find-content';

/**
 * Find and replace for a live session's guest (#2189): which matches its role lets it change. A match outside the role
 * (the site's details, a design, or for a copy editor anything but the words and pictures on a page, the header or the
 * footer, a page's search text, and an entry's words: #2187), and anything in a published entry (#4323), is held, unticked,
 * with why, so it never goes to the host in a batch the host refuses whole. The host checks every batch again; this only
 * keeps the editor from offering what it would refuse.
 */

export const HOST_SITE_DETAILS = 'Only the host can change the site’s details.';
export const HOST_AUTHORS = 'Only the host can change the site’s authors.';
export const HOST_ENTRIES = 'Only the host can change a collection’s entries.';
export const HOST_PAGE_SEARCH = 'Only the host can change a page’s search title and description.';
export const HOST_DESIGN = 'Only the host can change a component’s design or a collection’s layout.';
export const COPY_LINKS = 'A copy editor changes the words of a link, not where it goes. Only the host can change this.';
export const HOST_ONLY = 'Only the host can change this.';
export const COPY_CLEARS = 'A copy editor rewords text but does not empty it: that changes the layout, which is the host’s.';

/**
 * The edit Find and replace would send for this field, with the field's value as it is: the same operation type,
 * owner and target as planReplace's, so a role's checks read it as they would the real one. Null for a field the
 * planner never edits (a component's design).
 */
function fieldOperation(f: ContentField): EditOperation | null {
  // An image's alt text goes with its image, and a picture's in an entry's text with that text.
  const value = storedFieldValue(f);
  if (f.setting) {
    const st = f.setting;
    if (st.kind === 'page') return { type: 'page.update', pageId: st.pageId, [st.field]: f.value } as EditOperation;
    if (st.kind === 'site') return { type: 'site.update', [st.field]: f.value } as EditOperation;
    if (st.kind === 'author') return { type: 'author.update', authorId: st.authorId, [st.field]: f.value } as EditOperation;
    return { type: 'site.update', identity: { [st.field]: f.value } } as EditOperation;
  }
  if (f.entry) {
    // The detail of the entry it changes, so a role's checks read which one (#2187).
    const { collectionId, entryId, field, valueName, row } = f.entry;
    // A picture of the text listed with its block (#4143) is changed alone, as the alt text list sends it.
    if (field === 'pictureAlt' && f.alt?.block !== undefined)
      return { type: 'entry.update', collectionId, entryId, bodyPicture: { block: f.alt.block, alt: f.value } } as EditOperation;
    // Its credits as planReplace sends them (#4332): the names written out, and the directory's authors as they are.
    if (field === 'author')
      return {
        type: 'entry.update',
        collectionId,
        entryId,
        authors: (Array.isArray(f.value) ? f.value : []).map((c) => (typeof c === 'string' ? { credit: c } : { authorId: c.authorId }))
      } as EditOperation;
    const fields =
      field === 'value'
        ? // A list's cell is sent with its row, as the list it is in.
          { values: { [valueName ?? '']: row ? [{ id: row.id, [row.cell]: value }] : value } }
        : { [field === 'seoDescription' ? 'description' : field === 'pictureAlt' ? 'body' : field]: f.value };
    return { type: 'entry.update', collectionId, entryId, ...fields } as EditOperation;
  }
  const s = f.source;
  const owner = f.owner;
  if (!s || owner.kind === 'site' || owner.kind === 'entry') return null;
  if (s.kind === 'node') return { type: 'node.setContent', owner, nodeId: f.nodeId, field: s.field, value } as EditOperation;
  if (s.kind === 'tableColumn')
    return {
      type: 'instance.editTable',
      owner,
      nodeId: f.nodeId,
      prop: s.prop,
      action: 'renameColumn',
      columnId: s.columnId,
      value: f.value
    } as EditOperation;
  // A cell is one paragraph of spans, as planReplace sends it.
  if (s.kind === 'tableCell') {
    const [block] = Array.isArray(f.value) ? (f.value as RichText) : [];
    return {
      type: 'instance.editTable',
      owner,
      nodeId: f.nodeId,
      prop: s.prop,
      action: 'setCell',
      rowId: s.rowId,
      columnId: s.columnId,
      value: block && isTextBlock(block) ? block.spans : []
    } as EditOperation;
  }
  if (!s.itemId || !s.field)
    return {
      type: 'instance.setProp',
      owner,
      nodeId: f.nodeId,
      prop: s.prop,
      ...(!s.itemId && s.field !== undefined ? { field: s.field } : {}),
      value
    } as EditOperation;
  return {
    type: 'instance.setProp',
    owner,
    nodeId: f.nodeId,
    prop: s.prop,
    itemId: s.itemId,
    value: { [s.field]: value }
  } as EditOperation;
}

/**
 * Why a guest holding `role` cannot replace a match of this kind in this field, or undefined when it can. A copy
 * editor's `grant` is the host's, paused or not, so pausing holds the batch (as the project block says) without
 * changing which matches are its to choose. A viewer changes nothing, which the project's read-only hold says once.
 */
export function guestHold(
  state: ProjectState,
  f: ContentField,
  kind: ContentMatch['kind'],
  role: GuestRole,
  grant: CopyOnlyGrant | null
): string | undefined {
  if (role === 'viewer') return undefined;
  // What visitors read of a published entry is the host's: a guest opens it to read, and leaves a note (#4323). One
  // synced from a source keeps saying so: nobody changes it here.
  if (f.entry && !f.entry.draft && !f.entry.synced) return HOST_PUBLISHED_ENTRY;
  const op = fieldOperation(f);
  if (!op) return f.owner.kind === 'site' || f.owner.kind === 'entry' ? HOST_ONLY : HOST_DESIGN;
  const checked = checkEditBatch(role, { operations: [op] });
  if (!checked.ok && checked.error.code === 'PERMISSION_DENIED') {
    if (op.type === 'site.update') return HOST_SITE_DETAILS;
    if (op.type === 'author.update') return HOST_AUTHORS;
    if (op.type === 'entry.update') return HOST_ENTRIES;
    if (op.type === 'page.update') return HOST_PAGE_SEARCH;
    const owner = 'owner' in op ? op.owner.kind : '';
    return owner === 'page' || owner === 'shell' ? HOST_ONLY : HOST_DESIGN;
  }
  if (role !== 'copy-editor') return undefined;
  // A copy editor rewords a link's words; where it goes is the page's structure, the host's (engine/copy-editor.ts).
  if (kind === 'link') return COPY_LINKS;
  const problem = grant ? copyBatchProblem(state, grant, [op]) : { message: HOST_ONLY };
  if (!problem) return undefined;
  return problem.message.startsWith('Only the host') ? HOST_ONLY : `${problem.message} ${HOST_ONLY}`;
}

/**
 * The matches as a guest holding `role` sees them: each one its role does not reach held, and marked `hostOnly`, in
 * place of any other reason it is held (a guest can't open the writer or a design to change it there either). Worked
 * out once per field and kind, however many matches a field holds.
 */
export function guestMatches(
  state: ProjectState,
  matches: ContentMatch[],
  role: GuestRole | null,
  grant: CopyOnlyGrant | null
): ContentMatch[] {
  if (!role || role === 'viewer') return matches;
  const holds = new Map<string, string | undefined>();
  return matches.map((m) => {
    const k = `${m.field.key}\u0000${m.kind}`;
    if (!holds.has(k)) holds.set(k, guestHold(state, m.field, m.kind, role, grant));
    const hold = holds.get(k);
    return hold ? { ...m, blocked: hold, hostOnly: true } : m;
  });
}

/** Whether a text or rich text value is left with no words or pictures in it. */
function emptied(value: unknown): boolean {
  if (typeof value === 'string') return !value.trim();
  if (!Array.isArray(value)) return false;
  const json = JSON.stringify(value);
  if (/"type":"image"/.test(json)) return false;
  return ![...json.matchAll(/"text":"((?:[^"\\]|\\.)*)"/g)].some((m) => (JSON.parse(`"${m[1]}"`) as string).trim());
}

/**
 * Why the host would refuse a guest's batch by its edits, or null: the editor's last check before Replace. For a copy
 * editor, a text the replacement empties as well, which the host refuses against the project the batch leaves
 * (engine/copy-editor.ts) and the guest's copy of the project, without its designs' source, cannot check whole. A link
 * a removal would take away the plan refuses itself.
 */
export function guestBatchProblem(
  state: ProjectState,
  plan: { operations: EditOperation[] },
  role: GuestRole | null,
  grant: CopyOnlyGrant | null
): string | null {
  const { operations } = plan;
  if (!role || role === 'viewer' || !operations.length) return null;
  const checked = checkEditBatch(role, { operations });
  if (!checked.ok) return checked.error.message;
  if (publishedEntryEdit(state, operations) >= 0) return HOST_PUBLISHED_ENTRY;
  if (role !== 'copy-editor') return null;
  if (!grant) return HOST_ONLY;
  const refused = copyBatchProblem(state, grant, operations);
  if (refused) return refused.message;
  return operations.some((op) => (op.type === 'node.setContent' || op.type === 'instance.setProp') && emptied(op.value))
    ? COPY_CLEARS
    : null;
}
