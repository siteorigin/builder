/**
 * Which property a code component's marked part shows, and whether clearing it takes the part off the page, read from
 * the component's source: what the canvas needs to delete one part of a placed section (#3356). The markup is read
 * conservatively: anything it can't be sure of is a part that can't be removed, never one that leaves an empty element.
 */
import type { Binding, ComponentDefinition } from '@shared/types';
import { repeatedPartList } from '@shared/item-styles';
import { parseCodeTextPath } from '@shared/code-text';
import { braceEnd, codePartImage, tagAttrs, type TagAttr } from './checks';

/**
 * The field a part shows: a property (`{ $prop }`), an object property's field (`{ $prop, field }`) or a field of the
 * items it repeats over (`{ $item }`). `goes`: while the field is empty the code renders neither the part nor anything
 * put there instead, and nothing else depends on the field having a value.
 */
export interface CodePartField {
  binding: Exclude<Binding, { $entry: string }>;
  goes: boolean;
}

/** A tag, block or run of text of the markup, with what it holds. */
interface Markup {
  kind: 'root' | 'tag' | 'block' | 'text';
  /** A tag's name, or a block's (`if`, `each`, …). */
  name: string;
  /** A tag's attributes; null when they can't be told (a spread). */
  attrs: Map<string, TagAttr> | null;
  /** What is written in the tag or the block's opening. */
  raw: string;
  /** Whether a block has another branch (`{:else}`, `{:then}`). */
  branches: boolean;
  parent: Markup | null;
  children: Markup[];
}

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

/** The markup as a tree, its scripts, styles and comments left out; null when it can't be read. */
function readMarkup(source: string): Markup | null {
  const s = source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const make = (kind: Markup['kind'], name: string, raw: string, parent: Markup | null, attrs: Markup['attrs'] = null): Markup => {
    const m: Markup = { kind, name, attrs, raw, branches: false, parent, children: [] };
    parent?.children.push(m);
    return m;
  };
  const root = make('root', '', '', null);
  let at = root;
  for (let i = 0; i < s.length; ) {
    if (s[i] === '{') {
      const end = braceEnd(s, i);
      if (end < 0) return null;
      const inner = s.slice(i + 1, end - 1).trim();
      i = end;
      const open = /^#(\w+)/.exec(inner);
      const close = /^\/(\w+)/.exec(inner);
      if (open) at = make('block', open[1], inner.slice(open[0].length).trim(), at);
      else if (inner.startsWith(':')) {
        if (at.kind !== 'block') return null;
        at.branches = true;
      } else if (close) {
        if (at.kind !== 'block' || at.name !== close[1]) return null;
        at = at.parent!;
      } else make('text', '', inner, at);
      continue;
    }
    if (s[i] === '<') {
      const close = /^<\/([\w:.-]+)\s*>/.exec(s.slice(i, i + 120));
      if (close) {
        if (at.kind !== 'tag' || at.name !== close[1]) return null;
        at = at.parent!;
        i += close[0].length;
        continue;
      }
      const open = /^<([A-Za-z][\w:.-]*)/.exec(s.slice(i, i + 120));
      if (open) {
        const from = i + open[0].length;
        const read = tagAttrs(s, from);
        // A tag with a spread is still passed over: only what it carries can't be told.
        let end = read ? read.end : from;
        for (; !read && s[end] !== '>'; end++) {
          if (end >= s.length) return null;
          if (s[end] === '{') end = braceEnd(s, end) - 1;
          else if (s[end] === '"' || s[end] === "'") end = s.indexOf(s[end], end + 1);
          if (end < from) return null;
        }
        if (!read) end++;
        const tag = make('tag', open[1], s.slice(from, end), at, read?.attrs ?? null);
        if (!s.slice(from, end).endsWith('/>') && !VOID.test(open[1])) at = tag;
        i = end;
        continue;
      }
    }
    const next = s.slice(i + 1).search(/[<{]/);
    const end = next < 0 ? s.length : i + 1 + next;
    if (s.slice(i, end).trim()) make('text', '', s.slice(i, end), at);
    i = end;
  }
  return at === root ? root : null;
}

const all = (m: Markup): Markup[] => [m, ...m.children.flatMap(all)];

const exprOf = (m: Markup, name: string): string | null => {
  const a = m.attrs?.get(name);
  return a && 'expr' in a ? a.expr : null;
};

/** The parts of a condition that must all hold, or the whole of one that isn't such a list. */
function conjuncts(cond: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < cond.length; i++) {
    const c = cond[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < cond.length && cond[i] !== c; i++) if (cond[i] === '\\') i++;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    // `a && b || c` holds with c alone, and a choice (`a ? b : c`) is no list.
    else if (!depth && (cond.startsWith('||', i) || (c === '?' && cond[i + 1] !== '.' && cond[i - 1] !== '?'))) return [cond.trim()];
    else if (!depth && cond.startsWith('&&', i)) {
      out.push(cond.slice(from, i).trim());
      from = ++i + 1;
    }
  }
  return [...out, cond.slice(from).trim()];
}

/**
 * The field a code component's part shows (see CodePartField), or null when it shows none that can be told: a layout
 * part, one showing several, or markup that can't be read. The part's own element carries the text's marker
 * (`data-so-text`) or holds nothing but the element that does, or is the picture its `<SoImage>` shows. An element is
 * the part when the code marks it (`data-so-part`) or gives it the part's class (`so_o?.part`).
 */
