/**
 * One published web page, read by its address (#5395): a page of a site with no export of its own to import (one made
 * in Framer, Webflow or a hosted builder), fetched once by the main process and read here, in the import reader, as a
 * plain website's page is (static-site.ts): its title, its description, and its text from its `<main>` when it marks
 * one, else its `<body>` less its navigation, less what a browser never shows of it (a responsive design's other copies
 * included). It becomes one new draft page, which an import from the address it ends up at knows again (#5617). Its links go where they went, to the old site or another, its addresses read
 * from where the page was fetched (or its `<base href>`); its pictures are on the web, and are downloaded for the
 * review into its own folder (download.ts) before the import adds them to Assets. A page whose HTML holds no text and no
 * pictures, as one a script draws in the browser sends, is refused, with why: nothing on it is run.
 */
import type { LinkValue, RichText } from '@shared/types';
import { linkFromTarget, richTextToPlain, type RichPages } from '@shared/richtext';
import {
  displayOf,
  emptyReport,
  htmlToPlain,
  htmlToRichText,
  unseenOnPage,
  type Display,
  type HtmlImage,
  type HtmlReport
} from '@shared/html-reader';
import { downloadAddress, MediaTable } from './media';
import type { PictureLookup } from './pictures';
import { firstHeading, pageFiles, pageParts, pageStyles } from './static-site';
import { linkNotes, reportNotes } from './notes';
import type { ParsedSource, ReportProgress } from './source';

/** The most pictures one page brings: a page showing more is a gallery of another site, and the rest are named. */
export const MAX_PAGE_PICTURES = 60;

/** Where a published page's pictures are, as the review says it: on the web, downloaded for the import. */
export const PAGE_PLACE = 'the page';

/** Said of a page whose HTML holds nothing to import: its content is likely drawn in the browser by a script. */
export const EMPTY_PAGE =
  'has no text or pictures in its HTML that Import can bring. Its content is likely drawn by JavaScript in the browser, which Import doesn’t run. Import the site’s own export instead, if it offers one, or copy its text into a new page.';

/**
 * Said of a page with no scripts whose only content is what Import leaves out (#5561), `what` naming it: nothing on it
 * is drawn by a script.
 */
export const leftOutPage = (what: string) =>
  `shows only ${what}, which Import leaves out, so it has no text or pictures to bring. Copy any words you need into a new page instead.`;

/** What a page's reading left out that a large screen shows, as the review names it, or '' for nothing. */
function leftOut(report: HtmlReport): string {
  const parts = [
    report.drawings ? (report.drawings === 1 ? 'a drawing' : 'drawings') : '',
    report.forms ? (report.forms === 1 ? 'a form field or button' : 'form fields and buttons') : '',
    report.embeds.length ? (report.embeds.length === 1 ? 'an embedded frame or player' : 'embedded frames and players') : ''
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');
}

/** The screen width a page is read at: a large screen's, whose design is the one a site is made for first. */
export const READ_WIDTH = 1440;
/** The width a picture is wanted at: one a large screen shows sharply, without the largest a site keeps. */
const PICTURE_WIDTH = 1600;
/** What a page a script draws shows until it has: never the page's own words. */
const LOADING = /^loading[\s.…]*$/i;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/**
 * A `srcset`'s candidates, each its address and its width (`640w`) or density (`2x`), as a browser reads them: an
 * address runs to the first space, so one may hold commas (`?crop=0,0,100,100`).
 */
export function srcsetCandidates(srcset: string): Array<{ url: string; w?: number; x?: number }> {
  const out: Array<{ url: string; w?: number; x?: number }> = [];
  let i = 0;
  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset[i])) i++;
    let j = i;
    while (j < srcset.length && !/\s/.test(srcset[j])) j++;
    let url = srcset.slice(i, j);
    i = j;
    let descriptor = '';
    if (url.endsWith(',')) url = url.replace(/,+$/, '');
    else {
      // Its descriptors, up to the comma that ends them.
      let k = i;
      let depth = 0;
      while (k < srcset.length && (srcset[k] !== ',' || depth > 0)) {
        if (srcset[k] === '(') depth++;
        else if (srcset[k] === ')') depth = Math.max(0, depth - 1);
        k++;
      }
      descriptor = srcset.slice(i, k).trim();
      i = k + 1;
    }
    if (!url) continue;
    const w = /^(\d+)w$/i.exec(descriptor)?.[1];
    const x = /^(\d*\.?\d+)x$/i.exec(descriptor)?.[1];
    out.push({ url, ...(w ? { w: Number(w) } : {}), ...(x ? { x: Number(x) } : descriptor ? {} : { x: 1 }) });
  }
  return out;
}

