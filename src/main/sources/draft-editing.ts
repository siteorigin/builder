/**
 * The main process's side of editing a Sanity source's drafts (#4651): what the editor may ask (checked as it arrives
 * over IPC), and the author's words for each way an action fails. Nothing a server said is ever in them.
 */
import type { DraftRevisions, DraftValue, SanityDraftRequest } from '@shared/sanity-drafts';
import {
  draftRichTextProblem,
  isDraftAsset,
  isDraftRichText,
  isRevision,
  isSanityDocumentId,
  MAX_DRAFT_FIELDS
} from '@shared/sanity-drafts';
import type { DraftRunError } from './client';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const isRevisions = (v: unknown): v is DraftRevisions =>
  isRecord(v) &&
  Object.keys(v).length === 2 &&
  (v.published === null || isRevision(v.published)) &&
  (v.draft === null || isRevision(v.draft)) &&
  (v.published !== null || v.draft !== null);

/**
 * A detail's value as a Save sends it: a document's text only within its bounds, holding what Portable Text's words
 * hold, and a picture or a file by its asset's ID alone.
 */
const isValue = (v: unknown): v is DraftValue =>
  v === null ||
  typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  (typeof v === 'string' && v.length <= 5000) ||
  isDraftAsset(v) ||
  (isDraftRichText(v) && draftRichTextProblem(v) === null);

/** `v` as a draft request, when it is exactly one (its kind's keys and nothing else), or null. */
export function draftRequestOf(v: unknown): SanityDraftRequest | null {
  if (!isRecord(v) || typeof v.kind !== 'string') return null;
  const keys = (...k: string[]) => Object.keys(v).every((x) => x === 'kind' || k.includes(x)) && k.every((x) => Object.hasOwn(v, x));
  const id = isSanityDocumentId(v.id) ? v.id : null;
  switch (v.kind) {
    case 'list':
      return keys() ? { kind: 'list' } : null;
    case 'read':
    case 'history':
      return keys('id') && id ? { kind: v.kind, id } : null;
    case 'publish':
    case 'discard':
    case 'unpublish':
      return keys('id', 'base') && id && isRevisions(v.base)
        ? { kind: v.kind, id, base: { published: v.base.published, draft: v.base.draft } }
        : null;
    case 'save': {
      if (!keys('id', 'base', 'values') || !id || !isRevisions(v.base) || !isRecord(v.values)) return null;
      const entries = Object.entries(v.values);
      if (entries.length > MAX_DRAFT_FIELDS || !entries.every(([k, x]) => typeof k === 'string' && k.length <= 120 && isValue(x)))
        return null;
      return {
        kind: 'save',
        id,
        base: { published: v.base.published, draft: v.base.draft },
        values: Object.fromEntries(entries) as Record<string, DraftValue>
      };
    }
    case 'revision':
      return keys('id', 'variant', 'revision') && id && (v.variant === 'published' || v.variant === 'draft') && isRevision(v.revision)
        ? { kind: 'revision', id, variant: v.variant, revision: v.revision }
        : null;
    case 'upload':
      return keys('id', 'key') && id && typeof v.key === 'string' && v.key.length <= 120 ? { kind: 'upload', id, key: v.key } : null;
    default:
      return null;
  }
}

/** Whether a request changes the document in Sanity. */
export const changesDocument = (r: SanityDraftRequest): r is Extract<SanityDraftRequest, { base: DraftRevisions }> =>
  r.kind === 'save' || r.kind === 'publish' || r.kind === 'discard' || r.kind === 'unpublish';

/** The author's words for a draft action of source `name` that failed with `code`; `secret` is the name of its write secret. */
export function draftFailureMessage(name: string, code: DraftRunError['code'], secret: string): string {
  switch (code) {
    case 'auth':
      return `Sanity refused the secret “${name}” edits drafts with (${secret}). Check it is saved, and that its token may edit documents (an Editor’s token, or one with more access).`;
    case 'network':
      return 'Sanity could not be reached. Check your connection and try again.';
    case 'missing':
      return 'That document is no longer in Sanity, or the token may not read it.';
    case 'conflict':
      return 'This document changed in Sanity since it was opened here, so nothing was changed. It has been read again: look at it before saving again.';
    case 'unknown':
      return 'Sanity did not say whether the change was made. The document has been read again: check it before trying again.';
    case 'too-large':
      return `“${name}” has more documents than can be listed here. Narrow its query to edit them here, or edit them in Sanity Studio.`;
    case 'invalid':
      return 'Sanity answered in a way SiteOrigin Builder does not read, so nothing more was done.';
    case 'timeout':
      return 'Sanity took too long to answer, so it was stopped. If a change was sent, check the document before trying again.';
    case 'stopped':
      return 'It was stopped.';
    case 'crashed':
      return 'Editing stopped unexpectedly. The document has been read again: check it before trying again.';
    case 'incomplete':
      return 'It cannot be published yet: put right the details marked.';
    default:
      return 'It could not be done. Try again.';
  }
}

/** The author's words for an upload to source `name`'s assets (#4653) that failed with `code`. */
export function uploadFailureMessage(name: string, code: DraftRunError['code'], secret: string): string {
  switch (code) {
    case 'auth':
    case 'network':
      return draftFailureMessage(name, code, secret);
    case 'invalid':
      return 'Sanity answered the upload in a way SiteOrigin Builder does not read, so the file is not used. Try again.';
    case 'timeout':
      return 'The upload took too long, so it was stopped. Try again.';
    case 'stopped':
      return 'The upload was stopped.';
    case 'crashed':
      return 'The upload stopped unexpectedly. Try again.';
    default:
      return 'Sanity did not take the file. Check it is one Sanity holds, and try again, or upload it in Sanity Studio.';
  }
}