export function codePartField(def: ComponentDefinition, partId: string): CodePartField | null {
  if (def.kind !== 'code' || !def.source || partId === 'root' || !Object.hasOwn(def.parts, partId) || !/^[A-Za-z_$][\w$]*$/.test(partId)) return null;
  const known = read.get(def);
  if (known?.source === def.source && known.parts.has(partId)) return known.parts.get(partId)!;
  const found = readPart(def, def.source, partId);
  if (known?.source === def.source) known.parts.set(partId, found);
  else read.set(def, { source: def.source, parts: new Map([[partId, found]]) });
  return found;
}
/** Read once per definition: menus and inspectors ask on every render. */
const read = new WeakMap<ComponentDefinition, { source: string; parts: Map<string, CodePartField | null> }>();

function readPart(def: ComponentDefinition, source: string, partId: string): CodePartField | null {
  const root = readMarkup(source);
  if (!root) return null;
  const hook = new RegExp(`\\bso_o\\?\\.${partId.replace(/\$/g, '\\$')}(?![\\w$])`);
  const nodes = all(root);
  const isPart = (m: Markup) => {
    const marked = m.attrs?.get('data-so-part');
    return marked ? 'text' in marked && marked.text === partId : hook.test(m.attrs ? (exprOf(m, 'class') ?? '') : m.raw);
  };
  const tags = nodes.filter((m) => m.kind === 'tag' && isPart(m));
  if (!tags.length || tags.some((t) => !t.attrs)) return null;
  const list = repeatedPartList(def, partId);
  const picture = codePartImage(def, partId);
  const seen = new Map<string, CodePartField['binding']>();
  /** The name each of the part's elements reads the field by: `eyebrow`, `primary.label`, `item.role`. */
  const names = new Map<Markup, string>();
  for (const tag of tags) {
    let shows = tag;
    while (!shows.attrs?.has('data-so-text') && shows.children.length === 1 && shows.children[0].kind === 'tag') shows = shows.children[0];
    const marker = /^\s*so_text\?\.\(\s*(['"])([^'"]*)\1\s*(?:,\s*([A-Za-z_$][\w$]*)\.id\s*)?\)\s*$/.exec(exprOf(shows, 'data-so-text') ?? '');
    const path = marker && parseCodeTextPath(marker[2]);
    if (path) {
      const item = marker![3];
      if (path.field !== undefined && def.properties[path.prop]?.type === 'list') {
        // One item's field: only a part the component declares once per item of that list says which item.
        if (!item || path.prop !== list) return null;
        seen.set(marker![2], { $item: path.field });
        names.set(tag, `${item}.${path.field}`);
      } else {
        if (item) return null;
        seen.set(marker![2], path.field === undefined ? { $prop: path.prop } : { $prop: path.prop, field: path.field });
        names.set(tag, marker![2]);
      }
      continue;
    }
    // codePartImage gives a picture only when one SoImage places the part.
    if (!picture || '$entry' in picture || shows !== tag || tag.name !== 'SoImage') return null;
    if ('$item' in picture) {
      const item = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\.${picture.$item.replace(/\$/g, '\\$')}(?![\\w$])`).exec(exprOf(tag, 'image') ?? '')?.[1];
      if (!item) return null;
      names.set(tag, `${item}.${picture.$item}`);
    } else names.set(tag, picture.field === undefined ? picture.$prop : `${picture.$prop}.${picture.field}`);
    seen.set('image', picture);
  }
  if (seen.size !== 1) return null;
  const binding = [...seen.values()][0];
  const pictured = seen.has('image');
  /** Whether a condition's part is the field having a value, as `names` has it. */
  const tests = (c: string, name: string) => {
    const read = c.replace(/\?\./g, '.').replace(/\s+/g, '');
    // A picture or rich text with nothing in it is still a value: only `has` tells, or what it holds.
    if (read === `has(${name})` || (pictured && read === `${name}.src`)) return true;
    const schema = '$item' in binding ? (list ? def.properties[list] : undefined) : def.properties[binding.$prop];
    const leaf = schema?.type === 'list' && '$item' in binding ? schema.fields[binding.$item] : schema?.type === 'object' && '$prop' in binding && binding.field ? schema.fields[binding.field] : schema;
    return leaf?.type === 'string' && (read === name || read === `!!${name}` || read === `${name}.trim()`);
  };
  /** The block the part alone is in, shown only while its field has a value. */
  const gate = (tag: Markup): Markup | null => {
    for (let m = tag; m.parent && m.parent.children.length === 1; m = m.parent) {
      const up = m.parent;
      if (up.kind === 'block' && up.name === 'if') {
        if (up.branches) return null;
        if (conjuncts(up.raw).some((c) => tests(c, names.get(tag)!))) return up;
      } else if (up.kind !== 'tag') return null;
    }
    return null;
  };
  const gates = new Set(tags.map(gate));
  // Something else shown only while the field has a value would go with the part.
  const shared = nodes.some((m) => m.kind === 'block' && m.name === 'if' && !gates.has(m) && ![...gates].some((g) => g && all(g).includes(m)) && [...new Set(names.values())].some((name) => conjuncts(m.raw).some((c) => tests(c, name))));
  return { binding, goes: !gates.has(null) && !shared };
}
