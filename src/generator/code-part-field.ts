/**
 * Which property a code component's marked part shows, and whether clearing it takes the part off the page, read from
 * the component's source: what the canvas needs to delete one part of a placed section (#3356). The markup is read
 * conservatively: anything it can't be sure of is a part that can't be removed, never one that leaves an empty element.
 */
import type { Binding, ComponentDefinition } from '@shared/types';
import { repeatedPartList } from '@shared/item-styles';
import { parseCodeTextPath } from '@shared/code-text';
import { codePartImage } from './checks';
import { braceEnd, tagAttrs, type TagAttr } from '@shared/component-tag';

/**
 * The field a part shows: a property (`{ $prop }`), an object property's field (`{ $prop, field }`) or a field of the
 * items it repeats over (`{ $item }`). `goes`: while the field is empty the code renders neither the part nor anything
 * put there instead, and the code reads the field nowhere else, so nothing else changes with it.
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
  const s = source;
  const make = (kind: Markup['kind'], name: string, raw: string, parent: Markup | null, attrs: Markup['attrs'] = null): Markup => {
    const m: Markup = { kind, name, attrs, raw, branches: false, parent, children: [] };
    parent?.children.push(m);
    return m;
  };
  const root = make('root', '', '', null);
  let at = root;
  for (let i = 0; i < s.length;) {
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
        make('text', 'expr', inner, at);
      } else if (close) {
        if (at.kind !== 'block' || at.name !== close[1]) return null;
        at = at.parent!;
      } else make('text', 'expr', inner, at);
      continue;
    }
    if (s[i] === '<') {
      // Told here, not ahead of the markup: a string in an expression may hold `<!--` or `<script`.
      const skip = /^<(?:!--|(script|style)\b)/.exec(s.slice(i, i + 10));
      if (skip) {
        const end = skip[1] ? new RegExp(`</${skip[1]}\\s*>`).exec(s.slice(i)) : /-->/.exec(s.slice(i));
        if (!end) return null;
        if (skip[1] === 'script') make('text', 'script', s.slice(s.indexOf('>', i) + 1, i + end.index), root);
        i += end.index + end[0].length;
        continue;
      }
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
    // `a && b || c` holds with c alone, and a choice (`a ? b : c`) is no list. A `/` may open a regular expression.
    else if (c === '/' || (c === ',' && !depth)) return [cond.trim()];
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
  if (def.kind !== 'code' || !def.source || partId === 'root' || !Object.hasOwn(def.parts, partId) || !/^[A-Za-z_$][\w$]*$/.test(partId))
    return null;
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
    const named =
      marked && ('text' in marked ? marked.text : 'expr' in marked ? /^\s*(['"`])([\w$]*)\1\s*$/.exec(marked.expr)?.[2] : undefined);
    return marked ? named === partId : hook.test(m.attrs ? (exprOf(m, 'class') ?? '') : m.raw);
  };
  // A marker worked out as the page runs may name any part.
  if (nodes.some((m) => m.kind === 'tag' && /\bdata-so-part=(?:\{(?!\s*(['"`])[\w$]*\1\s*\})|['"][^'"]*\{)/.test(m.raw))) return null;
  // A part's class taken any other way (`so_o?.['role']`, `so_o` handed on whole) may be on an element not told here.
  if (nodes.some((m) => m.kind !== 'root' && m.name !== 'script' && /\bso_o\b(?!\?\.[A-Za-z_$])/.test(m.raw))) return null;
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
    const marker = /^\s*so_text\?\.\(\s*(['"])([^'"]*)\1\s*(?:,\s*([A-Za-z_$][\w$]*)\.id\s*)?\)\s*$/.exec(
      exprOf(shows, 'data-so-text') ?? ''
    );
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
      const item = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\.${picture.$item.replace(/\$/g, '\\$')}(?![\\w$])`).exec(
        exprOf(tag, 'image') ?? ''
      )?.[1];
      if (!item) return null;
      names.set(tag, `${item}.${picture.$item}`);
    } else names.set(tag, picture.field === undefined ? picture.$prop : `${picture.$prop}.${picture.field}`);
    seen.set('image', picture);
  }
  if (seen.size !== 1) return null;
  const binding = [...seen.values()][0];
  const pictured = seen.has('image');
  // `has` is SiteOrigin Studio's own only where the code takes it from there, and gives the name to nothing else.
  const script = nodes
    .filter((m) => m.name === 'script')
    .map((m) => m.raw)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '$1');
  const given =
    /import\s*\{([^}]*)\}\s*from\s*(['"])(?:\.\.|#lib\/siteorigin)\/runtime\/util\.js\2/
      .exec(script)?.[1]
      .split(',')
      .some((n) => n.trim() === 'has') && !/\b(?:const|let|var|function)\s+has\b/.test(script);
  /** Whether a condition's part is the field having a value, as `names` has it. */
  const tests = (c: string, name: string) => {
    const asked = c.replace(/\?\./g, '.').replace(/\s+/g, '');
    // A picture or rich text with nothing in it is still a value: only `has` tells, or what it holds.
    if ((given && asked === `has(${name})`) || (pictured && asked === `${name}.src`)) return true;
    const schema = '$item' in binding ? (list ? def.properties[list] : undefined) : def.properties[binding.$prop];
    const leaf =
      schema?.type === 'list' && '$item' in binding
        ? schema.fields[binding.$item]
        : schema?.type === 'object' && '$prop' in binding && binding.field
          ? schema.fields[binding.field]
          : schema;
    return leaf?.type === 'string' && (asked === name || asked === `!!${name}` || asked === `${name}.trim()`);
  };
  /** The block the part alone is in, shown only while its field has a value. */
  const gate = (tag: Markup): Markup | null => {
    for (let m = tag; m.parent && m.parent.children.length === 1; m = m.parent) {
      const up = m.parent;
      if (up.kind === 'block' && up.name === 'if') {
        if (up.branches) return null;
        if (conjuncts(up.raw).some((c) => tests(c, names.get(tag)!))) return up;
        // A component may put more around what it is given than the part.
      } else if (up.kind !== 'tag' || COMPONENT.test(up.name)) return null;
    }
    return null;
  };
  const gates = tags.map(gate);
  if (gates.includes(null)) return { binding, goes: false };
  // One property of the whole section shown once per item goes from every item at once; a snippet may be rendered anywhere.
  if (tags.some((t) => inBlock(t, 'snippet').length) || (!('$item' in binding) && tags.some((t) => inBlock(t, 'each').length)))
    return { binding, goes: false };
  if ('$item' in binding && !tags.every((t) => ofItem(t, names.get(t)!.slice(0, names.get(t)!.indexOf('.')))))
    return { binding, goes: false };
  return {
    binding,
    goes: !readElsewhere(nodes, gates as Markup[], script, [...new Set(names.values())], '$item' in binding ? (list ?? null) : null)
  };
}

