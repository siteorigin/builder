/**
 * Editing a Sanity source's documents from Builder (#4651): what the editor, the main process and the sync worker
 * agree on. A source opts in (`config.editing: 'drafts'`) with a secret of its own (`writeToken`); edits go only to a
 * document's draft (`drafts.<id>`), and Publish, Discard, Unpublish and Restore are Sanity's own transitions, each sent
 * with the revisions the author was shown as its guards, so a change made meanwhile in Sanity Studio is refused and
 * shown rather than overwritten.
 *
 * Only a document's plain details are edited here: the ones its collection reads by the source's mapping, at a path
 * the source's query is shown to take straight from the document (groqProvenance), holding text, a number, true or
 * false, a calendar day or one of an option's values. Its text (Portable Text) and pictures are edited in Sanity Studio.
 */
import type { CollectionDoc, SourceDoc } from './types';
import { effectiveMapping } from './sources';
import { isCalendarDate } from './dates';

// ---------------------------------------------------------------------------
// Which of a document's paths the source's query reads as they are
// ---------------------------------------------------------------------------

/**
 * Where each key of a record the query gives comes from: `whole` when the query gives documents as they are (no
 * projection); otherwise the projection's keys, each with the document path it is read straight from, or null when it
 * is made some other way (an expression, a join, a nested projection). `rest` says where the keys it does not list come
 * from: the document, through a leading `...`, or nowhere known. Null: a query whose shape is not recognized, which
 * makes nothing editable.
 */
export type GroqProvenance = { whole: true } | { whole: false; keys: ReadonlyMap<string, string | null>; rest: 'document' | 'none' };

/** A plain path into a document: names joined by dots, none of them Sanity's own (`_id`, `_type`…), a few deep. */
const DOC_PATH = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){0,3}$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A path in a projection: names joined by dots, `_id` included. */
const PROJECTED_PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** Whether `path` is a plain path into a document that Builder may write: no system field, no list position. */
export const isDocumentPath = (path: string): boolean => DOC_PATH.test(path);

/**
 * `groq` cut at its top level into the pieces between strings, comments and brackets: each piece's text, and for a
 * bracket its kind and what is inside it. Null when its brackets or strings do not close.
 */
function topLevel(groq: string): Array<{ kind: 'text' | '[' | '(' | '{'; text: string }> | null {
  const out: Array<{ kind: 'text' | '[' | '(' | '{'; text: string }> = [];
  const closing: Record<string, string> = { '[': ']', '(': ')', '{': '}' };
  let text = '';
  for (let i = 0; i < groq.length;) {
    const c = groq[i];
    if (c === '/' && groq[i + 1] === '/') {
      const end = groq.indexOf('\n', i);
      i = end < 0 ? groq.length : end;
      continue;
    }
    if (c === '"' || c === "'") return null; // A string at the top level is no query shape this reads.
    if (c === ']' || c === ')' || c === '}') return null;
    if (c === '[' || c === '(' || c === '{') {
      if (text.trim()) out.push({ kind: 'text', text: text.trim() });
      text = '';
      const stack = [closing[c]];
      let j = i + 1;
      for (; j < groq.length && stack.length; j++) {
        const d = groq[j];
        if (d === '"' || d === "'") {
          // A string, its escapes included.
          let k = j + 1;
          while (k < groq.length && groq[k] !== d) k += groq[k] === '\\' ? 2 : 1;
          if (k >= groq.length) return null;
          j = k;
        } else if (d === '/' && groq[j + 1] === '/') {
          const end = groq.indexOf('\n', j);
          if (end < 0) return null;
          j = end;
        } else if (d === '[' || d === '(' || d === '{') stack.push(closing[d]);
        else if (d === ']' || d === ')' || d === '}') {
          if (stack.pop() !== d) return null;
        }
      }
      if (stack.length) return null;
      out.push({ kind: c, text: groq.slice(i + 1, j - 1) });
      i = j;
      continue;
    }
    text += c;
    i++;
  }
  if (text.trim()) out.push({ kind: 'text', text: text.trim() });
  return out;
}

