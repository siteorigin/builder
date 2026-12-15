/**
 * Collection entries as contributors' briefs offer them, and proposals answering them landed in the project (#4336).
 *
 * A brief (shared/editorial/briefs.ts) carries out of the project only what one assignment needs: the custom fields a
 * writer may fill in, the terms they may file the entry under, the credits its byline may name, and for an assigned
 * revision the entry as it is, each in the protocol's own shapes. Nothing an entry keeps for the host alone goes out
 * (its address, dates, indexing, sharing picture, where it was synced or imported from), nor anything the host has not
 * shown: a draft entry a reference could name, a recording or picture of the library the entry does not use. A value
 * the protocol cannot carry whole is never cut down to fit: its field is left out of the brief, the host's alone for
 * that assignment, and the brief is refused when the value is the entry's own title, text, picture or byline.
 *
 * A proposal comes back as a draft answering its brief. What it changes is read path by path against what the writer
 * started from (the brief's snapshot), what the entry holds now and what the writer proposes: a change the host made
 * meanwhile somewhere else is kept, one they made to the same place is a conflict, and one the entry already holds (a
 * decision applied before, whose record was lost) is applied no second time.
 */
import type {
  AssetRecord,
  AudioValue,
  CollectionFieldSchema,
  EntryAuthorCredit,
  EntryDoc,
  GalleryItem,
  ImageValue,
  LinkValue,
  ListFieldCellSchema,
  ProjectState
} from '@shared/types';
import { blockId, type RichBlock, type RichSpan, type RichText } from '@shared/richtext';
import { collectionHasBody, hasDetailPages, isDraftEntry, isSyncedCollection, orderedEntries } from '@shared/collections';
import { projectAuthors } from '@shared/authors';
import { validateOperation, type EditOperation, type Op } from '@shared/ops';
import { canonicalJson } from '@shared/editorial/bytes';
import { placeToken, type PlaceChoice } from '@shared/editorial/review';
import {
  briefProjection,
  computeBaseDigest,
  ENTRY_DRAFT_SCHEMA,
  issueBrief,
  type EntryBrief,
  type EntryDraft
} from '@shared/editorial/briefs';
import {
  CREDIT_SCHEMA,
  creditKey,
  FIELD_DESCRIPTOR_SCHEMA,
  fieldImages,
  fieldValueSchema,
  imageRefSources,
  LABEL_MAX,
  LINK_SCHEMA,
  MAX_BRIEF_FIELDS,
  MAX_CHOICES,
  PROJECT_KEY_SCHEMA,
  RICH_TEXT_SCHEMA,
  richTextImages,
  TEXT_MAX,
  type CreditOption,
  type EditorialLink,
  type EditorialRichText,
  type FieldDescriptor,
  type ImageRef,
  type ImageSource
} from '@shared/editorial/content';
import { DEFAULT_TEXT_MAX } from '@engine/values';
import { EngineError } from '@engine/tree';
import { applyOperations } from './apply';
import { introducedProblems } from './validate';

/** Why a brief cannot be made for an entry, or a proposal cannot land: in the author's words. */
export class EditorialEntryError extends Error {}

/** What the host asks of one assignment: the work, and what of the collection the writer is offered. */
export interface EntryBriefRequest {
  assignmentId: string;
  /** What is asked, in a line. */
  title: string;
  instructions: string;
  dueAt?: number;
  collectionId: string;
  /** The entry to revise; absent or null for a new one. */
  entryId?: string | null;
  /** The custom fields offered, by name. Absent: every one a writer can fill in. Offered in the collection's order. */
  fields?: readonly string[];
  /** The terms offered, by taxonomy ID. Absent: every term of every grouping. */
  terms?: Readonly<Record<string, readonly string[]>>;
  /** The site author the writer's work may be credited to (the grant's), when there is one. */
  authorId?: string;
  /** Whether the collection's default author may be credited. Absent: it may. */
  defaultAuthor?: boolean;
  /** Credits written out that the byline may also name ("Guest post by the Harbour Trust"). */
  credits?: readonly string[];
}

/** A brief before its salt and base digest (issueBrief adds them). */
export type UnsaltedEntryBrief = Omit<EntryBrief, 'baseSalt' | 'baseDigest'>;

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);
const key = (v: unknown): string => (v === undefined ? '-' : canonicalJson(v));
const same = (a: unknown, b: unknown) => key(a) === key(b);
const label = (text: string | undefined, fallback: string) => ((text ?? '').trim() || fallback).slice(0, LABEL_MAX);
const projectKey = (k: string) => PROJECT_KEY_SCHEMA.safeParse(k).success;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A value the protocol cannot carry whole. */
const LOST = Symbol('lost');
type Out<T> = T | typeof LOST;

// ---------------------------------------------------------------------------
// The project's shapes, as the protocol carries them, and back
// ---------------------------------------------------------------------------

function linkOut(l: unknown): Out<EditorialLink | null> {
  if (!isRecord(l)) return LOST;
  if (l.type === 'none') return null;
  const v = l as unknown as LinkValue;
  const link = {
    type: v.type,
    target: v.target,
    ...(v.anchor !== undefined ? { anchor: v.anchor } : {}),
    ...(v.query !== undefined ? { query: v.query } : {}),
    ...(v.fragment !== undefined ? { fragment: v.fragment } : {}),
    ...(v.open ? { open: true as const } : {}),
    ...(v.term !== undefined ? { term: { taxonomy: v.term.taxonomy, id: v.term.id } } : {}),
    ...(v.authorId !== undefined ? { authorId: v.authorId } : {}),
    ...(v.newTab ? { newTab: true } : {}),
    ...(v.open ? { open: true } : {}),
    ...(v.rel?.length ? { rel: [...v.rel] } : {}),
    ...(v.count ? { count: v.count.event !== undefined ? { event: v.count.event } : {} } : {})
  };
  const parsed = LINK_SCHEMA.safeParse(link);
  return parsed.success ? parsed.data : LOST;
}

function linkIn(l: EditorialLink | null): LinkValue {
  if (!l) return { type: 'none', target: '' };
  return {
    type: l.type,
    target: l.target,
    ...(l.anchor !== undefined ? { anchor: l.anchor } : {}),
    ...(l.query !== undefined ? { query: l.query } : {}),
    ...(l.fragment !== undefined ? { fragment: l.fragment } : {}),
    ...(l.open ? { open: true as const } : {}),
    ...(l.term ? { term: { taxonomy: l.term.taxonomy, id: l.term.id } } : {}),
    ...(l.authorId ? { authorId: l.authorId } : {}),
    ...(l.newTab ? { newTab: true } : {}),
    ...(l.open ? { open: true } : {}),
    ...(l.rel?.length ? { rel: [...l.rel] } : {}),
    ...(l.count ? { count: l.count.event !== undefined ? { event: l.count.event } : {} } : {})
  };
}

