/**
 * Markdown posts, as static site generators keep them: a file with optional frontmatter (YAML between `---` lines,
 * or TOML between `+++` lines) and a Markdown body. The body becomes HTML here and is read by the same HTML reader a
 * WordPress post is, so raw HTML inside Markdown is cleaned by the same rules.
 *
 * Only the common subset is read: headings, paragraphs, quotes, lists (task lists among them), code, tables, links,
 * pictures, bold, italic and strikethrough,
 * and in frontmatter plain values, quoted text, true/false, dates and lists of words (a list in brackets, and TOML's
 * text in triple quotes, over as many lines as they take). Anything else in frontmatter
 * (nested settings, anchors) is passed over; a value the import needs that it cannot read is reported.
 */
import { decodeEntities } from './html';

/** A frontmatter value: text, true/false, or a list of words. */
export type FrontValue = string | boolean | string[];

export interface Frontmatter {
  data: Record<string, FrontValue>;
  /** What could not be read, with where. */
  problems: string[];
  /** Keys given a value that could not be read: a post never takes a guess at what they meant. */
  unreadable: string[];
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

type Read = { data: Record<string, FrontValue>; problems: string[]; unreadable: string[] };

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
    const raw = m[2] ?? '';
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
      continue;
    }
    // An indented block after an empty value: a list of items, a block of text, or nested settings (not read).
    const block: string[] = [];
    // Only an empty value or a block marker (| or >) has lines of its own after it; any other line is read for itself.
    if (!list && (!raw.trim() || /^[|>][+-]?$/.test(raw.trim()))) while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1].trim() || /^- /.test(lines[i + 1]))) block.push(lines[++i]);
    while (block.length && !block[block.length - 1].trim()) block.pop();
    if (!raw.trim() && block.length) {
      if (block.every((l) => !l.trim() || /^\s*- /.test(l) || /^\s*-$/.test(l))) {
        const items = block.filter((l) => l.trim()).map((l) => scalar(l.replace(/^\s*-\s?/, '')));
        if (items.every((x) => typeof x === 'string')) data[key] = (items as string[]).filter(Boolean);
        else (problems.push(`line ${first + i}: ${key} holds a list that could not be read`), unreadable.add(key));
      } else unreadable.add(key);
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
  return { data, problems, unreadable: [...unreadable] };
}

function readToml(lines: string[], first: number): Read {
  const data: Record<string, FrontValue> = {};
  const problems: string[] = [];
  const unreadable = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    // A table: everything after it belongs to it, not to the post's own settings.
    if (line.startsWith('[')) break;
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
        neverClosed(name ?? namedIn(line) ?? 'a setting', kind, at, problems, unreadable);
        break;
      }
      i = span.end;
    }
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
  return { data, problems, unreadable: [...unreadable] };
}

/** A Markdown file's frontmatter, read, and its body. A file without frontmatter is all body. */
export function readFrontmatter(text: string): Frontmatter {
  const src = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n');
  const fence = /^(---|\+\+\+)[ \t]*\n/.exec(src);
  if (!fence) return { data: {}, problems: [], unreadable: [], body: src };
  const mark = fence[1];
  const lines = src.slice(fence[0].length).split('\n');
  const end = lines.findIndex((l) => l.trim() === mark || (mark === '---' && l.trim() === '...'));
  // Settings never closed can't be read, a draft setting among them included.
  if (end < 0) return { data: {}, problems: ['its frontmatter is never closed'], unreadable: ['draft', 'published'], body: src };
  const read = mark === '---' ? readYaml : readToml;
  return { ...read(lines.slice(0, end), 2), body: lines.slice(end + 1).join('\n') };
}

// ---------------------------------------------------------------------------
// Markdown body
// ---------------------------------------------------------------------------

/**
 * A link destination as Markdown means it: its escaped marks and character references read once, as CommonMark reads
 * them. An escaped mark is itself, never part of a reference (`&amp\;` stays as written).
 */
