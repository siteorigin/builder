/**
 * Retiring what a starter came with from Project health's sample content (#6940): a page the business has no use for,
 * deleted or made a draft through the same review as anywhere else, and a collection's sample entries moved to drafts
 * in one step. Pure, over the project; SampleContent offers the actions and the store applies them.
 */
import type { Diagnostic } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { Collection, ComponentDefinition, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { isCollectionLoop } from '@shared/types';
import { entryNounLower, isSyncedCollection } from '@shared/collections';
import { isScheduledEntry } from '@shared/generation-day';
import { pluralNoun } from '@shared/content';
import { entryQuery, feedCollection, listsEntries } from '@shared/entry-feed';
import { indexRoute } from '@shared/inspect-target';
import { isUntouchedStarterEntry } from '@shared/starter-entries';
import { isUntouchedStarterPart, starterPartKey } from '@shared/starter-parts';
import { isDraftPage, publishedState } from '@engine/published-state';
import { loopCollection } from '@engine/collection-sources';
import { applyOperations } from '@pipeline/apply';
import { samplePlace } from '@pipeline/sample-content';
import { sectionSources } from './entry-source';
import { listOf } from './list-of';

/** What Project health's footer says once a page retired from its sample content is a draft. */
export const draftedPageText = (title: string) => `Made the ${title} page a draft, so the website leaves it out.`;

/** And once one is deleted. */
export const deletedPageText = (title: string) => `Deleted the ${title} page.`;

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/**
 * The page a page's place in the review can retire, by deleting it or making it a draft: one still in the project and
 * on the website, never the home page (it is replaced, not retired: Pages deletes it on its own).
 */
export function retirablePage(state: ProjectState, pageId: string): boolean {
  const page = own(state.pages, pageId);
  return !!page && pageId !== state.site.homePageId && !isDraftPage(state, page);
}

/**
 * Whether every section of a page and its search settings are still exactly as the starter made them (#5507's marks):
 * no section written, styled, added or taken away, and its title and search details as they were. A page the starter
 * did not make, or one with nothing of its own left (no section and no mark), is not.
 */
export function untouchedStarterPage(state: ProjectState, pageId: string): boolean {
  const page = own(state.pages, pageId);
  const marks = state.manifest.starterParts;
  if (!page || !marks || typeof marks !== 'object') return false;
  if (!isUntouchedStarterPart(state, { kind: 'seo', pageId })) return false;
  // A section added since has no mark; one taken away left its mark behind, naming a section the page no longer has.
  const roots = new Set(page.rootIds);
  const prefix = starterPartKey({ kind: 'section', pageId, nodeId: '' });
  for (const key of Object.keys(marks)) if (key.startsWith(prefix) && !roots.has(key.slice(prefix.length))) return false;
  return page.rootIds.every((nodeId) => isUntouchedStarterPart(state, { kind: 'section', pageId, nodeId }));
}

/**
 * The entries a collection's place lists (`listed`, its findings) that moving them to drafts takes off the website: each
 * still the starter's as it made it, still published, in a collection the project edits itself. One the author has
 * written in or changed since it was listed is left where it is.
 */
export function draftableSampleEntries(state: ProjectState, collectionId: string, listed: readonly Diagnostic[]): string[] {
  const collection = own(state.collections, collectionId);
  if (!collection?.settings || isSyncedCollection(collection.settings)) return [];
  const out = new Set<string>();
  for (const d of listed) {
    const at = d.code === 'SAMPLE_STARTER_ENTRY' ? samplePlace(d) : null;
    if (at?.kind !== 'entry' || at.collectionId !== collectionId || out.has(at.entryId)) continue;
    const entry = own(collection.entries, at.entryId);
    // Scheduled for later, it is off the website until then, as a draft is.
    if (!entry || entry.draft !== false || isScheduledEntry(entry) || !isUntouchedStarterEntry(state, entry)) continue;
    out.add(entry.id);
  }
  return [...out];
}

/** Whether a tree, or a design placed in it, lists the collection: a list connected to it, a feed of its entries, or a loop over them. */
function treeLists(state: ProjectState, owner: OwnerRef, tree: NodeTree | undefined, collectionId: string, seen: Set<string>): boolean {
  for (const node of Object.values(tree?.nodes ?? {})) {
    if (node?.kind === 'repeat' && isCollectionLoop(node) && loopCollection(state, owner, node)?.settings.id === collectionId) return true;
    if (node?.kind !== 'instance') continue;
    if (sectionSources(state, owner, node).some((s) => s.collection.settings.id === collectionId)) return true;
    const def: ComponentDefinition | undefined = own(state.components, node.definitionId);
    if (!def) continue;
    if (listsEntries(def) && feedCollection(state, entryQuery(def.properties, node.props))?.settings.id === collectionId) return true;
    if (def.tree && !seen.has(def.id)) {
      seen.add(def.id);
      if (treeLists(state, owner, def.tree, collectionId, seen)) return true;
    }
  }
  return false;
}

/**
 * What still leads visitors to a collection on the website as `state` publishes it, said in a sentence for the author to
 * fill or retire next: its index, and the sections on pages that list it. '' when nothing does.
 */
export function collectionLeads(state: ProjectState, collectionId: string): string {
  const collection = own(state.collections, collectionId);
  if (!collection?.settings) return '';
  const live = publishedState(state);
  const leads: string[] = [];
  const index = indexRoute(live, collectionId);
  if (index) leads.push(`its index page at ${index}`);
  for (const pageId of live.site.pageOrder) {
    const page = own(live.pages, pageId);
    if (page && treeLists(live, { kind: 'page', id: pageId }, page, collectionId, new Set()))
      leads.push(`a section on the ${page.title} page`);
  }
  return leads.length ? `${capital(listOf(leads))} still ${leads.length === 1 ? 'leads' : 'lead'} to ${collection.settings.name}.` : '';
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Moving a collection's sample entries to drafts: the one batch, its History label, and what the footer says once it is done. */
export interface SampleEntriesDraft {
  ids: string[];
  operations: EditOperation[];
  label: string;
  /** "Moved the 3 sample posts in Journal to drafts. Its index page at /journal/ and a section on the Home page still lead to Journal." */
  text: string;
}

/** The batch that moves `ids` (draftableSampleEntries) to drafts, or null when there are none. */
export function sampleEntriesDraft(state: ProjectState, collection: Collection, ids: readonly string[]): SampleEntriesDraft | null {
  if (!ids.length) return null;
  const collectionId = collection.settings.id;
  const operations: EditOperation[] = ids.map((entryId) => ({ type: 'entry.update', collectionId, entryId, draft: true }));
  const noun = entryNounLower(collection);
  const what = ids.length === 1 ? `the sample ${noun}` : `the ${ids.length} sample ${pluralNoun(noun)}`;
  let after: ProjectState | null = null;
  try {
    after = applyOperations(state, operations).state;
  } catch {
    // Refused as things stand: the batch says why when it is sent.
  }
  const leads = after ? collectionLeads(after, collectionId) : '';
  return {
    ids: [...ids],
    operations,
    label: `Move ${what} in ${collection.settings.name} to drafts`,
    text: `Moved ${what} in ${collection.settings.name} to drafts.${leads ? ` ${leads}` : ''}`
  };
}
