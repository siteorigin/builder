/**
 * An entry's text as plain HTML for places outside the website that show it whole, such as a feed reader showing an
 * RSS item's full article (`<content:encoded>`, see ./rss): the same paragraphs, headings, quotes, lists, code, tables,
 * rules and pictures with captions the site's RichText component draws, without its classes, scripts or styles.
 *
 * Nothing is relative, since the reader is not on the website: a link to a page, entry, archive or document and a
 * picture's file are full addresses under the site's public URL (its base path included), and a link within the page
 * goes to that place on the entry's page. Links resolve as the website's do, so one to a draft or to something the
 * site no longer has keeps its words alone. Each picture is its original file, the copy every reader can show, with
 * its description and size. All text is escaped: nothing an author writes is read as HTML.
 */
import type { ProjectState } from '@shared/types';
import { linkRuns } from '@shared/richtext';
import { resolveRichText } from './index';

type Link = { href: string; rel?: string };
type Span = { text?: unknown; strong?: boolean; em?: boolean; code?: boolean; link?: Link };
type Image = { src?: unknown; alt?: unknown; width?: unknown; height?: unknown; decorative?: boolean } | null;
type Block = {
  type: string;
  spans?: Span[];
  items?: Span[][];
  depth?: number;
  start?: number;
  rows?: Span[][][];
  head?: boolean;
  image?: Image;
  caption?: string;
};
type ListNode = { type: string; start?: number; items: Array<{ spans: Span[]; children: ListNode[] }> };

/** Text as HTML shows it as written. */
const text = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
/** Text inside a double-quoted attribute. */
const attr = (s: string) => text(s).replace(/"/g, '&quot;');

/** Where a link the website resolved goes, as a full address read from `page`, the entry's own page. */
export function absoluteHref(href: string, base: string, page: string): string {
  if (href.startsWith('#')) return page + href;
  if (!href.startsWith('/') || href.startsWith('//')) return href;
  // A route's path may be in any script: it is escaped as the feed's own links are, its query and fragment kept as written.
  const cut = href.search(/[?#]/);
  const path = cut < 0 ? href : href.slice(0, cut);
  return base + encodeURI(path) + (cut < 0 ? '' : href.slice(cut));
}

/** A run of text with its marks, links and line breaks; a run ending with a line break shows the empty line after it. */
function inline(spans: Span[] | undefined, base: string, page: string): string {
  const list = Array.isArray(spans) ? spans : [];
  const marked = (s: Span) => {
    let html = text(s.text).replace(/\n/g, '<br>');
    if (s.code) html = `<code>${html}</code>`;
    if (s.em) html = `<em>${html}</em>`;
    if (s.strong) html = `<strong>${html}</strong>`;
    return html;
  };
  const out = linkRuns(list).map(({ link, spans: run }) => {
    const html = run.map(marked).join('');
    if (!link || typeof link.href !== 'string') return html;
    // A relationship the author declared (sponsored, nofollow) goes with the link wherever it is read.
    const rel = typeof link.rel === 'string' && link.rel ? ` rel="${attr(link.rel)}"` : '';
    return `<a href="${attr(absoluteHref(link.href, base, page))}"${rel}>${html}</a>`;
  });
  return out.join('') + (String(list.at(-1)?.text ?? '').endsWith('\n') ? '<br>' : '');
}

/** Each run of list blocks as one tree, as the site draws them: a deeper list belongs to the last item above it. */
function nest(blocks: Block[]): Array<Block | { type: 'list'; list: ListNode }> {
  const out: Array<Block | { type: 'list'; list: ListNode }> = [];
  let stack: ListNode[] = [];
  for (const b of blocks) {
    if (!Array.isArray(b.items)) {
      stack = [];
      out.push(b);
      continue;
    }
    const depth = Math.max(0, Math.min(Number(b.depth) || 0, stack.length));
    stack = stack.slice(0, depth + 1);
    let node = stack[depth];
    if (!node || node.type !== b.type || b.start !== undefined) {
      node = { type: b.type, items: [], ...(Number.isInteger(b.start) && b.start !== 1 ? { start: b.start } : {}) };
      if (depth === 0) out.push({ type: 'list', list: node });
      else {
        const above = stack[depth - 1];
        if (!above.items.length) above.items.push({ spans: [], children: [] });
        above.items[above.items.length - 1].children.push(node);
      }
      stack[depth] = node;
    }
    for (const it of b.items) node.items.push({ spans: it, children: [] });
  }
  return out;
}

function listHtml(node: ListNode, base: string, page: string): string {
  const tag = node.type === 'ol' ? 'ol' : 'ul';
  const items = node.items
    .map((it) => `<li>${inline(it.spans, base, page)}${it.children.map((c) => listHtml(c, base, page)).join('')}</li>`)
    .join('');
  return `<${tag}${tag === 'ol' && node.start !== undefined ? ` start="${node.start}"` : ''}>${items}</${tag}>`;
}

function figureHtml(image: Image, caption: string | undefined, base: string, page: string): string {
  // A picture the library no longer has shows a placeholder on the page; a reader is shown nothing for it.
  if (!image || typeof image.src !== 'string' || !image.src) return '';
  const alt = image.decorative ? '' : String(image.alt ?? '');
  const size = (['width', 'height'] as const).map((k) => (Number.isInteger(image[k]) ? ` ${k}="${image[k]}"` : '')).join('');
  const img = `<img src="${attr(absoluteHref(image.src, base, page))}" alt="${attr(alt)}"${size}>`;
  return `<figure>${img}${caption ? `<figcaption>${text(caption)}</figcaption>` : ''}</figure>`;
}

function tableHtml(b: Block, base: string, page: string): string {
  const rows = Array.isArray(b.rows) ? b.rows : [];
  const cells = (row: Span[][], tag: string) => row.map((c) => `<${tag}>${inline(c, base, page)}</${tag}>`).join('');
  const head = b.head && rows.length ? `<thead><tr>${cells(rows[0], 'th')}</tr></thead>` : '';
  const body = (b.head ? rows.slice(1) : rows).map((r) => `<tr>${cells(r, 'td')}</tr>`).join('');
  return `<table>${head}<tbody>${body}</tbody></table>`;
}

/**
 * An entry's text (its stored body) as HTML, its links and pictures resolved in `live` (the state without drafts) and
 * written as full addresses under `base`, the site's public URL, with `page` the entry's own full address. '' for text
 * with nothing in it.
 */
export function articleHtml(live: ProjectState, body: unknown, base: string, page: string): string {
  const blocks = resolveRichText(body, { state: live }) as unknown as Block[];
  return nest(blocks)
    .map((b) => {
      if (b.type === 'list') return listHtml((b as { list: ListNode }).list, base, page);
      const block = b as Block;
      switch (block.type) {
        case 'image':
          return figureHtml(block.image ?? null, block.caption, base, page);
        case 'h2':
        case 'h3':
        case 'h4':
        case 'blockquote':
          return `<${block.type}>${inline(block.spans, base, page)}</${block.type}>`;
        case 'pre': {
          const lang = (block as { lang?: unknown }).lang;
          const code = (block.spans ?? []).map((s) => text(s.text)).join('');
          return `<pre><code${typeof lang === 'string' ? ` class="language-${attr(lang)}"` : ''}>${code}</code></pre>`;
        }
        case 'hr':
          return '<hr>';
        case 'table':
          return tableHtml(block, base, page);
        default:
          return `<p>${inline(block.spans, base, page)}</p>`;
      }
    })
    .filter(Boolean)
    .join('\n');
}
