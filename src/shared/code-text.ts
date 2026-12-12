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

export type CodeTextField = { rich: boolean; label: string; list?: ListProp & { id: string }; object?: ObjectProp & { id: string } };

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
  if (schema.type === 'string') return { rich: false, label: schema.label };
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
type MarkupTag = { at: number; end: number; name: string; text: string; closing: boolean; selfClosing: boolean };

/**
 * Every tag of a code component's source, in order, with comments left out; with `markupOnly`, also what its
 * `<script>` and `<style>` blocks hold, where text that looks like a tag is code or CSS.
 */
function markupTags(source: string, markupOnly = false): MarkupTag[] {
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
    if (!isPartTag(tag, partId) || tag.selfClosing || VOID_TAGS.has(tag.name)) return;
    // Where the element closes: the closing tag that balances it, counting the same name opened inside it.
    let depth = 1;
    for (let j = i + 1; j < tags.length; j++) {
      const t = tags[j];
      if (t.name !== tag.name) continue;
      if (t.closing) depth--;
      else if (!t.selfClosing) depth++;
      if (depth === 0) {
        ranges.push([tag.end, t.at]);
        return;
      }
    }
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
