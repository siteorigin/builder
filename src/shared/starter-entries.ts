import type { EntryDoc, ProjectState, StarterEntryMarks } from './types';
import { isImageBlock, isRichBlock, isTextBlock, spanRuns, spansText } from './richtext';
import { sha256Hex } from './sha256';
import { canonicalJson } from './starter-parts';

// The collection entries a site's kit made, as marks to tell one nobody has changed since by (#6443), and what is left of
// the kit's in one changed in part (#6931): what Project health offers to review while the website still includes it
// (pipeline/sample-content.ts).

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

/** One piece of what an entry says or shows: a line of text, a paragraph or list item of its text, a picture, or its alt text. */
export interface EntryPiece {
  kind: 'words' | 'picture' | 'alt';
  /** The words, on one line, or the picture's asset ID. */
  value: string;
  /** Plain words written on several lines: each of them, so rewriting one leaves the others the kit's. */
  lines?: string[];
  /** In a list or a gallery: the row, and the cell of it. */
  row?: { id: string; cell: string };
  /** In formatted text: the paragraph, list item or table cell, and its words as they are written. */
  text?: { block: number; item?: number; words: string };
  /** In formatted text: which of its pictures this is, or is said of, from 1. */
  picture?: number;
}

/** The fields of an entry's own that hold words or a picture, apart from its collection's. */
const OWN_FIELDS = [
  'title',
  'excerpt',
  'body',
  'featuredImage',
  'seoTitle',
  'seoDescription',
  'socialTitle',
  'socialDescription',
  'socialImage'
] as const;
export type OwnEntryField = (typeof OWN_FIELDS)[number];

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The pieces a value says or shows; none for a switch, a link, a reference or a recording. `rows` for a list's or a
 * gallery's: a heading with an anchor has an ID as a row does, so the two are told apart by the field.
 */
export function valuePieces(v: unknown, rows = false): EntryPiece[] {
  if (typeof v === 'string' || typeof v === 'number') {
    const value = oneLine(String(v));
    const lines = String(v).split(/\r?\n/).map(oneLine).filter(Boolean);
    return value ? [{ kind: 'words', value, ...(lines.length > 1 ? { lines } : {}) }] : [];
  }
  if (!v || typeof v !== 'object') return [];
  if (!Array.isArray(v)) {
    const { assetId, alt, decorative } = v as { assetId?: unknown; alt?: unknown; decorative?: unknown };
    // A recording has no alt text; a description with no picture, or of a decorative one, is shown to nobody.
    if (typeof assetId !== 'string' || !assetId || typeof alt !== 'string') return [];
    const words = decorative === true ? '' : oneLine(alt);
    return [{ kind: 'picture', value: assetId }, ...(words ? [{ kind: 'alt' as const, value: words }] : [])];
  }
  let pictures = 0;
  return v.flatMap((x, block): EntryPiece[] => {
    if (!rows) {
      if (!isRichBlock(x)) return [];
      if (isImageBlock(x)) {
        const picture = ++pictures;
        return [...valuePieces(x), ...valuePieces(x.caption)].map((p) => ({ ...p, picture }));
      }
      return spanRuns(x).flatMap((run, item): EntryPiece[] => {
        // A run damaged by hand says nothing here: the structural checks name it.
        if (!Array.isArray(run) || !run.every((s) => typeof s?.text === 'string')) return [];
        const words = spansText(run);
        if (!oneLine(words)) return [];
        return [{ kind: 'words', value: oneLine(words), text: { block, ...(isTextBlock(x) ? {} : { item }), words } }];
      });
    }
    if (!x || typeof x !== 'object' || typeof (x as { id?: unknown }).id !== 'string') return [];
    const { id, ...cells } = x as { id: string } & Record<string, unknown>;
    return Object.entries(cells).flatMap(([cell, c]) =>
      valuePieces(c).map(({ kind, value, lines }) => ({ kind, value, ...(lines ? { lines } : {}), row: { id, cell } }))
    );
  });
}

