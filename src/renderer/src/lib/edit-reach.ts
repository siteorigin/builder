/**
 * Where typing on the page will show, for text of the shared header or footer (#6361): the toolbar of the edit says
 * it before anything is committed, with both side panels closed. Text of the page's own says nothing.
 */
import type { CodeTextTarget } from '@shared/model';
import { collectionReachText, shellCollections, shellPageNames, shellReach } from '@shared/model';
import { isShellPart, shellReachWords } from '@shared/page-shell';
import { archivePages } from '@shared/archives';
import type { ElementRef, ProjectState } from '@shared/types';

export interface EditReach {
  /** Beside the edit's name: "on 3 pages", "on 2 pages and the Journal pages". */
  short: string;
  /** The same where `short` has no room: it is never cut off. */
  compact: string;
  /** For the tooltip, the toolbar's description and the announcement: which part, and every place by name. */
  full: string;
}

/**
 * The reach of an edit of `ref`'s text, or of the marked text of a code section (`code`), which is what the edit saves
 * to. Null when that is not in the shared header or footer. A language's own version reaches that language's pages.
 */
export function editReach(state: ProjectState, edit: { ref: ElementRef; code?: CodeTextTarget }): EditReach | null {
  const owner = edit.code?.owner ?? edit.ref.owner;
  if (owner.kind !== 'shell' || !isShellPart(owner.id)) return null;
  const nodeId = edit.code?.nodeId ?? edit.ref.instancePath[0] ?? edit.ref.nodeId;
  // Gone from under the edit (an Undo, the AI): nothing says which language's pages it showed on.
  if (!Object.hasOwn(state.site.shell[owner.id].nodes, nodeId)) return null;
  const { pages } = shellReach(state, owner.id, null, nodeId);
  const collections = shellCollections(state, owner.id, nodeId);
  const part = `Shared ${owner.id}.`;
  if (!pages && !collections.length)
    return { short: 'on no published page', compact: 'on no published page', full: `${part} No published page shows it.` };
  const places = [...(pages ? [shellPageNames(state, owner.id, 12, nodeId).text] : []), ...collections.map((c) => collectionReachText(c))];
  // Category, tag and author pages show it too.
  const filtered = archivePages(state).filter((a) => a.term || a.authorId);
  places.push(...collections.filter((c) => filtered.some((a) => a.collectionId === c.id)).map((c) => `the ${c.name} archive pages`));
  const names = collections.map((c) => c.name);
  return {
    short: `on ${shellReachWords(pages, names)}`,
    compact: !names.length ? `on ${shellReachWords(pages)}` : pages ? `on ${shellReachWords(pages)} and more` : 'on collection pages',
    full: `${part} Changes will show on ${places.join(', and on ')}.`
  };
}
