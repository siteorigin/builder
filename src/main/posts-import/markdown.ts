/**
 * Markdown posts, as static site generators keep them: a file with optional frontmatter (YAML between `---` lines,
 * TOML between `+++` lines, a JSON object, or Eleventy's `---js`, read and never run) and a Markdown body. The body becomes HTML (`@shared/markdown-html`) and is read by the same HTML reader a
 * WordPress post is, so raw HTML inside Markdown is cleaned by the same rules.
 *
 * Only the common subset is read: headings, paragraphs, quotes, lists (task lists among them), code, tables, links,
 * pictures, bold, italic and strikethrough,
 * and in frontmatter plain values, quoted text, true/false, dates and lists of words (a list in brackets, and TOML's
 * text in triple quotes, over as many lines as they take). Anything else in frontmatter
 * (nested settings, anchors) is passed over; a value the import needs that it cannot read is reported.
 */

import { acorn } from '../lazy-packages';

/** A frontmatter value: text, true/false, or a list of words. */
export type FrontValue = string | boolean | string[];

export interface Frontmatter {
  data: Record<string, FrontValue>;
  /** What could not be read, with where. */
  problems: string[];
  /** Keys given a value that could not be read: a post never takes a guess at what they meant. */
  unreadable: string[];
  /** Keys among `unreadable` whose value is JavaScript worked out when it runs (`---js`), so said. */
  script?: string[];
  /** Settings passed over without a word said of them: nested ones and TOML's tables, each by its own name. */
  skipped?: string[];
  body: string;
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

function unquoteDouble(s: string): string {
  return s.replace(/\\([ \t]*\n[ \t\n]*|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_m, e: string) => {
    // A backslash ending a line (TOML) joins it to the next words.
    if (e.includes('\n')) return '';
    if (e[0] === 'u' || (e[0] === 'x' && e.length > 1)) return String.fromCharCode(parseInt(e.slice(1), 16));
    return ({ n: '\n', t: '\t', r: '', '0': '', '"': '"', '\\': '\\', '/': '/' } as Record<string, string>)[e] ?? e;
  });
}

/** One scalar as written after `key:` or `key =`: quoted text, or plain text with any trailing comment removed. */
function scalar(raw: string): string | boolean | null {
  // A standard tag says how to read what follows: `!!str true` is the word, never true; `!!bool true` is true.
  const tag = /^!!(\w+)\s+/.exec(raw.trim());
  const v = tag ? raw.trim().slice(tag[0].length) : raw.trim();
  // Any tag but !!bool says the value is not true or false, whatever its words.
  if (tag && tag[1] !== 'bool') {
    const t = scalar(v);
    return typeof t === 'boolean' ? v.replace(/\s+#.*$/, '').trim() : t;
  }
  if (!v) return '';
  if (v[0] === '"') {
    const m = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(v);
    return m ? unquoteDouble(m[1]) : null;
  }
  if (v[0] === "'") {
    const m = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(v);
    return m ? m[1].replace(/''/g, "'") : null;
  }
  // Anchors, aliases, tags and nested values are not read.
  if (/^[&*!{|>]/.test(v)) return null;
  const plain = v.replace(/\s+#.*$/, '').trim();
  if (/^(true|yes|on)$/i.test(plain)) return true;
  if (/^(false|no|off)$/i.test(plain)) return false;
  return plain;
}

/** A setting's name the import keeps. */
const TOML_NAME = /^(?:[A-Za-z_][\w-]*|"[^"]+"|'[^']+')$/;
/** A TOML line giving a value: its name, as TOML allows one (dotted, a number, empty quotes), and what follows the `=`. */
const TOML_SETTING = /^((?:[\w-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:\s*\.\s*(?:[\w-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*)\s*=\s*(.*)$/s;
/** A YAML line at the settings' own margin that gives a setting. */
const YAML_SETTING = /^[A-Za-z_][\w-]*\s*:(\s|$)/;

/** The line a value running over several lines ends on, and what it holds: null when that could not be read. */
type Span = { value: string | null; end: number };

/**
 * A value in brackets, `start` opening it on line `at`: put on one line, its comments gone. Brackets and `#` inside
 * quotes are words. Null when it is never closed, a setting met where an item should be among those cases: a later
 * bracket can't be trusted to be its own.
 */
function bracketed(lines: string[], at: number, start: string, toml: boolean): Span | null {
  const parts: string[] = [];
  // The brackets still open, innermost last.
  const open: string[] = [];
  let quote = '';
  // The last mark that was not space: a quote opens text only where an item can begin.
  let last = '';
  for (let k = at; k < lines.length; k++) {
    const s = (k === at ? start : lines[k]).trim();
    // A TOML inline table holds settings of its own; a list never does.
    if (k > at && !quote && (toml ? open.at(-1) === '[' && TOML_SETTING.test(s) : YAML_SETTING.test(lines[k]))) return null;
    let j = 0;
    for (; j < s.length; j++) {
      const c = s[j];
      if (quote) {
        if (c === '\\' && quote[0] === '"') j++;
        else if (!toml && quote === "'" && s.startsWith("''", j)) j++;
        else if (s.startsWith(quote, j)) {
          j += quote.length - 1;
          quote = '';
          last = c;
        }
        continue;
      }
      if (c === '#' && (toml || !j || /\s/.test(s[j - 1]))) break;
      if (/\s/.test(c)) continue;
      // A YAML tag or anchor comes before an item, which a quote may still open.
      if (!toml && (c === '!' || c === '&') && '[{,:'.includes(last)) {
        while (j + 1 < s.length && !/[\s,[\]{}]/.test(s[j + 1])) j++;
        continue;
      }
      // TOML has no plain words, so any quote of its opens text, a quoted name after a dot among them.
      if ((c === '"' || c === "'") && (toml || '[{,:'.includes(last))) {
        quote = toml && s.startsWith(c.repeat(3), j) ? c.repeat(3) : c;
        j += quote.length - 1;
        continue;
      }
      if (c === '[' || c === '{') open.push(c);
      else if (c === ']' || c === '}') {
        // A bracket closing the other kind: where the value ends can't be told.
        if (open.pop() !== (c === ']' ? '[' : '{')) return null;
        if (!open.length) {
          const rest = s.slice(j + 1).trim();
          parts.push(s.slice(0, j + 1), rest.startsWith('#') ? '' : rest);
          return { value: parts.filter(Boolean).join(' '), end: k };
        }
      }
      last = c;
    }
    parts.push(s.slice(0, j).trim());
    // In TOML only text in triple quotes goes on past its line.
    if (toml && quote.length === 1) quote = '';
  }
  return null;
}

/**
 * TOML text in triple quotes, `start` (opening with them) being what follows its setting on line `at`. A line break
 * right after the opening is not part of it, and up to two quotes before the closing three are. Null when never closed.
 */
function tripleQuoted(lines: string[], at: number, start: string): Span | null {
  const mark = start.slice(0, 3);
  const parts: string[] = [];
  for (let k = at; k < lines.length; k++) {
    const s = k === at ? start.slice(3) : lines[k];
    for (let j = 0; j < s.length; j++) {
      if (s[j] === '\\' && mark === '"""') j++;
      else if (s.startsWith(mark, j)) {
        let n = 3;
        while (n < 5 && s[j + n] === mark[0]) n++;
        parts.push(s.slice(0, j + n - 3));
        const rest = s.slice(j + n).trim();
        if (rest && !rest.startsWith('#')) return { value: null, end: k };
        const text = parts.join('\n').replace(/^\n/, '');
        return { value: mark === '"""' ? unquoteDouble(text) : text, end: k };
      }
    }
    parts.push(s);
  }
  return null;
}

/** A list in brackets, on one line: `[a, "b c", 'd']`. A list or table inside it is not read. */
function flowList(raw: string): string[] | null {
  const v = raw.trim();
  if (!v.startsWith('[') || !v.endsWith(']')) return null;
  const inner = v.slice(1, -1).trim();
  if (!inner) return [];
  const out: string[] = [];
  const re = /\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]*)\s*(,|$)/gy;
  let m: RegExpExecArray | null;
  while (re.lastIndex < inner.length && (m = re.exec(inner))) {
    const item = m[1].startsWith('[') ? null : scalar(m[1]);
    if (item === null || typeof item === 'boolean') return null;
    if (item) out.push(item);
    if (!m[2]) break;
  }
  return out;
}

type Read = { data: Record<string, FrontValue>; problems: string[]; unreadable: string[]; skipped?: string[] };

/** A setting's name as written: a double-quoted one with its escapes read (`"\u0064raft"` is draft). */
const keyName = (k: string) => (k.startsWith('"') ? unquoteDouble(k.slice(1, -1)) : k.replace(/^'|'$/g, '')).toLowerCase();

/** The setting a line that could not be read seems to name: never taken from it, and never guessed either. */
const namedIn = (line: string) => /^\s*(?:-\s+)?["']?([A-Za-z_][\w-]*)/.exec(line)?.[1]?.toLowerCase();

/**
 * A value opened and never closed: where the settings after it start can't be told, a draft setting among them
 * included, so none of them is read.
 */
function neverClosed(key: string, kind: 'list' | 'value', at: number, problems: string[], unreadable: Set<string>): void {
  problems.push(`line ${at}: ${key} holds a ${kind} that could not be read`);
  for (const k of [key, 'draft', 'published']) unreadable.add(k);
}

function readYaml(raw: string[], first: number): Read {
  const data: Record<string, FrontValue> = {};
  const problems: string[] = [];
  const unreadable = new Set<string>();
  const skipped = new Set<string>();
  // Settings indented as a whole are read from their own margin.
  const margin = raw.reduce((m, l) => (l.trim() && !/^\s*#/.test(l) ? Math.min(m, /^ */.exec(l)![0].length) : m), 1000);
  const lines = raw.map((l) => (l.slice(0, margin).trim() ? l : l.slice(margin)));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line) || /^\s/.test(line)) continue;
    const m = /^([A-Za-z_][\w-]*|"[^"]+"|'[^']+')\s*:(?:\s+(.*))?$/.exec(line.replace(/\s+$/, ''));
    if (!m) {
      problems.push(`line ${first + i}: “${line.slice(0, 40)}” is not a setting`);
      const k = namedIn(line);
      if (k) unreadable.add(k);
      continue;
    }
    const key = keyName(m[1]);
    const at = first + i;
    const raw = /^#/.test(m[2] ?? '') ? '' : (m[2] ?? '');
    // A list in brackets is read to where it closes, so none of its lines is taken for a setting. It may open on the
    // line after its name, as formatters wrap a long one.
    let from = i;
    if (!raw.trim()) {
      let next = i + 1;
      while (next < lines.length && (!lines[next].trim() || /^\s*#/.test(lines[next]))) next++;
      if (/^\s+\[/.test(lines[next] ?? '')) from = next;
    }
    const opening = (from === i ? raw : lines[from]).trim();
    let list: Span | null = null;
    if (opening.startsWith('[')) {
      list = bracketed(lines, from, opening, false);
      if (!list) {
        neverClosed(key, 'list', at, problems, unreadable);
        break;
      }
      i = list.end;
    }
    if (Object.hasOwn(data, key) || unreadable.has(key)) {
      problems.push(`line ${at}: ${key} is given twice`);
      unreadable.add(key);
      // Said of already, so not named again as left out.
      skipped.delete(key);
      continue;
    }
    // An indented block after an empty value: a list of items, a block of text, or nested settings (not read).
    const block: string[] = [];
    // Only an empty value or a block marker (| or >) has lines of its own after it; any other line is read for itself.
    if (!list && (!raw.trim() || /^[|>][+-]?$/.test(raw.trim())))
      while (
        i + 1 < lines.length &&
        (/^\s/.test(lines[i + 1]) || !lines[i + 1].trim() || /^- /.test(lines[i + 1]) || (!raw.trim() && /^#/.test(lines[i + 1])))
      )
        block.push(lines[++i]);
    while (block.length && (!block[block.length - 1].trim() || (!raw.trim() && /^\s*#/.test(block[block.length - 1])))) block.pop();
    if (!raw.trim() && block.length) {
      if (block.every((l) => !l.trim() || /^\s*#/.test(l) || /^\s*- /.test(l) || /^\s*-$/.test(l))) {
        const items = block.filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => scalar(l.replace(/^\s*-\s?/, '')));
        if (items.every((x) => typeof x === 'string')) data[key] = (items as string[]).filter(Boolean);
        else (problems.push(`line ${first + i}: ${key} holds a list that could not be read`), unreadable.add(key));
      } else (unreadable.add(key), skipped.add(key));
      // Nested settings: passed over, and named, so a setting the import reads is never taken from beside them.
      continue;
    }
    if (/^[|>][+-]?$/.test(raw.trim())) {
      // A block of text: its lines, folded (>) or kept (|).
      const text = block.map((l) => l.trim());
      data[key] = raw.trim()[0] === '>' ? text.join(' ').trim() : text.join('\n').trim();
      continue;
    }
    if (list) {
      const items = flowList(list.value ?? '');
      if (items) data[key] = items;
      else (problems.push(`line ${at}: ${key} holds a list that could not be read`), unreadable.add(key));
      continue;
    }
    const v = scalar(raw);
    if (v === null) (problems.push(`line ${first + i}: ${key} holds a value that could not be read`), unreadable.add(key));
    else data[key] = v;
  }
  return { data, problems, unreadable: [...unreadable], ...(skipped.size ? { skipped: [...skipped] } : {}) };
}

function readToml(lines: string[], first: number): Read {
  const data: Record<string, FrontValue> = {};
  const problems: string[] = [];
  const unreadable = new Set<string>();
  const skipped = new Set<string>();
  // Past a table's name, every setting is the table's, not the post's own, and is passed over with it.
  let table = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    // A table (`[params]`, `[params.social]`, `[[cascade]]`), named once by its first name.
    if (line.startsWith('[')) {
      const head = /^\[\[?\s*([\w-]+|"(?:[^"\\]|\\.)*"|'[^']*')/.exec(line);
      const name = head ? keyName(head[1]) : null;
      if (name) skipped.add(name);
      table = true;
      continue;
    }
    const at = first + i;
    const m = TOML_SETTING.exec(lines[i].trimStart());
    const name = m && TOML_NAME.test(m[1]) ? keyName(m[1]) : null;
    const raw = m?.[2] ?? '';
    // A value over several lines is read to where it closes (a dotted name's too, though it is not kept), so none of
    // its lines is taken for a setting or a table.
    // An inline table is read to its end the same way, and not kept.
    const kind = raw.startsWith('[') ? 'list' : /^(\{|"""|''')/.test(raw) ? 'value' : null;
    let span: Span | null = null;
    if (kind) {
      span = kind === 'list' || raw.startsWith('{') ? bracketed(lines, i, raw, true) : tripleQuoted(lines, i, raw);
      if (!span) {
        // Within a table it is the table's own, and nothing after it can be read as the post's.
        if (!table) neverClosed(name ?? namedIn(line) ?? 'a setting', kind, at, problems, unreadable);
        break;
      }
      i = span.end;
    }
    if (table) continue;
    if (name === null) {
      problems.push(`line ${at}: “${line.slice(0, 40)}” is not a setting`);
      const k = namedIn(line);
      if (k) unreadable.add(k);
      continue;
    }
    if (Object.hasOwn(data, name) || unreadable.has(name)) {
      problems.push(`line ${at}: ${name} is given twice`);
      unreadable.add(name);
      continue;
    }
    if (span) {
      const value = kind === 'list' ? flowList(span.value ?? '') : raw.startsWith('{') ? null : span.value;
      if (value !== null) data[name] = value;
      else (problems.push(`line ${at}: ${name} holds a ${kind} that could not be read`), unreadable.add(name));
      continue;
    }
    const v = /^(true|false)\b/.test(raw.trim()) ? raw.trim().startsWith('true') : scalar(raw);
    if (v === null) (problems.push(`line ${at}: ${name} holds a value that could not be read`), unreadable.add(name));
    else data[name] = v;
  }
  return { data, problems, unreadable: [...unreadable], ...(skipped.size ? { skipped: [...skipped] } : {}) };
}

/** Where the JSON object opening `src` closes, brackets inside its text aside; -1 when it never does. */
function jsonEnd(src: string): number {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && !--depth) return i + 1;
  }
  return -1;
}

/** JSON front matter, as Hugo and Eleventy take it: an object, its text and lists read as YAML's are, then the body. */
function readJson(json: string, body: string): Frontmatter {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    parsed = undefined;
  }
  // Settings that can't be read can't be trusted to say it is no draft.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { data: {}, problems: ['its JSON frontmatter could not be read'], unreadable: ['draft', 'published'], body };
  const data: Record<string, FrontValue> = {};
  const problems: string[] = [];
  const unreadable = new Set<string>();
  const skipped = new Set<string>();
  for (const [name, v] of Object.entries(parsed)) {
    const key = name.toLowerCase();
    if (Object.hasOwn(data, key) || unreadable.has(key)) {
      problems.push(`${key} is given twice`);
      unreadable.add(key);
      skipped.delete(key);
    } else if (typeof v === 'string' || typeof v === 'boolean') data[key] = v;
    else if (typeof v === 'number') data[key] = String(v);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) data[key] = (v as string[]).filter(Boolean);
    // A null gives nothing; nested settings are passed over, and named.
    else if (v !== null) (unreadable.add(key), skipped.add(key));
  }
  for (const key of unreadable) delete data[key];
  return { data, problems, unreadable: [...unreadable], ...(skipped.size ? { skipped: [...skipped] } : {}), body };
}

/** An Acorn syntax node, as far as reading settings needs one. */
type JsNode = { type: string; [k: string]: unknown };

/** What a JavaScript value is: a plain one read, nothing (null, undefined), settings within it, or worked out when it runs. */
type JsValue = { kind: 'plain'; value: FrontValue; date?: true } | { kind: 'none' } | { kind: 'nested' } | { kind: 'computed' };

/** `new Date("…")` with text, the language's own `Date` (`own`: the block's names, one of which may be `Date`). */
function jsNewDate(node: JsNode, own: Set<string>): string | undefined {
  const args = node.arguments as JsNode[] | undefined;
  const callee = node.callee as JsNode | undefined;
  if (node.type !== 'NewExpression' || callee?.type !== 'Identifier' || callee.name !== 'Date' || own.has('Date') || args?.length !== 1)
    return undefined;
  return jsText(args[0]);
}

/** Text a value gives as written, a template's without values put in it: undefined when it is no such text. */
function jsText(node: JsNode): string | undefined {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && !(node.expressions as JsNode[]).length) {
    const cooked = (node.quasis as { value: { cooked: string | null } }[])[0]?.value.cooked;
    return cooked ?? undefined;
  }
  return undefined;
}

/**
 * A value as written, read without running it: text, a number, true or false, a list of words, or a date given as
 * text (`new Date("2024-03-01")`). `own` are the block's own names: one naming `Date` or `undefined` means neither is
 * the language's.
 */
function jsValue(node: JsNode, own: Set<string>): JsValue {
  const text = jsText(node);
  if (text !== undefined) return { kind: 'plain', value: text };
  if (node.type === 'Literal') {
    if (typeof node.value === 'boolean') return { kind: 'plain', value: node.value };
    if (typeof node.value === 'number' && Number.isFinite(node.value)) return { kind: 'plain', value: String(node.value) };
    if (node.value === null && !('regex' in node) && !('bigint' in node)) return { kind: 'none' };
    return { kind: 'computed' };
  }
  if (node.type === 'Identifier' && node.name === 'undefined' && !own.has('undefined')) return { kind: 'none' };
  const arg = node.argument as JsNode | undefined;
  if (node.type === 'UnaryExpression' && node.operator === '-' && arg?.type === 'Literal' && typeof arg.value === 'number')
    return { kind: 'plain', value: String(-arg.value) };
  const day = jsNewDate(node, own);
  if (day !== undefined) {
    // Only a day as posts write one, the same day to JavaScript: `new Date("2099-02-30")` is March 2nd, and
    // `new Date("2024-01-01oops")` no date at all. A Date can be changed by code, which a text can't.
    const time = Date.parse(day);
    if (/^\d{4}-\d{2}-\d{2}/.test(day) && !Number.isNaN(time) && new Date(time).toISOString().startsWith(day.slice(0, 10)))
      return { kind: 'plain', value: day, date: true };
  }
  if (node.type === 'ArrayExpression') {
    const items = node.elements as (JsNode | null)[];
    const words = items.map((x) => (x ? jsText(x) : undefined));
    if (words.every((w) => w !== undefined)) return { kind: 'plain', value: (words as string[]).filter(Boolean) };
    // A list of other plain values is passed over as JSON's is; one worked out when it runs is not.
    return items.every((x) => x && x.type === 'Literal' && !('regex' in x)) ? { kind: 'nested' } : { kind: 'computed' };
  }
  if (node.type === 'ObjectExpression') return { kind: 'nested' };
  return { kind: 'computed' };
}

/** Code that does nothing while it is read: names, plain values and declarations of them. */
const JS_INERT = new Set([
  'Program',
  'VariableDeclaration',
  'ExportNamedDeclaration',
  'Identifier',
  'Literal',
  'TemplateElement',
  'ArrayExpression',
  'ObjectExpression',
  'EmptyStatement'
]);
/** A function only defined, which never runs while the settings are read. */
const JS_FUNCTION = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/**
 * Whether any code in the block runs as it is read: a call, a sum, reading inside a value (a getter may run), taking a
 * pattern apart, a class, an import, any statement but a declaration. Code that runs may change any setting it can
 * reach, so only what no code can change is sure. A function only defined runs nothing. Walked without recursion, so
 * no depth of code overflows the stack.
 */
function jsRuns(root: JsNode, own: Set<string>): boolean {
  const stack: unknown[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (const x of node) stack.push(x);
      continue;
    }
    const n = node as JsNode;
    // What a node holds that is no code of its own: a pattern's parts, a value already made (a RegExp).
    if (typeof n.type !== 'string' || JS_FUNCTION.has(n.type)) continue;
    // A date made from text runs nothing but the language's own Date.
    if (jsNewDate(n, own) !== undefined) continue;
    const inert =
      JS_INERT.has(n.type) ||
      (n.type === 'VariableDeclarator' && (n.id as JsNode).type === 'Identifier') ||
      (n.type === 'TemplateLiteral' && !(n.expressions as JsNode[]).length) ||
      (n.type === 'Property' && !n.computed) ||
      (n.type === 'UnaryExpression' && n.operator === '-' && (n.argument as JsNode).type === 'Literal');
    if (!inert) return true;
    // A method or getter is a function only defined; a setting's name is no code.
    for (const [k, v] of Object.entries(n))
      if (k !== 'loc' && !(n.type === 'Property' && k === 'key') && v && typeof v === 'object') stack.push(v);
  }
  return false;
}

/** The names a declaration's pattern gives (`const { draft, tags: [first] } = …`). */
function patternNames(pattern: JsNode): string[] {
  const out: string[] = [];
  const stack: (JsNode | null)[] = [pattern];
  while (stack.length) {
    const p = stack.pop();
    if (!p) continue;
    if (p.type === 'Identifier') out.push(p.name as string);
    else if (p.type === 'ObjectPattern')
      for (const q of p.properties as JsNode[]) stack.push(q.type === 'RestElement' ? (q.argument as JsNode) : (q.value as JsNode));
    else if (p.type === 'ArrayPattern') stack.push(...(p.elements as (JsNode | null)[]));
    else if (p.type === 'AssignmentPattern') stack.push(p.left as JsNode);
    else if (p.type === 'RestElement') stack.push(p.argument as JsNode);
  }
  return out;
}

/** The settings whose doubt keeps a post from being published: its draft setting and every date it may take. */
const JS_DECIDING = ['draft', 'published', 'date', 'pubdate', 'publishdate', 'published_at'];
/** Spaces, semicolons and comments: nothing. A line comment ends at any line break JavaScript knows. */
const JS_NOTHING = /^(?:[\s;]|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\/)*/;

/**
 * Eleventy's JavaScript front matter (`---js`), read without running any of it: an object literal, or (Eleventy 3)
 * top-level declarations, each giving a setting. Plain values are read as JSON's are; a value worked out when it runs
 * (a call, another name, a sum) is named as JavaScript the import can't read.
 *
 * An object literal's values are fixed once written. A declaration's are not: when any code runs as the block is read,
 * it could change a `let` or `var` setting, a list or a Date, or give a draft setting or a date never declared, so only
 * a `const` of plain text, a number or true/false stays sure.
 */
function readJs(src: string, body: string): Frontmatter {
  const unreadableJs: Frontmatter = {
    data: {},
    problems: ['its settings are JavaScript the import can’t read'],
    unreadable: ['draft', 'published'],
    script: ['draft', 'published'],
    body
  };
  const options = {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true
  } as const;
  /** A setting given: its name, its value (null: worked out when it runs), and whether code could give it another. */
  type Entry = { name: string; value: JsNode | null; fixed: boolean };
  type Read = { entries: Entry[]; other: boolean; own: Set<string>; root?: JsNode };
  /** An object literal's settings; null when the block is not one, whole. */
  const objectEntries = (): Read | null => {
    const at = JS_NOTHING.exec(src)![0].length;
    if (src[at] !== '{') return null;
    let node: JsNode;
    try {
      node = acorn().Parser.parseExpressionAt(src, at, options) as unknown as JsNode;
    } catch {
      return null;
    }
    // The value must be the whole block: `{ … }; draft = true` is more than an object.
    if (node.type !== 'ObjectExpression' || src.slice(node.end as number).replace(JS_NOTHING, '')) return null;
    let other = false;
    const entries: Entry[] = [];
    for (const p of node.properties as JsNode[]) {
      // A spread or a computed name can give any setting.
      if (p.type !== 'Property' || p.computed) other = true;
      else {
        const k = p.key as JsNode;
        // A method, a getter or a name standing for its value is worked out when it runs.
        const plain = p.kind === 'init' && !p.method && !p.shorthand;
        entries.push({
          name: k.type === 'Identifier' ? (k.name as string) : String(k.value),
          value: plain ? (p.value as JsNode) : null,
          fixed: true
        });
      }
    }
    // A spread or computed name may give again any setting written beside it.
    return { entries: other ? entries.map((e) => ({ ...e, fixed: false })) : entries, other, own: new Set() };
  };
  const declared = (): Read => {
    const root = acorn().Parser.parse(src, options) as unknown as JsNode;
    const entries: Entry[] = [];
    let other = false;
    const own = new Set<string>();
    for (let s of root.body as JsNode[]) {
      if (s.type === 'ExportNamedDeclaration' && s.declaration) s = s.declaration as JsNode;
      if (s.type === 'EmptyStatement') continue;
      if (s.type === 'ImportDeclaration') {
        // What another file gives is worked out when it runs.
        for (const sp of s.specifiers as JsNode[]) entries.push({ name: (sp.local as JsNode).name as string, value: null, fixed: true });
      } else if (s.type === 'VariableDeclaration') {
        for (const d of s.declarations as JsNode[]) {
          const id = d.id as JsNode;
          const fixed = s.kind === 'const';
          if (id.type === 'Identifier')
            entries.push({ name: id.name as string, value: (d.init as JsNode | null) ?? { type: 'Identifier', name: 'undefined' }, fixed });
          else for (const name of patternNames(id)) entries.push({ name, value: null, fixed });
        }
      } else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id) {
        // A function or class is a setting worked out when it runs; a class's static code runs as it is read.
        entries.push({ name: (s.id as JsNode).name as string, value: null, fixed: true });
        if (s.type === 'ClassDeclaration') other = true;
      } else other = true;
    }
    for (const e of entries) own.add(e.name);
    return { entries, other, own, root };
  };

  const data: Record<string, FrontValue> = {};
  const problems: string[] = [];
  const unreadable = new Set<string>();
  const computed = new Set<string>();
  const skipped = new Set<string>();
  try {
    const read = objectEntries() ?? declared();
    const runs = read.other || (read.root ? jsRuns(read.root, read.own) : false);
    const given = new Set<string>();
    /** Every setting named, and whether its value is sure: a null among them, which gives nothing until code gives it one. */
    const sure = new Map<string, boolean>();
    for (const { name, value: node, fixed } of read.entries) {
      const key = name.toLowerCase();
      const value: JsValue = node ? jsValue(node, read.own) : { kind: 'computed' };
      const unchanging = value.kind === 'none' || (value.kind === 'plain' && !Array.isArray(value.value) && !value.date);
      sure.set(key, (sure.get(key) ?? true) && (!runs || (fixed && unchanging)));
      // A null gives nothing, as in JSON: the same name given after it is no second value. Given after a value, it
      // takes that value away, so the name is given twice.
      if (value.kind === 'none' && !given.has(key)) continue;
      if (given.has(key)) {
        // JavaScript takes the last, which may be worked out when it runs: said so, as any value it can't read.
        problems.push(`${key} is given twice`);
        unreadable.add(key);
        computed.add(key);
        skipped.delete(key);
        continue;
      }
      given.add(key);
      if (value.kind === 'plain') data[key] = value.value;
      else if (value.kind === 'nested') (unreadable.add(key), skipped.add(key));
      else {
        problems.push(`its ${key} is set by JavaScript the import can’t read`);
        unreadable.add(key);
        computed.add(key);
      }
    }
    const unsure = [...sure].filter(([k, s]) => !s && !computed.has(k) && !skipped.has(k)).map(([k]) => k);
    if (runs) unsure.push(...JS_DECIDING.filter((k) => !sure.has(k)));
    if (unsure.length) {
      problems.push('it runs JavaScript that could change its settings');
      for (const k of unsure) (unreadable.add(k), computed.add(k));
    }
  } catch {
    // Code Acorn can't read, or too deep to walk.
    return unreadableJs;
  }
  for (const key of unreadable) delete data[key];
  return {
    data,
    problems,
    unreadable: [...unreadable],
    ...(computed.size ? { script: [...computed] } : {}),
    ...(skipped.size ? { skipped: [...skipped] } : {}),
    body
  };
}

/** A Markdown file's frontmatter, read, and its body. A file without frontmatter is all body. */
export function readFrontmatter(text: string): Frontmatter {
  const src = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n');
  // A JSON object's first name is quoted, with its colon: a body opening with a shortcode (`{{<`, `{%`), an MDX
  // comment or a quoted expression (`{"Welcome"}`) is not one.
  // Hugo passes over blank lines and spaces before it; indented four spaces or more, it is a block of code.
  const object = src.replace(/^(?:[ \t]*\n)* {0,3}/, '');
  if (/^\{\s*(?:\}|"(?:[^"\\\n]|\\.)*"\s*:)/.test(object)) {
    const end = jsonEnd(object);
    return end < 0 ? readJson(object, src) : readJson(object.slice(0, end), object.slice(end).replace(/^[ \t]*\n/, ''));
  }
  // Eleventy fences its JSON, naming it (`---json`) or not, and names its JavaScript (`---js`).
  const fence = /^(---(?:[ \t]*(json|js|javascript))?|\+\+\+)[ \t]*\n/.exec(src);
  if (!fence) return { data: {}, problems: [], unreadable: [], body: src };
  const named = fence[2] === 'json';
  const mark = fence[2] ? '---' : fence[1];
  const lines = src.slice(fence[0].length).split('\n');
  // JavaScript ends at the first line opening with `---`, as Eleventy reads it, the rest of that line being the post's
  // text: an indented `---`, or `...`, is code.
  const script = !!fence[2] && !named;
  const end = lines.findIndex((l) => (script ? l.startsWith('---') : l.trim() === mark || (mark === '---' && l.trim() === '...')));
  // Settings never closed can't be read, a draft setting among them included.
  if (end < 0) return { data: {}, problems: ['its frontmatter is never closed'], unreadable: ['draft', 'published'], body: src };
  const settings = lines.slice(0, end).join('\n');
  if (script) {
    const rest = lines[end].slice(3);
    return readJs(settings, (rest.trim() ? [rest, ...lines.slice(end + 1)] : lines.slice(end + 1)).join('\n'));
  }
  if (named || (mark === '---' && /^\s*\{[\s\S]*\}\s*$/.test(settings))) return readJson(settings, lines.slice(end + 1).join('\n'));
  const read = mark === '---' ? readYaml : readToml;
  return { ...read(lines.slice(0, end), 2), body: lines.slice(end + 1).join('\n') };
}
