/**
 * Text a code component shows that the canvas lets the author type over (#1074). The code marks the element that
 * shows a text property, one field of an object property, or one field of the list item it is showing, through a hook
 * its placement is given only in the editor's preview:
 *
 *   <h2 data-so-text={so_text?.('heading')}>{heading}</h2>
 *   <h3 data-so-text={so_text?.('featured.title')}>{featured.title}</h3>
 *   {#each features as feature (feature.id)}<h3 data-so-text={so_text?.('features.title', feature.id)}>…{/each}
 *   <RichText value={body} data-so-text={so_text?.('body')} />
 *
 * The website is given no hook, so the call gives nothing and no marker is written there: the published site carries
 * none, whoever owns the code, and both exports take the hook out of $props() with the markers. A component placed by the code (not by the editor) is given no hook either, so text it
 * marks never names its parent's properties.
 */
import type { ComponentDefinition, ListProp, ObjectProp, PropSchema } from './types';

/** The prop a code placement takes its text hook through. */
export const CODE_TEXT_HOOK = 'so_text';
/** The attribute the hook's answer is written in. */
export const CODE_TEXT_ATTR = 'data-so-text';
/**
 * The hook a code placement is given in the editor's preview, as written into the page: the path it is called with,
 * and after a `#` the ID of the item when it names a list item's field. Paths are property IDs, which hold no `#`.
 */
export const CODE_TEXT_HOOK_JS = "(path, item) => (item == null ? path : path + '#' + item)";

/** A property or field ID as a component may declare one (a theme's may hold underscores). */
const ID = /^[A-Za-z][A-Za-z0-9_]*$/;

/** What a marker's path names: a property, or one field of an object property or of a list property's items. Null when it is not one. */
export function parseCodeTextPath(path: string): { prop: string; field?: string } | null {
  const [prop, field, ...rest] = path.split('.');
  if (rest.length || !ID.test(prop) || (field !== undefined && !ID.test(field))) return null;
  return field === undefined ? { prop } : { prop, field };
}

/**
 * A marker's value as the preview writes it: its path, and the item it names, if any. Null when it names nothing. A
 * field with no item is an object's; whether the property is one is for codeTextField to say.
 */
export function parseCodeText(value: string): { prop: string; field?: string; itemId?: string } | null {
  const at = value.indexOf('#');
  const path = parseCodeTextPath(at < 0 ? value : value.slice(0, at));
  if (!path) return null;
  if (at < 0) return path;
  const itemId = value.slice(at + 1);
  return path.field !== undefined && itemId ? { ...path, itemId } : null;
}

/** The value a marker's path and item make, as the hook writes it. */
export function codeTextValue(path: string, itemId?: string): string {
  return itemId === undefined ? path : `${path}#${itemId}`;
}

export type CodeTextField = {
  rich: boolean;
  label: string;
  /** A plain text field that keeps its line breaks (#6329). */
  multiline?: boolean;
  list?: ListProp & { id: string };
  object?: ObjectProp & { id: string };
};

/**
 * What a marker's path names in a code component's properties, when that is text the canvas can be typed into: a
 * string, or rich text the code receives as blocks (which RichText.svelte shows as it is edited); for a field, one of
 * an object property, or of the items of a list that stores them (not one that fills itself from a collection's entries), which
 * the marker names by its item. Otherwise why it is not.
 */