function runOut(run: unknown): Out<unknown[]> {
  if (!Array.isArray(run)) return LOST;
  const out: unknown[] = [];
  for (const s of run as RichSpan[]) {
    if (!isRecord(s) || typeof s.text !== 'string') return LOST;
    const link = s.link === undefined ? null : linkOut(s.link);
    if (link === LOST) return LOST;
    out.push({
      text: s.text,
      ...(s.strong ? { strong: true } : {}),
      ...(s.em ? { em: true } : {}),
      ...(s.code ? { code: true } : {}),
      ...(s.id ? { id: s.id } : {}),
      ...(link ? { link } : {})
    });
  }
  return out;
}

const imageRef = (assetId: string | null | undefined, alt: string | undefined, decorative: unknown): ImageRef => ({
  source: assetId ? { assetId } : null,
  alt: alt ?? '',
  ...(decorative ? { decorative: true } : {})
});

/** Rich text as the protocol carries it: LOST when any of it cannot be carried exactly. */
function richOut(blocks: unknown): Out<EditorialRichText> {
  if (!Array.isArray(blocks)) return LOST;
  const out: unknown[] = [];
  for (const b of blocks as RichBlock[]) {
    if (!isRecord(b)) return LOST;
    switch (b.type) {
      case 'p':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'blockquote':
      case 'pre': {
        const spans = runOut(b.spans);
        if (spans === LOST) return LOST;
        out.push({ type: b.type, spans, ...(b.lang !== undefined ? { lang: b.lang } : {}), ...(blockId(b) ? { id: blockId(b) } : {}) });
        break;
      }
      case 'ul':
      case 'ol':
      case 'check': {
        if (!Array.isArray(b.items)) return LOST;
        const items = b.items.map(runOut);
        if (items.includes(LOST)) return LOST;
        out.push({
          type: b.type,
          items,
          ...(b.depth !== undefined ? { depth: b.depth } : {}),
          ...(b.start !== undefined ? { start: b.start } : {})
        });
        break;
      }
      case 'table': {
        if (!Array.isArray(b.rows)) return LOST;
        const rows = b.rows.map((r) => (Array.isArray(r) ? r.map(runOut) : LOST));
        if (rows.some((r) => r === LOST || r.includes(LOST))) return LOST;
        out.push({ type: 'table', rows, ...(b.head ? { head: true } : {}) });
        break;
      }
      case 'hr':
        out.push({ type: 'hr' });
        break;
      case 'image':
        if (typeof b.assetId !== 'string' || !b.assetId) return LOST;
        out.push({
          type: 'image',
          image: imageRef(b.assetId, b.alt, b.decorative),
          ...(b.caption !== undefined ? { caption: b.caption } : {})
        });
        break;
      default:
        return LOST;
    }
  }
  const parsed = RICH_TEXT_SCHEMA.safeParse(out);
  return parsed.success ? parsed.data : LOST;
}

/** Where a picture of a proposal is in the library: its own asset, or the one its attachment was promoted to. */
export type AssetOf = (source: ImageSource) => string;

type EditorialSpan = { text: string; strong?: boolean; em?: boolean; code?: boolean; id?: string; link?: EditorialLink };
const runIn = (run: readonly EditorialSpan[]): RichSpan[] =>
  run.map((s) => ({
    text: s.text,
    ...(s.strong ? { strong: true } : {}),
    ...(s.em ? { em: true } : {}),
    ...(s.code ? { code: true } : {}),
    ...(s.id ? { id: s.id } : {}),
    ...(s.link ? { link: linkIn(s.link) } : {})
  }));

function richIn(blocks: EditorialRichText, assetOf: AssetOf): RichText {
  return blocks.map((b): RichBlock => {
    switch (b.type) {
      case 'ul':
      case 'ol':
      case 'check':
        return {
          type: b.type,
          items: b.items.map((r) => runIn(r)),
          ...(b.depth !== undefined ? { depth: b.depth } : {}),
          ...(b.start !== undefined ? { start: b.start } : {})
        };
      case 'table':
        return { type: 'table', rows: b.rows.map((r) => r.map((c) => runIn(c))), ...(b.head ? { head: true as const } : {}) };
      case 'hr':
        return { type: 'hr' };
      case 'image':
        return {
          type: 'image',
          assetId: assetOf(b.image.source!),
          alt: b.image.alt,
          ...(b.image.decorative ? { decorative: true as const } : {}),
          ...(b.caption !== undefined ? { caption: b.caption } : {})
        };
      default:
        return {
          type: b.type,
          spans: runIn(b.spans),
          ...(b.lang !== undefined ? { lang: b.lang } : {}),
          ...(b.id ? { id: b.id } : {})
        };
    }
  });
}

const imageIn = (ref: ImageRef, assetOf: AssetOf): ImageValue => ({
  assetId: ref.source ? assetOf(ref.source) : null,
  alt: ref.alt,
  ...(ref.decorative ? { decorative: true } : {})
});

type Descriptor = FieldDescriptor | Extract<FieldDescriptor, { kind: 'list' }>['fields'][number];

/** A stored value of a field (or a list's cell) as the protocol carries it. */
function valueOut(d: Descriptor, v: unknown): Out<unknown> {
  switch (d.kind) {
    case 'string':
    case 'date':
    case 'enum':
      return typeof v === 'string' ? v : LOST;
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? v : LOST;
    case 'boolean':
      return typeof v === 'boolean' ? v : LOST;
    case 'image': {
      if (!isRecord(v)) return LOST;
      const i = v as unknown as ImageValue;
      return imageRef(typeof i.assetId === 'string' ? i.assetId : null, typeof i.alt === 'string' ? i.alt : '', i.decorative);
    }
    case 'link':
      return linkOut(v);
    case 'richtext':
      return richOut(v);
    case 'reference':
      return typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string')) ? v : LOST;
    case 'gallery': {
      if (!Array.isArray(v)) return LOST;
      const photos: unknown[] = [];
      for (const p of v as GalleryItem[]) {
        if (!isRecord(p) || !isRecord(p.image) || typeof p.image.assetId !== 'string' || !p.image.assetId) return LOST;
        photos.push({ id: p.id, image: imageRef(p.image.assetId, p.image.alt, p.image.decorative), caption: p.caption ?? '' });
      }
      return photos;
    }
    case 'audio': {
      if (!isRecord(v)) return LOST;
      if (typeof v.assetId === 'string') return { assetId: v.assetId };
      return v.url === '' ? null : LOST;
    }
    case 'list': {
      if (!Array.isArray(v)) return LOST;
      const rows: unknown[] = [];
      for (const r of v) {
        if (!isRecord(r)) return LOST;
        const values: Record<string, unknown> = {};
        for (const cell of d.fields) {
          if (!Object.hasOwn(r, cell.name) || r[cell.name] === undefined) continue;
          const out = valueOut(cell, r[cell.name]);
          if (out === LOST) return LOST;
          values[cell.name] = out;
        }
        rows.push({ id: r.id, values });
      }
      return rows;
    }
  }
}

