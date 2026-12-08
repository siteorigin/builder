import type { EditorDestination } from '@shared/api';
import type { GuestRole } from '@shared/live/limits';
import { isSyncedCollection } from '@shared/collections';
import { pageShowing } from '@shared/page-shell';
import type { ProjectState } from '@shared/types';

/**
 * What a live session's guest reaches of the host's project, by its role (#1853): the views it has and the places the
 * editor can take it. Kept apart from remote-session.ts, which reads the editor's store, so the project worker answers
 * with it too (#4298).
 */

/**
 * The sidebar views a guest has: the host's pages, their layers, what can be inserted from the host's project, the
 * site's components to browse read-only (#3472), and Site settings (#2894), whose Site details a viewer and a
 * collaborator had in Site styles before.
 */
const REMOTE_LEFT_TABS: ReadonlySet<string> = new Set(['pages', 'layers', 'insert', 'components', 'site']);
/**
 * A collaborator also writes the host's collections' entries, in the Content view, and pages' and entries' search
 * text, in the SEO view (#2187). A viewer has neither.
 */
const COLLABORATOR_LEFT_TABS: ReadonlySet<string> = new Set([...REMOTE_LEFT_TABS, 'posts', 'seo']);
/**
 * A copy editor (#1318) inserts nothing: it has the pages and their layers, and the Content and SEO views (#2187). The
 * site's design views are not its own, as Content mode leaves them out (Insert and Components, DESIGN_TABS).
 */
const COPY_EDITOR_LEFT_TABS: ReadonlySet<string> = new Set(['pages', 'posts', 'layers', 'seo']);
/** The sidebar views a guest holding `role` has. */
export const remoteLeftTabs = (role: GuestRole | null | undefined): ReadonlySet<string> =>
  role === 'copy-editor' ? COPY_EDITOR_LEFT_TABS : role === 'collaborator' ? COLLABORATOR_LEFT_TABS : REMOTE_LEFT_TABS;
/** The right panel's views a guest has: the Inspector and Site styles. The project brief is the host's. */
const REMOTE_RIGHT_TABS: ReadonlySet<string> = new Set(['inspect', 'styles']);
/** A copy editor (#1318) has the Inspector alone: the site's styles are the host's to change. */
const COPY_EDITOR_RIGHT_TABS: ReadonlySet<string> = new Set(['inspect']);
/** The right panel's views a guest holding `role` has. */
export const remoteRightTabs = (role: GuestRole | null | undefined): ReadonlySet<string> =>
  role === 'copy-editor' ? COPY_EDITOR_RIGHT_TABS : REMOTE_RIGHT_TABS;
/**
 * Whether a guest reaches the shared header or footer, or a page's element, on one of the host's pages: the editor
 * never opens a collection's layout or a component for a guest to edit (Editor), so a part only a post's page shows
 * is out of reach. With `nodeId`, the shared part's element itself: one in another language's version of it is
 * reached only while a page shows that version.
 */
export function guestReachesOwner(state: ProjectState, owner: { kind: string; id: string }, nodeId?: string): boolean {
  if (owner.kind === 'page') return Object.hasOwn(state.pages, owner.id);
  return owner.kind === 'shell' && pageShowing(state, owner.id, undefined, nodeId) !== undefined;
}
/**
 * Whether a guest holding `role` reaches where Project health, an SEO finding or the Command Menu would take it to
 * fix something (#1853): Site settings and Site styles only with those views; a page's Search & sharing settings in the Inspector, of
 * which a copy editor's shows the search title and description (#2187); an entry's words and search text in the
 * writer, for a role with the Content view, in a collection kept in the project (#2187); and a field or a form's
 * setting on a page or the shared parts, which a copy editor is shown on the page instead (its Inspector is its own).
 */
export function guestReaches(dest: EditorDestination, role: GuestRole, state: ProjectState): boolean {
  switch (dest.kind) {
    // Every site setting is in Site settings (#2894, #2896).
    case 'site':
      return remoteLeftTabs(role).has('site');
    case 'colors':
      return remoteRightTabs(role).has('styles');
    // Deployment and API endpoints are the host's: never shown in the remote shell. So are what puts a collection's empty
    // index right (#4213): publishing an entry, and the collection's settings.
    case 'siteSection':
    case 'collection':
      return false;
    // The site's author directory is the host's too (#4332).
    case 'author':
      return false;
    case 'pageSeo':
      return Object.hasOwn(state.pages, dest.pageId) && (role !== 'copy-editor' || dest.field === 'title' || dest.field === 'description');
    case 'entry': {
      const collection = Object.hasOwn(state.collections, dest.collectionId) ? state.collections[dest.collectionId] : undefined;
      return (
        remoteLeftTabs(role).has('posts') &&
        !!collection &&
        !isSyncedCollection(collection.settings) &&
        Object.hasOwn(collection.entries, dest.entryId) &&
        dest.field !== 'canonical' &&
        dest.field !== 'structuredType'
      );
    }
    case 'element':
      return guestReachesOwner(state, dest.owner);
    default:
      return role !== 'copy-editor' && guestReachesOwner(state, dest.owner);
  }
}