export function codeTextField(
  properties: ComponentDefinition['properties'],
  path: { prop: string; field?: string }
): CodeTextField | { problem: string } {
  const own = <T>(map: Record<string, T> | undefined, k: string): T | undefined => (map && Object.hasOwn(map, k) ? map[k] : undefined);
  const schema = own<PropSchema>(properties, path.prop);
  if (!schema) return { problem: `“${path.prop}” is not one of the component’s properties.` };
  if (path.field === undefined) {
    if (schema.type === 'list')
      return { problem: `“${path.prop}” is a list: mark the text of each item’s field (so_text?.('${path.prop}.title', item.id)).` };
    return textOf(schema, `“${path.prop}”`);
  }
  if (schema.type === 'object') {
    const field = own(schema.fields, path.field);
    if (!field) return { problem: `“${path.prop}” has no “${path.field}” field.` };
    const text = textOf(field, `The “${path.field}” field of “${path.prop}”`);
    return 'problem' in text
      ? text
      : { ...text, label: `${schema.label} ${text.label.toLowerCase()}`, object: { ...schema, id: path.prop } };
  }
  if (schema.type !== 'list') return { problem: `“${path.prop}” is not a list or an object, so it has no “${path.field}” field to show.` };
  if (schema.feed)
    return { problem: `“${path.prop}” is worked out from a collection’s entries, so its words are changed there, not typed on the page.` };
  const field = own(schema.fields, path.field);
  if (!field) return { problem: `“${path.prop}” items have no “${path.field}” field.` };
  const text = textOf(field, `The “${path.field}” field of “${path.prop}”`);
  return 'problem' in text ? text : { ...text, list: { ...schema, id: path.prop } };
}

function textOf(schema: PropSchema, what: string): CodeTextField | { problem: string } {
  if (schema.type === 'string') return { rich: false, label: schema.label, ...(schema.multiline ? { multiline: true } : {}) };
  if (schema.type === 'richtext' && schema.codeForm === 'blocks') return { rich: true, label: schema.label };
  if (schema.type === 'richtext')
    return {
      problem: `${what} is rich text given as paragraphs, which can’t be edited on the page as it shows. Give it to the code as blocks (codeForm “blocks”) and show it with RichText.`
    };
  return {
    problem: `${what} is not text (it is ${schema.type === 'enum' ? 'a choice' : `a${/^[aeiou]/.test(schema.type) ? 'n' : ''} ${schema.type}`}).`
  };
}

/** An HTML element that never holds anything, so a part written as one has nothing inside it. */
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** One tag of code markup: an opening tag (`<div …>`, `<SoLink … />`) or a closing one (`</div>`), where it starts and ends. */
export type MarkupTag = { at: number; end: number; name: string; text: string; closing: boolean; selfClosing: boolean };

/**
 * Every tag of a code component's source, in order, with comments left out; with `markupOnly`, also what its
 * `<script>` and `<style>` blocks hold, where text that looks like a tag is code or CSS.
 */
export function markupTags(source: string, markupOnly = false): MarkupTag[] {
  const out: MarkupTag[] = [];
  source = source.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  if (markupOnly)
    source = source.replace(
      /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi,
      (_, open: string, __: string, body: string, close: string) => open + ' '.repeat(body.length) + close
    );
  for (let i = 0; i < source.length; i++) {
    // An expression between tags (`{count < limit}`, `{'</div>'}`) holds no tag.
    if (markupOnly && source[i] === '{') {
      i = expressionEnd(source, i) - 1;
      continue;
    }
    if (source[i] !== '<') continue;
    // Closing tags are read only where expressions are skipped: elsewhere `{'</div'}` would read as one.
    const closing = markupOnly && source[i + 1] === '/';
    if (!/[A-Za-z]/.test(source[i + (closing ? 2 : 1)] ?? '')) continue;
    // The tag ends at the first `>` outside braces and quotes.
    let depth = 0;
    let quote = '';
    let j = i + 1;
    for (; j < source.length; j++) {
      const c = source[j];
      if (quote) {
        // In an expression a backslash escapes the quote after it (`{'It\'s'}`).
        if (c === '\\' && depth > 0) j++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth <= 0) break;
    }
    const text = source.slice(i, j + 1);
    const name = /^<\/?([A-Za-z][\w:.-]*)/.exec(text)![1];
    out.push({ at: i, end: j + 1, name, text, closing, selfClosing: !closing && /\/\s*>$/.test(text) });
    i = j;
  }
  return out;
}