/** A value of a field (or a list's cell) a proposal gives, as the project stores it. */
function valueIn(d: Descriptor, v: unknown, assetOf: AssetOf): unknown {
  switch (d.kind) {
    case 'image':
      return imageIn(v as ImageRef, assetOf);
    case 'link':
      return linkIn(v as EditorialLink | null);
    case 'richtext':
      return richIn(v as EditorialRichText, assetOf);
    case 'gallery':
      return (v as Array<{ id: string; image: ImageRef; caption: string }>).map((p) => ({
        id: p.id,
        image: imageIn(p.image, assetOf),
        caption: p.caption
      }));
    case 'audio':
      return v === null ? ({ url: '' } satisfies AudioValue) : ({ assetId: (v as { assetId: string }).assetId } satisfies AudioValue);
    case 'list': {
      const cells = new Map(d.fields.map((c) => [c.name, c]));
      return (v as Array<{ id: string; values: Record<string, unknown> }>).map((r) => ({
        id: r.id,
        ...Object.fromEntries(
          Object.entries(r.values).flatMap(([n, cv]) => (cells.has(n) ? [[n, valueIn(cells.get(n)!, cv, assetOf)]] : []))
        )
      }));
    }
    default:
      return v;
  }
}

// ---------------------------------------------------------------------------
// What a brief offers
// ---------------------------------------------------------------------------

/** Every recording a value (a field's, or a list's rows') names from the library, by asset ID. */
function audioIds(v: unknown): string[] {
  if (isRecord(v) && typeof v.assetId === 'string') return [v.assetId];
  return [];
}

/**
 * The descriptor a writer is offered a field (or one cell of a list field) by, or null when the protocol has none
 * that says what it takes: never the field's design, its default or its group. `current` is what the assigned entry
 * holds, whose choices (an entry it names, a recording it plays) the brief offers.
 */
function descriptorOf(
  state: ProjectState,
  name: string,
  f: CollectionFieldSchema | ListFieldCellSchema,
  current: unknown,
  cell = false
): Descriptor | null {
  if (!projectKey(name) || !f || typeof f !== 'object') return null;
  const base = { name, label: label(f.label, name), ...(f.required ? { required: true } : {}) };
  let d: unknown;
  switch (f.type) {
    case 'string':
      // A date written as text is a date to the writer; a list's cell has no date kind, so the project checks it there.
      d =
        f.format === 'date' && !cell
          ? { ...base, kind: 'date' }
          : {
              ...base,
              kind: 'string',
              ...(f.multiline ? { multiline: true } : {}),
              maxLength: Math.min(f.maxLength ?? DEFAULT_TEXT_MAX, TEXT_MAX)
            };
      break;
    case 'number':
      d = { ...base, kind: 'number', ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}) };
      break;
    case 'boolean':
    case 'image':
    case 'link':
    case 'richtext':
      d = { ...base, kind: f.type };
      break;
    case 'date':
      d = { ...base, kind: 'date', ...(f.time ? { time: true } : {}) };
      break;
    case 'enum':
      d = {
        ...base,
        kind: 'enum',
        options: (f.options ?? []).map((o) => ({ value: o.value, label: label(o.label, o.value || '(none)') }))
      };
      break;
    case 'gallery':
      d = { ...base, kind: 'gallery' };
      break;
    case 'audio': {
      // Only a recording the entry already plays: the rest of the library is not the writer's to see.
      const choices = [...new Set(audioIds(current))].flatMap((id) => {
        const a = own(state.assets.assets, id);
        return a && a.kind === 'audio' ? [{ assetId: id, label: label(a.name, 'Recording') }] : [];
      });
      d = { ...base, kind: 'audio', choices };
      break;
    }
    case 'reference': {
      const target = own(state.collections, f.collection);
      if (!target) return null;
      // Only published entries: a draft's title is not the writer's to read.
      const published = orderedEntries(target).filter((e) => e && typeof e === 'object' && !isDraftEntry(e));
      const ids = new Set(published.map((e) => e.id));
      const chosen = [current].flat().filter((x): x is string => typeof x === 'string' && x !== '');
      if (chosen.some((id) => !ids.has(id))) return null;
      const order = [...chosen, ...published.map((e) => e.id).filter((id) => !chosen.includes(id))].slice(0, MAX_CHOICES);
      const byId = new Map(published.map((e) => [e.id, e]));
      d = {
        ...base,
        kind: 'reference',
        collectionId: f.collection,
        ...(f.multiple ? { multiple: true } : {}),
        choices: order.map((id) => ({ entryId: id, label: label(byId.get(id)!.title, id) }))
      };
      break;
    }
    case 'list': {
      const rows = (Array.isArray(current) ? current : []).filter(isRecord);
      const cells: Descriptor[] = [];
      for (const [name, schema] of Object.entries(f.fields ?? {})) {
        const c = descriptorOf(state, name, schema, undefined, true);
        if (!c) return null;
        // A row the writer adds takes each cell's default: one no brief can show would land unseen.
        if (schema.default !== undefined && valueOut(c, schema.default) === LOST) return null;
        // Every recording any row plays, and no other.
        if (c.kind === 'audio')
          c.choices = [
            ...new Map(
              rows.flatMap((r) =>
                (Object.hasOwn(r, name) ? audioIds(r[name]) : []).flatMap((id) => {
                  const a = own(state.assets.assets, id);
                  return a && a.kind === 'audio' ? [[id, { assetId: id, label: label(a.name, 'Recording') }] as const] : [];
                })
              )
            ).values()
          ];
        cells.push(c);
      }
      d = {
        ...base,
        kind: 'list',
        itemLabel: label(f.itemLabel, 'Item'),
        fields: cells,
        ...(f.min !== undefined ? { min: f.min } : {}),
        ...(f.max !== undefined ? { max: f.max } : {})
      };
      break;
    }
    default:
      return null;
  }
  const parsed = FIELD_DESCRIPTOR_SCHEMA.safeParse(d);
  return parsed.success ? (parsed.data as Descriptor) : null;
}

