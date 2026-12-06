/**
 * A post's Search & sharing settings as they are saved (#703), from the post writer or the SEO view alike: what each
 * change writes and the undo step it is named by, worked out the same way wherever it was made, and the save itself,
 * which the writer follows as one of its own when it holds the same post.
 */
import type { EntryDoc, EntrySeo, EntryStructuredType } from '@shared/types';
import { typePhrase } from '@shared/entry-structured-data';
import { normalizeRoute } from '@shared/routes';
import { dropKeptDraft, keptDraft, keptDraftKey, keptField } from './kept-drafts';
import { retainRefused } from './pending';
import { applyOps, markDraft } from '../store';
import { followPostChange } from './post-draft';
import type { PostRef } from './posts';

/** One change to a post's search settings, as its control reports it. */
export type PostSeoChange =
  | { kind: 'title' | 'description'; text: string }
  | { kind: 'socialImage'; assetId: string | null }
  | { kind: 'canonical'; url: string }
  | { kind: 'noindex' | 'searchHidden'; on: boolean }
  /** What its page is about for search engines, or null for its collection's type. */
  | { kind: 'structuredType'; type: EntryStructuredType | null };

/** What a change writes into the post (an `entry.update`'s fields), and the undo step it is named by. */
export interface PostSeoEdit {
  fields: Record<string, unknown>;
  label: string;
}

/**
 * The edit a change makes to `entry` as it is saved now, or null when it changes nothing: a title or description is
 * trimmed first, so text that differs from the saved one only by spaces at its ends writes nothing.
 */
export function postSeoEdit(entry: EntryDoc, change: PostSeoChange): PostSeoEdit | null {
  const seo: EntrySeo = entry.seo && typeof entry.seo === 'object' ? entry.seo : {};
  switch (change.kind) {
    case 'title': {
      const text = change.text.trim();
      return text !== (seo.title ?? '') ? { fields: { seoTitle: text }, label: 'Change post browser title' } : null;
    }
    case 'description': {
      const text = change.text.trim();
      return text !== (seo.description ?? '') ? { fields: { description: text }, label: 'Change post description' } : null;
    }
    case 'socialImage':
      return {
        fields: { socialImage: change.assetId || null },
        label: change.assetId ? 'Change post sharing image' : 'Use the default sharing image'
      };
    case 'canonical':
      return { fields: { canonical: change.url }, label: change.url ? 'Change post canonical URL' : 'Clear post canonical URL' };
    case 'noindex':
      return { fields: { noindex: change.on }, label: change.on ? 'Hide post from search engines' : 'Show post to search engines' };
    case 'searchHidden':
      return { fields: { searchHidden: change.on }, label: change.on ? 'Hide post from site search' : 'Show post in site search' };
    case 'structuredType':
      if ((seo.structuredType ?? null) === change.type) return null;
      return {
        fields: { structuredType: change.type },
        label: change.type ? `Make post ${typePhrase(change.type)} for search engines` : 'Use the collection’s type for search engines'
      };
  }
}

/** The place the SEO view keeps a post's slug text under while it can't be saved. */
export const seoSlugKey = (post: PostRef) => `seo:entry:${post.collectionId}:${post.entryId}:slug`;

/**
 * Whether the view keeps slug text for the post that its saved slug (`slug`) doesn't say, whether or not the view still
 * shows it. Text the project has caught up with since (an Undo) is nothing unsaved, and is let go here, as the field
 * would on showing it, so it never stands in the way again.
 */
/** Whether the view keeps slug text for the post that its saved slug doesn't say, only looked up: safe while rendering. */
export function seoSlugKept(workspaceKey: string | undefined, post: PostRef, slug: string): boolean {
  const kept = keptDraft(keptField(workspaceKey, seoSlugKey(post)));
  return !!kept && normalizeRoute(kept.text).slice(1, -1) !== slug;
}

export function seoSlugUnsaved(workspaceKey: string | undefined, post: PostRef, slug: string): boolean {
  const field = keptField(workspaceKey, seoSlugKey(post));
  const kept = keptDraft(field);
  if (!kept) return false;
  if (normalizeRoute(kept.text).slice(1, -1) !== slug) return true;
  dropKeptDraft(field);
  markDraft(keptDraftKey(field), false);
  retainRefused(keptDraftKey(field), null);
  return false;
}

/**
 * Save an edit of `post`'s search settings made outside the post writer (the SEO view): written as the writer writes
 * its own, and when the writer holds that same post, followed by it as one of its own field changes, so its Publish
 * and Save draft wait for it and hear when it was refused. Resolves to the project's answer, or null when refused.
 */
export function savePostSeo(post: PostRef, edit: PostSeoEdit): Promise<Array<Record<string, unknown>> | null> {
  const saved = applyOps(
    [{ type: 'entry.update', collectionId: post.collectionId, entryId: post.entryId, ...edit.fields } as never],
    edit.label
  );
  followPostChange(post, saved);
  return saved;
}