/** Just past the `}` that closes the expression opening at `from`, past nested braces and strings; the source's end if it never closes. */
function expressionEnd(source: string, from: number): number {
  let depth = 0;
  let quote = '';
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '/' && source[i + 1] === '/' && /[\s{]/.test(source[i - 1] ?? '')) {
      // A comment's quotes and braces are not code. One starts after a space or the brace: a regular expression's
      // slashes follow something else (`/^https?:\/\//`, `/[//]/`).
      const eol = source.indexOf('\n', i);
      i = eol < 0 ? source.length : eol;
    } else if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close < 0 ? source.length : close + 1;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return source.length;
}

/** Whether an opening tag is the part `partId`: written `data-so-part="id"`, or taking the part's class with no written marker naming another part. */
function isPartTag(tag: MarkupTag, partId: string): boolean {
  if (tag.closing) return false;
  const written = /\sdata-so-part\s*=\s*["']([^"']*)["']/.exec(tag.text);
  if (written) return written[1] === partId;
  const esc = partId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\bso_o\\??\\.${esc}\\b|\\bso_o\\??\\.\\[\\s*["']${esc}["']\\s*\\]`).test(tag.text);
}

/**
 * The opening tags of a code component's source that are its part `partId`: written `data-so-part="id"`, or taking the
 * part's class (`so_o?.id`) with no written marker naming another part. Comments are left out.
 */
export function codePartTags(source: string, partId: string): string[] {
  return markupTags(source)
    .filter((t) => isPartTag(t, partId))
    .map((t) => t.text);
}

/** The opening tags of the markup alone that are its part `partId` (see codePartTags), each with its name and where it starts. */
export function codePartTagsAt(source: string, partId: string): Array<{ at: number; name: string; text: string }> {
  return markupTags(source, true)
    .filter((t) => isPartTag(t, partId))
    .map(({ at, name, text }) => ({ at, name, text }));
}

/** Simple item labels the template actually passes to its images. Key by opening tag offset,
 * as soImageReads does, so one list's logo never describes another list's picture. */
export function itemImageLabels(source: string): Map<number, string> {
  const labels = new Map<number, string>();
  if (!source.includes('fallbackAlt')) return labels;
  for (const tag of markupTags(source, true)) {
    if (tag.name !== 'SoImage' || tag.closing) continue;
    const image = /\simage\s*=\s*\{\s*([\w$]+)\.([\w$]+)\s*\}/.exec(tag.text);
    const fallback = /\sfallbackAlt\s*=\s*\{\s*([\w$]+)\.([\w$]+)\s*\}/.exec(tag.text);
    if (image && fallback && image[1] === fallback[1]) labels.set(tag.at, fallback[2]);
  }
  return labels;
}

/** Directly marked text on this part. A list field can be edited only with a selected item. */
export function codePartTextPaths(source: string, partId: string): string[] {
  const paths = new Set<string>();
  for (const tag of markupTags(source, true)) {
    if (!isPartTag(tag, partId)) continue;
    for (const marker of tag.text.matchAll(/\sdata-so-text\s*=\s*\{\s*so_text\?\.\(\s*(['"])([\w.]+)\1\s*(,\s*[\w$]+\.id\s*)?\)\s*\}/g)) {
      const path = parseCodeTextPath(marker[2]);
      if (path && !!path.field === !!marker[3]) paths.add(marker[2]);
    }
  }
  return [...paths];
}

/**
 * The parts a tag may be one or another of: two named in one expression (`class={featured ? so_o?.featuredQuote :
 * so_o?.quote}`). A component passed several parts' classes, each in its own attribute, is each of them.
 */
function eitherParts(tag: MarkupTag, parts: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (parts.length < 2 || /\sdata-so-part\s*=/.test(tag.text)) return out;
  for (let i = 0; i < tag.text.length; i++) {
    if (tag.text[i] !== '{') continue;
    const end = expressionEnd(tag.text, i);
    const expr = { ...tag, text: tag.text.slice(i, end) };
    const named = parts.filter((id) => isPartTag(expr, id));
    if (named.length > 1) named.forEach((id) => out.add(id));
    i = end - 1;
  }
  return out;
}

/**
 * Where the element opened by `tags[i]` (markupTags with `markupOnly`) closes: the closing tag that balances it, counting
 * the same name opened inside it. Undefined for a closing tag, and for an element that holds nothing.
 */
export function closeOf(tags: readonly MarkupTag[], i: number): number | undefined {
  const tag = tags[i];
  if (tag.closing || tag.selfClosing || VOID_TAGS.has(tag.name)) return undefined;
  let depth = 1;
  for (let j = i + 1; j < tags.length; j++) {
    const t = tags[j];
    if (t.name !== tag.name) continue;
    if (t.closing) depth--;
    else if (!t.selfClosing) depth++;
    if (depth === 0) return t.at;
  }
  return undefined;
}

/**
 * The other parts a code component's source shows inside its part `partId` (#4934): a part whose tag opens within one
 * of the part's own elements, as written, at any depth. A Split hero's Actions holds its Primary and Secondary button.
 * `only` says every tag of the part is inside, so what the part shows is all shown there. A tag that may be either of
 * two parts (`item.featured ? so_o?.featuredQuote : so_o?.quote`) is neither for sure, and counts for none. In the
 * order the source writes them; empty for a part written as an element that holds nothing.
 */
export function codePartsInside(source: string, partId: string, partIds: readonly string[]): Array<{ part: string; only: boolean }> {
  const tags = markupTags(source, true);
  const ranges: Array<[number, number]> = [];
  tags.forEach((tag, i) => {
    const close = isPartTag(tag, partId) ? closeOf(tags, i) : undefined;
    if (close !== undefined) ranges.push([tag.end, close]);
  });
  if (!ranges.length) return [];
  /** Parts with a tag surely theirs inside, in the order they are written; parts with a tag elsewhere or in doubt. */
  const inside: string[] = [];
  const elsewhere = new Set<string>();
  for (const tag of tags) {
    if (tag.closing) continue;
    const parts = partIds.filter((id) => isPartTag(tag, id));
    const doubt = eitherParts(tag, parts);
    const within = ranges.some(([from, to]) => tag.at >= from && tag.at < to);
    for (const id of parts) {
      if (id === partId || id === 'root') continue;
      if (within && !doubt.has(id)) {
        if (!inside.includes(id)) inside.push(id);
      } else elsewhere.add(id);
    }
  }
  return inside.map((part) => ({ part, only: !elsewhere.has(part) }));
}

/** A name a code component's source gives a value, over the stretch of it that can read the name, and whether that value comes from the list, and by way of a snippet's parameter (`given`). */
type SourceName = { name: string; from: number; to: number; block?: SourceBlock; traced: boolean; given?: boolean };
/** An `{#each}` or `{#snippet}`, from just past its opening to its close; `params` is a snippet's, in order. `row`: drawn for one item; `takes`: a snippet that shows the items it is handed. */
type SourceBlock = { from: number; to: number; snippet?: string; params: SourceName[]; row: boolean; takes?: boolean };

const IDENT = /(?<![\w$.])[A-Za-z_$][\w$]*/g;

/** Where the value of a script declaration ends: its `;`, or the line before the next declaration. */
function valueEnd(script: string, from: number): number {
  let depth = 0;
  for (let i = from; i < script.length; i++) {
    const c = script[i];
    if (c === '{') i = expressionEnd(script, i) - 1;
    else if (c === '"' || c === "'" || c === '`') {
      for (i++; i < script.length && script[i] !== c; i++) if (script[i] === '\\') i++;
    } else if (c === '/' && script[i + 1] === '/') {
      const eol = script.indexOf('\n', i);
      i = (eol < 0 ? script.length : eol) - 1;
    } else if (c === '/' && script[i + 1] === '*') {
      const close = script.indexOf('*/', i + 2);
      i = close < 0 ? script.length : close + 1;
    } else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth <= 0 && (c === ';' || (c === '\n' && /^\s*(?:const|let|var|function|import|export)\b/.test(script.slice(i, i + 200)))))
      return i;
  }
  return script.length;
}

/** What is between the commas of a call's arguments or a snippet's parameters, in order. */
function commaParts(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, text.slice(start)];
}

/**
 * Whether a code component's part shows the items of its list property `list`, read from its source (#6428): for a
 * list that fills itself from a collection, whose parts name no list of their own (`PartDef.list`). The items are
 * followed from the property through the values the script makes of it (`const entries = $derived(items.filter(…))`),
 * `{#each entries as item}`, `{@const}`, and the snippets they are handed to (`{@render card(item)}`). A part shows
 * them when one of its elements reads a field of one (`{item.title}`), or is drawn inside a block given one (a card's
 * “Read more”). A section's own heading, and the buttons it makes from the items (its categories, say), show none.
 */
export function codePartShowsList(source: string, partId: string, list: string, fields: readonly string[]): boolean {
  return readPartList(source, partId, list, fields).shows;
}

/**
 * The fields of an item of list `list` a code component's part reads itself (#6933): each `item.field` (or
 * `item['field']`) written inside its elements, the parts within them included, for a list followed as
 * codePartShowsList follows it. Null when the part shows no item, or shows one in a way that names no field (an item
 * taken apart, handed to a snippet, or a block drawn for one), when which fields it shows can't be told.
 */
export function codePartListFields(source: string, partId: string, list: string, fields: readonly string[]): string[] | null {
  const read = readPartList(source, partId, list, fields);
  return read.shows ? read.fields : null;
}

function readPartList(
  source: string,
  partId: string,
  list: string,
  fields: readonly string[]
): { shows: boolean; fields: string[] | null } {
  const tags = markupTags(source, true);
  if (!tags.some((t) => isPartTag(t, partId))) return { shows: false, fields: null };
  const blank = (s: string) => ' '.repeat(s.length);
  const markup = source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (all: string) => blank(all));
  const names: SourceName[] = [{ name: list, from: -1, to: source.length, traced: true }];
  /** Each name's value, as written, and where it is read: traced once it mentions a traced name. */
  const values: Array<{ to: SourceName; text: string; at: number }> = [];
  for (const [, , script] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    // The list under another name (`items: rows = []`).
    for (const m of script.matchAll(new RegExp(`(?<=[{,]\\s*)${list.replace(/\$/g, '\\$')}\\s*:\\s*([A-Za-z_$][\\w$]*)(?=\\s*[=,}])`, 'g')))
      names.push({ name: m[1], from: -1, to: source.length, traced: true });
    for (const m of script.matchAll(
      /(?<![\w$.])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::(?:(?!\n\s*(?:const|let|var|function|import|export)\b)[^=;])+)?=(?![=>])/g
    )) {
      const start = m.index + m[0].length;
      const to = { name: m[1], from: -1, to: source.length, traced: false };
      names.push(to);
      values.push({ to, text: script.slice(start, valueEnd(script, start)), at: -1 });
    }
  }
  const blocks: SourceBlock[] = [];
  const renders: Array<{ at: number; name: string; args: string[] }> = [];
  const open: SourceBlock[] = [];
  /** Where an item is read: each a field of one, or a snippet that reads one handed it. */
  const reads: Array<{ at: number; of: SourceName; field?: string }> = [];
  const takesField = (taken: string) => commaParts(taken).some((f) => fields.includes(/^\s*([\w$]*)/.exec(f)![1]));
  for (const m of markup.matchAll(/\{\s*(#each|#snippet|\/each|\/snippet|@const|@render)(?![\w$])/g)) {
    const end = expressionEnd(markup, m.index);
    const inner = markup.slice(m.index + m[0].length, end - 1).trim();
    const bind = (name: string, block: SourceBlock | undefined, from: number): SourceName => {
      const to = { name, from, to: block?.to ?? source.length, ...(block ? { block } : {}), traced: false };
      names.push(to);
      return to;
    };
    if (m[1][0] === '/') {
      const block = open.pop();
      if (block) for (const x of [block, ...names.filter((n) => n.block === block)]) x.to = m.index;
    } else if (m[1] === '#each' || m[1] === '#snippet') {
      const block: SourceBlock = { from: end, to: source.length, params: [], row: false };
      const each = m[1] === '#each' ? /^([\s\S]+?)\s+as\s+([\s\S]+)$/.exec(inner) : null;
      const snippet = m[1] === '#snippet' ? /^([A-Za-z_$][\w$]*)\s*(?:<[^(]*>)?\(([\s\S]*)\)$/.exec(inner) : null;
      blocks.push(block);
      open.push(block);
      if (each) {
        // Taken apart (`as { title, image }`), its names are the item's fields.
        const taken = each[2].startsWith('{') ? each[2].slice(1, expressionEnd(each[2], 0) - 1) : undefined;
        const name = /^[A-Za-z_$][\w$]*/.exec(each[2])?.[0];
        const to = bind(name ?? '', block, end);
        values.push({ to, text: each[1], at: m.index });
        if (taken !== undefined && takesField(taken)) reads.push({ at: end, of: to });
      } else if (snippet) {
        block.snippet = snippet[1];
        block.params = commaParts(snippet[2]).map((p) => bind(/^\s*([A-Za-z_$][\w$]*)/.exec(p)?.[1] ?? '', block, end));
      }
    } else if (m[1] === '@const') {
      const made = /^([A-Za-z_$][\w$]*|\{[^}]*\})\s*(?::[^=;]+)?=([\s\S]*)$/.exec(inner);
      if (made) {
        const to = bind(made[1], open.at(-1), end);
        values.push({ to, text: made[2], at: m.index });
        if (made[1][0] === '{' && takesField(made[1].slice(1, -1))) reads.push({ at: end, of: to });
      }
    } else {
      const call = /^([A-Za-z_$][\w$]*)\s*(?:\?\.)?\(([\s\S]*)\)$/.exec(inner);
      if (call) renders.push({ at: m.index, name: call[1], args: commaParts(call[2]) });
    }
  }
  /** What `name` is at a place in the source: the nearest one around it. */
  const byName = new Map<string, SourceName[]>();
  for (const n of names) byName.set(n.name, [...(byName.get(n.name) ?? []), n]);
  const named = (name: string, at: number): SourceName | undefined =>
    byName
      .get(name)
      ?.filter((n) => at >= n.from && at < n.to)
      .sort((a, b) => b.from - a.from || Number(b.traced) - Number(a.traced))[0];
  const tracedIn = (text: string, at: number): SourceName | undefined => {
    for (const [word] of text.matchAll(IDENT)) {
      const n = named(word, at);
      if (n?.traced) return n;
    }
    return undefined;
  };
  for (let more = true; more;) {
    more = false;
    const trace = (n: SourceName | undefined, given: boolean | undefined) => {
      if (n && !n.traced) more = n.traced = true;
      if (n && given) n.given = true;
    };
    // Made into something else (`entries.map((e) => e.category)`), they are its labels; an item spread, or given its ID, is still one.
    for (const v of values)
      if (
        !v.to.traced &&
        (!/\.(?:map|flatMap)\s*\(/.test(v.text) || /\{\s*\.\.\.|[{,]\s*id\s*(?:[,}]|:\s*[\w$]+\.id\b)/.test(v.text)) &&
        tracedIn(v.text, v.at)
      )
        trace(v.to, tracedIn(v.text, v.at)!.given);
    for (const r of renders)
      r.args.forEach((arg, i) => {
        if (tracedIn(arg, r.at)) for (const b of blocks) if (b.snippet === r.name) trace(b.params[i], true);
      });
  }
  const field = new RegExp(
    `(?<![\\w$.])([A-Za-z_$][\\w$]*)(?:\\[[^\\]]*\\])?(?:\\??\\.(${fields.join('|')})(?![\\w$])|(?:\\?\\.)?\\[\\s*(['"])(${fields.join('|')})\\3\\s*\\])`,
    'g'
  );
  // Where an item (or a value made of one) is named in an expression other than by a field or its ID (`{summary}` of
  // `{@const summary = item.excerpt}`, `{...item}`): what it shows there can't be told.
  const bare: number[] = [];
  // Read in an expression alone: the same words in plain text are only words.
  for (let i = fields.length ? markup.indexOf('{') : -1; i >= 0;) {
    const end = expressionEnd(markup, i);
    const expr = markup.slice(i, end);
    const fieldAt = new Set<number>();
    for (const m of expr.matchAll(field)) {
      const of = named(m[1], i + m.index);
      if (of?.traced) reads.push({ at: i + m.index, of, field: m[2] ?? m[4] });
      fieldAt.add(m.index);
    }
    // Quoted words (a marked text's `'items.title'`) name nothing; a template's `${…}` still may.
    const code = expr.replace(/(['"])(?:\\.|(?!\1)[^\\])*\1/g, (q) => ' '.repeat(q.length));
    for (const m of code.matchAll(IDENT))
      if (
        !fieldAt.has(m.index) &&
        named(m[0], i + m.index)?.traced &&
        !/^\s*(?:\??\.\s*id(?![\w$])|(?:\?\.)?\[\s*(['"])id\1\s*\])/.test(expr.slice(m.index + m[0].length))
      )
        bare.push(i + m.index);
    i = markup.indexOf('{', end);
  }
  // A block drawn for an item: one that reads the item it is given, or hands it to a snippet that does.
  const handed = new Set<unknown>();
  for (let more = true; more;) {
    more = false;
    for (const b of blocks) {
      const inside = reads.filter((r) => r.of.traced && r.at >= b.from && r.at <= b.to);
      if (!b.row && inside.some((r) => r.of.block === b)) more = b.row = true;
      if (!b.takes && b.snippet && inside.some((r) => r.of.given)) more = b.takes = true;
    }
    for (const r of renders) {
      if (handed.has(r) || !blocks.some((b) => b.takes && b.snippet === r.name)) continue;
      const given = r.args.flatMap((arg) => tracedIn(arg, r.at) ?? []);
      if (!given.length) continue;
      handed.add(r);
      more = true;
      for (const of of given) reads.push({ at: r.at, of });
    }
  }
  // Where the markup shows items: each read, and each snippet drawn that shows some of its own accord (`{@render list()}`).
  // One that shows what it is handed shows them only where it is handed one, which is a read already.
  const shown = new Set(reads.filter((r) => r.of.traced).map((r) => r.at));
  const ownAccord = new Set(reads.filter((r) => r.of.traced && !r.of.given).map((r) => r.at));
  for (let size = -1; size !== ownAccord.size;) {
    size = ownAccord.size;
    for (const r of renders)
      if (blocks.some((b) => b.snippet === r.name && [...ownAccord].some((at) => at >= b.from && at < b.to))) {
        shown.add(r.at);
        ownAccord.add(r.at);
      }
  }
  const spans = tags.flatMap((tag, i) => (isPartTag(tag, partId) ? [{ from: tag.at, to: closeOf(tags, i) ?? tag.end }] : []));
  const inPart = (at: number) => spans.some((p) => at >= p.from && at < p.to);
  const shows = [...shown].some(inPart) || spans.some((p) => blocks.some((b) => b.row && p.from >= b.from && p.from < b.to));
  // Each place the part shows an item names a field, or the fields it shows can't be told.
  if (bare.some(inPart)) return { shows, fields: null };
  const read = new Set<string>();
  for (const at of [...shown].filter(inPart)) {
    const named = reads.filter((r) => r.at === at && r.of.traced && r.field);
    if (!named.length) return { shows, fields: null };
    for (const r of named) read.add(r.field!);
  }
  return { shows, fields: [...read] };
}

/**
 * The text properties a code component's marked part shows, read from its source alone, for the Inspector to offer
 * a field for when the part is not on the page (its text is empty and the code leaves it out). An element is the part
 * when it is written `data-so-part="id"` or takes its class (`so_o?.id`), and it shows a property when the same tag
 * carries `data-so-text={so_text?.('prop')}`. Only a whole property counts; a field of a list or object is not one
 * part's text. Empty when the source marks none.
 */
export function codePartTextProps(source: string, partId: string): string[] {
  return codePartTextPaths(source, partId).filter((path) => !path.includes('.'));
}
