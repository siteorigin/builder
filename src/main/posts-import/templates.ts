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
const HIGHLIGHT_OPEN = /^([ \t]*)(?:\{\{(?:<-?\s*highlight\b((?:"[^"\n]*"|`[^`\n]*`|[^"`\n])*?)\s*-?>|%-?\s*highlight\b((?:"[^"\n]*"|`[^`\n]*`|[^"`\n])*?)\s*-?%)\}\}|\{%-?\s*highlight\b([^%\n]*?)-?%\})/;
const HIGHLIGHT_CLOSE = /\{\{(?:<-?\s*\/\s*highlight\s*-?>|%-?\s*\/\s*highlight\s*-?%)\}\}|\{%-?\s*endhighlight\s*-?%\}/;

/** Read the template tags of a Markdown post's body. */
export function readTemplates(md: string): TemplateRead {
  const read: TemplateRead = { text: '', removed: [], embedLinks: 0, figureLinks: 0, figuresLeftOut: [] };
  const lines = md.split('\n');
  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) out.push(inlineTags(prose.join('\n'), read));
    prose = [];
  };
  let fence: { run: string; depth: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[2][0] === fence.run[0] && f[2].length >= fence.run.length && !f[3].trim() && quoteDepth(f[1]) === fence.depth) fence = null;
      continue;
    }
    // A backtick fence's info never holds a backtick.
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) {
      flush();
      fence = { run: f[2], depth: quoteDepth(f[1]) };
      out.push(line);
      continue;
    }
    const open = HIGHLIGHT_OPEN.exec(line);
    if (open) {
      const block = highlightBlock(lines, i, open);
      if (block) {
        flush();
        out.push(block.text);
        i = block.end;
        if (block.rest.trim()) lines[i--] = block.rest;
        continue;
      }
    }
    prose.push(line);
  }
  flush();
  read.text = out.join('\n');
  return read;
}

/**
 * A highlight pair opened on line `at` as a fenced block of code in its language, its code as written; null when it
 * never closes. What follows the closing tag on its line is `rest`.
 */
function highlightBlock(lines: string[], at: number, open: RegExpExecArray): { text: string; end: number; rest: string } | null {
  const lang = /^\s*["'`]?([A-Za-z0-9_+#.-]{1,40})/.exec(open[2] ?? open[3] ?? open[4] ?? '')?.[1] ?? '';
  const code: string[] = [];
  const after = lines[at].slice(open[0].length);
  for (let k = at; k < lines.length; k++) {
    const line = k === at ? after : lines[k];
    const close = HIGHLIGHT_CLOSE.exec(line);
    const words = close ? line.slice(0, close.index) : line;
    // The line break after the opening tag, and the one before the closing tag, are no part of the code.
    // The code's own `&` stays one: the HTML it becomes reads a character reference in code as the character.
    if (k > at ? !close || words.trim() : words.trim()) code.push(words.replace(/&/g, '&amp;'));
    if (!close) continue;
    const longest = Math.max(2, ...code.map((l) => Math.max(0, ...(l.match(/`+/g) ?? []).map((r) => r.length))));
    const mark = '`'.repeat(longest + 1);
    const indent = open[1];
    return { text: [`${indent}${mark}${lang}`, ...code, `${indent}${mark}`].join('\n'), end: k, rest: line.slice(close.index + close[0].length) };
  }
  return null;
}

/** Placeholders for text kept as written: never the post's own characters. */
const KEEP = /\u0004(\d+)\u0004/g;

/** The tags of a run of prose lines. */
function inlineTags(text: string, read: TemplateRead): string {
  if (!/\{[{%]/.test(text)) return text;
  const kept: string[] = [];
  const keep = (s: string) => `\u0004${kept.push(s) - 1}\u0004`;
  let t = text.replace(/\u0004/g, '');
  // Code spans, within a paragraph, show their tags as written.
  t = t.replace(/(?<!`)(`+)(?!`)((?:(?!\n[ \t]*\n)[\s\S]){1,2000}?)(?<!`)\1(?!`)/g, (m) => keep(m));
  // Liquid's raw text is the post's words as written; a comment is no part of them.
  t = t.replace(/\{%-?\s*raw\s*-?%\}([\s\S]{0,20000}?)\{%-?\s*endraw\s*-?%\}/g, (_m, inner: string) => keep(inner));
  t = t.replace(/\{%-?\s*comment\s*-?%\}[\s\S]{0,20000}?\{%-?\s*endcomment\s*-?%\}/g, '');
  t = t.replace(/\{%-?\s*#[^%]{0,2000}?-?%\}/g, '');
  // Hugo's comments, and its escaped shortcodes, shown as the shortcode they write (`&lt;` so it is never a tag).
  t = t.replace(/\{\{\/\*[\s\S]{0,4000}?\*\/\}\}/g, '');
  t = t.replace(/\{\{([<%])\/\*([\s\S]{0,4000}?)\*\/([>%])\}\}/g, (_m, a: string, inner: string, b: string) => keep(`{{${a === '<' ? '&lt;' : a}${inner}${b === '>' ? '&gt;' : b}}}`));
  let out = '';
  let i = 0;
  while (i < t.length) {
    const at = t.indexOf('{', i);
    if (at < 0) break;
    out += t.slice(i, at);
    const tag = readTag(t, at);
    if (!tag) {
      out += '{';
      i = at + 1;
      continue;
    }
    out += replaceTag(tag, t, at, read);
    i = tag.end;
  }
  out += t.slice(i);
  return out.replace(KEEP, (_m, k: string) => kept[Number(k)]);
}

interface Tag {
  kind: 'hugo' | 'liquid' | 'output';
  closing: boolean;
  name: string;
  args: string;
  end: number;
}

/** The tag opening at `at`: `{{< … >}}`, `{{% … %}}`, `{% … %}` or `{{ … }}`, quotes in it read as quotes. */
function readTag(t: string, at: number): Tag | null {
  const head = /^\{\{([<%])-?\s*|^\{%-?\s*|^\{\{-?\s*/.exec(t.slice(at, at + 8));
  if (!head) return null;
  const kind = head[1] ? 'hugo' : head[0].startsWith('{%') ? 'liquid' : 'output';
  const close = kind === 'hugo' ? `${head[1] === '<' ? '>' : '%'}}}` : kind === 'liquid' ? '%}' : '}}';
  const quotes = kind === 'hugo' ? '"`' : '"\'';
  let quote = '';
  const limit = Math.min(t.length, at + MAX_TAG);
  for (let j = at + head[0].length; j < limit; j++) {
    const c = t[j];
    if (quote) {
      if (c === '\\' && quote === '"') j++;
      else if (c === quote) quote = '';
      continue;
    }
    // Liquid's output is one line, and a tag never holds another's opening.
    if (kind === 'output' && (c === '\n' || c === '{')) return null;
    if (quotes.includes(c)) quote = c;
    else if (t.startsWith(close, j)) {
      let inner = t.slice(at + head[0].length, j).replace(/-$/, '').trim();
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
  const unquote = (v: string) => (/^"[\s\S]*"$/.test(v) ? v.slice(1, -1).replace(/\\(["\\])/g, '$1') : /^(`[\s\S]*`|'[\s\S]*')$/.test(v) ? v.slice(1, -1) : v);
  for (const m of args.matchAll(/([\w-]+)\s*[=:]\s*("(?:[^"\\]|\\.)*"|`[^`]*`|'[^']*'|[^\s,]+)|("(?:[^"\\]|\\.)*"|`[^`]*`|'[^']*'|[^\s,]+)/g)) {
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

/** Where a ref names a post: its file, as the folder's links to posts are read. */
function refTarget(tag: Tag): string | null {
  const { plain, named } = tagArgs(tag.args);
  let path = (named.get('path') ?? plain[0] ?? '').trim();
  if (!path || /\s|[<>()]/.test(path)) return null;
  if (tag.name === 'post_url') return /^[\w./-]+$/.test(path) ? `${path.split('/').pop()}.md` : null;
  const hash = path.indexOf('#');
  const section = hash < 0 ? '' : path.slice(hash);
  path = hash < 0 ? path : path.slice(0, hash);
  // A ref to a section of the post itself.
  if (!path) return section || null;
  path = path.replace(/\/+$/, '');
  if (!/\.[A-Za-z0-9]{1,10}$/.test(path)) path = `${path}.md`;
  return `${path}${section}`;
}

/** What tag `tag`, at `at` in `t`, becomes. */
function replaceTag(tag: Tag, t: string, at: number, read: TemplateRead): string {
  if (tag.kind === 'output') {
    const v = tag.args;
    // The site's own address before a path is the site's root: the path alone says where it goes.
    if (/^site\.(baseurl|url)$/.test(v)) return '';
    const url = /^(["'])([^"']*)\1\s*\|\s*(?:relative_url|absolute_url)$/.exec(v);
    if (url) return url[2];
    // A variable of the generator's: no post of its own holds its value. Any other braces are the post's words.
    if (/^(site|page|layout|include|paginator|jekyll|post|collection)\.[\w.[\]'"-]*(\s*\|[\s\S]*)?$/.test(v)) {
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
    if ((tag.kind === 'hugo' && (tag.name === 'ref' || tag.name === 'relref')) || (tag.kind === 'liquid' && (tag.name === 'link' || tag.name === 'post_url'))) {
      const target = refTarget(tag);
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
  const caption = [named.get('title'), named.get('caption')].map((s) => s?.trim()).filter(Boolean).join(' — ');
  if (named.get('link')) read.figureLinks++;
  const lineStart = t.lastIndexOf('\n', at - 1) + 1;
  const lineEnd = t.indexOf('\n', tag.end);
  const alone = !t.slice(lineStart, at).trim() && !t.slice(tag.end, lineEnd < 0 ? t.length : lineEnd).trim() && at === lineStart;
  if (alone) return `\n<figure><img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}">${caption ? `<figcaption>${escapeText(caption)}</figcaption>` : ''}</figure>\n`;
  if (read.figuresLeftOut.length < MAX_NAMED) read.figuresLeftOut.push(src);
  return escapeText([alt.trim(), caption].filter(Boolean).join(' — '));
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What reading a post's template tags left out or changed, as the import's report says it. */
export function templateNotes(read: TemplateRead): string[] {
  const out: string[] = [];
  const { removed, figuresLeftOut: left, figureLinks } = read;
  if (removed.length) out.push(`Removed the template ${plural(removed.length, 'tag', 'tags')} ${removed.join(', ')}: the site’s generator filled ${plural(removed.length, 'it', 'them')} in, and an imported post can’t.`);
  if (left.length) out.push(`Left out the ${plural(left.length, 'picture', 'pictures')} ${left.map((s) => `“${s.length > 200 ? `${s.slice(0, 200)}…` : s}”`).join(', ')} of ${plural(left.length, 'a figure', 'figures')} inside a list, a quote, a table or a line of text, keeping ${plural(left.length, 'its', 'their')} words: a post’s picture is a block of its own.`);
  if (figureLinks) out.push(`Left out the link of ${figureLinks === 1 ? 'a figure' : `${figureLinks} figures`}: a post’s picture links nowhere.`);
  return out;
}
