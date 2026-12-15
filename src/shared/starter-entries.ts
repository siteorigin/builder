import type { EntryDoc, ProjectState } from './types';
import { sha256Hex } from './sha256';
import { canonicalJson } from './starter-parts';

// The collection entries a site's kit made, as marks to tell one nobody has changed since by (#6443): what Project health
// offers to review while the website still includes it (pipeline/sample-content.ts).

/**
 * What an entry says and shows, as a mark: its title, words, pictures, fields and search settings. How it is filed is
 * left out (its address, dates, credits, groupings, drafts and languages): an article moved to drafts and back, dated
 * again or given another category is still the sample article.
 */
export function starterEntryMark(entry: EntryDoc): string {
  const { title, excerpt, body, values, seo, featuredImage, featuredImageAlt, featuredImageDecorative } = entry;
  return `sha256:${sha256Hex(
    canonicalJson({ title, excerpt, body, values: values ?? {}, seo: seo ?? {}, featuredImage, featuredImageAlt, featuredImageDecorative })
  )}`;
}

type Marks = NonNullable<ProjectState['manifest']['starterEntries']>;

const marksOf = (state: ProjectState): Marks | null => {
  const marks = state.manifest.starterEntries;
  return marks && typeof marks === 'object' && !Array.isArray(marks) ? marks : null;
};
const has = (marks: Marks | null, id: string, mark: string): boolean =>
  !!marks && Object.hasOwn(marks, id) && Array.isArray(marks[id]) && marks[id].includes(mark);

/** The entry `id` names, in whichever collection holds it; undefined for none, or a damaged one. */
function entryOf(state: ProjectState, id: string): EntryDoc | undefined {
  for (const c of Object.values(state.collections ?? {})) {
    const e = c?.entries && Object.hasOwn(c.entries, id) ? c.entries[id] : undefined;
    if (e && typeof e === 'object') return e;
  }
  return undefined;
}

/** The marks of every entry a site has now, as its kit made them (ProjectManifest.starterEntries). */
export function starterEntryMarks(state: ProjectState): Marks {
  return Object.fromEntries(
    Object.values(state.collections ?? {}).flatMap((c) => Object.values(c.entries).map((e) => [e.id, [starterEntryMark(e)]] as const))
  );
}

/** Whether an entry is one the site's kit made, still saying and showing what the kit gave it. */
export const isUntouchedStarterEntry = (state: ProjectState, entry: EntryDoc): boolean => {
  const marks = marksOf(state);
  return !!marks && Object.hasOwn(marks, entry.id) && has(marks, entry.id, starterEntryMark(entry));
};

/** Whether the kit made an entry with this ID, changed since or not. */
export const isStarterEntry = (state: ProjectState, entryId: string): boolean => {
  const marks = marksOf(state);
  return !!marks && Object.hasOwn(marks, entryId);
};

/**
 * The marks `after` has, a change of `before`, its entries made from that one's: an entry no one edited keeps its place
 * in the review. Replacing a picture everywhere, taking a field away, or sending links on from a page that went rewrites
 * entries nobody opened, whose words are still the kit's, so each is marked as it reads now as well. One edited itself
 * (`edited`) gains no mark. Those it had stay, and a removed entry's do too: restoring a saved version brings entries back
 * as they were and leaves the manifest as it is. The very marks `before` has when nothing was added.
 */
export function carriedStarterEntries(
  before: ProjectState,
  after: ProjectState,
  edited: ReadonlySet<string> = new Set()
): Marks | undefined {
  const marks = marksOf(before);
  if (!marks) return undefined;
  let out = marks;
  for (const id of Object.keys(marks)) {
    if (edited.has(id)) continue;
    const was = entryOf(before, id);
    const now = entryOf(after, id);
    if (!was || !now || was === now || !isUntouchedStarterEntry(before, was)) continue;
    const mark = starterEntryMark(now);
    if (!has(marks, id, mark)) out = { ...out, [id]: [...marks[id], mark] };
  }
  return out;
}

/**
 * The marks another project made from `before`'s entries starts with (a redesign, a publication): those of the entries
 * it has, and none of one left behind, or gone from `before` (the other's entry of that ID is its own).
 */
export function handedStarterEntries(before: ProjectState, after: ProjectState): Marks {
  return Object.fromEntries(
    Object.entries(carriedStarterEntries(before, after) ?? {}).filter(([id]) => entryOf(before, id) && entryOf(after, id))
  );
}