/** Whether a value of the field `d` is carried whole by a brief, as its starting content. */
function carried(d: FieldDescriptor, v: unknown): boolean {
  const out = valueOut(d, v);
  return out !== LOST && fieldValueSchema(d, false).safeParse(out).success;
}

/** A brief's scope: the fields it offers, by name, and the terms, by taxonomy. */
interface Scope {
  fields: readonly FieldDescriptor[];
  taxonomies: ReadonlyMap<string, ReadonlySet<string>>;
}
const scopeOfBrief = (brief: EntryBrief): Scope => ({
  fields: brief.fields,
  taxonomies: new Map(brief.taxonomies.map((t) => [t.id, new Set(t.terms.map((x) => x.id))]))
});

/** The paths of an entry a brief of `scope` lets a writer change. */
function pathsOf(scope: Scope): string[] {
  return [
    'title',
    'excerpt',
    'body',
    'featuredImage',
    'credits',
    'seo.title',
    'seo.description',
    ...[...scope.taxonomies.keys()].map((t) => `terms.${t}`),
    ...scope.fields.map((f) => `values.${f.name}`)
  ];
}

/** What a draft holds at `path`; undefined when it holds nothing there. */
function at(draft: EntryDraft, path: string): unknown {
  if (path.startsWith('terms.')) return own(draft.terms, path.slice(6));
  if (path.startsWith('values.')) return own(draft.values, path.slice(7));
  if (path === 'seo.title') return draft.seo.title;
  if (path === 'seo.description') return draft.seo.description;
  return draft[path as 'title' | 'excerpt' | 'body' | 'featuredImage' | 'credits'];
}

/** The entry as a brief of `scope` shows it, and the paths it cannot show, with why. */
function projectEntry(entry: EntryDoc, scope: Scope): { draft: EntryDraft; unavailable: Map<string, string> } {
  const unavailable = new Map<string, string>();
  const body = richOut(entry.body ?? []);
  if (body === LOST) unavailable.set('body', 'Its text holds something a contributor’s brief cannot carry.');
  const credits = (Array.isArray(entry.authors) ? entry.authors : []).map((c: EntryAuthorCredit) => {
    const v = (isRecord(c) ? c : {}) as { authorId?: unknown; credit?: unknown };
    return typeof v.authorId === 'string' ? { authorId: v.authorId } : { credit: v.credit };
  });
  if (!credits.every((c) => CREDIT_SCHEMA.safeParse(c).success)) unavailable.set('credits', 'Its byline cannot be carried in a brief.');
  const terms: Record<string, string[]> = {};
  for (const [tax, offered] of scope.taxonomies) {
    const had = own(entry.terms, tax);
    terms[tax] = (Array.isArray(had) ? had : []).filter((t) => typeof t === 'string' && offered.has(t));
  }
  const values: Record<string, unknown> = {};
  for (const d of scope.fields) {
    if (!Object.hasOwn(entry.values ?? {}, d.name)) continue;
    if (!carried(d, entry.values[d.name])) {
      unavailable.set(`values.${d.name}`, `Its ${d.label} holds a value a contributor’s brief cannot carry.`);
      continue;
    }
    values[d.name] = valueOut(d, entry.values[d.name]);
  }
  const draft = {
    title: entry.title,
    excerpt: entry.excerpt ?? '',
    body: body === LOST ? [] : body,
    featuredImage: entry.featuredImage ? imageRef(entry.featuredImage, entry.featuredImageAlt, entry.featuredImageDecorative) : null,
    credits: unavailable.has('credits') ? [] : credits,
    terms,
    values,
    seo: { title: entry.seo?.title ?? '', description: entry.seo?.description ?? '' }
  } as EntryDraft;
  for (const [path, schema] of [
    ['title', ENTRY_DRAFT_SCHEMA.shape.title],
    ['excerpt', ENTRY_DRAFT_SCHEMA.shape.excerpt],
    ['featuredImage', ENTRY_DRAFT_SCHEMA.shape.featuredImage],
    ['seo.title', ENTRY_DRAFT_SCHEMA.shape.seo.shape.title],
    ['seo.description', ENTRY_DRAFT_SCHEMA.shape.seo.shape.description]
  ] as const)
    if (!schema.safeParse(at(draft, path)).success) unavailable.set(path, 'It holds more than a contributor’s brief can carry.');
  return { draft, unavailable };
}

/** An assigned entry as its brief would show it now, and the paths it cannot show (with why). */
export interface EntrySide {
  draft: EntryDraft;
  unavailable: ReadonlyMap<string, string>;
}

/** The entry an assigned brief names, as the brief would show it now: null for a new one, or one no longer there. */
export function currentEntryDraft(state: ProjectState, brief: EntryBrief): EntrySide | null {
  if (brief.mode !== 'assigned' || !brief.entryId) return null;
  const entry = own(own(state.collections, brief.collection.id)?.entries, brief.entryId);
  return entry ? projectEntry(entry, scopeOfBrief(brief)) : null;
}

/** Every place of an entry a brief offers, in its order: the paths an entry conflict names. */
export const entryPaths = (brief: EntryBrief): string[] => pathsOf(scopeOfBrief(brief));

/** What a draft holds at the entry path `path`; undefined when it holds nothing there. */
export const entryDraftAt = (draft: EntryDraft, path: string): unknown => at(draft, path);

/** The token of what the entry holds at `path` (placeToken): what an owner's choice there is bound to. */
export function entryPlaceToken(side: EntrySide, path: string): string {
  const unavailable = side.unavailable.get(path);
  return placeToken(unavailable !== undefined ? { unavailable } : at(side.draft, path));
}

/** Why a brief cannot be made for the collection `collectionId` (and entry `entryId`), or null when it can. */
export function entryBriefProblem(state: ProjectState, collectionId: string, entryId?: string | null): string | null {
  const c = own(state.collections, collectionId);
  if (!c) return `There is no collection "${collectionId.slice(0, 60)}".`;
  const name = c.settings.name;
  if (isSyncedCollection(c.settings)) return `The ${name} collection is synced from an external source, so its entries are written there.`;
  if (!hasDetailPages(c.settings) || !collectionHasBody(c.settings))
    return `Entries of ${name} have no page or text of their own for a contributor to write.`;
  if (!projectKey(collectionId)) return `The ${name} collection cannot be offered to a contributor.`;
  if (entryId !== undefined && entryId !== null) {
    const entry = own(c.entries, entryId);
    if (!entry || typeof entry !== 'object') return `${name} has no entry "${entryId.slice(0, 60)}".`;
  }
  return null;
}