/**
 * The address a page's picture is at, as a large screen shows it once a lazy-loading script has run: the script's own
 * address and candidates (`data-src`, `data-srcset`) each taking the place of the one it stands in for. Of its
 * candidates, the narrowest at least PICTURE_WIDTH wide, else the widest, else the densest, its address counting as the
 * `1x` one where no candidate is. Only a web address is ever taken (never `data:` or `blob:`).
 */
export function pictureAddress(img: HtmlImage): string | null {
  // A web address that can be read: one of its own, or one on the page's.
  const usable = (a: string | undefined) => {
    const t = a?.trim() ?? '';
    if (!t) return null;
    try {
      return /^https?:$/.test(new URL(t, 'https://page.invalid/').protocol) ? t : null;
    } catch {
      return null;
    }
  };
  const best = (src: string | undefined, srcset: string | undefined): string | null => {
    const candidates = srcsetCandidates(srcset ?? '').filter((c) => usable(c.url));
    const wide = candidates.filter((c) => c.w !== undefined).sort((a, b) => a.w! - b.w!);
    if (wide.length) return (wide.find((c) => c.w! >= PICTURE_WIDTH) ?? wide.at(-1)!).url;
    const dense = candidates.filter((c) => c.x !== undefined);
    const own = usable(src);
    if (own && !dense.some((c) => c.x === 1)) dense.push({ url: own, x: 1 });
    return dense.sort((a, b) => a.x! - b.x!).at(-1)?.url ?? null;
  };
  return best(usable(img.lazy) ?? img.src, img.lazySrcset ?? img.srcset) ?? best(img.src, img.srcset);
}

/** `text` split at its commas outside brackets (`:not(.a, .b)` is one selector). */
function topLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth) depth--;
    else if (c === ',' && !depth) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, text.slice(from)];
}

/**
 * Whether a media query holds on a screen READ_WIDTH wide, whether it holds there only for that width (every one of its
 * queries that holds asks the screen's width), and whether this reader can tell: one that asks anything but the width in
 * pixels it can't, and never takes to hold.
 */
function mediaAt(query: string): { holds: boolean; sized: boolean; known: boolean } {
  let holds = false;
  let sized = true;
  let unknown = false;
  for (const q of topLevel(query)) {
    const min: number[] = [];
    const max: number[] = [];
    const rest = q
      .toLowerCase()
      .replace(/\(\s*(min|max)-width\s*:\s*([\d.]+)px\s*\)/g, (_, bound: string, v: string) => {
        (bound === 'min' ? min : max).push(Number(v));
        return ' ';
      })
      .replace(/\b(?:only|screen|all|and)\b/g, ' ');
    if (/\S/.test(rest)) {
      // `print` alone is known never to hold on a screen.
      if (rest.trim() !== 'print') unknown = true;
      continue;
    }
    if (!min.every((v) => READ_WIDTH >= v) || !max.every((v) => READ_WIDTH <= v)) continue;
    holds = true;
    if (!min.length && !max.length) sized = false;
  }
  // One that holds for certain is known to; one that might is only for the width if nothing else might.
  return { holds, sized: holds && sized && !unknown, known: holds || !unknown };
}

/**
 * How many stylesheets a page links to are fetched for it (#5395), each up to MAX_STYLE_BYTES: of a page that links to
 * more, none hides anything (displayRules).
 */
