/**
 * Markdown as HTML: the common subset posts are written in (headings, paragraphs, quotes, lists, task lists, code,
 * tables, links, pictures, bold, italic and strikethrough), for the post import and for Markdown pasted into the
 * writer. Raw HTML in it is passed on for the HTML reader to clean.
 */
import { decodeEntities } from './html-entities';
import { codeLang } from './richtext';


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
/**
 * How much HTML is left to make, shared by every run of one body; `literalHtml` keeps tags written in the Markdown as
 * the words they are, as text pasted into the writer means them.
 */
type Budget = { left: number; literalHtml?: boolean };
const BLOCK_TAGS = /^<\/?(?:address|article|aside|blockquote|details|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|main|nav|ol|p|pre|script|section|style|table|ul|video|audio|object|embed|center|noscript)(?:[\s/>]|$)/i;

/** One run of inline Markdown as HTML. Raw HTML in it is passed on for the HTML reader to clean. */
export function inlineHtml(input: string, refs: Refs, depth = 0, budget: Budget = { left: MAX_HTML }): string {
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
      const tag = budget.literalHtml ? null : /^(?:<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]{0,1000}"|'[^']{0,1000}'|[^\s"'=<>`]+))?)*\s*\/?>|<!--[\s\S]{0,4000}?-->)/.exec(text.slice(i, i + 4096));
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

/**
 * A table's line of dashes under its first row: cells of dashes (a colon at either end), parted by pipes. Read cell by
 * cell, so a long line that is nearly one is read once.
 */
function isTableRule(line: string): boolean {
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.every((c) => /^:?-+:?$/.test(c.trim()));
}

interface ListItem {
  ordered: boolean;
  lines: string[];
}

/** What closes a fence opened by `run`: a line of the same character, at least as many of them, and nothing else. */
const fenceCloser = (run: string) => new RegExp(`^ {0,3}${run[0] === '`' ? '`' : '~'}{${run.length},}\\s*$`);

/** A Markdown body as HTML. `depth` limits quotes and lists inside each other; `inList` is inside a list's item. */
export function markdownToHtml(md: string, depth = 0, refs: Refs = new Map(), budget: Budget = { left: MAX_HTML }, inList = false): string {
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
      // The fence's language, its info string's first word, as the class highlighters read: the HTML reader keeps it.
      const lang = codeLang(line.slice(fence[0].length).trim().split(/\s+/)[0]);
      while (i < lines.length && !closer.test(lines[i])) body.push(raw[i++]);
      i++;
      out.push(lang ? `<pre><code class="language-${lang}">${escapeHtml(body.join('\n'))}</code></pre>` : `<pre>${escapeHtml(body.join('\n'))}</pre>`);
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
    if (!budget.literalHtml && BLOCK_TAGS.test(line.trim()) && !para.length) {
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
    if (line.includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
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

/**
 * The longest plain text read as Markdown when pasted (twice what a post holds): past this, or with a run of spaces
 * longer than any draft has, it goes in as written, so reading it never holds the writer up.
 */
const MAX_PASTED_MARKDOWN = 300_000;
// Any space but a line's end: a non-breaking one holds the readers up as long.
const LONG_SPACE = /[^\S\n]{200}/;
const LIST_LINE = /^ {0,12}(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
const TASK_LINE = /^ {0,12}[-*+][ \t]+\[[ xX]\][ \t]+\S/;
const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})/;
/**
 * Marks around words, each opening and closing on one line: bold, italic, code, a struck word, a link or picture and
 * an address in angle brackets. Marks touching a word or a dot are no marks (`snake_case`, `__init__.py`).
 */
const INLINE_MARKS = [
  /\*\*[^\s*](?:[^*\n]{0,1000}?[^\s*])?\*\*/,
  /(?<![\w.])__[^\s_](?:[^_\n]{0,1000}?[^\s_])?__(?!\w|\.\w)/,
  /(?<![*\w])\*[^\s*](?:[^*\n]{0,1000}?[^\s*])?\*(?![*\w])/,
  /(?<![\w.])_[^\s_](?:[^_\n]{0,1000}?[^\s_])?_(?!\w|\.\w)/,
  /`[^`\n]{1,1000}`/,
  /~~[^\s~](?:[^~\n]{0,1000}?[^\s~])?~~/,
  /\[[^\]\n]{1,200}\]\([^\s()]{1,2100}(?:[ \t]+"[^"\n]{0,200}")?\)/,
  /<(?:https?|mailto):[^\s<>]{1,2100}>/i
];

/**
 * Whether plain text is written in Markdown, as a draft copied from a Markdown editor is: a heading, a fenced block of
 * code, a table, a list of two items or more (or one task), a quote, a link's reference, or words marked bold, italic,
 * as code, struck or linked. Prose with a lone mark in it (`snake_case`, `5 * 3`, `>50%`, an address) is not.
 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text || text.length > MAX_PASTED_MARKDOWN || LONG_SPACE.test(text)) return false;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let fences = 0;
  let items = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_LINE.test(line) && ++fences >= 2) return true;
    if (/^ {0,3}#{1,6}[ \t]+\S/.test(line) || /^ {0,3}>[ \t]+\S/.test(line) || TASK_LINE.test(line)) return true;
    if (/^ {0,3}\[[^\]\n]{1,200}\]:[ \t]*\S/.test(line) || (i > 0 && lines[i - 1].trim() && /^ {0,3}={3,}[ \t]*$/.test(line))) return true;
    if (LIST_LINE.test(line) && ++items >= 2) return true;
    // Indented four spaces, a table is code's words.
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && !/^ {4}/.test(lines[i + 1]) && isTableRule(lines[i + 1])) return true;
  }
  // Escaped marks are the writer's own characters, never Markdown's, and a bare address's are the address's (one a
  // link goes to, or in angle brackets, is Markdown's).
  const words = text.replace(/\\[!-/:-@[-`{-~]/g, '').replace(/(?<!\w|\]\(|<)(?:https?:\/\/|www\.)[^\s<>`[\]]+/gi, ' ');
  return INLINE_MARKS.some((re) => re.test(words));
}

/**
 * Plain text pasted into the writer as the HTML its Markdown means, or '' when it is not Markdown (or more than can be
 * read). Tags written in it stay its words: HTML pasted as plain text is text.
 */
export function pastedMarkdownHtml(text: string): string {
  if (!looksLikeMarkdown(text)) return '';
  try {
    return markdownToHtml(text, 0, new Map(), { left: MAX_HTML, literalHtml: true });
  } catch {
    return '';
  }
}
