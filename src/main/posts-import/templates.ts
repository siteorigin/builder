/**
 * The template tags static site generators let a Markdown post hold (#2182): Hugo's shortcodes (`{{< figure … >}}`,
 * `{{% note %}}`) and Liquid's tags (`{% highlight js %}`, `{% include … %}`, `{{ site.baseurl }}`), as Jekyll and
 * Eleventy read them. They are read before the Markdown is, so none is left for it to take for HTML (`{{<figure …>}}`
 * would otherwise lose its picture and leave `{{}}` behind) or to show as written.
 *
 * Those with a plain equivalent become it: a figure its picture, a highlight its block of code, a ref its link, an
 * embedded video or gist a link to it. Every other tag is removed (the text a pair wraps stays) and named. Code shows
 * its tags as written: fenced blocks (in a list or a quote too) and code spans are left alone, as are `{% raw %}` and
 * Hugo's escaped shortcodes (`{{</*` … `*` + `/>}}`).
 */

export interface TemplateRead {
  text: string;
  /** Tags removed, each named once as written (`{{< youtube >}}`, `{% include %}`). */
  removed: string[];
  /** Embedded videos and posts kept as a link to them. */
  embedLinks: number;
  /** Figures whose link was left out: a post's picture links nowhere. */
  figureLinks: number;
  /** Pictures of figures inside a list, a quote, a table or a paragraph, left out as their words alone. */
  figuresLeftOut: string[];
}

const MAX_NAMED = 20;
/** The longest tag read as one: past it, an opening is left as written. */
const MAX_TAG = 4000;