const destination = (s: string) =>
  s
    .split(/\\([!-/:-@[-`{-~])/)
    .map((part, i) => (i % 2 ? part : decodeEntities(part, true)))
    .join('');

const escapeHtml = (s: string) => s.replace(/&(?!#?[A-Za-z0-9]{1,32};)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Where `[label][ref]` and `[ref]` links go, by lowercased reference. */
type Refs = Map<string, string>;

/** The most text one paragraph's emphasis is looked for in: past this, its marks stay as written. */
const MAX_EMPHASIS_TEXT = 10_000;
/** The longest link destination read: anything longer is no address a post links to. */
const MAX_DESTINATION = 2100;
/** The most HTML one post's Markdown may become: references repeated many times cannot grow it past this. */
const MAX_HTML = 8 * 1024 * 1024;
const BLOCK_TAGS = /^<\/?(?:address|article|aside|blockquote|details|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|main|nav|ol|p|pre|script|section|style|table|ul|video|audio|object|embed|center|noscript)(?:[\s/>]|$)/i;

/** One run of inline Markdown as HTML. Raw HTML in it is passed on for the HTML reader to clean. */
export function inlineHtml(input: string, refs: Refs, depth = 0, budget = { left: MAX_HTML }): string {
  // The characters that mark kept runs below are never the post's own.
  const text = input.replace(/[\u0001\u0002]/g, '');
  const kept: string[] = [];
  // What references and marks add is counted against the post's whole budget, as it is made.
  const keep = (html: string) => {
    if ((budget.left -= html.length) < 0) throw new Error('its text is too long to read.');
    return `\u0001${kept.push(html) - 1}\u0002`;
  };
  // Where each "[" is balanced by its "]", found in one pass (an escaped bracket is neither).
  const closes = new Map<number, number>();
  const open: number[] = [];
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === '\\') k++;
    else if (ch === '[') open.push(k);
    else if (ch === ']' && open.length) closes.set(open.pop()!, k);
  }
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '\\' && i + 1 < n && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(text[i + 1])) {
      out += keep(escapeHtml(text[i + 1]));
      i += 2;
      continue;
    }
    if (c === '\\' && text[i + 1] === '\n') {
      out += keep('<br>');
      i += 2;
      continue;
    }
    if (c === '`') {
      const run = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(run, i + run.length);
      if (end > 0) {
        out += keep(`<code>${escapeHtml(text.slice(i + run.length, end).trim())}</code>`);
        i = end + run.length;
        continue;
      }
      out += run;
      i += run.length;
      continue;
    }
    if (c === '<') {
      const auto = /^<((?:https?|mailto):[^\s<>]+|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)>/i.exec(text.slice(i, i + 2100));
      if (auto) {
        const href = /^(https?|mailto):/i.test(auto[1]) ? auto[1] : `mailto:${auto[1]}`;
        out += keep(`<a href="${escapeAttr(href)}">${escapeHtml(auto[1])}</a>`);
        i += auto[0].length;
        continue;
      }
      // An attribute name never passes a "<", and a quoted value is bounded, so a run of unfinished tags is read once.
      const tag = /^(?:<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]{0,1000}"|'[^']{0,1000}'|[^\s"'=<>`]+))?)*\s*\/?>|<!--[\s\S]{0,4000}?-->)/.exec(text.slice(i, i + 4096));
      if (tag) {
        out += keep(tag[0]);
        i += tag[0].length;
        continue;
      }
    }
    if ((c === '!' && text[i + 1] === '[') || c === '[') {
      const link = readLink(text, c === '!' ? i + 1 : i, refs, closes);
      if (link) {
        const href = escapeAttr(destination(link.href));
        if (c === '!') out += keep(`<img src="${href}" alt="${escapeAttr(decodeEntities(link.label.replace(/[*_`\\]/g, ''), true))}">`);
        else out += keep(`<a href="${href}">${depth < 4 ? inlineHtml(link.label, refs, depth + 1, budget) : escapeHtml(link.label)}</a>`);
        i = link.end;
        continue;
      }
    }
    if (c === '\n') {
      // Two spaces at a line's end is a break; otherwise lines of a paragraph run on.
      out = out.replace(/ {2,}$/, () => keep('<br>'));
      out += '\n';
      i++;
      continue;
    }
    out += escapeHtml(c);
    i++;
  }
  if (out.length <= MAX_EMPHASIS_TEXT) out = emphasis(out);
  return out.replace(/\u0001(\d+)\u0002/g, (_m, k: string) => kept[Number(k)]);
}