/** The pieces of one of an entry's own fields. */
export function ownPieces(entry: EntryDoc, field: OwnEntryField): EntryPiece[] {
  switch (field) {
    case 'featuredImage':
      return valuePieces({ assetId: entry.featuredImage, alt: entry.featuredImageAlt ?? '', decorative: entry.featuredImageDecorative });
    case 'seoTitle':
      return valuePieces(entry.seo?.title);
    case 'seoDescription':
      return valuePieces(entry.seo?.description);
    case 'socialTitle':
    case 'socialDescription':
      return valuePieces(entry.seo?.[field]);
    case 'socialImage':
      return valuePieces({ assetId: entry.seo?.socialImage, alt: '' });
    default:
      return valuePieces(entry[field]);
  }
}

/**
 * A piece as the kit's marks hold it: by its field (a list's by its cell as well, not its row, so a row moved or copied
 * is still the kit's) and what it says. Formatting and where a link goes are left out, so neither makes the words the
 * author's.
 */
const pieceMark = (field: string, p: EntryPiece) => sha256Hex(JSON.stringify([field, p.row?.cell ?? '', p.kind, p.value])).slice(0, 16);

/** The name a field's pieces are marked under: an entry's own by its name, a collection's apart from those. */
export const customField = (name: string) => `values.${name}`;

type Schema = { type?: string; default?: unknown };

/** What an entry shows for one of its collection's fields: what it holds, or the field's default when that is nothing. */
export const shownValue = (entry: EntryDoc, name: string, schema: Schema): unknown =>
  (entry.values && Object.hasOwn(entry.values, name) ? entry.values[name] : undefined) ?? schema.default;

/** The pieces of what an entry shows for one of its collection's fields. */
export const shownPieces = (entry: EntryDoc, name: string, schema: Schema): EntryPiece[] =>
  valuePieces(shownValue(entry, name, schema), schema.type === 'list' || schema.type === 'gallery');

/** What the kit made of an entry: the whole of it, and each piece of it, with the defaults it shows. */
function marksFor(entry: EntryDoc, fields: Record<string, Schema> = {}): StarterEntryMarks {
  const marks = (field: string, pieces: EntryPiece[]) =>
    pieces.flatMap((p) => [p.value, ...(p.lines ?? [])].map((value) => pieceMark(field, { ...p, value })));
  const pieces = [
    ...OWN_FIELDS.flatMap((f) => marks(f, ownPieces(entry, f))),
    ...Object.entries(fields).flatMap(([name, schema]) => marks(customField(name), shownPieces(entry, name, schema)))
  ];
  return { whole: [starterEntryMark(entry)], pieces: [...new Set(pieces)] };
}

/** Whether a piece of an entry's field (an own field's name, or customField's) is one the kit wrote there. */
export function starterPieces(state: ProjectState, entryId: string): (field: string, p: EntryPiece) => boolean {
  const marks = marksOf(state);
  const pieces = marks && Object.hasOwn(marks, entryId) ? marks[entryId]?.pieces : undefined;
  const kits = new Set(Array.isArray(pieces) ? pieces : []);
  return (field, p) => kits.has(pieceMark(field, p));
}

type Marks = NonNullable<ProjectState['manifest']['starterEntries']>;

const marksOf = (state: ProjectState): Marks | null => {
  const marks = state.manifest.starterEntries;
  return marks && typeof marks === 'object' && !Array.isArray(marks) ? marks : null;
};
const has = (marks: Marks | null, id: string, mark: string): boolean =>
  !!marks && Object.hasOwn(marks, id) && Array.isArray(marks[id]?.whole) && marks[id].whole.includes(mark);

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
    Object.values(state.collections ?? {}).flatMap((c) =>
      Object.values(c.entries).map((e) => [e.id, marksFor(e, c.settings.fields)] as const)
    )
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
 * (`edited`) gains no mark, and the pieces the kit wrote stay those it wrote. Those it had stay, and a removed entry's do
 * too: restoring a saved version brings entries back as they were and leaves the manifest as it is. The very marks
 * `before` has when nothing was added.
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
    if (!has(marks, id, mark)) out = { ...out, [id]: { ...marks[id], whole: [...marks[id].whole, mark] } };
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
