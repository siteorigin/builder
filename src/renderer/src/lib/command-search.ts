/**
 * What the command menu finds of the site's own content for a search (#4298): the sections placed on its pages, the
 * collections and entries it names (#2297), and a few of the words and destinations it holds. Worked out by the
 * editor's project worker (lib/project-worker/queries/command-search), away from the editor's thread, from indexes it
 * keeps for each copy of the project; the menu builds its rows from the answer.
 *
 * Every list is cut to what the menu can show, with its full length beside it.
 */
import type { GuestRole } from '@shared/live/limits';
import { fold } from '@shared/fold';
import type { ProjectState } from '@shared/types';
import {
  contentFieldsInParts,
  findContent,
  placedSections,
  sectionMatches,
  type ContentField,
  type ContentMatch,
  type PlacedSection
} from '@shared/find-content';
import { contentTargets, findContentTargets, strength, type ContentTarget } from './command-content';
import { guestReaches, guestReachesOwner } from './guest-reach';

/** The most collections and entries the menu lists: eight, then four more presses of Show more of 24 each. */
export const CONTENT_MAX = 8 + 4 * 24;
/** The most sections sent: the menu never lists more rows than this, whatever else it finds. */
export const SECTIONS_SENT = 201;
/** How many of the site's words and destinations a search reads before it stops. */
const CONTENT_SCAN = 400;
/** The fields read between two pauses of a search through the site's words. */
const FIELD_SLICE = 200;
/** The sections looked at between two pauses. */
const SECTION_SLICE = 500;

export interface CommandSearchInput {
  /** The search as typed. */
  query: string;
  /** A live session's guest's role (#1853): only what it reaches is found, and never a collection or entry. */
  role: GuestRole | null;
}

/** A section placed on the site that the search names. */
export interface SectionHit {
  /** The section's name and where it is ("Hero on About"), as placedSections says it. */
  label: string;
  /** Its name alone. */
  name: string;
  /** The page's title, or Header or Footer. */
  where: string;
  rank: number;
  pageId: PlacedSection['pageId'];
  ref: PlacedSection['ref'];
}

/** A collection or entry the search names. */
export interface TargetHit {
  collectionId: string;
  entryId?: string;
  name: string;
  collectionName: string;
  address?: string;
  slug?: string;
  draft?: boolean;
  rank: number;
}

/**
 * Words or a destination the search found in the site's content: a match as findContent gives it, without what only
 * Find and replace reads, and its field without the value it holds.
 */
export type PreviewHit = Pick<ContentMatch, 'id' | 'kind' | 'before' | 'match' | 'after' | 'writer'> & { field: ContentField };

export interface CommandSearchResult {
  /** The sections named, closest first: the first SECTIONS_SENT of `sectionTotal`. */
  sections: SectionHit[];
  sectionTotal: number;
  /** The collections and entries named, closest first: the first CONTENT_MAX + 1 of `targetTotal`. */
  targets: TargetHit[];
  targetTotal: number;
  /** At most five of the content's matches, one per field, words before links. */
  previews: PreviewHit[];
  /** Whether the search found anything in the content it read (the previews are some of it). */
  inContent: boolean;
  /** For a guest: found only where it is not shown here, which Find and replace still reaches. */
  elsewhere: boolean;
}

/**
 * The project's sections, words and collections as every search of one copy of it reads them, each made once. The
 * site's words are listed a part at a time (`fields` yields between parts): a search given up partway leaves the
 * listing where it stands, and the next search goes on with it.
 */
export interface CommandIndex {
  sections(): PlacedSection[];
  fields(): Generator<void, ContentField[], void>;
  targets(): ContentTarget[];
}

export function commandIndex(state: ProjectState): CommandIndex {
  let sections: PlacedSection[] | undefined;
  let fields: ContentField[] | undefined;
  let listing: Generator<void, ContentField[], void> | undefined;
  let targets: ContentTarget[] | undefined;
  return {
    sections: () => (sections ??= placedSections(state)),
    *fields() {
      // Stepped here rather than delegated to, so closing this search never closes the listing the next one needs.
      while (!fields) {
        const parts = (listing ??= contentFieldsInParts(state));
        let step: IteratorResult<void, ContentField[]>;
        try {
          step = parts.next();
        } catch (e) {
          // A listing that failed is done for: the next search starts another rather than reading a finished one.
          if (listing === parts) listing = undefined;
          throw e;
        }
        if (!step.done) yield;
        else if (step.value) fields = step.value;
        // Finished by failing in another search's hands: started again.
        else if (listing === parts) listing = undefined;
      }
      return fields;
    },
    targets: () => (targets ??= contentTargets(state))
  };
}

const NOTHING: CommandSearchResult = {
  sections: [],
  sectionTotal: 0,
  targets: [],
  targetTotal: 0,
  previews: [],
  inContent: false,
  elsewhere: false
};

/** A field as the menu needs it to say where it is and open it: never the value it holds, or an image's details. */
function slim(f: ContentField): ContentField {
  const out: ContentField = { ...f, value: undefined };
  if (f.alt) {
    const { image: _image, ...alt } = f.alt;
    out.alt = alt;
  }
  return out;
}

/** The matches of `query` in `fields`, in their order and at most `limit` of them, read a slice at a time. */
function* findIn(state: ProjectState, query: string, limit: number, fields: ContentField[]): Generator<unknown, ContentMatch[], void> {
  const out: ContentMatch[] = [];
  for (let i = 0; i < fields.length && out.length < limit; i += FIELD_SLICE) {
    if (i) yield;
    out.push(...findContent(state, query, { limit: limit - out.length }, fields.slice(i, i + FIELD_SLICE)));
  }
  return out;
}