/**
 * Bold, italic and strikethrough: `**` and `__` around words are bold, `*` and `_` italic, and `~~` struck through. An
 * underscore inside a word stays one.
 */
function emphasis(s: string): string {
  // Each mark is looked for within 1,000 characters of where it opens, so a paragraph of unclosed marks is read once.
  s = s
    .replace(/\*\*\*(?=\S)([^*]{0,1000}?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)((?:[^*]|\*(?!\*)){0,1000}?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![\w])__(?=\S)([^_]{0,1000}?\S)__(?![\w])/g, '<strong>$1</strong>')
    .replace(/\*(?=[^\s*])([^*]{0,1000}?[^\s*])\*/g, '<em>$1</em>')
    .replace(/\*(?=[^\s*])([^\s*])\*/g, '<em>$1</em>')
    .replace(/(?<![\w])_(?=\S)([^_]{0,1000}?\S)_(?![\w])/g, '<em>$1</em>');
  return strike(s);
}

/**
 * `~~` around words, as GFM strikes them through: a lone `~` inside stays one, and a run of three or more is no mark.
 * Bounded like the marks above, so a line of unclosed marks is read once.
 */
const STRIKE = /(?<!~)~~(?!~)([^\s~](?:(?:[^~]|~(?!~)){0,1000}?[^\s~])?)(?<!~)~~(?!~)/g;

/** Each strike in `s` (see STRIKE): one across bold or italic stays as written, and its `~~` may open the next one. */
function strike(s: string): string {
  const re = new RegExp(STRIKE.source, 'g');
  let out = '';
  let i = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (!balanced(m[1])) {
      re.lastIndex = m.index + 2;
      continue;
    }
    out += `${s.slice(i, m.index)}<del>${m[1]}</del>`;
    i = re.lastIndex;
  }
  return out + s.slice(i);
}

/** Whether the bold and italic marks read in `html` each close inside it: a strike across one (`**a ~~b** c~~`) is no strike. */
function balanced(html: string): boolean {
  const open: string[] = [];
  for (const [, slash, tag] of html.matchAll(/<(\/?)(strong|em)>/g)) {
    if (!slash) open.push(tag);
    else if (open.pop() !== tag) return false;
  }
  return open.length === 0;
}

