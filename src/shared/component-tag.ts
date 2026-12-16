/** Reading a component tag in a code component, for part selection and website checks. */
import type { ComponentDefinition } from './types';
import { codePartTags } from './code-text';

/**
 * Whether a code component's part is a link of its own: a component tag that is the part takes a `link`, whatever it
 * is (`<SoLink link={item.link} card="div">` around a card's picture), or may through a spread. A click inside it
 * reaches it as a step of its own (see layoutPart).
 */
export function codePartIsLink(def: ComponentDefinition, partId: string): boolean {
  if (def.kind !== 'code' || !def.source || partId === 'root' || !Object.hasOwn(def.parts, partId)) return false;
  return codePartTags(def.source, partId).some((tag) => {
    const name = /^<[A-Z][\w$]*/.exec(tag);
    if (!name) return false;
    // Attributes that can't be told (a spread) may pass one.
    const read = tagAttrs(tag, name[0].length);
    return !read || read.attrs.has('link');
  });
}

/** The end of a `{...}` expression that opens at `from` (just past its end), past nested braces, strings and comments; -1 if it never closes. */
export function braceEnd(s: string, from: number): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++;
    } else if (c === '/' && (s[i + 1] === '*' || s[i + 1] === '/')) {
      const end = s[i + 1] === '*' ? s.indexOf('*/', i + 2) + 1 : s.indexOf('\n', i);
      if (end <= 0) return -1;
      i = end;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** An attribute of a markup tag: a bare one, a plain string (`text`), or an expression (`expr`, a string with one in it too). */
export type TagAttr = { bare: true } | { text: string } | { expr: string };

/**
 * A tag's attributes, from just past its name, by name, with where the tag ends and whether it closes itself; null for
 * a spread, an attribute named twice, or a tag that never ends.
 */
export function tagAttrs(s: string, from: number): { attrs: Map<string, TagAttr>; end: number; selfClosing: boolean } | null {
  const attrs = new Map<string, TagAttr>();
  const set = (name: string, value: TagAttr) => !attrs.has(name) && !!attrs.set(name, value);
  let i = from;
  for (;;) {
    while (/\s/.test(s[i] ?? '')) i++;
    if (i >= s.length) return null;
    if (s[i] === '>') return { attrs, end: i + 1, selfClosing: false };
    if (s.startsWith('/>', i)) return { attrs, end: i + 2, selfClosing: true };
    if (s[i] === '{') {
      const end = braceEnd(s, i);
      if (end < 0) return null;
      const inner = s.slice(i + 1, end - 1).trim();
      // `{...rest}` can carry any attribute; `{image}` is `image={image}`.
      if (!/^[A-Za-z_$][\w$]*$/.test(inner) || !set(inner, { expr: inner })) return null;
      i = end;
      continue;
    }
    const name = s.slice(i).match(/^[^\s=/>{"']+/)?.[0];
    if (!name) return null;
    i += name.length;
    while (/\s/.test(s[i] ?? '')) i++;
    if (s[i] !== '=') {
      if (!set(name, { bare: true })) return null;
      continue;
    }
    i++;
    while (/\s/.test(s[i] ?? '')) i++;
    const q = s[i];
    if (q === '{') {
      const end = braceEnd(s, i);
      if (end < 0 || !set(name, { expr: s.slice(i + 1, end - 1) })) return null;
      i = end;
      continue;
    }
    // A quoted string (its expressions skipped whole, so a `>` or quote inside one ends nothing), or an unquoted one.
    const start = q === '"' || q === "'" ? i + 1 : i;
    let j = start;
    let dynamic = false;
    while (j < s.length && (start > i ? s[j] !== q : !/[\s>]/.test(s[j]) && !s.startsWith('/>', j))) {
      if (s[j] === '{') {
        dynamic = true;
        j = braceEnd(s, j);
        if (j < 0) return null;
      } else j++;
    }
    if (j >= s.length) return null;
    const text = s.slice(start, j);
    if (!set(name, dynamic ? { expr: `\`${text}\`` } : { text })) return null;
    i = start > i ? j + 1 : j;
  }
}