/** A projection's items, split at its top-level commas (strings, comments and brackets kept whole). */
function items(projection: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < projection.length; i++) {
    const c = projection[i];
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < projection.length && projection[k] !== c) k += projection[k] === '\\' ? 2 : 1;
      if (k >= projection.length) return null;
      i = k;
    } else if (c === '/' && projection[i + 1] === '/') {
      const end = projection.indexOf('\n', i);
      if (end < 0) return null;
      // Taken out of the item: a comment says nothing of what it reads.
      projection = projection.slice(0, i) + projection.slice(end);
      i--;
    } else if (c === '[' || c === '(' || c === '{') depth++;
    else if (c === ']' || c === ')' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(projection.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(projection.slice(start).trim());
  return out.filter((x, n, all) => x !== '' || n < all.length - 1);
}

/** A key as a projection writes it: a name, or a quoted one. */
function keyOf(text: string): string | null {
  const t = text.trim();
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(t) ?? /^'((?:[^'\\]|\\.)*)'$/.exec(t);
  if (quoted) return quoted[1].includes('\\') ? null : quoted[1];
  return IDENT.test(t) ? t : null;
}

/**
 * Where the query `groq` reads each key of its records from (GroqProvenance), or null when its shape is not one this
 * can tell: it starts with `*`, then filters, slices and `| order(…)`, and has at most one projection `{…}`. Inside it,
 * only a name (`title`), a key given a plain path (`"name": person.fullName`) and a leading `...` are read straight from
 * the document; a key given anything else is not, and a spread of anything else (`...author->`) may give any key, so
 * none it does not list is known. A `...` after other keys overrides them only where the document has them, so it is
 * not read. A key given twice is not known either.
 */
/**
 * Whether what a pair of brackets after `*` holds keeps each row one of the documents: a filter (`_type == "post"`),
 * which reads each document's own attributes, or a slice (`0...10`). An element (`[0]`), an attribute (`["items"]`),
 * a parameter, or a flattening (`[]`) gives something else, such as an array a document holds.
 */
function isFilterOrSlice(inner: string): boolean {
  const t = inner.trim();
  // What it reads beyond its strings, comments and parameters: a filter names an attribute or a function of each
  // document, or the document itself (`@`). One that reads none (`0`, `"items"`, `$i`, `1 + 1`) is no filter.
  // Strings and comments in one pass, whichever comes first: a quote in a comment, or `//` in a string, is neither.
  const bare = t
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/[^\n]*/g, ' ')
    .replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, ' ')
    .replace(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, ' ')
    .replace(/\b(?:true|false|null)\b/g, ' ');
  if (/^-?\d+\s*\.{2,3}\s*-?\d+$/.test(t.replace(/\/\/[^\n]*/g, ' ').trim())) return true;
  return /[A-Za-z_@]/.test(bare);
}

