/**
 * What landing a contributor's approved proposal may write (#4336), given only by the main process's editorial service
 * (main/editorial/entries.ts) once the host has decided it: never an edit, never the assistant, never the renderer, as a
 * source's sync is granted (see SourceSyncGrant). One batch writes one entry: the pictures promoted for it, then the
 * entry itself, made or changed in the collection its brief named and nowhere else.
 */
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';

/** The one entry a decision writes. A page's proposal (#4337) is another kind of target. */
export interface EditorialEntryTarget {
  kind: 'entry';
  collectionId: string;
  entryId: string;
  mode: 'create' | 'update';
}

export interface EditorialSyncGrant {
  target: EditorialEntryTarget;
  /** The library pictures the batch may add: those promoted from the proposal's attachments, by asset ID. */
  assets: readonly string[];
}

/** What a proposal writes of an entry: its words, pictures, byline, terms and fields, and whether it is published. */
const CONTENT_KEYS = new Set([
  'type',
  'collectionId',
  'entryId',
  'title',
  'excerpt',
  'body',
  'featuredImage',
  'featuredImageAlt',
  'featuredImageDecorative',
  'authors',
  'terms',
  'values',
  'seoTitle',
  'description',
  'draft'
]);

/**
 * Why a decision's batch asks for more than its grant allows, or null: library pictures it promoted, each once, then
 * the one entry it names, with nothing but what a proposal writes. Never an entry's address, dates, indexing, sharing
 * picture, translation or where it came from, and never a published entry made a draft: the website keeps it.
 */
export function editorialSyncRefusal(state: ProjectState, ops: readonly EditOperation[], grant: EditorialSyncGrant): string | null {
  const { target } = grant;
  if (!ops.length) return 'A decision writes its entry.';
  const added = new Set<string>();
  for (const op of ops.slice(0, -1)) {
    if (op.type !== 'asset.add') return `A decision cannot ${op.type}.`;
    if (op.asset.kind !== 'image') return 'A decision adds only pictures to the library.';
    if (!grant.assets.includes(op.asset.id) || added.has(op.asset.id)) return 'A decision adds only the pictures it promoted.';
    added.add(op.asset.id);
  }
  const last = ops[ops.length - 1];
  const kind = target.mode === 'create' ? 'entry.create' : 'entry.update';
  if (last.type !== kind) return `This decision ${target.mode === 'create' ? 'adds' : 'changes'} one entry, and nothing else.`;
  if (last.collectionId !== target.collectionId || last.entryId !== target.entryId)
    return 'A decision writes only the entry its brief named.';
  const extra = Object.keys(last).find((k) => !CONTENT_KEYS.has(k) && (last as Record<string, unknown>)[k] !== undefined);
  if (extra) return `A decision does not change an entry’s ${extra}.`;
  // A new entry's byline is the proposal's, none included: never the collection's default author by omission.
  if (last.type === 'entry.create' && last.authors === undefined) return 'A decision names the new entry’s byline.';
  if (last.type === 'entry.update') {
    const entry = state.collections?.[target.collectionId]?.entries?.[target.entryId];
    if (!entry || !Object.hasOwn(state.collections[target.collectionId].entries, target.entryId))
      return 'The entry the decision writes is no longer there.';
    // Nor a scheduled one (#5504): out of drafts, it is the owner's to hold back.
    if (last.draft === true && entry.draft === false) return 'A decision never takes a published entry off the website.';
  }
  return null;
}