export const MAX_LINKED_STYLES = 12;
export const MAX_STYLE_BYTES = 1024 * 1024;

/** The web address a page's stylesheet at `href` is read from, or null. */
function styleAddress(href: string, base: URL): string | null {
  if (href.length > 2048) return null;
  try {
    const u = new URL(href, base);
    u.hash = '';
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Where page `html` fetched from `url` reads its addresses from: there, or the web address its `<base href>` names. */
export function pageBase(html: string, url: string): URL {
  const page = new URL(url);
  const named = pageFiles(html).base;
  if (named && named.length <= 2048)
    try {
      const b = new URL(named, page);
      if (b.protocol === 'https:' || b.protocol === 'http:') return b;
    } catch {
      // An address no browser reads either: the page's own stands.
    }
  return page;
}

/**
 * The stylesheets page `html` fetched from `url` links to that a large screen reads, by their addresses: fetched with it,
 * they say which copy of its design is the one a large screen shows.
 */
export function linkedStyles(html: string, url: string): string[] {
  const base = pageBase(html, url);
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const style of pageStyles(html)) {
    if (!('href' in style)) continue;
    // Each link once, as a screen reads it: the same sheet for print and for a screen is two.
    const key = `${style.media ?? ''}\n${style.href}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const media = mediaAt(style.media?.trim() || 'all');
    if (media.known && !media.holds) continue;
    const at = styleAddress(style.href, base);
    if (at) out.add(at);
    // One more than are fetched is enough to know none will be.
    if (out.size > MAX_LINKED_STYLES || seen.size > MAX_LINKED_STYLES * 8) break;
  }
  return [...out];
}

/** A rule of a page's stylesheet that sets `display` for elements of all of `classes`, as it stands at READ_WIDTH. */
export interface DisplayRule extends Display {
  classes: string[];
  /** Its place among the page's rules: a later one wins a tie. */
  order: number;
}

/** What a page's stylesheets say of `display` on a large screen (displayRules). */
export interface DisplayRules {
  rules: DisplayRule[];
  /**
   * The classes (`a`) and ids (`#a`) of elements a rule this reader can't match, or can't tell applies, may show
   * (`.menu .item { display: block }`, `#shell { display: block }`), each `true` when that rule is `!important`: a rule
   * here hides one only where no such rule could win over it.
   */
  unsure: Map<string, boolean>;
}

/** Whether the rules in a block of a stylesheet hold on a large screen, or might. */
type Holds = 'yes' | 'maybe' | 'no';

/** Comments and strings in CSS, set aside so that neither's text is read as a rule or a declaration. */
const CSS_ASIDE = /\/\*(?:[^*]|\*(?!\/))*(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?/g;

/**
 * The classes (`a`) and id (`#a`) an element the selector `selector` picks must have: its last compound's, less any
 * inside brackets; none for one that picks a part of an element (`::before`), not the element.
 */
function subjectNames(selector: string): string[] {
  const parts = selector
    .replace(/\([^()]*\)|\[[^\]]*\]/g, '')
    .trim()
    .split(/\s*[\s>+~]\s*/);
  const subject = parts.at(-1) ?? '';
  if (/::|:(?:before|after|first-line|first-letter|marker|placeholder|selection)\b/i.test(subject)) return [];
  return [...subject.matchAll(/([.#])([\w-]+)/g)].map((m) => (m[1] === '#' ? `#${m[2]}` : m[2]));
}

/**
 * The rules page `html`'s own stylesheets set `display` by, on a screen READ_WIDTH wide, as Framer hides its copies of a
 * design made for other screen sizes (`@media (max-width: 809.98px) { .hidden-xyz { display: none !important } }`):
 * each `<style>` and each stylesheet it links to, whose text `linked` gives by its address from `base`.
 *
 * Only what can be read for certain counts: a rule of declarations alone whose selector is classes alone (`.a`,
 * `.ssr-variant.b`), at the top of a stylesheet or inside media queries that hold, each closed. A rule hides only for a
 * screen's width, as a site hides its copy of a design for another screen size (Framer's `hidden-…`, WordPress's
 * `hide-desktop`, Webflow's `w-hidden-main`): one that hides at every width, a script often shows again. And none hides
 * anything unless every stylesheet a large screen reads was read, none of them importing another: one not read might show
 * it again. The stylesheets are read once through, their strings and comments set aside.
 */
export function displayRules(html: string, base?: URL, linked: Readonly<Record<string, string>> = {}): DisplayRules {
  const rules: DisplayRule[] = [];
  const unsure = new Map<string, boolean>();
  const mayShow = (selector: string, important: boolean) => {
    for (const name of subjectNames(selector)) unsure.set(name, (unsure.get(name) ?? false) || important);
  };
  let complete = true;
  for (const style of pageStyles(html)) {
    const media = mediaAt(style.media?.trim() || 'all');
    if (media.known && !media.holds) continue;
    const text = 'css' in style ? style.css : base ? linked[styleAddress(style.href, base) ?? ''] : undefined;
    if (text === undefined) {
      complete = false;
      continue;
    }
    const css = text.replace(CSS_ASIDE, (m) => (m.startsWith('/') ? ' ' : '""'));
    if (/@import\b/i.test(css)) complete = false;
    // Whether the rules in a block hold here: `yes`, `no`, or `maybe` (under a condition this reader can't tell, or
    // inside another rule).
    const top: Holds = media.known ? 'yes' : 'maybe';
    // Each block open around the place read: what starts it, where its body starts, whether rules in it hold and hold
    // only for a screen's width, whether a block is inside it, and the rules read in it, which count once it closes.
    const open: { prelude: string; body: number; holds: Holds; sized: boolean; parent: boolean; rules: DisplayRule[] }[] = [];
    let start = 0;
    for (let i = 0; i < css.length; i++) {
      const c = css[i];
      if (c === '{') {
        const prelude = css.slice(start, i).trim();
        const around = open.at(-1);
        if (around) around.parent = true;
        const outer = around ? around.holds : top;
        let holds: Holds = outer === 'no' ? 'no' : 'maybe';
        let sized = around ? around.sized : media.sized;
        if (outer !== 'no' && /^@media\b/i.test(prelude)) {
          const query = mediaAt(prelude.slice(6));
          holds = !query.known ? 'maybe' : query.holds ? outer : 'no';
          sized ||= query.sized;
        }
        open.push({ prelude, body: i + 1, holds, sized, parent: false, rules: [] });
        start = i + 1;
      } else if (c === '}') {
        const block = open.pop();
        start = i + 1;
        if (!block) continue;
        const into = open.length ? open.at(-1)!.rules : rules;
        if (block.prelude.startsWith('@')) {
          if (block.holds === 'yes') for (const r of block.rules) into.push(r);
          continue;
        }
        const display = block.parent ? null : displayOf(css.slice(block.body, i));
        const holds = open.length ? open.at(-1)!.holds : top;
        if (!display || holds === 'no') continue;
        const sized = open.length ? open.at(-1)!.sized : media.sized;
        for (const selector of topLevel(block.prelude)) {
          const t = selector.trim();
          if (holds === 'maybe' || !/^(?:\.[\w-]+)+$/.test(t)) {
            if (!display.none) mayShow(t, display.important);
          } else if (!display.none || sized) into.push({ classes: t.slice(1).split('.'), ...display, order: 0 });
          // A rule hiding at every width is no rule here at all (never one that shows).
        }
      } else if (c === ';') start = i + 1;
    }
  }
  // Their order as they count, every block they are in closed.
  rules.forEach((r, i) => (r.order = i));
  return { rules: complete ? rules : rules.filter((r) => !r.none), unsure };
}

/**
 * The `display` a page's stylesheets give an element of `classes`: the winning rule of those it has every class of, as a
 * browser decides between them (an `!important` one, else the one of more classes, else the later one), or null. One
 * that hides it never wins over a rule this reader can't match that may show it.
 */
export function displayBy({ rules, unsure }: DisplayRules): (classes: ReadonlySet<string>, id?: string) => Display | null {
  if (!rules.length && !unsure.size) return () => null;
  const byClass = new Map<string, DisplayRule[]>();
  for (const r of rules) {
    const list = byClass.get(r.classes[0]);
    if (list) list.push(r);
    else byClass.set(r.classes[0], [r]);
  }
  const beats = (a: DisplayRule, b: DisplayRule) =>
    a.important !== b.important
      ? a.important
      : a.classes.length !== b.classes.length
        ? a.classes.length > b.classes.length
        : a.order > b.order;
  return (classes, id) => {
    let winner: DisplayRule | null = null;
    for (const c of classes)
      for (const r of byClass.get(c) ?? []) if (r.classes.every((x) => classes.has(x)) && (!winner || beats(r, winner))) winner = r;
    // Whether a rule this reader can't match may show it, and whether that one is `!important`.
    let doubt: boolean | undefined;
    for (const name of id ? [...classes, `#${id}`] : classes) {
      const shows = unsure.get(name);
      if (shows !== undefined) doubt = doubt || shows;
    }
    // One that may show it `!important` wins over its own style, as it would.
    const maybeShown = doubt ? { none: false, important: true } : null;
    if (!winner) return maybeShown;
    if (winner.none && doubt !== undefined && (doubt || !winner.important)) return maybeShown;
    return { none: winner.none, important: winner.important };
  };
}

/** Where the page's pictures are looked for: nowhere but the web, so every one is offered for downloading. */
const pageLookup: PictureLookup = {
  place: PAGE_PLACE,
  restore: 'add it in Assets',
  origin: { kind: 'none', place: PAGE_PLACE },
  find: async () => null
};

/** A web address as the review names it: without its scheme, and shortened past what a line can show. */
export function shownAddress(url: string): string {
  const t = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

/**
 * What a page read by its address is known by import after import (#5617), as importedPageId takes it: its site, by the
 * origin it was fetched from, and its path and query there. Where it ended up after a redirect, so two addresses that
 * lead to one page are one; its fragment names a place on it, not another page. Nothing else is made alike: a scheme,
 * a trailing slash, a path's capitals or a query may each be a page of its own to the server.
 */
export function pageIdentity(page: URL): { siteKey: string; postId: string } {
  return { siteKey: `web:${page.origin}`, postId: `${page.pathname}${page.search}` };
}

/**
 * Read page `html`, fetched from `url` (where it ended up, after any redirect), as one new draft page linking to the
 * project's `pages` where it links to their addresses.
 */
export async function readWebPage(
  html: string,
  url: string,
  pages: RichPages,
  progress?: ReportProgress,
  styles: Readonly<Record<string, string>> = {}
): Promise<ParsedSource> {
  const page = new URL(url);
  const label = shownAddress(page.href);
  progress?.({ phase: 'files', done: 0, total: 1 });
  const files = pageFiles(html);
  // Where its addresses are read from: where it was fetched, or the web address its `<base href>` names from there.
  const base = pageBase(html, page.href);
  // What a browser shows on a large screen: its stylesheets' copies of the design for it.
  const published = { display: displayBy(displayRules(html, base, styles)) };
  const parts = pageParts(html, (attrs) => !unseenOnPage(attrs, published));
  const media = new MediaTable(pageLookup, undefined, true);
  const notes: string[] = [];
  const skipped: string[] = [];
  const links = linkNotes();
  let namedLost = 0;
  let inline = 0;
  let over = 0;
  // Each picture once, by the address it is downloaded from: `http://` and `https://` name one.
  const pictures = new Set<string>();
  const image = (img: HtmlImage): string | null => {
    const at = pictureAddress(img);
    if (!at) {
      if (img.src.trim() || img.srcset || img.lazy || img.lazySrcset) inline++;
      return null;
    }
    let abs: URL;
    try {
      abs = new URL(at, base);
    } catch {
      return null;
    }
    if (abs.protocol !== 'https:' && abs.protocol !== 'http:') return null;
    abs.hash = '';
    const canonical = downloadAddress(abs) ?? abs.href;
    if (!pictures.has(canonical)) {
      if (pictures.size >= MAX_PAGE_PICTURES) {
        over++;
        return null;
      }
      pictures.add(canonical);
    }
    return media.key(abs.href);
  };
  const link = (href: string, newTab: boolean, rel: string[] = []): LinkValue | null => {
    const t = href.trim();
    if (!t) return null;
    let abs: URL;
    try {
      abs = new URL(t, base);
    } catch {
      namedLost++;
      links.add(t, 'was left as plain words: its address can’t be read.');
      return null;
    }
    if (abs.protocol === 'mailto:' || abs.protocol === 'tel:') return linkFromTarget(abs.href, pages, newTab, rel);
    if (abs.protocol !== 'https:' && abs.protocol !== 'http:') return null;
    // A place on this very page, which the draft has no section for.
    const here = new URL(page.href);
    here.hash = abs.hash;
    if (abs.hash && abs.href === here.href) {
      namedLost++;
      links.add(t, 'was left as plain words: the imported page has no section to go to.');
      return null;
    }
    // Everywhere else, the old site's other pages included, as it was: only this page is imported.
    const kept = linkFromTarget(abs.href, pages, newTab, rel);
    return kept?.type === 'collection' || kept?.type === 'entry' || kept?.type === 'document' ? null : kept;
  };
  const report = emptyReport();
  const body: RichText = htmlToRichText(parts.body, { image, link, published }, report);
  report.droppedLinks = Math.max(0, report.droppedLinks - namedLost);
  const words = richTextToPlain(body).trim();
  if ((!words || LOADING.test(words)) && !media.items.length) {
    // A page with scripts may well be drawn by them (data for one isn't a script), and one that says it is loading is
    // waiting for them; one with neither shows only what was left out.
    const what = words || files.scripts.length || files.inline ? '' : leftOut(report);
    throw new Error(`${label} ${what ? leftOutPage(what) : EMPTY_PAGE}`);
  }
  notes.push(...reportNotes(report), ...links.list());
  if (inline)
    notes.push(
      `Left out ${plural(inline, 'picture', 'pictures')} written into the page itself rather than at an address of ${inline === 1 ? 'its' : 'their'} own.`
    );
  if (over)
    notes.push(`Left out ${plural(over, 'picture', 'pictures')} past the first ${MAX_PAGE_PICTURES}: a page brings at most that many.`);
  if (files.scripts.length)
    skipped.push(
      `${plural(files.scripts.length, 'script', 'scripts')}: the page is made in SiteOrigin Builder, so the old site’s scripts don’t come with it.`
    );
  if (files.stylesheets.length)
    skipped.push(
      `${plural(files.stylesheets.length, 'stylesheet', 'stylesheets')}: the page takes the theme’s design, so the old site’s styles don’t come with it.`
    );
  await media.resolve(progress);
  // Named by its address's last part (`/work/cafe.html` makes `cafe`), else by its title.
  const last = page.pathname.split('/').filter(Boolean).pop() ?? '';
  let slug = '';
  try {
    slug = decodeURIComponent(last).replace(/\.(?:html?|php|aspx?)$/i, '');
  } catch {
    slug = '';
  }
  const heading = firstHeading(parts.body);
  const title = parts.title || (heading ? htmlToPlain(heading, { autop: false }) : '') || page.host || 'Untitled page';
  const known = pageIdentity(page);
  return {
    kind: 'web-page',
    label,
    pictures: pageLookup.origin,
    siteKey: known.siteKey,
    posts: [],
    pages: [
      {
        key: 'web:page',
        postId: known.postId,
        from: label,
        title: title.slice(0, 400),
        slug,
        // Never live until the author has looked it over: it was read from another site's design.
        draft: true,
        body,
        ...(parts.description ? { seo: { description: parts.description } } : {}),
        notes
      }
    ],
    media: media.items,
    skipped
  };
}