export function groqProvenance(groq: string): GroqProvenance | null {
  const parts = topLevel(groq);
  if (!parts || !parts.length || parts[0].kind !== 'text' || !parts[0].text.startsWith('*')) return null;
  // `*` alone, then filters and slices, `| order(…)` (or another pipe function) and one projection.
  const head = parts[0].text.slice(1).trim();
  if (head && !/^\|\s*[A-Za-z]+$/.test(head)) return null;
  let projection: string | null = null;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p.kind === '[') {
      if (!isFilterOrSlice(p.text)) return null;
      continue;
    }
    if (p.kind === '{') {
      if (projection !== null) return null;
      projection = p.text;
      continue;
    }
    if (p.kind === '(' && parts[i - 1].kind === 'text' && /\|\s*order$/.test(parts[i - 1].text)) continue;
    if (p.kind === 'text' && /^\|\s*order$/.test(p.text)) continue;
    // `->`, an operator after the query, another call: not a shape this reads.
    return null;
  }
  if (projection === null) return { whole: true };
  const list = items(projection);
  if (!list) return null;
  const keys = new Map<string, string | null>();
  const given = new Set<string>();
  let rest: 'document' | 'none' = 'none';
  for (const [n, item] of list.entries()) {
    if (item === '...') {
      if (n !== 0) return null;
      rest = 'document';
      continue;
    }
    // A condition (`featured => {...}`) may give any key: no shape this can tell.
    if (item.includes('=>')) return null;
    if (item.startsWith('...')) {
      // A spread of something else may give any key, over the document's: only the keys listed after it are known.
      rest = 'none';
      for (const k of keys.keys()) keys.set(k, null);
      continue;
    }
    const colon = (() => {
      // The first colon outside a string.
      for (let i = 0; i < item.length; i++) {
        const c = item[i];
        if (c === '"' || c === "'") {
          let k = i + 1;
          while (k < item.length && item[k] !== c) k += item[k] === '\\' ? 2 : 1;
          i = k;
        } else if (c === ':') return i;
      }
      return -1;
    })();
    let key: string | null;
    let from: string | null;
    if (colon < 0) {
      // A name alone (`title`) is that attribute; a name followed by a join, a list or a projection of its own
      // (`author->`, `tags[]`, `slug{current}`) is a key of that name made another way. Anything else (a condition
      // `featured => {...}`, which may give any key, a function call) is no shape this can tell.
      key = IDENT.test(item) ? item : null;
      from = key;
      if (key === null) {
        const named = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:->|\[|\{)/.exec(item);
        if (!named || item.includes('=>')) return null;
        key = named[1];
        from = null;
      }
    } else {
      key = keyOf(item.slice(0, colon));
      if (key === null) return null;
      const value = item.slice(colon + 1).trim();
      from = PROJECTED_PATH.test(value) ? value : null;
    }
    if (given.has(key)) keys.set(key, null);
    else keys.set(key, from);
    given.add(key);
  }
  return { whole: false, keys, rest };
}

/**
 * The document path a record's path `path` is read from, by the query's provenance, or null when it is not one this
 * can tell (an expression, a list position, a key the query makes some other way).
 */
export function documentPathOf(provenance: GroqProvenance | null, path: string): string | null {
  if (!provenance) return null;
  const [first, ...more] = path.split('.');
  let base: string | null;
  if (provenance.whole) base = first;
  else if (provenance.keys.has(first)) base = provenance.keys.get(first) ?? null;
  else base = provenance.rest === 'document' ? first : null;
  if (base === null) return null;
  const doc = [base, ...more].join('.');
  return isDocumentPath(doc) ? doc : null;
}

// ---------------------------------------------------------------------------
// The details an author edits
// ---------------------------------------------------------------------------

/** How a detail is edited: a line of text, a paragraph, an address's slug, a number, true or false, a day, or an option. */
export type DraftFieldKind = 'text' | 'paragraph' | 'slug' | 'number' | 'boolean' | 'date' | 'enum';

/** A detail of a document the author edits from Builder, by the entry detail its collection reads it as. */
export interface DraftField {
  /** The entry detail: `title`, `slug`, `excerpt`, `author`, `seoTitle`, `description`, or `value:<field>`. */
  key: string;
  label: string;
  kind: DraftFieldKind;
  /** Where it is in the document (`title`, `slug.current`, `seo.description`). */
  path: string;
  /** Publish needs it: an entry's title, and a custom field marked required. */
  required: boolean;
  /** An option field's values. */
  options?: string[];
  /** A number field's bounds, and a text field's longest value, as its collection holds them to. */
  min?: number;
  max?: number;
  maxLength?: number;
}

/** A detail the collection reads that is not edited here, and why. */
export interface DraftFieldSkipped {
  label: string;
  why: string;
}