/**
 * The brief for one assignment of the collection `req.collectionId`, before its salt and digest: the fields, terms
 * and credits it offers, and the entry the writer starts from (the assigned one as it is, or a new one's template).
 * Throws EditorialEntryError when the collection or entry cannot be offered.
 */
export function entryBriefOf(state: ProjectState, req: EntryBriefRequest): UnsaltedEntryBrief {
  const entryId = req.entryId ?? null;
  const problem = entryBriefProblem(state, req.collectionId, entryId);
  if (problem) throw new EditorialEntryError(problem);
  const c = state.collections[req.collectionId];
  const entry = entryId !== null ? c.entries[entryId] : null;
  const wanted = req.fields ? new Set(req.fields) : null;
  const fields: FieldDescriptor[] = [];
  for (const [name, f] of Object.entries(c.settings.fields ?? {})) {
    if (fields.length >= MAX_BRIEF_FIELDS) break;
    if (wanted && !wanted.has(name)) continue;
    const current = entry && Object.hasOwn(entry.values ?? {}, name) ? entry.values[name] : undefined;
    const d = descriptorOf(state, name, f, current);
    // A value the brief cannot carry whole leaves its field the host's for this assignment.
    if (!d || (current !== undefined && !carried(d as FieldDescriptor, current))) continue;
    fields.push(d as FieldDescriptor);
  }
  const taxonomies: UnsaltedEntryBrief['taxonomies'] = [];
  for (const [id, t] of Object.entries(c.settings.taxonomies ?? {})) {
    if (taxonomies.length >= MAX_BRIEF_FIELDS) break;
    const allowed = req.terms ? own(req.terms, id) : undefined;
    if ((req.terms && !allowed) || !projectKey(id)) continue;
    const terms = Object.entries(t.terms ?? {})
      .filter(([term]) => projectKey(term) && (!allowed || allowed.includes(term)))
      .slice(0, MAX_CHOICES)
      .map(([term, x]) => ({ id: term, label: label(x?.label, term) }));
    taxonomies.push({ id, label: label(t.label, id), terms });
  }
  const scope: Scope = { fields, taxonomies: new Map(taxonomies.map((t) => [t.id, new Set(t.terms.map((x) => x.id))])) };
  const authors = projectAuthors(state);
  const profile = (id: string | undefined) => (id !== undefined ? own(authors, id) : undefined);
  const grantAuthor = profile(req.authorId) ? req.authorId! : undefined;
  const defaultAuthor = req.defaultAuthor !== false && profile(c.settings.defaultAuthorId) ? c.settings.defaultAuthorId! : undefined;
  let snapshot: EntryDraft;
  if (entry) {
    const shown = projectEntry(entry, scope);
    const lost = [...shown.unavailable.keys()].find((p) => !p.startsWith('values.'));
    if (lost) throw new EditorialEntryError(`“${entry.title}” cannot be offered to a contributor: ${shown.unavailable.get(lost)}`);
    snapshot = shown.draft;
  } else {
    const credit = grantAuthor ?? defaultAuthor;
    snapshot = {
      title: '',
      excerpt: '',
      body: [],
      featuredImage: null,
      credits: credit ? [{ authorId: credit }] : [],
      terms: {},
      values: {},
      seo: { title: '', description: '' }
    };
  }
  // Each credit offered once, in order: the grant's author, the collection's default, the byline the entry has, then
  // the credits the host writes out. A credit the byline already names is offered whatever the request says.
  const offers = new Map<string, CreditOption>();
  const offer = (o: CreditOption) => {
    if (!offers.has(creditKey(o)) && offers.size < MAX_CHOICES) offers.set(creditKey(o), o);
  };
  for (const id of [grantAuthor, defaultAuthor]) if (id) offer({ authorId: id, name: label(authors[id].name, id) });
  for (const credit of snapshot.credits) {
    if ('credit' in credit) offer({ credit: credit.credit });
    else {
      const p = profile(credit.authorId);
      if (!p) throw new EditorialEntryError(`“${entry!.title}” credits an author who is no longer in the site’s directory.`);
      offer({ authorId: credit.authorId, name: label(p.name, credit.authorId) });
    }
  }
  for (const text of req.credits ?? []) {
    const parsed = CREDIT_SCHEMA.safeParse({ credit: text.trim() });
    if (parsed.success) offer(parsed.data as CreditOption);
  }
  return {
    v: 1,
    assignmentId: req.assignmentId,
    target: 'entry',
    title: req.title,
    instructions: req.instructions,
    ...(req.dueAt !== undefined ? { dueAt: req.dueAt } : {}),
    collection: { id: c.settings.id, name: label(c.settings.name, c.settings.id) },
    fields,
    taxonomies,
    credits: [...offers.values()],
    mode: entry ? 'assigned' : 'create',
    entryId: entry ? entry.id : null,
    snapshot
  };
}

/** The brief for one assignment, salted, with the base digest of what the writer starts from (entryBriefOf). */
export async function issueEntryBrief(state: ProjectState, req: EntryBriefRequest): Promise<EntryBrief> {
  return (await issueBrief(entryBriefOf(state, req))) as EntryBrief;
}

/** The base digest the entry as it is now would have under `brief`'s salt and scope: the brief's own, while unchanged. */
export function currentBaseDigest(brief: EntryBrief, snapshot: EntryDraft): Promise<string> {
  return computeBaseDigest(brief.baseSalt, 'entry', briefProjection({ ...brief, snapshot }));
}

// ---------------------------------------------------------------------------
// Landing a proposal
// ---------------------------------------------------------------------------

/** One place of the entry that changed since the brief was issued: what the writer started from, what it holds, what they propose. */
export interface EntryConflict {
  path: string;
  base: unknown;
  current: unknown;
  proposed: unknown;
  /** Why the entry's value there cannot be shown, when it cannot. */
  unavailable?: string;
  /** The writer changed it too, to something else: the proposal cannot land over it. */
  conflict: boolean;
}

/** A staged picture of the proposal, as staging.ts keeps it. */
export interface ProposalPicture {
  attachmentId: string;
  name: string;
  mediaType: string;
  hash: string;
  bytes: number;
  width: number;
  height: number;
}