const COMPONENT = /^[A-Z]|[.:]/;
const escaped = (name: string) => name.replace(/\$/g, '\\$');

/** The blocks of one kind (`each`, `snippet`) a tag is in. */
function inBlock(tag: Markup, name: string): Markup[] {
  const around: Markup[] = [];
  for (let m = tag.parent; m; m = m.parent) if (m.kind === 'block' && m.name === name) around.push(m);
  return around;
}

/** Whether the part is drawn once per item, for the item it names: in one `{#each}` alone, by the class of that item's own part. */
function ofItem(tag: Markup, item: string): boolean {
  const around = inBlock(tag, 'each');
  if (around.length !== 1 || !new RegExp(`\\bas\\s+${escaped(item)}\\b(?!\\s*[:=])`).test(around[0].raw)) return false;
  return [...(exprOf(tag, 'class') ?? '').matchAll(/\bso_oi\?\.\[([^\]]*)\]/g)].every((m) => m[1].replace(/\s+/g, '') === `${item}.id`);
}

/**
 * Whether the code reads the field anywhere but in the part's own blocks: what else it shows, works out or decides
 * would change with the part. What only asks whether there is anything to show (`has(a) || has(b)`, named or not) may
 * decide a block around the part that holds nothing of its own.
 */
function readElsewhere(nodes: Markup[], gates: Markup[], script: string, names: string[], list: string | null): boolean {
  const inside = new Set(gates.flatMap(all));
  const at = script.indexOf('$props()');
  const from = script.lastIndexOf('let', at);
  if (at < 0 || from < 0 || script.indexOf('$props()', at + 1) >= 0) return true;
  // Each property by its own name: one taken by another name, or a name given to another property, is not told apart.
  const taken = script.slice(from, at);
  if (
    list === null &&
    names.some(
      (n) =>
        !new RegExp(`[{,]\\s*${escaped(n.split('.')[0])}\\s*[=,}]`).test(taken) ||
        new RegExp(`:\\s*${escaped(n.split('.')[0])}(?![\\w$])`).test(taken)
    )
  )
    return true;
  let rest = script.slice(0, from) + script.slice(at + '$props()'.length);
  const reads = (text: string) => {
    const t = text
      .replace(/\bso_oi?\?\.(?:\[[^\]]*\]\?\.)?[\w$]+/g, '')
      .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, (q) => (q.includes('{') ? q : "''"));
    // A key worked out as the page runs (`items[0][field]`) may be the field's.
    if (
      list !== null &&
      (/\]\s*(?:\?\.)?\[\s*[A-Za-z_$][\w$.]*\s*\]/.test(t) ||
        names.some((n) => new RegExp(`(?<![\\w$.])${escaped(n.split('.')[0])}\\s*(?:\\?\\.)?\\[`).test(t)))
    )
      return true;
    // `items[0]['role']` reads the field as `.role` does.
    if (names.some((n) => new RegExp(`\\[\\s*['"\`]${escaped(n.split('.').pop()!)}['"\`]\\s*\\]`).test(text))) return true;
    return names.some((name) => {
      const [top, field] = name.split('.').map(escaped);
      const bare = `(?<![\\w$]|(?<!\\.\\.)\\.)`;
      if (field === undefined) return new RegExp(`${bare}\\$?${top}(?![\\w$])`).test(t);
      // The object itself, handed on whole, or the field by any name an item goes by.
      if (list === null) return new RegExp(`${bare}${top}(?![\\w$])(?!\\s*\\??\\.\\s*(?!${field}(?![\\w$]))[\\w$])`).test(t);
      return (
        new RegExp(`(?<![\\w$])${field}(?![\\w$])`).test(t) ||
        new RegExp(`${bare}(?<!\\bas\\s+)${top}(?![\\w$])(?!\\s*\\??\\.|\\s*\\)?\\s*=>)`).test(t)
      );
    });
  };
  /** The names the script works out from presence alone, and those of them the field is asked about in. */
  const asking = new Map<string, Set<string>>();
  const derived = new Set<string>();
  /** Whether all it asks is whether some of what it names has a value. */
  const presence = (expr: string) =>
    !expr
      .replace(/\bhas\(\s*[\w$.?]+\s*\)/g, '')
      .replace(/[\w$]+/g, (n) => (asking.has(n) ? '' : n))
      .replace(/\|\||[()\s]/g, '');
  /** What a condition of presence alone asks about, by the properties' own names. */
  const asks = (expr: string) =>
    new Set([...expr.matchAll(/\bhas\(\s*([\w$.?]+)\s*\)|[\w$]+/g)].flatMap((m) => (m[1] ? [m[1]] : [...(asking.get(m[0]) ?? [])])));
  const readsAny = (text: string) => reads(text) || [...derived].some((d) => new RegExp(`(?<![\\w$.])${escaped(d)}(?![\\w$])`).test(text));
  for (const m of script.matchAll(/\bconst\s+([\w$]+)\s*=\s*\$derived\(([^;\n]*)\)\s*;?[ \t]*$/gm)) {
    if (!presence(m[2])) continue;
    asking.set(m[1], asks(m[2]));
    if (!readsAny(m[2])) continue;
    derived.add(m[1]);
    rest = rest.replace(m[0], '');
  }
  if (readsAny(rest)) return true;
  /**
   * Whether a block shown while any of `asked` has a value holds nothing that shows without one of them: only tags
   * around blocks that each ask for one.
   */
  const holds = (m: Markup, asked: Set<string>): boolean =>
    m.children.every((c) => {
      if (inside.has(c)) return true;
      if (c.kind === 'tag') return !COMPONENT.test(c.name) && c.children.length > 0 && holds(c, asked);
      if (c.kind !== 'block' || c.branches) return false;
      if (c.name === 'each') return asked.has(/^([\w$]+)\s+as\b/.exec(c.raw)?.[1] ?? '');
      return c.name === 'if' && conjuncts(c.raw).some((q) => presence(q) && [...asks(q)].every((n) => asked.has(n)));
    });
  return nodes.some((m) => {
    if (inside.has(m) || m.name === 'script') return false;
    if (m.kind === 'block')
      return (
        readsAny(m.raw) &&
        !(m.name === 'if' && !m.branches && presence(m.raw) && gates.every((g) => all(m).includes(g)) && holds(m, asks(m.raw)))
      );
    if (m.kind === 'text') return m.name === 'expr' && readsAny(m.raw);
    if (m.kind !== 'tag') return false;
    if (!m.attrs) return readsAny(m.raw);
    // An element's accessible name may have what it says without the field written beside it (`has(a) ? a : 'Tabs'`).
    const named = (e: string) =>
      names.some((n) => ["'", 'undefined'].some((rest) => e.replace(/\s+/g, '').startsWith(`has(${n})?${n}:${rest}`)));
    // `class:badge` is `class:badge={badge}`.
    const exprs = [...m.attrs].flatMap(([name, a]) =>
      'expr' in a
        ? name === 'aria-label' && named(a.expr)
          ? []
          : [a.expr]
        : 'bare' in a && name.includes(':')
          ? [name.slice(name.indexOf(':') + 1)]
          : []
    );
    return (
      exprs.some(readsAny) ||
      (list !== null && COMPONENT.test(m.name) && exprs.some((e) => new RegExp(`(?<![\\w$.])${escaped(list)}(?![\\w$.])`).test(e)))
    );
  });
}