const BUILT_IN: ReadonlyArray<{
  key: 'title' | 'slug' | 'excerpt' | 'author' | 'seoTitle' | 'description';
  label: string;
  kind: DraftFieldKind;
}> = [
  { key: 'title', label: 'Title', kind: 'text' },
  { key: 'slug', label: 'Address (slug)', kind: 'slug' },
  { key: 'author', label: 'Author', kind: 'text' },
  { key: 'excerpt', label: 'Excerpt', kind: 'paragraph' },
  { key: 'seoTitle', label: 'Search title', kind: 'text' },
  { key: 'description', label: 'Search description', kind: 'paragraph' }
];

/** The most details a document shows for editing. */
export const MAX_DRAFT_FIELDS = 40;

/**
 * The details of `source`'s documents the author edits from Builder, and the ones its collection reads that are not
 * (each with why): each read by the source's mapping at a path its query takes straight from the document.
 */
export function sanityDraftFields(
  source: Pick<SourceDoc, 'adapter' | 'config' | 'mapping'>,
  collection: Pick<CollectionDoc, 'fields'>
): { fields: DraftField[]; skipped: DraftFieldSkipped[]; traced: boolean; unchecked: string[] } {
  const mapping = effectiveMapping('sanity', source.mapping);
  const provenance = groqProvenance(source.config.groq ?? '');
  const fields: DraftField[] = [];
  const skipped: DraftFieldSkipped[] = [];
  // Each record must be its document, by the document's own ID: one the query makes up could name another document.
  // Without that, no document is acted on at all (`traced` false), not only none edited.
  const ownId =
    !!provenance &&
    (provenance.whole || (provenance.keys.has('_id') ? provenance.keys.get('_id') === '_id' : provenance.rest === 'document'));
  if (!ownId) {
    skipped.push({
      label: 'Every detail',
      why: provenance
        ? 'The source’s query does not give each document’s own _id, so its records cannot be told to be its documents.'
        : 'The source’s query is not one whose details can be traced back to its documents. Read whole documents (*[_type == "post"]), or name each detail ({ _id, title, "summary": excerpt }).'
    });
    return { fields, skipped, traced: false, unchecked: [] };
  }
  const paths: string[] = [];
  /** Details publishing needs that are not edited here, so cannot be checked before a document is published. */
  const unchecked: string[] = [];
  // No two details write the same place, or one inside another's.
  const overlaps = (p: string) => paths.some((q) => q === p || q.startsWith(`${p}.`) || p.startsWith(`${q}.`));
  const add = (
    key: string,
    label: string,
    kind: DraftFieldKind,
    read: string | undefined,
    required: boolean,
    more: Pick<DraftField, 'options' | 'min' | 'max' | 'maxLength'> = {}
  ) => {
    if (read === undefined) {
      if (required) unchecked.push(label);
      return;
    }
    const path = documentPathOf(provenance, read);
    const why =
      path === null
        ? `The source’s query makes it from ${read.slice(0, 60)} in a way that is not one of the document’s own details, so it is edited in Sanity Studio.`
        : overlaps(path)
          ? 'Another detail is read from the same place in the document.'
          : fields.length >= MAX_DRAFT_FIELDS
            ? 'A document shows only so many details here.'
            : null;
    if (why !== null || path === null) {
      skipped.push({ label, why: why ?? '' });
      if (required) unchecked.push(label);
      return;
    }
    paths.push(path);
    const bounds = Object.fromEntries(Object.entries(more).filter(([, v]) => v !== undefined)) as typeof more;
    fields.push({ key, label, kind, path, required, ...bounds });
  };
  for (const d of BUILT_IN) add(d.key, d.label, d.kind, mapping[d.key], d.key === 'title');
  for (const [name, f] of Object.entries(collection.fields ?? {})) {
    const read = Object.hasOwn(mapping.values ?? {}, name) ? mapping.values![name] : undefined;
    if (typeof read !== 'string') {
      // Not read detail by detail (not read at all, or a list's rows): nothing here says what publishing gives it.
      if (f.required) unchecked.push(f.label);
      continue;
    }
    const kind: DraftFieldKind | null =
      f.type === 'string'
        ? f.format === 'date'
          ? 'date'
          : f.multiline
            ? 'paragraph'
            : 'text'
        : f.type === 'number'
          ? 'number'
          : f.type === 'boolean'
            ? 'boolean'
            : f.type === 'date'
              ? 'date'
              : f.type === 'enum'
                ? 'enum'
                : null;
    if (!kind) {
      skipped.push({ label: f.label, why: 'Its kind of value is edited in Sanity Studio.' });
      if (f.required) unchecked.push(f.label);
      continue;
    }
    add(`value:${name}`, f.label, kind, read, !!f.required, {
      options: f.type === 'enum' ? f.options.map((o) => o.value) : undefined,
      min: f.type === 'number' ? f.min : undefined,
      max: f.type === 'number' ? f.max : undefined,
      maxLength: f.type === 'string' && kind !== 'date' ? f.maxLength : undefined
    });
  }
  for (const [key, label] of [
    ['body', 'Text'],
    ['featuredImageUrl', 'Featured image']
  ] as const)
    if (mapping[key] !== undefined) skipped.push({ label, why: 'Edited in Sanity Studio.' });
  return { fields, skipped, traced: true, unchecked };
}