/**
 * The search's answer, worked out in parts: it yields wherever it may pause (each index the first time it is made, and
 * between slices of the sections and the site's words), so a newer search or a change of the project is taken between.
 */
export function* commandSearch(
  state: ProjectState,
  index: CommandIndex,
  { query, role }: CommandSearchInput
): Generator<unknown, CommandSearchResult, void> {
  const t = query.trim();
  if (!t) return NOTHING;
  const lower = fold(t);

  // The collections and entries the search names. None for a guest: Content is the host's. One character finds an
  // entry only by its own name, never by the collection it is in ("p" is not every post).
  let matches: Array<{ target: ContentTarget; rank: number }> = [];
  if (!role) {
    const targets = index.targets();
    yield;
    const all = findContentTargets(targets, query);
    matches = [...t].length === 1 ? all.filter((m) => !m.target.entryId || strength(fold(m.target.name), lower) < 3) : all;
    yield;
  }

  // A section named for the search comes before one that only sits on a page of that name. A name many pages share
  // ("Page introduction") never answers a search ahead of a page or command named for it.
  const sections = index.sections();
  yield;
  const named: Array<{ x: PlacedSection; where: string; name: string }> = [];
  for (let i = 0; i < sections.length; i++) {
    if (i && i % SECTION_SLICE === 0) yield;
    const x = sections[i];
    if (!sectionMatches(x, t) || (role && !guestReachesOwner(state, x.ref.owner))) continue;
    const where =
      x.ref.owner.kind === 'page' ? (state.pages[x.ref.owner.id]?.title ?? '') : x.ref.owner.id === 'header' ? 'Header' : 'Footer';
    named.push({ x, where, name: x.label.slice(0, x.label.length - where.length - 3) });
  }
  const sharing = new Map<string, number>();
  for (const m of named) sharing.set(m.name, (sharing.get(m.name) ?? 0) + 1);
  const matching = named
    .map((m) => {
      const own = strength(fold(m.name), lower);
      return { ...m, rank: (sharing.get(m.name) ?? 0) > 1 ? Math.max(own, 2.5) : own };
    })
    .sort((a, b) => a.rank - b.rank);

  // A guest is shown only what it can be taken to: never a post (Content is the host's) or a part only a collection's
  // layout shows, and a setting only where its role has that view. A copy editor's Inspector is its own, which these
  // open at a field of the other's: it finds words in Find and replace.
  const reachesField = (f: ContentField) =>
    !role ||
    (role !== 'copy-editor' && !f.entry && (f.destination ? guestReaches(f.destination, role, state) : guestReachesOwner(state, f.owner)));
  let all: ContentMatch[] = [];
  let elsewhere = false;
  if (t.length >= 2) {
    const fields = yield* index.fields();
    // Only the fields a guest reaches are searched, so those it does not never take the places of those it does.
    all = yield* findIn(state, t, CONTENT_SCAN, role ? fields.filter(reachesField) : fields);
    // What a guest is not shown here is still found in Find and replace, which the menu's last row opens.
    if (role && all.length === 0) {
      yield;
      elsewhere =
        (yield* findIn(
          state,
          t,
          1,
          fields.filter((f) => !reachesField(f))
        )).length > 0;
    }
  }
  // One preview per field: five hits in one paragraph would otherwise take every row and all open the same place. An
  // entry found by name, listed or behind Show more, does not take a second row for its title. Taken from every match,
  // not the rows shown, so opening more never changes the rows above the highlight.
  const seen = new Set<string>();
  const listed = new Set(matches.map((m) => m.target.entryId));
  const hits = all.filter(
    (m) =>
      !(m.field.entry?.field === 'title' && listed.has(m.field.entry.entryId)) &&
      (seen.has(m.field.key) ? false : (seen.add(m.field.key), true))
  );
  // Links to a page can be many, all alike: two of the five places stay for words when the content has them.
  const roomForText = Math.min(2, hits.filter((m) => m.kind !== 'link').length);
  let links = 0;
  // Words before links, so the one kind of row that can tell itself apart leads.
  const previews = hits
    .filter((m) => (m.kind !== 'link' ? true : links < 5 - roomForText && ++links > 0))
    .slice(0, 5)
    .sort((a, b) => (a.kind === 'link' ? 1 : 0) - (b.kind === 'link' ? 1 : 0));

  return {
    sections: matching
      .slice(0, SECTIONS_SENT)
      .map(({ x, where, name, rank }) => ({ label: x.label, name, where, rank, pageId: x.pageId, ref: x.ref })),
    sectionTotal: matching.length,
    targets: matches.slice(0, CONTENT_MAX + 1).map(({ target: m, rank }) => ({
      collectionId: m.collectionId,
      ...(m.entryId !== undefined ? { entryId: m.entryId } : {}),
      name: m.name,
      collectionName: m.collectionName,
      ...(m.address !== undefined ? { address: m.address } : {}),
      ...(m.slug !== undefined ? { slug: m.slug } : {}),
      ...(m.draft !== undefined ? { draft: m.draft } : {}),
      rank
    })),
    targetTotal: matches.length,
    previews: previews.map((m) => ({
      id: m.id,
      kind: m.kind,
      before: m.before,
      match: m.match,
      after: m.after,
      ...(m.writer ? { writer: m.writer } : {}),
      field: slim(m.field)
    })),
    inContent: all.length > 0,
    elsewhere
  };
}