export interface EntryProposalInput {
  brief: EntryBrief;
  draft: EntryDraft;
  decision: 'accept-draft' | 'approve';
  /** The ID a new entry is created with: the same every time the same submission is decided (main/editorial/entries.ts). */
  newEntryId: string;
  /** The proposal's pictures as staged. */
  pictures: readonly ProposalPicture[];
  /**
   * The proposal was accepted as a draft into the project before: approving it now publishes the entry as it is, with
   * whatever the host changed in it since, and writes the proposal over nothing. Unless the acceptance was taken back
   * (the entry is again as the brief showed it, or a new one is gone): then approving lands the proposal itself.
   */
  accepted?: boolean;
  /**
   * The owner's choices at places both the owner and the writer changed since the brief (#4345): `mine` keeps the
   * entry's value there, `writer` writes the proposal's over it. Each holds only while the entry still holds what it was
   * made against (entryPlaceToken); otherwise that place is a conflict again, whatever it holds now. Never with `strict`.
   */
  choices?: readonly PlaceChoice[];
  /**
   * Whether the owner's approval puts a draft entry on the website, as they were shown it would (#4345): false keeps a
   * draft a draft, so an entry made a draft after they looked is never published by it. Unset: a draft is published.
   */
  publish?: boolean;
  /**
   * An unattended approval (#4341): only a proposal that lands exactly on the base its brief showed. A new entry not
   * made yet, an entry exactly as the brief showed it, never one accepted before, and nothing the project's checks would
   * newly warn of: anything else is refused, and left for the owner to review.
   */
  strict?: boolean;
}

export interface EntryTarget {
  kind: 'entry';
  collectionId: string;
  entryId: string;
  mode: 'create' | 'update';
}

export type EntryProposalPlan =
  | { status: 'refused'; reason: string }
  | { status: 'conflict'; conflicts: EntryConflict[] }
  /** Nothing is left to apply: the entry already holds the proposal (and is published, if it was approved). */
  | { status: 'unchanged'; target: EntryTarget }
  | {
      status: 'apply';
      target: EntryTarget;
      /** Whether the entry is published now; null for a new one. */
      published: boolean | null;
      /** Whether it writes the proposal (false: it only publishes what an acceptance put in the project before). */
      content: boolean;
      /** The attachments the change places, each to be promoted into the library. */
      attachments: string[];
      /** The places that changed since the brief, none of them a conflict, each keeping the entry's value. */
      drift: EntryConflict[];
      /** The entry operation, with each attachment placed as the library picture it was promoted to (by attachment ID). */
      operation(promoted: ReadonlyMap<string, string>): Op<'entry.create'> | Op<'entry.update'>;
    };

/**
 * The library picture with exactly these bytes, if the library has one: what an attachment promoted before became, and
 * the one the importer reuses (the first with them), so what is planned is what lands.
 */
const libraryPicture = (state: ProjectState, p: ProposalPicture): AssetRecord | undefined =>
  Object.values(state.assets.assets).find((a) => a.hash === p.hash && a.mime === p.mediaType);

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/** Placeholder records for attachments the library does not have yet, so a change can be tried before they are promoted. */
function placeholderOf(p: ProposalPicture): AssetRecord {
  const stem = `editorial-${p.hash.slice(0, 24)}`;
  return {
    id: stem,
    name: 'Contributor picture',
    file: `static/assets/${stem}${EXT[p.mediaType] ?? '.jpg'}`,
    mime: p.mediaType,
    bytes: p.bytes,
    hash: p.hash,
    kind: 'image',
    createdAt: '1970-01-01T00:00:00.000Z',
    width: p.width,
    height: p.height
  };
}

/** The entry operation that writes `paths` of `draft` (every path, for a new entry). */
function entryOperation(
  target: EntryTarget,
  brief: EntryBrief,
  draft: EntryDraft,
  paths: readonly string[],
  current: EntryDoc | undefined,
  draftFlag: boolean | undefined,
  assetOf: AssetOf
): Op<'entry.create'> | Op<'entry.update'> {
  const scope = scopeOfBrief(brief);
  const fields = new Map(scope.fields.map((f) => [f.name, f]));
  const fieldsOp: Record<string, unknown> = {};
  const terms: Record<string, string[]> = {};
  const values: Record<string, unknown> = {};
  for (const path of paths) {
    const v = at(draft, path);
    if (path === 'title') fieldsOp.title = draft.title.trim();
    else if (path === 'excerpt') fieldsOp.excerpt = draft.excerpt;
    else if (path === 'body') fieldsOp.body = richIn(draft.body, assetOf);
    else if (path === 'credits') fieldsOp.authors = draft.credits.length ? draft.credits.map((c) => ({ ...c })) : null;
    else if (path === 'seo.title') fieldsOp.seoTitle = draft.seo.title;
    else if (path === 'seo.description') fieldsOp.description = draft.seo.description;
    else if (path === 'featuredImage') {
      const f = draft.featuredImage;
      if (!f?.source) fieldsOp.featuredImage = null;
      else {
        fieldsOp.featuredImage = assetOf(f.source);
        fieldsOp.featuredImageAlt = f.alt.trim() ? f.alt : null;
        fieldsOp.featuredImageDecorative = !!f.decorative;
      }
    } else if (path.startsWith('terms.')) {
      const tax = path.slice(6);
      // A taxonomy the proposal leaves out stays as the entry has it.
      if (v === undefined) continue;
      // The terms the brief did not offer stay as the entry has them.
      const offered = scope.taxonomies.get(tax) ?? new Set<string>();
      const kept = (own(current?.terms, tax) ?? []).filter((t) => !offered.has(t));
      terms[tax] = [...(v as string[]), ...kept];
    } else if (path.startsWith('values.')) {
      const name = path.slice(7);
      // Left out, a field shows its default: a new entry gives it no value, and a revision takes back the one it had.
      if (v === undefined && target.mode === 'create') continue;
      values[name] = v === undefined ? null : valueIn(fields.get(name)!, v, assetOf);
    }
  }
  if (Object.keys(terms).length) fieldsOp.terms = terms;
  if (Object.keys(values).length) fieldsOp.values = values;
  if (draftFlag !== undefined) fieldsOp.draft = draftFlag;
  if (target.mode === 'create') {
    // A new entry needs a title; credits given (none among them) keep the collection's default off it.
    if (fieldsOp.authors === undefined) fieldsOp.authors = null;
    return { type: 'entry.create', collectionId: target.collectionId, entryId: target.entryId, ...fieldsOp } as Op<'entry.create'>;
  }
  return { type: 'entry.update', collectionId: target.collectionId, entryId: target.entryId, ...fieldsOp } as Op<'entry.update'>;
}