// ---------------------------------------------------------------------------
// Documents and values
// ---------------------------------------------------------------------------

/** The longest ID a Sanity document has, its `drafts.` prefix included. */
const MAX_ID = 128;
const DRAFTS = 'drafts.';

/**
 * Whether `id` is a published document's ID Builder edits the draft of: Sanity's own characters, no `drafts.` or
 * `versions.` (a release's) prefix, no path within it, and short enough to take its draft's prefix.
 */
export function isSanityDocumentId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(id) &&
    !/^(drafts|versions)\./.test(id) &&
    !id.endsWith('.') &&
    !id.includes('..') &&
    DRAFTS.length + id.length <= MAX_ID
  );
}

/** A published document's draft's ID. */
export const draftIdOf = (id: string) => `${DRAFTS}${id}`;

/** A detail's value: text, a number, true or false, or null for none. */
export type DraftValue = string | number | boolean | null;

/** A Sanity revision ID, as Sanity writes one. */
export const isRevision = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);

/** The longest text a detail is shown with here: one longer is edited in Sanity Studio. */
export const MAX_DETAIL_TEXT = 20_000;

/** Why `value` is not one detail `field` holds, or null. An empty one is none (null). */
export function draftValueProblem(field: DraftField, value: DraftValue): string | null {
  if (value === null) return null;
  switch (field.kind) {
    case 'text':
    case 'paragraph':
    case 'slug':
      if (typeof value !== 'string') return 'It is not text.';
      if (value.length > (field.maxLength ?? (field.kind === 'paragraph' ? 5000 : 400)))
        return `It is longer than ${field.maxLength ?? (field.kind === 'paragraph' ? 5000 : 400)} characters.`;
      if (field.kind === 'slug' && value.trim() && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.trim()))
        return 'Use lowercase letters, numbers and hyphens, such as spring-sale.';
      return null;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'It is not a number.';
      if (field.min !== undefined && value < field.min) return `It is at least ${field.min}.`;
      if (field.max !== undefined && value > field.max) return `It is at most ${field.max}.`;
      return null;
    case 'boolean':
      return typeof value === 'boolean' ? null : 'It is not yes or no.';
    case 'date':
      return typeof value === 'string' && isCalendarDate(value) ? null : 'It is not a day, written YYYY-MM-DD.';
    case 'enum':
      return typeof value === 'string' && (field.options ?? []).includes(value) ? null : 'It is not one of its options.';
  }
}

/** Whether a detail holds nothing: none, or blank text. */
const blank = (v: DraftValue | undefined) => v === null || v === undefined || (typeof v === 'string' && !v.trim());

/**
 * Why a draft holding `values` (by detail key) cannot be published, by detail: a detail its collection needs left
 * empty, or one holding what it cannot. Empty when it can.
 */
