/**
 * What Import takes where it was opened (#3695): the dialog lists it, the Content panel's Import… says why a
 * collection takes nothing, and the assistant refuses to open Import for one. The main process checks the same again
 * once it knows what the file is.
 */
import type { ProjectState } from '@shared/types';
import { collectionKind, importBlogId, postImportTargetProblem } from '@shared/collections';
import { recordImportTargetProblem } from './record-import';

/** A format Import reads, as the dialog lists it: `static-site`, a plain website's folder, whose pages come in (#4562). */
export type ImportFormat = 'wordpress' | 'markdown' | 'static-site' | 'records';

/**
 * What Import takes into collection `collectionId` of `state` (null: the project's blog, importBlogId: Posts, made by
 * the import when the project has no collection posts can go into), or into the site's pages (`pages`, whose export's
 * posts go into the blog): the formats it reads there, and a note saying why it takes nothing, or only an export's
 * pages, when that is so. `refused`: it takes nothing.
 */
export function importOffer(
  state: ProjectState,
  target: { collectionId: string | null; pages?: boolean }
): { formats: ImportFormat[]; note: string | null; refused: boolean } {
  // The blog (#4200), when none is named, is the project's own once it has one: what it takes is what Import takes.
  const blogId = importBlogId(state);
  const blog = () => (Object.hasOwn(state.collections, blogId) ? importOffer(state, { collectionId: blogId }) : null);
  if (target.pages) {
    // An export's pages, or a website's (#4562), come in as the site's whatever the blog takes; its posts, or a Markdown
    // folder's, only if it takes them.
    const problem = blog()?.formats.includes('markdown') === false ? postImportTargetProblem(state, blogId) : null;
    return problem
      ? {
          formats: ['wordpress', 'static-site'],
          note: `${problem} A WordPress export’s pages, or a website’s, still come in as pages of the site.`,
          refused: false
        }
      : { formats: ['wordpress', 'markdown', 'static-site'], note: null, refused: false };
  }
  if (target.collectionId === null) return blog() ?? { formats: ['wordpress', 'markdown'], note: null, refused: false };
  const id = target.collectionId;
  if (!Object.hasOwn(state.collections, id)) return { formats: [], note: postImportTargetProblem(state, id), refused: true };
  // The blog takes an export's pages too (#1847), which need nothing of it: they still come while its posts can't.
  const pages = id === blogId;
  const records = collectionKind(state.collections[id].settings) === 'structured';
  const problem = records ? recordImportTargetProblem(state, id) : postImportTargetProblem(state, id);
  if (!problem)
    return { formats: records ? (pages ? ['records', 'wordpress'] : ['records']) : ['wordpress', 'markdown'], note: null, refused: false };
  return pages
    ? { formats: ['wordpress'], note: `${problem} An export of pages alone can still be imported.`, refused: false }
    : { formats: [], note: problem, refused: true };
}