/** `[label](href "title")`, `[label][ref]`, `[label][]` or `[ref]` at `at` (its "["), with where it ends. */
function readLink(text: string, at: number, refs: Refs, closes: Map<number, number>): { label: string; href: string; end: number } | null {
  // The label: up to the "]" that balances its "[", within a limit.
  const j = closes.get(at);
  if (j === undefined || j - at > 2000) return null;
  const label = text.slice(at + 1, j);
  const after = text.slice(j + 1, j + 1 + 2100);
  const inline = /^\(\s*(<[^<>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+("[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/.exec(after);
  if (inline) return { label, href: inline[1].replace(/^<|>$/g, ''), end: j + 1 + inline[0].length };
  const ref = /^\[([^\]]*)\]/.exec(after);
  const name = (ref && ref[1] ? ref[1] : label).trim().toLowerCase().replace(/\s+/g, ' ');
  const href = refs.get(name);
  if (href === undefined) return null;
  return { label, href, end: j + 1 + (ref ? ref[0].length : 0) };
}

interface ListItem {
  ordered: boolean;
  lines: string[];
}

/** What closes a fence opened by `run`: a line of the same character, at least as many of them, and nothing else. */
const fenceCloser = (run: string) => new RegExp(`^ {0,3}${run[0] === '`' ? '`' : '~'}{${run.length},}\\s*$`);

/** A Markdown body as HTML. `depth` limits quotes and lists inside each other; `inList` is inside a list's item. */
export function markdownToHtml(md: string, depth = 0, refs: Refs = new Map(), budget = { left: MAX_HTML }, inList = false): string {
  // A block of code keeps its tabs: only the lines read for their indentation have them as spaces.
  const raw = md.replace(/\r\n?/g, '\n').split('\n');
  const lines = raw.map((l) => l.replace(/\t/g, '    '));
  // Link reference definitions are read first, wherever they are outside code, and leave no text. A fence is closed
  // as the text below reads it: by a line of its character alone, at least as many.
  let inFence: string | null = null;
  for (let k = 0; k < lines.length; k++) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(lines[k]);
    if (inFence ? fenceCloser(inFence).test(lines[k]) : f) {
      inFence = inFence ? null : f![1];
      continue;
    }
    if (inFence) continue;
    const def = /^ {0,3}\[([^\]]{1,999})\]:\s*<?(\S+?)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.exec(lines[k]);
    if (def) {
      const name = def[1].trim().toLowerCase().replace(/\s+/g, ' ');
      if (!refs.has(name) && def[2].length <= MAX_DESTINATION) refs.set(name, def[2]);
      lines[k] = '';
    }
  }
  const out: string[] = [];
  // Only references grow the HTML past the Markdown it is made from: each inline run counts what it adds.
  const inline = (t: string) => inlineHtml(t, refs, 0, budget);
  let para: string[] = [];
  const endPara = () => {
    if (para.length) out.push(`<p>${inline(para.join('\n'))}</p>`);
    para = [];
  };
  const listItem = (line: string) => /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)(.*)$/.exec(line);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      endPara();
      i++;
      continue;
    }
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      endPara();
      const body: string[] = [];
      i++;
      const closer = fenceCloser(fence[1]);
      while (i < lines.length && !closer.test(lines[i])) body.push(raw[i++]);
      i++;
      out.push(`<pre>${escapeHtml(body.join('\n'))}</pre>`);
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line);
    if (heading) {
      endPara();
      out.push(`<h${heading[1].length}>${inline(heading[2] ?? '')}</h${heading[1].length}>`);
      i++;
      continue;
    }
    // A line of = or - under a paragraph makes it a heading.
    if (para.length && /^ {0,3}(=+|-+)\s*$/.test(line)) {
      const level = line.trim()[0] === '=' ? 1 : 2;
      out.push(`<h${level}>${inline(para.join('\n'))}</h${level}>`);
      para = [];
      i++;
      continue;
    }
    if (/^ {0,3}([-*_])( *\1){2,}\s*$/.test(line)) {
      endPara();
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      endPara();
      const quoted: string[] = [];
      while (i < lines.length && lines[i].trim() && (/^ {0,3}>/.test(lines[i]) || quoted.length)) quoted.push(lines[i++].replace(/^ {0,3}> ?/, ''));
      out.push(`<blockquote>${depth < 8 ? markdownToHtml(quoted.join('\n'), depth + 1, refs, budget, inList) : escapeHtml(quoted.join(' '))}</blockquote>`);
      continue;
    }
    if (BLOCK_TAGS.test(line.trim()) && !para.length) {
      // Raw HTML: passed on as it is, up to a blank line.
      const html: string[] = [];
      while (i < lines.length && lines[i].trim()) html.push(lines[i++]);
      out.push(html.join('\n'));
      continue;
    }
    const first = listItem(line);
    if (first && (!para.length || first[4].trim())) {
      endPara();
      const ordered = /\d/.test(first[2]);
      const indent = first[1].length;
      // Where the current item's words start: a line indented that far goes on in it.
      const wordsAt = (m: RegExpExecArray) => m[1].length + m[2].length + Math.min(m[3].length || 1, 4);
      let item0Width = wordsAt(first);
      const items: ListItem[] = [];
      let blank = false;
      while (i < lines.length) {
        const l = lines[i];
        const sibling = listItem(l);
        // A marker indented past this list's is an item of a list inside the item before it.
        const item = sibling && sibling[1].length <= indent ? sibling : null;
        if (item && /\d/.test(item[2]) === ordered) {
          items.push({ ordered, lines: [item[4]] });
          item0Width = wordsAt(item);
          blank = false;
        } else if (!l.trim()) {
          blank = true;
          items[items.length - 1].lines.push('');
        } else if (/^ {2,}/.test(l)) {
          // Less the indentation of the item's own words, so a list inside it keeps the depth of the lists inside that.
          items[items.length - 1].lines.push(l.replace(new RegExp(`^ {0,${Math.max(2, Math.min(item0Width, 4))}}`), ''));
          blank = false;
        } else if (!blank && !item) {
          // A lazy line: the item's paragraph goes on.
          items[items.length - 1].lines.push(l);
        } else break;
        i++;
      }
      // A list of tasks (`- [ ] task`, `- [x] done`), every item one, is a check list as post text reads one, and its
      // markers go. What follows a marker is still its item's words (`- [ ] ---` is a task, not a rule): a character
      // the inline reader removes stands in its place. A list inside a list joins the outer one, and keeps its markers.
      const TASK = /^\[([ xX])\](?: +|$)/;
      const tasks = !ordered && !inList && depth < 8 && items.every((it) => TASK.test(it.lines[0]));
      const done = items.map((it) => tasks && TASK.exec(it.lines[0])![1] !== ' ');
      if (tasks) for (const it of items) it.lines[0] = `\u0001${it.lines[0].replace(TASK, '')}`;
      const li = (it: ListItem) => {
        const inner = it.lines.join('\n').replace(/\n+$/, '');
        // An item of one paragraph holds its words; one with more holds blocks.
        if (depth >= 8) return escapeHtml(inner);
        // The item's first paragraph is its own words, as a tight list shows them.
        return markdownToHtml(inner, depth + 1, refs, budget, true).replace(/^<p>([\s\S]*?)<\/p>(?=\n|$)/, '$1');
      };
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}${tasks ? ' class="so-task-list"' : ''}>${items.map((it, k) => `<li${done[k] ? ' class="so-task-done"' : ''}>${li(it)}</li>`).join('')}</${tag}>`);
      continue;
    }
    // A table: a row of cells, then a line of dashes.
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      endPara();
      const rows: string[] = [line];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(lines[i++]);
      // Split at each pipe not escaped; `\|` is a pipe the cell holds, inside code too.
      const cells = (r: string, tag: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/(^|[^\\])\|$/, '$1')
          .split(/(?<!\\)\|/)
          .map((c) => `<${tag}>${inline(c.trim().replace(/\\\|/g, '|'))}</${tag}>`)
          .join('');
      out.push(`<table><thead><tr>${cells(rows[0], 'th')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${cells(r, 'td')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    // Indented four spaces, away from a paragraph: code, kept as written.
    if (!para.length && /^ {4,}\S/.test(line)) {
      const code: string[] = [];
      while (i < lines.length && (/^ {4,}/.test(lines[i]) || (!lines[i].trim() && /^ {4,}\S/.test(lines[i + 1] ?? '')))) code.push(lines[i++].slice(4));
      out.push(`<pre>${escapeHtml(code.join('\n'))}</pre>`);
      continue;
    }
    para.push(line.replace(/^ {1,3}/, ''));
    i++;
  }
  endPara();
  return out.join('\n');
}