export function publishProblems(
  fields: readonly DraftField[],
  values: Readonly<Record<string, DraftValue | undefined>>
): DraftFieldError[] {
  const out: DraftFieldError[] = [];
  for (const f of fields) {
    const v = Object.hasOwn(values, f.key) ? values[f.key] : undefined;
    if (f.required && blank(v)) out.push({ key: f.key, message: `${f.label} is needed before it can be published.` });
    else if (v !== undefined && !blank(v)) {
      const p = draftValueProblem(f, v);
      if (p) out.push({ key: f.key, message: p });
    }
  }
  return out;
}

/** A detail's problem, by its key. */
export interface DraftFieldError {
  key: string;
  message: string;
}

// ---------------------------------------------------------------------------
// What the editor asks, and what it is told
// ---------------------------------------------------------------------------

/** The revisions of a document's published copy and its draft the author was shown: null where there was none. */
export interface DraftRevisions {
  published: string | null;
  draft: string | null;
}

/** A document's details in one of its versions: each present one's value (null when it holds what this cannot show). */
export type DraftDetails = Record<string, DraftValue>;

/** What the editor asks of a source's documents. */
export type SanityDraftRequest =
  | { kind: 'list' }
  | { kind: 'read'; id: string }
  | { kind: 'save'; id: string; base: DraftRevisions; values: Record<string, DraftValue> }
  | { kind: 'publish'; id: string; base: DraftRevisions }
  | { kind: 'discard'; id: string; base: DraftRevisions }
  | { kind: 'unpublish'; id: string; base: DraftRevisions }
  | { kind: 'history'; id: string }
  | { kind: 'revision'; id: string; variant: 'published' | 'draft'; revision: string };

/** One of a source's documents, as the list shows it. */
export interface DraftListRow {
  id: string;
  title: string;
  published: boolean;
  draft: boolean;
}

/** One change to a document, as its history lists it: the revision it made, when, and which version it changed. */
export interface DraftHistoryRow {
  revision: string;
  at: string;
  variant: 'published' | 'draft';
}

/** A document as the editor shows it. */
export interface DraftDocument {
  id: string;
  revisions: DraftRevisions;
  /** The details of each version that has them, by key: a version that is not there has none. */
  published: DraftDetails | null;
  draft: DraftDetails | null;
  /** Details this document holds in a shape this cannot edit (a list where text is expected), by key: shown, not edited. */
  locked: string[];
}

/** What the main process answers. */
export type SanityDraftResult =
  | { ok: true; kind: 'list'; rows: DraftListRow[]; fields: DraftField[]; skipped: DraftFieldSkipped[]; total: number }
  | { ok: true; kind: 'read'; document: DraftDocument; fields: DraftField[]; skipped: DraftFieldSkipped[] }
  | {
      ok: true;
      kind: 'committed';
      action: 'save' | 'publish' | 'discard' | 'unpublish';
      /** The document as it is now; null when it could not be read again, or when it is gone (`gone`). */
      document: DraftDocument | null;
      /** Its only version was discarded, so the document is no longer in Sanity. */
      gone?: true;
      /** After Publish and Unpublish, how the collection's sync went, so the website follows. */
      synced?: { ok: true } | { ok: false; message: string };
    }
  | { ok: true; kind: 'history'; rows: DraftHistoryRow[] }
  | {
      ok: true;
      kind: 'revision';
      variant: 'published' | 'draft';
      revision: string;
      details: DraftDetails | null;
      /** Details that version held in a shape this cannot show: a restore leaves them as they are now. */
      locked: string[];
    }
  | {
      ok: false;
      /**
       * `conflict`: the document changed in Sanity since it was read (it is read again); `incomplete`: Publish was refused
       * for the details named; `unknown`: what was sent may or may not have been done (read it again); `unapproved`,
       * `auth`, `missing`, `closed` and others: as said.
       */
      code: string;
      message: string;
      errors?: DraftFieldError[];
      document?: DraftDocument | null;
      /** After a Publish or Unpublish whose outcome is unknown, how the collection's sync went. */
      synced?: { ok: true } | { ok: false; message: string };
    };