/** What a line of code starts with, after any quote and list markers around it. */
const FENCE = /^((?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*)[ \t]*(`{3,}|~{3,})(.*)$/;
/** How many quotes a line's markers put it in: a fence closes only in the quote it opened in. */
const quoteDepth = (markers: string) => (markers.match(/>/g) ?? []).length;
const LIST_ITEM = /^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
/** A highlight pair's opening at a line's start, Hugo's or Liquid's, and each one's own closing. */
const HUGO_HIGHLIGHT = /^([ \t]*)\{\{([<%])-?\s*highlight\b((?:"[^"\n]*"|`[^`\n]*`|[^"`\n>%])*)([>%])\}\}/;
const LIQUID_HIGHLIGHT = /^([ \t]*)\{%-?\s*highlight\b([^%\n]*?)-?%\}/;
const HUGO_HIGHLIGHT_CLOSE = { '<': /\{\{<-?\s*\/\s*highlight\s*-?>\}\}/, '%': /\{\{%-?\s*\/\s*highlight\s*-?%\}\}/ };
const LIQUID_HIGHLIGHT_CLOSE = /\{%-?\s*endhighlight\s*-?%\}/;

/** A Liquid tag, never Hugo's `{{%`. */
const LIQUID_TAG = /(?:^|[^{])\{%-?\s*[a-z]/;

/**
 * Read the template tags of a Markdown post's body. `ref` finds the post a ref names: the address of its file from
 * the post's own folder, or null when no post has it.
 */
export function readTemplates(md: string, ref: (path: string) => string | null = () => null): TemplateRead {
  const read: TemplateRead = { text: '', removed: [], embedLinks: 0, figureLinks: 0, figuresLeftOut: [] };
  const lines = md.split('\n');
  // Code as written, and runs of prose lines, read once all are found.
  const out: Array<string | { prose: string }> = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) out.push({ prose: prose.join('\n') });
    prose = [];
  };
  let fence: { run: string; depth: number } | null = null;
  // Whether a block indented four spaces may start here (after a blank line, outside a list), and whether one has.
  let blank = true;
  let inList = false;
  let indented = false;
  // A highlight of each kind that found no closing: none after it will either.
  const unclosed = { '<': false, '%': false, liquid: false };
  // Whether the post uses Liquid: a highlight pair read as code counts, as do tags in its prose.
  let liquidSeen = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (fence) {
      // A fence in a quote ends with the quote, at a blank line.
      if (fence.depth && !/\S/.test(line)) fence = null;
      else {
        out.push(line);
        if (f && f[2][0] === fence.run[0] && f[2].length >= fence.run.length && !f[3].trim() && quoteDepth(f[1]) === fence.depth)
          fence = null;
        continue;
      }
    }
    if (!/\S/.test(line)) {
      blank = true;
      (indented ? out : prose).push(line);
      continue;
    }
    if (/^ {4}|^\t/.test(line) && (indented || (blank && !inList))) {
      flush();
      indented = true;
      blank = false;
      out.push(line);
      continue;
    }
    // A list goes on through its items' indented lines, and a line at the margin right after its words; one after a
    // blank line that is no item ends it.
    if (LIST_ITEM.test(line)) inList = true;
    else if (blank && !/^[ \t]/.test(line)) inList = false;
    indented = false;
    blank = false;
    // A backtick fence's info never holds a backtick.
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) {
      flush();
      fence = { run: f[2], depth: quoteDepth(f[1]) };
      out.push(line);
      continue;
    }
    let hugo = HUGO_HIGHLIGHT.exec(line);
    if (hugo && unclosed[hugo[2] as '<' | '%']) hugo = null;
    const liq = hugo || unclosed.liquid ? null : LIQUID_HIGHLIGHT.exec(line);
    const open = hugo ?? liq;
    if (open && (!hugo || (hugo[2] === '<') === (hugo[4] === '>'))) {
      const block = highlightBlock(
        lines,
        i,
        open,
        hugo ? HUGO_HIGHLIGHT_CLOSE[hugo[2] as '<' | '%'] : LIQUID_HIGHLIGHT_CLOSE,
        hugo ? hugo[3] : open[2]
      );
      if (block) {
        if (!hugo) liquidSeen = true;
        flush();
        out.push(block.text);
        i = block.end;
        if (/\S/.test(block.rest)) lines[i--] = block.rest;
        continue;
      }
      unclosed[hugo ? (hugo[2] as '<' | '%') : 'liquid'] = true;
    }
    prose.push(line);
  }
  flush();
  // A post that uses Liquid's tags outside its code is read by Liquid, so its `{{ name }}` is a value the site filled in.
  const liquid = liquidSeen || out.some((o) => typeof o !== 'string' && LIQUID_TAG.test(keepCode(o.prose, () => ' ')));
  read.text = out.map((o) => (typeof o === 'string' ? o : inlineTags(o.prose, read, liquid, ref))).join('\n');
  return read;
}

/**
 * A highlight pair opened on line `at` as a fenced block of code in its language, its code as written; null when it
 * never closes. What follows the closing tag on its line is `rest`.
 */
function highlightBlock(
  lines: string[],
  at: number,
  open: RegExpExecArray,
  closing: RegExp,
  args: string
): { text: string; end: number; rest: string } | null {
  const lang = /^\s*["'`]?([A-Za-z0-9_+#.-]{1,40})/.exec(args)?.[1] ?? '';
  const code: string[] = [];
  const after = lines[at].slice(open[0].length);
  let longest = 2;
  for (let k = at; k < lines.length; k++) {
    const line = k === at ? after : lines[k];
    const close = closing.exec(line);
    const words = close ? line.slice(0, close.index) : line;
    // The line break after the opening tag, and the one before the closing tag, are no part of the code.
    // The code's own `&` stays one: the HTML it becomes reads a character reference in code as the character.
    const some = /\S/.test(words);
    if (k > at ? !close || some : some) {
      code.push(words.replace(/&/g, '&amp;'));
      for (const run of words.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
    }
    if (!close) continue;
    const mark = '`'.repeat(longest + 1);
    const indent = open[1];
    return {
      text: [`${indent}${mark}${lang}`, ...code, `${indent}${mark}`].join('\n'),
      end: k,
      rest: line.slice(close.index + close[0].length)
    };
  }
  return null;
}

/** Placeholders for text kept as written: never the post's own characters. */
const KEEP = /\u0004(\d+)\u0004/g;

/** Each pair of `open` and `close` (both global) in `t`, given to `fn` by what is between them; once one never closes, none after it does either. */
function eachPair(t: string, open: RegExp, close: RegExp, fn: (inner: string, a: RegExpExecArray) => string): string {
  let out = '';
  let i = 0;
  for (;;) {
    open.lastIndex = i;
    const a = open.exec(t);
    if (!a) break;
    close.lastIndex = a.index + a[0].length;
    const b = close.exec(t);
    if (!b) break;
    out += t.slice(i, a.index) + fn(t.slice(a.index + a[0].length, b.index), a);
    i = b.index + b[0].length;
  }
  return out + t.slice(i);
}

/** Each code span of a paragraph, kept: a run of backticks to the next run as long, within the paragraph. */
function keepCode(t: string, keep: (s: string) => string): string {
  return t
    .split(/(\n[ \t]*\n)/)
    .map((part) => {
      if (!part.includes('`')) return part;
      const runs = [...part.matchAll(/`+/g)].map((m) => ({ at: m.index, len: m[0].length }));
      // The runs of each length, in order, and how far through them the search has gone.
      const byLen = new Map<number, number[]>();
      runs.forEach((r, k) => {
        const list = byLen.get(r.len);
        if (list) list.push(k);
        else byLen.set(r.len, [k]);
      });
      const seen = new Map<number, number>();
      let out = '';
      let last = 0;
      for (let k = 0; k < runs.length;) {
        const { at, len } = runs[k];
        const list = byLen.get(len)!;
        let p = seen.get(len) ?? 0;
        while (p < list.length && list[p] <= k) p++;
        seen.set(len, p);
        if (p >= list.length) {
          k++;
          continue;
        }
        const j = list[p];
        const end = runs[j].at + len;
        out += part.slice(last, at) + keep(part.slice(at, end));
        last = end;
        k = j + 1;
      }
      return out + part.slice(last);
    })
    .join('');
}

/** The tags of a run of prose lines. */
function inlineTags(text: string, read: TemplateRead, liquid: boolean, ref: (path: string) => string | null): string {
  if (!/\{[{%]/.test(text)) return text;
  const kept: string[] = [];
  const keep = (s: string) => `\u0004${kept.push(s) - 1}\u0004`;
  const restore = (s: string): string => s.replace(KEEP, (_m, k: string) => restore(kept[Number(k)]));
  let t = keepCode(text.replace(/\u0004/g, ''), keep);
  // Liquid's raw text is the post's words as written; a comment is no part of them.
  t = eachPair(t, /\{%-?\s*raw\s*-?%\}/g, /\{%-?\s*endraw\s*-?%\}/g, (inner) => keep(inner));
  t = eachPair(t, /\{%-?\s*comment\s*-?%\}/g, /\{%-?\s*endcomment\s*-?%\}/g, () => '');
  t = t.replace(/\{%-?\s*#[^%]{0,2000}?-?%\}/g, '');
  // Hugo's comments, and its escaped shortcodes, shown as the shortcode they write (its `<` escaped, so never a tag).
  t = eachPair(t, /\{\{\/\*/g, /\*\/\}\}/g, () => '');
  t = eachPair(t, /\{\{<\/\*/g, /\*\/>\}\}/g, (inner) => keep(`{{\\<${inner}>}}`));
  t = eachPair(t, /\{\{%\/\*/g, /\*\/%\}\}/g, (inner) => keep(`{{%${inner}%}}`));
  let out = '';
  let i = 0;
  while (i < t.length) {
    const at = t.indexOf('{', i);
    if (at < 0) break;
    out += t.slice(i, at);
    // An escaped brace is the post's own: Markdown shows it as written.
    const tag = t[at - 1] === '\\' ? null : readTag(t, at);
    if (!tag) {
      out += '{';
      i = at + 1;
      continue;
    }
    tag.args = restore(tag.args);
    out += replaceTag(tag, t, at, read, liquid, ref);
    i = tag.end;
  }
  out += t.slice(i);
  return restore(out);
}

interface Tag {
  kind: 'hugo' | 'liquid' | 'output';
  closing: boolean;
  name: string;
  args: string;
  end: number;
}

const BLANK = /\n[ \t]*\n/y;
/** Where a tag's opening is: a tag never holds another. */
const OPENING = /^\{\{[<%]|^\{%/;

/**
 * The tag opening at `at`: `{{< … >}}`, `{{% … %}}`, `{% … %}` or `{{ … }}`, quotes in it read as quotes. A tag never
 * holds another's opening or a blank line, so one left open is given up on there and the text after it is read.
 */
function readTag(t: string, at: number): Tag | null {
  const head = /^\{\{([<%])-?[ \t]*|^\{%-?[ \t]*|^\{\{-?[ \t]*/.exec(t.slice(at, at + 8));
  if (!head) return null;
  const kind = head[1] ? 'hugo' : head[0].startsWith('{%') ? 'liquid' : 'output';
  const close = kind === 'hugo' ? `${head[1] === '<' ? '>' : '%'}}}` : kind === 'liquid' ? '%}' : '}}';
  const quotes = kind === 'hugo' ? '"`' : '"\'';
  let quote = '';
  const limit = Math.min(t.length, at + MAX_TAG);
  for (let j = at + head[0].length; j < limit; j++) {
    const c = t[j];
    if (c === '\n') {
      BLANK.lastIndex = j;
      if (BLANK.test(t)) return null;
    }
    if (quote) {
      if (c === '\\' && quote === '"') j++;
      else if (c === quote) quote = '';
      continue;
    }
    // Liquid's output is one line.
    if (kind === 'output' && (c === '\n' || c === '{')) return null;
    if (c === '{' && OPENING.test(t.slice(j, j + 3))) return null;
    if (quotes.includes(c)) quote = c;
    else if (t.startsWith(close, j)) {
      let inner = t
        .slice(at + head[0].length, j)
        .replace(/-$/, '')
        .trim();
      if (kind === 'output') return { kind, closing: false, name: '', args: inner, end: j + close.length };
      const closing = kind === 'hugo' && inner.startsWith('/');
      if (closing) inner = inner.slice(1).trim();
      // A self-closing `/` is no part of the last argument.
      if (kind === 'hugo') inner = inner.replace(/\s*\/$/, '');
      const name = /^[A-Za-z_][\w-]*(?:\/[\w-]+)*/.exec(inner)?.[0];
      if (!name) return null;
      return { kind, closing, name: name.toLowerCase(), args: inner.slice(name.length).trim(), end: j + close.length };
    }
  }
  return null;
}

/** A tag's arguments, by name (`src="a.jpg"`) and in order (`"post.md"`), unquoted. */
function tagArgs(args: string): { named: Map<string, string>; plain: string[] } {
  const named = new Map<string, string>();
  const plain: string[] = [];
  const unquote = (v: string) =>
    /^"[\s\S]*"$/.test(v) ? v.slice(1, -1).replace(/\\(["\\])/g, '$1') : /^(`[\s\S]*`|'[\s\S]*')$/.test(v) ? v.slice(1, -1) : v;
  for (const m of args.matchAll(
    /([\w-]+)\s*[=:]\s*("(?:[^"\\]|\\.)*"|`[^`]*`|'[^']*'|[^\s,]+)|("(?:[^"\\]|\\.)*"|`[^`]*`|'[^']*'|[^\s,]+)/g
  )) {
    if (m[1]) named.set(m[1].toLowerCase(), unquote(m[2]));
    else plain.push(unquote(m[3]));
  }
  return { named, plain };
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function note(read: TemplateRead, tag: Tag): void {
  if (tag.kind === 'liquid' && /^(end\w*|else|elsif|when)$/.test(tag.name)) return;
  const name = tag.kind === 'hugo' ? `{{< ${tag.name} >}}` : tag.kind === 'liquid' ? `{% ${tag.name} %}` : `{{ ${tag.args} }}`;
  if (!read.removed.includes(name) && read.removed.length < MAX_NAMED) read.removed.push(name);
}

/** Embedded players Hugo and Jekyll's plugins name, as the address of what they show. */
function embedUrl(tag: Tag): string | null {
  const { named, plain } = tagArgs(tag.args);
  const id = (named.get('id') ?? plain[0] ?? '').trim();
  const ok = (s: string | undefined): s is string => !!s && /^[\w.-]{1,200}$/.test(s);
  switch (tag.name) {
    case 'youtube':
      return ok(id) ? `https://www.youtube.com/watch?v=${id}` : null;
    case 'vimeo':
      return ok(id) ? `https://vimeo.com/${id}` : null;
    case 'instagram':
      return ok(id) ? `https://www.instagram.com/p/${id}/` : null;
    case 'gist': {
      // Hugo: `gist user id`; Jekyll: `gist id` or `gist user/id`.
      if (tag.kind === 'hugo') return ok(plain[0]) && ok(plain[1]) ? `https://gist.github.com/${plain[0]}/${plain[1]}` : null;
      const parts = (plain[0] ?? '').split('/');
      return parts.length <= 2 && parts.every(ok) ? `https://gist.github.com/${parts.join('/')}` : null;
    }
    case 'tweet':
    case 'twitter': {
      const user = named.get('user');
      if (ok(user) && /^\d{1,30}$/.test(id)) return `https://x.com/${user}/status/${id}`;
      return /^\d{1,30}$/.test(id) ? `https://x.com/i/status/${id}` : null;
    }
  }
  return null;
}

/**
 * Where a ref names a post: its file, as the folder's links to posts are read. A generator finds a post a ref names
 * from wherever its files are kept, so `ref` says where that is from this post.
 */
function refTarget(tag: Tag, ref: (path: string) => string | null): string | null {
  const { plain, named } = tagArgs(tag.args);
  let path = (named.get('path') ?? plain[0] ?? '').trim();
  if (!path || /\s|[<>()]/.test(path)) return null;
  if (tag.name === 'post_url') {
    if (!/^[\w./-]+$/.test(path)) return null;
    const file = `${path.split('/').pop()}.md`;
    return ref(file) ?? file;
  }
  const hash = path.indexOf('#');
  const section = hash < 0 ? '' : path.slice(hash);
  path = hash < 0 ? path : path.slice(0, hash);
  // A ref to a section of the post itself.
  if (!path) return section || null;
  path = path.replace(/\/+$/, '');
  // A Hugo ref names a content file, its `.md` left off or not (`release.v2`); Liquid's link names any file, and only a
  // post's file is looked for among the posts: a page's address (`/help.html`) is the site's.
  const post = /\.(md|markdown)$/i.test(path);
  const file = post ? path : `${path}.md`;
  const found = post || tag.kind === 'hugo' ? ref(file) : null;
  return `${found ?? (/\.[A-Za-z0-9]{1,10}$/.test(path) ? path : file)}${section}`;
}

/** What tag `tag`, at `at` in `t`, becomes. */
function replaceTag(tag: Tag, t: string, at: number, read: TemplateRead, liquid: boolean, ref: (path: string) => string | null): string {
  if (tag.kind === 'output') {
    const v = tag.args;
    // The site's own address before a path is the site's root: the path alone says where it goes.
    if (/^site\.(baseurl|url)$/.test(v)) return '';
    // A site address made of a path (Jekyll's relative_url and absolute_url, Eleventy's url) is the path.
    const url = /^(["'])([^"']*)\1\s*\|\s*(?:relative_url|absolute_url|url)$/.exec(v);
    if (url) return url[2];
    // A variable of the generator's: no post of its own holds its value. In a post that uses no Liquid, other braces
    // are the post's words (Hugo shows `{{ .Params.x }}` in its content as written).
    const variable = /^[A-Za-z_][\w-]*(?:\.[\w-]+|\[[^\]\n]{0,200}\])*(?:\s*\|[\s\S]*)?$/.test(v);
    if (variable && (liquid || /^(site|page|layout|include|paginator|jekyll|post|collection)\./.test(v))) {
      note(read, tag);
      return '';
    }
    return t.slice(at, tag.end);
  }
  if (!tag.closing) {
    if (tag.name === 'figure' && tag.kind === 'hugo') {
      const fig = figure(tag, t, at, read);
      if (fig !== null) return fig;
    }
    if (
      (tag.kind === 'hugo' && (tag.name === 'ref' || tag.name === 'relref')) ||
      (tag.kind === 'liquid' && (tag.name === 'link' || tag.name === 'post_url'))
    ) {
      const target = refTarget(tag, ref);
      if (target) return target;
    }
    const url = embedUrl(tag);
    if (url) {
      read.embedLinks++;
      return `<${url}>`;
    }
  }
  note(read, tag);
  return '';
}

const LINE_END = /[ \t]*(?:\n|$)/y;

/**
 * A Hugo figure: on a line of its own, a figure with its caption (the title and caption together, as Hugo shows
 * them). A post's picture is a block of its own, so one inside a list, a quote, a table or a paragraph would break
 * what holds it: it is left out there, its words kept in its place, and named. Null when it names no picture.
 */
function figure(tag: Tag, t: string, at: number, read: TemplateRead): string | null {
  const { named } = tagArgs(tag.args);
  const src = named.get('src')?.trim();
  if (!src || /[<>\s]/.test(src)) return null;
  const alt = named.get('alt') ?? '';
  const caption = [named.get('title'), named.get('caption')]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(' — ');
  if (named.get('link')) read.figureLinks++;
  // On a line of its own, at the margin: an indented one may be a list item's.
  LINE_END.lastIndex = tag.end;
  const alone = (at === 0 || t[at - 1] === '\n') && LINE_END.test(t);
  if (alone)
    return `\n<figure><img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}">${caption ? `<figcaption>${escapeText(caption)}</figcaption>` : ''}</figure>\n`;
  if (read.figuresLeftOut.length < MAX_NAMED) read.figuresLeftOut.push(src);
  return escapeText([alt.trim(), caption].filter(Boolean).join(' — '));
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What reading a post's template tags left out or changed, as the import's report says it. */
export function templateNotes(read: TemplateRead): string[] {
  const out: string[] = [];
  const { removed, figuresLeftOut: left, figureLinks } = read;
  if (removed.length)
    out.push(
      `Removed the template ${plural(removed.length, 'tag', 'tags')} ${removed.join(', ')}: the site’s generator filled ${plural(removed.length, 'it', 'them')} in, and an imported post can’t.`
    );
  if (left.length)
    out.push(
      `Left out the ${plural(left.length, 'picture', 'pictures')} ${left.map((s) => `“${s.length > 200 ? `${s.slice(0, 200)}…` : s}”`).join(', ')} of ${plural(left.length, 'a figure', 'figures')} inside a list, a quote, a table or a line of text, keeping ${plural(left.length, 'its', 'their')} words: a post’s picture is a block of its own.`
    );
  if (figureLinks)
    out.push(`Left out the link of ${figureLinks === 1 ? 'a figure' : `${figureLinks} figures`}: a post’s picture links nowhere.`);
  return out;
}