/** Why a field the brief offered no longer takes what it offered, or null: its kind, its target, its cells. */
function fieldDrift(state: ProjectState, d: FieldDescriptor, f: CollectionFieldSchema | undefined): string | null {
  if (!f) return `The field “${d.label}” is no longer in the collection.`;
  const now = descriptorOf(state, d.name, f, undefined);
  const shape = (x: Descriptor): unknown =>
    x.kind === 'reference'
      ? { kind: x.kind, collectionId: x.collectionId, multiple: !!x.multiple }
      : x.kind === 'list'
        ? { kind: x.kind, cells: x.fields.map((c) => `${c.name}:${c.kind}`).sort() }
        : x.kind === 'date'
          ? { kind: x.kind, time: 'time' in x && !!x.time }
          : { kind: x.kind };
  return now && same(shape(now), shape(d)) ? null : `The field “${d.label}” has changed since the brief was written.`;
}

/**
 * How the proposal `input.draft` lands in the project as it is in `state`: refused (its target or collection moved on
 * in a way it cannot follow, or the project refuses what it writes), a conflict (a place both the host and the writer
 * changed since the brief), nothing left to do, or the one entry operation that makes the change. Every check the
 * project makes of an edit is made here too, on a copy, so what is planned is what lands.
 */
export async function planEntryProposal(state: ProjectState, input: EntryProposalInput): Promise<EntryProposalPlan> {
  const { brief, draft, decision } = input;
  const refused = (reason: string): EntryProposalPlan => ({ status: 'refused', reason });
  const problem = entryBriefProblem(state, brief.collection.id, brief.entryId);
  if (problem) return refused(problem);
  const c = state.collections[brief.collection.id];
  const scope = scopeOfBrief(brief);
  const paths = pathsOf(scope);
  const fields = new Map(brief.fields.map((f) => [f.name, f]));
  /** Why the collection no longer takes what the proposal writes at `changed`, or null. */
  const schemaDrift = (changed: readonly string[]): string | null => {
    for (const p of changed) {
      if (!p.startsWith('values.')) continue;
      const d = fields.get(p.slice(7))!;
      const drift = fieldDrift(state, d, own(c.settings.fields, d.name));
      if (drift) return drift;
    }
    return null;
  };
  // A picture in the library: its own, or the one an attachment with the same bytes became when promoted before.
  const promoted = new Map<string, AssetRecord>();
  for (const p of input.pictures) promoted.set(p.attachmentId, libraryPicture(state, p) ?? placeholderOf(p));
  const assetOf: AssetOf = (s) => ('assetId' in s ? s.assetId : promoted.get(s.attachmentId)!.id);
  /** The attachments the proposal places at `changed`, each read by its field's kind. */
  const placed = (changed: readonly string[]): string[] => {
    const sources = changed.flatMap((p): ImageSource[] => {
      const v = at(draft, p);
      if (p === 'body') return richTextImages(v);
      if (p === 'featuredImage') return imageRefSources(v);
      return p.startsWith('values.') && v !== undefined ? fieldImages(fields.get(p.slice(7))!, v) : [];
    });
    return [...new Set(sources.flatMap((s) => ('attachmentId' in s && promoted.has(s.attachmentId) ? [s.attachmentId] : [])))];
  };
  /** The change tried on a copy: the entry it leaves, or why the project refuses it. */
  const attempt = (op: EditOperation, attachments: readonly string[]): { entry: EntryDoc; state: ProjectState } | { reason: string } => {
    // Each picture once, however many attachments hold its bytes.
    const added = new Map(
      attachments.map((id) => promoted.get(id)!).flatMap((a) => (own(state.assets.assets, a.id) ? [] : [[a.id, a] as const]))
    );
    const ops: EditOperation[] = [...[...added.values()].map((asset) => ({ type: 'asset.add', asset }) as EditOperation), op];
    for (const o of ops) {
      const v = validateOperation(o);
      if (!v.ok) return { reason: v.message };
    }
    try {
      const next = applyOperations(state, ops).state;
      return { entry: next.collections[brief.collection.id].entries[(op as { entryId: string }).entryId], state: next };
    } catch (e) {
      if (e instanceof EngineError) return { reason: e.message };
      throw e;
    }
  };

  /** Approving what is in the project already (accepted as a draft before): the entry published as it is now. */
  const publishAsIs = (entryId: string): EntryProposalPlan => {
    const target: EntryTarget = { kind: 'entry', collectionId: c.settings.id, entryId, mode: 'update' };
    const e = own(c.entries, entryId);
    if (!e) return refused('The entry the proposal was accepted into is no longer there.');
    // The author's own draft flag (#5504): one out of drafts and scheduled is published already, and waits for its time.
    if (decision === 'accept-draft' || e.draft === false || input.publish === false) return { status: 'unchanged', target };
    const op: Op<'entry.update'> = { type: 'entry.update', collectionId: c.settings.id, entryId, draft: false };
    const tried = attempt(op, []);
    if ('reason' in tried) return refused(tried.reason);
    return { status: 'apply', target, published: false, content: false, attachments: [], drift: [], operation: () => ({ ...op }) };
  };

  /** Why an unattended approval would not land as `tried` leaves the project, or null. */
  const unattended = (tried: { state: ProjectState }): EntryProposalPlan | null => {
    if (!input.strict) return null;
    const brought = introducedProblems(state, tried.state)[0];
    return brought ? refused(`Approving it would bring in a problem: ${brought.message}`) : null;
  };

  if (brief.mode === 'create') {
    const target: EntryTarget = { kind: 'entry', collectionId: c.settings.id, entryId: input.newEntryId, mode: 'create' };
    // Made already, by an earlier decision of this very submission (accepted as a draft, or one whose record was lost).
    // Unattended, that is never proof enough of what this submission did: the owner looks.
    if (own(c.entries, input.newEntryId))
      return input.strict ? refused('An entry from this submission is in the project already.') : publishAsIs(input.newEntryId);
    // A plain approval, of an entry the owner was shown is public already, never makes it again, public, once it is gone.
    if (decision === 'approve' && input.publish === false) return refused('The entry is no longer in the project. Look at it again.');
    if (!draft.title.trim()) return refused('The submission has no title.');
    const drift = schemaDrift(paths.filter((p) => at(draft, p) !== undefined));
    if (drift) return refused(drift);
    const attachments = placed(paths);
    const op = entryOperation(target, brief, draft, paths, undefined, decision === 'accept-draft', assetOf);
    const tried = attempt(op, attachments);
    if ('reason' in tried) return refused(tried.reason);
    const warned = unattended(tried);
    if (warned) return warned;
    return {
      status: 'apply',
      target,
      published: null,
      content: true,
      attachments,
      drift: [],
      operation: (real) =>
        entryOperation(target, brief, draft, paths, undefined, decision === 'accept-draft', (s) =>
          'assetId' in s ? s.assetId : (real.get(s.attachmentId) ?? assetOf(s))
        )
    };
  }

  const entry = c.entries[brief.entryId!];
  const target: EntryTarget = { kind: 'entry', collectionId: c.settings.id, entryId: entry.id, mode: 'update' };
  const base = brief.snapshot;
  const now = projectEntry(entry, scope);
  // Text the project keeps but no digest can take (a lone surrogate) is drift like any other change.
  const digest = await currentBaseDigest(brief, now.draft).catch(() => null);
  const asBriefed = digest === brief.baseDigest && now.unavailable.size === 0;
  if (input.strict && !asBriefed) return refused('The entry changed since the brief was issued.');
  if (input.strict && input.accepted) return refused('The submission was accepted as a draft before.');
  // Approving a draft puts all of it on the website, the owner's own unpublished work in it beside the writer's: never
  // unattended.
  if (input.strict && decision === 'approve' && entry.draft !== false)
    return refused('The entry is a draft, so putting it on the website is left to the owner.');
  if (input.accepted && !asBriefed) return publishAsIs(entry.id);
  // A taxonomy the proposal leaves out stays as the entry has it.
  const proposedAt = (p: string) => (p.startsWith('terms.') && at(draft, p) === undefined ? at(base, p) : at(draft, p));
  // The owner's choice at a place the owner changed since the brief, while the entry still holds what it was made
  // against. Keeping the owner's value takes the place out of the change altogether, pictures and all.
  const chosen = new Map((input.strict ? [] : (input.choices ?? [])).map((c) => [c.place, c]));
  const moved = (p: string) => now.unavailable.has(p) || !same(at(now.draft, p), at(base, p));
  const choice = (p: string) => {
    const c = chosen.get(p);
    return c && moved(p) && c.current === entryPlaceToken(now, p) ? c.take : null;
  };
  // The proposal as the project would keep it (its title trimmed, its text joined up as the editor joins it): a place the
  // writer left as it was, only written another way, is no change of theirs, and never a conflict with the host's.
  // A field that changed since the brief is left out (it is checked where the proposal writes it), so it cannot stop
  // every other place being read as the project keeps it.
  // Only the places the writer wrote differently need reading so: one they left as it was stays out, however stale.
  const steady = paths.filter((p) => !same(proposedAt(p), at(base, p)) && (!p.startsWith('values.') || !schemaDrift([p])));
  const whole = attempt(entryOperation(target, brief, draft, steady, entry, undefined, assetOf), placed(steady));
  const kept = 'entry' in whole ? projectEntry(whole.entry, scope) : null;
  const keptAt = (p: string) =>
    p.startsWith('terms.') && at(draft, p) === undefined
      ? at(base, p)
      : kept && steady.includes(p) && !kept.unavailable.has(p)
        ? at(kept.draft, p)
        : at(draft, p);
  const changed = paths.filter((p) => !same(proposedAt(p), at(base, p)) && !same(keptAt(p), at(base, p)) && choice(p) !== 'mine');
  // A choice made against a value the entry no longer holds is asked again, even where the entry is back as the brief
  // showed it: keeping their own value must never turn into taking the writer's.
  const stale = changed.filter(
    (p) => chosen.has(p) && choice(p) === null && (now.unavailable.has(p) || !same(at(now.draft, p), keptAt(p)))
  );
  if (changed.includes('title') && !draft.title.trim()) return refused('The submission has no title.');
  const schema = schemaDrift(changed);
  if (schema) return refused(schema);
  const drifted = !asBriefed;
  const publish = decision === 'approve' && entry.draft !== false && input.publish !== false;
  const op = entryOperation(target, brief, draft, changed, entry, publish ? false : undefined, assetOf);
  const tried = attempt(op, placed(changed));
  if ('reason' in tried) return refused(tried.reason);
  const warned = unattended(tried);
  if (warned) return warned;
  const expected = projectEntry(tried.entry, scope);
  // A value the project would keep in a form no brief can show (text joined up past a brief's limits) could be checked
  // against neither the entry nor a retry: refused, never landed unseen.
  const hidden = changed.find((p) => expected.unavailable.has(p));
  if (hidden) return refused(`As the project would keep it, the proposal could not be checked. ${expected.unavailable.get(hidden)}`);
  // What would change: a path the proposal changes whose value, as the project would keep it, is not what the entry holds.
  const effective = changed.filter((p) => now.unavailable.has(p) || !same(at(expected.draft, p), at(now.draft, p)));
  const drift: EntryConflict[] = drifted
    ? paths.flatMap((p) => {
        const unavailable = now.unavailable.get(p);
        if (!unavailable && same(at(now.draft, p), at(base, p))) return [];
        return [
          {
            path: p,
            base: at(base, p),
            current: unavailable ? undefined : at(now.draft, p),
            proposed: proposedAt(p),
            ...(unavailable ? { unavailable } : {}),
            // The owner chose to write the writer's value over their own: no longer a conflict.
            conflict: effective.includes(p) && choice(p) !== 'writer'
          }
        ];
      })
    : [];
  const asked = stale
    .filter((p) => !drift.some((d) => d.path === p))
    .map((p): EntryConflict => {
      const unavailable = now.unavailable.get(p);
      return {
        path: p,
        base: at(base, p),
        current: unavailable ? undefined : at(now.draft, p),
        proposed: proposedAt(p),
        ...(unavailable ? { unavailable } : {}),
        conflict: true
      };
    });
  const conflicts = [...drift.map((d) => (stale.includes(d.path) ? { ...d, conflict: true } : d)), ...asked];
  if (conflicts.some((d) => d.conflict)) return { status: 'conflict', conflicts };
  if (!effective.length && !publish) return { status: 'unchanged', target };
  const attachments = placed(effective);
  return {
    status: 'apply',
    target,
    // Out of drafts, scheduled or not (#5504): what goes in reaches the website without the owner taking it out of drafts.
    published: entry.draft === false,
    // Publishing what the entry holds already writes none of the proposal.
    content: effective.length > 0,
    attachments,
    drift,
    operation: (real) =>
      entryOperation(target, brief, draft, effective, entry, publish ? false : undefined, (s) =>
        'assetId' in s ? s.assetId : (real.get(s.attachmentId) ?? assetOf(s))
      )
  };
}
